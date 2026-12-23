import { readFileSync, writeFileSync } from 'fs';

console.log('Loading data files...');

// Load all data files
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));

// Get event
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Get QF ties and their winners
console.log('\nQF Results:');
const qfTies = tiesData.items.filter(t => t.eventId === event.id && t.stage === 'QF');
const qfWinners = {};

for (const tie of qfTies) {
  const winnerId = tie.winner === 'A' ? tie.entryAId : tie.winner === 'B' ? tie.entryBId : null;
  const winner = winnerId ? entriesData.items.find(e => e.id === winnerId) : null;
  const loserId = tie.winner === 'A' ? tie.entryBId : tie.winner === 'B' ? tie.entryAId : null;
  const loser = loserId ? entriesData.items.find(e => e.id === loserId) : null;
  
  qfWinners[tie.label] = { winnerId, winnerName: winner?.name, loserId, loserName: loser?.name };
  console.log(`  ${tie.label}: ${winner?.name} vs ${loser?.name} -> Winner: ${winner?.name}`);
}

// Update SF ties
console.log('\nUpdating SF ties...');
const sfTies = tiesData.items.filter(t => t.eventId === event.id && t.stage === 'SF');

for (const tie of sfTies) {
  console.log(`  ${tie.label}:`);
  
  if (tie.label === 'SF1') {
    // SF1: Winner QF1 vs Winner QF3
    tie.entryAId = qfWinners['QF1']?.winnerId || null;
    tie.entryBId = qfWinners['QF3']?.winnerId || null;
    tie.phA = null;
    tie.phB = null;
    console.log(`    ${qfWinners['QF1']?.winnerName} vs ${qfWinners['QF3']?.winnerName}`);
  } else if (tie.label === 'SF2') {
    // SF2: Winner QF2 vs Best remaining (loser with best pool performance)
    tie.entryAId = qfWinners['QF2']?.winnerId || null;
    tie.phA = null;
    
    // Best remaining: Birdie Bandits (Pool C winner who lost QF3)
    // This is based on the original Excel sheet logic
    const bestRemainingId = entriesData.items.find(e => e.name === 'Birdie Bandits')?.id || null;
    tie.entryBId = bestRemainingId;
    tie.phB = null;
    console.log(`    ${qfWinners['QF2']?.winnerName} vs Birdie Bandits (best remaining)`);
  }
}

// Write updated data
console.log('\nWriting updated data files...');
writeFileSync('data/ties.json', JSON.stringify(tiesData, null, 2));
console.log('  ✓ ties.json updated');

console.log('\n✓ SF ties updated with QF winners!');
console.log('Restart the server to see the changes.');
