import * as E from './engine.js';
import { put, h, api, session, run, fmtTime } from './util.js';
import { S, ix, go, load, entryName, playerName, evOf, sideLabel, teamLabel, isLive, stateLabel, follows, unit, sideStats, tableEl } from './store.js';

const link = (href, text) => h('a', { href }, text);
const badge = (m) => h('span', { class: 'badge' + (isLive(m) ? ' live' : m.state === 'Confirmed' ? ' ok' : '') }, isLive(m) ? (m.state === 'Suspended' ? 'Suspended' : 'LIVE') : stateLabel(m));
const rerender = () => window.dispatchEvent(new Event('rerender'));

// ---------- Match card ----------
export function matchCard(m) {
  const ev = evOf(m), live = isLive(m), u = unit(m), fol = follows.get();
  const row = (s) => {
    const i = s === 'A' ? 0 : 1, eid = m['side' + s].entryId;
    const gw = live ? m.live?.wins?.[s] : u ? u.games.filter((g) => g[i] > g[1 - i]).length : '';
    return h('div', { class: 'side' + (m.state === 'Confirmed' && m.winner === s ? ' win' : '') },
      live && m.live?.server === s ? h('span', { class: 'dot', title: 'Serving' }) : null,
      h('span', { class: 'n' }, sideLabel(m, s)),
      eid ? h('button', { class: 'star' + (fol.has(eid) ? ' on' : ''), title: 'Follow', onclick: (e) => { e.stopPropagation(); follows.toggle(eid); rerender(); } }, '★') : null,
      h('span', { class: 'gw' }, gw), h('span', { class: 'pt' }, live ? m.live?.score?.[s] ?? 0 : ''));
  };
  return h('div', { class: 'card mc click', onclick: () => go('#/match/' + m.id), style: 'cursor:pointer' },
    h('div', { class: 'meta' }, h('span', null, `${ev?.name || ''} · ${m.label}`), h('span', null, [m.court, fmtTime(m.time)].filter(Boolean).join(' · ')), badge(m)),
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
const F = { event: '', pool: '', court: '', entry: '', player: '', mine: false };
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
  put(root, h('h1', null, 'Live board'),
    h('div', { class: 'card form' },
      sel('event', P.events.map((e) => [e.id, e.name]), 'Event'),
      sel('pool', P.pools.filter((p) => !F.event || p.eventId === F.event).map((p) => [p.id, `${ix.events[p.eventId]?.name} · ${p.name}`]), 'Pool'),
      sel('court', P.tournament.courts.map((c) => [c, c]), 'Court'),
      sel('entry', P.entries.filter((e) => !F.event || e.eventId === F.event).map((e) => [e.id, e.name]), 'Team / pair / player'),
      sel('player', P.players.map((p) => [p.id, p.name]), 'Player'),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: F.mine, onchange: (e) => { F.mine = e.target.checked; rerender(); } }), `Followed only (${fol.size}) ★`)),
    h('h2', null, `Live now (${live.length})`), live.length ? h('div', { class: 'grid' }, live.map(matchCard)) : h('p', { class: 'mut' }, 'No matches running.'),
    next.length ? [h('h2', null, 'Up next'), h('div', { class: 'grid' }, next.map(matchCard))] : null,
    ties.length ? [h('h2', null, 'Team ties'), h('div', { class: 'grid' }, ties.map(tieCard))] : null,
    done.length ? [h('h2', null, 'Recent results'), h('div', { class: 'grid' }, done.map(matchCard))] : null);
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
export function eventPage(root, { id }) {
  const ev = ix.events[id]; if (!ev) return put(root, h('p', null, 'Event not found'));
  const nodes = ev.type === 'team' ? S.pub.ties : S.pub.matches, mine = nodes.filter((n) => n.eventId === id);
  const tabs = ['Pools', 'Bracket', 'Fixtures', 'Leaders'];
  const body = h('div');
  const card = (n) => (ev.type === 'team' ? tieCard(n) : matchCard(n));
  const show = {
    Pools: () => {
      const pools = S.pub.pools.filter((p) => p.eventId === id);
      body.append(...(pools.length ? pools.flatMap((p) => [h('h3', null, link('#/pool/' + p.id, p.name), h('span', { class: 'mut' }, `  top ${p.qualifiers} qualify`)), standingsTable(ev, p)]) : [h('p', { class: 'mut' }, 'Pools not created yet.')]));
    },
    Bracket: () => {
      const ko = mine.filter((n) => n.stage !== 'POOL'); if (!ko.length) return body.append(h('p', { class: 'mut' }, 'Knockout bracket not available yet.'));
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
      const ko = mine.filter((n) => n.stage !== 'POOL'); if (ko.length) body.append(h('h3', null, 'Knockout'), h('div', { class: 'grid' }, ko.map(card)));
    },
    Leaders: () => {
      const rows = S.pub.entries.filter((e) => e.eventId === id).map((e) => ({ e, st: sideStats(S.pub.matches.filter((m) => m.eventId === id), (m) => (m.sideA.entryId === e.id ? 'A' : m.sideB.entryId === e.id ? 'B' : null)) })).sort((a, b) => b.st.won - a.st.won || b.st.gw - a.st.gw);
      body.append(tableEl(ev.name + '-leaders', ['#', 'Entry', 'Matches won', 'Played', 'Games won', 'Points for'], rows.map((r, i) => [i + 1, link('#/entry/' + r.e.id, r.e.name), r.st.won, r.st.played, r.st.gw, r.st.pf])));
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
  const ev = ix.events[t.eventId], ms = S.pub.matches.filter((m) => m.tieId === id), u = session.user;
  const nm = (s) => (t['entry' + s + 'Id'] ? entryName(t['entry' + s + 'Id']) : t['ph' + s] || 'TBD');
  const canCreate = (m) => u && (u.role === 'organiser' || u.role === 'referee');
  const ruleSets = S.pub.ruleSets || [];
  const defaultRuleSet = ev.ruleSetId || ruleSets.find(rs => rs.id === 'RS-DPS')?.id || ruleSets[0]?.id;
  const lineupsReady = t.lineup?.A && t.lineup?.B || t.lineupSubmitted?.[t.entryAId] && t.lineupSubmitted?.[t.entryBId];
  
  put(root, h('h1', null, `${nm('A')} vs ${nm('B')}`), h('p', { class: 'mut' }, `${ev.name} · ${t.label} · ${[t.court, fmtTime(t.time)].filter(Boolean).join(' · ')} · Score ${t.score?.A ?? 0}-${t.score?.B ?? 0}${t.winner ? ` · Winner: ${nm(t.winner)}` : ''}`),
    t.needsDecision && u?.role === 'organiser' ? h('div', { class: 'card' }, 'Tie level on matches, games and points. ', h('button', { class: 'btn sm', onclick: () => decide(t, 'A') }, `${nm('A')} wins`), ' ', h('button', { class: 'btn sm', onclick: () => decide(t, 'B') }, `${nm('B')} wins`)) : null,
    h('p', null, `Line-ups submitted: ${nm('A')} ${t.lineup?.A || t.lineupSubmitted?.[t.entryAId] ? '✓' : 'not yet'} · ${nm('B')} ${t.lineup?.B || t.lineupSubmitted?.[t.entryBId] ? '✓' : 'not yet'}`),
    h('p', { class: 'mut' }, 'Players are revealed for a match only when it is created.'),
    h('div', { class: 'grid' }, ms.map((m) => (m.state === 'Scheduled'
      ? h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('b', null, `${m.slot} · ${E.TYPE_NAMES[m.slot.slice(0, 2)]}`), h('span', { class: 'badge' }, 'Not created')),
        canCreate(m) ? [
          h('label', null, 'Rules:', h('select', { id: 'rules-' + m.id },
            ruleSets.map(rs => h('option', { value: rs.id, selected: rs.id === defaultRuleSet }, rs.name))
          )),
          h('button', { class: 'btn sm', disabled: !lineupsReady, onclick: async () => {
            const ruleSetId = document.getElementById('rules-' + m.id).value;
            if (await run(() => api('POST', `/api/ties/${id}/create-match`, { slot: m.slot, ruleSetId }), 'Match created')) { await load(); rerender(); }
          } }, 'Create match')
        ] : null)
      : matchCard(m)))));
}
async function decide(t, w) { const reason = prompt('Reason / how decided (e.g. deciding match played)?'); if (reason && (await run(() => api('POST', `/api/ties/${t.id}/winner`, { winner: w, reason }), 'Saved'))) { await load(); rerender(); } }

// ---------- Match page ----------
const rallyCache = {};
export function matchPage(root, { id }) {
  const m = ix.matches[id]; if (!m) return put(root, h('p', null, 'Match not found'));
  const ev = evOf(m), live = isLive(m), u = unit(m), L = m.live, user = session.user, box = h('div');
  const sc = (s) => (live ? L?.score?.[s] ?? 0 : u && m.state === 'Confirmed' ? u.games.filter((g) => g[s === 'A' ? 0 : 1] > g[s === 'A' ? 1 : 0]).length : '');
  const team = (s) => h('div', { class: 'team' }, h('div', { class: 'nm' }, live && L?.server === s ? h('span', { class: 'dot' }) : null, sideLabel(m, s), m.winner === s && m.state === 'Confirmed' ? ' ✓' : ''), h('div', { class: 'gwn' }, live ? L?.wins?.[s] : ''), h('div', { class: 'big' }, sc(s)));
  const games = u?.games || [];
  put(root, h('div', { class: 'row sp' }, h('h1', null, `${ev?.name} · ${m.label}`), badge(m)),
    h('p', { class: 'mut' }, [m.court, fmtTime(m.time), m.rules?.name, m.tieId ? link('#/tie/' + m.tieId, 'Tie') : null].filter(Boolean).map((x, i) => (i ? [' · ', x] : x))),
    h('div', { class: 'sb' }, team('A'), team('B'), live && L ? h('div', { class: 'mut', style: 'color:#8fd4b5' }, `Game ${L.gameNo} · ${L.server === 'A' ? sideLabel(m, 'A') : sideLabel(m, 'B')} serving from the ${L.court} court${L.prompt && L.prompt !== 'match_end' ? ' · ' + L.prompt.replace(/_/g, ' ') : ''}`) : null),
    m.state === 'Confirmed' && m.result?.type !== 'normal' ? h('p', { class: 'badge warn' }, `${stateLabel(m)}${m.result.reason ? ': ' + m.result.reason : ''}`) : null,
    games.length ? h('table', { class: 'tbl', style: 'margin-top:10px' }, h('thead', null, h('tr', null, h('th', null, 'Game'), h('th', null, teamLabel(m, 'A')), h('th', null, teamLabel(m, 'B')))), h('tbody', null, games.map((g, i) => h('tr', null, h('td', null, i + 1 + (live && i === games.length - 1 ? ' (live)' : '')), h('td', null, g[0]), h('td', null, g[1]))))) : null,
    live && m.scorerName ? h('p', { class: 'mut' }, `Scorer: ${m.scorerName}`) : null,
    user && ['referee', 'organiser', 'admin'].includes(user.role) && ['Ready', 'In progress', 'Suspended', 'Completed'].includes(m.state) ? h('p', null, h('a', { class: 'btn', href: '#/score/' + id }, m.state === 'Ready' ? 'Open scoring console' : 'Resume scoring')) : null,
    user && ['organiser', 'admin'].includes(user.role) && m.state === 'Confirmed' ? h('p', null, h('a', { class: 'btn alt red', href: '#/score/' + id }, 'Restart / correct match')) : null,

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

export function playerPage(root, { id }) {
  const p = ix.players[id];
  if (!p) return put(root, h('h1', null, 'Player'), h('p', { class: 'mut' }, 'No statistics are shown for this player yet.'));
  const st = sideStats(S.pub.matches, (m) => (m.sideA.playerIds.includes(id) ? 'A' : m.sideB.playerIds.includes(id) ? 'B' : null));
  put(root, h('div', { class: 'row sp' }, h('h1', null, p.name), h('button', { class: 'btn alt sm', onclick: () => { follows.toggle(id); rerender(); } }, follows.get().has(id) ? '★ Following' : '☆ Follow')), h('p', { class: 'mut' }, p.club || ''), statCards(st), h('h2', null, 'Match history'), histTable(p.name, st));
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
