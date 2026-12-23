import * as E from './engine.js';
import { put, h, api, session, run, fail, toast, fmtTime } from './util.js';
import { S, ix, go, entryName } from './store.js';

// Reusable slot editor with live rule validation. complete=false for partial default plans.
export function slotEditor(ev, squad, initial, { complete = true, disabled = [] } = {}) {
  const tpl = ev.template || E.DEFAULT_TEMPLATE, val = JSON.parse(JSON.stringify(initial || {})), out = h('div'), box = h('div');
  const check = () => {
    const v = E.validateLineup(tpl, ev.constraints, squad, val, complete);
    out.replaceChildren();
    put(out,
      v.errors.length ? h('div', { class: 'card', style: 'border-color:#c0392b' }, h('b', { class: 'err' }, 'Rules broken'), h('ul', null, v.errors.map((e) => h('li', null, h('b', null, e.rule + ': '), e.msg)))) : h('p', { class: 'okc' }, complete ? '✓ Line-up is valid' : '✓ No rule broken so far'),
      v.warnings.length ? h('div', { class: 'card' }, h('b', { style: 'color:#b7791f' }, 'Warnings'), h('ul', null, v.warnings.map((e) => h('li', null, e.rule + ': ' + e.msg)))) : null);
    return v;
  };
  box.append(...tpl.map((s) => {
    const need = E.SLOT_GENDERS[s.type];
    return h('div', { class: 'slot' }, h('b', null, s.id), need.map((g, i) => h('select', { disabled: disabled.includes(s.id), onchange: (e) => { (val[s.id] ||= [])[i] = e.target.value; check(); } },
      h('option', { value: '' }, E.TYPE_NAMES[s.type]), squad.filter((p) => p.gender === g).map((p) => h('option', { value: p.id, selected: (val[s.id] || [])[i] === p.id }, p.name)))));
  }));
  check();
  return { el: h('div', null, box, out), get: () => val, check };
}

export async function home(root) {
  const u = session.user; let d;
  
  // Check if admin has selected an entry
  const entryId = localStorage.getItem('adminSelectedEntryId');
  if (entryId && ['organiser', 'admin'].includes(u?.role)) {
    const entry = S.admin.entries.find(e => e.id === entryId);
    if (!entry) {
      localStorage.removeItem('adminSelectedEntryId');
    } else {
      const team = S.admin.teams.find(t => t.id === entry.teamId);
      const squad = entry.playerIds.map(pid => S.admin.players.find(p => p.id === pid)).filter(Boolean);
      const ev = S.pub.events.find(e => e.id === entry.eventId);
      const ties = S.pub.ties.filter((t) => t.entryAId === entry.id || t.entryBId === entry.id);
      
      // Get the entry plan if it exists
      let planData = {};
      try {
        planData = await api('GET', `/api/entries/${entry.id}/plan`);
      } catch (e) {}
      
      const plan = slotEditor(ev, squad, planData.slots || {}, { complete: false });
      
      put(root, h('h1', null, team.name + ' - Line-ups'),
        h('div', { class: 'row' },
          h('button', { class: 'btn alt sm', onclick: () => { localStorage.removeItem('adminSelectedEntryId'); home(root); } }, 'Back to team list')
        ),
        h('p', { class: 'mut' }, `${ev?.name || 'No event'} · squad ${squad.length} players`),
        h('h2', null, 'Squad'), h('div', { class: 'row' }, squad.map((p) => h('span', { class: 'badge ' + (p.gender === 'F' ? 'warn' : 'ok') }, `${p.name} (${p.gender})`))),
        h('h2', null, 'Ties'), ties.length === 0 ? h('p', { class: 'mut' }, 'No ties yet for this team.') :
        h('div', { class: 'grid' }, ties.map((t) => {
          const s = t.entryAId === entry.id ? 'A' : 'B', o = s === 'A' ? 'B' : 'A', opp = t['entry' + o + 'Id'];
          return h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('b', null, `${t.label}: vs ${opp ? entryName(opp) : t['ph' + o] || 'TBD'}`), h('span', { class: 'badge ' + (t.lineup?.[s] ? 'ok' : 'warn') }, t.lineup?.[s] ? 'Line-up submitted' : 'Line-up due')),
          h('div', { class: 'mut' }, [t.court, fmtTime(t.time) || 'Time not set', 'due 15 min before the tie'].filter(Boolean).join(' · ')),
          h('p', null, opp ? h('a', { class: 'btn sm', href: '#/lineup/' + t.id }, t.lineup?.[s] ? 'View / change line-up' : 'Prepare line-up') : h('span', { class: 'mut' }, 'Opponent not known yet'), ' ', h('a', { href: '#/tie/' + t.id }, 'Tie page')));
        })),
        h('h2', null, 'Default plan'), h('p', { class: 'mut' }, 'Optional: who usually plays each slot. It pre-fills new line-ups.'), plan.el,
        h('p', null, h('button', { class: 'btn', onclick: () => run(() => api('PUT', `/api/entries/${entry.id}/plan`, { slots: plan.get() }), 'Default plan saved') }, 'Save default plan'))
      );
      return;
    }
  }
  
  try { d = await api('GET', '/api/my/squad'); } catch (e) {
    // If no squad (admin user), show team selector
    if (['organiser', 'admin'].includes(u?.role)) {
      const teams = S.admin.teams || [];
      const entries = S.admin.entries || [];
      const teamEntries = entries.filter(e => teams.find(t => t.id === e.teamId));
      return put(root, h('h1', null, 'Line-ups (Admin View)'),
        h('p', { class: 'mut' }, 'Select a team to manage line-ups for that team.'),
        teamEntries.length === 0 ? h('p', { class: 'mut' }, 'No teams with entries yet. Add teams to events first.') :
        h('div', { class: 'grid' }, teamEntries.map(e => {
          const team = teams.find(t => t.id === e.teamId);
          const ev = S.pub.events.find(ev => ev.id === e.eventId);
          const ties = S.pub.ties.filter((t) => t.entryAId === e.id || t.entryBId === e.id);
          return h('div', { class: 'card' },
            h('h3', null, team.name),
            h('p', { class: 'mut' }, `${ev?.name || 'No event'} · ${ties.length} ties`),
            h('button', { class: 'btn', onclick: () => {
              // Set the squad for this session and re-render
              localStorage.setItem('adminSelectedEntryId', e.id);
              home(root);
            } }, 'Manage Line-ups'),
            ties.length > 0 ? h('div', { class: 'mut' }, 'Ties: ' + ties.map(t => t.label).join(', ')) : null
          );
        }))
      );
    }
    return put(root, h('p', { class: 'err' }, e.message));
  }
  const ev = ix.events[d.entry.eventId], ties = S.pub.ties.filter((t) => t.entryAId === d.entry.id || t.entryBId === d.entry.id);
  const plan = slotEditor(ev, d.squad, d.plan, { complete: false });
  put(root, h('h1', null, d.entry.name), h('p', { class: 'mut' }, `${ev.name} · squad ${ev.squad?.men ?? 5} men + ${ev.squad?.women ?? 2} women · Only you can see your line-ups.`),
    h('h2', null, 'Squad'), h('div', { class: 'row' }, d.squad.map((p) => h('span', { class: 'badge ' + (p.gender === 'F' ? 'warn' : 'ok') }, `${p.name} (${p.gender})`))),
    h('h2', null, 'Ties'), h('div', { class: 'grid' }, ties.map((t) => {
      const s = t.entryAId === d.entry.id ? 'A' : 'B', o = s === 'A' ? 'B' : 'A', opp = t['entry' + o + 'Id'];
      return h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('b', null, `${t.label}: vs ${opp ? entryName(opp) : t['ph' + o] || 'TBD'}`), h('span', { class: 'badge ' + (t.lineup?.[s] ? 'ok' : 'warn') }, t.lineup?.[s] ? 'Line-up submitted' : 'Line-up due')),
        h('div', { class: 'mut' }, [t.court, fmtTime(t.time) || 'Time not set', 'due 15 min before the tie'].filter(Boolean).join(' · ')),
        h('p', null, opp ? h('a', { class: 'btn sm', href: '#/lineup/' + t.id }, t.lineup?.[s] ? 'View / change line-up' : 'Prepare line-up') : h('span', { class: 'mut' }, 'Opponent not known yet'), ' ', h('a', { href: '#/tie/' + t.id }, 'Tie page')));
    })), ties.length ? null : h('p', { class: 'mut' }, 'No ties yet.'),
    h('h2', null, 'Default plan'), h('p', { class: 'mut' }, 'Optional: who usually plays each slot. It pre-fills new line-ups.'), plan.el,
    h('p', null, h('button', { class: 'btn', onclick: () => run(() => api('PUT', `/api/entries/${d.entry.id}/plan`, { slots: plan.get() }), 'Default plan saved') }, 'Save default plan')));
}

export async function lineup(root, { id }) {
  const t = ix.ties[id]; if (!t) return put(root, h('p', null, 'Tie not found'));
  let d, sq;
  try {
    // For admin users, use the admin-selected entry
    const entryId = localStorage.getItem('adminSelectedEntryId');
    if (entryId && ['organiser', 'admin'].includes(session.user?.role)) {
      const entry = S.admin.entries.find(e => e.id === entryId);
      if (!entry) return put(root, h('p', { class: 'err' }, 'Entry not found. Please select a team from the Line-ups page.'));
      const squad = entry.playerIds.map(pid => S.admin.players.find(p => p.id === pid)).filter(Boolean);
      [d, sq] = await Promise.all([api('GET', `/api/ties/${id}/lineup?entryId=${entryId}`), Promise.resolve({ entry, squad })]);
    } else {
      [d, sq] = await Promise.all([api('GET', `/api/ties/${id}/lineup`), api('GET', '/api/my/squad')]);
    }
  } catch (e) { return put(root, h('p', { class: 'err' }, e.message)); }
  const ev = ix.events[t.eventId], s = t.entryAId === sq.entry.id ? 'A' : 'B', opp = t['entry' + (s === 'A' ? 'B' : 'A') + 'Id'];
  const ed = slotEditor(ev, sq.squad, d.slots || sq.plan, { disabled: d.locked ? ev.template.map((x) => x.id) : d.created });
  put(root, h('h1', null, `Line-up: ${sq.entry.name} vs ${opp ? entryName(opp) : '?'}`), h('p', { class: 'mut' }, `${t.label} · ${[t.court, fmtTime(t.time)].filter(Boolean).join(' · ')}`),
    d.locked ? h('p', { class: 'badge warn' }, 'Locked (due 15 minutes before the tie). Ask the organiser to approve a change.') : null,
    d.created.length ? h('p', { class: 'mut' }, `Already created (cannot change): ${d.created.join(', ')}`) : null,
    !d.slots && sq.plan ? h('p', { class: 'mut' }, 'Pre-filled from your default plan.') : null, ed.el,
    h('p', null, h('button', { class: 'btn', disabled: d.locked, onclick: async () => {
      const entryId = localStorage.getItem('adminSelectedEntryId');
      const body = entryId && ['organiser', 'admin'].includes(session.user?.role) ? { slots: ed.get(), entryId } : { slots: ed.get() };
      const r = await run(() => api('PUT', `/api/ties/${id}/lineup`, body), d.slots ? 'Line-up updated' : 'Line-up submitted');
      if (r) go('#/captain');
    } }, d.slots ? 'Update line-up' : 'Submit line-up'), ' ', h('a', { class: 'btn alt', href: '#/captain' }, 'Back')));
}
