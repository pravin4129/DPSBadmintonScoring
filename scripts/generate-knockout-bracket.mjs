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

// Get event
console.log('Fetching DPS Team Event...');
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Check pool completion
console.log('\nChecking pool match completion...');
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
const poolMatches = matchesData.items.filter(m => m.eventId === event.id && m.stage === 'POOL');
const completedPoolMatches = poolMatches.filter(m => m.state === 'Confirmed' || m.state === 'Completed');
const pendingPoolMatches = poolMatches.filter(m => !['Confirmed', 'Completed', 'Not played'].includes(m.state));

console.log(`  Total pool matches: ${poolMatches.length}`);
console.log(`  Completed: ${completedPoolMatches.length}`);
console.log(`  Pending: ${pendingPoolMatches.length}`);

if (pendingPoolMatches.length > 0) {
  console.error('\nERROR: Cannot generate knockout bracket until all pool matches are completed.');
  console.log('Pending matches:');
  for (const match of pendingPoolMatches) {
    console.log(`  - ${match.label}: ${match.state}`);
  }
  process.exit(1);
}

// Generate knockout bracket
console.log('\nGenerating knockout bracket (Quarter-Finals, Semi-Finals, Final)...');
try {
  await api('POST', `/events/${event.id}/bracket`, {
    perPool: 2,  // Top 2 from each pool qualify
    extra: 0     // No extra qualifiers
  }, token);
  console.log('  ✓ Knockout bracket generated successfully');

  // Publish the bracket
  await api('POST', `/events/${event.id}/bracket/publish`, {}, token);
  console.log('  ✓ Knockout bracket published');

  // Show the generated knockout fixtures
  const updatedMatchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
  const knockoutMatches = updatedMatchesData.items.filter(m => m.eventId === event.id && m.stage !== 'POOL');
  console.log(`  Total knockout matches created: ${knockoutMatches.length}`);

  // Group by stage
  const matchesByStage = {};
  for (const match of knockoutMatches) {
    if (!matchesByStage[match.stage]) matchesByStage[match.stage] = [];
    matchesByStage[match.stage].push(match);
  }

  console.log('\nKnockout fixtures:');
  for (const [stage, matches] of Object.entries(matchesByStage)) {
    console.log(`\n${stage}:`);
    for (const match of matches) {
      const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
      const entry1 = entriesData.items.find(e => e.id === (match.sideA?.entryId || match.entryAId));
      const entry2 = entriesData.items.find(e => e.id === (match.sideB?.entryId || match.entryBId));
      const name1 = entry1?.name || match.sideA?.placeholder || match.phA || '?';
      const name2 = entry2?.name || match.sideB?.placeholder || match.phB || '?';
      console.log(`  ${match.label}: ${name1} vs ${name2}`);
    }
  }

  console.log('\n✓ Knockout stage setup complete!');
  console.log('\nNote: Team names in knockout matches will be automatically filled');
  console.log('as pool matches complete and winners advance.');
} catch (err) {
  console.error(`  ✗ Failed to generate knockout bracket: ${err.message}`);
  process.exit(1);
}
