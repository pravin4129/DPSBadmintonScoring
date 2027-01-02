import * as E from './engine.js';
import { put, h, api, session, run, fmtTime, toast } from './util.js';
import { S, ix, go, entryName, load } from './store.js';

const STARTED = ['In progress', 'Suspended', 'Completed', 'Confirmed'];
const STATE_LABEL = { Ready: 'Created', 'In progress': 'In progress', Suspended: 'Suspended', Completed: 'Completed', Confirmed: 'Finished', 'Not played': 'Not played' };

const PICK = { MS: ['Man'], WS: ['Woman'], MD: ['Man 1', 'Man 2'], WD: ['Woman 1', 'Woman 2'], XD: ['Man', 'Woman'] };
const isOrg = () => ['organiser', 'admin'].includes(session.user?.role);
const adminEntryId = () => (isOrg() ? localStorage.getItem('adminSelectedEntryId') : null);
const slotChip = (s) => h('span', { class: 'slot-chip t-' + s.type.toLowerCase() }, s.id);

// Reusable slot editor with live rule validation. complete=false for partial default plans.
export function slotEditor(ev, squad, initial, { complete = true, disabled = [], lockLabels = {}, onChange } = {}) {
  const tpl = ev.template || E.DEFAULT_TEMPLATE, c = { ...E.DEFAULT_CONSTRAINTS, ...ev.constraints };
  const val = JSON.parse(JSON.stringify(initial || {})), selects = [], cards = {};
  const progress = h('div', { class: 'lu-progress' }), usage = h('div', { class: 'lu-usage' }), out = h('div');
  const filled = (s) => (val[s.id] || []).filter(Boolean).length === E.SLOT_GENDERS[s.type].length;

  const check = () => {
    const v = E.validateLineup(tpl, ev.constraints, squad, val, complete);
    const n = {}; for (const s of tpl) for (const id of (val[s.id] || []).filter(Boolean)) n[id] = (n[id] || 0) + 1;
    const done = tpl.filter(filled).length, all = done === tpl.length;
    for (const sel of selects) for (const o of sel.options) if (o.value) {
      const k = n[o.value] || 0;
      o.textContent = o.dataset.name + (k && sel.value !== o.value ? `  (${k}/${c.maxPerPlayer})` : '');
      o.disabled = k >= c.maxPerPlayer && sel.value !== o.value;
    }
    for (const s of tpl) cards[s.id].classList.toggle('done', filled(s));
    progress.replaceChildren(h('div', { class: 'lu-progress-text' }, h('b', null, `${done} of ${tpl.length}`), ' matches filled'),
      h('div', { class: 'lu-bar' }, h('span', { style: `width:${Math.round((done / tpl.length) * 100)}%` })));
    usage.replaceChildren(...squad.filter((p) => p.status !== 'unavailable').map((p) => {
      const k = n[p.id] || 0, cls = k > c.maxPerPlayer ? ' over' : k === c.maxPerPlayer ? ' full' : k < c.minPerPlayer ? ' low' : '';
      return h('span', { class: 'lu-use' + cls, title: `${p.name}: ${k} of max ${c.maxPerPlayer} matches` }, p.name, h('b', null, `${k}/${c.maxPerPlayer}`));
    }));
    const problems = v.errors.filter((e) => e.rule !== 'Slot incomplete' && !(e.rule.startsWith('Minimum') && !all));
    out.replaceChildren(...[
      problems.length ? h('div', { class: 'lu-msg bad' }, h('b', null, 'Please fix'), h('ul', null, problems.map((e) => h('li', null, e.msg)))) : null,
      v.warnings.length ? h('div', { class: 'lu-msg warn' }, h('b', null, 'Heads-up'), h('ul', null, v.warnings.map((e) => h('li', null, e.msg)))) : null,
      !problems.length ? h('div', { class: 'lu-msg ' + (all || !complete ? 'ok' : 'info') }, all ? '✓ Line-up is valid' : complete ? `Pick players for the remaining ${tpl.length - done} match(es) to submit.` : '✓ No rule broken so far') : null,
    ].filter(Boolean));
    onChange?.(v);
    return v;
  };

  const slots = h('div', { class: 'lu-slots' }, tpl.map((s) => {
    const off = disabled.includes(s.id);
    cards[s.id] = h('div', { class: 'lu-slot' + (off ? ' off' : '') },
      h('div', { class: 'lu-slot-head' }, slotChip(s), h('b', null, E.TYPE_NAMES[s.type]), off ? h('span', { class: 'lu-lock' }, '🔒 ' + (lockLabels[s.id] || 'Created')) : h('span', { class: 'lu-tick' }, '✓')),
      h('div', { class: 'lu-picks' }, E.SLOT_GENDERS[s.type].map((g, i) => {
        const sel = h('select', { disabled: off, 'aria-label': `${s.id} ${PICK[s.type][i]}`, onchange: (e) => { (val[s.id] ||= [])[i] = e.target.value; check(); } },
          h('option', { value: '' }, `Select ${PICK[s.type][i].toLowerCase()}…`),
          squad.filter((p) => p.gender === g && p.status !== 'unavailable').map((p) => h('option', { value: p.id, 'data-name': p.name, selected: (val[s.id] || [])[i] === p.id }, p.name)));
        selects.push(sel);
        return sel;
      })));
    return cards[s.id];
  }));
  const el = h('div', { class: 'lu-editor' }, progress, h('div', { class: 'lu-usage-wrap' }, h('div', { class: 'lu-sub' }, `Matches per player (min ${c.minPerPlayer}, max ${c.maxPerPlayer})`), usage), slots, out);
  check();
  return { el, get: () => val, check };
}

const squadCard = (squad) => h('div', { class: 'card sq-card' }, [['M', 'Men'], ['F', 'Women']].map(([g, label]) => {
  const list = squad.filter((p) => p.gender === g && p.status !== 'unavailable');
  return h('div', { class: 'sq-group' }, h('div', { class: 'lu-sub' }, `${label} (${list.length})`), h('div', { class: 'sq-list' }, list.map((p) => h('span', { class: 'sq-chip ' + g.toLowerCase() }, p.name))));
}));

function tieCard(t, entryId) {
  const s = t.entryAId === entryId ? 'A' : 'B', o = s === 'A' ? 'B' : 'A', opp = t['entry' + o + 'Id'];
  const done = !!(t.lineup?.[s] || t.lineupSubmitted?.[entryId]);
  return h('div', { class: 'card cap-tie' + (done ? ' done' : '') },
    h('div', { class: 'cap-tie-top' }, h('span', { class: 'cap-tie-label' }, t.label), h('span', { class: 'lu-pill' + (done ? ' ok' : '') }, done ? '✓ Submitted' : 'Line-up due')),
    h('div', { class: 'cap-tie-opp' }, h('span', { class: 'mut' }, 'vs '), opp ? entryName(opp) : t['ph' + o] || 'TBD'),
    h('div', { class: 'mut' }, [t.court, fmtTime(t.time) || 'Time not set'].filter(Boolean).join(' · '), ' · due 15 min before'),
    h('div', { class: 'cap-tie-actions' },
      opp ? h('a', { class: 'btn' + (done ? ' alt' : ''), href: '#/lineup/' + t.id }, done ? 'View / edit line-up' : 'Prepare line-up') : h('span', { class: 'mut' }, 'Opponent not known yet'),
      h('a', { class: 'cap-link', href: '#/tie/' + t.id }, 'Tie page →')));
}

function teamHome(root, { entry, ev, squad, plan, savePlan, back }) {
  const ties = S.pub.ties.filter((t) => t.entryAId === entry.id || t.entryBId === entry.id);
  const isDone = (t) => !!(t.lineup?.[t.entryAId === entry.id ? 'A' : 'B'] || t.lineupSubmitted?.[entry.id]);
  ties.sort((a, b) => isDone(a) - isDone(b) || String(a.time || '9').localeCompare(String(b.time || '9')) || String(a.label).localeCompare(String(b.label)));
  const due = ties.filter((t) => !isDone(t) && (t.entryAId && t.entryBId)).length;
  const ed = slotEditor(ev, squad, plan || {}, { complete: false });

  // Password change modal
  const pwModal = h('dialog', { class: 'modal' },
    h('div', { class: 'card' },
      h('h2', null, 'Change password'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const current = pwModal.querySelector('[name=current]').value;
        const newPw = pwModal.querySelector('[name=new]').value;
        const confirm = pwModal.querySelector('[name=confirm]').value;
        if (newPw !== confirm) return toast('Passwords do not match', true);
        if (newPw.length < 4) return toast('Password must be at least 4 characters', true);
        if (await run(() => api('POST', '/api/user/change-password', { currentPassword: current, newPassword: newPw }), 'Password changed')) {
          pwModal.close();
          pwModal.querySelector('form').reset();
        }
      } },
        h('label', null, 'Current password', h('input', { name: 'current', type: 'password', required: true })),
        h('label', null, 'New password', h('input', { name: 'new', type: 'password', required: true, minlength: 4 })),
        h('label', null, 'Confirm new password', h('input', { name: 'confirm', type: 'password', required: true, minlength: 4 })),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn alt', onclick: () => { pwModal.close(); pwModal.querySelector('form').reset(); } }, 'Cancel'),
          h('button', { type: 'submit', class: 'btn' }, 'Change password')
        )
      )
    )
  );

  put(root,
    back ? h('button', { class: 'btn alt sm cap-back', onclick: back }, '← All teams') : null,
    h('div', { class: 'card cap-hero' },
      h('div', { class: 'lu-sub' }, 'Captain · ' + (ev?.name || 'No event')),
      h('h1', null, entry.name),
      h('div', { class: 'cap-stats' },
        h('div', null, h('b', null, ties.length), h('span', null, 'ties')),
        h('div', { class: due ? 'warn' : 'ok' }, h('b', null, due), h('span', null, 'line-ups due')),
        h('div', null, h('b', null, squad.length), h('span', null, 'players'))),
      h('div', { class: 'cap-private' }, '🔒 Only you can see your line-ups until matches are created.'),
      h('button', { class: 'btn alt sm', onclick: () => pwModal.showModal() }, 'Change password')),
    pwModal,
    h('h2', null, 'Your ties'),
    ties.length ? h('div', { class: 'cap-ties' }, ties.map((t) => tieCard(t, entry.id))) : h('div', { class: 'card mut' }, 'No ties scheduled yet. Check back once the organiser publishes fixtures.'),
    h('h2', null, 'Squad'), squadCard(squad),
    h('details', { class: 'card cap-plan' },
      h('summary', null, h('b', null, 'Default plan'), h('span', { class: 'mut' }, ' · optional')),
      h('p', { class: 'mut' }, 'Who usually plays each match. It pre-fills every new line-up, so you only adjust what changes.'),
      ed.el,
      h('button', { class: 'btn cap-full', onclick: () => savePlan(ed.get()) }, 'Save default plan')));
}

export async function home(root) {
  const entryId = adminEntryId();
  if (entryId) {
    const entry = S.admin.entries.find((e) => e.id === entryId);
    if (!entry) localStorage.removeItem('adminSelectedEntryId');
    else {
      // Use server API to get squad (filters unavailable players server-side)
      const squadData = await api('GET', `/api/entries/${entry.id}/squad`);
      const squad = squadData.squad;
      let planData = {}; try { planData = await api('GET', `/api/entries/${entry.id}/plan`); } catch { /* no plan */ }
      return teamHome(root, { entry, ev: S.pub.events.find((e) => e.id === entry.eventId), squad, plan: planData.slots,
        savePlan: (slots) => run(() => api('PUT', `/api/entries/${entry.id}/plan`, { slots }), 'Default plan saved'),
        back: () => { localStorage.removeItem('adminSelectedEntryId'); home(root); } });
    }
  }
  let d;
  try { d = await api('GET', '/api/my/squad'); } catch (e) {
    if (!isOrg()) return put(root, h('p', { class: 'err' }, e.message));
    const teams = S.admin.teams || [], teamEntries = (S.admin.entries || []).filter((x) => teams.find((t) => t.id === x.teamId));
    return put(root, h('h1', null, 'Line-ups'), h('p', { class: 'mut' }, 'Pick a team to manage its line-ups.'),
      teamEntries.length === 0 ? h('div', { class: 'card mut' }, 'No teams with entries yet. Add teams to events first.') :
      h('div', { class: 'cap-ties' }, teamEntries.map((x) => {
        const team = teams.find((t) => t.id === x.teamId), ev = S.pub.events.find((e) => e.id === x.eventId);
        const ties = S.pub.ties.filter((t) => t.entryAId === x.id || t.entryBId === x.id);
        const due = ties.filter((t) => !(t.lineup?.[t.entryAId === x.id ? 'A' : 'B'] || t.lineupSubmitted?.[x.id])).length;
        return h('div', { class: 'card cap-tie' },
          h('div', { class: 'cap-tie-top' }, h('b', null, team.name), h('span', { class: 'lu-pill' + (due ? '' : ' ok') }, due ? `${due} due` : '✓ All in')),
          h('div', { class: 'mut' }, `${ev?.name || 'No event'} · ${ties.length} ties`),
          h('div', { class: 'cap-tie-actions' }, h('button', { class: 'btn', onclick: () => { localStorage.setItem('adminSelectedEntryId', x.id); home(root); } }, 'Manage line-ups')));
      })));
  }
  teamHome(root, { entry: d.entry, ev: ix.events[d.entry.eventId], squad: d.squad.filter((p) => p.status !== 'unavailable'), plan: d.plan,
    savePlan: (slots) => run(() => api('PUT', `/api/entries/${d.entry.id}/plan`, { slots }), 'Default plan saved') });
}

export async function lineup(root, { id }, keep = {}) {
  const t = ix.ties[id]; if (!t) return put(root, h('p', null, 'Tie not found'));
  const entryId = adminEntryId();
  let d, sq;
  try {
    if (entryId) {
      const entry = S.admin.entries.find((e) => e.id === entryId);
      if (!entry) return put(root, h('p', { class: 'err' }, 'Entry not found. Please select a team from the Line-ups page.'));
      // Use server API to get squad (filters unavailable players server-side)
      const [squadData, lineupData] = await Promise.all([
        api('GET', `/api/entries/${entry.id}/squad`),
        api('GET', `/api/ties/${id}/lineup?entryId=${entryId}`)
      ]);
      d = lineupData;
      sq = { entry, squad: squadData.squad };
    } else {
      [d, sq] = await Promise.all([api('GET', `/api/ties/${id}/lineup`), api('GET', '/api/my/squad')]);
    }
  } catch (e) { return put(root, h('p', { class: 'err' }, e.message)); }
  const ev = ix.events[t.eventId], s = t.entryAId === sq.entry.id ? 'A' : 'B', opp = t['entry' + (s === 'A' ? 'B' : 'A') + 'Id'];
  const tpl = ev.template || E.DEFAULT_TEMPLATE, submitted = !!(d.slots || d.submitted), fixed = d.fixed || {};
  const status = d.locked ? ['🔒 Locked', 'warn'] : submitted ? ['✓ Submitted', 'ok'] : ['Not submitted yet', ''];
  const started = d.started || d.created.filter((x) => STARTED.includes(fixed[x]?.state));
  const anyStarted = d.anyStarted || started.length > 0;
  const allFixed = d.created.length === tpl.length;
  // Created/started matches always show the players actually playing; picks kept from a refresh win elsewhere
  const initial = { ...(d.slots || sq.plan || {}), ...keep, ...Object.fromEntries(Object.entries(fixed).map(([k, f]) => [k, [...f.playerIds]])) };
  const lockLabels = Object.fromEntries(d.created.map((x) => [x, STATE_LABEL[fixed[x]?.state] || 'Created']));
  const btn = h('button', { class: 'btn', onclick: async () => {
    const body = entryId ? { slots: ed.get(), entryId } : { slots: ed.get() };
    if (await run(() => api('PUT', `/api/ties/${id}/lineup`, body), submitted ? 'Line-up updated' : 'Line-up submitted')) {
      await load();
      go('#/captain');
    } else lineup(root.replaceChildren() || root, { id }, ed.get());
  } }, submitted ? 'Update line-up' : 'Submit line-up');
  const hint = h('div', { class: 'lu-hint' });
  const ed = slotEditor(ev, sq.squad, initial, { disabled: d.locked || anyStarted ? tpl.map((x) => x.id) : d.created, lockLabels: lockLabels, onChange: (v) => {
    btn.disabled = d.locked || anyStarted || allFixed || v.errors.length > 0;
    hint.textContent = d.locked ? 'Locked: ask the organiser to approve a change.' : anyStarted ? `Line-up cannot be changed: ${d.created.join(', ')} ${d.created.length > 1 ? 'matches have' : 'match has'} already been created. All slots are locked.` : allFixed ? 'All matches are created; nothing left to change.' : v.errors.length ? 'Complete the line-up and fix any issues to submit.' : 'Ready to submit.';
  } });
  // If a referee creates or starts a match while this page is open, lock that slot straight away
  const watch = setInterval(() => {
    if (!document.body.contains(btn)) return clearInterval(watch);
    const visible = S.pub.matches.filter((m) => m.tieId === id), seen = new Set(visible.map((m) => m.slot));
    const now = visible.filter((m) => m.state !== 'Scheduled').map((m) => m.slot + ':' + m.state).sort().join();
    const was = d.created.filter((x) => seen.has(x)).map((x) => x + ':' + fixed[x]?.state).sort().join();
    if (now !== was) { clearInterval(watch); toast('A match in this tie was just created or started; its slot is now locked.'); lineup(root.replaceChildren() || root, { id }, ed.get()); }
  }, 2000);
  put(root,
    h('div', { class: 'card cap-hero' },
      h('div', { class: 'lu-sub' }, `Line-up · ${t.label}`),
      h('h1', null, sq.entry.name, h('span', { class: 'mut' }, ' vs '), opp ? entryName(opp) : 'TBD'),
      h('div', { class: 'cap-meta' }, h('span', { class: 'lu-pill ' + status[1] }, status[0]), h('span', { class: 'mut' }, [t.court, fmtTime(t.time) || 'Time not set'].filter(Boolean).join(' · ') + ' · due 15 min before'))),
    d.locked ? h('div', { class: 'banner' }, 'This line-up is locked (15 minutes before the tie). Ask the organiser to approve a change.') : null,
    anyStarted && !d.locked ? h('div', { class: 'lu-msg warn' }, `🔒 Line-up cannot be changed: ${d.created.join(', ')} ${d.created.length > 1 ? 'matches have' : 'match has'} already been created.`) : null,
    !d.slots && sq.plan ? h('div', { class: 'lu-msg info' }, 'Pre-filled from your default plan. Adjust and submit.') : null,
    ed.el,
    h('div', { class: 'lu-actions' }, h('a', { class: 'btn alt', href: '#/captain' }, 'Back'), h('div', { class: 'lu-actions-main' }, btn, hint)));
}
