import { readFileSync, writeFileSync } from 'fs';
import crypto from 'crypto';

console.log('Loading data files...');

// Load all data files
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
const playersData = JSON.parse(readFileSync('data/players.json', 'utf8'));
const lineupsData = JSON.parse(readFileSync('data/lineups.json', 'utf8'));

// Get event
const event = eventsData.items.find(e => e.name === 'DPS Team Event');
if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);
console.log(`Template: ${event.template.map(t => t.id).join(', ')}`);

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

// Simple encryption (matching server's encryption)
const SECRET = readFileSync('data/.secret', 'utf8').trim();
const KEY = crypto.createHash('sha256').update(SECRET).update('lineup').digest();

function encrypt(data) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', KEY, iv);
  let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

// Generate lineups for all ties
console.log('\nGenerating random lineups...');
let completed = 0;
let failed = 0;

const eventTies = tiesData.items.filter(t => t.eventId === event.id);
console.log(`Total ties: ${eventTies.length}`);

for (const tie of eventTies) {
  console.log(`\n=== Tie: ${tie.label} (${tie.id}) ===`);
  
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
  
  // Store lineup A
  let lineupARecord = lineupsData.items.find(l => l.tieId === tie.id && l.entryId === entryA.id && l.kind === 'lineup');
  if (!lineupARecord) {
    lineupARecord = { id: `LU-${String(lineupsData.items.length + 1).padStart(4, '0')}`, tieId: tie.id, entryId: entryA.id, kind: 'lineup' };
    lineupsData.items.push(lineupARecord);
  }
  lineupARecord.data = encrypt(lineupA);
  lineupARecord.submittedAt = new Date().toISOString();
  console.log(`  ✓ Lineup stored for ${entryA.name}`);
  
  // Mark as submitted in tie
  tie.lineupSubmitted = tie.lineupSubmitted || {};
  tie.lineupSubmitted[entryA.id] = true;
  
  // Generate lineup for entry B
  console.log(`\n  Generating lineup for ${entryB.name}...`);
  const lineupB = generateRandomLineup(entryB, event.template);
  if (!lineupB) {
    console.error(`  Failed to generate lineup for ${entryB.name}`);
    failed++;
    continue;
  }
  
  // Store lineup B
  let lineupBRecord = lineupsData.items.find(l => l.tieId === tie.id && l.entryId === entryB.id && l.kind === 'lineup');
  if (!lineupBRecord) {
    lineupBRecord = { id: `LU-${String(lineupsData.items.length + 1).padStart(4, '0')}`, tieId: tie.id, entryId: entryB.id, kind: 'lineup' };
    lineupsData.items.push(lineupBRecord);
  }
  lineupBRecord.data = encrypt(lineupB);
  lineupBRecord.submittedAt = new Date().toISOString();
  console.log(`  ✓ Lineup stored for ${entryB.name}`);
  
  // Mark as submitted in tie
  tie.lineupSubmitted[entryB.id] = true;
  
  completed++;
}

// Write updated data files
console.log('\nWriting updated data files...');
writeFileSync('data/lineups.json', JSON.stringify(lineupsData, null, 2));
writeFileSync('data/ties.json', JSON.stringify(tiesData, null, 2));
console.log('  ✓ lineups.json updated');
console.log('  ✓ ties.json updated');

console.log(`\n========================================`);
console.log(`Lineups generated for ties: ${completed}/${eventTies.length}`);
console.log(`Failed: ${failed}`);
console.log(`========================================`);

if (completed > 0) {
  console.log('\n✓ Lineups generated and saved!');
  console.log('Restart the server to see the changes.');
}
