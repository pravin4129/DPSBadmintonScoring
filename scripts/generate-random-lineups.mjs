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
console.log(`Template: ${event.template.map(t => t.id).join(', ')}`);

// Get ties
console.log('\nFetching ties...');
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const eventTies = tiesData.items.filter(t => t.eventId === event.id);
console.log(`Total ties: ${eventTies.length}`);

// Get entries and players
console.log('\nFetching entries and players...');
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
const playersData = JSON.parse(readFileSync('data/players.json', 'utf8'));

// Build player lookup
const playerLookup = {};
for (const player of playersData.items) {
  playerLookup[player.id] = player;
}

// Function to shuffle array
function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Function to generate random lineup for an entry
function generateRandomLineup(entry, template) {
  const players = entry.playerIds.map(id => playerLookup[id]);
  const men = shuffle(players.filter(p => p.gender === 'M'));
  const women = shuffle(players.filter(p => p.gender === 'F'));
  
  console.log(`  Total players: ${players.length}`);
  console.log(`  Men: ${men.length}, Women: ${women.length}`);
  
  if (men.length < 2 || women.length < 1) {
    console.error(`  Not enough players for lineup (need at least 2 men and 1 woman)`);
    return null;
  }
  
  const slots = {};
  let menIdx = 0, womenIdx = 0;
  
  for (const slot of template) {
    const slotId = slot.id;
    const slotType = slot.type;
    
    if (slotType === 'MS') {
      // Men's Singles: 1 man
      if (menIdx < men.length) {
        slots[slotId] = [men[menIdx].id];
        console.log(`  ${slotId}: ${men[menIdx].name} (MS)`);
        menIdx++;
      }
    } else if (slotType === 'WS') {
      // Women's Singles: 1 woman
      if (womenIdx < women.length) {
        slots[slotId] = [women[womenIdx].id];
        console.log(`  ${slotId}: ${women[womenIdx].name} (WS)`);
        womenIdx++;
      }
    } else if (slotType === 'MD') {
      // Men's Doubles: 2 men
      if (menIdx + 1 < men.length) {
        slots[slotId] = [men[menIdx].id, men[menIdx + 1].id];
        console.log(`  ${slotId}: ${men[menIdx].name} & ${men[menIdx + 1].name} (MD)`);
        menIdx += 2;
      }
    } else if (slotType === 'WD') {
      // Women's Doubles: 2 women
      if (womenIdx + 1 < women.length) {
        slots[slotId] = [women[womenIdx].id, women[womenIdx + 1].id];
        console.log(`  ${slotId}: ${women[womenIdx].name} & ${women[womenIdx + 1].name} (WD)`);
        womenIdx += 2;
      }
    } else if (slotType === 'XD') {
      // Mixed Doubles: 1 man + 1 woman
      if (menIdx < men.length && womenIdx < women.length) {
        slots[slotId] = [men[menIdx].id, women[womenIdx].id];
        console.log(`  ${slotId}: ${men[menIdx].name} & ${women[womenIdx].name} (XD)`);
        menIdx++;
        womenIdx++;
      }
    }
  }
  
  return slots;
}

// Generate lineups for all ties
console.log('\nGenerating random lineups...');
let completed = 0;
let failed = 0;

for (const tie of eventTies) {
  console.log(`\n=== Tie: ${tie.label} ===`);
  
  const entryA = entriesData.items.find(e => e.id === tie.entryAId);
  const entryB = entriesData.items.find(e => e.id === tie.entryBId);
  
  if (!entryA || !entryB) {
    console.error(`  Missing entry for tie ${tie.id}`);
    failed++;
    continue;
  }
  
  console.log(`  ${entryA.name} vs ${entryB.name}`);
  
  // Generate lineup for entry A
  console.log(`\n  Generating lineup for ${entryA.name}...`);
  const lineupA = generateRandomLineup(entryA, event.template);
  if (!lineupA) {
    console.error(`  Failed to generate lineup for ${entryA.name}`);
    failed++;
    continue;
  }
  
  try {
    await api('PUT', `/api/ties/${tie.id}/lineup`, {
      entryId: entryA.id,
      slots: lineupA
    }, token);
    console.log(`  ✓ Lineup submitted for ${entryA.name}`);
  } catch (err) {
    console.error(`  ✗ Failed to submit lineup for ${entryA.name}: ${err.message}`);
    failed++;
    continue;
  }
  
  // Generate lineup for entry B
  console.log(`\n  Generating lineup for ${entryB.name}...`);
  const lineupB = generateRandomLineup(entryB, event.template);
  if (!lineupB) {
    console.error(`  Failed to generate lineup for ${entryB.name}`);
    failed++;
    continue;
  }
  
  try {
    await api('PUT', `/api/ties/${tie.id}/lineup`, {
      entryId: entryB.id,
      slots: lineupB
    }, token);
    console.log(`  ✓ Lineup submitted for ${entryB.name}`);
    completed++;
  } catch (err) {
    console.error(`  ✗ Failed to submit lineup for ${entryB.name}: ${err.message}`);
    failed++;
  }
}

console.log(`\n========================================`);
console.log(`Lineups generated for ties: ${completed}/${eventTies.length}`);
console.log(`Failed: ${failed}`);
console.log(`========================================`);

if (completed > 0) {
  console.log('\n✓ Lineups generated!');
  console.log('You can now create matches from the tie pages.');
}
