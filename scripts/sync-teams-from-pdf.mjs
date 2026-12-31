// Sync team rosters (players, captain, flat, category) from DPS-Teams-Status PDF.
// Usage: node scripts/sync-teams-from-pdf.mjs [--commit]   (stop the server first; it pushes to OCI on --commit)
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import * as OCI from '../oci-storage.mjs';
dotenv.config();

const COMMIT = process.argv.includes('--commit');
const DATA = process.env.DATA_DIR || './data';
const FILES = { players: 'players', teams: 'teams', entries: 'entries', users: 'users' };

// [team, player, flat, category, isCaptain]
const R = (team, rows) => rows.map(([name, flat, cat], i) => ({ team, name, flat, cat, captain: i === 0 }));
const ROSTER = [
  ...R('Agni Aces', [['Harshit Srivastava', 'A044', 'Men'], ['Gaurav Bhatt', 'A-052', 'Men'], ['Ashwini', 'B026', 'Women'], ['Sai Chandradhar B', 'B-083', 'Men'], ['Kuldeep Sharma', 'A029', 'Men'], ['Tanvi Yasmin', 'B088', 'Women'], ['Prashant Rathi', 'A098', 'Men']]),
  ...R('Court Crushers', [['Manish Raj', 'A111', 'Men'], ['Rashmi Prasad', 'A124', 'Women'], ['Praveen', 'B114', 'Men'], ['Suraj Dsouza', 'B022', 'Men'], ['Vishwa', 'A 065', 'Women'], ['Aditya Acharya', 'B-047', 'Men'], ['Anant Kumar', 'A059', 'Men']]),
  ...R('Net Ninjas', [['Daksh Goyal', 'A188', 'Men'], ['Sunil HC', 'A077', 'Men'], ['Roshal Barot', 'A057', 'Men'], ['Aryan Vinju', 'B026', 'Men'], ['Vandana Gupta', 'A188', 'Women'], ['Roopa Hegde', 'B023', 'Women'], ['Nagraj B', 'B091', 'Men']]),
  ...R('Rally Rulers', [['Jahnavi Penumetsa', 'B051', 'Women'], ['Hitesh Modi', 'A164', 'Men'], ['Ravi Kant Kumar', 'B135', 'Men'], ['Amarendra', 'B127', 'Men'], ['Ranjana singh', 'B121', 'Women'], ['Abhishek Srivastava', 'A-139', 'Men'], ['Anand Hegde', 'B023', 'Men']]),
  ...R('Podium Predators', [['Bhanu anand', 'B081', 'Men'], ['Rohit', 'B-157', 'Men'], ['Sidharth Krishna', 'B154', 'Men'], ['Vishal Gupta', 'A018', 'Men'], ['Sweety Sinha', 'A145', 'Women'], ['Kiran Kumari', 'B114', 'Women'], ['Shashi Kumar', 'A095', 'Men']]),
  ...R('Dropshot Dynamos', [['Aman Raj', 'A056', 'Men'], ['Pravin Kumar', 'B165', 'Men'], ['Dayaa', 'A-085', 'Men'], ['Romi adarsh', 'A057', 'Women'], ['Vivek Pandey', 'B123', 'Men'], ['Fathima Zohra', 'B112', 'Women'], ['Anurag mittal', 'A146', 'Men']]),
  ...R('Garuda Smashers', [['Sudheer Shetty', 'B 129', 'Men'], ['Kankona', 'B184', 'Women'], ['Shreyas', 'A043', 'Men'], ['Vishnu Sai S', 'A-068', 'Men'], ['Bibhu', 'B017', 'Men'], ['Vandana G', 'B 032', 'Women'], ['RaviTeja Palabathuni', 'B-099', 'Men']]),
  ...R('DPS Dynamites', [['Ravi', 'A163', 'Men'], ['Shankar Tharoor', 'A 032', 'Men'], ['Rakesh Khatai', 'A096', 'Men'], ['Sanjeeb Kumar Sahu', 'B175', 'Men'], ['Sireesha', 'B127', 'Women'], ['Manisha Modi', 'A164', 'Women'], ['Rohit Singh', 'B-186', 'Men']]),
  ...R('Birdie Bandits', [['Ankit Pandey', 'B161', 'Men'], ['Ritika Kumari', 'B157', 'Women'], ['Shivam Garg', 'A027', 'Men'], ['Sumeet Kumar', 'B024', 'Men'], ['Gowtham Alluri', 'B156', 'Men'], ['Shikha Agarwal', 'B084', 'Women'], ['Akhib Nayaz', 'B112', 'Men']]),
];

const file = (k) => path.join(DATA, FILES[k] + '.json');
const db = Object.fromEntries(Object.keys(FILES).map((k) => [k, JSON.parse(readFileSync(file(k), 'utf8')).items]));
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const byName = new Map();
for (const p of db.players) byName.set(norm(p.name), [...(byName.get(norm(p.name)) || []), p]);

const changes = [], problems = [];
let nextId = Math.max(0, ...db.players.map((p) => +p.id).filter((n) => !isNaN(n))) + 1;

// 1. Players: resolve by name, update flat/category/gender, create if missing
const idOf = {};
for (const r of ROSTER) {
  const hits = byName.get(norm(r.name)) || [];
  if (hits.length > 1) { problems.push(`Ambiguous name "${r.name}": ids ${hits.map((h) => h.id).join(', ')}`); continue; }
  const gender = r.cat === 'Women' ? 'F' : 'M';
  let p = hits[0];
  if (!p) {
    p = { id: String(nextId++), name: r.name, gender, category: r.cat, dob: null, flat: r.flat, phone: null, email: null, club: null, tournamentId: null };
    db.players.push(p); changes.push(`+ player ${p.id} ${r.name}`);
  } else {
    for (const [k, v] of [['flat', r.flat], ['category', r.cat], ['gender', gender]]) if (p[k] !== v) { changes.push(`~ player ${p.id} ${p.name}: ${k} ${p[k]} -> ${v}`); p[k] = v; }
  }
  idOf[r.name] = p.id;
}

// 2. Teams + team-event entries: playerIds and captainId
const teams = [...new Set(ROSTER.map((r) => r.team))];
for (const tn of teams) {
  const rows = ROSTER.filter((r) => r.team === tn), ids = rows.map((r) => idOf[r.name]).filter(Boolean);
  const cap = idOf[rows.find((r) => r.captain).name];
  const team = db.teams.find((t) => norm(t.name) === norm(tn));
  if (!team) { problems.push(`Team "${tn}" not found`); continue; }
  const men = rows.filter((r) => r.cat === 'Men').length;
  const upd = (label, o, extra = {}) => {
    const want = { playerIds: ids, captainId: cap, ...extra };
    for (const [k, v] of Object.entries(want)) if (JSON.stringify(o[k]) !== JSON.stringify(v)) { changes.push(`~ ${label}: ${k} ${JSON.stringify(o[k])} -> ${JSON.stringify(v)}`); o[k] = v; }
  };
  upd(`team ${team.id} ${tn}`, team, { men, women: rows.length - men });
  for (const e of db.entries.filter((e) => e.teamId === team.id)) upd(`entry ${e.id} ${e.name}`, e, { name: team.name });
  for (const u of db.users.filter((u) => u.role === 'captain' && u.username === team.id)) if (u.name !== `${team.name} Captain`) { changes.push(`~ user ${u.username}: name -> ${team.name} Captain`); u.name = `${team.name} Captain`; }
}

// 3. Players in more than one team
const seen = {};
for (const t of db.teams) for (const id of t.playerIds || []) (seen[id] ||= []).push(t.name);
for (const [id, ts] of Object.entries(seen)) if (ts.length > 1) problems.push(`Player ${id} is in multiple teams: ${ts.join(', ')}`);

// 4. Dangling references
const pids = new Set(db.players.map((p) => p.id));
for (const x of [...db.teams, ...db.entries]) for (const id of [...(x.playerIds || []), x.captainId].filter(Boolean)) if (!pids.has(id)) problems.push(`${x.id} references missing player ${id}`);

console.log(changes.length ? changes.join('\n') : 'No changes needed.');
if (problems.length) console.log('\nPROBLEMS:\n' + problems.join('\n'));
if (!COMMIT) { console.log('\nDry run. Re-run with --commit to save.'); process.exit(0); }
if (problems.length) { console.log('\nNot saving because of problems above.'); process.exit(1); }

const bk = path.join(process.env.BACKUP_DIR || './backups', 'pre-team-sync-' + Date.now());
mkdirSync(bk, { recursive: true });
for (const k of Object.keys(FILES)) writeFileSync(path.join(bk, FILES[k] + '.json'), readFileSync(file(k)));
for (const k of Object.keys(FILES)) writeFileSync(file(k), JSON.stringify({ schemaVersion: 1, items: db[k] }));
console.log(`\nSaved locally (backup: ${bk}).`);
if (OCI.isConfigured()) {
  for (const k of ['players', 'teams', 'entries']) { await OCI.saveJson(FILES[k] + '.json', { schemaVersion: 1, items: db[k] }, true); console.log(`Pushed ${k} to OCI`); }
}
