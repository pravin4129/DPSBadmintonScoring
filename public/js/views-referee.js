import * as E from './engine.js';
import { put, h, api, session, run, toast, fail } from './util.js';
import { S, ix, go, load, entryName, playerName, evOf, sideLabel, teamLabel, isLive } from './store.js';
import { matchCard, tieCard } from './views-public.js';

const rerender = () => window.dispatchEvent(new Event('rerender'));
const B = { event: '', stage: '', tie: '' };
const accordionState = new Map();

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
  const tiesMine = P.ties.filter((t) => t.refereeId === u.id && t.state !== 'Completed' && t.entryAId && t.entryBId);
  
  const quick = (m) => ['Ready', 'In progress', 'Suspended', 'Completed'].includes(m.state) && !m.tieId ? h('button', { class: 'btn sm alt', style: 'margin-left:6px', title: 'Testing shortcut: generate a random score, save and confirm the result', onclick: async () => { if (confirm(`Generate a RANDOM result for ${m.label} and confirm it? (testing only)`) && await run(() => api('POST', `/api/matches/${m.id}/quick-result`, {}), 'Random result saved and confirmed')) { await load(); rerender(); } } }, '⚡ Random result & confirm') : null;
  
  const withBtn = (m) => h('div', null, matchCard(m), ['Ready', 'In progress', 'Suspended', 'Completed', 'Confirmed'].includes(m.state) && (m.state !== 'Confirmed' || canRestart(m, P.matches)) ? h('a', { class: 'btn sm' + (m.state === 'Confirmed' ? ' red' : ''), href: '#/score/' + m.id }, m.state === 'Ready' ? 'Open / start' : m.state === 'Confirmed' ? 'Restart match' : 'Continue') : null, quick(m));
  put(root, h('h1', null, 'Matches'));

  // Event -> Pool or stage -> Team tie -> Match
  const ev = ix.events[B.event], stages = ev ? [...P.pools.filter((p) => p.eventId === ev.id).map((p) => [p.id, p.name]), ...[...new Set((ev.type === 'team' ? P.ties : P.matches).filter((n) => n.eventId === ev.id && n.stage !== 'POOL').map((n) => n.stage))].map((s) => ['stage:' + s, s])] : [];
  const sel = (key, label, opts) => h('label', null, label, h('select', { value: B[key], onchange: (e) => { B[key] = e.target.value; if (key === 'event') B.stage = B.tie = ''; if (key === 'stage') B.tie = ''; rerender(); } }, h('option', { value: '' }, 'Select…'), opts.map(([v, t]) => h('option', { value: v, selected: B[key] === v }, t))));
  const inStage = (n) => (B.stage.startsWith('stage:') ? n.stage === B.stage.slice(6) : n.poolId === B.stage);
  const ties = ev?.type === 'team' && B.stage ? P.ties.filter((t) => t.eventId === ev.id && inStage(t)) : [];
  const list = !ev ? P.matches.filter((m) => m.state !== 'Scheduled') : !B.stage ? P.matches.filter((m) => m.eventId === ev.id && m.state !== 'Scheduled') : ev.type === 'team' ? (B.tie ? P.matches.filter((m) => m.tieId === B.tie) : P.matches.filter((m) => m.eventId === ev.id && inStage(m) && m.state !== 'Scheduled')) : P.matches.filter((m) => m.eventId === ev.id && inStage(m));
  
  // Group matches by event and pool when no event is selected, or by pool when event selected but no pool
  const groupedMatches = !ev ? (() => {
    const eventGroups = new Map();
    list.forEach(m => {
      const evName = ix.events[m.eventId]?.name || 'Unknown';
      if (!eventGroups.has(evName)) eventGroups.set(evName, []);
      const poolName = m.poolId ? (S.pub.pools.find(p => p.id === m.poolId)?.name || 'Unknown') : (m.stage || 'Unknown');
      eventGroups.get(evName).push({ poolName, match: m });
    });
    return Array.from(eventGroups.entries()).map(([evName, items]) => {
      const poolMap = new Map();
      items.forEach(item => {
        if (!poolMap.has(item.poolName)) poolMap.set(item.poolName, []);
        poolMap.get(item.poolName).push(item.match);
      });
      return {
        evName,
        pools: Array.from(poolMap.entries()).map(([poolName, matches]) => ({ poolName, matches }))
      };
    });
  })() : !B.stage ? (() => {
    // Event selected but no pool selected - group by pool
    const poolMap = new Map();
    list.forEach(m => {
      const poolName = m.poolId ? (S.pub.pools.find(p => p.id === m.poolId)?.name || 'Unknown') : (m.stage || 'Unknown');
      if (!poolMap.has(poolName)) poolMap.set(poolName, []);
      poolMap.get(poolName).push(m);
    });
    return [{
      evName: ev.name,
      pools: Array.from(poolMap.entries()).map(([poolName, matches]) => ({ poolName, matches }))
    }];
  })() : [{ matches: list }];
  
  put(root, h('h2', null, 'Browse matches'),
    h('div', { class: 'card' },
      h('h3', null, 'Filters'),
      h('p', { class: 'mut' }, 'Select an event to narrow down matches, then optionally choose a pool or stage.'),
      h('div', { style: 'display: flex; gap: 12px; margin-top: 12px' },
        sel('event', 'Event', P.events.map((e) => [e.id, e.name])),
        ev ? sel('stage', 'Pool / stage', stages) : null,
        ties.length ? sel('tie', 'Team tie', ties.map((t) => [t.id, `${t.label}: ${t.entryAId ? entryName(t.entryAId) : '?'} v ${t.entryBId ? entryName(t.entryBId) : '?'}`])) : null
      ),
      B.tie ? h('p', null, h('a', { href: '#/tie/' + B.tie }, 'Open tie page (create matches)')) : null
    ),
    groupedMatches.some(g => (ev && !B.stage) ? g.pools?.some(p => p.matches.length) : !ev ? g.pools?.some(p => p.matches.length) : g.matches.length) ? h('div', null, groupedMatches.map(g => {
      if (!ev || (ev && !B.stage)) {
        const evKey = g.evName;
        const evExpanded = accordionState.get(evKey) !== false;
        return h('div', null,
          h('h3', { style: 'margin-top: 20px; cursor: pointer; display: flex; align-items: center; gap: 8px', onclick: () => { accordionState.set(evKey, !evExpanded); rerender(); } }, 
            h('span', { style: 'font-size: 18px; transition: transform 0.2s; transform: ' + (evExpanded ? 'rotate(90deg)' : 'rotate(-90deg)') }, '▾'),
            h('span', null, g.evName + ' (' + (Array.isArray(g.pools) ? g.pools.reduce((sum, p) => sum + (p.matches ? p.matches.length : 0), 0) : 0) + ')')
          ),
          evExpanded ? (g.pools.map(p => {
            const poolKey = evKey + '||' + p.poolName;
            const poolExpanded = accordionState.get(poolKey) !== false;
            return h('div', null,
              h('h4', { style: 'margin-left: 12px; margin-top: 12px; cursor: pointer; display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--mut)', onclick: () => { accordionState.set(poolKey, !poolExpanded); rerender(); } },
                h('span', { style: 'font-size: 14px; transition: transform 0.2s; transform: ' + (poolExpanded ? 'rotate(90deg)' : 'rotate(-90deg)') }, '▾'),
                h('span', null, p.poolName + ' (' + (p.matches ? p.matches.length : 0) + ')')
              ),
              poolExpanded ? h('div', { class: 'grid' }, p.matches.map(withBtn)) : null
            );
          })) : null
        );
      }
      return h('div', { class: 'grid' }, g.matches.map(withBtn));
    })) : h('p', { class: 'mut' }, 'No matches to show'));

  // Team ties
  if (tiesMine.length) put(root, h('h2', null, 'My team ties'), h('div', { class: 'grid' }, tiesMine.map(tieCard)));
}

// ---------------- Scoring console ----------------
export function scoring(root, { id }) {
  const u = session.user, KEY = 'rallies:' + id, cm = () => ix.matches[id];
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
    const team = (s) => h('div', { class: 'team' }, h('div', { class: 'nm' }, r.server === s && !r.over ? h('span', { class: 'dot' }) : null, sideLabel(m, s)), h('div', { class: 'gwn' }, r.wins[s]),
      st.editingScore ? h('div', { class: 'big' },
        h('input', { type: 'number', min: 0, value: r.score[s], id: 'edit-score-' + s, class: 'score-input' })
      ) : h('div', { class: 'big editable-score', onclick: () => { 
        if (m.state === 'Confirmed' && !['organiser', 'admin'].includes(u.role)) {
          toast('Score editing not available on confirmed matches for referees', true);
          return;
        }
        st.editingScore = true; draw(); 
      } }, r.score[s])
    );
    const live = m.state === 'In progress' || (m.state === 'Completed' && !r.over);
    syncEl = h('span', { class: 'sync' });
    const rules = m.rules, brk = r.prompt === 'game_end' ? rules.breakSec : r.prompt?.startsWith('interval') ? 60 : 0;
    if (r.prompt && st.promptAt !== st.rallies.length) { st.promptAt = st.rallies.length; st.promptStart = Date.now(); }
    const banner = r.prompt && r.prompt !== 'match_end' && st.dismissed !== st.rallies.length ? h('div', { class: 'banner' }, { interval: 'Interval', change_ends: 'Change ends', interval_change_ends: 'Interval and change ends', game_end: 'Game over: change ends' }[r.prompt], brk ? [' - ', h('span', { id: 'cd' }, brk + 's')] : null, ' ', h('button', { class: 'btn sm alt', onclick: () => { st.dismissed = st.rallies.length; draw(); } }, 'Dismiss')) : null;
    clearInterval(tick); if (banner && brk) tick = setInterval(() => { const left = Math.max(0, brk - Math.floor((Date.now() - st.promptStart) / 1000)), c = document.getElementById('cd'); if (c) c.textContent = left + 's'; }, 500);
    const inc = { type: 'fault', side: 'A' }, end = { type: 'walkover', winner: 'A', reason: '' };
    const refs = S.pub.referees.filter((x) => x.id !== u.id), hand = { to: refs[0]?.id };
    root.replaceChildren();
    put(root,
      h('div', { class: 'row sp' }, h('b', null, `${evOf(m).name} · ${m.label}`), h('span', { class: 'mut' }, `${m.court || ''} · ${rules.name} · ${m.state}`)),
      h('div', { class: 'sb' }, team('A'), team('B')),
      h('div', { class: 'row sp' }, syncEl, h('span', { class: 'mut' }, `Game ${r.gameNo}/${rules.games} · Team A on ${r.endsA}`)),
      st.editingScore ? h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => {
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
        } }, 'Save'), h('button', { class: 'btn alt', onclick: () => { st.editingScore = false; draw(); } }, 'Cancel')
      ) : null,
      banner,
      r.over ? h('div', { class: 'card' }, h('h2', null, `Match finished: ${sideLabel(m, r.winner)} wins ${r.wins.A}-${r.wins.B}`), h('p', { class: 'mut' }, r.games.map((g) => g.join('-')).join('  ')),
        h('div', { class: 'row' }, 
          m.state === 'Confirmed' ? null : h('button', { class: 'btn', onclick: confirm }, 'Confirm result'),
          h('button', { class: 'btn alt', onclick: undo }, 'Undo last point'),
          canRestart(m, P.matches) ? h('button', { class: 'btn alt red', onclick: () => { if (confirm2('Restart match? This will clear all points and start fresh.')) restartMatch(); } }, 'Restart match') : h('span', { class: 'mut' }, 'Match locked (next level started)')
        ))
        : [h('p', { class: 'mut' }, `Serving: ${who(r.server, r.serverIdx)} from the ${r.court} court · Receiving: ${who(other, r.receiverIdx)}`),
          h('div', { class: 'pts' }, h('button', { class: 'a', disabled: !live, onclick: () => point('A') }, '+1 ', sideLabel(m, 'A')), h('button', { class: 'b', disabled: !live, onclick: () => point('B') }, '+1 ', sideLabel(m, 'B'))),
          h('div', { class: 'row' }, h('button', { class: 'btn alt', onclick: undo, disabled: !st.rallies.length }, '↶ Undo'),
            m.state === 'Suspended' ? h('button', { class: 'btn', onclick: async () => { if (await run(() => api('POST', `/api/matches/${id}/start`, {}))) { await load(); draw(); } } }, 'Resume') : h('button', { class: 'btn alt', onclick: async () => { await sync(); if (await run(() => api('POST', `/api/matches/${id}/suspend`, {}))) { await load(); draw(); } } }, 'Suspend'), canRestart(m, P.matches) ? h('button', { class: 'btn alt red', onclick: () => { if (confirm2('Restart match? This will clear all points and start fresh.')) restartMatch(); } }, 'Restart match') : null)],
      r.games.length && !r.over ? h('p', { class: 'mut' }, 'Games: ' + r.games.map((g) => g.join('-')).join('  ')) : null,
      h('details', { class: 'card' }, h('summary', null, 'Faults, cards, injury, shuttle'),
        h('div', { class: 'form' }, h('label', null, 'Type', h('select', { onchange: (e) => (inc.type = e.target.value) }, ['fault', 'yellow card', 'red card', 'injury timeout', 'shuttle change'].map((x) => h('option', null, x)))), h('label', null, 'Side', h('select', { onchange: (e) => (inc.side = e.target.value) }, ['A', 'B'].map((s) => h('option', { value: s }, sideLabel(m, s))))),
          h('button', { class: 'btn', onclick: () => run(() => api('POST', `/api/matches/${id}/incident`, inc), 'Logged') }, 'Add'))),
      h('details', { class: 'card' }, h('summary', null, 'End match early (walkover, retirement, disqualification)'),
        h('div', { class: 'form' }, h('label', null, 'Result', h('select', { onchange: (e) => (end.type = e.target.value) }, ['walkover', 'retired', 'disqualified'].map((x) => h('option', null, x)))), h('label', null, 'Winner', h('select', { onchange: (e) => (end.winner = e.target.value) }, ['A', 'B'].map((s) => h('option', { value: s }, sideLabel(m, s))))), h('label', null, 'Reason', h('input', { oninput: (e) => (end.reason = e.target.value) })),
          h('button', { class: 'btn red', onclick: async () => { await sync(); if (confirm2('End the match as ' + end.type + '?') && (await run(() => api('POST', `/api/matches/${id}/end`, end), 'Recorded - confirm the result'))) { await load(); draw(); } } }, 'Record'))),
      refs.length ? h('details', { class: 'card' }, h('summary', null, 'Hand over to another referee'), h('div', { class: 'form' }, h('label', null, 'Referee', h('select', { onchange: (e) => (hand.to = e.target.value) }, refs.map((x) => h('option', { value: x.id }, x.name)))), h('button', { class: 'btn alt', onclick: async () => { await sync(); if (await run(() => api('POST', `/api/matches/${id}/handover`, { toUserId: hand.to }), 'Handed over')) { await load(); go('#/ref'); } } }, 'Hand over'))) : null,
      m.state === 'Completed' && m.result && m.result.type !== 'normal' ? h('div', { class: 'card' }, h('p', null, `Result recorded: ${m.result.type}, winner ${sideLabel(m, m.result.winner)}`), h('button', { class: 'btn', onclick: confirm }, 'Confirm result')) : null,
      h('p', null, h('a', { href: '#/ref' }, '← My matches'), ' · ', h('a', { href: '#/match/' + id }, 'Public view')));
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
