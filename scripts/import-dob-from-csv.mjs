import { readFileSync } from 'fs';

const CSV_PATH = process.argv[2];
const BASE = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}/api`;
const PASSWORD = process.env.ADMIN_PASSWORD || process.env.DEFAULT_PASSWORD || '123456';
const DRY_RUN = process.argv.includes('--dry-run');
if (!CSV_PATH) throw new Error('Usage: node --env-file=.env scripts/import-dob-from-csv.mjs <file.csv> [--dry-run]');

const parseCsv = (s) => {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
};
const norm = (s) => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');
const toIso = (d) => { const m = String(d).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

async function api(method, path, body, token) {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

const [header, ...rows] = parseCsv(readFileSync(CSV_PATH, 'utf8'));
const iName = header.indexOf('Name'), iDob = header.findIndex((h) => /date of birth/i.test(h));
if (iName < 0 || iDob < 0) throw new Error('CSV needs "Name" and "Date of Birth" columns');
const dobByName = new Map();
for (const r of rows) { const dob = toIso(r[iDob]); if (dob) dobByName.set(norm(r[iName]), dob); }
console.log(`CSV rows with a date of birth: ${dobByName.size}`);

const { token } = await api('POST', '/login', { username: 'admin', password: PASSWORD });
const { players } = await api('GET', '/admin', null, token);
const updates = players.filter((p) => dobByName.has(norm(p.name)) && p.dob !== dobByName.get(norm(p.name)));
const missingKids = players.filter((p) => /boy|girl/i.test(p.category || '') && !dobByName.has(norm(p.name)));
updates.forEach((p) => console.log(`  ${p.id} ${p.name} (${p.category}): ${p.dob || '-'} -> ${dobByName.get(norm(p.name))}`));
if (missingKids.length) console.log(`Boys/Girls without a DOB in CSV: ${missingKids.map((p) => p.name).join(', ')}`);

if (DRY_RUN || !updates.length) { console.log(DRY_RUN ? 'Dry run, nothing saved.' : 'Nothing to update.'); process.exit(0); }
const result = await api('POST', '/players/import', { commit: true, rows: updates.map((p) => ({ player_id: p.id, name: p.name, gender: p.gender, category: p.category || '', date_of_birth: dobByName.get(norm(p.name)), flat: p.flat || '', phone: p.phone || '', email: p.email || '', club: p.club || '' })) }, token);
console.log(`Updated ${result.valid} players, ${result.errors} errors`);
result.rows.filter((r) => r.errors.length).forEach((r) => console.log(`  Error ${r.data.name}: ${r.errors.join('; ')}`));
