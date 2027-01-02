// Shared rules / scoring / standings / line-up logic (used by browser and server).

export const PRESETS = {
  'RS-BWF-3x15': { id: 'RS-BWF-3x15', name: 'BWF 3x15', games: 3, points: 15, deuce: true, cap: 21, intervalAt: 8, breakSec: 120, changeEndsAt: 8 },
  'RS-BWF-3x21': { id: 'RS-BWF-3x21', name: 'BWF 3x21', games: 3, points: 21, deuce: true, cap: 30, intervalAt: 11, breakSec: 120, changeEndsAt: 11 },
  'RS-DPS': { id: 'RS-DPS', name: 'DPS rulebook', games: 1, points: 21, deuce: false, cap: 21, intervalAt: 0, breakSec: 0, changeEndsAt: 11 },
};

export const defaultPresetId = (date) => ((date || new Date().toISOString()).slice(0, 10) >= '2027-01-04' ? 'RS-BWF-3x15' : 'RS-BWF-3x21');

export const gamesNeeded = (r) => Math.floor(r.games / 2) + 1;

export function gameWon(a, b, r) {
  const t = r.points;
  if (!r.deuce) return a >= t ? 'A' : b >= t ? 'B' : null;
  if (a >= r.cap) return 'A';
  if (b >= r.cap) return 'B';
  if (a >= t && a - b >= 2) return 'A';
  if (b >= t && b - a >= 2) return 'B';
  return null;
}

// Replays rallies [{s:'A'|'B', t}] under rules. setup: {firstServer, srvIdx, rcvIdx, endsA}.
export function replay(rules, setup, rallies) {
  const nw = gamesNeeded(rules);
  const games = [], wins = { A: 0, B: 0 }, hist = [];
  let score = { A: 0, B: 0 }, srv = setup.firstServer || 'A', gameNo = 1, endsA = setup.endsA || 'left';
  let over = false, winner = null, prompt = null, used = 0;
  const base = () => ({ A: [0, 1], B: [0, 1] });
  let pos = base();
  const rcv = srv === 'A' ? 'B' : 'A';
  if (setup.srvIdx) pos[srv] = [1, 0];
  if (setup.rcvIdx) pos[rcv] = [1, 0];
  for (const r of rallies) {
    if (over) break;
    const s = r.s, prevMax = Math.max(score.A, score.B);
    if (s === srv) pos[s] = [pos[s][1], pos[s][0]]; else srv = s;
    score[s]++; used++; prompt = null;
    hist.push({ g: gameNo, a: score.A, b: score.B, s, t: r.t });
    const gw = gameWon(score.A, score.B, rules);
    if (gw) {
      games.push([score.A, score.B]); wins[gw]++;
      if (wins[gw] >= nw) { over = true; winner = gw; prompt = 'match_end'; }
      else { prompt = 'game_end'; gameNo++; score = { A: 0, B: 0 }; srv = gw; pos = base(); endsA = endsA === 'left' ? 'right' : 'left'; }
    } else {
      const mx = Math.max(score.A, score.B);
      if (rules.intervalAt && prevMax < rules.intervalAt && mx >= rules.intervalAt) prompt = 'interval';
      if (rules.changeEndsAt && gameNo === rules.games && prevMax < rules.changeEndsAt && mx >= rules.changeEndsAt) {
        prompt = prompt ? 'interval_change_ends' : 'change_ends';
        endsA = endsA === 'left' ? 'right' : 'left';
      }
    }
  }
  const par = score[srv] % 2, other = srv === 'A' ? 'B' : 'A';
  return {
    games, wins, score, server: srv, serverIdx: pos[srv][par], receiverIdx: pos[other][par],
    court: par === 0 ? 'right' : 'left', pos, gameNo, over, winner, prompt, endsA, used, hist,
  };
}

export const liveSummary = (r) => ({
  games: r.games, wins: r.wins, score: r.score, server: r.server, serverIdx: r.serverIdx,
  court: r.court, gameNo: r.gameNo, prompt: r.prompt, endsA: r.endsA, count: r.used,
});

export function matchStats(rallies, st) {
  const runs = { A: 0, B: 0 }; let cur = { s: null, n: 0 }, curRun = 0;
  for (const r of rallies.slice(0, st.used)) {
    cur = cur.s === r.s ? { s: r.s, n: cur.n + 1 } : { s: r.s, n: 1 };
    runs[r.s] = Math.max(runs[r.s], cur.n);
  }
  const ts = rallies.map((r) => r.t).filter(Boolean);
  return { longestRun: runs, currentStreak: cur, minutes: ts.length > 1 ? Math.round((ts[ts.length - 1] - ts[0]) / 60000) : 0 };
}

// ---------- Standings ----------
export function poolUnits(event, poolId, matches, ties) {
  if (event.type === 'team') {
    return ties.filter((t) => t.poolId === poolId && t.winner).map((t) => {
      let mA = 0, mB = 0; const g = [];
      matches.filter((m) => m.tieId === t.id && m.state === 'Confirmed' && m.result).forEach((m) => {
        m.result.winner === 'A' ? mA++ : mB++; g.push(...(m.result.games || []));
      });
      return { a: t.entryAId, b: t.entryBId, w: t.winner, g, mA, mB };
    });
  }
  return matches.filter((m) => m.poolId === poolId && !m.tieId && m.state === 'Confirmed' && m.result).map((m) => ({
    a: m.sideA.entryId, b: m.sideB.entryId, w: m.result.winner, g: m.result.games || [],
    mA: m.result.winner === 'A' ? 1 : 0, mB: m.result.winner === 'B' ? 1 : 0,
  }));
}

export const DEFAULT_RANK = ['wins', 'h2h', 'matchDiff', 'gameDiff', 'pointDiff', 'lots'];

export function standings(entryIds, units, o = {}) {
  const T = {}, h2h = {};
  entryIds.forEach((id) => (T[id] = { id, p: 0, w: 0, l: 0, mw: 0, ml: 0, gw: 0, gl: 0, pf: 0, pa: 0 }));
  for (const u of units) {
    const A = T[u.a], B = T[u.b];
    if (!A || !B) continue;
    A.p++; B.p++;
    if (u.w === 'A') { A.w++; B.l++; h2h[u.a + '>' + u.b] = (h2h[u.a + '>' + u.b] || 0) + 1; }
    else { B.w++; A.l++; h2h[u.b + '>' + u.a] = (h2h[u.b + '>' + u.a] || 0) + 1; }
    A.mw += u.mA; A.ml += u.mB; B.mw += u.mB; B.ml += u.mA;
    for (const [x, y] of u.g) {
      if (x > y) { A.gw++; B.gl++; } else if (y > x) { B.gw++; A.gl++; }
      A.pf += x; A.pa += y; B.pf += y; B.pa += x;
    }
  }
  const rows = Object.values(T).map((r) => ({ ...r, md: r.mw - r.ml, gd: r.gw - r.gl, pd: r.pf - r.pa }));
  const lots = o.lots || [];
  const keys = { wins: (r) => r.w, matchDiff: (r) => r.md, gameDiff: (r) => r.gd, pointDiff: (r) => r.pd, lots: (r) => (lots.includes(r.id) ? lots.length - lots.indexOf(r.id) : 0) };
  const rank = (list, crit) => {
    if (list.length < 2 || !crit.length) return list;
    const [c, ...rest] = crit;
    if (c === 'h2h') {
      if (list.length === 2) {
        const [x, y] = list, a = h2h[x.id + '>' + y.id] || 0, b = h2h[y.id + '>' + x.id] || 0;
        if (a !== b) return a > b ? [x, y] : [y, x];
      }
      return rank(list, rest);
    }
    if (c === 'matchDiff' && !o.team) return rank(list, rest);
    const groups = new Map();
    list.forEach((r) => { const k = keys[c](r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
    return [...groups.keys()].sort((a, b) => b - a).flatMap((k) => rank(groups.get(k), rest));
  };
  return rank(rows, o.order || DEFAULT_RANK).map((r, i) => ({ ...r, rank: i + 1 }));
}

export const perMatchAvg = (r) => [r.p ? r.w / r.p : 0, r.p ? r.gd / r.p : 0, r.p ? r.pd / r.p : 0];
export function compareAvg(a, b) {
  const x = perMatchAvg(a), y = perMatchAvg(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
}

export function seedOrder(size) {
  let arr = [1];
  while (arr.length < size) arr = arr.flatMap((x) => [x, 2 * arr.length + 1 - x]);
  return arr;
}

export const stageName = (count) => (count === 1 ? 'F' : count === 2 ? 'SF' : count === 4 ? 'QF' : 'R' + count * 2);

// ---------- Team line-ups ----------
export const SLOT_GENDERS = { MS: ['M'], WS: ['F'], MD: ['M', 'M'], WD: ['F', 'F'], XD: ['M', 'F'] };
export const TYPE_NAMES = { MS: "Men's Singles", WS: "Women's Singles", MD: "Men's Doubles", WD: "Women's Doubles", XD: 'Mixed Doubles' };
export const DEFAULT_TEMPLATE = [
  { id: 'MS1', type: 'MS' }, { id: 'MS2', type: 'MS' }, { id: 'MD1', type: 'MD' }, { id: 'MD2', type: 'MD' },
  { id: 'XD1', type: 'XD' }, { id: 'WD1', type: 'WD' }, { id: 'WS1', type: 'WS' },
];
export const DEFAULT_CONSTRAINTS = { maxPerPlayer: 2, minPerPlayer: 1, maxSinglesPerPlayer: 1, maxPairRepeat: 1, backToBack: 'warn' };
export const DEFAULT_SQUAD = { men: 5, women: 2 };

export function checkTemplate(template, squad, c) {
  const errs = [];
  for (const [g, label] of [['M', 'men'], ['F', 'women']]) {
    const slots = template.reduce((n, s) => n + SLOT_GENDERS[s.type].filter((x) => x === g).length, 0);
    const players = g === 'M' ? squad.men : squad.women, lo = players * c.minPerPlayer, hi = players * c.maxPerPlayer;
    if (slots < lo || slots > hi) errs.push(`Template needs ${slots} ${label} places, but ${players} ${label} can fill between ${lo} and ${hi}`);
  }
  return errs;
}

// lineup: {slotId: [playerId,...]}; squad: [{id, gender, name}]
export function validateLineup(template, constraints, squad, lineup, complete = true) {
  const errors = [], warnings = [], c = { ...DEFAULT_CONSTRAINTS, ...constraints };
  const by = Object.fromEntries(squad.map((p) => [p.id, p]));
  const nm = (id) => by[id]?.name || id;
  const count = {}, singles = {}, pairs = {}, lastSlot = {}, byType = {};
  template.forEach((s, idx) => {
    const ids = (lineup[s.id] || []).filter(Boolean), need = SLOT_GENDERS[s.type];
    if (complete && ids.length !== need.length) errors.push({ rule: 'Slot incomplete', msg: `${s.id} needs ${need.length} player(s)` });
    if (new Set(ids).size !== ids.length) errors.push({ rule: 'Same player twice in one match', msg: `${s.id}: same player picked twice` });
    ids.forEach((id, i) => {
      if (!by[id]) { errors.push({ rule: 'Not in squad', msg: `${s.id}: ${id} is not in the squad` }); return; }
      if (by[id].status === 'unavailable') errors.push({ rule: 'Player unavailable', msg: `${s.id}: ${nm(id)} is unavailable (${by[id].unavailabilityReason || 'No reason'})` });
      if (by[id].gender !== need[i]) errors.push({ rule: 'Player gender must match the slot', msg: `${s.id}: ${nm(id)} has the wrong gender` });
      count[id] = (count[id] || 0) + 1;
      if (need.length === 1) singles[id] = (singles[id] || 0) + 1;
      // Track matches by type (MS, WS, MD, WD, XD)
      byType[id] = byType[id] || {};
      byType[id][s.type] = (byType[id][s.type] || 0) + 1;
      if (lastSlot[id] === idx - 1) (c.backToBack === 'block' ? errors : warnings).push({ rule: 'Back-to-back matches', msg: `${nm(id)} plays ${template[idx - 1].id} then ${s.id}` });
      lastSlot[id] = idx;
    });
    if (need.length === 2 && ids.length === 2) {
      const k = [...ids].sort().join('+'); pairs[k] = (pairs[k] || 0) + 1;
      if (pairs[k] > c.maxPairRepeat) errors.push({ rule: `Same pair at most ${c.maxPairRepeat} time(s)`, msg: `${nm(ids[0])} + ${nm(ids[1])} play together ${pairs[k]} times` });
    }
  });
  for (const [id, n] of Object.entries(count)) if (n > c.maxPerPlayer) errors.push({ rule: `Maximum ${c.maxPerPlayer} match(es) per player`, msg: `${nm(id)} plays ${n} matches` });
  for (const [id, n] of Object.entries(singles)) if (n > c.maxSinglesPerPlayer) errors.push({ rule: `Maximum ${c.maxSinglesPerPlayer} singles match(es) per player`, msg: `${nm(id)} plays ${n} singles matches` });
  // Check max per type constraint (only if specified in event constraints)
  if (c.maxPerType !== undefined) {
    for (const [id, types] of Object.entries(byType)) {
      for (const [type, n] of Object.entries(types)) {
        if (n > c.maxPerType) errors.push({ rule: `Maximum ${c.maxPerType} match(es) per type`, msg: `${nm(id)} plays ${n} ${TYPE_NAMES[type]} matches` });
      }
    }
  }
  if (complete) for (const p of squad) if ((count[p.id] || 0) < c.minPerPlayer) errors.push({ rule: `Minimum ${c.minPerPlayer} match(es) per player`, msg: `${p.name} plays ${count[p.id] || 0} matches` });
  return { errors, warnings };
}
