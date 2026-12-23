import { readFileSync } from 'fs';

const BASE = 'http://localhost:3000/api';

async function api(method, path, body, token) {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
    },
  };
  if (token) opts.headers['Authorization'] = `Bearer ${token}`;
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(BASE + path, opts);
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${method} ${path} failed: ${res.status} ${txt}`);
  }
  return res.json().catch(() => null);
}

// Load auction data
const auctionPath = 'C:\\WorkingFolder\\DPOS-BadmintonAuction\\Docs\\auction-data-2026-12-11.json';
const auction = JSON.parse(readFileSync(auctionPath, 'utf-8'));

// Login as admin
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;
console.log('Login successful');

console.log(`Found ${auction.teams.length} teams in auction data`);

// Team formation is 5 men + 2 women
const squadMen = 5;
const squadWomen = 2;

// Import all players first
const allPlayers = [];
for (const p of auction.players) {
  allPlayers.push(p);
}

console.log(`Importing ${allPlayers.length} unique players...`);

// Import players via CSV
const playerRows = allPlayers.map(p => ({
  player_id: `P${String(p.id).padStart(3, '0')}`,
  name: p.name,
  gender: p.gender === 'Man' || p.gender === 'Boy' ? 'M' : 'F',
  date_of_birth: p.dob || '',
  phone: p.mobile || '',
  email: '',
  club: 'DPS'
}));

const playerImport = await api('POST', '/players/import', { rows: playerRows, commit: true }, token);
console.log(`Player import: ${playerImport.valid} valid, ${playerImport.errors} errors`);

// Get list of successfully imported players
const importedPlayerIds = playerRows.filter((r, i) => {
  const rowResult = playerImport.rows[i];
  return rowResult && !rowResult.errors.length;
}).map(r => r.player_id);

console.log(`Successfully imported ${importedPlayerIds.length} player IDs`);

// Create teams from auction data (only enabled ones)
console.log('Creating teams...');
const enabledTeams = auction.teams.filter(t => t.enabled);
for (const team of enabledTeams) {
  const captainPid = team.captain ? `P${String(team.captain.playerId).padStart(3, '0')}` : null;
  const playerPids = team.players.map(p => `P${String(p.id).padStart(3, '0')}`);
  const allPids = captainPid ? [captainPid, ...playerPids.filter(p => p !== captainPid)] : playerPids;
  
  // Filter to only include players that were successfully imported
  const validPids = allPids.filter(pid => importedPlayerIds.includes(pid));
  const validCaptainPid = captainPid && importedPlayerIds.includes(captainPid) ? captainPid : null;
  
  if (validPids.length === 0) {
    console.log(`Skipping team "${team.name}": no valid players`);
    continue;
  }
  
  const teamData = await api('POST', '/teams', { name: team.name, playerIds: validPids, captainId: validCaptainPid }, token);
  console.log(`Team "${team.name}": ${teamData.id} (${validPids.length} players)`);
}

// Create team event
console.log('Creating DPS Team Event...');
const teamEvent = await api('POST', '/events', {
  name: 'DPS Team Event',
  type: 'team',
  gender: 'open',
  squad: { men: 5, women: 2 }, // Target squad size
  template: [
    { id: 'MS1', type: 'MS' },
    { id: 'MS2', type: 'MS' },
    { id: 'MD1', type: 'MD' },
    { id: 'WS1', type: 'WS' },
    { id: 'WD1', type: 'WD' },
    { id: 'XD1', type: 'XD' },
    { id: 'MS3', type: 'MS' }
  ],
  stopAtWin: true,
  constraints: {
    maxPerPlayer: 2,
    minPerPlayer: 0, // Allow teams with fewer players
    maxSinglesPerPlayer: 1,
    maxPairRepeat: 1,
    backToBack: 'warn'
  }
}, token);
console.log(`Team event created: ${teamEvent.id}`);
console.log('Note: Team entries not imported - auction is in progress and teams have partial squads.');
console.log('You can add entries to the event later from the Teams Master or via CSV import.');

// Skip team entries import for now - teams have partial squads
// Uncomment this section after the auction is complete to import full team entries
/*
for (const team of enabledTeams) {
  const captainPid = team.captain ? `P${String(team.captain.playerId).padStart(3, '0')}` : null;
  const playerPids = team.players.map(p => `P${String(p.id).padStart(3, '0')}`);
  const allPids = captainPid ? [captainPid, ...playerPids.filter(p => p !== captainPid)] : playerPids;
  
  // Filter to only include players that were successfully imported
  const validPids = allPids.filter(pid => importedPlayerIds.includes(pid));
  const validCaptainPid = captainPid && importedPlayerIds.includes(captainPid) ? captainPid : null;
  
  if (validPids.length === 0) {
    console.log(`Skipping entry for team "${team.name}": no valid players`);
    continue;
  }
  
  const rows = validPids.map((pid, i) => ({
    team_name: team.name,
    player_id: pid,
    role: pid === validCaptainPid ? 'captain' : 'player',
    seed: ''
  }));
  
  const entryImport = await api('POST', `/events/${teamEvent.id}/entries/import`, { rows, commit: true }, token);
  console.log(`Team "${team.name}": ${entryImport.valid} valid, ${entryImport.errors} errors`);
  if (entryImport.errors > 0) {
    console.log(`  Errors:`, entryImport.rows.filter(r => r.errors.length).map(r => ({ row: r.row, errors: r.errors })));
  }
}
*/

// Create age-group singles events
const ageGroups = [
  { name: 'Under 8 Boys', gender: 'male', minAge: 0, maxAge: 8 },
  { name: 'Under 8 Girls', gender: 'female', minAge: 0, maxAge: 8 },
  { name: 'Under 12 Boys', gender: 'male', minAge: 0, maxAge: 12 },
  { name: 'Under 12 Girls', gender: 'female', minAge: 0, maxAge: 12 },
  { name: 'Under 16 Boys', gender: 'male', minAge: 0, maxAge: 16 },
  { name: 'Under 16 Girls', gender: 'female', minAge: 0, maxAge: 16 },
];

for (const ag of ageGroups) {
  console.log(`Creating ${ag.name}...`);
  const ev = await api('POST', '/events', {
    name: ag.name,
    type: 'singles',
    gender: ag.gender,
    minAge: ag.minAge,
    maxAge: ag.maxAge,
    qualifiersPerPool: 2
  }, token);
  console.log(`Created: ${ev.id}`);
}

console.log('Done!');
