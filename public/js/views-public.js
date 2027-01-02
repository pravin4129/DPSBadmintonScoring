import * as E from './engine.js';
import { put, h, api, session, run, fmtTime } from './util.js';
import { S, ix, go, load, entryName, playerName, evOf, sideLabel, teamLabel, isLive, stateLabel, follows, unit, sideStats, tableEl } from './store.js';

const link = (href, text) => h('a', { href }, text);
const badge = (m) => h('span', { class: 'badge' + (isLive(m) ? ' live' : m.state === 'Confirmed' ? ' ok' : '') }, isLive(m) ? (m.state === 'Suspended' ? 'Suspended' : 'LIVE') : stateLabel(m));
const rerender = () => window.dispatchEvent(new Event('rerender'));

// Helper to get stage label and pool info
const getStageInfo = (m) => {
  const tie = m.tieId ? ix.ties[m.tieId] : null;
  const stage = tie?.stage || m.stage;
  let stageLabel = '';
  let poolInfo = '';
  
  if (stage) {
    if (stage === 'POOL') {
      const pool = m.poolId ? ix.pools[m.poolId] : (tie?.poolId ? ix.pools[tie.poolId] : null);
      poolInfo = pool ? pool.name : '';
      stageLabel = 'Pool';
    } else if (stage === 'QF') {
      stageLabel = 'QF';
    } else if (stage === 'SF') {
      stageLabel = 'SF';
    } else if (stage === 'F') {
      stageLabel = 'Final';
    } else {
      stageLabel = stage;
    }
  }
  
  return { stageLabel, poolInfo };
};

// ---------- Match card ----------
export function matchCard(m) {
  const ev = evOf(m), live = isLive(m), u = unit(m), fol = follows.get();
  const { stageLabel, poolInfo } = getStageInfo(m);
  const row = (s) => {
    const i = s === 'A' ? 0 : 1, eid = m['side' + s].entryId;
    const gw = live ? m.live?.wins?.[s] : u ? u.games.filter((g) => g[i] > g[1 - i]).length : '';
    return h('div', { class: 'side' + (m.state === 'Confirmed' && m.winner === s ? ' win' : '') },
      live && m.live?.server === s ? h('span', { class: 'dot', title: 'Serving' }) : null,
      h('span', { class: 'n' }, sideLabel(m, s)),
      eid ? h('button', { class: 'star' + (fol.has(eid) ? ' on' : ''), title: 'Follow', onclick: (e) => { e.stopPropagation(); follows.toggle(eid); rerender(); } }, '★') : null,
      h('span', { class: 'gw' }, gw), h('span', { class: 'pt' }, live ? m.live?.score?.[s] ?? 0 : ''));
  };
  const stageBadge = stageLabel ? h('span', { class: 'badge stage' }, poolInfo ? `${stageLabel} ${poolInfo}` : stageLabel) : null;
  return h('div', { class: 'card mc click', onclick: () => go('#/match/' + m.id), style: 'cursor:pointer' },
    h('div', { class: 'meta' }, h('span', null, `${ev?.name || ''} · ${m.label}`), h('span', null, [m.court, fmtTime(m.time)].filter(Boolean).join(' · ')), badge(m), stageBadge),
    row('A'), row('B'),
    u && !live ? h('div', { class: 'mut' }, u.games.map((g) => g.join('-')).join('  '), u.type && u.type !== 'normal' ? ` (${stateLabel(m)})` : '') : null,
    live && m.scorerName ? h('div', { class: 'mut' }, `Scorer: ${m.scorerName}`) : null);
}
export function tieCard(t) {
  const ev = ix.events[t.eventId], nm = (s) => (t['entry' + s + 'Id'] ? entryName(t['entry' + s + 'Id']) : t['ph' + s] || 'TBD');
  return h('div', { class: 'card mc', style: 'cursor:pointer', onclick: () => go('#/tie/' + t.id) },
    h('div', { class: 'meta' }, h('span', null, `${ev?.name} · ${t.label}`), h('span', null, [t.court, fmtTime(t.time)].filter(Boolean).join(' · ')), h('span', { class: 'badge' + (t.state === 'Completed' ? ' ok' : '') }, t.state)),
    h('div', { class: 'side' + (t.winner === 'A' ? ' win' : '') }, h('span', { class: 'n' }, nm('A')), h('span', { class: 'pt' }, t.entryAId ? t.score?.A : '')),
    h('div', { class: 'side' + (t.winner === 'B' ? ' win' : '') }, h('span', { class: 'n' }, nm('B')), h('span', { class: 'pt' }, t.entryBId ? t.score?.B : '')),
    t.entryAId && t.entryBId ? h('div', { class: 'mut' }, `Line-ups: ${entryName(t.entryAId)} ${t.lineup?.A ? '✓' : '…'} · ${entryName(t.entryBId)} ${t.lineup?.B ? '✓' : '…'}`) : null);
}

// ---------- Live board ----------
const F = { event: '', pool: '', court: '', entry: '', player: '', mine: false, open: false, tab: 'next' };
const eventAccordionState = new Map();

// Scoreboard-style card for a match in play: names, finished games, current points
export function liveCard(m) {
  const ev = evOf(m), L = m.live || {}, fol = follows.get(), games = L.games || [];
  const { stageLabel, poolInfo } = getStageInfo(m);
  const row = (s) => {
    const i = s === 'A' ? 0 : 1, side = m['side' + s], o = s === 'A' ? 'B' : 'A', pts = L.score?.[s] ?? 0;
    return h('div', { class: 'lc-row' + (L.server === s ? ' srv' : '') },
      h('span', { class: 'lc-dot', title: L.server === s ? 'Serving' : '' }),
      h('div', { class: 'lc-who' },
        side.playerIds.length ? [h('div', { class: 'lc-pl' }, side.playerIds.map(playerName).join(' / ')), m.tieId ? h('div', { class: 'lc-team' }, teamLabel(m, s)) : null] : h('div', { class: 'lc-pl' }, teamLabel(m, s))),
      side.entryId ? h('button', { class: 'star' + (fol.has(side.entryId) ? ' on' : ''), title: 'Follow', onclick: (e) => { e.stopPropagation(); follows.toggle(side.entryId); rerender(); } }, '★') : null,
      h('div', { class: 'lc-games' }, games.map((g) => h('span', { class: g[i] > g[1 - i] ? 'w' : '' }, g[i]))),
      h('div', { class: 'lc-pts' + (pts > (L.score?.[o] ?? 0) ? ' lead' : '') }, pts));
  };
  const note = [`Game ${L.gameNo || 1}`, L.prompt && L.prompt !== 'match_end' ? L.prompt.replace(/_/g, ' ') : null, m.scorerName ? `Scorer: ${m.scorerName}` : null].filter(Boolean).join(' · ');
  const stageBadge = stageLabel ? h('span', { class: 'badge stage' }, poolInfo ? `${stageLabel} ${poolInfo}` : stageLabel) : null;
  return h('div', { class: 'card lc' + (m.state === 'Suspended' ? ' susp' : ''), onclick: () => go('#/match/' + m.id) },
    h('div', { class: 'lc-top' }, badge(m), stageBadge, h('span', { class: 'lc-ev' }, `${ev?.name || ''} · ${m.label}`), m.court ? h('span', { class: 'lc-court' }, m.court) : null),
    row('A'), row('B'),
    h('div', { class: 'lc-foot' }, note));
}

export function liveBoard(root) {
  const P = S.pub, fol = follows.get();
  const pass = (m) => {
    const ids = [m.sideA.entryId, m.sideB.entryId], pl = [...m.sideA.playerIds, ...m.sideB.playerIds];
    return (!F.event || m.eventId === F.event) && (!F.pool || m.poolId === F.pool) && (!F.court || m.court === F.court) && (!F.entry || ids.includes(F.entry)) && (!F.player || pl.includes(F.player)) &&
      (!F.mine || ids.some((i) => fol.has(i)) || pl.some((p) => fol.has(p)));
  };
  const sel = (key, opts, label) => h('label', null, label, h('select', { value: F[key], onchange: (e) => { F[key] = e.target.value; if (key === 'event') F.pool = ''; rerender(); } }, h('option', { value: '' }, 'All'), opts.map(([v, t]) => h('option', { value: v, selected: F[key] === v }, t))));
  const ms = P.matches.filter(pass);
  const live = ms.filter(isLive), next = ms.filter((m) => m.state === 'Ready').sort((a, b) => (a.time || 'z').localeCompare(b.time || 'z')).slice(0, 12);
  const done = ms.filter((m) => m.state === 'Confirmed').sort((a, b) => (b.confirmedAt || '').localeCompare(a.confirmedAt || '')).slice(0, 8);
  const ties = P.ties.filter((t) => t.entryAId && t.entryBId && t.state !== 'Completed' && (!F.event || t.eventId === F.event) && (!F.pool || t.poolId === F.pool) && (!F.court || t.court === F.court) && (!F.entry || [t.entryAId, t.entryBId].includes(F.entry)) && !F.player && (!F.mine || [t.entryAId, t.entryBId].some((i) => fol.has(i)))).slice(0, 8);
  live.sort((a, b) => (a.state === 'Suspended') - (b.state === 'Suspended') || (a.court || 'z').localeCompare(b.court || 'z', undefined, { numeric: true }));
  const active = ['event', 'pool', 'court', 'entry', 'player'].filter((k) => F[k]);
  const names = { event: (v) => ix.events[v]?.name, pool: (v) => P.pools.find((p) => p.id === v)?.name, court: (v) => v, entry: (v) => entryName(v), player: (v) => playerName(v) };
  const clear = (k) => { F[k] = ''; if (k === 'event') F.pool = ''; rerender(); };
  const tabs = [['next', 'Up next', next, matchCard], ['ties', 'Team ties', ties, tieCard], ['done', 'Results', done, matchCard]].filter((t) => t[2].length);
  const tab = tabs.find((t) => t[0] === F.tab) || tabs[0];

  // Group live matches by event, then by tie
  // For team events, include all matches (completed, live, pending) for each tie
  const groupedLive = live.reduce((acc, m) => {
    const eventId = m.eventId || 'no-event';
    const tieId = m.tieId || 'no-tie';
    const ev = ix.events[eventId];
    
    if (!acc[eventId]) {
      acc[eventId] = {
        event: ev || { id: eventId, name: 'Unknown Event' },
        ties: {}
      };
    }
    
    if (!acc[eventId].ties[tieId]) {
      const tie = ix.ties[tieId];
      // For team events, include all matches for the tie
      const isTeamEvent = ev && ev.type === 'team';
      const matchesToShow = isTeamEvent && tieId !== 'no-tie'
        ? P.matches.filter(match => match.tieId === tieId)
        : [m];
      
      acc[eventId].ties[tieId] = {
        tie: tie,
        matches: matchesToShow,
        teamA: tie ? entryName(tie.entryAId) || tie.phA : (m.sideA.entryId ? entryName(m.sideA.entryId) : 'Team A'),
        teamB: tie ? entryName(tie.entryBId) || tie.phB : (m.sideB.entryId ? entryName(m.sideB.entryId) : 'Team B'),
        winsA: 0,
        winsB: 0
      };
      
      // Calculate wins/losses for this tie
      const allTieMatches = P.matches.filter(match => match.tieId === tieId && match.state === 'Confirmed');
      allTieMatches.forEach(match => {
        if (match.winner === 'A') acc[eventId].ties[tieId].winsA++;
        if (match.winner === 'B') acc[eventId].ties[tieId].winsB++;
      });
    }
    
    return acc;
  }, {});

  // Component for tie group with win/loss display
  const tieGroupCard = (eventId, tieId, group) => {
    const { tie, matches, teamA, teamB, winsA, winsB } = group;
    const totalMatches = winsA + winsB;
    
    // Separate matches by state
    const liveMatches = matches.filter(isLive);
    const completedMatches = matches.filter(m => m.state === 'Confirmed');
    const pendingMatches = matches.filter(m => ['Ready', 'Scheduled'].includes(m.state));
    
    return h('div', { class: 'lb-tie-group' },
      h('div', { class: 'lb-tie-header' },
        h('div', { class: 'lb-tie-teams' },
          h('span', { class: 'lb-tie-team' }, teamA),
          h('span', { class: 'lb-tie-vs' }, 'vs'),
          h('span', { class: 'lb-tie-team' }, teamB)
        ),
        h('div', { class: 'lb-tie-score' },
          h('span', { class: 'lb-tie-wins wins-a' }, winsA),
          h('span', { class: 'lb-tie-sep' }, '-'),
          h('span', { class: 'lb-tie-wins wins-b' }, winsB),
          totalMatches > 0 ? h('span', { class: 'lb-tie-total mut' }, `(${totalMatches} matches)`) : null
        )
      ),
      liveMatches.length ? h('div', null,
        h('h4', { class: 'lb-match-section-title' }, 'Live Matches'),
        h('div', { class: 'lb-tie-matches' }, liveMatches.map(liveCard))
      ) : null,
      completedMatches.length ? h('div', null,
        h('h4', { class: 'lb-match-section-title' }, 'Completed Matches'),
        h('div', { class: 'lb-tie-matches' }, completedMatches.map(matchCard))
      ) : null,
      pendingMatches.length ? h('div', null,
        h('h4', { class: 'lb-match-section-title' }, 'Pending Matches'),
        h('div', { class: 'lb-tie-matches' }, pendingMatches.map(matchCard))
      ) : null
    );
  };

  // Component for event group
  const eventGroupCard = (eventId, group) => {
    const { event, ties } = group;
    const tieEntries = Object.entries(ties);
    const evKey = eventId;
    const evExpanded = eventAccordionState.get(evKey) !== false;
    
    return h('div', { class: 'lb-event-group' },
      h('div', { class: 'lb-event-header', style: 'cursor: pointer; user-select: none;', onclick: () => { eventAccordionState.set(evKey, !evExpanded); rerender(); } },
        h('div', { style: 'display: flex; align-items: center; gap: 8px;' },
          h('span', { class: 'lb-accordion-icon', style: 'font-size: 12px; transition: transform 0.2s; transform: ' + (evExpanded ? 'rotate(90deg)' : 'rotate(-90deg)') }, '▾'),
          h('h3', { class: 'lb-event-name', style: 'margin: 0;' }, event.name)
        ),
        h('span', { class: 'badge' }, `${tieEntries.length} tie${tieEntries.length !== 1 ? 's' : ''}`)
      ),
      evExpanded ? h('div', { class: 'lb-event-ties' }, tieEntries.map(([tieId, group]) => tieGroupCard(eventId, tieId, group))) : null
    );
  };

  put(root,
    h('div', { class: 'lb-head' }, h('h1', null, 'Live board'), live.length ? h('span', { class: 'badge live' }, `${live.length} live`) : null),
    h('div', { class: 'lb-bar' },
      h('div', { class: 'lb-seg' },
        h('button', { type: 'button', class: !F.mine ? 'on' : '', onclick: () => { F.mine = false; rerender(); } }, 'All matches'),
        h('button', { type: 'button', class: F.mine ? 'on' : '', onclick: () => { F.mine = true; rerender(); } }, `★ Following (${fol.size})`)),
      h('details', { class: 'lb-filters', open: F.open || null, ontoggle: (e) => { F.open = e.target.open; } },
        h('summary', null, '⚙ Filters', active.length ? h('span', { class: 'rm-count' }, active.length) : null),
        h('div', { class: 'lb-fgrid' },
          sel('event', P.events.map((e) => [e.id, e.name]), 'Event'),
          sel('pool', P.pools.filter((p) => !F.event || p.eventId === F.event).map((p) => [p.id, `${ix.events[p.eventId]?.name} · ${p.name}`]), 'Pool'),
          sel('court', P.tournament.courts.map((c) => [c, c]), 'Court'),
          sel('entry', P.entries.filter((e) => !F.event || e.eventId === F.event).map((e) => [e.id, e.name]), 'Team / pair'),
          sel('player', P.players.map((p) => [p.id, p.name]), 'Player')))),
    active.length ? h('div', { class: 'lb-chips' }, active.map((k) => h('button', { type: 'button', class: 'lb-chip', title: 'Remove filter', onclick: () => clear(k) }, names[k](F[k]) || F[k], ' ✕')),
      active.length > 1 ? h('button', { type: 'button', class: 'lb-chip clear', onclick: () => { active.forEach((k) => (F[k] = '')); rerender(); } }, 'Clear all') : null) : null,
    h('h2', { class: 'lb-sec' }, h('span', { class: 'lb-pulse' }), `Live now`, h('span', { class: 'rm-count' }, live.length)),
    live.length ? h('div', { class: 'lb-live-grouped' }, Object.entries(groupedLive).map(([eventId, group]) => eventGroupCard(eventId, group))) : h('div', { class: 'card lb-empty mut' }, F.mine || active.length ? 'No live matches for these filters.' : 'No matches running right now.'),
    tabs.length ? [
      h('div', { class: 'tabs lb-tabs' }, tabs.map(([k, label, list]) => h('button', { type: 'button', class: k === tab[0] ? 'on' : '', onclick: () => { F.tab = k; rerender(); } }, label, ' ', h('span', { class: 'rm-count' }, list.length)))),
      h('div', { class: 'grid' }, tab[2].map(tab[3]))] : null);
}

// ---------- Events ----------
export function events(root) {
  put(root, h('h1', null, 'Events'), h('div', { class: 'grid' }, S.pub.events.map((e) => {
    const n = S.pub.entries.filter((x) => x.eventId === e.id).length, live = S.pub.matches.filter((m) => m.eventId === e.id && isLive(m)).length;
    return h('a', { class: 'card', href: '#/event/' + e.id, style: 'color:inherit' }, h('div', { class: 'row sp' }, h('b', null, e.name), h('span', { class: 'badge ' + (e.status === 'Running' ? 'ok' : '') }, e.status)),
      h('div', { class: 'mut' }, `${e.type}${e.gender !== 'open' ? ' · ' + e.gender : ''}${e.minAge != null || e.maxAge != null ? ` · age ${e.minAge ?? 0}-${e.maxAge ?? '∞'}` : ''} · ${n} entries${live ? ` · ${live} live` : ''}`));
  })));
  if (!S.pub.events.length) put(root, h('p', { class: 'mut' }, 'No events yet.'));
}

export const standingsFor = (ev, pool) => E.standings(pool.entryIds, E.poolUnits(ev, pool.id, S.pub.matches, S.pub.ties), { team: ev.type === 'team', order: ev.rankOrder, lots: pool.lots });
export function standingsTable(ev, pool) {
  const rows = standingsFor(ev, pool), team = ev.type === 'team';
  return tableEl(`${ev.name}-${pool.name}`, ['#', team ? 'Team' : 'Name', 'P', 'W', 'L', ...(team ? ['Matches +/-'] : []), 'Games for', 'Games against', 'Points for', 'Points against'],
    rows.map((r) => [r.rank, h('a', { href: '#/entry/' + r.id }, entryName(r.id)), r.p, r.w, r.l, ...(team ? [`${r.mw}-${r.ml}`] : []), r.gw, r.gl, r.pf, r.pa]));
}

let evTab = 'Pools';
function projectBracket(pools) {
  const q = (p) => p.qualifiers ?? 2, maxQ = Math.max(0, ...pools.map(q)), seeds = [];
  for (let r = 0; r < maxQ; r++) pools.forEach((p) => { if (r < q(p)) seeds.push({ label: p.name.replace(/^Pools*/i, '') + (r + 1), poolId: p.id }); });
  const n = seeds.length; if (n < 2 || n > 16) return null;
  let size = 2; while (size < n) size *= 2;
  const slots = E.seedOrder(size).map((x) => seeds[x - 1] || null);
  for (let i = 0; i < size; i += 2) {
    const a = slots[i], b = slots[i + 1];
    if (a && b && a.poolId === b.poolId) for (let j = 0; j < size; j += 2) {
      const c = slots[j], d = slots[j + 1];
      if (j !== i && c && d && d.poolId !== a.poolId && c.poolId !== b.poolId) { [slots[i + 1], slots[j + 1]] = [d, b]; break; }
    }
  }
  const out = []; let prev = null, count = size / 2, round = 0;
  while (count >= 1) {
    const stage = E.stageName(count), cur = [];
    for (let i = 0; i < count; i++) {
      const label = stage === 'F' ? 'F' : stage + (i + 1);
      if (round === 0) { const a = slots[2 * i], b = slots[2 * i + 1]; cur.push(a && b ? { label, round: 1, A: a.label, B: b.label } : null); }
      else {
        const node = { label, round: round + 1 };
        ['A', 'B'].forEach((side, j) => { const child = prev[2 * i + j]; node[side] = child ? 'Winner of ' + child.label : (slots[2 * (2 * i + j)] || slots[2 * (2 * i + j) + 1])?.label || 'TBD'; });
        cur.push(node);
      }
    }
    out.push(...cur.filter(Boolean)); prev = cur; count /= 2; round++;
  }
  return out;
}
const projectedNote = () => h('p', { class: 'mut' }, 'Projected from pool positions (A1 = winner of Pool A, A2 = runner-up, ...). Teams are filled in once pool play is complete - TBD until then.');

export function eventPage(root, { id }) {
  const ev = ix.events[id]; if (!ev) return put(root, h('p', null, 'Event not found'));
  const nodes = ev.type === 'team' ? S.pub.ties : S.pub.matches, mine = nodes.filter((n) => n.eventId === id);
  const tabs = ['Pools', 'Leaderboard', 'Bracket', 'Fixtures', 'Leaders'];
  const body = h('div');
  const card = (n) => (ev.type === 'team' ? tieCard(n) : matchCard(n));
  const show = {
    Pools: () => {
      const pools = S.pub.pools.filter((p) => p.eventId === id);
      body.append(...(pools.length ? pools.flatMap((p) => [h('h3', null, link('#/pool/' + p.id, p.name), h('span', { class: 'mut' }, `  top ${p.qualifiers} qualify`)), standingsTable(ev, p)]) : [h('p', { class: 'mut' }, 'Pools not created yet.')]));
    },
    Leaderboard: () => {
      const pools = S.pub.pools.filter((p) => p.eventId === id);
      if (!pools.length) {
        body.append(h('p', { class: 'mut' }, 'Pools not created yet.'));
        return;
      }
      const team = ev.type === 'team';
      body.append(h('p', { class: 'mut' }, 'Comprehensive standings across all pools. Top teams qualify for knockout stage.'));
      pools.forEach((pool) => {
        const rows = standingsFor(ev, pool);
        const qualifiers = pool.qualifiers ?? 2;
        const hasCompletedMatches = rows.some((r) => r.p > 0);
        const totalEntries = pool.entryIds.length;
        const playedMatches = rows.reduce((sum, r) => sum + r.p, 0);
        const progress = totalEntries > 0 ? Math.round((playedMatches / (totalEntries * (totalEntries - 1) / 2)) * 100) : 0;
        body.append(
          h('div', { class: 'leaderboard-pool' },
            h('div', { class: 'leaderboard-header' },
              h('h3', null, pool.name),
              hasCompletedMatches ? h('span', { class: 'badge ok' }, `${progress}% Complete`) : h('span', { class: 'badge' }, 'No matches yet')
            ),
            tableEl(`${ev.name}-${pool.name}-lb`,
              ['#', team ? 'Team' : 'Name', 'P', 'W', 'L', ...(team ? ['Matches +/-'] : []), 'Games +/-', 'Points +/-', hasCompletedMatches ? 'Status' : ''],
              rows.map((r) => [
                r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank,
                h('a', { href: '#/entry/' + r.id }, entryName(r.id)),
                r.p,
                r.w,
                r.l,
                ...(team ? [`${r.mw}-${r.ml}`] : []),
                `${r.gw}-${r.gl}`,
                `${r.pf}-${r.pa}`,
                hasCompletedMatches ? (r.rank <= qualifiers ? h('span', { class: 'badge winner' }, '✓ Qualified') : h('span', { class: 'badge' }, 'Eliminated')) : ''
              ])
            )
          )
        );
        
        // Add cross-table for team events
        if (team && totalEntries > 1) {
          const poolTies = S.pub.ties.filter((t) => t.poolId === pool.id && t.entryAId && t.entryBId);
          const entries = pool.entryIds.map((eid) => ({ id: eid, name: entryName(eid) }));
          
          // Build cross-table matrix
          const crossTable = entries.map((rowEntry) => {
            const rowCells = [h('b', null, rowEntry.name)];
            entries.forEach((colEntry) => {
              if (rowEntry.id === colEntry.id) {
                rowCells.push(h('td', { style: 'background: var(--line); font-weight: bold;' }, '—'));
              } else {
                const tie = poolTies.find((t) => 
                  (t.entryAId === rowEntry.id && t.entryBId === colEntry.id) ||
                  (t.entryAId === colEntry.id && t.entryBId === rowEntry.id)
                );
                
                // Calculate tie score from individual matches
                if (tie) {
                  const tieMatches = S.pub.matches.filter((m) => m.tieId === tie.id && m.state === 'Confirmed');
                  const isRowA = tie.entryAId === rowEntry.id;
                  const rowSide = isRowA ? 'A' : 'B';
                  
                  // Count match wins for each team
                  let rowWins = 0;
                  let colWins = 0;
                  tieMatches.forEach((m) => {
                    const matchSide = m.sideA.entryId === rowEntry.id ? 'A' : m.sideB.entryId === rowEntry.id ? 'B' : null;
                    if (matchSide === rowSide && m.winner === matchSide) rowWins++;
                    else if (m.winner) colWins++;
                  });
                  
                  const score = rowWins;
                  const oppScore = colWins;
                  const totalMatches = rowWins + colWins;
                  
                  if (totalMatches > 0) {
                    const result = rowWins > colWins ? 'W' : (colWins > rowWins ? 'L' : 'D');
                    const color = result === 'W' ? 'var(--g)' : (result === 'L' ? '#dc2626' : '#6b7280');
                    rowCells.push(h('td', { style: `color: ${color}; font-weight: 700;` }, `${result} ${score}–${oppScore}`));
                  } else {
                    rowCells.push(h('td', { class: 'mut' }, '—'));
                  }
                } else {
                  rowCells.push(h('td', { class: 'mut' }, '—'));
                }
              }
            });
            return h('tr', null, rowCells);
          });
          
          // Build header row
          const headerCells = [h('th', null, 'Team')];
          entries.forEach((entry) => {
            headerCells.push(h('th', null, entry.name));
          });
          
          body.append(
            h('div', { class: 'leaderboard-pool', style: 'margin-top: 24px;' },
              h('div', { class: 'leaderboard-header' },
                h('h3', null, `${pool.name} - Head-to-Head`),
                h('span', { class: 'badge' }, 'Cross Table')
              ),
              h('div', { class: 'scroll' },
                h('table', { class: 'tbl cross-table' },
                  h('thead', null, h('tr', null, headerCells)),
                  h('tbody', null, crossTable)
                )
              )
            )
          );
        }
      });
    },
    Bracket: () => {
      const ko = mine.filter((n) => n.stage !== 'POOL');
      if (!ko.length) {
        const pj = projectBracket(S.pub.pools.filter((p) => p.eventId === id));
        if (!pj) return body.append(h('p', { class: 'mut' }, 'Knockout bracket not available yet.'));
        const rs = [...new Set(pj.map((n) => n.round))].sort((a, b) => a - b);
        return body.append(projectedNote(), h('div', { class: 'bracket' }, rs.map((r) => h('div', { class: 'bcol' }, pj.filter((n) => n.round === r).map((n) => h('div', { class: 'bnode' }, h('div', { class: 'mut' }, n.label, ' (TBD)'), ['A', 'B'].map((x) => h('div', { class: 'side' }, h('span', { class: 'n' }, n[x])))))))));
      }
      if (!ev.bracketPublished) body.append(h('p', { class: 'badge warn' }, 'Draft - only visible to the organiser'));
      const rounds = [...new Set(ko.map((n) => n.round))].sort((a, b) => a - b);
      body.append(h('div', { class: 'bracket' }, rounds.map((r) => h('div', { class: 'bcol' }, ko.filter((n) => n.round === r).map((n) => {
        const t = ev.type === 'team', nm = (s) => (t ? (n['entry' + s + 'Id'] ? entryName(n['entry' + s + 'Id']) : n['ph' + s] || 'TBD') : teamLabel(n, s));
        const sc = (s) => (t ? n.score?.[s] : n.winner === s ? '✓' : '');
        return h('div', { class: 'bnode', style: 'cursor:pointer', onclick: () => go((t ? '#/tie/' : '#/match/') + n.id) }, h('div', { class: 'mut' }, n.label, ' ', t ? '' : badge(n)),
          ['A', 'B'].map((s) => h('div', { class: 'side' + (n.winner === s ? ' win' : '') }, h('span', { class: 'n' }, nm(s)), h('span', { class: 'pt' }, sc(s)))));
      })))));
    },
    Fixtures: () => {
      const pools = S.pub.pools.filter((p) => p.eventId === id);
      if (!mine.length) body.append(h('p', { class: 'mut' }, 'No fixtures yet.'));
      for (const p of pools) { const l = mine.filter((n) => n.poolId === p.id); if (l.length) body.append(h('h3', null, p.name), h('div', { class: 'grid' }, l.map(card))); }
      const ko = mine.filter((n) => n.stage !== 'POOL');
      if (ko.length) body.append(h('h3', null, 'Knockout'), h('div', { class: 'grid' }, ko.map(card)));
      else { const pj = projectBracket(pools); if (pj) body.append(h('h3', null, 'Knockout (TBD)'), projectedNote(), h('div', { class: 'grid' }, pj.map((n) => h('div', { class: 'card' }, h('div', { class: 'mut' }, n.label, ' · TBD'), h('div', null, h('b', null, n.A), ' vs ', h('b', null, n.B)))))); }
    },
    Leaders: () => {
      if (ev.type === 'team') {
        // For team events, show tie-level stats + individual game stats
        const rows = S.pub.entries.filter((e) => e.eventId === id).map((e) => {
          // Tie-level statistics - only count completed ties
          const teamTies = S.pub.ties.filter((t) => t.eventId === id && (t.entryAId === e.id || t.entryBId === e.id));
          const tiesPlayed = teamTies.filter((t) => t.state === 'Completed').length;
          const teamSide = (t) => (t.entryAId === e.id ? 'A' : 'B');
          const tiesWon = teamTies.filter((t) => t.state === 'Completed' && t.winner === teamSide(t)).length;
          const tiesLost = teamTies.filter((t) => t.state === 'Completed' && t.winner && t.winner !== teamSide(t)).length;
          
          // Individual match statistics
          const st = sideStats(S.pub.matches.filter((m) => m.eventId === id), (m) => (m.sideA.entryId === e.id ? 'A' : m.sideB.entryId === e.id ? 'B' : null));
          
          return { e, st, tiesPlayed, tiesWon, tiesLost };
        }).sort((a, b) => b.tiesWon - a.tiesWon || b.st.gw - a.st.gw || b.st.won - a.st.won);
        
        body.append(tableEl(ev.name + '-leaders', ['#', 'Entry', 'Ties Won', 'Ties Lost', 'Ties Played', 'Games Won', 'Matches Won', 'Points For'], rows.map((r, i) => [
          i + 1,
          link('#/entry/' + r.e.id, r.e.name),
          r.tiesWon,
          r.tiesLost,
          r.tiesPlayed,
          r.st.gw,
          r.st.won,
          r.st.pf
        ])));
      } else {
        // For individual events, show individual match statistics
        const rows = S.pub.entries.filter((e) => e.eventId === id).map((e) => ({ e, st: sideStats(S.pub.matches.filter((m) => m.eventId === id), (m) => (m.sideA.entryId === e.id ? 'A' : m.sideB.entryId === e.id ? 'B' : null)) })).sort((a, b) => b.st.won - a.st.won || b.st.gw - a.st.gw);
        body.append(tableEl(ev.name + '-leaders', ['#', 'Entry', 'Matches won', 'Played', 'Games won', 'Points for'], rows.map((r, i) => [i + 1, link('#/entry/' + r.e.id, r.e.name), r.st.won, r.st.played, r.st.gw, r.st.pf])));
      }
    },
  };
  show[evTab]?.();
  put(root, h('h1', null, ev.name, ' ', h('span', { class: 'badge' }, ev.status)), h('div', { class: 'tabs' }, tabs.map((t) => h('button', { class: t === evTab ? 'on' : '', onclick: () => { evTab = t; rerender(); } }, t))), body);
}

export function poolPage(root, { id }) {
  const p = ix.pools[id]; if (!p) return put(root, h('p', null, 'Pool not found')); const ev = ix.events[p.eventId];
  const nodes = (ev.type === 'team' ? S.pub.ties : S.pub.matches).filter((n) => n.poolId === id);
  put(root, h('h1', null, `${ev.name} · ${p.name}`), standingsTable(ev, p), h('h2', null, 'Fixtures & results'), h('div', { class: 'grid' }, nodes.map((n) => (ev.type === 'team' ? tieCard(n) : matchCard(n)))));
}

// ---------- Tie ----------
export function tiePage(root, { id }) {
  const t = ix.ties[id]; if (!t) return put(root, h('p', null, 'Tie not found'));
  const ev = ix.events[t.eventId], u = session.user;
  const order = (ev.template || E.DEFAULT_TEMPLATE).map((s) => s.id);
  const rank = (m) => { const i = order.indexOf(m.slot); return i < 0 ? order.length : i; };
  const ms = S.pub.matches.filter((m) => m.tieId === id).sort((a, b) => rank(a) - rank(b) || String(a.slot).localeCompare(String(b.slot)));
  const nm = (s) => (t['entry' + s + 'Id'] ? entryName(t['entry' + s + 'Id']) : t['ph' + s] || 'TBD');
  const canCreate = u && (u.role === 'organiser' || u.role === 'referee' || u.role === 'admin');
  const ruleSets = S.pub.ruleSets || [];
  const defaultRuleSet = ev.ruleSetId || ruleSets.find(rs => rs.id === 'RS-DPS')?.id || ruleSets[0]?.id;
  const submitted = (s) => !!(t.lineup?.[s] || t.lineupSubmitted?.[t['entry' + s + 'Id']]);
  const lineupsReady = submitted('A') && submitted('B');
  const created = ms.filter((m) => m.state !== 'Scheduled').length;
  const side = (s) => h('div', { class: 'tie-side' + (t.winner === s ? ' win' : '') },
    h('div', { class: 'tie-name' }, nm(s)),
    h('span', { class: 'lu-pill' + (submitted(s) ? ' ok' : '') }, submitted(s) ? '✓ Line-up in' : 'Line-up pending'));

  const slotCard = (m) => {
    const type = m.slot.slice(0, 2);
    return h('div', { class: 'card slot-card' },
      h('div', { class: 'slot-head' },
        h('div', { class: 'slot-title' }, h('span', { class: 'slot-chip t-' + type.toLowerCase() }, m.slot), h('b', null, E.TYPE_NAMES[type] || type)),
        canCreate ? null : h('span', { class: 'badge' }, 'Not created')),
      canCreate ? h('div', { class: 'slot-create' },
        h('select', { id: 'rules-' + m.id, 'aria-label': 'Rules for ' + m.slot }, ruleSets.map((rs) => h('option', { value: rs.id, selected: rs.id === defaultRuleSet }, rs.name))),
        h('button', { class: 'btn sm', disabled: !lineupsReady, title: lineupsReady ? '' : 'Both line-ups are needed first', onclick: async () => {
          const ruleSetId = document.getElementById('rules-' + m.id).value;
          if (await run(() => api('POST', `/api/ties/${id}/create-match`, { slot: m.slot, ruleSetId }), 'Match created')) { await load(); rerender(); }
        } }, 'Create match')) : null);
  };

  put(root,
    h('div', { class: 'card tie-head' },
      h('div', { class: 'mut tie-meta' }, [ev.name, t.label, t.court, fmtTime(t.time)].filter(Boolean).join(' · ')),
      h('div', { class: 'tie-board' }, side('A'),
        h('div', { class: 'tie-score' }, h('span', null, t.score?.A ?? 0), h('small', null, '–'), h('span', null, t.score?.B ?? 0)),
        side('B')),
      t.winner ? h('div', { class: 'tie-winner' }, h('span', { class: 'badge winner' }, `Winner: ${nm(t.winner)}`)) : null,
      h('div', { class: 'mut tie-progress' }, `${created} of ${ms.length} matches created`)),
    t.needsDecision && u?.role === 'organiser' ? h('div', { class: 'card' }, 'Tie level on matches, games and points. ', h('button', { class: 'btn sm', onclick: () => decide(t, 'A') }, `${nm('A')} wins`), ' ', h('button', { class: 'btn sm', onclick: () => decide(t, 'B') }, `${nm('B')} wins`)) : null,
    canCreate && !lineupsReady ? h('div', { class: 'banner tie-note' }, 'Matches can be created once both teams submit their line-ups.') : null,
    h('p', { class: 'mut' }, 'Players are revealed for a match only when it is created.'),
    h('div', { class: 'slot-list' }, ms.map((m) => (m.state === 'Scheduled' ? slotCard(m) : matchCard(m)))));
}
async function decide(t, w) { const reason = prompt('Reason / how decided (e.g. deciding match played)?'); if (reason && (await run(() => api('POST', `/api/ties/${t.id}/winner`, { winner: w, reason }), 'Saved'))) { await load(); rerender(); } }

// ---------- Match page ----------
const rallyCache = {};
export function matchPage(root, { id }) {
  const m = ix.matches[id]; if (!m) return put(root, h('p', null, 'Match not found'));
  const ev = evOf(m), live = isLive(m), u = unit(m), L = m.live, user = session.user, box = h('div');
  const dbl = m.sideA.playerIds.length > 1;
  const pl = (s) => m['side' + s].playerIds.map(playerName);
  const who = (s, i) => (dbl ? pl(s)[i] : pl(s)[0] || teamLabel(m, s)), other = L?.server === 'A' ? 'B' : 'A';
  const games = u?.games || L?.games || [];
  const rules = m.rules || {};
  const order = L?.endsA === 'right' ? ['B', 'A'] : ['A', 'B'];
  // Spectator panel (no tap-to-score)
  const panel = (s) => {
    const serving = L?.server === s && live;
    const kids = [
      h('div', { class: 'sc-who' },
        m['side' + s].playerIds.length ? pl(s).map((n) => h('div', { class: 'sc-player' }, n)) : null,
        h('div', { class: m['side' + s].playerIds.length ? 'sc-team' : 'sc-player' }, teamLabel(m, s))),
      h('div', { class: 'sc-games' }, 'Games ', h('b', null, L?.wins?.[s] ?? 0)),
      h('div', { class: 'sc-score' }, L?.score?.[s] ?? 0),
      h('div', { class: 'sc-serve' + (serving ? '' : ' off') }, serving ? '🏸 Serving' : '\u00a0')];
    const cls = 'sc-panel ' + s.toLowerCase() + (serving ? ' serving' : '');
    return h('div', { class: cls }, kids);
  };
  const banner = L?.prompt && L.prompt !== 'match_end' ? h('div', { class: 'banner sc-banner' }, h('span', null, { interval: 'Interval', change_ends: 'Change ends', interval_change_ends: 'Interval and change ends', game_end: 'Game over: change ends' }[L.prompt]), h('button', { class: 'btn sm alt', onclick: () => { } }, 'Dismiss')) : null;

  put(root,
    h('div', { class: 'sc-head' },
      h('a', { class: 'sc-back', href: '#/', 'aria-label': 'Back to live board' }, '←'),
      h('div', { class: 'sc-title' }, h('b', null, `${ev?.name} · ${m.label}`), h('span', { class: 'mut' }, [m.court, rules.name, m.state].filter(Boolean).join(' · ')))),
    h('div', { class: 'sc-info' },
      h('span', { class: 'sc-chip' }, `Game ${L?.gameNo || 1}/${rules.games || 3}`),
      games.length ? h('span', { class: 'sc-chip' }, games.map((g) => g.join('-')).join('  ')) : null),
    banner,
    live && L ? h('div', { class: 'sc-servline' }, '🏸 ', h('b', null, who(L.server, L.serverIdx)), ` serves from ${L.court} → `, h('b', null, who(other, L.receiverIdx))) : null,
    h('div', { class: 'sc-board' }, order.map(panel)),
    m.state === 'Confirmed' && m.result?.type !== 'normal' ? h('div', { class: 'card sc-result' }, h('p', { class: 'badge warn' }, `${stateLabel(m)}${m.result.reason ? ': ' + m.result.reason : ''}`)) : null,
    user && ['referee', 'organiser', 'admin'].includes(user.role) && ['Ready', 'In progress', 'Suspended', 'Completed'].includes(m.state) ? h('div', { class: 'sc-actions' }, h('a', { class: 'btn', href: '#/score/' + id }, m.state === 'Ready' ? '▶ Open scoring console' : '● Resume scoring')) : null,
    user && ['organiser', 'admin'].includes(user.role) && m.state === 'Confirmed' ? h('div', { class: 'sc-actions' }, h('a', { class: 'btn alt red', href: '#/score/' + id }, '↺ Restart / correct match')) : null,
    live && m.scorerName ? h('div', { class: 'sc-foot' }, h('span', { class: 'mut' }, `Scorer: ${m.scorerName}`)) : null,

    h('h2', null, 'Match statistics'), box);
  if (!(m.live?.count || m.state === 'Confirmed')) return box.append(h('p', { class: 'mut' }, 'Statistics appear once play starts.'));
  const draw = (rallies) => {
    const r = E.replay(m.rules, m.setup, rallies), st = E.matchStats(rallies, r);
    const pts = r.hist.map((x, i) => [i, x.a - x.b]), mx = Math.max(5, ...pts.map((p) => Math.abs(p[1]))), W = 300, Hh = 80;
    const poly = pts.map(([i, v]) => `${(i / Math.max(1, pts.length - 1)) * W},${Hh / 2 - (v / mx) * (Hh / 2 - 4)}`).join(' ');
    box.replaceChildren(h('div', { class: 'row' }, h('div', { class: 'card grow' }, h('b', null, 'Longest run'), h('div', null, `${teamLabel(m, 'A')}: ${st.longestRun.A}`), h('div', null, `${teamLabel(m, 'B')}: ${st.longestRun.B}`)),
      h('div', { class: 'card grow' }, h('b', null, 'Current streak'), h('div', null, st.currentStreak.s ? `${teamLabel(m, st.currentStreak.s)}: ${st.currentStreak.n} point(s)` : '-')), h('div', { class: 'card grow' }, h('b', null, 'Time played'), h('div', null, st.minutes + ' min')), h('div', { class: 'card grow' }, h('b', null, 'Rallies'), h('div', null, rallies.length))),
      h('div', { class: 'card' }, h('div', { class: 'mut' }, `Point-by-point lead (up = ${teamLabel(m, 'A')}, down = ${teamLabel(m, 'B')})`), pts.length > 1 ? svg(W, Hh, poly) : h('span', { class: 'mut' }, 'Not enough points yet')));
  };
  const cached = rallyCache[id]; if (cached && cached.n === (m.live?.count ?? -1)) draw(cached.r);
  else api('GET', `/api/matches/${id}/rallies`).then((d) => { rallyCache[id] = { n: d.rallies.length, r: d.rallies }; draw(d.rallies); }).catch(() => {});
}
function svg(W, H, poly) {
  const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'); s.setAttribute('viewBox', `0 0 ${W} ${H}`); s.setAttribute('style', 'width:100%;height:100px');
  const base = document.createElementNS(ns, 'line'); base.setAttribute('x1', 0); base.setAttribute('x2', W); base.setAttribute('y1', H / 2); base.setAttribute('y2', H / 2); base.setAttribute('stroke', '#ccc');
  const pl = document.createElementNS(ns, 'polyline'); pl.setAttribute('points', poly); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', '#0b6b4f'); pl.setAttribute('stroke-width', 2);
  s.append(base, pl); return s;
}

// ---------- Player / entry pages ----------
const statCards = (st) => h('div', { class: 'row' }, [['Played', st.played], ['Won', st.won], ['Lost', st.lost], ['Games won/lost', `${st.gw}/${st.gl}`], ['Points won/lost', `${st.pf}/${st.pa}`], ['Points per game', st.ppg], ['Longest win streak', st.best]].map(([k, v]) => h('div', { class: 'card grow' }, h('div', { class: 'mut' }, k), h('b', { style: 'font-size:20px' }, v))));
const histTable = (name, st) => tableEl(name + '-history', ['Event', 'Match', 'Opponent', 'Result', 'Games'], st.history.map(({ m, s, u }) => [ix.events[m.eventId]?.name, link('#/match/' + m.id, m.label), sideLabel(m, s === 'A' ? 'B' : 'A'), u.live ? 'LIVE' : u.winner === s ? `Won${u.type && u.type !== 'normal' ? ' (' + u.type + ')' : ''}` : `Lost${u.type && u.type !== 'normal' ? ' (' + u.type + ')' : ''}`, u.games.map((g) => (s === 'A' ? g.join('-') : [...g].reverse().join('-'))).join(', ')]));

const eventResultsAccordionState = new Map();
let eventResultsSelectedEvent = '';
let eventResultsRoot = null;

export function eventResults(root) {
  eventResultsRoot = root;
  const events = S.pub.events || [];
  
  root.replaceChildren();
  
  const headerEl = h('div', null,
    h('h1', null, 'Event Results'),
    h('div', { class: 'card form' }, h('label', null, 'Select event', h('select', { value: eventResultsSelectedEvent, onchange: (e) => { eventResultsSelectedEvent = e.target.value; eventResults(root); } },
      h('option', { value: '' }, 'All events'),
      ...events.map(e => h('option', { value: e.id }, e.name))
    )))
  );
  
  const resultsEl = renderEventResultsEl(eventResultsSelectedEvent);
  
  put(root, headerEl, resultsEl);
}

function renderEventResultsEl(eventId) {
  const entries = S.pub.entries || [];
  const ties = S.pub.ties || [];
  const matches = S.pub.matches || [];
  const events = S.pub.events || [];
  
  const filteredEntries = eventId ? entries.filter(e => e.eventId === eventId) : entries;
  const filteredTies = eventId ? ties.filter(t => t.eventId === eventId) : ties;
  const filteredMatches = eventId ? matches.filter(m => m.eventId === eventId) : matches;
  
  // If no event selected, group results by event
  if (!eventId) {
    const eventGroups = events.map(ev => {
      const evEntries = entries.filter(e => e.eventId === ev.id);
      const evTies = ties.filter(t => t.eventId === ev.id);
      const evMatches = matches.filter(m => m.eventId === ev.id);
      return {
        event: ev,
        entries: evEntries,
        ties: evTies,
        matches: evMatches
      };
    });
    
    return h('div', null, eventGroups.map(g => {
      const evKey = g.event.id;
      const evExpanded = eventResultsAccordionState.get(evKey) !== false;
      const { teamsEl, playersEl } = calculateResults(g.entries, g.ties, g.matches, g.event);
      
      return h('div', null,
        h('h3', { style: 'margin-top: 20px; cursor: pointer; display: flex; align-items: center; gap: 8px', onclick: () => { eventResultsAccordionState.set(evKey, !evExpanded); eventResults(eventResultsRoot); } },
          h('span', { style: 'font-size: 18px; transition: transform 0.2s; transform: ' + (evExpanded ? 'rotate(90deg)' : 'rotate(-90deg)') }, '▾'),
          h('span', null, g.event.name + ' (' + g.entries.length + ' entries)')
        ),
        evExpanded ? h('div', null, g.event.type === 'team' ? teamsEl : null, playersEl) : null
      );
    }));
  }
  
  const { teamsEl, playersEl } = calculateResults(filteredEntries, filteredTies, filteredMatches, eventId ? ix.events[eventId] : null);
  
  return h('div', null, eventId && ix.events[eventId]?.type !== 'team' ? null : teamsEl, playersEl);
}

function calculateResults(entries, ties, matches, event) {
  // Calculate team results
  const teamResults = {};
  ties.forEach(t => {
    if (!t.entryAId || !t.entryBId) return;
    
    const entryA = entries.find(e => e.id === t.entryAId);
    const entryB = entries.find(e => e.id === t.entryBId);
    
    if (!teamResults[t.entryAId]) teamResults[t.entryAId] = { name: entryA?.name || 'Unknown', matches: 0, wins: 0, losses: 0, achievements: new Set() };
    if (!teamResults[t.entryBId]) teamResults[t.entryBId] = { name: entryB?.name || 'Unknown', matches: 0, wins: 0, losses: 0, achievements: new Set() };
    
    teamResults[t.entryAId].matches++;
    teamResults[t.entryBId].matches++;
    
    if (t.winner === 'A') {
      teamResults[t.entryAId].wins++;
      teamResults[t.entryBId].losses++;
    } else if (t.winner === 'B') {
      teamResults[t.entryBId].wins++;
      teamResults[t.entryAId].losses++;
    }
    
    // Track achievements (only highest stage achievement)
    if (t.state === 'Completed') {
      if (t.stage === 'F') {
        // Final: Winner and Runner-up (highest achievements)
        if (t.winner === 'A') {
          teamResults[t.entryAId].achievements.clear();
          teamResults[t.entryAId].achievements.add('Winner');
          teamResults[t.entryBId].achievements.clear();
          teamResults[t.entryBId].achievements.add('Runner-up');
        } else if (t.winner === 'B') {
          teamResults[t.entryBId].achievements.clear();
          teamResults[t.entryBId].achievements.add('Winner');
          teamResults[t.entryAId].achievements.clear();
          teamResults[t.entryAId].achievements.add('Runner-up');
        }
      } else if (t.stage === 'SF') {
        // Semi-final: only if not already Winner/Runner-up
        if (!teamResults[t.entryAId].achievements.has('Winner') && !teamResults[t.entryAId].achievements.has('Runner-up')) {
          teamResults[t.entryAId].achievements.clear();
          teamResults[t.entryAId].achievements.add('Semi-finalist');
        }
        if (!teamResults[t.entryBId].achievements.has('Winner') && !teamResults[t.entryBId].achievements.has('Runner-up')) {
          teamResults[t.entryBId].achievements.clear();
          teamResults[t.entryBId].achievements.add('Semi-finalist');
        }
      } else if (t.stage === 'QF') {
        // Quarter-final: only if not already Winner/Runner-up/Semi-finalist
        if (!teamResults[t.entryAId].achievements.has('Winner') && !teamResults[t.entryAId].achievements.has('Runner-up') && !teamResults[t.entryAId].achievements.has('Semi-finalist')) {
          teamResults[t.entryAId].achievements.clear();
          teamResults[t.entryAId].achievements.add('Quarter-finalist');
        }
        if (!teamResults[t.entryBId].achievements.has('Winner') && !teamResults[t.entryBId].achievements.has('Runner-up') && !teamResults[t.entryBId].achievements.has('Semi-finalist')) {
          teamResults[t.entryBId].achievements.clear();
          teamResults[t.entryBId].achievements.add('Quarter-finalist');
        }
      }
    }
  });
  
  // Calculate player results
  const playerResults = {};
  matches.forEach(m => {
    if (!m.state || m.state !== 'Confirmed') return;
    
    ['A', 'B'].forEach(side => {
      const playerIds = m['side' + side].playerIds || [];
      playerIds.forEach(pid => {
        if (!playerResults[pid]) {
          const player = S.pub.players.find(p => p.id === pid);
          playerResults[pid] = { name: player?.name || 'Unknown', matches: 0, wins: 0, achievements: new Set() };
        }
        playerResults[pid].matches++;
        if (m.winner === side) {
          playerResults[pid].wins++;
        }
      });
    });
  });
  
  // Add player achievements from ties (only highest stage achievement)
  ties.forEach(t => {
    if (!t.state || t.state !== 'Completed') return;
    const tieMatches = matches.filter(m => m.tieId === t.id);
    
    tieMatches.forEach(m => {
      if (!m.state || m.state !== 'Confirmed') return;
      
      ['A', 'B'].forEach(side => {
        const playerIds = m['side' + side].playerIds || [];
        playerIds.forEach(pid => {
          if (!playerResults[pid]) return;
          
          const achievements = playerResults[pid].achievements;
          
          if (t.stage === 'F') {
            achievements.clear();
            if (t.winner === side) {
              achievements.add('Winner');
            } else {
              achievements.add('Runner-up');
            }
          } else if (t.stage === 'SF') {
            if (!achievements.has('Winner') && !achievements.has('Runner-up')) {
              achievements.clear();
              achievements.add('Semi-finalist');
            }
          } else if (t.stage === 'QF') {
            if (!achievements.has('Winner') && !achievements.has('Runner-up') && !achievements.has('Semi-finalist')) {
              achievements.clear();
              achievements.add('Quarter-finalist');
            }
          }
        });
      });
    });
  });
  
  // Calculate performance score: weighted combination of win percentage and total wins
  const calcScore = (wins, matches) => {
    if (matches === 0) return 0;
    const winPercent = wins / matches;
    // Weight: 70% win percentage, 30% total wins (normalized)
    return (winPercent * 0.7) + ((wins / 10) * 0.3);
  };
  
  // Sort teams by performance score
  const sortedTeams = Object.values(teamResults).sort((a, b) => {
    const scoreA = calcScore(a.wins, a.matches);
    const scoreB = calcScore(b.wins, b.matches);
    if (scoreA !== scoreB) return scoreB - scoreA;
    // Tie-breaker: more wins
    return b.wins - a.wins;
  }).map(t => ({ ...t, achievements: Array.from(t.achievements) }));
  
  // Sort players by performance score
  const sortedPlayers = Object.values(playerResults).sort((a, b) => {
    const scoreA = calcScore(a.wins, a.matches);
    const scoreB = calcScore(b.wins, b.matches);
    if (scoreA !== scoreB) return scoreB - scoreA;
    // Tie-breaker: more wins
    return b.wins - a.wins;
  }).map(p => ({ ...p, achievements: Array.from(p.achievements) }));
  
  const teamsEl = h('div', null,
    h('h2', null, 'Team Results'),
    h('p', { class: 'mut' }, 'Ranking formula: 70% win percentage + 30% total wins (normalized). Tie-breaker: more wins'),
    h('div', { class: 'grid' }, sortedTeams.map((t, index) => {
      const winPercent = t.matches > 0 ? ((t.wins / t.matches) * 100).toFixed(1) : 0;
      const score = calcScore(t.wins, t.matches).toFixed(3);
      const rank = index + 1;
      const entry = entries.find(e => e.name === t.name);
      const rankColor = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? '#cd7f32' : '#666';
      return h('div', { class: 'card' },
        h('div', { style: 'display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px' },
          h('div', { style: 'display: flex; align-items: center; gap: 10px' },
            h('span', { style: 'font-size: 24px; font-weight: bold; color: ' + rankColor + '; min-width: 30px' }, '#' + rank),
            link('#/entry/' + entry?.id, h('b', null, t.name))
          )
        ),
        h('div', { style: 'display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px' },
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Matches'),
            h('b', { style: 'font-size: 18px' }, t.matches)
          ),
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Wins'),
            h('b', { style: 'font-size: 18px; color: #2e7d32' }, t.wins)
          ),
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Losses'),
            h('b', { style: 'font-size: 18px; color: #c62828' }, t.losses)
          ),
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Win %'),
            h('b', { style: 'font-size: 18px' }, winPercent + '%')
          )
        ),
        t.achievements.length > 0 ? h('div', { style: 'margin-top: 8px' }, t.achievements.map(a => h('span', { class: 'badge' + getBadgeClass(a) }, a))) : null
      );
    }))
  );
  
  const playersEl = h('div', null,
    h('h2', { style: 'margin-top: 30px' }, 'Player Results'),
    h('p', { class: 'mut' }, 'Ranking formula: 70% win percentage + 30% total wins (normalized). Tie-breaker: more wins'),
    h('div', { class: 'grid' }, sortedPlayers.map((p, index) => {
      const winPercent = p.matches > 0 ? ((p.wins / p.matches) * 100).toFixed(1) : 0;
      const score = calcScore(p.wins, p.matches).toFixed(3);
      const rank = index + 1;
      const player = S.pub.players.find(pl => pl.name === p.name);
      const rankColor = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? '#cd7f32' : '#666';
      return h('div', { class: 'card' },
        h('div', { style: 'display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px' },
          h('div', { style: 'display: flex; align-items: center; gap: 10px' },
            h('span', { style: 'font-size: 24px; font-weight: bold; color: ' + rankColor + '; min-width: 30px' }, '#' + rank),
            link('#/player/' + player?.id, h('div', null, h('b', null, p.name), player?.club ? h('div', { class: 'mut', style: 'font-size: 12px' }, player.club) : null))
          )
        ),
        h('div', { style: 'display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px' },
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Matches'),
            h('b', { style: 'font-size: 18px' }, p.matches)
          ),
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Wins'),
            h('b', { style: 'font-size: 18px; color: #2e7d32' }, p.wins)
          ),
          h('div', { style: 'text-align: center; padding: 8px; background: var(--line); border-radius: 8px' },
            h('div', { class: 'mut', style: 'font-size: 12px' }, 'Win %'),
            h('b', { style: 'font-size: 18px' }, winPercent + '%')
          )
        ),
        p.achievements.length > 0 ? h('div', { style: 'margin-top: 8px' }, p.achievements.map(a => h('span', { class: 'badge' + getBadgeClass(a) }, a))) : null
      );
    }))
  );
  
  return { teamsEl, playersEl };
}

export function playersResults(root) {
  const players = S.pub.players || [];
  const matches = S.pub.matches || [];
  const ties = S.pub.ties || [];
  
  // Calculate achievements for each player
  const playerAchievements = {};
  
  players.forEach(p => {
    playerAchievements[p.id] = {
      name: p.name,
      club: p.club || '',
      matches: 0,
      wins: 0,
      achievements: new Set()
    };
  });
  
  // Process matches
  matches.forEach(m => {
    if (!m.state || m.state !== 'Confirmed') return;
    
    ['A', 'B'].forEach(side => {
      const playerIds = m['side' + side].playerIds || [];
      playerIds.forEach(pid => {
        if (playerAchievements[pid]) {
          playerAchievements[pid].matches++;
          if (m.winner === side) {
            playerAchievements[pid].wins++;
          }
        }
      });
    });
  });
  
  // Process ties for achievements (only highest stage achievement)
  ties.forEach(t => {
    if (!t.state || t.state !== 'Completed') return;
    
    const tieMatches = matches.filter(m => m.tieId === t.id);
    tieMatches.forEach(m => {
      if (!m.state || m.state !== 'Confirmed') return;
      
      ['A', 'B'].forEach(side => {
        const playerIds = m['side' + side].playerIds || [];
        playerIds.forEach(pid => {
          if (!playerAchievements[pid]) return;
          
          const achievements = playerAchievements[pid].achievements;
          
          if (t.stage === 'F') {
            achievements.clear();
            if (t.winner === side) {
              achievements.add('Winner');
            } else {
              achievements.add('Runner-up');
            }
          } else if (t.stage === 'SF') {
            if (!achievements.has('Winner') && !achievements.has('Runner-up')) {
              achievements.clear();
              achievements.add('Semi-finalist');
            }
          } else if (t.stage === 'QF') {
            if (!achievements.has('Winner') && !achievements.has('Runner-up') && !achievements.has('Semi-finalist')) {
              achievements.clear();
              achievements.add('Quarter-finalist');
            }
          }
        });
      });
    });
  });
  
  // Sort by achievements (Winner > Finalist > Semi-finalist > Quarter-finalist)
  const sortedPlayers = Object.values(playerAchievements).sort((a, b) => {
    const aBest = getAchievementScore(a.achievements);
    const bBest = getAchievementScore(b.achievements);
    if (aBest !== bBest) return bBest - aBest;
    return b.wins - a.wins;
  }).map(p => ({ ...p, achievements: Array.from(p.achievements) }));
  
  put(root, h('h1', null, 'Player Results'),
    h('div', { class: 'card' }, h('h2', null, 'Achievements'),
      h('div', { class: 'grid' }, sortedPlayers.map(p => {
        if (!p.achievements.length && p.matches === 0) return null;
        return h('div', { class: 'card' },
          h('h3', null, link('#/player/' + p.id, p.name)),
          h('p', { class: 'mut' }, p.club),
          p.achievements.length > 0 ? h('div', null, p.achievements.map(a => 
            h('div', { class: 'badge' + getBadgeClass(a) }, a)
          )) : h('p', { class: 'mut' }, 'No achievements yet'),
          h('p', { class: 'mut' }, `${p.wins} / ${p.matches} wins`)
        );
      }).filter(Boolean))
    )
  );
}

function getAchievementScore(achievements) {
  if (!achievements || achievements.size === 0) return 0;
  if (achievements.has('Winner')) return 4;
  if (achievements.has('Runner-up')) return 3;
  if (achievements.has('Semi-finalist')) return 2;
  if (achievements.has('Quarter-finalist')) return 1;
  return 0;
}

function getBadgeClass(achievement) {
  switch(achievement) {
    case 'Winner': return ' winner';
    case 'Runner-up': return ' runner-up';
    case 'Semi-finalist': return ' semi-finalist';
    case 'Quarter-finalist': return ' quarter-finalist';
    default: return '';
  }
}

export function playerPage(root, { id }) {
  const p = ix.players[id];
  if (!p) return put(root, h('h1', null, 'Player'), h('p', { class: 'mut' }, 'No statistics are shown for this player yet.'));
  const st = sideStats(S.pub.matches, (m) => (m.sideA.playerIds.includes(id) ? 'A' : m.sideB.playerIds.includes(id) ? 'B' : null));
  
  // Calculate tournament achievements (only highest stage achievement)
  const achievements = new Set();
  const playerMatches = S.pub.matches.filter(m => m.sideA.playerIds.includes(id) || m.sideB.playerIds.includes(id));
  
  // Check for winner/finalist/semifinalist in completed ties
  const playerTies = new Set(playerMatches.map(m => m.tieId).filter(Boolean));
  playerTies.forEach(tieId => {
    const tie = S.pub.ties.find(t => t.id === tieId);
    if (!tie || tie.state !== 'Completed') return;
    
    const side = tie.entryAId && playerMatches.find(m => m.tieId === tieId && m.sideA.entryId === tie.entryAId && m.sideA.playerIds.includes(id)) ? 'A' :
               tie.entryBId && playerMatches.find(m => m.tieId === tieId && m.sideB.entryId === tie.entryBId && m.sideB.playerIds.includes(id)) ? 'B' : null;
    if (!side) return;
    
    const won = tie.winner === side;
    
    if (tie.stage === 'F') {
      achievements.clear();
      achievements.add(won ? 'Winner' : 'Runner-up');
    } else if (tie.stage === 'SF') {
      if (!achievements.has('Winner') && !achievements.has('Runner-up')) {
        achievements.clear();
        achievements.add('Semi-finalist');
      }
    } else if (tie.stage === 'QF') {
      if (!achievements.has('Winner') && !achievements.has('Runner-up') && !achievements.has('Semi-finalist')) {
        achievements.clear();
        achievements.add('Quarter-finalist');
      }
    }
  });
  
  put(root, h('div', { class: 'row sp' }, h('h1', null, p.name), h('button', { class: 'btn alt sm', onclick: () => { follows.toggle(id); rerender(); } }, follows.get().has(id) ? '★ Following' : '☆ Follow')), h('p', { class: 'mut' }, p.club || ''));
  
  // Show achievements if any
  const achievementsArray = Array.from(achievements);
  if (achievementsArray.length > 0) {
    put(root, h('div', { class: 'card' }, h('h2', null, 'Tournament Achievements'),
      h('div', { class: 'grid' }, achievementsArray.map(a => h('div', { class: 'card' },
        h('div', { class: 'badge' + getBadgeClass(a) }, a),
        h('p', { class: 'mut' }, a === 'Winner' ? '🏆' : a === 'Runner-up' ? '🥈' : '')
      )))
    ));
  }
  
  put(root, h('h2', null, 'Statistics'), statCards(st), h('h2', null, 'Match history'), histTable(p.name, st));
}

export function entryPage(root, { id }) {
  const e = ix.entries[id]; if (!e) return put(root, h('p', null, 'Not found')); const ev = ix.events[e.eventId];
  const sideOf = (m) => (m.sideA.entryId === id ? 'A' : m.sideB.entryId === id ? 'B' : null), st = sideStats(S.pub.matches, sideOf);
  put(root, h('div', { class: 'row sp' }, h('h1', null, e.name), h('button', { class: 'btn alt sm', onclick: () => { follows.toggle(id); rerender(); } }, follows.get().has(id) ? '★ Following' : '☆ Follow')), h('p', { class: 'mut' }, ev.name));
  if (ev.type !== 'team') { put(root, h('p', null, (e.playerIds || []).map((p, i) => [i ? ' / ' : '', link('#/player/' + p, playerName(p))])), statCards(st), h('h2', null, 'Match history'), histTable(e.name, st)); return; }
  const ties = S.pub.ties.filter((t) => t.entryAId === id || t.entryBId === id);
  put(root, h('h2', null, 'Tie results'), tableEl(e.name + '-ties', ['Tie', 'Opponent', 'Score', 'Result'], ties.map((t) => { const s = t.entryAId === id ? 'A' : 'B', o = s === 'A' ? 'B' : 'A'; return [link('#/tie/' + t.id, t.label), entryName(t['entry' + o + 'Id']) || t['ph' + o], `${t.score?.[s] ?? 0}-${t.score?.[o] ?? 0}`, t.winner ? (t.winner === s ? 'Won' : 'Lost') : t.state]; })));
  const cats = {}; S.pub.matches.filter((m) => m.tieId && sideOf(m) && unit(m)?.winner).forEach((m) => { const c = m.slot.slice(0, 2), r = (cats[c] ||= { w: 0, l: 0 }); unit(m).winner === sideOf(m) ? r.w++ : r.l++; });
  put(root, h('h2', null, 'Matches by category'), tableEl(e.name + '-cats', ['Category', 'Won', 'Lost'], Object.entries(cats).map(([c, r]) => [E.TYPE_NAMES[c] || c, r.w, r.l])));
  const created = S.pub.matches.filter((m) => m.tieId && sideOf(m) && m.state !== 'Scheduled' && m.state !== 'Not played');
  put(root, h('h2', null, 'Created matches'), created.length ? h('div', { class: 'grid' }, created.map(matchCard)) : h('p', { class: 'mut' }, 'Players are shown only after a match is created.'));
}
