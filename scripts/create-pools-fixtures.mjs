import { readFileSync } from 'fs';
import xlsx from 'xlsx';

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

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Get event
console.log('Fetching DPS Team Event...');
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Read Excel file
console.log('Reading pool structure from Excel...');
const wb = xlsx.readFile('C:/Users/Pravin_Kumar6/Downloads/DPS Badminton Tournament.xlsx');
const teamsSheet = wb.Sheets['Teams'];
const teamsData = xlsx.utils.sheet_to_json(teamsSheet, { header: 1 });

// Parse pool assignments
const poolAssignments = {};
for (let i = 3; i < teamsData.length; i++) {
  const row = teamsData[i];
  if (!row[0] || !row[1]) break;
  const pool = row[0];
  const teamName = row[1];
  if (!poolAssignments[pool]) poolAssignments[pool] = [];
  poolAssignments[pool].push(teamName);
}

console.log('Pool assignments:', poolAssignments);

// Get team entries for this event
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
const eventEntries = entriesData.items.filter(e => e.eventId === event.id);
const teamNameToId = {};
for (const entry of eventEntries) {
  teamNameToId[entry.name] = entry.id;
}

console.log('Team name to entry ID mapping:', teamNameToId);

// Create pools with manual method
console.log('\nCreating 3 pools with manual assignment...');
try {
  await api('POST', `/events/${event.id}/pools`, {
    count: 3,
    method: 'manual'
  }, token);
  console.log('  ✓ Created 3 pools');
} catch (err) {
  console.error(`  ✗ Failed to create pools: ${err.message}`);
  process.exit(1);
}

// Get the created pools
const poolsData = JSON.parse(readFileSync('data/pools.json', 'utf8'));
const eventPools = poolsData.items.filter(p => p.eventId === event.id);
const poolIds = {};
for (const pool of eventPools) {
  poolIds[pool.name] = pool.id;
}
console.log('Pool IDs:', poolIds);

// Move entries to their designated pools
console.log('\nMoving entries to pools...');
for (const [poolName, teamNames] of Object.entries(poolAssignments)) {
  const poolId = poolIds[poolName];
  if (!poolId) {
    console.error(`  Pool ${poolName} not found`);
    continue;
  }

  for (const teamName of teamNames) {
    const entryId = teamNameToId[teamName];
    if (!entryId) {
      console.error(`  Entry not found for ${teamName}`);
      continue;
    }

    try {
      await api('POST', '/pools/move', {
        entryId: entryId,
        poolId: poolId
      }, token);
      console.log(`  ✓ Moved ${teamName} to ${poolName}`);
    } catch (err) {
      console.error(`  ✗ Failed to move ${teamName}: ${err.message}`);
    }
  }
}

// Generate fixtures for the event
console.log('\nGenerating fixtures for all pools...');
try {
  await api('POST', `/events/${event.id}/fixtures`, {}, token);
  console.log('  ✓ Fixtures generated successfully');

  // Show the generated fixtures
  const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
  const poolMatches = matchesData.items.filter(m => m.eventId === event.id && m.stage === 'POOL');
  console.log(`  Total pool matches created: ${poolMatches.length}`);

  // Group by pool
  const matchesByPool = {};
  for (const match of poolMatches) {
    const pool = eventPools.find(p => p.id === match.poolId);
    const poolName = pool ? pool.name : 'Unknown';
    if (!matchesByPool[poolName]) matchesByPool[poolName] = [];
    matchesByPool[poolName].push(match);
  }

  for (const [poolName, matches] of Object.entries(matchesByPool)) {
    console.log(`\n  ${poolName}: ${matches.length} matches`);
    for (const match of matches) {
      const entry1 = entriesData.items.find(e => e.id === (match.sideA?.entryId || match.entryAId));
      const entry2 = entriesData.items.find(e => e.id === (match.sideB?.entryId || match.entryBId));
      console.log(`    ${entry1?.name || '?'} vs ${entry2?.name || '?'}`);
    }
  }
} catch (err) {
  console.error(`  ✗ Failed to generate fixtures: ${err.message}`);
}

// Note about knockout bracket
console.log('\n========================================');
console.log('Pool fixtures generated successfully!');
console.log('========================================');
console.log('\nNext steps:');
console.log('1. Complete all pool matches');
console.log('2. Run: node scripts/generate-knockout-bracket.mjs');
console.log('   This will create Quarter-Finals, Semi-Finals, and Final');
console.log('\nKnockout structure (per Excel sheet):');
console.log('  Quarter-Finals:');
console.log('    QF1: Pool A winner vs Pool B runner-up');
console.log('    QF2: Pool B winner vs Pool C runner-up');
console.log('    QF3: Pool C winner vs Pool A runner-up');
console.log('    QF4: Best remaining team (most wins, then point diff)');
console.log('  Semi-Finals:');
console.log('    SF1: Winner QF1 vs Winner QF3');
console.log('    SF2: Winner QF2 vs Winner QF4');
console.log('  Final: Winner SF1 vs Winner SF2');
console.log('========================================\n');

console.log('\nDone!');
