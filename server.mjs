import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as E from './public/js/engine.js';
import * as OCI from './oci-storage.mjs';
import dotenv from 'dotenv';
dotenv.config();

const __dir = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(__dir, 'data');
const BACKUPS = process.env.BACKUP_DIR || path.join(__dir, 'backups');
const PUB = path.join(__dir, 'public');
const PORT = +process.env.PORT || 3000;
const SCHEMA = 1;
const now = () => new Date().toISOString();
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || '123456';
const ROLE_PASSWORDS = { admin: process.env.ADMIN_PASSWORD, organiser: process.env.ORGANISER_PASSWORD, referee: process.env.REFEREE_PASSWORD, captain: process.env.CAPTAIN_PASSWORD, player: process.env.PLAYER_PASSWORD };
const pwFor = (role) => ROLE_PASSWORDS[role] || DEFAULT_PASSWORD;

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const bad = (m, x) => new HttpError(400, m, x);
const forbid = (m = 'Forbidden') => new HttpError(403, m);
const nf = (m = 'Not found') => new HttpError(404, m);

// ---------------- Storage: OCI primary, local fallback ----------------
const FILES = { tournaments: 'tournaments', ruleSets: 'rule-sets', players: 'players', teams: 'teams', events: 'events', entries: 'entries', pools: 'pools', ties: 'ties', matches: 'matches', users: 'users', auditLog: 'audit-log', lineups: 'lineups' };
const db = {};
let meta = { schemaVersion: SCHEMA, counters: {} };
const OCI_FOLDER = process.env.OCI_PAR_FOLDER || '';
const OCI_ENABLED = OCI.isConfigured();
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

// ---- OCI sync: OCI is the single source of truth shared by every running server ----
// Each collection is one object in OCI. Every server keeps an in-memory copy and:
//  - pushes its changes with If-Match (ETag), so it can never overwrite a newer version blindly;
//  - on a conflict (412) re-reads OCI, merges record-by-record (3-way, by id) and retries;
//  - polls OCI with If-None-Match every few seconds and merges what other servers wrote.
// Users stay per-server (passwords come from each server's environment), as before.
const SYNC_KEYS = Object.keys(FILES).filter((k) => k !== 'users');
const POLL_MS = +process.env.OCI_POLL_MS || 3000;
const ociState = {};             // key -> { etag, base } where base is the last version agreed with OCI
const dirty = new Set();         // collections (and 'meta') with local changes not yet in OCI
const fileOf = (k) => (k === 'meta' ? 'meta.json' : `${FILES[k]}.json`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const writeLocal = (k) => (k === 'meta' ? writeAtomic(path.join(DATA, 'meta.json'), meta) : writeAtomic(path.join(DATA, FILES[k] + '.json'), { schemaVersion: SCHEMA, items: db[k] }));

// Apply local edits (local vs base) on top of the remote version; records edited on both sides keep the local edit.
function merge3(base, local, remote) {
  if (![base, local, remote].every((a) => a.every((x) => x && x.id != null))) return same(local, base) ? remote : local;
  const B = new Map(base.map((x) => [x.id, x])), L = new Map(local.map((x) => [x.id, x]));
  const out = new Map(remote.map((x) => [x.id, x]));
  for (const [id, x] of L) if (!B.has(id) || !same(x, B.get(id))) out.set(id, x);
  for (const id of B.keys()) if (!L.has(id)) out.delete(id);
  return [...out.values()];
}
const mergeMeta = (remote) => {
  const counters = { ...remote.counters };
  for (const [p, n] of Object.entries(meta.counters || {})) counters[p] = Math.max(n, counters[p] || 0);
  return { ...remote, counters };
};
const localValue = (k) => (k === 'meta' ? meta : db[k]);

// Read one object from OCI and fold it into memory. Returns true when memory changed.
async function pullKey(k) {
  const st = ociState[k], r = await OCI.getJson(fileOf(k), st?.etag);
  if (r.notModified) return false;
  if (r.missing) { ociState[k] = { etag: null, base: null }; if (localValue(k) && (k === 'meta' || db[k].length)) dirty.add(k); return false; }
  const remote = k === 'meta' ? r.data : (Array.isArray(r.data.items) ? r.data.items : Array.isArray(r.data) ? r.data : []);
  const before = structuredClone(localValue(k));
  if (k === 'meta') meta = mergeMeta(remote);
  else db[k] = st?.base && (dirty.has(k) || !same(db[k], st.base)) ? merge3(st.base, db[k], remote) : remote;
  ociState[k] = { etag: r.etag, base: structuredClone(remote) };
  if (!same(localValue(k), remote)) dirty.add(k); else dirty.delete(k);
  writeLocal(k);
  return !same(before, localValue(k));
}

// Write one object to OCI, only if OCI still holds the version we last saw.
async function pushKey(k) {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!ociState[k]) await pullKey(k);
    const st = ociState[k], snap = structuredClone(localValue(k));
    if (st.base && same(snap, st.base)) { dirty.delete(k); return; }
    dirty.delete(k);
    try {
      const { etag } = await OCI.putJson(fileOf(k), k === 'meta' ? snap : { schemaVersion: SCHEMA, items: snap }, st.etag || undefined);
      ociState[k] = { etag, base: snap };
      return;
    } catch (e) {
      dirty.add(k);
      if (!e.conflict) throw e;
      console.log(`OCI conflict on ${k}, merging with the newer version`);
      await pullKey(k);
    }
  }
  throw new Error(`Gave up writing ${k} to OCI after repeated conflicts`);
}

// All OCI traffic runs through one queue so pushes and pulls never interleave.
let ociQueue = Promise.resolve();
const ociRun = (fn) => (ociQueue = ociQueue.then(fn).catch((e) => console.error('OCI sync error:', e.message)));
let pushTimer = null;
const schedulePush = () => { if (OCI_ENABLED && !pushTimer) pushTimer = setTimeout(() => { pushTimer = null; ociRun(pushDirty); }, 50); };
async function pushDirty() { for (const k of [...dirty]) await pushKey(k); }

const saveColl = (k) => {
  writeLocal(k);
  if (!OCI_ENABLED) return;
  if (k === 'users') return void OCI.saveJson(fileOf(k), { schemaVersion: SCHEMA, items: db[k] }).catch((e) => console.error('OCI users sync failed:', e.message));
  dirty.add(k); schedulePush();
};
const saveMeta = () => { writeLocal('meta'); if (OCI_ENABLED) { dirty.add('meta'); schedulePush(); } };
const syncToOCI = async (k) => saveColl(k);
const nextId = (p) => { meta.counters[p] = (meta.counters[p] || 0) + 1; return `${p}-${String(meta.counters[p]).padStart(4, '0')}`; };

// Initialize from OCI on startup: the individual collection objects are the live data.
async function initFromOCI() {
  if (!OCI_ENABLED) {
    console.log('OCI not configured, using local storage only');
    return;
  }
  console.log('Initializing from OCI...');
  try {
    await OCI.ensureFolder();
    // Start from OCI, not from whatever this server had on disk
    for (const k of ['meta', ...SYNC_KEYS]) {
      const r = await OCI.getJson(fileOf(k));
      if (r.missing) { ociState[k] = { etag: null, base: null }; continue; }
      if (k === 'meta') meta = mergeMeta(r.data);
      else db[k] = Array.isArray(r.data.items) ? r.data.items : Array.isArray(r.data) ? r.data : [];
      ociState[k] = { etag: r.etag, base: structuredClone(k === 'meta' ? r.data : db[k]) };
      writeLocal(k);
      if (k !== 'meta') console.log(`Loaded ${k} from OCI (${db[k].length} items)`);
    }
    // Only fall back to the last manual backup if no live collection objects exist yet
    if (SYNC_KEYS.every((k) => !ociState[k].etag)) {
      const backupData = await OCI.loadJson('latest/backup.json').catch(() => null);
      if (backupData?.data) {
        for (const k of SYNC_KEYS) if (Array.isArray(backupData.data[k])) { db[k] = backupData.data[k]; writeLocal(k); dirty.add(k); }
        if (backupData.meta) { meta = mergeMeta(backupData.meta); writeLocal('meta'); dirty.add('meta'); }
        console.log('Loaded data from OCI backup (no live collection objects found)');
      }
    }
    await syncRalliesFromOCI();
    console.log('OCI initialization complete');
  } catch (error) {
    console.error('OCI initialization failed, using local data:', error.message);
  }
  for (const k of Object.keys(FILES)) if (!Array.isArray(db[k])) db[k] = [];
  // Backfill createdAt for events that don't have it (using their id as a proxy for creation time)
  for (const e of db.events) if (!e.createdAt) e.createdAt = e.id;
}

// Keep this server in step with changes other servers write to OCI.
async function pollOCI() {
  await pushDirty();
  const keys = ['meta', ...SYNC_KEYS], res = await Promise.all(keys.map((k) => pullKey(k).catch((e) => { console.error(`OCI pull ${k} failed:`, e.message); return false; })));
  const changed = keys.filter((k, i) => res[i]);
  await syncRalliesFromOCI();
  if (changed.some((k) => k !== 'meta')) { console.log(`Pulled newer ${changed.join(', ')} from OCI`); broadcast({ t: 'all' }); }
}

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
const rallyFileName = (id) => `rallies/${id}.json`;

const readRallies = (id) => {
  if (!rallyCache.has(id)) {
    rallyCache.set(id, readJson(rallyFile(id), { rallies: [] }).rallies);
  }
  return rallyCache.get(id);
};

// Only the match's scorer writes its rallies; writes for one match go out in order.
const rallyEtags = new Map(), rallyWrites = new Map();
const writeRallies = (m, rallies) => {
  const data = { schemaVersion: SCHEMA, matchId: m.id, games: m.live?.games || [], rallies };
  rallyCache.set(m.id, rallies);
  writeAtomic(rallyFile(m.id), data);
  if (!OCI_ENABLED) return;
  const next = (rallyWrites.get(m.id) || Promise.resolve())
    .then(() => OCI.putJson(rallyFileName(m.id), data))
    .then(({ etag }) => rallyEtags.set(m.id, etag))
    .catch((e) => console.error(`Failed to sync rallies for ${m.id} to OCI:`, e.message));
  rallyWrites.set(m.id, next);
};

// Fetch rallies from OCI for any match whose point count differs from what this server holds
// (i.e. it is being scored on another server).
async function syncRalliesFromOCI() {
  if (!OCI_ENABLED) return;
  for (const m of db.matches) {
    if (!m.setup || (m.live?.count ?? 0) === readRallies(m.id).length) continue;
    try {
      const r = await OCI.getJson(rallyFileName(m.id), rallyEtags.get(m.id));
      if (r.notModified || r.missing) continue;
      rallyEtags.set(m.id, r.etag);
      rallyCache.set(m.id, r.data.rallies || []);
      writeAtomic(rallyFile(m.id), r.data);
    } catch (error) {
      console.error(`Failed to sync rallies for ${m.id}:`, error.message);
    }
  }
}

function backup(tag) { try { fs.mkdirSync(BACKUPS, { recursive: true }); fs.cpSync(DATA, path.join(BACKUPS, tag), { recursive: true }); } catch (e) { console.error('backup failed', e.message); } }
const dailyBackup = () => { const d = 'daily-' + now().slice(0, 10); if (!fs.existsSync(path.join(BACKUPS, d))) backup(d); };

// Encryption for hidden line-ups
const KEY = crypto.createHash('sha256').update(SECRET).update('lineup').digest();
const enc = (o) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const ct = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
const dec = (s) => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()); };

// Auth
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') });

// Reset admin password to environment default
const resetAdminPassword = () => {
  const adminUser = db.users.find(u => u.username === 'admin');
  if (adminUser) {
    const { salt, hash } = hashPw(DEFAULT_PASSWORD);
    adminUser.salt = salt;
    adminUser.hash = hash;
  }
};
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
    mk('admin', pwFor('admin'), 'organiser', 'Organiser'); mk('referee', pwFor('referee'), 'referee', 'Referee');
  }
  const addUser = (username, role, name, entryId = null) => { if (!db.users.some((u) => u.username === username)) db.users.push({ id: nextId('U'), username, role, name, entryId, ...hashPw(pwFor(role)) }); };
  const adm = db.users.find((u) => u.username === 'admin'); if (adm) adm.role = 'admin';
  addUser('organiser', 'organiser', 'Organiser');
  addUser('referee', 'referee', 'Referee');
  addUser('referee1', 'referee', 'Referee 1');
  addUser('referee2', 'referee', 'Referee 2');
  addUser('player', 'player', 'Player');
  const seen = new Set();
  for (const e of db.entries) if (e.teamId && !seen.has(e.teamId)) { seen.add(e.teamId); addUser(e.teamId, 'captain', e.name + ' Captain', e.id); }
  for (const u of db.users) if (ROLE_PASSWORDS[u.role]) Object.assign(u, hashPw(ROLE_PASSWORDS[u.role]));
  Object.keys(FILES).forEach(saveColl); saveMeta();
}
// Initialize from OCI, then seed if needed
await initFromOCI();
seed(); dailyBackup(); setInterval(dailyBackup, 6 * 3600e3).unref();
let polling = false;
if (OCI_ENABLED) setInterval(() => { if (!polling) { polling = true; ociRun(pollOCI).finally(() => { polling = false; }); } }, POLL_MS).unref();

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
    const status = String(r.status || 'available').trim();
    const unavailabilityReason = String(r.unavailability_reason || '').trim();
    
    if (!id) errs.push('player_id missing'); else if (seen.has(id)) errs.push('Duplicate ID'); seen.add(id);
    if (!name) errs.push('name missing');
    if (!g) errs.push('gender missing or invalid');
    if (dob && !validDate(dob)) errs.push('date_of_birth must be YYYY-MM-DD');
    
    // Validate: cannot mark unavailable if in declared lineup
    if (status === 'unavailable' && commit) {
      const existing = by('players', id);
      if (existing && existing.status !== 'unavailable') {
        // Check if player is in any declared lineups
        for (const lineup of db.lineups || []) {
          if (!lineup.lineup) continue;
          for (const slotId in lineup.lineup) {
            const players = lineup.lineup[slotId] || [];
            if (players.includes(id)) {
              errs.push('Cannot mark player as unavailable: they are in a declared lineup');
              break;
            }
          }
          if (errs.length) break;
        }
      }
    }
    
    out.push({ line: i + 2, status: errs.length ? 'error' : by('players', id) ? 'update' : 'new', errors: errs, data: { id, name, gender: g, category: category || null, dob: dob || null, flat: flat || null, phone: r.phone || null, email: r.email || null, club: r.club || null, status: status || 'available', unavailabilityReason: unavailabilityReason || null } });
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
  
  // Manual mode or when manual fixtures are defined: first-round fixtures are defined by the organiser (e.g. A1 v B2, X1 = best extra)
  if (ev.bracketConfig?.type === 'manual' || (ev.bracketConfig?.rounds && Object.keys(ev.bracketConfig.rounds).length > 0)) {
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
    // Every round up to the Final can be defined; rounds can be skipped (e.g. no QF). Tokens: A1 / X1 (pool places),
    // W:QF1 (winner of a fixture), BL:QF (best remaining loser of a stage; BL2:QF = second best).
    const cfg = ev.bracketConfig, ORDER = ['QF', 'SF', 'F'], team = ev.type === 'team';
    let stages = (cfg.stages || ORDER.slice(Math.max(0, ORDER.indexOf(cfg.startRound || 'QF')))).filter((s) => ORDER.includes(s));
    stages = ORDER.filter((s) => s === 'F' || stages.includes(s));
    const defs = { ...(cfg.rounds || {}) }; if (!defs[stages[0]] && cfg.matchups) defs[stages[0]] = cfg.matchups;
    db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage !== 'POOL'));
    db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage !== 'POOL'));
    const parse = (tok) => {
      const s = String(tok || '').trim().toUpperCase(); let m;
      if ((m = s.match(/^W:(\w+)$/))) return { kind: 'W', label: m[1] };
      if ((m = s.match(/^BL(\d*):(\w+)$/))) return { kind: 'BL', rank: +(m[1] || 1), stage: m[2] };
      return { kind: 'E', id: resolve(s) };
    };
    const setPh = (node, side, text) => {
      node['ph' + side] = text;
      if (team) db.matches.filter((m) => m.tieId === node.id).forEach((m) => { m['side' + side].placeholder = text; }); else node['side' + side].placeholder = text;
    };
    const used = new Set(), byLabel = {}, doneStages = new Set(); let prev = [];
    stages.forEach((stage, si) => {
      let fx = defs[stage];
      if (!fx?.length) {
        const cnt = stage === 'F' ? 1 : 2;
        if (si === 0 || prev.length !== 2 * cnt) throw bad(`Define the ${stage} fixtures`);
        fx = Array.from({ length: cnt }, (_, i) => ({ sideA: 'W:' + prev[2 * i].label, sideB: 'W:' + prev[2 * i + 1].label }));
      }
      if (fx.length > 8 || (stage === 'F' && fx.length !== 1)) throw bad(stage === 'F' ? 'The Final has exactly one fixture' : 'Define 1 to 8 fixtures per round');
      const cur = fx.map((f, i) => {
        const label = stage === 'F' ? 'F' : stage + (i + 1), sides = [f.sideA, f.sideB].map(parse);
        sides.forEach((s) => { if (s.kind === 'E') { if (used.has(s.id)) throw bad('A player/team is used in more than one slot'); used.add(s.id); } });
        const node = mkNode(ev, { stage, label, round: si + 1, a: sides[0].id, b: sides[1].id });
        sides.forEach((s, j) => {
          const side = j ? 'B' : 'A';
          if (s.kind === 'W') {
            const child = byLabel[s.label]; if (!child) throw bad(`${s.label} is not an earlier fixture (needed by ${label})`);
            if (child.feeds) throw bad(`Winner of ${s.label} is used more than once`);
            child.feeds = { kind: team ? 'tie' : 'match', id: node.id, side }; setPh(node, side, `Winner of ${child.label}`);
          } else if (s.kind === 'BL') {
            if (!doneStages.has(s.stage)) throw bad(`${label}: best remaining ${s.stage} team needs ${s.stage} to be an earlier round`);
            (node.bestLosers ||= []).push({ side, stage: s.stage, rank: s.rank }); setPh(node, side, `Best remaining ${s.stage} team${s.rank > 1 ? ' #' + s.rank : ''}`);
          }
        });
        byLabel[label] = node; return node;
      });
      doneStages.add(stage); prev = cur;
    });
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

// Fills "best remaining team of stage X" slots once every fixture of that stage has a winner (most wins, then point difference).
function resolveBestLosers(ev) {
  const ns = nodesOf(ev), team = ev.type === 'team', ms = db.matches.filter((m) => m.eventId === ev.id), ts = db.ties.filter((t) => t.eventId === ev.id);
  for (const n of ns) for (const bl of n.bestLosers || []) {
    const st = ns.filter((x) => x.stage === bl.stage);
    if (!st.length || st.some((x) => !x.winner)) continue;
    const losers = st.map((x) => { const a = team ? x.entryAId : x.sideA.entryId, b = team ? x.entryBId : x.sideB.entryId; return x.winner === 'A' ? b : a; });
    const units = [...db.pools.filter((p) => p.eventId === ev.id).flatMap((p) => E.poolUnits(ev, p.id, ms, ts)), ...E.poolUnits(ev, null, ms, ts)];
    const pick = E.standings(losers, units, { team, order: ['wins', 'pointDiff', 'lots'] })[bl.rank - 1]; if (!pick) continue;
    const cur = team ? n['entry' + bl.side + 'Id'] : n['side' + bl.side].entryId;
    if (cur === pick.id || (cur && (STARTED.includes(n.state) || db.matches.some((m) => m.tieId === n.id && STARTED.includes(m.state))))) continue;
    placeEntry(n, bl.side, pick.id);
  }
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
  advance(t, w === 'A' ? t.entryAId : t.entryBId); resolveBestLosers(by('events', t.eventId));
  if (t.stage === 'F') by('events', t.eventId).status = 'Completed';
}

function afterConfirm(m) {
  if (m.tieId) return updateTie(by('ties', m.tieId));
  advance(m, m.winner === 'A' ? m.sideA.entryId : m.sideB.entryId); resolveBestLosers(by('events', m.eventId));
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
  const sortedEvents = db.events.slice().sort((a, b) => {
    const typeOrder = { team: 0, singles: 1 };
    const aType = typeOrder[a.type] ?? 2;
    const bType = typeOrder[b.type] ?? 2;
    if (aType !== bType) return aType - bType;
    const aTime = a.createdAt || a.id;
    const bTime = b.createdAt || b.id;
    // If both are IDs (no createdAt), extract numeric part and compare numerically
    if (!a.createdAt && !b.createdAt && aTime.startsWith('E-') && bTime.startsWith('E-')) {
      const aNum = parseInt(aTime.split('-')[1], 10);
      const bNum = parseInt(bTime.split('-')[1], 10);
      return bNum - aNum;
    }
    return bTime.localeCompare(aTime);
  });
  return {
    v: Date.now(), tournament: T(), ruleSets: db.ruleSets,
    events: sortedEvents.map(({ id, name, type, gender, minAge, maxAge, status, ruleSetId, stageRules, squad, template, constraints, stopAtWin, bracketPublished, qualifiersPerPool, ageCutoff, bracketConfig, createdAt }) => ({ id, name, type, gender, minAge, maxAge, status, ruleSetId, stageRules, squad, template, constraints, stopAtWin, bracketPublished, qualifiersPerPool, ageCutoff, bracketConfig, createdAt })),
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
route('PUT', '/api/tournament', (c) => { role(c, 'organiser', 'admin'); tx(['tournaments'], () => { const t = T(), b = c.b; for (const k of ['name', 'venue', 'startDate', 'endDate', 'timezone', 'ruleSetId', 'minRest', 'matchMinutes', 'allowMultiScoring']) if (k in b) t[k] = b[k] === '' ? null : b[k]; if (b.courts) t.courts = [].concat(b.courts).map((s) => String(s).trim()).filter(Boolean); }); });
route('POST', '/api/rulesets', (c) => {
  role(c, 'organiser', 'admin'); const b = c.b;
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
route('POST', '/api/events', async (c) => {
  role(c, 'organiser', 'admin');
  const f = eventFields(c.b);
  const ev = await tx(['events'], () => { const e = { id: nextId('E'), tournamentId: T().id, status: 'Draft', bracketPublished: false, createdAt: now(), ...f }; db.events.push(e); return e; });
  await syncToOCI('events');
  return ev;
});
route('PATCH', '/api/events/:id', (c) => {
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
  // Allow bracketConfig and name changes even after event has started
  const isAllowedChange = Object.keys(c.b).length === 1 && ('bracketConfig' in c.b || 'name' in c.b);
  if (eventStarted(ev) && !isAllowedChange) throw bad('Event has started; settings are locked');
  const f = eventFields({ ...ev, ...c.b }); return tx(['events'], () => Object.assign(ev, f));
});
route('POST', '/api/events/:id/status', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); if (!['Draft', 'Running', 'Completed'].includes(c.b.status)) throw bad('Bad status'); tx(['events'], () => { ev.status = c.b.status; }); });
route('POST', '/api/events/:id/stage-rules', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.ruleSetId = c.b.ruleSetId || null; ev.stageRules = c.b.stageRules || {}; }); });

function refsTo(coll, id) {
  const out = [];
  for (const [n, list] of Object.entries(REFS)) for (const [p, t] of list) if (t === coll) for (const rec of db[n]) if ([].concat(getPath(rec, p) ?? []).includes(id)) out.push(`${n}: ${rec.label || rec.name || rec.id}`);
  return [...new Set(out)];
}
function del(coll, id, what) {
  const refs = refsTo(coll, id); if (refs.length) throw new HttpError(409, `${what} is referenced by other records`, { refs });
  tx([coll], () => { db[coll] = db[coll].filter((x) => x.id !== id); });
}
route('DELETE', '/api/players/:id', (c) => { role(c, 'organiser', 'admin'); must('players', c.p.id, 'Player'); del('players', c.p.id, 'Player'); });

// --- teams
route('POST', '/api/teams', async (c) => {
  role(c, 'organiser', 'admin');
  if (!c.b.name || !c.b.playerIds) throw bad('name and playerIds required');
  const men = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'M')).length;
  const women = c.b.playerIds.filter((pid) => db.players.find((p) => p.id === pid && p.gender === 'F')).length;
  const t = await tx(['teams'], () => {
    const team = { id: nextId('TM'), name: String(c.b.name), playerIds: c.b.playerIds, captainId: c.b.captainId || null, men, women, createdAt: now() };
    db.teams.push(team);
    return team;
  });
  await syncToOCI('teams');
  return t;
});
route('PATCH', '/api/teams/:id', (c) => {
  role(c, 'organiser', 'admin'); const t = must('teams', c.p.id, 'Team');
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
route('DELETE', '/api/teams/:id', (c) => { role(c, 'organiser', 'admin'); must('teams', c.p.id, 'Team'); del('teams', c.p.id, 'Team'); });
route('GET', '/api/teams', (c) => { return db.teams.map(({ id, name }) => ({ id, name })); });
route('GET', '/api/rule-sets', (c) => { return db.ruleSets; });
route('POST', '/api/rule-sets', async (c) => { 
  role(c, 'organiser', 'admin'); 
  const rs = c.b; rs.id = nextId('RS'); rs.builtin = false; db.ruleSets.push(rs); 
  await syncToOCI('ruleSets');
  return rs; 
});
route('PUT', '/api/rule-sets/:id', async (c) => { 
  role(c, 'organiser', 'admin'); 
  const rs = must('ruleSets', c.p.id, 'RuleSet'); 
  if (rs.builtin) throw bad('Cannot edit built-in rule sets'); 
  Object.assign(rs, { name: c.b.name, games: c.b.games, points: c.b.points, cap: c.b.cap, intervalAt: c.b.intervalAt, breakSec: c.b.breakSec, changeEndsAt: c.b.changeEndsAt, deuce: c.b.deuce }); 
  await syncToOCI('ruleSets');
  return rs; 
});
route('DELETE', '/api/rule-sets/:id', async (c) => { 
  role(c, 'organiser', 'admin'); 
  const rs = must('ruleSets', c.p.id, 'RuleSet'); 
  if (rs.builtin) throw bad('Cannot delete built-in rule sets'); 
  del('ruleSets', c.p.id, 'RuleSet'); 
  await syncToOCI('ruleSets');
});

route('DELETE', '/api/entries/:id', (c) => {
  role(c, 'organiser', 'admin'); const e = must('entries', c.p.id, 'Entry');
  const refs = refsTo('entries', e.id).filter((r) => !r.startsWith('pools:'));
  if (refs.length) throw new HttpError(409, 'Entry has scheduled matches', { refs });
  tx(['entries', 'pools'], () => { db.pools.forEach((p) => { p.entryIds = p.entryIds.filter((x) => x !== e.id); }); db.entries = db.entries.filter((x) => x.id !== e.id); });
});
route('DELETE', '/api/events/:id', (c) => {
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) || nodesOf(ev).length || db.entries.some((e) => e.eventId === ev.id)) throw new HttpError(409, 'Remove the event entries and fixtures first');
  tx(['events', 'pools'], () => { db.pools = db.pools.filter((p) => p.eventId !== ev.id); db.events = db.events.filter((e) => e.id !== ev.id); });
});

// --- players & entries
route('POST', '/api/players/import', async (c) => { 
  role(c, 'organiser', 'admin'); 
  const result = importPlayers(c.b.rows || [], !!c.b.commit); 
  if (c.b.commit) {
    await syncToOCI('players');
  }
  return result; 
});
route('POST', '/api/events/:id/entries/import', (c) => { role(c, 'organiser', 'admin'); return importEntries(must('events', c.p.id, 'Event'), c.b.rows || [], !!c.b.commit); });
route('PATCH', '/api/entries/:id', (c) => { role(c, 'organiser', 'admin'); const e = must('entries', c.p.id, 'Entry'); tx(['entries'], () => { if ('seed' in c.b) e.seed = c.b.seed ? +c.b.seed : null; if (c.b.name) e.name = String(c.b.name); }); });

// --- pools / fixtures / bracket
route('POST', '/api/events/:id/pools', (c) => {
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  const n = +c.b.count; if (!(n >= 1 && n <= 26)) throw bad('count must be 1-26');
  tx(['pools', 'entries', 'matches', 'ties'], () => {
    db.matches = db.matches.filter((m) => !(m.eventId === ev.id && m.stage === 'POOL')); db.ties = db.ties.filter((t) => !(t.eventId === ev.id && t.stage === 'POOL'));
    makePools(ev, n, c.b.method || 'snake'); if (c.b.reason) audit(c.u, 'event', ev.id, c.b.reason, 'pool override');
  });
});
route('POST', '/api/events/:id/pools/add', (c) => {
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  const used = new Set(db.pools.filter((p) => p.eventId === ev.id).map((p) => p.name)), letter = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).find((l) => !used.has('Pool ' + l));
  if (!letter) throw bad('At most 26 pools');
  return tx(['pools'], () => { const p = { id: nextId('PL'), eventId: ev.id, name: 'Pool ' + letter, entryIds: [], qualifiers: ev.qualifiersPerPool || 2, lots: [] }; db.pools.push(p); if (c.b.reason) audit(c.u, 'event', ev.id, c.b.reason, 'pool added'); return p; });
});
route('DELETE', '/api/pools/:id', (c) => {
  role(c, 'organiser', 'admin'); const p = must('pools', c.p.id, 'Pool'), ev = by('events', p.eventId);
  if (eventStarted(ev) && !c.b?.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  if (nodesOf(ev).some((n) => n.poolId === p.id) || db.matches.some((m) => m.poolId === p.id)) throw bad('This pool has fixtures; delete the fixtures first');
  tx(['pools', 'entries'], () => { db.entries.forEach((e) => { if (e.poolId === p.id) e.poolId = null; }); db.pools = db.pools.filter((x) => x.id !== p.id); });
});
route('POST', '/api/pools/move', (c) => {
  role(c, 'organiser', 'admin'); const e = must('entries', c.b.entryId, 'Entry'), ev = by('events', e.eventId);
  if (eventStarted(ev) && !c.b.reason) throw bad('Pools are locked once play starts; an organiser override reason is required');
  if (nodesOf(ev).some((n) => n.stage === 'POOL' && (n.sideA ? [n.sideA.entryId, n.sideB.entryId] : [n.entryAId, n.entryBId]).includes(e.id))) throw bad('Entry already has fixtures; re-create pools or regenerate fixtures');
  tx(['pools', 'entries'], () => { db.pools.filter((p) => p.eventId === ev.id).forEach((p) => { p.entryIds = p.entryIds.filter((x) => x !== e.id); }); e.poolId = c.b.poolId || null; if (e.poolId) must('pools', e.poolId).entryIds.push(e.id); if (c.b.reason) audit(c.u, 'entry', e.id, c.b.reason, 'pool move'); });
});
route('PATCH', '/api/pools/:id', (c) => { role(c, 'organiser', 'admin'); const p = must('pools', c.p.id, 'Pool'); tx(['pools'], () => { if (c.b.qualifiers != null) p.qualifiers = +c.b.qualifiers; if (c.b.lots) p.lots = c.b.lots; if (c.b.name) p.name = c.b.name; }); });
route('POST', '/api/events/:id/fixtures', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); tx(['matches', 'ties'], () => generateFixtures(ev)); });
route('DELETE', '/api/events/:id/fixtures', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); tx(['matches', 'ties'], () => { const gone = new Set(db.ties.filter((t) => t.eventId === ev.id && t.stage === 'POOL').map((t) => t.id)); db.matches = db.matches.filter((m) => !(m.eventId === ev.id && (m.stage === 'POOL' || gone.has(m.tieId)))); db.ties = db.ties.filter((t) => !gone.has(t.id)); }); });
route('POST', '/api/events/:id/reset-matches', (c) => {
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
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
  role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event');
  if (ev.bracketPublished && eventStarted(ev) && db.matches.some((m) => m.eventId === ev.id && m.stage !== 'POOL' && STARTED.includes(m.state))) throw bad('Knockout has started');
  tx(['matches', 'ties', 'events'], () => buildBracket(ev, c.b.perPool != null && c.b.perPool !== '' ? +c.b.perPool : null, +c.b.extra || 0));
});
route('POST', '/api/events/:id/bracket/publish', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.bracketPublished = true; }); });
route('POST', '/api/events/:id/bracket/unpublish', (c) => { role(c, 'organiser', 'admin'); const ev = must('events', c.p.id, 'Event'); tx(['events'], () => { ev.bracketPublished = false; }); });
route('PATCH', '/api/schedule/:kind/:id', (c) => {
  role(c, 'organiser', 'admin'); const kind = c.p.kind, node = must(kind === 'tie' ? 'ties' : 'matches', c.p.id, kind);
  const b = c.b; let warnings = [];
  tx(['matches', 'ties'], () => {
    const apply = (n) => { for (const k of ['court', 'time', 'refereeId']) if (k in b) n[k] = b[k] || null; };
    apply(node); if (kind === 'match' && 'ruleSetId' in b && !STARTED.includes(node.state)) node.ruleSetId = b.ruleSetId || null;
    if (kind === 'tie') db.matches.filter((m) => m.tieId === node.id).forEach(apply);
    warnings = kind === 'match' ? conflicts(node, 'match') : [];
  });
  return { warnings };
});
route('POST', '/api/ties/:id/winner', (c) => { role(c, 'organiser', 'admin'); const t = must('ties', c.p.id, 'Tie'); if (!t.needsDecision) throw bad('Tie does not need a decision'); tx(['ties', 'events', 'matches', 'auditLog'], () => { setTieWinner(t, c.b.winner === 'B' ? 'B' : 'A'); audit(c.u, 'tie', t.id, c.b.reason, 'tie decided by organiser'); }); });

// --- users / demo
route('POST', '/api/users', (c) => {
  role(c, 'organiser', 'admin'); const b = c.b;
  if (!/^[\w.-]{3,}$/.test(b.username || '')) throw bad('username: at least 3 letters/digits');
  if (String(b.password || '').length < 4) throw bad('password: at least 4 characters');
  if (!['organiser', 'referee', 'captain', 'player'].includes(b.role)) throw bad('bad role');
  if (db.users.some((x) => x.username === b.username)) throw bad('username already exists');
  if (b.role === 'captain' && !by('entries', b.entryId)) throw bad('captain needs a team entry');
  tx(['users'], () => db.users.push({ id: nextId('U'), username: b.username, role: b.role, name: b.name || b.username, entryId: b.role === 'captain' ? b.entryId : null, ...hashPw(b.password) }));
});
route('DELETE', '/api/users/:id', (c) => { role(c, 'organiser', 'admin'); if (c.p.id === c.u.id) throw bad('Cannot delete yourself'); must('users', c.p.id, 'User'); del('users', c.p.id, 'User'); });
route('POST', '/api/users/reset-passwords', (c) => {
  role(c, 'organiser', 'admin');
  tx(['users', 'auditLog'], () => {
    for (const u of db.users) {
      const { salt, hash } = hashPw(pwFor(u.role));
      u.salt = salt;
      u.hash = hash;
    }
    audit(c.u, 'users', null, 'Reset all passwords to the configured defaults', 'password reset');
  });
  return { success: true, count: db.users.length };
});
route('POST', '/api/user/change-password', (c) => {
  if (!c.u) throw new HttpError(401, 'Not authenticated');
  const b = c.b;
  if (!b.currentPassword || !b.newPassword) throw bad('Current and new password are required');
  if (String(b.newPassword || '').length < 4) throw bad('New password: at least 4 characters');
  const u = db.users.find((x) => x.id === c.u.id);
  if (!u || !u.salt || crypto.scryptSync(String(b.currentPassword || ''), u.salt, 32).toString('hex') !== u.hash) throw new HttpError(401, 'Current password is incorrect');
  tx(['users', 'auditLog'], () => {
    const { salt, hash } = hashPw(b.newPassword);
    u.salt = salt;
    u.hash = hash;
    audit(c.u, 'users', u.id, 'Password changed by user', 'password change');
  });
  return { success: true };
});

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
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id), b = c.b;
  const ev = by('events', m.eventId);
  if (m.stage === 'POOL' && ev.bracketPublished && !c.b.reason) throw bad('Pool matches are locked once the bracket is published; an organiser override reason is required');
  if (nextLevelStarted(m) && !c.b.reason) throw bad('Matches in this stage are locked because the next knockout level has already started; an organiser override reason is required');

  if ((m.scorerId === c.u.id || isOrg(c)) && ['In progress', 'Suspended'].includes(m.state)) { if (m.state === 'Suspended') tx(['matches'], () => { m.state = 'In progress'; }); return m; }
  if (m.state === 'Scheduled') throw bad('Match is not created yet');
  if (m.state !== 'Ready') throw new HttpError(409, `Match cannot be started (${m.state})`);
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
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id), ev = by('events', m.eventId);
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
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id), org = isOrg(c);
  if (!m.setup) throw bad('Match not started');
  if (!isScorer(c, m)) { if (m.state === 'Confirmed') throw forbid('Match already confirmed'); if (org) { if (!c.b.reason) throw bad('A reason is required for corrections'); } else throw new HttpError(409, 'Only the scorer can add rallies'); }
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
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id);
  if (m.state !== 'Completed') throw bad('Match is not completed');
  tx(['matches', 'ties', 'events', 'auditLog'], () => { confirmMatch(m); audit(c.u, 'match', m.id, null, 'confirmed'); });
});
route('POST', '/api/matches/:id/suspend', (c) => { role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id); if (m.state !== 'In progress') throw bad('Not in progress'); tx(['matches'], () => { m.state = 'Suspended'; }); });
route('POST', '/api/matches/:id/handover', (c) => {
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id); if (!isScorer(c, m)) throw forbid('Only the scorer can hand over');
  const to = must('users', c.b.toUserId, 'Referee'); if (to.role !== 'referee') throw bad('Target must be a referee');
  tx(['matches', 'auditLog'], () => { m.scorerId = to.id; m.scorerName = to.name; audit(c.u, 'match', m.id, `handed over to ${to.name}`, 'handover'); });
});
route('POST', '/api/matches/:id/release', (c) => { role(c, 'organiser', 'admin'); const m = getMatch(c.p.id); tx(['matches', 'auditLog'], () => { audit(c.u, 'match', m.id, c.b.reason || `released from ${m.scorerName}`, 'lock released'); m.scorerId = null; m.scorerName = null; if (['In progress', 'Suspended'].includes(m.state)) m.state = 'Ready'; if (m.state === 'Ready') m.setup = null; }); });
route('POST', '/api/matches/:id/incident', (c) => {
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id);
  tx(['matches'], () => m.incidents.push({ type: String(c.b.type || 'note'), side: c.b.side || null, note: c.b.note || null, score: m.live?.score || null, t: now() }));
}, { quiet: true });
route('POST', '/api/matches/:id/end', (c) => {
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id), org = isOrg(c), type = c.b.type;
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
  role(c, 'referee', 'organiser', 'admin'); const m = getMatch(c.p.id), org = isOrg(c);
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
const squadOf = (e) => (e.playerIds || []).map((id) => by('players', id)).filter(Boolean);
const storeLineup = (tieId, entryId, kind, slots) => {
  let l = db.lineups.find((x) => x.tieId === tieId && x.entryId === entryId && x.kind === kind);
  if (!l) db.lineups.push((l = { id: nextId('LU'), tieId, entryId, kind }));
  l.data = enc(slots); l.submittedAt = now(); return l;
};
const loadLineup = (tieId, entryId, kind = 'lineup') => { const l = db.lineups.find((x) => x.tieId === tieId && x.entryId === entryId && x.kind === kind); if (!l) return null; try { return dec(l.data); } catch { return null; } };
const tieSide = (t, entryId) => (t.entryAId === entryId ? 'A' : t.entryBId === entryId ? 'B' : null);

route('GET', '/api/my/squad', (c) => {
  role(c, 'captain'); const e = must('entries', c.u.entryId, 'Team');
  const squad = squadOf(e).map(({ id, name, gender }) => ({ id, name, gender }));
  const plan = loadLineup(null, e.id, 'plan');
  return { entry: { id: e.id, name: e.name, eventId: e.eventId }, squad, plan };
});
route('GET', '/api/entries/:id/squad', (c) => { role(c, 'organiser', 'admin'); const e = must('entries', c.p.id, 'Team'); return { squad: squadOf(e).map(({ id, name, gender }) => ({ id, name, gender })) }; });
route('GET', '/api/entries/:id/plan', (c) => { role(c, 'organiser', 'admin'); const e = must('entries', c.p.id, 'Team'); const plan = loadLineup(null, e.id, 'plan'); return { slots: plan || {} }; });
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
  if (!c.u) throw new HttpError(401, 'Authentication required');
  const isAdmin = c.u.role === 'organiser' || c.u.role === 'admin';
  const entryId = isAdmin ? (c.q.get('entryId') || c.b.entryId) : c.u.entryId;
  if (!entryId) throw forbid('entryId is required for admin users');
  if (!isAdmin) role(c, 'captain');
  const side = tieSide(t, entryId);
  if (!side) throw forbid('Not your tie');
  const fixed = db.matches.filter((m) => m.tieId === t.id && m.state !== 'Scheduled');
  const started = fixed.filter((m) => STARTED.includes(m.state));
  return { slots: loadLineup(t.id, entryId), submitted: !!t.lineupSubmitted[entryId], locked: lineupLocked(t, entryId), created: fixed.map((m) => m.slot), started: started.map((m) => m.slot), anyStarted: fixed.length > 0, fixed: Object.fromEntries(fixed.map((m) => [m.slot, { state: m.state, playerIds: m['side' + side].playerIds }])) };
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
  const tieMatches = db.matches.filter((x) => x.tieId === t.id);
  const createdMatches = tieMatches.filter((m) => m.state !== 'Scheduled');
  if (createdMatches.length > 0) throw bad(`Line-up cannot be changed: ${createdMatches.map((m) => m.slot).join(', ')} ${createdMatches.length > 1 ? 'matches have' : 'match has'} already been created`);
  for (const m of createdMatches) if ([...(slots[m.slot] || [])].sort().join() !== [...m['side' + side].playerIds].sort().join()) throw bad(`${m.slot} is already created and cannot change`);
  tx(['lineups', 'ties'], () => { storeLineup(t.id, e.id, 'lineup', slots); t.lineupSubmitted[e.id] = true; t.unlocked[e.id] = false; });
  return { warnings: v.warnings };
});
route('POST', '/api/ties/:id/unlock', (c) => { role(c, 'organiser', 'admin'); const t = must('ties', c.p.id, 'Tie'); if (!c.b.reason) throw bad('A reason is required'); tx(['ties', 'auditLog'], () => { t.unlocked[c.b.entryId] = true; audit(c.u, 'tie', t.id, c.b.reason, 'line-up change approved'); }); });
route('POST', '/api/ties/:id/create-match', (c) => {
  role(c, 'organiser', 'referee', 'admin'); const t = must('ties', c.p.id, 'Tie'), m = db.matches.find((x) => x.tieId === t.id && x.slot === c.b.slot);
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
  role(c, 'organiser', 'admin'); const t = must('ties', c.p.id, 'Tie'), ev = by('events', t.eventId), { entryId, outPlayerId, inPlayerId, reason } = c.b;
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
  tx(['users'], () => db.entries.filter((e) => e.eventId === tm.id).forEach((e, i) => db.users.push({ id: nextId('U'), username: 'captain' + (i + 1), role: 'captain', name: e.name + ' captain', entryId: e.id, ...hashPw(pwFor('captain')) })));
  const courts = T().courts; let i = 0; const base = new Date(); base.setMinutes(0, 0, 0); base.setHours(base.getHours() + 1);
  tx(['matches', 'ties'], () => [...db.matches.filter((m) => !m.tieId), ...db.ties].forEach((n) => { const at = new Date(base.getTime() + Math.floor(i / courts.length) * 40 * 60000); n.court = courts[i % courts.length]; n.time = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16); n.refereeId = db.users[1 + (i % 2)].id; if (n.entryAId) db.matches.filter((m) => m.tieId === n.id).forEach((m) => Object.assign(m, { court: n.court, time: n.time, refereeId: n.refereeId })); i++; }));
}
route('POST', '/api/demo', (c) => { role(c, 'organiser', 'admin'); demo(); });

// ---------------- OCI Storage ----------------
route('GET', '/api/oci/status', (c) => {
  role(c, 'admin');
  return { configured: OCI.isConfigured() };
});

route('POST', '/api/oci/ensure-folder', (c) => {
  role(c, 'admin');
  return OCI.ensureFolder();
});

route('POST', '/api/oci/save-json', async (c) => {
  role(c, 'admin');
  const filename = String(c.b.filename || '').trim();
  const data = c.b.data;
  const createLatest = !!c.b.createLatest;

  if (!filename) throw bad('filename is required');
  if (data === undefined || data === null) throw bad('data is required');

  return await OCI.saveJson(filename, data, createLatest);
});

route('GET', '/api/oci/load-json', async (c) => {
  role(c, 'admin');
  const folderName = String(c.q.get('folderName') || '').trim();
  const filename = String(c.q.get('filename') || '').trim();

  if (!filename) throw bad('filename is required');

  // OCI.loadJson only takes filename; folder is configured via OCI_PAR_FOLDER
  try {
    const data = await OCI.loadJson(filename);
    return { success: true, folder: folderName || 'default', data };
  } catch (error) {
    if (error.message && error.message.includes('File not found')) {
      throw nf(`File not found: ${filename}`);
    }
    throw error;
  }
});

route('GET', '/api/oci/list-files', async (c) => {
  role(c, 'admin');
  const prefix = String(c.q.get('prefix') || '').trim();

  return await OCI.listFiles(prefix);
});

route('DELETE', '/api/oci/delete-object', async (c) => {
  role(c, 'admin');
  const filename = String(c.b.filename || '').trim();

  if (!filename) throw bad('filename is required');

  return await OCI.deleteObject(filename);
});

route('POST', '/api/oci/backup', async (c) => {
  role(c, 'admin');
  const folderName = String(c.b.folderName || '').trim();

  if (!OCI_ENABLED) {
    throw new HttpError(400, 'OCI not configured. Set OCI_PAR_URL environment variable.');
  }

  const backupData = {};
  for (const [k, f] of Object.entries(FILES)) {
    backupData[k] = db[k];
  }
  backupData.meta = meta;

  // Save individual collection files
  const manifestFiles = [];
  for (const [k, f] of Object.entries(FILES)) {
    try {
      await OCI.saveJson(`${FILES[k]}.json`, { schemaVersion: SCHEMA, items: db[k] }, false);
      manifestFiles.push({ name: `${FILES[k]}.json`, type: 'collection', size: JSON.stringify(db[k]).length, lastModified: new Date().toISOString() });
    } catch (error) {
      console.error(`Failed to save ${k} to OCI: ${error.message}`);
    }
  }

  // Save consolidated backup
  const result = await OCI.backupAllData(db, meta);
  
  // Update manifest with all files
  await OCI.updateManifest([
    ...manifestFiles,
    { name: 'latest/backup.json', type: 'backup', size: JSON.stringify(backupData).length, lastModified: new Date().toISOString() }
  ]);

  backup(`oci-${now().replace(/[:.]/g, '-')}`);
  return result;
});

route('POST', '/api/oci/restore', async (c) => {
  role(c, 'admin');
  const folderName = OCI_FOLDER || (c.b.folderName || '').trim();
  const filename = c.b.filename || null;

  console.log(`Attempting restore from OCI. Folder: ${folderName || '(none)'}, Filename: ${filename}`);

  let backupData;
  let loadedFrom = '';

  try {
    backupData = await OCI.restoreAllData(filename);
    loadedFrom = filename || 'latest/backup.json';
    console.log('Loaded backup from file:', loadedFrom);

    // Check if backupData is in the expected format
    if (!backupData || typeof backupData !== 'object') {
      throw new Error('Invalid backup data type');
    }

    // Handle corrupted backup (array instead of object)
    if (Array.isArray(backupData)) {
      console.log('Backup file is corrupted (array instead of object), trying individual files...');
      throw new Error('Corrupted backup format');
    }

    // Ensure backupData has the expected structure
    if (!backupData.data && !backupData.timestamp) {
      console.log('Backup file missing required fields, trying individual files...');
      throw new Error('Invalid backup structure');
    }
  } catch (backupError) {
    console.log('Backup file not found or corrupted, trying to load individual files...', backupError.message);
    const loadedData = {};
    let loadedCount = 0;

    for (const [k, f] of Object.entries(FILES)) {
      try {
        const data = await OCI.loadJson(`${f}.json`);
        const items = data.items || data;
        loadedData[k] = Array.isArray(items) ? items : [];
        loadedCount++;
        console.log(`Loaded ${k} from OCI (${loadedData[k].length} items)`);
      } catch (e) {
        console.log(`Failed to load ${k}: ${e.message}`);
      }
    }

    if (loadedCount === 0) {
      throw new HttpError(404, 'No data found in OCI to restore. The backup file may be corrupted. Please delete it and create a new backup using "Backup to OCI".');
    }

    backupData = {
      timestamp: new Date().toISOString(),
      data: loadedData,
      meta: null
    };
    loadedFrom = `${loadedCount} individual files`;
  }

  console.log('Backup data keys:', backupData ? Object.keys(backupData) : 'null');
  console.log('Backup data.data keys:', backupData.data ? Object.keys(backupData.data) : 'null');

  if (!backupData.data || Object.keys(backupData.data).length === 0) {
    console.error('Invalid backup format - no data found');
    throw new HttpError(400, 'No valid data found in the backup. The backup may be corrupted or empty. Please delete the corrupted backup and create a new one.');
  }

  // Note: Local backup disabled during restore to avoid authentication issues
  // backup('oci-restore-' + now().replace(/[:.]/g, '-'));

  const names = Object.keys(FILES);
  tx([...names, 'auditLog'], () => {
    for (const k of names) {
      if (k === 'users') continue;
      if (Array.isArray(backupData.data[k])) db[k] = backupData.data[k];
    }
    if (backupData.meta) {
      Object.assign(meta, backupData.meta);
    }
    audit(c.u, 'system', null, `Restored from OCI: ${loadedFrom}`, 'oci restore');
  });

  return { success: true, timestamp: backupData.timestamp, loadedCollections: Object.keys(backupData.data), loadedFrom };
});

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
  req.on('end', async () => {
    try {
      const r = routes.find((x) => x.m === req.method && x.re.test(pn)); if (!r) throw nf('No such endpoint');
      const tok = (req.headers.authorization || '').replace(/^Bearer /, '') || url.searchParams.get('token');
      const p = verify(tok); const u = p ? by('users', p.uid) : null;
      let b = {}; if (chunks.length) { try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw bad('Invalid JSON'); } }
      const c = { req, res, u, b, p: r.re.exec(pn).groups || {}, q: url.searchParams, sse: () => { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write(': ok\n\n'); clients.add(res); res.on('close', () => clients.delete(res)); return undefined; } };
      const out = await r.fn(c);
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
    console.log(`Badminton scoring running:\n  http://localhost:${PORT}\n${ips.map((i) => '  ' + i).join('\n')}\nSign in as admin with ADMIN_PASSWORD (or DEFAULT_PASSWORD)`);
  });
}
export { server, db };
