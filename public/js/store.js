import { api, session, h, toCsv, download } from './util.js';

export const S = { pub: null, admin: null };
export const ix = {};

function index() {
  for (const k of ['players', 'teams', 'entries', 'events', 'pools', 'matches', 'ties', 'ruleSets']) ix[k] = Object.fromEntries((S.pub[k] || []).map((x) => [x.id, x]));
}
export async function load() {
  S.pub = await api('GET', '/api/public');
  S.admin = (session.user?.role === 'organiser' || session.user?.role === 'admin') ? await api('GET', '/api/admin') : null;
  index();
}
export function mergeMatch(m) {
  const i = S.pub.matches.findIndex((x) => x.id === m.id);
  i >= 0 ? (S.pub.matches[i] = m) : S.pub.matches.push(m); index();
}
export const go = (hash) => { location.hash = hash; };
export const refreshAnd = (fn) => async (...a) => { await fn(...a); await load(); window.dispatchEvent(new Event('rerender')); };

export const entryName = (id) => ix.entries[id]?.name || 'TBD';
export const playerName = (id) => ix.players[id]?.name || id;
export const evOf = (x) => ix.events[x.eventId];

// Display label for one side of a match (players when revealed, else entry / placeholder)
export function sideLabel(m, s) {
  const side = m['side' + s];
  if (m.tieId) {
    const team = entryName(side.entryId) || side.placeholder;
    return side.playerIds.length ? `${side.playerIds.map(playerName).join(' / ')} (${team})` : side.entryId ? team : (side.placeholder || 'TBD');
  }
  return side.entryId ? entryName(side.entryId) : side.placeholder || 'TBD';
}
export const teamLabel = (m, s) => (m['side' + s].entryId ? entryName(m['side' + s].entryId) : m['side' + s].placeholder || 'TBD');
export const isLive = (m) => ['In progress', 'Suspended'].includes(m.state);

// Resolved result type labels
export const RESULT_LABEL = { walkover: 'Walkover', retired: 'Retired', disqualified: 'Disqualified', forfeited: 'Forfeited' };
export const stateLabel = (m) => (m.state === 'Confirmed' && m.result?.type && m.result.type !== 'normal' ? RESULT_LABEL[m.result.type] : m.state);

export const follows = {
  get: () => new Set(JSON.parse(localStorage.getItem('follow') || '[]')),
  toggle(id) { const s = this.get(); s.has(id) ? s.delete(id) : s.add(id); localStorage.setItem('follow', JSON.stringify([...s])); },
};

// ---------- Statistics (always computed from confirmed + live data; hidden line-ups never appear) ----------
export function unit(m) {
  if (m.state === 'Confirmed' && m.result) return { games: m.result.games || [], winner: m.result.winner, live: false, type: m.result.type };
  if (isLive(m) && m.live) { const g = [...m.live.games]; if (m.live.score.A + m.live.score.B) g.push([m.live.score.A, m.live.score.B]); return { games: g, winner: null, live: true }; }
  return null;
}
export function sideStats(matches, mine) { // mine(m) => 'A'|'B'|null
  const o = { played: 0, won: 0, lost: 0, gw: 0, gl: 0, pf: 0, pa: 0, gamesPlayed: 0, streak: 0, best: 0, history: [] };
  const list = matches.filter((m) => mine(m) && unit(m)).sort((a, b) => (a.time || '').localeCompare(b.time || '') || a.id.localeCompare(b.id));
  for (const m of list) {
    const s = mine(m), u = unit(m), t = s === 'A' ? 0 : 1;
    // Only count games from completed matches, not live/in-progress matches
    if (!u.live) {
      for (const g of u.games) { o.pf += g[t]; o.pa += g[1 - t]; o.gamesPlayed++; if (g[t] > g[1 - t]) o.gw++; else if (g[t] < g[1 - t]) o.gl++; }
    }
    if (u.winner) { o.played++; if (u.winner === s) { o.won++; o.streak++; o.best = Math.max(o.best, o.streak); } else { o.lost++; o.streak = 0; } }
    o.history.push({ m, s, u });
  }
  o.ppg = o.gamesPlayed ? (o.pf / o.gamesPlayed).toFixed(1) : '0.0';
  return o;
}

export function tableEl(name, head, rows, { rowClick } = {}) {
  const t = h('table', { class: 'tbl' }, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))), h('tbody', null, rows.map((r, i) => h('tr', { onclick: rowClick ? () => rowClick(i) : null, class: rowClick ? 'click' : '' }, r.map((c) => h('td', null, c))))));
  return h('div', null, h('div', { class: 'tools noprint' }, h('button', { class: 'btn sm', onclick: () => download(name + '.csv', toCsv(head, rows.map((r) => r.map((c) => (c?.nodeType ? c.textContent : c))))) }, 'CSV'), h('button', { class: 'btn sm', onclick: () => window.print() }, 'Print')), h('div', { class: 'scroll' }, t));
}
