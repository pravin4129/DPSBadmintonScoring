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

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Get the DPS Team Event ID from the events file
console.log('Reading events file...');
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  console.log('Available events:', eventsData.items.map(e => `${e.id}: ${e.name}`));
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Get teams from admin API
console.log('Fetching teams from admin API...');
const adminData = await api('GET', '/admin', null, token);
const teams = adminData.teams || [];
console.log(`Found ${teams.length} teams`);

// Check existing entries
console.log('Checking existing entries...');
const entries = adminData.entries || [];
const existingEntries = entries.filter(e => e.eventId === event.id);
console.log(`Existing entries: ${existingEntries.length}`);

// Add teams as entries using the import format
const importRows = [];
for (const team of teams) {
  const existing = existingEntries.find(e => e.name === team.name);
  if (existing) {
    console.log(`  ${team.name} already in event`);
  } else {
    // Build import rows for team entry
    // For team events, we need team_name, player_id, role, seed
    // First player is captain
    for (let i = 0; i < team.playerIds.length; i++) {
      const pid = team.playerIds[i];
      const role = i === 0 ? 'captain' : 'player';
      importRows.push({
        team_name: team.name,
        player_id: pid,
        role: role,
        seed: null
      });
    }
    console.log(`  Will add: ${team.name} with ${team.playerIds.length} players`);
  }
}

if (importRows.length === 0) {
  console.log('All teams already in the event');
  process.exit(0);
}

console.log(`\nAdding ${importRows.length} player rows for teams to event...`);
try {
  const result = await api('POST', `/events/${event.id}/entries/import`, { rows: importRows, commit: true }, token);
  console.log(`Import result: ${result.valid} valid, ${result.errors} errors`);
  if (result.valid > 0) {
    console.log(`✓ Successfully added teams to event`);
  }
  if (result.errors > 0) {
    console.log(`✗ ${result.errors} errors occurred`);
    for (const row of result.rows) {
      if (row.status === 'error') {
        console.log(`  Error: ${row.data.team} - ${row.errors.join(', ')}`);
      }
    }
  }
} catch (err) {
  console.error(`Failed to add teams: ${err.message}`);
  process.exit(1);
}

console.log('\nDone!');
