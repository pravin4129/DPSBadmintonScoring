import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as E from './public/js/engine.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(__dir, 'data');
const BACKUPS = process.env.BACKUP_DIR || path.join(__dir, 'backups');
const PUB = path.join(__dir, 'public');
const PORT = +process.env.PORT || 3000;
const SCHEMA = 1;
const now = () => new Date().toISOString();

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const bad = (m, x) => new HttpError(400, m, x);
const forbid = (m = 'Forbidden') => new HttpError(403, m);
const nf = (m = 'Not found') => new HttpError(404, m);

// ---------------- Storage: one JSON file per entity, temp-file + rename, serialised (sync) writes ----------------
const FILES = { tournaments: 'tournaments', ruleSets: 'rule-sets', players: 'players', teams: 'teams', events: 'events', entries: 'entries', pools: 'pools', ties: 'ties', matches: 'matches', users: 'users', auditLog: 'audit-log', lineups: 'lineups' };
const db = {};
let meta = { schemaVersion: SCHEMA, counters: {} };
fs.mkdirSync(path.join(DATA, 'rallies'), { recursive: true });

const writeAtomic = (file, obj) => {
  const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) { if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
};
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
for (const [k, f] of Object.entries(FILES)) {
  fs.rmSync(path.join(DATA, f + '.json.tmp'), { force: true });
  db[k] = readJson(path.join(DATA, f + '.json'), { items: [] }).items;
}
meta = readJson(path.join(DATA, 'meta.json'), meta);
const saveColl = (k) => writeAtomic(path.join(DATA, FILES[k] + '.json'), { schemaVersion: SCHEMA, items: db[k] });
const saveMeta = () => writeAtomic(path.join(DATA, 'meta.json'), meta);
const nextId = (p) => { meta.counters[p] = (meta.counters[p] || 0) + 1; return `${p}-${String(meta.counters[p]).padStart(4, '0')}`; };

const secretFile = path.join(DATA, '.secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));
const SECRET = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex');

const REFS = {
  players: [['tournamentId', 'tournaments']],
  teams: [['playerIds', 'players'], ['captainId', 'players']],
  events: [['tournamentId', 'tournaments'], ['ruleSetId', 'ruleSets']],
  entries: [['eventId', 'events'], ['playerIds', 'players'], ['captainId', 'players'], ['teamId', 'teams']],
  pools: [['eventId', 'events'], ['entryIds', 'entries']],
  ties: [['eventId', 'events'], ['poolId', 'pools'], ['entryAId', 'entries'], ['entryBId', 'entries'], ['refereeId', 'users']],
  matches: [['eventId', 'events'], ['poolId', 'pools'], ['tieId', 'ties'], ['sideA.entryId', 'entries'], ['sideB.entryId', 'entries'], ['sideA.playerIds', 'players'], ['sideB.playerIds', 'players'], ['refereeId', 'users'], ['scorerId', 'users'], ['ruleSetId', 'ruleSets']],
  users: [['playerId', 'players'], ['entryId', 'entries']],
  lineups: [['tieId', 'ties'], ['entryId', 'entries']],
};
const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
function checkRefs(names) {
  const sets = {};
  const has = (t, id) => (sets[t] ||= new Set(db[t].map((x) => x.id))).has(id);
  for (const n of names) for (const rec of db[n]) for (const [p, t] of REFS[n] || []) {
    for (const id of [].concat(getPath(rec, p) ?? [])) if (!has(t, id)) throw bad(`Invalid reference ${n}.${p} -> ${id}`);
  }
}
// Multi-file change: all succeed or are rolled back.
function tx(names, fn) {
  const snap = Object.fromEntries(names.map((n) => [n, structuredClone(db[n])]));
  try { const r = fn(); checkRefs(names); names.forEach(saveColl); saveMeta(); return r; }
  catch (e) { names.forEach((n) => { db[n] = snap[n]; }); throw e; }
}
const by = (coll, id) => db[coll].find((x) => x.id === id);
const audit = (u, entity, entityId, reason, action) => db.auditLog.push({ id: nextId('AU'), userId: u?.id || null, entity, entityId, action, reason: reason || null, time: now() });

// Rallies: one file per match
const rallyCache = new Map();
const rallyFile = (id) => path.join(DATA, 'rallies', `${id}.json`);
const readRallies = (id) => { if (!rallyCache.has(id)) rallyCache.set(id, readJson(rallyFile(id), { rallies: [] }).rallies); return rallyCache.get(id); };
const writeRallies = (m, rallies) => { rallyCache.set(m.id, rallies); writeAtomic(rallyFile(m.id), { schemaVersion: SCHEMA, matchId: m.id, games: m.live?.games || [], rallies }); };

function backup(tag) { try { fs.mkdirSync(BACKUPS, { recursive: true }); fs.cpSync(DATA, path.join(BACKUPS, tag), { recursive: true }); } catch (e) { console.error('backup failed', e.message); } }
const dailyBackup = () => { const d = 'daily-' + now().slice(0, 10); if (!fs.existsSync(path.join(BACKUPS, d))) backup(d); };

// Encryption for hidden line-ups
const KEY = crypto.createHash('sha256').update(SECRET).update('lineup').digest();
const enc = (o) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const ct = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
const dec = (s) => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()); };

// Auth
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') });
const sign = (p) => { const b = Buffer.from(JSON.stringify(p)).toString('base64url'); return b + '.' + crypto.createHmac('sha256', SECRET).update(b).digest('base64url'); };
function verify(tok) {
  const [b, s] = (tok || '').split('.');
  if (!b || !s || crypto.createHmac('sha256', SECRET).update(b).digest('base64url') !== s) return null;
  const p = JSON.parse(Buffer.from(b, 'base64url')); return p.exp > Date.now() ? p : null;
}

// ---------------- Seed ----------------
function seed() {
  if (!db.tournaments.length) {
    const d = now().slice(0, 10);
    db.tournaments.push({ id: 'T-0001', name: 'DPS Badminton Tournament', venue: 'Main Hall', startDate: d, endDate: d, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, courts: ['Court 1', 'Court 2', 'Court 3', 'Court 4'], minRest: 15, matchMinutes: 30, ruleSetId: null, allowMultiScoring: false });
  }
  for (const p of Object.values(E.PRESETS)) if (!by('ruleSets', p.id)) db.ruleSets.push({ ...p, builtin: true });
  if (!db.users.length) {
    const mk = (username, pw, role, name) => db.users.push({ id: nextId('U'), username, role, name, ...(({ salt, hash }) => ({ salt, hash }))(hashPw(pw)) });
    mk('admin', 'admin123', 'organiser', 'Organiser'); mk('referee1', 'ref123', 'referee', 'Referee 1'); mk('referee2', 'ref123', 'referee', 'Referee 2');
  }
  Object.keys(FILES).forEach(saveColl); saveMeta();
}
seed(); dailyBackup(); setInterval(dailyBackup, 6 * 3600e3).unref();

// ---------------- Domain helpers ----------------
const T = () => db.tournaments[0];
const dateOf = (m) => (m.time || T().startDate || now()).slice(0, 10);
const gAbbr = (s) => { s = String(s || '').trim().toLowerCase(); return s[0] === 'm' ? 'M' : s[0] === 'f' || s[0] === 'w' ? 'F' : null; };
const ageOn = (dob, cutoff) => { const d = new Date(dob), c = new Date(cutoff); let a = c.getFullYear() - d.getFullYear(); const m = c.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && c.getDate() < d.getDate())) a--; return a; };
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(new Date(s));
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const STARTED = ['In progress', 'Suspended', 'Completed', 'Confirmed'];
const nodesOf = (ev) => (ev.type === 'team' ? db.ties : db.matches).filter((n) => n.eventId === ev.id);
const eventStarted = (ev) => db.matches.some((m) => m.eventId === ev.id && STARTED.includes(m.state));

function rulesFor(m) {
  const ev = by('events', m.eventId), slot = ev.template?.find((s) => s.id === m.slot);
  const id = slot?.ruleSetId || m.ruleSetId || ev.stageRules?.[m.stage] || ev.ruleSetId || T().ruleSetId || E.defaultPresetId(dateOf(m));
  const r = by('ruleSets', id) || E.PRESETS[id] || E.PRESETS[E.defaultPresetId(dateOf(m))];
  const { id: rid, name, games, points, deuce, cap, intervalAt, breakSec, changeEndsAt } = r;
  return { id: rid, name, games, points, deuce, cap, intervalAt, breakSec, changeEndsAt };
}

function eligibility(ev, p) {
  const errs = [];
  if (ev.type !== 'mixed') {
    const g = ev.gender === 'male' ? 'M' : ev.gender === 'female' ? 'F' : null;
    if (g && p.gender !== g) errs.push(`${p.name}: wrong gender for ${ev.name}`);
  }
  if (ev.minAge != null || ev.maxAge != null) {
    if (!p.dob) errs.push(`${p.name}: date of birth required for age-limited event`);
    else { const a = ageOn(p.dob, ev.ageCutoff || T().startDate); if ((ev.minAge != null && a < ev.minAge) || (ev.maxAge != null && a > ev.maxAge)) errs.push(`${p.name}: age ${a} outside limit ${ev.minAge ?? 0}-${ev.maxAge ?? 'no limit'}`); }
  }
  return errs;
}

// ---------------- Imports (preview + commit) ----------------
function importPlayers(rows, commit) {
  const seen = new Set(), out = [];
  rows.forEach((r, i) => {
    const errs = [], id = String(r.player_id || '').trim(), name = String(r.name || '').trim(), g = gAbbr(r.gender), category = String(r.category || '').trim(), dob = String(r.date_of_birth || '').trim(), flat = String(r.flat || '').trim();
    if (!id) errs.push('player_id missing'); else if (seen.has(id)) errs.push('Duplicate ID'); seen.add(id);
    if (!name) errs.push('name missing');
    if (!g) errs.push('gender missing or invalid');
    if (dob && !validDate(dob)) errs.push('date_of_birth must be YYYY-MM-DD');
    out.push({ line: i + 2, status: errs.length ? 'error' : by('players', id) ? 'update' : 'new', errors: errs, data: { id, name, gender: g, category: category || null, dob: dob || null, flat: flat || null, phone: r.phone || null, email: r.email || null, club: r.club || null } });
  });
  const valid = out.filter((r) => !r.errors.length);
  if (commit) {
    if (valid.length > 5) backup('upload-' + now().replace(/[:.]/g, '-'));
    tx(['players'], () => valid.forEach((r) => { const ex = by('players', r.data.id); if (ex) Object.assign(ex, r.data); else db.players.push({ ...r.data, tournamentId: T().id }); }));
  }
  return { rows: out, valid: valid.length, errors: out.length - valid.length };
}

function importEntries(ev, rows, commit) {
  const entries = db.entries.filter((e) => e.eventId === ev.id), out = [], plan = [];
  const player = (id) => by('players', String(id || '').trim());
  const seedOf = (r, errs) => { if (r.seed === '' || r.seed == null) return null; const s = +r.seed; if (!Number.isInteger(s) || s < 1) { errs.push('seed must be a positive whole number'); return null; } return s; };
  const inEvent = (pid, exceptId) => entries.find((e) => e.id !== exceptId && e.playerIds.includes(pid));
  const seenP = new Set();
  const addRow = (line, errs, data) => out.push({ line, status: errs.length ? 'error' : data.existing ? 'update' : 'new', errors: errs, data });

  if (ev.type === 'team') {
    const squad = ev.squad || E.DEFAULT_SQUAD, teams = new Map();
    rows.forEach((r, i) => { const t = String(r.team_name || '').trim(); if (!teams.has(t)) teams.set(t, []); teams.get(t).push({ r, line: i + 2 }); });
    for (const [tn, list] of teams) {
      const terrs = []; let men = 0, women = 0, caps = 0; const ids = [];
      if (!tn) terrs.push('team_name missing');
      const rowErrs = list.map(({ r }) => {
        const errs = [], p = player(r.player_id), role = String(r.role || 'player').trim().toLowerCase();
        if (!p) errs.push('Unknown player ID'); else {
          if (ids.includes(p.id)) errs.push('Player listed twice in team'); ids.push(p.id);
          if (seenP.has(p.id)) errs.push('Player in two teams'); seenP.add(p.id);
          const ex = inEvent(p.id); if (ex && ex.name !== tn) errs.push(`Player already in team ${ex.name}`);
          errs.push(...eligibility(ev, p)); p.gender === 'M' ? men++ : women++;
        }
        if (!['captain', 'player'].includes(role)) errs.push('role must be captain or player'); else if (role === 'captain') caps++;
        return errs;
      });
      if (men !== squad.men || women !== squad.women) terrs.push(`Squad must be ${squad.men} men + ${squad.women} women (found ${men} + ${women})`);
      if (caps !== 1) terrs.push(caps ? 'More than one captain' : 'No captain');
      const existing = entries.find((e) => e.name === tn);
      list.forEach(({ r, line }, i) => addRow(line, [...rowErrs[i], ...terrs], { team: tn, player_id: r.player_id, role: r.role, seed: r.seed, existing: !!existing }));
      const errs = rowErrs.flat().concat(terrs);
      if (!errs.length) {
        const captain = list.find(({ r }) => String(r.role).trim().toLowerCase() === 'captain').r.player_id.trim();
        const e2 = []; plan.push({ existing, name: tn, playerIds: ids, captainId: captain, seed: seedOf(list[0].r, e2) });
      }
    }
  } else {
    rows.forEach((r, i) => {
      const errs = [], line = i + 2, seed = seedOf(r, errs); let ids = [], existing = null;
      if (ev.type === 'singles') {
        const p = player(r.player_id); if (!p) errs.push('Unknown player ID'); else {
          errs.push(...eligibility(ev, p)); if (seenP.has(p.id)) errs.push('Entered twice'); seenP.add(p.id); ids = [p.id]; existing = inEvent(p.id);
        }
      } else {
        const a = player(ev.type === 'mixed' ? r.male_player_id : r.player1_id), b = player(ev.type === 'mixed' ? r.female_player_id : r.player2_id);
        if (!a || !b) errs.push('Unknown player ID'); else {
          if (a.id === b.id) errs.push('Same player twice');
          if (ev.type === 'mixed' && (a.gender !== 'M' || b.gender !== 'F')) errs.push('Genders do not match the columns');
          errs.push(...eligibility(ev, a), ...eligibility(ev, b));
          ids = [a.id, b.id];
          for (const p of ids) { if (seenP.has(p)) errs.push('Player already paired in this event'); seenP.add(p); }
          const ex = entries.find((e) => e.playerIds.some((x) => ids.includes(x)));
          if (ex) { if ([...ex.playerIds].sort().join() === [...ids].sort().join()) existing = ex; else errs.push('Player already paired in this event'); }
        }
      }
      addRow(line, [...new Set(errs)], { ...r, existing: !!existing });
      if (!errs.length) {
        const ps = ids.map(player), name = ev.type === 'singles' ? ps[0].name : String(r.pair_name || '').trim() || ps.map((p) => p.name).join(' / ');
        plan.push({ existing, name, playerIds: ids, seed });
      }
    });
  }
  if (commit) {
    if (plan.length > 3) backup('upload-' + now().replace(/[:.]/g, '-'));
    tx(['entries'], () => plan.forEach((p) => {
      if (p.existing) { p.existing.seed = p.seed; p.existing.name = p.name; if (ev.type === 'team' && !db.ties.some((t) => t.entryAId === p.existing.id || t.entryBId === p.existing.id)) { p.existing.playerIds = p.playerIds; p.existing.captainId = p.captainId; } }
      else db.entries.push({ id: nextId('EN'), eventId: ev.id, name: p.name, playerIds: p.playerIds, captainId: p.captainId || null, seed: p.seed, poolId: null });
    }));
  }
  const bad = out.filter((r) => r.errors.length).length;
  return { rows: out, valid: out.length - bad, errors: bad, entries: plan.length };
}

// ---------------- Pools, fixtures, bracket ----------------
function makePools(ev, count, method) {
  const es = db.entries.filter((e) => e.eventId === ev.id);
  const pools = Array.from({ length: count }, (_, i) => ({ id: nextId('PL'), eventId: ev.id, name: 'Pool ' + String.fromCharCode(65 + i), entryIds: [], qualifiers: ev.qualifiersPerPool || 2, lots: [] }));
  if (method !== 'manual') {
    const seeded = es.filter((e) => e.seed).sort((a, b) => a.seed - b.seed), rest = shuffle(es.filter((e) => !e.seed));
    const order = method === 'snake' ? [...seeded, ...rest] : shuffle(es);
    order.forEach((e, i) => { const r = i % (2 * count), idx = method === 'snake' ? (r < count ? r : 2 * count - 1 - r) : i % count; pools[idx].entryIds.push(e.id); });
  }
  db.pools = db.pools.filter((p) => p.eventId !== ev.id).concat(pools);
  es.forEach((e) => { e.poolId = pools.find((p) => p.entryIds.includes(e.id))?.id || null; });
}

function mkMatch(ev, o) {
  const side = (eid, ph) => ({ entryId: eid || null, playerIds: eid && !o.tieId ? [...by('entries', eid).playerIds] : [], placeholder: ph || null });
  const m = { id: nextId('M'), eventId: ev.id, poolId: o.poolId || null, tieId: o.tieId || null, stage: o.stage, label: o.label, round: o.round || 1, slot: o.slot || null, sideA: side(o.a, o.phA), sideB: side(o.b, o.phB), court: null, time: null, refereeId: null, scorerId: null, scorerName: null, ruleSetId: null, state: 'Scheduled', live: null, result: null, winner: null, incidents: [] };
  if (!o.tieId && o.a && o.b) m.state = 'Ready';
  db.matches.push(m); return m;
}
function mkNode(ev, o) {
  if (ev.type !== 'team') return mkMatch(ev, o);
  const t = { id: nextId('T'), eventId: ev.id, poolId: o.poolId || null, stage: o.stage, label: o.label, round: o.round || 1, entryAId: o.a || null, entryBId: o.b || null, phA: o.phA || null, phB: o.phB || null, court: null, time: null, refereeId: null, state: 'Scheduled', winner: null, score: { A: 0, B: 0 }, lineupSubmitted: {}, unlocked: {} };
  db.ties.push(t);
  (ev.template || E.DEFAULT_TEMPLATE).forEach((s) => mkMatch(ev, { ...o, tieId: t.id, slot: s.id, label: `${o.label} ${s.id}`, a: o.a, b: o.b, phA: null, phB: null }));
  return t;
}
const setTieEntry = (t, side, eid) => {
  t['entry' + side + 'Id'] = eid; t['ph' + side] = null;
  db.matches.filter((m) => m.tieId === t.id).forEach((m) => { m['side' + side].entryId = eid; m['side' + side].placeholder = null; });
};

function generateFixtures(ev) {
  if (eventStarted(ev)) throw bad('Matches have already started in this event');
  const pools = db.pools.filter((p) => p.eventId === ev.id);
  if (!pools.length) throw bad('Create pools first');
  db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage === 'POOL'));
  db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage === 'POOL'));
  for (const pool of pools) {
    const ids = [...pool.entryIds]; if (ids.length % 2) ids.push(null);
    const n = ids.length; let k = 0;
    for (let r = 0; r < n - 1; r++) {
      for (let i = 0; i < n / 2; i++) {
        const a = ids[i], b = ids[n - 1 - i]; if (!a || !b) continue;
        mkNode(ev, { poolId: pool.id, stage: 'POOL', label: `${pool.name.replace('Pool ', '')}${++k}`, round: r + 1, a, b });
      }
      ids.splice(1, 0, ids.pop());
    }
  }
}

function buildBracket(ev, perPool, extra) {
  const pools = db.pools.filter((p) => p.eventId === ev.id);
  const pending = nodesOf(ev).filter((n) => n.stage === 'POOL' && !['Confirmed', 'Not played', 'Completed'].includes(n.state));
  if (!pools.length || !nodesOf(ev).some((n) => n.stage === 'POOL')) throw bad('Generate pool fixtures first');
  if (pending.length) throw bad(`${pending.length} pool ${ev.type === 'team' ? 'tie(s)' : 'match(es)'} not finished yet`);
  
  // Manual mode: first-round fixtures are defined by the organiser (e.g. A1 v B2, X1 = best extra)
  if (ev.bracketConfig?.type === 'manual') {
    const tables = pools.map((p) => ({ pool: p, rows: E.standings(p.entryIds, E.poolUnits(ev, p.id, db.matches, db.ties), { team: ev.type === 'team', order: ev.rankOrder, lots: p.lots }) }));
    const letter = (p) => String(p.name).replace(/^pool\s*/i, '').trim().toUpperCase();
    const q = (p) => p.qualifiers ?? 2;
    const extras = tables.flatMap((t) => (t.rows[q(t.pool)] ? [t.rows[q(t.pool)]] : [])).sort((x, y) => E.compareAvg(x, y)).map((r) => r.id);
    const resolve = (tok) => {
      const m = String(tok || '').trim().toUpperCase().match(/^([A-Z]+)(\d+)$/); if (!m) throw bad('Fill in every fixture slot');
      const n = +m[2] - 1;
      if (m[1] === 'X') { if (!extras[n]) throw bad(tok + ' is not available (not enough pools have a next-placed team)'); return extras[n]; }
      const t = tables.find((x) => letter(x.pool) === m[1]); if (!t) throw bad('Unknown pool in ' + tok);
      if (!t.rows[n]) throw bad(tok + ' does not exist (pool has ' + t.rows.length + ' entries)'); return t.rows[n].id;
    };
    const ms = ev.bracketConfig.matchups || [], count = ms.length;
    if (![1, 2, 4, 8].includes(count)) throw bad('Define 1, 2, 4 or 8 first-round fixtures');
    const pairs = ms.map((m) => [resolve(m.sideA), resolve(m.sideB)]);
    const used = pairs.flat(); if (new Set(used).size !== used.length) throw bad('A player/team is used in more than one slot');
    db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage !== 'POOL'));
    db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage !== 'POOL'));
    let prev = null, cnt = count, round = 0;
    while (cnt >= 1) {
      const stage = E.stageName(cnt), cur = [];
      for (let i = 0; i < cnt; i++) {
        const label = stage === 'F' ? 'F' : stage + (i + 1);
        if (round === 0) cur.push(mkNode(ev, { stage, label, round: 1, a: pairs[i][0], b: pairs[i][1] }));
        else {
          const node = mkNode(ev, { stage, label, round: round + 1 }); cur.push(node);
          [0, 1].forEach((j) => {
            const child = prev[2 * i + j], side = j ? 'B' : 'A';
            child.feeds = { kind: ev.type === 'team' ? 'tie' : 'match', id: node.id, side }; node['ph' + side] = `Winner of ${child.label}`;
            if (ev.type !== 'team') node['side' + side].placeholder = node['ph' + side]; else db.matches.filter((m) => m.tieId === node.id).forEach((m) => { m['side' + side].placeholder = node['ph' + side]; });
          });
        }
      }
      prev = cur; cnt /= 2; round++;
    }
    ev.bracketPublished = false;
    return;
  }

  // Automatic mode (existing logic)
  const tables = pools.map((p) => ({ pool: p, rows: E.standings(p.entryIds, E.poolUnits(ev, p.id, db.matches, db.ties), { team: ev.type === 'team', order: ev.rankOrder, lots: p.lots }) }));
  const seeds = [];
  const q = (p) => (perPool != null ? perPool : p.qualifiers ?? 2), maxQ = Math.max(...tables.map((t) => q(t.pool)));
  for (let r = 0; r < maxQ; r++) tables.forEach((t) => { if (r < q(t.pool) && t.rows[r]) seeds.push({ entryId: t.rows[r].id, poolId: t.pool.id }); });
  if (extra > 0) {
    tables.flatMap((t) => (t.rows[q(t.pool)] ? [{ row: t.rows[q(t.pool)], poolId: t.pool.id }] : [])).sort((a, b) => E.compareAvg(a.row, b.row)).slice(0, extra).forEach((c) => seeds.push({ entryId: c.row.id, poolId: c.poolId }));
  }
  const n = seeds.length; if (n < 2) throw bad('At least 2 qualifiers are needed');
  if (n > 16) throw bad('At most 16 qualifiers are supported');
  db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage !== 'POOL'));
  db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage !== 'POOL'));
  let size = 2; while (size < n) size *= 2;
  const slots = E.seedOrder(size).map((s) => seeds[s - 1] || null);
  for (let i = 0; i < size; i += 2) { // keep same-pool entries apart where the bracket allows
    const a = slots[i], b = slots[i + 1];
    if (a && b && a.poolId === b.poolId) for (let j = 0; j < size; j += 2) {
      const c = slots[j], d = slots[j + 1];
      if (j !== i && c && d && d.poolId !== a.poolId && c.poolId !== b.poolId) { [slots[i + 1], slots[j + 1]] = [d, b]; break; }
    }
  }
  let prev = null, count = size / 2, round = 0;
  while (count >= 1) {
    const stage = E.stageName(count), cur = [];
    for (let i = 0; i < count; i++) {
      const label = stage === 'F' ? 'F' : stage + (i + 1);
      if (round === 0) {
        const a = slots[2 * i], b = slots[2 * i + 1];
        cur.push(a && b ? mkNode(ev, { stage, label, round: 1, a: a.entryId, b: b.entryId }) : null);
      } else {
        const node = mkNode(ev, { stage, label, round: round + 1 }); cur.push(node);
        [0, 1].forEach((j) => {
          const child = prev[2 * i + j], side = j ? 'B' : 'A';
          if (child) { child.feeds = { kind: ev.type === 'team' ? 'tie' : 'match', id: node.id, side }; node['ph' + side] = `Winner of ${child.label}`; if (ev.type !== 'team') node['side' + side].placeholder = node['ph' + side]; else db.matches.filter((m) => m.tieId === node.id).forEach((m) => { m['side' + side].placeholder = node['ph' + side]; }); }
          else { const s = slots[2 * (2 * i + j)] || slots[2 * (2 * i + j) + 1]; placeEntry(node, side, s.entryId); }
        });
      }
    }
    prev = cur; count /= 2; round++;
  }
  ev.bracketPublished = false;
}
function placeEntry(node, side, eid) {
  if (node.entryAId !== undefined) { setTieEntry(node, side, eid); return; }
  node['side' + side] = { entryId: eid, playerIds: [...by('entries', eid).playerIds], placeholder: null };
  if (node.sideA.entryId && node.sideB.entryId) node.state = 'Ready';
}
function advance(node, winEntry) {
  const f = node.feeds; if (!f) return;
  const next = (f.kind === 'tie' ? db.ties : db.matches).find((x) => x.id === f.id);
  const cur = next.entryAId !== undefined ? next['entry' + f.side + 'Id'] : next['side' + f.side].entryId;
  if (cur === winEntry) return;
  if (cur && next.state && STARTED.includes(next.state) || (cur && db.matches.some((m) => m.tieId === next.id && STARTED.includes(m.state)))) throw new HttpError(409, 'Next round has already started; cannot change this result');
  placeEntry(next, f.side, winEntry);
}

function updateTie(t) {
  const ev = by('events', t.eventId), ms = db.matches.filter((m) => m.tieId === t.id);
  const wins = { A: 0, B: 0 }; ms.forEach((m) => { if (m.state === 'Confirmed') wins[m.winner]++; });
  const wc = Math.floor(ms.length / 2) + 1, stop = t.stopAtWin ?? ev.stopAtWin;
  // Don't mark remaining matches as Not played - allow them to be played even after tie is decided
  // if (stop && (wins.A >= wc || wins.B >= wc)) ms.forEach((m) => { if (['Scheduled', 'Ready'].includes(m.state)) { m.state = 'Not played'; m.live = null; } });
  t.score = wins; t.needsDecision = false;
  
  // If stopAtWin is enabled and one team has won enough matches, complete the tie immediately
  // even if there are unplayed matches
  if (stop && (wins.A >= wc || wins.B >= wc)) {
    let w = wins.A >= wc ? 'A' : 'B';
    setTieWinner(t, w);
    return;
  }
  
  if (ms.some((m) => !['Confirmed', 'Not played'].includes(m.state))) { t.winner = null; t.state = wins.A + wins.B ? 'In progress' : 'Scheduled'; return; }
  let w = wins.A !== wins.B ? (wins.A > wins.B ? 'A' : 'B') : null;
  if (!w) {
    const tot = (f) => ms.filter((m) => m.state === 'Confirmed').reduce((s, m) => s + (m.result.games || []).reduce((q, g) => q + f(g), 0), 0);
    for (const f of [(g) => (g[0] > g[1] ? 1 : g[1] > g[0] ? -1 : 0), (g) => g[0] - g[1]]) { const d = tot(f); if (d) { w = d > 0 ? 'A' : 'B'; break; } }
  }
  if (!w) { t.needsDecision = true; t.state = 'In progress'; return; }
  setTieWinner(t, w);
}
function setTieWinner(t, w) {
  t.winner = w; t.state = 'Completed'; t.needsDecision = false;
  advance(t, w === 'A' ? t.entryAId : t.entryBId);
  if (t.stage === 'F') by('events', t.eventId).status = 'Completed';
}

function afterConfirm(m) {
  if (m.tieId) return updateTie(by('ties', m.tieId));
  advance(m, m.winner === 'A' ? m.sideA.entryId : m.sideB.entryId);
  if (m.stage === 'F') by('events', m.eventId).status = 'Completed';
}
function confirmMatch(m) {
  if (!m.result) {
    const r = E.replay(m.rules, m.setup, readRallies(m.id));
    if (!r.over) throw bad('Match is not finished');
    m.result = { winner: r.winner, type: 'normal', games: r.games };
  }
  m.winner = m.result.winner; m.state = 'Confirmed'; m.confirmedAt = now();
  afterConfirm(m);
}

// ---------------- Schedule warnings ----------------
function conflicts(node, kind) {
  const t = T(), dur = (t.matchMinutes || 30) * 60000, rest = (t.minRest ?? 15) * 60000, w = [];
  const at = Date.parse(node.time); if (!at) return w;
  const mine = kind === 'match' ? [...node.sideA.playerIds, ...node.sideB.playerIds] : [];
  if (!mine.length) return w;
  for (const o of db.matches) {
    if (o.id === node.id || !o.time || ['Confirmed', 'Not played'].includes(o.state)) continue;
    const shared = [...o.sideA.playerIds, ...o.sideB.playerIds].filter((p) => mine.includes(p)); if (!shared.length) continue;
    const gap = Math.abs(Date.parse(o.time) - at);
    for (const p of new Set(shared)) w.push(`${by('players', p)?.name || p}: ${gap < dur ? 'booked in two places at once' : gap < dur + rest ? `less than ${t.minRest ?? 15} min rest` : null} (${o.label}, ${o.time.replace('T', ' ')})`);
  }
  return w.filter((x) => !x.includes(': null'));
}

// ---------------- Public view ----------------
function publicView(u) {
  const org = u?.role === 'organiser' || u?.role === 'admin', hidden = new Set(db.events.filter((e) => !e.bracketPublished).map((e) => e.id));
  const show = (n) => org || n.stage === 'POOL' || !hidden.has(n.eventId);
  const matches = db.matches.filter(show), vis = new Set();
  matches.forEach((m) => [...m.sideA.playerIds, ...m.sideB.playerIds].forEach((p) => vis.add(p)));
  const evT = Object.fromEntries(db.events.map((e) => [e.id, e.type]));
  const entries = db.entries.map((e) => { const team = evT[e.eventId] === 'team'; if (!team) e.playerIds.forEach((p) => vis.add(p)); return { id: e.id, eventId: e.eventId, name: e.name, seed: e.seed, poolId: e.poolId, playerIds: team ? undefined : e.playerIds }; });
  return {
    v: Date.now(), tournament: T(), ruleSets: db.ruleSets,
    events: db.events.map(({ id, name, type, gender, minAge, maxAge, status, ruleSetId, stageRules, squad, template, constraints, stopAtWin, bracketPublished, qualifiersPerPool, ageCutoff, bracketConfig }) => ({ id, name, type, gender, minAge, maxAge, status, ruleSetId, stageRules, squad, template, constraints, stopAtWin, bracketPublished, qualifiersPerPool, ageCutoff, bracketConfig })),
    entries, pools: db.pools, matches,
    ties: db.ties.filter(show).map((t) => ({ ...t, lineupSubmitted: undefined, unlocked: undefined, lineup: { A: !!t.lineupSubmitted?.[t.entryAId], B: !!t.lineupSubmitted?.[t.entryBId] } })),
    teams: db.teams.map(({ id, name, playerIds, captainId, men, women }) => ({ id, name, playerIds, captainId, men, women })),
    players: db.players.filter((p) => vis.has(p.id)).map(({ id, name, gender, club }) => ({ id, name, gender, club })),
    referees: db.users.filter((x) => x.role === 'referee').map((x) => ({ id: x.id, name: x.name })),
  };
}

// ---------------- HTTP plumbing ----------------
const routes = [];
const route = (m, p, fn, o = {}) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, o });
const DEV = false; // Set to false for production to require authentication
const role = (c, ...rs) => { if (!c.u) throw new HttpError(401, 'Sign in required'); if (c.u.role !== 'admin' && !rs.includes(c.u.role)) throw forbid(); };
const must = (coll, id, what = coll) => by(coll, id) || (() => { throw nf(`${what} not found`); })();
const clients = new Set();
const broadcast = (obj) => { const s = `data: ${JSON.stringify(obj)}\n\n`; for (const r of clients) r.write(s); };
const userView = (x) => ({ id: x.id, username: x.username, role: x.role, name: x.name, entryId: x.entryId || null });

route('POST', '/api/login', (c) => {
  const u = db.users.find((x) => x.username === String(c.b.username || '').trim());
  if (!u || !u.salt || crypto.scryptSync(String(c.b.password || ''), u.salt, 32).toString('hex') !== u.hash) throw new HttpError(401, 'Wrong username or password');
  return { token: sign({ uid: u.id, exp: Date.now() + 7 * 86400e3 }), user: userView(u) };
});
route('GET', '/api/public', (c) => publicView(c.u));
route('GET', '/api/matches/:id/rallies', (c) => { must('matches', c.p.id, 'Match'); return { rallies: readRallies(c.p.id) }; });
route('GET', '/api/admin', (c) => {
  role(c, 'organiser', 'admin');
  return { players: db.players, teams: db.teams, entries: db.entries, users: db.users.map(userView), audit: db.auditLog.slice(-200).reverse(), backups: fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).slice(-10) : [] };
});

// --- setup
route('PUT', '/api/tournament', (c) => { role(c, 'organiser'); tx(['tournaments'], () => { const t = T(), b = c.b; for (const k of ['name', 'venue', 'startDate', 'endDate', 'timezone', 'ruleSetId', 'minRest', 'matchMinutes', 'allowMultiScoring']) if (k in b) t[k] = b[k] === '' ? null : b[k]; if (b.courts) t.courts = [].concat(b.courts).map((s) => String(s).trim()).filter(Boolean); }); });
route('POST', '/api/rulesets', (c) => {
  role(c, 'organiser'); const b = c.b;
  if (![1, 3, 5].includes(+b.games)) throw bad('games must be 1, 3 or 5');
  if (!(+b.points > 0)) throw bad('points must be positive');
  return tx(['ruleSets'], () => { const r = { id: nextId('RS'), name: String(b.name || 'Custom'), games: +b.games, points: +b.points, deuce: !!b.deuce, cap: +b.cap || +b.points, intervalAt: +b.intervalAt || 0, breakSec: +b.breakSec || 0, changeEndsAt: +b.changeEndsAt || 0 }; db.ruleSets.push(r); return r; });
});
function eventFields(b) {
  const type = b.type; if (!['singles', 'doubles', 'mixed', 'team'].includes(type)) throw bad('type must be singles, doubles, mixed or team');
  const gender = type === 'mixed' ? 'open' : b.gender || 'open';
  if (!['male', 'female', 'open'].includes(gender)) throw bad('gender must be male, female or open');
  const num = (v) => (v === '' || v == null ? null : +v);
  const f = { name: String(b.name || '').trim(), type, gender, minAge: num(b.minAge), maxAge: num(b.maxAge), ageCutoff: b.ageCutoff || null, ruleSetId: b.ruleSetId || null, stageRules: b.stageRules || {}, qualifiersPerPool: +b.qualifiersPerPool || 2, stopAtWin: !!b.stopAtWin, bracketConfig: b.bracketConfig || null };
  if (!f.name) throw bad('name required');
  if (type === 'team') {
    f.squad = { men: +(b.squad?.men ?? 5), women: +(b.squad?.women ?? 2) };
    f.template = b.template || E.DEFAULT_TEMPLATE; f.constraints = { ...E.DEFAULT_CONSTRAINTS, ...(b.constraints || {}) };
    const errs = E.checkTemplate(f.template, f.squad, f.constraints); if (errs.length) throw bad(errs.join('; '), { errors: errs });
  }
  return f;
}
route('POST', '/api/events', (c) => { role(c, 'organiser'); const f = eventFields(c.b); return tx(['events'], () => { const ev = { id: nextId('E'), tournamentId: T().id, status: 'Draft', bracketPublished: false, ...f }; db.events.push(ev); return ev; }); });
route('PATCH', '/api/events/:id', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  // Allow bracketConfig changes even after event has started (needed for knockout bracket setup)
  const isOnlyBracketConfig = Object.keys(c.b).length === 1 && 'bracketConfig' in c.b;
  if (eventStarted(ev) && !isOnlyBracketConfig) throw bad('Event has started; settings are locked');
  const f = eventFields({ ...ev, ...c.b }); return tx(['events'], () => Object.assign(ev, f));
});
route('POST', '/api/events/:id/status', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); if (!['Draft', 'Running', 'Completed'].includes(c.b.status)) throw bad('Bad status'); tx(['events'], () => { ev.status = c.b.status; }); });
route('POST', '/api/events/:id/stage-rules', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.ruleSetId = c.b.ruleSetId || null; ev.stageRules = c.b.stageRules || {}; }); });

function refsTo(coll, id) {
  const out = [];
  for (const [n, list] of Object.entries(REFS)) for (const [p, t] of list) if (t === coll) for (const rec of db[n]) if ([].concat(getPath(rec, p) ?? []).includes(id)) out.push(`${n}: ${rec.label || rec.name || rec.id}`);
  return [...new Set(out)];
}
function del(coll, id, what) {
  const refs = refsTo(coll, id); if (refs.length) throw new HttpError(409, `${what} is referenced by other records`, { refs });
  tx([coll], () => { db[coll] = db[coll].filter((x) => x.id !== id); });
}
route('DELETE', '/api/players/:id', (c) => { role(c, 'organiser'); must('players', c.p.id, 'Player'); del('players', c.p.id, 'Player'); });

// --- teams
route('POST', '/api/teams', (c) => {
  role(c, 'organiser');
  if (!c.b.name || !c.b.playerIds) throw bad('name and playerIds required');
  const men = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'M')).length;
  const women = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'F')).length;
  return tx(['teams'], () => {
    const t = { id: nextId('TM'), name: String(c.b.name), playerIds: c.b.playerIds, captainId: c.b.captainId || null, men, women, createdAt: now() };
    db.teams.push(t);
    return t;
  });
});
route('PATCH', '/api/teams/:id', (c) => {
  role(c, 'organiser'); const t = must('teams', c.p.id, 'Team');
  return tx(['teams'], () => {
    if (c.b.name) t.name = String(c.b.name);
    if (c.b.playerIds) {
      t.playerIds = c.b.playerIds;
      t.men = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'M')).length;
      t.women = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'F')).length;
    }
    if ('captainId' in c.b) t.captainId = c.b.captainId || null;
  });
});
route('DELETE', '/api/teams/:id', (c) => { role(c, 'organiser'); must('teams', c.p.id, 'Team'); del('teams', c.p.id, 'Team'); });
route('GET', '/api/teams', (c) => { return db.teams.map(({ id, name }) => ({ id, name })); });
route('GET', '/api/rule-sets', (c) => { return db.ruleSets; });
route('POST', '/api/rule-sets', (c) => { role(c, 'organiser'); const rs = c.b; rs.id = nextId('RS'); rs.builtin = false; db.ruleSets.push(rs); return rs; });
route('PUT', '/api/rule-sets/:id', (c) => { role(c, 'organiser'); const rs = must('ruleSets', c.p.id, 'RuleSet'); if (rs.builtin) throw bad('Cannot edit built-in rule sets'); Object.assign(rs, { name: c.b.name, games: c.b.games, points: c.b.points, cap: c.b.cap, intervalAt: c.b.intervalAt, breakSec: c.b.breakSec, changeEndsAt: c.b.changeEndsAt, deuce: c.b.deuce }); return rs; });
route('DELETE', '/api/rule-sets/:id', (c) => { role(c, 'organiser'); const rs = must('ruleSets', c.p.id, 'RuleSet'); if (rs.builtin) throw bad('Cannot delete built-in rule sets'); del('ruleSets', c.p.id, 'RuleSet'); });

route('DELETE', '/api/entries/:id', (c) => {
  role(c, 'organiser'); const e = must('entries', c.p.id, 'Entry');
  const refs = refsTo('entries', e.id).filter((r) => !r.startsWith('pools:'));
  if (refs.length) throw new HttpError(409, 'Entry has scheduled matches', { refs });
  tx(['entries', 'pools'], () => { db.pools.forEach((p) => { p.entryIds = p.entryIds.filter((x) => x !== e.id); }); db.entries = db.entries.filter((x) => x.id !== e.id); });
});
route('DELETE', '/api/events/:id', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) || nodesOf(ev).length || db.entries.some((e) => e.eventId === ev.id)) throw new HttpError(409, 'Remove the event entries and fixtures first');
  tx(['events', 'pools'], () => { db.pools = db.pools.filter((p) => p.eventId !== ev.id); db.events = db.events.filter((e) => e.id !== ev.id); });
});

// --- players & entries
route('POST', '/api/players/import', (c) => { role(c, 'organiser'); return importPlayers(c.b.rows || [], !!c.b.commit); });
route('POST', '/api/events/:id/entries/import', (c) => { role(c, 'organiser'); return importEntries(must('events', c.p.id, 'Event'), c.b.rows || [], !!c.b.commit); });
route('PATCH', '/api/entries/:id', (c) => { role(c, 'organiser'); const e = must('entries', c.p.id, 'Entry'); tx(['entries'], () => { if ('seed' in c.b) e.seed = c.b.seed ? +c.b.seed : null; if (c.b.name) e.name = String(c.b.name); }); });

// --- pools / fixtures / bracket
route('POST', '/api/events/:id/pools', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  const n = +c.b.count; if (!(n >= 1 && n <= 26)) throw bad('count must be 1-26');
  tx(['pools', 'entries', 'matches', 'ties'], () => {
    db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage === 'POOL')); db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage === 'POOL'));
    makePools(ev, n, c.b.method || 'snake'); if (c.b.reason) audit(c.u, 'event', ev.id, c.b.reason, 'pool override');
  });
});
route('POST', '/api/events/:id/pools/add', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  const used = new Set(db.pools.filter((p) => p.eventId === ev.id).map((p) => p.name)), letter = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).find((l) => !used.has('Pool ' + l));
  if (!letter) throw bad('At most 26 pools');
  return tx(['pools'], () => { const p = { id: nextId('PL'), eventId: ev.id, name: 'Pool ' + letter, entryIds: [], qualifiers: ev.qualifiersPerPool || 2, lots: [] }; db.pools.push(p); if (c.b.reason) audit(c.u, 'event', ev.id, c.b.reason, 'pool added'); return p; });
});
route('DELETE', '/api/pools/:id', (c) => {
  role(c, 'organiser'); const p = must('pools', c.p.id, 'Pool'), ev = by('events', p.eventId);
  if (eventStarted(ev) && !c.b?.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  if (nodesOf(ev).some((n) => n.poolId === p.id) || db.matches.some((m) => m.poolId === p.id)) throw bad('This pool has fixtures; delete the fixtures first');
  tx(['pools', 'entries'], () => { db.entries.forEach((e) => { if (e.poolId === p.id) e.poolId = null; }); db.pools = db.pools.filter((x) => x.id !== p.id); });
});
route('POST', '/api/pools/move', (c) => {
  role(c, 'organiser'); const e = must('entries', c.b.entryId, 'Entry'), ev = by('events', e.eventId);
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  if (nodesOf(ev).some((n) => n.stage === 'POOL' && (n.sideA ? [n.sideA.entryId, n.sideB.entryId] : [n.entryAId, n.entryBId]).includes(e.id))) throw bad('Entry already has fixtures; re-create pools or regenerate fixtures');
  tx(['pools', 'entries'], () => { db.pools.filter((p) => p.eventId === ev.id).forEach((p) => { p.entryIds = p.entryIds.filter((x) => x !== e.id); }); e.poolId = c.b.poolId || null; if (e.poolId) must('pools', e.poolId).entryIds.push(e.id); if (c.b.reason) audit(c.u, 'entry', e.id, c.b.reason, 'pool move'); });
});
route('PATCH', '/api/pools/:id', (c) => { role(c, 'organiser'); const p = must('pools', c.p.id, 'Pool'); tx(['pools'], () => { if (c.b.qualifiers != null) p.qualifiers = +c.b.qualifiers; if (c.b.lots) p.lots = c.b.lots; if (c.b.name) p.name = c.b.name; }); });
route('POST', '/api/events/:id/fixtures', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); tx(['matches', 'ties'], () => generateFixtures(ev)); });
route('DELETE', '/api/events/:id/fixtures', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); tx(['matches', 'ties'], () => { db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage === 'POOL')); db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage === 'POOL')); }); });
route('POST', '/api/events/:id/reset-matches', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  tx(['matches', 'ties', 'events', 'lineups', 'auditLog'], () => {
    const gone = db.matches.filter((m) => m.eventId === ev.id && m.stage !== 'POOL');
    db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage !== 'POOL'));
    db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage !== 'POOL'));
    const tieIds = new Set(db.ties.filter((t) => t.eventId === ev.id).map((t) => t.id));
    db.lineups = (db.lineups || []).filter((l) => !tieIds.has(l.tieId) && by('ties', l.tieId));
    db.ties.filter((t) => t.eventId === ev.id).forEach((t) => Object.assign(t, { state: 'Scheduled', winner: null, score: { A: 0, B: 0 }, lineupSubmitted: {}, unlocked: {}, needsDecision: false }));
    db.matches.filter((m) => m.eventId === ev.id).forEach((m) => {
      gone.push(m);
      Object.assign(m, { state: !m.tieId && m.sideA.entryId && m.sideB.entryId ? 'Ready' : 'Scheduled', live: null, result: null, winner: null, setup: null, rules: undefined, scorerId: null, scorerName: null, startedAt: undefined, incidents: [] });
    });
    gone.forEach((m) => { rallyCache.delete(m.id); fs.rmSync(rallyFile(m.id), { force: true }); });
    ev.bracketPublished = false;
    audit(c.u, 'event', ev.id, null, 'all matches reset');
  });
  broadcast({ t: 'all' });
});
route('POST', '/api/events/:id/bracket', (c) => {
  role(c, 'organiser'); const ev = must('events', c.p.id, 'Event');
  if (ev.bracketPublished && eventStarted(ev) && db.matches.some((m) => m.eventId === ev.id && m.stage !== 'POOL' && STARTED.includes(m.state))) throw bad('Knockout has started');
  tx(['matches', 'ties', 'events'], () => buildBracket(ev, c.b.perPool != null && c.b.perPool !== '' ? +c.b.perPool : null, +c.b.extra || 0));
});
route('POST', '/api/events/:id/bracket/publish', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.bracketPublished = true; }); });
route('POST', '/api/events/:id/bracket/unpublish', (c) => { role(c, 'organiser'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.bracketPublished = false; }); });
route('PATCH', '/api/schedule/:kind/:id', (c) => {
  role(c, 'organiser'); const kind = c.p.kind, node = must(kind === 'tie' ? 'ties' : 'matches', c.p.id, kind);
  const b = c.b; let warnings = [];
  tx(['matches', 'ties'], () => {
    const apply = (n) => { for (const k of ['court', 'time', 'refereeId']) if (k in b) n[k] = b[k] || null; };
    apply(node); if (kind === 'match' && 'ruleSetId' in b && !STARTED.includes(node.state)) node.ruleSetId = b.ruleSetId || null;
    if (kind === 'tie') db.matches.filter((m) => m.tieId === node.id).forEach(apply);
    warnings = kind === 'match' ? conflicts(node, 'match') : [];
  });
  return { warnings };
});
route('POST', '/api/ties/:id/winner', (c) => { role(c, 'organiser'); const t = must('ties', c.p.id, 'Tie'); if (!t.needsDecision) throw bad('Tie does not need a decision'); tx(['ties', 'events', 'matches', 'auditLog'], () => { setTieWinner(t, c.b.winner === 'B' ? 'B' : 'A'); audit(c.u, 'tie', t.id, c.b.reason, 'tie decided by organiser'); }); });

// --- users / demo
route('POST', '/api/users', (c) => {
  role(c, 'organiser'); const b = c.b;
  if (!/^[\w.-]{3,}$/.test(b.username || '')) throw bad('username: at least 3 letters/digits');
  if (String(b.password || '').length < 4) throw bad('password: at least 4 characters');
  if (!['organiser', 'referee', 'captain'].includes(b.role)) throw bad('bad role');
  if (db.users.some((x) => x.username === b.username)) throw bad('username already exists');
  if (b.role === 'captain' && !by('entries', b.entryId)) throw bad('captain needs a team entry');
  tx(['users'], () => db.users.push({ id: nextId('U'), username: b.username, role: b.role, name: b.name || b.username, entryId: b.role === 'captain' ? b.entryId : null, ...hashPw(b.password) }));
});
route('DELETE', '/api/users/:id', (c) => { role(c, 'organiser'); if (c.p.id === c.u.id) throw bad('Cannot delete yourself'); must('users', c.p.id, 'User'); del('users', c.p.id, 'User'); });

// --- match flow
const getMatch = (id) => must('matches', id, 'Match');
const isOrg = (c) => ['organiser', 'admin'].includes(c.u?.role);
const isScorer = (c, m) => m.scorerId === c.u.id || isOrg(c);

// Stage order: POOL < QF < SF < F
const STAGE_ORDER = { 'POOL': 0, 'QF': 1, 'SF': 2, 'F': 3 };
const nextLevelStarted = (m) => {
  const ev = by('events', m.eventId);
  if (!ev) return false;
  const currentStageLevel = STAGE_ORDER[m.stage] ?? -1;
  // Check if any match in a higher stage has started
  return db.matches.some(x => x.eventId === ev.id && STAGE_ORDER[x.stage] > currentStageLevel && STARTED.includes(x.state));
};

route('POST', '/api/matches/:id/start', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id), b = c.b;
  const ev = by('events', m.eventId);
  if (m.stage === 'POOL' && ev.bracketPublished && !c.b.reason) throw bad('Pool matches are locked once the bracket is published; an organiser override reason is required');
  if (nextLevelStarted(m) && !c.b.reason) throw bad('Matches in this stage are locked because the next knockout level has already started; an organiser override reason is required');

  if ((m.scorerId === c.u.id || isOrg(c)) && ['In progress', 'Suspended'].includes(m.state)) { if (m.state === 'Suspended') tx(['matches'], () => { m.state = 'In progress'; }); return m; }
  if (m.state === 'Scheduled') throw bad('Match is not created yet');
  if (m.state !== 'Ready') throw bad(`Match cannot be started (${m.state})`);
  if (!T().allowMultiScoring && db.matches.some((x) => x.scorerId === c.u.id && ['In progress', 'Suspended', 'Completed'].includes(x.state))) throw new HttpError(409, 'Finish or hand over your current match first');
  const side = (x) => (x === 'B' ? 'B' : 'A');
  if (b.ruleSetId) m.ruleSetId = b.ruleSetId;
  return tx(['matches'], () => {
    m.rules = rulesFor(m);
    m.setup = { firstServer: side(b.firstServer), srvIdx: +b.srvIdx ? 1 : 0, rcvIdx: +b.rcvIdx ? 1 : 0, endsA: b.endsA === 'right' ? 'right' : 'left', tossWinner: side(b.tossWinner), doubles: m.sideA.playerIds.length > 1 };
    m.scorerId = c.u.id; m.scorerName = c.u.name; m.refereeId = m.refereeId || c.u.id; m.state = 'In progress'; m.startedAt = now();
    m.live = E.liveSummary(E.replay(m.rules, m.setup, [])); writeRallies(m, []); audit(c.u, 'match', m.id, null, 'started'); return m;
  });
});
route('POST', '/api/matches/:id/quick-result', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id), ev = by('events', m.eventId);
  if (m.stage === 'POOL' && ev.bracketPublished && !c.b.reason) throw bad('Pool matches are locked once the bracket is published');
  if (nextLevelStarted(m) && !c.b.reason) throw bad('Matches in this stage are locked because the next knockout level has already started; an organiser override reason is required');
  if (!['Ready', 'In progress', 'Suspended', 'Completed'].includes(m.state)) throw bad(`Cannot generate a result (${m.state})`);
  if (m.state !== 'Ready' && !isScorer(c, m)) throw forbid();
  if (m.state === 'Ready' && !T().allowMultiScoring && db.matches.some((x) => x.scorerId === c.u.id && ['In progress', 'Suspended', 'Completed'].includes(x.state))) throw new HttpError(409, 'Finish or hand over your current match first');
  const out = tx(['matches', 'ties', 'events', 'auditLog'], () => {
    if (m.state === 'Ready') {
      m.rules = rulesFor(m);
      m.setup = { firstServer: 'A', srvIdx: 0, rcvIdx: 0, endsA: 'left', tossWinner: 'A', doubles: m.sideA.playerIds.length > 1 };
      m.scorerId = c.u.id; m.scorerName = c.u.name; m.refereeId = m.refereeId || c.u.id; m.startedAt = now();
    }
    const p = 0.35 + Math.random() * 0.3, rallies = []; let r = E.replay(m.rules, m.setup, rallies), t = Date.now();
    while (!r.over && rallies.length < 400) { rallies.push({ s: Math.random() < p ? 'A' : 'B', t: (t += 15000) }); r = E.replay(m.rules, m.setup, rallies); }
    if (!r.over) throw bad('Could not generate a finished match');
    m.live = E.liveSummary(r); m.state = 'Completed'; m.result = null; writeRallies(m, rallies.slice(0, r.used));
    confirmMatch(m); audit(c.u, 'match', m.id, null, 'random result generated and confirmed (testing)');
    return m;
  });
  broadcast({ t: 'all' });
  return out;
});
route('PUT', '/api/matches/:id/rallies', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id), org = isOrg(c);
  if (!m.setup) throw bad('Match not started');
  if (m.state === 'Confirmed' || (!isScorer(c, m) && org)) { if (!org) throw forbid('Match already confirmed'); if (!c.b.reason) throw bad('A reason is required for corrections'); }
  const rallies = (c.b.rallies || []).filter((r) => r && (r.s === 'A' || r.s === 'B')).map((r) => ({ s: r.s, t: +r.t || Date.now() }));
  const r = E.replay(m.rules, m.setup, rallies), kept = rallies.slice(0, r.used);
  const wasConfirmed = m.state === 'Confirmed';
  tx(['matches', 'ties', 'events', 'auditLog'], () => {
    m.live = E.liveSummary(r);
    if (wasConfirmed) { if (!r.over) throw bad('Corrected rallies must still produce a finished match'); m.result = { winner: r.winner, type: 'normal', games: r.games }; m.winner = r.winner; afterConfirm(m); audit(c.u, 'match', m.id, c.b.reason, 'result corrected'); }
    else if (r.over && m.state === 'In progress') { m.state = 'Completed'; m.result = null; }
    else if (!r.over && m.state === 'Completed') m.state = 'In progress';
    writeRallies(m, kept);
  });
  broadcast({ t: wasConfirmed ? 'all' : 'match', match: m });
  return { used: r.used, state: m.state, live: m.live };
}, { quiet: true });
route('POST', '/api/matches/:id/confirm', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id);
  if (m.state !== 'Completed') throw bad('Match is not completed');
  tx(['matches', 'ties', 'events', 'auditLog'], () => { confirmMatch(m); audit(c.u, 'match', m.id, null, 'confirmed'); });
});
route('POST', '/api/matches/:id/suspend', (c) => { role(c, 'referee', 'organiser'); const m = getMatch(c.p.id); if (m.state !== 'In progress') throw bad('Not in progress'); tx(['matches'], () => { m.state = 'Suspended'; }); });
route('POST', '/api/matches/:id/handover', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id); if (!isScorer(c, m)) throw forbid('Only the scorer can hand over');
  const to = must('users', c.b.toUserId, 'Referee'); if (to.role !== 'referee') throw bad('Target must be a referee');
  tx(['matches', 'auditLog'], () => { m.scorerId = to.id; m.scorerName = to.name; audit(c.u, 'match', m.id, `handed over to ${to.name}`, 'handover'); });
});
route('POST', '/api/matches/:id/release', (c) => { role(c, 'organiser'); const m = getMatch(c.p.id); tx(['matches', 'auditLog'], () => { audit(c.u, 'match', m.id, c.b.reason || `released from ${m.scorerName}`, 'lock released'); m.scorerId = null; m.scorerName = null; if (['In progress', 'Suspended'].includes(m.state)) m.state = 'Ready'; if (m.state === 'Ready') m.setup = null; }); });
route('POST', '/api/matches/:id/incident', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id);
  tx(['matches'], () => m.incidents.push({ type: String(c.b.type || 'note'), side: c.b.side || null, note: c.b.note || null, score: m.live?.score || null, t: now() }));
}, { quiet: true });
route('POST', '/api/matches/:id/end', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id), org = isOrg(c), type = c.b.type;
  if (!['walkover', 'retired', 'disqualified', 'forfeited'].includes(type)) throw bad('Bad type');
  if (!['A', 'B'].includes(c.b.winner)) throw bad('winner must be A or B');
  if (m.state === 'Confirmed') throw bad('Already confirmed');
  if (!org) { if (type === 'forfeited') throw forbid('Only the organiser can record forfeits'); if (!isScorer(c, m)) throw forbid(); }
  if (org && !c.b.reason) throw bad('A reason is required');
  tx(['matches', 'ties', 'events', 'auditLog'], () => {
    const games = type === 'retired' && m.live ? [...m.live.games, ...(m.live.score.A + m.live.score.B ? [[m.live.score.A, m.live.score.B]] : [])] : [];
    m.result = { winner: c.b.winner, type, games, reason: c.b.reason || null };
    if (org) { confirmMatch(m); audit(c.u, 'match', m.id, c.b.reason, type); } else m.state = 'Completed';
  });
});
route('POST', '/api/matches/:id/restart', (c) => {
  role(c, 'referee', 'organiser'); const m = getMatch(c.p.id), org = isOrg(c);
  const ev = by('events', m.eventId);
  if (m.stage === 'POOL' && ev.bracketPublished && !c.b.reason) throw bad('Pool matches are locked once the bracket is published; an organiser override reason is required');
  if (nextLevelStarted(m) && !c.b.reason) throw bad('Matches in this stage are locked because the next knockout level has already started; an organiser override reason is required');
  if (m.state === 'Confirmed' && !org) throw forbid('Only organisers can restart confirmed matches');
  if (!org && !isScorer(c, m)) throw forbid();
  if (m.state === 'Confirmed' && !m.tieId) throw bad('A confirmed non-team match cannot be restarted because the draw has already advanced');
  const wasConfirmed = m.state === 'Confirmed';
  tx(['matches', 'ties', 'events', 'auditLog'], () => {
    m.state = 'Ready';
    m.live = null;
    m.result = null;
    m.winner = null;
    m.setup = null;
    if (c.b.ruleSetId) m.ruleSetId = c.b.ruleSetId;
    if (wasConfirmed && m.tieId) updateTie(by('ties', m.tieId));
    audit(c.u, 'match', m.id, c.b.reason || null, 'restarted');
  });
  broadcast({ t: 'all' });
});

// --- team ties & line-ups
const captainEntry = (c, entryId) => { role(c, 'captain'); if (c.u.entryId !== entryId) throw forbid('Not your team'); return must('entries', entryId, 'Team'); };
const squadOf = (e) => e.playerIds.map((id) => by('players', id)).filter(Boolean);
const storeLineup = (tieId, entryId, kind, slots) => {
  let l = db.lineups.find((x) => x.tieId === tieId && x.entryId === entryId && x.kind === kind);
  if (!l) db.lineups.push((l = { id: nextId('LU'), tieId, entryId, kind }));
  l.data = enc(slots); l.submittedAt = now(); return l;
};
const loadLineup = (tieId, entryId, kind = 'lineup') => { const l = db.lineups.find((x) => x.tieId === tieId && x.entryId === entryId && x.kind === kind); return l ? dec(l.data) : null; };
const tieSide = (t, entryId) => (t.entryAId === entryId ? 'A' : t.entryBId === entryId ? 'B' : null);

route('GET', '/api/my/squad', (c) => {
  role(c, 'captain'); const e = must('entries', c.u.entryId, 'Team');
  return { entry: { id: e.id, name: e.name, eventId: e.eventId }, squad: squadOf(e).map(({ id, name, gender }) => ({ id, name, gender })), plan: loadLineup(null, e.id, 'plan') };
});
route('GET', '/api/entries/:id/squad', (c) => { role(c, 'organiser'); const e = must('entries', c.p.id, 'Team'); return { squad: squadOf(e).map(({ id, name, gender }) => ({ id, name, gender })) }; });
route('GET', '/api/entries/:id/plan', (c) => { role(c, 'organiser'); const e = must('entries', c.p.id, 'Team'); const plan = loadLineup(null, e.id, 'plan'); return { slots: plan || {} }; });
route('PUT', '/api/entries/:id/plan', (c) => {
  if (c.u && (c.u.role === 'organiser' || c.u.role === 'admin')) {
    const e = must('entries', c.p.id, 'Team');
    tx(['lineups'], () => storeLineup(null, e.id, 'plan', c.b.slots || {}));
  } else {
    const e = captainEntry(c, c.p.id);
    tx(['lineups'], () => storeLineup(null, e.id, 'plan', c.b.slots || {}));
  }
});
route('GET', '/api/ties/:id/lineup', (c) => {
  const t = must('ties', c.p.id, 'Tie');
  if (!c.u) throw forbid('Authentication required');
  const isAdmin = c.u.role === 'organiser' || c.u.role === 'admin';
  const entryId = isAdmin ? (c.q.get('entryId') || c.b.entryId) : c.u.entryId;
  if (!entryId) throw bad('entryId is required for admin users');
  if (!isAdmin) role(c, 'captain');
  const side = tieSide(t, entryId);
  if (!side) throw forbid('Not your tie');
  return { slots: loadLineup(t.id, entryId), submitted: !!t.lineupSubmitted[entryId], locked: lineupLocked(t, entryId), created: db.matches.filter((m) => m.tieId === t.id && m.state !== 'Scheduled').map((m) => m.slot) };
});
const lineupLocked = (t, eid) => !!t.time && Date.now() > Date.parse(t.time) - 15 * 60000 && !t.unlocked[eid] && !!t.lineupSubmitted[eid];
route('PUT', '/api/ties/:id/lineup', (c) => {
  const t = must('ties', c.p.id, 'Tie'), ev = by('events', t.eventId);
  if (!c.u) throw forbid('Authentication required');
  const isAdmin = c.u.role === 'organiser' || c.u.role === 'admin';
  const entryId = isAdmin ? (c.b.entryId || c.q.get('entryId')) : c.u.entryId;
  if (!isAdmin) role(c, 'captain');
  const side = tieSide(t, entryId); if (!side) throw forbid('Not your tie');
  if (!t.entryAId || !t.entryBId) throw bad('Opponent not known yet');
  if (lineupLocked(t, entryId)) throw bad('Line-up is locked; ask the organiser to approve a change');
  const e = by('entries', entryId), slots = c.b.slots || {};
  const v = E.validateLineup(ev.template, ev.constraints, squadOf(e), slots, true);
  if (v.errors.length) throw bad('Line-up breaks the rules', { errors: v.errors });
  for (const m of db.matches.filter((x) => x.tieId === t.id && x.state !== 'Scheduled')) if ([...(slots[m.slot] || [])].sort().join() !== [...m['side' + side].playerIds].sort().join()) throw bad(`${m.slot} is already created and cannot change`);
  tx(['lineups', 'ties'], () => { storeLineup(t.id, e.id, 'lineup', slots); t.lineupSubmitted[e.id] = true; t.unlocked[e.id] = false; });
  return { warnings: v.warnings };
});
route('POST', '/api/ties/:id/unlock', (c) => { role(c, 'organiser'); const t = must('ties', c.p.id, 'Tie'); if (!c.b.reason) throw bad('A reason is required'); tx(['ties', 'auditLog'], () => { t.unlocked[c.b.entryId] = true; audit(c.u, 'tie', t.id, c.b.reason, 'line-up change approved'); }); });
route('POST', '/api/ties/:id/create-match', (c) => {
  role(c, 'organiser', 'referee'); const t = must('ties', c.p.id, 'Tie'), m = db.matches.find((x) => x.tieId === t.id && x.slot === c.b.slot);
  if (!m) throw nf('Slot not found');
  if (m.state !== 'Scheduled') throw bad('Match already created');
  const A = loadLineup(t.id, t.entryAId), B = loadLineup(t.id, t.entryBId);
  if (!A || !B) throw bad('Both line-ups must be submitted first');
  const ev = by('events', t.eventId);
  const ruleSetId = c.b.ruleSetId || ev.ruleSetId;
  const ruleSet = ruleSetId ? by('ruleSets', ruleSetId) : null;
  tx(['matches'], () => { 
    m.sideA.playerIds = [...A[m.slot]]; 
    m.sideB.playerIds = [...B[m.slot]]; 
    m.state = 'Ready'; 
    if (c.u.role === 'referee') m.refereeId = c.u.id;
    if (ruleSet) m.ruleSetId = ruleSetId;
  });
});
route('POST', '/api/ties/:id/replace', (c) => {
  role(c, 'organiser'); const t = must('ties', c.p.id, 'Tie'), ev = by('events', t.eventId), { entryId, outPlayerId, inPlayerId, reason } = c.b;
  if (!reason) throw bad('A reason is required'); const side = tieSide(t, entryId); if (!side) throw bad('Entry not in tie');
  const e = by('entries', entryId), out = by('players', outPlayerId), inn = must('players', inPlayerId, 'Replacement');
  if (!e.playerIds.includes(outPlayerId)) throw bad('Injured player is not in this squad');
  if (inn.gender !== out.gender) throw bad('Replacement must be the same gender');
  if (db.entries.some((x) => x.eventId === ev.id && x.playerIds.includes(inPlayerId))) throw bad('Replacement is already in a team in this event');
  const lu = loadLineup(t.id, entryId); if (!lu) throw bad('No submitted line-up to change');
  const open = db.matches.filter((m) => m.tieId === t.id && !STARTED.includes(m.state) && m.state !== 'Not played');
  const next = structuredClone(lu); const openSlots = new Set(open.map((m) => m.slot));
  for (const [s, ids] of Object.entries(next)) if (openSlots.has(s)) next[s] = ids.map((id) => (id === outPlayerId ? inPlayerId : id));
  const squad = squadOf(e).filter((p) => p.id !== outPlayerId).concat(inn);
  const v = E.validateLineup(ev.template, { ...ev.constraints, minPerPlayer: 0 }, squad, next, true);
  if (v.errors.length) throw bad('Replacement breaks the line-up rules', { errors: v.errors });
  tx(['lineups', 'matches', 'auditLog'], () => {
    storeLineup(t.id, entryId, 'lineup', next);
    open.filter((m) => m.state === 'Ready').forEach((m) => { m['side' + side].playerIds = m['side' + side].playerIds.map((id) => (id === outPlayerId ? inPlayerId : id)); });
    audit(c.u, 'tie', t.id, `${reason} (${out.name} -> ${inn.name})`, 'injury replacement');
  });
});

route('GET', '/api/stream', (c) => c.sse());

// ---------------- Demo data ----------------
function demo() {
  if (db.events.length) throw bad('Demo data can only be loaded into an empty tournament');
  const men = 'Aarav Vihaan Arjun Kabir Rohan Ishaan Dev Neel Yash Karan Ravi Sameer Tarun Uday Varun Zayan Aditya Bharat Chirag Dhruv'.split(' ');
  const women = 'Anaya Diya Meera Saanvi Kavya Riya Tara Zoya'.split(' ');
  const rows = [...men.map((n, i) => ({ player_id: 'PM' + String(i + 1).padStart(2, '0'), name: n + ' Kumar', gender: 'M', date_of_birth: '1995-01-01', club: 'DPS' })), ...women.map((n, i) => ({ player_id: 'PW' + String(i + 1).padStart(2, '0'), name: n + ' Sharma', gender: 'F', date_of_birth: '1996-01-01', club: 'DPS' }))];
  importPlayers(rows, true);
  const ms = tx(['events'], () => { const ev = { id: nextId('E'), tournamentId: T().id, status: 'Running', bracketPublished: false, ...eventFields({ name: "Men's Singles", type: 'singles', gender: 'male', qualifiersPerPool: 2 }) }; db.events.push(ev); return ev; });
  importEntries(ms, men.slice(0, 6).map((_, i) => ({ player_id: 'PM' + String(i + 1).padStart(2, '0'), seed: i < 2 ? i + 1 : '' })), true);
  const tm = tx(['events'], () => { const ev = { id: nextId('E'), tournamentId: T().id, status: 'Running', bracketPublished: false, ...eventFields({ name: 'Team Event', type: 'team', gender: 'open', qualifiersPerPool: 2 }) }; db.events.push(ev); return ev; });
  const teamRows = [], names = ['Smashers', 'Drivers', 'Rallyers', 'Netters'];
  names.forEach((tn, k) => {
    for (let i = 0; i < 5; i++) teamRows.push({ team_name: tn, player_id: 'PM' + String(k * 5 + i + 1).padStart(2, '0'), role: i ? 'player' : 'captain', seed: '' });
    for (let i = 0; i < 2; i++) teamRows.push({ team_name: tn, player_id: 'PW' + String(k * 2 + i + 1).padStart(2, '0'), role: 'player', seed: '' });
  });
  importEntries(tm, teamRows, true);
  tx(['pools', 'entries'], () => { makePools(ms, 2, 'snake'); makePools(tm, 1, 'random'); });
  tx(['matches', 'ties'], () => { generateFixtures(ms); generateFixtures(tm); });
  tx(['users'], () => db.entries.filter((e) => e.eventId === tm.id).forEach((e, i) => db.users.push({ id: nextId('U'), username: 'captain' + (i + 1), role: 'captain', name: e.name + ' captain', entryId: e.id, ...hashPw('cap123') })));
  const courts = T().courts; let i = 0; const base = new Date(); base.setMinutes(0, 0, 0); base.setHours(base.getHours() + 1);
  tx(['matches', 'ties'], () => [...db.matches.filter((m) => !m.tieId), ...db.ties].forEach((n) => { const at = new Date(base.getTime() + Math.floor(i / courts.length) * 40 * 60000); n.court = courts[i % courts.length]; n.time = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16); n.refereeId = db.users[1 + (i % 2)].id; if (n.entryAId) db.matches.filter((m) => m.tieId === n.id).forEach((m) => Object.assign(m, { court: n.court, time: n.time, refereeId: n.refereeId })); i++; }));
}
route('POST', '/api/demo', (c) => { role(c, 'organiser'); demo(); });

// ---------------- Server ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj ?? { ok: true })); };

function serveStatic(req, res, pathname) {
  let f = path.normalize(path.join(PUB, pathname === '/' ? 'index.html' : decodeURIComponent(pathname)));
  if (!f.startsWith(PUB)) return json(res, 403, { error: 'Forbidden' });
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), pn = url.pathname;
  if (!pn.startsWith('/api/')) return serveStatic(req, res, pn);
  const chunks = []; let size = 0;
  req.on('data', (d) => { size += d.length; if (size > 5e6) req.destroy(); else chunks.push(d); });
  req.on('end', () => {
    try {
      const r = routes.find((x) => x.m === req.method && x.re.test(pn)); if (!r) throw nf('No such endpoint');
      const tok = (req.headers.authorization || '').replace(/^Bearer /, '') || url.searchParams.get('token');
      const p = verify(tok); const u = p ? by('users', p.uid) : null;
      let b = {}; if (chunks.length) { try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw bad('Invalid JSON'); } }
      const c = { req, res, u, b, p: r.re.exec(pn).groups || {}, q: url.searchParams, sse: () => { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write(': ok\n\n'); clients.add(res); res.on('close', () => clients.delete(res)); return undefined; } };
      const out = r.fn(c);
      if (pn === '/api/stream') return;
      json(res, 200, out);
      if (req.method !== 'GET' && !r.o.quiet) broadcast({ t: 'all' });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      json(res, e.status || 500, { error: e.status ? e.message : 'Server error', ...e.extra });
    }
  });
});
setInterval(() => { for (const r of clients) r.write(': ping\n\n'); }, 25000).unref();

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, '0.0.0.0', () => {
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${PORT}`);
    console.log(`Badminton scoring running:\n  http://localhost:${PORT}\n${ips.map((i) => '  ' + i).join('\n')}\nDefault organiser login: admin / admin123`);
  });
}
export { server, db };
