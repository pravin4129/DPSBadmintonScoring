// Two app servers sharing a fake OCI bucket (supports ETag / If-None-Match / If-Match like OCI).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const store = new Map(); let n = 0, conflicts = 0;
const mock = http.createServer((req, res) => {
  const key = decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/^\/o\//, ''));
  const cur = store.get(key);
  if (req.method === 'GET') {
    if (!cur) { res.writeHead(404); return res.end(); }
    if (req.headers['if-none-match'] === cur.etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { etag: cur.etag }); return res.end(cur.body);
  }
  if (req.method === 'PUT') {
    const chunks = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
      const im = req.headers['if-match'];
      if (im && (!cur || cur.etag !== im)) { conflicts++; res.writeHead(412); return res.end('conflict'); }
      const etag = `"e${++n}"`; store.set(key, { etag, body: Buffer.concat(chunks).toString() });
      res.writeHead(200, { etag }); res.end();
    }); return;
  }
  res.writeHead(405); res.end();
}).listen(3999);

const env = (port, dir) => ({ ...process.env, PORT: String(port), DATA_DIR: dir, BACKUP_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'sb-')), OCI_PAR_URL: 'http://localhost:3999/o/', OCI_PAR_FOLDER: '', OCI_POLL_MS: '1000', DEFAULT_PASSWORD: 'pw', ADMIN_PASSWORD: 'pw', ORGANISER_PASSWORD: 'pw', REFEREE_PASSWORD: 'pw', CAPTAIN_PASSWORD: 'pw', PLAYER_PASSWORD: 'pw' });
const procs = [];
const start = (port, dir) => new Promise((ok) => { const p = spawn(process.execPath, ['server.mjs'], { env: env(port, dir) }); procs.push(p); let log = ''; p.stdout.on('data', (d) => { log += d; if (log.includes('running')) ok(p); }); p.stderr.on('data', (d) => process.stderr.write(`[${port}] ${d}`)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (port, method, url, body, token) => { const r = await fetch(`http://localhost:${port}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const login = async (port, u) => (await call(port, 'POST', '/api/login', { username: u, password: 'pw' })).data.token;

try {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-')), dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'));
  await start(3101, dirA);
  const adminA = await login(3101, 'admin');
  assert.equal((await call(3101, 'POST', '/api/demo', {}, adminA)).status, 200);
  await sleep(1500);
  fs.copyFileSync(path.join(dirA, 'users.json'), path.join(dirB, 'users.json')); // same user ids, as with the committed users.json
  await start(3102, dirB);
  const pubA = (await call(3101, 'GET', '/api/public')).data, pubB = (await call(3102, 'GET', '/api/public')).data;
  assert.equal(pubB.matches.length, pubA.matches.length); assert.ok(pubA.matches.length > 0);
  console.log('ok  B loads the same data from OCI at startup:', pubB.matches.length, 'matches');

  const ready = pubA.matches.filter((m) => m.state === 'Ready' && !m.tieId);
  const [m1, m2] = ready;
  const refA = await login(3101, 'referee'), refB = await login(3102, 'referee');
  const toss = { tossWinner: 'A', firstServer: 'A', endsA: 'left' };
  // Start different matches on the two servers at the same moment -> concurrent writes to matches.json
  const [s1, s2] = await Promise.all([call(3101, 'POST', `/api/matches/${m1.id}/start`, toss, refA), call(3102, 'POST', `/api/matches/${m2.id}/start`, toss, refB)]);
  assert.equal(s1.status, 200, JSON.stringify(s1.data)); assert.equal(s2.status, 200, JSON.stringify(s2.data));
  const pts = [{ s: 'A', t: 1 }, { s: 'A', t: 2 }, { s: 'B', t: 3 }];
  assert.equal((await call(3101, 'PUT', `/api/matches/${m1.id}/rallies`, { rallies: pts }, refA)).status, 200);
  await sleep(3500);

  for (const port of [3101, 3102]) {
    const ms = (await call(port, 'GET', '/api/public')).data.matches;
    const a = ms.find((m) => m.id === m1.id), b = ms.find((m) => m.id === m2.id);
    assert.equal(a.state, 'In progress'); assert.equal(b.state, 'In progress');
    assert.deepEqual(a.live.score, { A: 2, B: 1 });
    const rl = (await call(port, 'GET', `/api/matches/${m1.id}/rallies`)).data.rallies;
    assert.equal(rl.length, 3);
    console.log(`ok  server ${port}: both concurrently started matches are live, ${m1.id} score 2-1, ${rl.length} rallies`);
  }
  const inOci = JSON.parse(store.get('matches.json').body).items;
  assert.equal(inOci.find((m) => m.id === m1.id).state, 'In progress'); assert.equal(inOci.find((m) => m.id === m2.id).state, 'In progress');
  console.log(`ok  OCI holds both changes (write conflicts detected and merged: ${conflicts})`);

  // Live scoring on B shows up on A
  assert.equal((await call(3102, 'PUT', `/api/matches/${m2.id}/rallies`, { rallies: [{ s: 'B', t: 1 }] }, refB)).status, 200);
  await sleep(2500);
  const onA = (await call(3101, 'GET', '/api/public')).data.matches.find((m) => m.id === m2.id);
  assert.deepEqual(onA.live.score, { A: 0, B: 1 });
  console.log('ok  point scored on B appears on A');
  const before = n; await sleep(4000);
  assert.equal(n, before, 'servers kept writing while idle');
  console.log('ok  idle servers do not rewrite OCI (only cheap 304 polls)');
  console.log('ALL SYNC CHECKS PASSED');
} finally {
  procs.forEach((p) => p.kill()); mock.close();
}
