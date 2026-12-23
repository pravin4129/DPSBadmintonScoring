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

// Read the JSON file with team data
const jsonPath = 'C:\\Users\\Pravin_Kumar6\\OneDrive - Dell Technologies\\Desktop\\New Text Document (2).txt';
const jsonData = JSON.parse(readFileSync(jsonPath, 'utf8'));

// Get teams from the JSON
const sourceTeams = jsonData.teams;

console.log(`Found ${sourceTeams.length} teams in source data`);

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Fetch existing teams from database
console.log('Fetching existing teams from database...');
const adminData = await api('GET', '/admin', null, token);
const existingTeams = adminData.teams;

console.log(`Found ${existingTeams.length} teams in database`);

// Create a map of source teams by normalized name
const sourceTeamMap = new Map();
for (const t of sourceTeams) {
  const normalizedName = t.name.toLowerCase().trim().replace(/\s+/g, ' ');
  sourceTeamMap.set(normalizedName, t);
}

// Create a map of players by normalized name
const adminData2 = await api('GET', '/admin', null, token);
const playerMap = new Map();
for (const p of adminData2.players) {
  const normalizedName = p.name.toLowerCase().trim().replace(/\s+/g, ' ');
  playerMap.set(normalizedName, p.id);
}

console.log(`Found ${playerMap.size} players in database`);

// Update teams to include captain in player list
let updated = 0;
let notFound = 0;
let captainNotFound = 0;

console.log('\nUpdating teams to include captains...');

for (const existing of existingTeams) {
  const normalizedName = existing.name.toLowerCase().trim().replace(/\s+/g, ' ');
  const sourceTeam = sourceTeamMap.get(normalizedName);

  if (!sourceTeam) {
    notFound++;
    console.log(`  Not found in source: ${existing.name}`);
    continue;
  }

  // Get captain from source
  const captainName = sourceTeam.captain.name;
  const captainNormalizedName = captainName.toLowerCase().trim().replace(/\s+/g, ' ');
  const captainId = playerMap.get(captainNormalizedName);

  if (!captainId) {
    captainNotFound++;
    console.log(`  Captain not found in database: ${captainName} for team ${existing.name}`);
    continue;
  }

  // Check if captain is already in the team's player list
  if (existing.playerIds && existing.playerIds.includes(captainId)) {
    console.log(`  Captain already in team: ${existing.name}`);
    continue;
  }

  // Build updated player list including captain
  const currentPlayerIds = existing.playerIds || [];
  const updatedPlayerIds = [captainId, ...currentPlayerIds.filter(id => id !== captainId)];

  // Update the team
  try {
    await api('PATCH', `/teams/${existing.id}`, {
      name: existing.name,
      playerIds: updatedPlayerIds,
      captainId: captainId
    }, token);
    updated++;
    console.log(`  Updated: ${existing.name} - Added captain ${captainName}, total players: ${updatedPlayerIds.length}`);
  } catch (err) {
    console.error(`  Failed to update ${existing.name}: ${err.message}`);
  }
}

console.log('\nSummary:');
console.log(`  Total teams in database: ${existingTeams.length}`);
console.log(`  Updated: ${updated}`);
console.log(`  Not found in source: ${notFound}`);
console.log(`  Captain not found in database: ${captainNotFound}`);

console.log('\nDone!');
