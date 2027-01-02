import * as E from './engine.js';
import { put, h, api, session, run, toast, fail } from './util.js';
import { S, ix, go, load, entryName, playerName, evOf, sideLabel, teamLabel, isLive } from './store.js';
import { matchCard, tieCard } from './views-public.js';

const rerender = () => window.dispatchEvent(new Event('rerender'));
const B = { event: '', stage: '', tie: '', status: 'active', q: '', open: false };

// Initialize with first team event selected if available (done after data loads)
function initDefaults() {
  if (!B.event && S.pub?.events) {
    const teamEvent = S.pub.events.find((e) => e.type === 'team');
    if (teamEvent) B.event = teamEvent.id;
  }
}
const accordionState = new Map();
const STATUS_TABS = [
  ['active', 'To play', (m) => ['Ready', 'In progress', 'Suspended'].includes(m.state)],
  ['review', 'To confirm', (m) => m.state === 'Completed'],
  ['done', 'Confirmed', (m) => m.state === 'Confirmed'],
  ['all', 'All', () => true],
];
const STATE_RANK = { 'In progress': 0, 'Suspended': 1, 'Ready': 2, 'Completed': 3, 'Scheduled': 4, 'Confirmed': 5 };
const byPriority = (a, b) => (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9) || (a.time || 'z').localeCompare(b.time || 'z') || (a.label || '').localeCompare(b.label || '', undefined, { numeric: true });
const searchText = (m) => [m.label, ix.events[m.eventId]?.name, sideLabel(m, 'A'), sideLabel(m, 'B'), m.court].filter(Boolean).join(' ').toLowerCase();
const groupName = (m) => (m.poolId ? S.pub.pools.find((p) => p.id === m.poolId)?.name : m.stage) || 'Other';

// Stage order for lock checking
const STAGE_ORDER = { 'POOL': 0, 'QF': 1, 'SF': 2, 'F': 3 };
const nextLevelStarted = (m, matches) => {
  const ev = ix.events[m.eventId];
  if (!ev) return false;
  const currentStageLevel = STAGE_ORDER[m.stage] ?? -1;
  // Check if any match in a higher stage has started
  return matches.some(x => x.eventId === ev.id && STAGE_ORDER[x.stage] > currentStageLevel && ['In progress', 'Suspended', 'Completed', 'Confirmed'].includes(x.state));
};
const canRestart = (m, matches) => {
  const ev = ix.events[m.eventId];
  if (!ev) return true;
  if (m.stage === 'POOL' && ev.bracketPublished) return false;
  if (nextLevelStarted(m, matches)) return false;
  return true;
};

export function myMatches(root) {
  const u = session.user, P = S.pub;
  
  // Initialize defaults on first render
  initDefaults();
  
  const tiesMine = P.ties.filter((t) => t.refereeId === u.id && t.state !== 'Completed' && t.entryAId && t.entryBId);
  
  const quick = (m) => ['Ready', 'In progress', 'Suspended', 'Completed'].includes(m.state) && !m.tieId ? h('button', { class: 'btn sm alt rm-quick', title: 'Testing shortcut: generate a random score, save and confirm the result', onclick: async () => { if (confirm(`Generate a RANDOM result for ${m.label} and confirm it? (testing only)`) && await run(() => api('POST', `/api/matches/${m.id}/quick-result`, {}), 'Random result saved and confirmed')) { await load(); rerender(); } } }, '⚡ Random') : null;
  const action = (m) => {
    if (m.state === 'Confirmed' && !canRestart(m, P.matches)) return null;
    const [label, cls] = { 'Ready': ['▶ Start match', ''], 'In progress': ['● Continue scoring', ' live'], 'Suspended': ['⏯ Resume match', ' warn'], 'Completed': ['✓ Review & confirm', ''], 'Confirmed': ['↺ Restart match', ' alt danger'] }[m.state] || [];
    return label ? h('a', { class: 'btn rm-go' + cls, href: '#/score/' + m.id }, label) : null;
  };
  const card = (m) => {
    const c = matchCard(m), a = action(m), q = quick(m);
    if (a || q) c.append(h('div', { class: 'rm-actions', onclick: (e) => e.stopPropagation() }, a, q));
    c.dataset.q = searchText(m);
    c.hidden = !!B.q && !c.dataset.q.includes(B.q);
    return c;
  };

  // Event -> Pool or stage -> Team tie -> Match
  const ev = ix.events[B.event], stages = ev ? [...P.pools.filter((p) => p.eventId === ev.id).map((p) => [p.id, p.name]), ...[...new Set((ev.type === 'team' ? P.ties : P.matches).filter((n) => n.eventId === ev.id && n.stage !== 'POOL').map((n) => n.stage))].map((s) => ['stage:' + s, s])] : [];
  const sel = (key, label, opts) => h('label', null, label, h('select', { value: B[key], onchange: (e) => { B[key] = e.target.value; if (key === 'event') B.stage = B.tie = ''; if (key === 'stage') B.tie = ''; rerender(); } }, h('option', { value: '' }, 'All'), opts.map(([v, t]) => h('option', { value: v, selected: B[key] === v }, t))));
  const inStage = (n) => (B.stage.startsWith('stage:') ? n.stage === B.stage.slice(6) : n.poolId === B.stage);
  const ties = ev?.type === 'team' && B.stage ? P.ties.filter((t) => t.eventId === ev.id && inStage(t)) : [];
  
  // Get ties needing matches (team events with scheduled slots not yet created)
  // Show all non-completed ties for the selected event (or filter by stage if selected)
  const tiesNeedingMatches = ev?.type === 'team' ? P.ties.filter((t) => {
    if (t.eventId !== ev.id) return false;
    if (t.state === 'Completed') return false;
    if (!B.stage) return true; // Show all ties if no stage selected
    if (B.stage.startsWith('stage:')) {
      return t.stage === B.stage.slice(6);
    } else {
      return t.poolId === B.stage;
    }
  }) : [];
  const base = !ev ? P.matches.filter((m) => m.state !== 'Scheduled') : !B.stage ? P.matches.filter((m) => m.eventId === ev.id && m.state !== 'Scheduled') : ev.type === 'team' ? (B.tie ? P.matches.filter((m) => m.tieId === B.tie) : P.matches.filter((m) => m.eventId === ev.id && inStage(m) && m.state !== 'Scheduled')) : P.matches.filter((m) => m.eventId === ev.id && inStage(m));
  const tab = STATUS_TABS.find((t) => t[0] === B.status) || STATUS_TABS[0];
  const list = base.filter(tab[2]).sort(byPriority);

  // Live search filters cards in place so the input keeps focus while typing
  const applySearch = (wrap) => {
    wrap.querySelectorAll('.mc[data-q]').forEach((c) => { c.hidden = !!B.q && !c.dataset.q.includes(B.q); });
    wrap.querySelectorAll('.rm-group').forEach((g) => { g.hidden = !g.querySelector('.mc[data-q]:not([hidden])') && !!g.querySelector('.mc[data-q]'); });
    wrap.querySelector('.rm-empty').hidden = !!wrap.querySelector('.mc[data-q]:not([hidden])');
  };
  const filterCount = [B.event, B.stage, B.tie].filter(Boolean).length;
  const summary = [ev?.name, B.stage && stages.find(([v]) => v === B.stage)?.[1], B.tie && ties.find((t) => t.id === B.tie)?.label].filter(Boolean).join(' · ') || 'All events';

  const toolbar = h('div', { class: 'rm-toolbar' },
    h('div', { class: 'rm-tabs', role: 'tablist' }, STATUS_TABS.map(([key, label, fn]) => {
      const n = base.filter(fn).length;
      return h('button', { type: 'button', role: 'tab', class: 'rm-tab' + (key === tab[0] ? ' on' : ''), 'aria-selected': String(key === tab[0]), onclick: () => { B.status = key; rerender(); } }, label, h('span', { class: 'rm-count' }, n));
    })),
    h('input', { type: 'search', class: 'rm-search', placeholder: 'Search team, player, match, court…', value: B.q, 'aria-label': 'Search matches', oninput: (e) => { B.q = e.target.value.trim().toLowerCase(); applySearch(results); } }));

  const filters = h('details', { class: 'card rm-filters', open: B.open || null, ontoggle: (e) => { B.open = e.target.open; } },
    h('summary', null, h('span', { class: 'rm-ftitle' }, '🏸 Team Match Setup', filterCount ? h('span', { class: 'rm-count' }, filterCount) : null), h('span', { class: 'mut rm-fsum' }, summary)),
    h('div', { class: 'filter-group' },
      sel('event', 'Team Event', P.events.filter((e) => e.type === 'team').map((e) => [e.id, e.name])),
      ev ? sel('stage', 'Pool / stage', stages) : null,
      ties.length ? sel('tie', 'Team tie', ties.map((t) => [t.id, `${t.label}: ${t.entryAId ? entryName(t.entryAId) : '?'} v ${t.entryBId ? entryName(t.entryBId) : '?'}`])) : null),
    h('div', { class: 'rm-factions' },
      B.tie ? h('a', { class: 'btn', href: '#/tie/' + B.tie }, 'Open tie page') : null,
      filterCount ? h('button', { type: 'button', class: 'btn', onclick: () => { B.event = ''; const teamEvent = S.pub.events?.find((e) => e.type === 'team'); if (teamEvent) B.event = teamEvent.id; B.stage = B.tie = ''; rerender(); } }, '🔄 Reset') : null));

  // Create Matches section for team events
  const createMatchesSection = ev?.type === 'team' ? h('div', { class: 'card rm-create-matches' },
    h('h3', null, '📋 Team Ties - Create Matches'),
    h('p', { class: 'mut' }, B.stage ? `Ties in ${stages.find(([v]) => v === B.stage)?.[1] || B.stage}` : `All ties in ${ev.name}. Select a pool/stage to filter.`),
    tiesNeedingMatches.length ? h('div', { class: 'rm-ties-grid' }, tiesNeedingMatches.map((t) => {
      const tieMatches = P.matches.filter((m) => m.tieId === t.id);
      const created = tieMatches.filter((m) => m.state !== 'Scheduled').length;
      const total = (ev.template || []).length;
      const progress = total > 0 ? Math.round((created / total) * 100) : 0;
      const lineupsReady = !!t.lineupSubmitted?.[t.entryAId] && !!t.lineupSubmitted?.[t.entryBId];
      
      return h('div', { class: 'rm-tie-card', onclick: () => go('#/tie/' + t.id) },
        h('div', { class: 'rm-tie-header' },
          h('span', { class: 'rm-tie-label' }, t.label),
          total > 0 ? h('span', { class: 'badge' + (progress === 100 ? ' ok' : progress > 0 ? ' warn' : '') }, `${progress}% Complete`) : null
        ),
        h('div', { class: 'rm-tie-teams' },
          h('span', { class: 'rm-tie-team' }, entryName(t.entryAId) || 'TBD'),
          h('span', { class: 'rm-tie-vs' }, 'vs'),
          h('span', { class: 'rm-tie-team' }, entryName(t.entryBId) || 'TBD')
        ),
        h('div', { class: 'rm-tie-status' },
          lineupsReady ? h('span', { class: 'rm-status-ok' }, '✓ Line-ups ready') : h('span', { class: 'rm-status-warn' }, '⏳ Waiting for line-ups'),
          total > 0 ? h('span', { class: 'mut' }, `${created}/${total} matches created`) : h('span', { class: 'mut' }, 'No template configured')
        )
      );
    })) : h('p', { class: 'mut' }, 'No ties found for the selected filters.')
  ) : null;

  // Group by event (no event chosen) or by pool/stage (event chosen, no stage); flat list otherwise
  const groupKey = !ev ? (m) => ix.events[m.eventId]?.name || 'Unknown' : !B.stage ? groupName : null;
  let groups = groupKey ? [...list.reduce((acc, m) => acc.set(groupKey(m), [...(acc.get(groupKey(m)) || []), m]), new Map())] : [];
  // Sort groups by event order (team first, then singles by creation date)
  if (!ev) {
    const eventOrder = Object.fromEntries(P.events.map((e, i) => [e.name, i]));
    groups.sort(([a], [b]) => (eventOrder[a] ?? 999) - (eventOrder[b] ?? 999));
  }
  const sub = (ms) => (!ev ? [...ms.reduce((acc, m) => acc.set(groupName(m), [...(acc.get(groupName(m)) || []), m]), new Map())] : [[null, ms]]);
  const results = h('div', { class: 'rm-results' },
    groupKey ? groups.map(([name, ms]) => {
      const key = (ev?.id || '') + '|' + name, open = accordionState.get(key) !== false;
      const live = ms.filter(isLive).length;
      return h('section', { class: 'rm-group' },
        h('button', { type: 'button', class: 'rm-ghead' + (open ? ' open' : ''), 'aria-expanded': String(open), onclick: () => { accordionState.set(key, !open); rerender(); } },
          h('span', { class: 'accordion-icon' }, '▸'), h('span', { class: 'rm-gname' }, name),
          live ? h('span', { class: 'badge live' }, live + ' live') : null, h('span', { class: 'rm-count' }, ms.length)),
        open ? sub(ms).map(([pool, pms]) => h('div', null, pool && sub(ms).length > 1 ? h('div', { class: 'rm-sub' }, pool) : null, h('div', { class: 'grid' }, pms.map(card)))) : null);
    }) : h('div', { class: 'grid' }, list.map(card)),
    h('p', { class: 'mut rm-empty', hidden: list.some((m) => !B.q || searchText(m).includes(B.q)) || null }, list.length ? 'No matches match your search.' : `No matches in “${tab[1]}”.`));
  if (B.q) results.querySelectorAll('.rm-group').forEach((g) => { g.hidden = !!g.querySelector('.mc[data-q]') && !g.querySelector('.mc[data-q]:not([hidden])'); });

  put(root, h('h1', null, 'Matches'),
    tiesMine.length ? h('div', null, h('h2', null, 'My team ties'), h('div', { class: 'grid' }, tiesMine.map(tieCard))) : null,
    toolbar, filters, createMatchesSection, results);
}

// ---------------- Scoring console ----------------
export function scoring(root, { id }) {
  const u = session.user, P = S.pub, KEY = 'rallies:' + id, cm = () => ix.matches[id];
  if (!cm()) return put(root, h('p', null, 'Match not found'));
  const local = JSON.parse(localStorage.getItem(KEY) || 'null');
  const st = { rallies: local?.rallies || [], dirty: !!local?.dirty, ver: 0, loaded: !!local?.dirty, dismissed: -1, promptAt: 0, lost: null, editingScore: false };
  const timers = new Set(); let syncing = false, syncEl, tick;
  const save = () => localStorage.setItem(KEY, JSON.stringify({ rallies: st.rallies, dirty: st.dirty }));
  const updSync = () => { if (syncEl) { syncEl.textContent = st.lost ? '⚠ ' + st.lost : st.dirty ? (navigator.onLine ? 'Saving…' : 'Offline - points saved on this device, will sync') : 'All points saved'; syncEl.className = 'sync' + (st.dirty ? ' pend' : ''); } };

  async function sync() {
    if (syncing || !st.dirty || st.lost) return;
    const m = cm();
    if (!m || !m.setup || m.state === 'Ready') {
      console.log('Match not started or in Ready state, skipping sync and clearing local data');
      st.dirty = false;
      st.editingScore = false;
      save();
      localStorage.removeItem(KEY);
      st.rallies = [];
      await load();
      draw();
      return;
    }
    syncing = true;
    try {
      const body = { rallies: st.rallies };
      if (m.state === 'Confirmed') {
        // If we're trying to sync empty rallies to a confirmed match, just clear local state
        if (st.rallies.length === 0) {
          console.log('Clearing empty rallies for confirmed match (no data to sync)');
          st.dirty = false;
          st.editingScore = false;
          save();
          localStorage.removeItem(KEY);
          await load();
          syncing = false;
          updSync();
          return;
        }
        const reason = prompt('Match is confirmed. Enter a reason for correction (e.g., "Score correction", "Data error"):');
        if (!reason) {
          console.log('Sync cancelled for confirmed match (no reason)');
          st.dirty = false;
          save();
          await load();
          syncing = false;
          updSync();
          return;
        }
        body.reason = reason;
      }
      const result = await api('PUT', `/api/matches/${id}/rallies`, body);
      st.dirty = false; st.ver++; save();
      console.log('Sync successful:', result);
      if (result.state) {
        await load();
      }
    } catch (e) { 
      console.error('Sync failed:', e);
      if (e.status === 400 && e.message === 'Match not started') {
        st.dirty = false;
        st.editingScore = false;
        save();
        localStorage.removeItem(KEY);
        st.rallies = [];
        await load();
        draw();
      } else if (e.status === 400 && e.message === 'Corrected rallies must still produce a finished match') {
        console.log('Sync rejected for confirmed match - clearing local data');
        st.dirty = false;
        st.editingScore = false;
        save();
        localStorage.removeItem(KEY);
        st.rallies = [];
        await load();
        draw();
      } else if (e.status === 400 && e.message === 'A reason is required for corrections' && !['organiser', 'admin'].includes(u.role)) {
        console.log('Discarding local rallies for confirmed match (non-organiser)');
        st.dirty = false;
        save();
        localStorage.removeItem(KEY);
        st.rallies = [];
        await load();
      } else if (e.status === 409 || e.status === 403) {
        st.lost = e.message || 'Sync conflict';
      } else {
        st.lost = e.message || 'Sync failed';
      }
    }
    syncing = false; updSync();
    if (st.dirty && !st.lost) timers.add(setTimeout(sync, 3000));
  }
  const onOnline = () => sync(); window.addEventListener('online', onOnline);

  const point = (s) => { const r = E.replay(cm().rules, cm().setup, st.rallies); if (r.over) return; st.rallies.push({ s, t: Date.now() }); st.dirty = true; save(); draw(); sync(); navigator.vibrate?.(12); };
  const undo = () => { if (!st.rallies.length) return; st.rallies.pop(); st.dirty = true; save(); draw(); sync(); };

  async function init() {
    const m = cm();
    if (!m) return;
    if (m.state === 'Ready' || !m.setup) {
      localStorage.removeItem(KEY);
      st.rallies = [];
      st.dirty = false;
      st.editingScore = false;
      st.loaded = true;
      draw();
      return;
    }
    if (m.state === 'Confirmed' && st.dirty && !['organiser', 'admin'].includes(u.role)) {
      console.log('Discarding local rallies for confirmed match (non-organiser)');
      localStorage.removeItem(KEY);
      st.rallies = [];
      st.dirty = false;
    }
    if (!st.loaded) { try { const d = await api('GET', `/api/matches/${id}/rallies`); if (!st.dirty) st.rallies = d.rallies; } catch { /* offline: use local */ } }
    st.loaded = true; draw(); sync();
  }

  function tossForm(m) {
    const dbl = m.sideA.playerIds.length > 1, f = {};
    const pick = (s) => h('label', null, `Starts in right court: ${teamLabel(m, s)}`, (f['rc' + s] = h('select', null, m['side' + s].playerIds.map((p, i) => h('option', { value: i }, playerName(p))))));
    const team = (name) => h('label', null, name, (f[name] = h('select', null, ['A', 'B'].map((s) => h('option', { value: s }, sideLabel(m, s))))));
    const ruleSets = S.pub.ruleSets || [];
    const currentRuleSet = m.ruleSetId || ruleSets.find(rs => rs.id === 'RS-DPS')?.id || ruleSets[0]?.id;
    root.replaceChildren(h('h1', null, `${evOf(m).name} · ${m.label}`), h('p', { class: 'mut' }, `${m.court || ''} ${sideLabel(m, 'A')} vs ${sideLabel(m, 'B')}`),
      h('div', { class: 'card' }, h('h3', null, 'Toss and start'),
        h('div', { class: 'form' }, h('label', null, 'Scoring rules:', h('select', { name: 'ruleSetId' }, 
          ruleSets.map(rs => h('option', { value: rs.id, selected: rs.id === currentRuleSet }, rs.name))
        )), team('Toss won by'), h('label', null, 'Ends: first side on the', (f.ends = h('select', null, h('option', { value: 'left' }, 'left'), h('option', { value: 'right' }, 'right')))), team('First server'),
          dbl ? [pick('A'), pick('B')] : null),
        h('p', null, h('button', { class: 'btn', onclick: async () => {
          const fs = f['First server'].value, tw = f['Toss won by'].value;
          const ruleSetId = document.querySelector('select[name="ruleSetId"]').value;
          const body = { tossWinner: tw, endsA: f.ends.value, firstServer: fs, ruleSetId };
          if (dbl) { const rc = { A: +f.rcA.value, B: +f.rcB.value }; body.srvIdx = rc[fs]; body.rcvIdx = rc[fs === 'A' ? 'B' : 'A']; }
          if (await run(() => api('POST', `/api/matches/${id}/start`, body), 'Match started - you are the scorer')) { st.rallies = []; st.dirty = false; localStorage.removeItem(KEY); await load(); st.loaded = true; draw(); }
        } }, 'Start match'), ' ', h('a', { class: 'btn alt', href: '#/ref' }, 'Back'))));
  }

  function draw() {
    const m = cm(); if (!m) return;
    if (m.state === 'Ready') return tossForm(m);
    if (!m.setup) {
      console.log('Match has no setup, showing toss form');
      return tossForm(m);
    }

    const r = E.replay(m.rules, m.setup, st.rallies), dbl = m.setup.doubles, pl = (s) => m['side' + s].playerIds.map(playerName);
    const who = (s, i) => (dbl ? pl(s)[i] : pl(s)[0] || teamLabel(m, s)), other = r.server === 'A' ? 'B' : 'A';
    const live = m.state === 'In progress' || (m.state === 'Completed' && !r.over);
    const startEdit = () => {
      if (m.state === 'Confirmed' && !['organiser', 'admin'].includes(u.role)) return toast('Score editing not available on confirmed matches for referees', true);
      st.editingScore = true; draw();
    };
    // Each team panel is the tap target; panels mirror the court (team A shown on the end it plays from)
    const panel = (s) => {
      const serving = r.server === s && !r.over, tap = !st.editingScore && !r.over;
      const kids = [
        h('div', { class: 'sc-who' }, m['side' + s].playerIds.length
          ? [pl(s).map((n) => h('div', { class: 'sc-player' }, n)), m.tieId ? h('div', { class: 'sc-team' }, teamLabel(m, s)) : null]
          : h('div', { class: 'sc-player' }, teamLabel(m, s))),
        h('div', { class: 'sc-games' }, 'Games ', h('b', null, r.wins[s])),
        st.editingScore ? h('input', { type: 'number', min: 0, inputmode: 'numeric', value: r.score[s], id: 'edit-score-' + s, class: 'score-input' }) : h('div', { class: 'sc-score' }, r.score[s]),
        h('div', { class: 'sc-serve' + (serving ? '' : ' off') }, serving ? '🏸 Serving' : '\u00a0'),
        tap ? h('div', { class: 'sc-plus' }, live ? 'Tap for +1' : '\u00a0') : null];
      const cls = 'sc-panel ' + s.toLowerCase() + (serving ? ' serving' : '');
      return tap ? h('button', { type: 'button', class: cls, disabled: !live, 'aria-label': 'Point to ' + sideLabel(m, s), onclick: () => point(s) }, kids) : h('div', { class: cls }, kids);
    };
    const saveEdit = async () => {
      const scoreA = parseInt(document.getElementById('edit-score-A').value, 10);
      const scoreB = parseInt(document.getElementById('edit-score-B').value, 10);
      if (isNaN(scoreA) || isNaN(scoreB) || scoreA < 0 || scoreB < 0) {
        toast('Please enter valid scores', true);
        return;
      }
      if (!m.setup || m.state === 'Ready') {
        toast('Match must be started first - complete the toss to begin scoring', true);
        st.editingScore = false;
        draw();
        return;
      }
      if (scoreA === 0 && scoreB === 0 && st.rallies.length === 0) {
        toast('Cannot set score to 0-0 on an active match - use the scoring buttons instead', true);
        return;
      }
      // Simple validation: just check scores are reasonable
      const maxScore = m.rules.points + (m.rules.cap || m.rules.points);
      if (scoreA > maxScore || scoreB > maxScore) {
        toast(`Score cannot exceed ${maxScore} points for this scoring rule`, true);
        return;
      }
      // Build rallies from scratch with the new scores
      const rallies = []; let t = Date.now();
      let x = 0, y = 0;
      while (x < scoreA || y < scoreB) {
        if (x < scoreA) { rallies.push({ s: 'A', t: t++ }); x++; }
        if (y < scoreB) { rallies.push({ s: 'B', t: t++ }); y++; }
      }
      st.rallies = rallies; st.dirty = true; st.editingScore = false; save(); draw();
      try {
        await sync();
        toast('Score updated');
      } catch (e) {
        toast('Failed to update score: ' + (e.message || 'Invalid score for this rule set'), true);
        // Revert on failure
        st.editingScore = true;
        draw();
      }
    };
    syncEl = h('span', { class: 'sync' });
    const rules = m.rules, brk = r.prompt === 'game_end' ? rules.breakSec : r.prompt?.startsWith('interval') ? 60 : 0;
    if (r.prompt && st.promptAt !== st.rallies.length) { st.promptAt = st.rallies.length; st.promptStart = Date.now(); }
    const banner = r.prompt && r.prompt !== 'match_end' && st.dismissed !== st.rallies.length ? h('div', { class: 'banner sc-banner' }, h('span', null, { interval: 'Interval', change_ends: 'Change ends', interval_change_ends: 'Interval and change ends', game_end: 'Game over: change ends' }[r.prompt], brk ? [' - ', h('span', { id: 'cd' }, brk + 's')] : null), h('button', { class: 'btn sm alt', onclick: () => { st.dismissed = st.rallies.length; draw(); } }, 'Dismiss')) : null;
    clearInterval(tick); if (banner && brk) tick = setInterval(() => { const left = Math.max(0, brk - Math.floor((Date.now() - st.promptStart) / 1000)), c = document.getElementById('cd'); if (c) c.textContent = left + 's'; }, 500);
    const inc = { type: 'fault', side: 'A' }, end = { type: 'walkover', winner: 'A', reason: '' };
    const refs = S.pub.referees.filter((x) => x.id !== u.id), hand = { to: refs[0]?.id };
    root.replaceChildren();
    const restartable = canRestart(m, P.matches);
    const restartBtn = () => h('button', { class: 'btn alt red', onclick: () => { if (confirm2('Restart match? This will clear all points and start fresh.')) restartMatch(); } }, '↺ Restart match');
    const order = r.endsA === 'right' ? ['B', 'A'] : ['A', 'B'];
    put(root,
      h('div', { class: 'sc-head' },
        h('a', { class: 'sc-back', href: '#/ref', 'aria-label': 'Back to matches' }, '←'),
        h('div', { class: 'sc-title' }, h('b', null, `${evOf(m).name} · ${m.label}`), h('span', { class: 'mut' }, [m.court, rules.name, m.state].filter(Boolean).join(' · ')))),
      h('div', { class: 'sc-info' },
        h('span', { class: 'sc-chip' }, `Game ${r.gameNo}/${rules.games}`),
        r.games.length ? h('span', { class: 'sc-chip' }, r.games.map((g) => g.join('-')).join('  ')) : null,
        syncEl),
      banner,
      !r.over && !st.editingScore ? h('div', { class: 'sc-servline' }, '🏸 ', h('b', null, who(r.server, r.serverIdx)), ` serves from ${r.court} → `, h('b', null, who(other, r.receiverIdx))) : null,
      h('div', { class: 'sc-board' }, order.map(panel)),
      st.editingScore ? h('div', { class: 'sc-actions two' },
        h('button', { class: 'btn', onclick: saveEdit }, '✓ Save score'),
        h('button', { class: 'btn alt', onclick: () => { st.editingScore = false; draw(); } }, 'Cancel'))
      : r.over ? h('div', { class: 'card sc-result' }, h('h2', null, `🏆 ${teamLabel(m, r.winner)} wins ${r.wins.A}-${r.wins.B}`), h('p', { class: 'mut' }, r.games.map((g) => g.join('-')).join('  ')),
        m.state === 'Confirmed' ? null : h('button', { class: 'btn sc-confirm', onclick: confirm }, '✓ Confirm result'),
        h('div', { class: 'sc-actions two' }, h('button', { class: 'btn alt', onclick: undo }, '↶ Undo last point'), restartable ? restartBtn() : h('span', { class: 'mut' }, 'Match locked (next level started)')))
      : h('div', { class: 'sc-actions' },
        h('button', { class: 'btn alt', onclick: undo, disabled: !st.rallies.length }, '↶ Undo'),
        m.state === 'Suspended' ? h('button', { class: 'btn', onclick: async () => { if (await run(() => api('POST', `/api/matches/${id}/start`, {}))) { await load(); draw(); } } }, '▶ Resume') : h('button', { class: 'btn alt', onclick: async () => { await sync(); if (await run(() => api('POST', `/api/matches/${id}/suspend`, {}))) { await load(); draw(); } } }, '⏸ Suspend'),
        h('button', { class: 'btn alt', onclick: startEdit }, '✎ Edit')),
      m.state === 'Completed' && m.result && m.result.type !== 'normal' ? h('div', { class: 'card' }, h('p', null, `Result recorded: ${m.result.type}, winner ${sideLabel(m, m.result.winner)}`), h('button', { class: 'btn sc-confirm', onclick: confirm }, '✓ Confirm result')) : null,
      h('details', { class: 'card sc-more', open: st.more || null, ontoggle: (e) => { st.more = e.target.open; } }, h('summary', null, 'More options', h('span', { class: 'mut' }, 'Incidents · End early · Hand over' + (restartable && !r.over ? ' · Restart' : ''))),
        h('h4', null, 'Faults, cards, injury, shuttle'),
        h('div', { class: 'form' }, h('label', null, 'Type', h('select', { onchange: (e) => (inc.type = e.target.value) }, ['fault', 'yellow card', 'red card', 'injury timeout', 'shuttle change'].map((x) => h('option', null, x)))), h('label', null, 'Side', h('select', { onchange: (e) => (inc.side = e.target.value) }, ['A', 'B'].map((s) => h('option', { value: s }, sideLabel(m, s))))),
          h('button', { class: 'btn', onclick: () => run(() => api('POST', `/api/matches/${id}/incident`, inc), 'Logged') }, 'Add')),
        h('h4', null, 'End match early (walkover, retirement, disqualification)'),
        h('div', { class: 'form' }, h('label', null, 'Result', h('select', { onchange: (e) => (end.type = e.target.value) }, ['walkover', 'retired', 'disqualified'].map((x) => h('option', null, x)))), h('label', null, 'Winner', h('select', { onchange: (e) => (end.winner = e.target.value) }, ['A', 'B'].map((s) => h('option', { value: s }, sideLabel(m, s))))), h('label', null, 'Reason', h('input', { oninput: (e) => (end.reason = e.target.value) })),
          h('button', { class: 'btn red', onclick: async () => { await sync(); if (confirm2('End the match as ' + end.type + '?') && (await run(() => api('POST', `/api/matches/${id}/end`, end), 'Recorded - confirm the result'))) { await load(); draw(); } } }, 'Record')),
        refs.length ? [h('h4', null, 'Hand over to another referee'), h('div', { class: 'form' }, h('label', null, 'Referee', h('select', { onchange: (e) => (hand.to = e.target.value) }, refs.map((x) => h('option', { value: x.id }, x.name)))), h('button', { class: 'btn alt', onclick: async () => { await sync(); if (await run(() => api('POST', `/api/matches/${id}/handover`, { toUserId: hand.to }), 'Handed over')) { await load(); go('#/ref'); } } }, 'Hand over'))] : null,
        restartable && !r.over ? [h('h4', null, 'Restart'), restartBtn()] : null),
      h('p', { class: 'sc-foot' }, h('a', { href: '#/ref' }, '← My matches'), ' · ', h('a', { href: '#/match/' + id }, 'Public view')));
    updSync();
  }
  const confirm2 = (t) => window.confirm(t);
  
  async function restartMatch() {
    await sync();
    const ruleSets = S.pub.ruleSets || [];
    const currentRuleSet = cm().ruleSetId || ruleSets.find(rs => rs.id === 'RS-DPS')?.id || ruleSets[0]?.id;
    
    // Show a simple form with rule set selector
    const form = h('div', { style: 'max-width: 400px; margin: 20px auto;' }, 
      h('div', { class: 'card' }, 
        h('h3', null, 'Restart match'),
        h('p', { class: 'mut' }, 'This will clear all points and start fresh. Optionally change scoring rules.'),
        h('div', { class: 'form' },
          h('label', null, 'Scoring rules:', h('select', { id: 'restart-ruleset' },
            ruleSets.map(rs => h('option', { value: rs.id, selected: rs.id === currentRuleSet }, rs.name))
          ))
        ),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async () => {
          const ruleSetId = document.getElementById('restart-ruleset').value;
          const body = ruleSetId && ruleSetId !== currentRuleSet ? { ruleSetId } : {};
          try {
            await api('POST', `/api/matches/${id}/restart`, body);
            st.rallies = [];
            st.dirty = false;
            localStorage.removeItem(KEY);
            await load();
            draw();
            toast('Match restarted');
          } catch (e) {
            toast('Failed to restart: ' + e.message, true);
          }
        } }, 'Restart'), h('button', { class: 'btn alt', onclick: draw }, 'Cancel'))
      )
    );
    root.replaceChildren(form);
  }
  
  async function confirm() {
    await sync();
    if (st.dirty) return toast('Unable to sync - please check your connection and try again', true);
    if (st.lost) return toast('Sync conflict: ' + st.lost, true);
    const m = cm();
    if (m.state !== 'Completed') return toast('Match must be completed before confirming', true);
    try {
      if (await run(() => api('POST', `/api/matches/${id}/confirm`, {}), 'Result confirmed')) { 
        localStorage.removeItem(KEY); 
        await load(); 
        go('#/match/' + id); 
      }
    } catch (e) {
      toast('Failed to confirm: ' + (e.message || 'Unknown error'), true);
    }
  }

  init();
  return () => { clearInterval(tick); timers.forEach(clearTimeout); window.removeEventListener('online', onOnline); if (st.dirty) sync(); };
}
