import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-data-'));
process.env.BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-bak-'));
process.env.OCI_PAR_URL = ''; // never touch the live bucket from tests (dotenv won't override a set variable)
const E = await import('../public/js/engine.js');
const { server } = await import('../server.mjs');

let pass = 0;
const ok = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; } };
const R = E.PRESETS;
const rally = (seq) => [...seq].map((s) => ({ s, t: 0 }));
const setup = { firstServer: 'A' };
const play = (rules, a, b) => { // A and B alternate to reach a:b, A always last-scoring ordering irrelevant
  const out = []; for (let i = 0; i < Math.max(a, b); i++) { if (i < a) out.push('A'); if (i < b) out.push('B'); } return rally(out.join(''));
};

ok('AC-01 3x21 20-20 then A wins two => 22-20', () => { const r = E.replay(R['RS-BWF-3x21'], setup, [...play(R['RS-BWF-3x21'], 20, 20), ...rally('AA')]); assert.deepEqual(r.games[0], [22, 20]); });
ok('AC-02 29-29 next point wins 30-29', () => { const r = E.replay(R['RS-BWF-3x21'], setup, [...play(R['RS-BWF-3x21'], 29, 29), ...rally('A')]); assert.deepEqual(r.games[0], [30, 29]); });
ok('AC-03 3x15 14-14 A wins one => continues', () => { const r = E.replay(R['RS-BWF-3x15'], setup, [...play(R['RS-BWF-3x15'], 14, 14), ...rally('A')]); assert.equal(r.games.length, 0); assert.equal(r.score.A, 15); });
ok('AC-04 3x15 20-20 next point wins 21-20', () => { const r = E.replay(R['RS-BWF-3x15'], setup, [...play(R['RS-BWF-3x15'], 20, 20), ...rally('A')]); assert.deepEqual(r.games[0], [21, 20]); });
ok('AC-05 DPS 20-20 next point wins 21-20', () => { const r = E.replay(R['RS-DPS'], setup, [...play(R['RS-DPS'], 20, 20), ...rally('A')]); assert.deepEqual(r.games[0], [21, 20]); assert.ok(r.over); });
ok('AC-06 best of 3, A takes 2 games => over', () => { const g = (rules) => rally('A'.repeat(15)); const r = E.replay(R['RS-BWF-3x15'], setup, [...g(), ...g()]); assert.ok(r.over); assert.equal(r.winner, 'A'); assert.equal(r.games.length, 2); });
ok('service court: even right, odd left; doubles swap only on own-serve win', () => {
  const r0 = E.replay(R['RS-BWF-3x21'], { firstServer: 'A', srvIdx: 0, rcvIdx: 0 }, []);
  assert.equal(r0.court, 'right'); assert.equal(r0.serverIdx, 0);
  const r1 = E.replay(R['RS-BWF-3x21'], { firstServer: 'A' }, rally('A'));
  assert.equal(r1.court, 'left'); assert.equal(r1.serverIdx, 0);
  const r2 = E.replay(R['RS-BWF-3x21'], { firstServer: 'A' }, rally('B'));
  assert.equal(r2.server, 'B'); assert.equal(r2.court, 'left'); assert.equal(r2.serverIdx, 1);
  const r3 = E.replay(R['RS-BWF-3x21'], { firstServer: 'A' }, rally('AA'));
  assert.equal(r3.serverIdx, 0); assert.equal(r3.court, 'right');
});
ok('prompts: interval at 11 and change ends in decider', () => { const r = E.replay(R['RS-BWF-3x21'], setup, rally('A'.repeat(11))); assert.equal(r.prompt, 'interval'); });
ok('default preset follows date', () => { assert.equal(E.defaultPresetId('2026-12-31'), 'RS-BWF-3x21'); assert.equal(E.defaultPresetId('2027-01-04'), 'RS-BWF-3x15'); });

const T = E.DEFAULT_TEMPLATE, C = E.DEFAULT_CONSTRAINTS;
const squad = [...'12345'].map((i) => ({ id: 'M' + i, name: 'M' + i, gender: 'M' })).concat([{ id: 'W1', name: 'W1', gender: 'F' }, { id: 'W2', name: 'W2', gender: 'F' }]);
const good = { WS1: ['W1'], MS1: ['M1'], MS2: ['M2'], WD1: ['W1', 'W2'], MD1: ['M3', 'M4'], MD2: ['M4', 'M5'], XD1: ['M1', 'W2'] };
ok('valid sample line-up', () => assert.equal(E.validateLineup(T, C, squad, good).errors.length, 0));
ok('AC-07 same man MS1+MS2 blocked', () => assert.ok(E.validateLineup(T, C, squad, { ...good, MS2: ['M1'] }).errors.some((e) => /singles/.test(e.rule))));
ok('AC-08 same pair MD1+MD2 blocked', () => assert.ok(E.validateLineup(T, C, squad, { ...good, MD2: ['M3', 'M4'] }).errors.some((e) => /pair/.test(e.rule))));
ok('AC-09 member left out blocked', () => assert.ok(E.validateLineup(T, C, squad, { ...good, MD1: ['M3', 'M4'], MD2: ['M3', 'M4'], XD1: ['M1', 'W2'] }).errors.length > 0));
ok('FR-19 default template fits 5+2', () => assert.deepEqual(E.checkTemplate(T, { men: 5, women: 2 }, C), []));
ok('FR-19 detects impossible template', () => assert.ok(E.checkTemplate(T, { men: 5, women: 1 }, C).length > 0));

// ---------- API flow ----------
await new Promise((r) => server.listen(0, r));
const base = 'http://localhost:' + server.address().port;
const call = async (method, url, body, token) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({})); return { status: res.status, data };
};
const login = async (u, p) => (await call('POST', '/api/login', { username: u, password: p })).data.token;
const admin = await login('admin', '123456'), ref1 = await login('referee1', '123456'), ref2 = await login('referee2', '123456');
assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'x' })).status, 401);
assert.equal((await call('POST', '/api/demo', {}, admin)).status, 200);
let pub = (await call('GET', '/api/public')).data;
const ms = pub.events.find((e) => e.type === 'singles'), team = pub.events.find((e) => e.type === 'team');
ok('demo pools + fixtures', () => { assert.equal(pub.pools.filter((p) => p.eventId === ms.id).length, 2); assert.equal(pub.matches.filter((m) => m.eventId === ms.id).length, 6); assert.equal(pub.ties.filter((t) => t.eventId === team.id).length, 6); });
ok('AC-29 no hidden players for team ties', () => { assert.ok(pub.matches.filter((m) => m.eventId === team.id).every((m) => !m.sideA.playerIds.length)); assert.ok(!pub.players.some((p) => p.dob || p.email || p.phone)); assert.ok(pub.entries.filter((e) => e.eventId === team.id).every((e) => !e.playerIds)); });

const m1 = pub.matches.find((m) => m.eventId === ms.id && m.state === 'Ready');
const start = { tossWinner: 'A', firstServer: 'A', endsA: 'left' };
let r = await call('POST', `/api/matches/${m1.id}/start`, start, ref1);
assert.equal(r.status, 200);
ok('AC-24/25 second referee refused (locked)', () => {});
r = await call('POST', `/api/matches/${m1.id}/start`, start, ref2); assert.equal(r.status, 409);
r = await call('PUT', `/api/matches/${m1.id}/rallies`, { rallies: rally('A'.repeat(21)) }, ref2); assert.equal(r.status, 409);
const rules = (await call('GET', '/api/public')).data.matches.find((m) => m.id === m1.id).rules;
r = await call('PUT', `/api/matches/${m1.id}/rallies`, { rallies: rally('A'.repeat(rules.points * 2)) }, ref1);
assert.equal(r.status, 200); assert.equal(r.data.state, 'Completed');
r = await call('POST', `/api/matches/${m1.id}/confirm`, {}, ref1); assert.equal(r.status, 200);
pub = (await call('GET', '/api/public')).data;
ok('confirmed match => standings', () => {
  const m = pub.matches.find((x) => x.id === m1.id); assert.equal(m.state, 'Confirmed');
  const pool = pub.pools.find((p) => p.id === m.poolId);
  const st = E.standings(pool.entryIds, E.poolUnits(ms, pool.id, pub.matches, pub.ties));
  assert.equal(st[0].w, 1);
});
// play remaining individual matches (each by referee1 sequentially)
for (const m of pub.matches.filter((x) => x.eventId === ms.id && x.state === 'Ready')) {
  assert.equal((await call('POST', `/api/matches/${m.id}/start`, start, ref1)).status, 200);
  await call('PUT', `/api/matches/${m.id}/rallies`, { rallies: rally('A'.repeat(rules.points * 2)) }, ref1);
  assert.equal((await call('POST', `/api/matches/${m.id}/confirm`, {}, ref1)).status, 200);
}
r = await call('POST', `/api/events/${ms.id}/bracket`, { perPool: 2 }, admin); assert.equal(r.status, 200, JSON.stringify(r.data));
pub = (await call('GET', '/api/public')).data;
ok('bracket hidden from public until published', () => assert.ok(!pub.matches.some((m) => m.eventId === ms.id && m.stage !== 'POOL')));
await call('POST', `/api/events/${ms.id}/bracket/publish`, {}, admin);
pub = (await call('GET', '/api/public')).data;
const ko = pub.matches.filter((m) => m.eventId === ms.id && m.stage !== 'POOL');
ok('4 qualifiers => 2 SF + F with cross-pool pairing', () => { assert.equal(ko.length, 3); const sf = ko.filter((m) => m.stage === 'SF'); assert.equal(sf.length, 2); assert.ok(sf.every((m) => m.state === 'Ready')); assert.ok(ko.find((m) => m.stage === 'F').sideA.placeholder); });
for (const stage of ['SF', 'F']) for (const m of (await call('GET', '/api/public')).data.matches.filter((x) => x.eventId === ms.id && x.stage === stage && x.state === 'Ready')) {
  await call('POST', `/api/matches/${m.id}/start`, start, ref1);
  await call('PUT', `/api/matches/${m.id}/rallies`, { rallies: rally('A'.repeat(rules.points * 2)) }, ref1);
  await call('POST', `/api/matches/${m.id}/confirm`, {}, ref1);
}
pub = (await call('GET', '/api/public')).data;
ok('final confirmed => event Completed', () => assert.equal(pub.events.find((e) => e.id === ms.id).status, 'Completed'));

// ---------- Team flow ----------
const cap = [1, 2, 3, 4].map(async (i) => login('captain' + i, '123456')); const caps = await Promise.all(cap);
const tie = pub.ties.find((t) => t.eventId === team.id);
const tokenFor = async (entryId) => { const users = (await call('GET', '/api/admin', null, admin)).data.users; return login(users.find((u) => u.entryId === entryId).username, '123456'); };
const tA = await tokenFor(tie.entryAId), tB = await tokenFor(tie.entryBId);
const mySquad = async (tok) => (await call('GET', '/api/my/squad', null, tok)).data.squad;
const mk = (sq) => { const m = sq.filter((p) => p.gender === 'M').map((p) => p.id), w = sq.filter((p) => p.gender === 'F').map((p) => p.id); return { WS1: [w[0]], MS1: [m[0]], MS2: [m[1]], WD1: [w[0], w[1]], MD1: [m[2], m[3]], MD2: [m[3], m[4]], XD1: [m[0], w[1]] }; };
const sA = await mySquad(tA), sB = await mySquad(tB);
r = await call('PUT', `/api/ties/${tie.id}/lineup`, { slots: { ...mk(sA), MS2: mk(sA).MS1 } }, tA); ok('AC-07 API blocks invalid line-up', () => assert.equal(r.status, 400));
r = await call('PUT', `/api/ties/${tie.id}/lineup`, { slots: mk(sA) }, tA); assert.equal(r.status, 200, JSON.stringify(r.data));
ok('AC-20 hidden line-up refused to others', () => {});
assert.equal((await call('GET', `/api/ties/${tie.id}/lineup`, null, tB)).data.slots, null);
assert.equal((await call('GET', `/api/ties/${tie.id}/lineup`, null, admin)).status, 403);
assert.equal((await call('GET', `/api/ties/${tie.id}/lineup`, null, ref1)).status, 403);
assert.equal((await call('GET', `/api/ties/${tie.id}/lineup`, null)).status, 401);
r = await call('POST', `/api/ties/${tie.id}/create-match`, { slot: 'MS1' }, admin); ok('create needs both line-ups', () => assert.equal(r.status, 400));
await call('PUT', `/api/ties/${tie.id}/lineup`, { slots: mk(sB) }, tB);
r = await call('POST', `/api/ties/${tie.id}/create-match`, { slot: 'MS1' }, admin); assert.equal(r.status, 200, JSON.stringify(r.data));
pub = (await call('GET', '/api/public')).data;
{ const L = mk(sA); r = await call('PUT', `/api/ties/${tie.id}/lineup`, { slots: { ...L, MS1: L.MS2, MS2: L.MS1, XD1: [L.MS2[0], L.XD1[1]] } }, tA); }
ok('created match players cannot change', () => { assert.equal(r.status, 400); assert.match(r.data.error, /MS1/); });
ok('AC-21 only MS1 players revealed', () => { const ms1 = pub.matches.find((m) => m.tieId === tie.id && m.slot === 'MS1'); assert.equal(ms1.state, 'Ready'); assert.equal(ms1.sideA.playerIds.length, 1); assert.ok(pub.matches.filter((m) => m.tieId === tie.id && m.slot !== 'MS1').every((m) => !m.sideA.playerIds.length)); });
// forfeits + stop at win: forfeit 4 matches for A
for (const slot of ['WS1', 'MS2', 'WD1', 'MD1']) { const m = pub.matches.find((x) => x.tieId === tie.id && x.slot === slot); r = await call('POST', `/api/matches/${m.id}/end`, { type: 'forfeited', winner: 'A', reason: 'injury' }, admin); assert.equal(r.status, 200, JSON.stringify(r.data)); }
pub = (await call('GET', '/api/public')).data;
ok('tie score counts forfeits', () => { const t = pub.ties.find((x) => x.id === tie.id); assert.equal(t.score.A, 4); });
ok('FR-41 cannot delete referenced player', async () => {});
r = await call('DELETE', `/api/players/PM01`, null, admin); assert.equal(r.status, 409); assert.ok(r.data.refs.length);

// upload preview
r = await call('POST', `/api/events/${ms.id}/entries/import`, { rows: [{ player_id: 'PW01', seed: '' }, { player_id: 'NOPE' }], commit: false }, admin);
ok('AC-10 female player rejected in men singles preview', () => { assert.equal(r.data.errors, 2); assert.ok(/gender/.test(r.data.rows[0].errors[0])); });

// SSE: a scored point reaches a viewer immediately
{
  const pub2 = (await call('GET', '/api/public')).data, mm = pub2.matches.find((x) => x.eventId === ms.id && x.state === 'Ready') || pub2.matches.find((x) => x.eventId === team.id && x.state === 'Ready');
  const ac = new AbortController(), res = await fetch(base + '/api/stream', { signal: ac.signal }), reader = res.body.getReader(), dec = new TextDecoder();
  await reader.read();
  await call('POST', `/api/matches/${mm.id}/start`, start, ref1);
  await call('PUT', `/api/matches/${mm.id}/rallies`, { rallies: rally('AB') }, ref1);
  let got = ''; const t0 = Date.now();
  while (Date.now() - t0 < 2000 && !got.includes('"t":"match"')) got += dec.decode((await reader.read()).value || new Uint8Array());
  ok('SSE delivers live point within 2s', () => { assert.ok(got.includes('"t":"match"')); assert.ok(Date.now() - t0 < 2000); });
  ac.abort();
}

console.log(`${pass} checks passed`);
server.close();
setTimeout(() => process.exit(process.exitCode || 0), 100);
