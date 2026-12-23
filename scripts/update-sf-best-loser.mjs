import { readFileSync, writeFileSync } from 'fs';

console.log('Loading data files...');

// Load all data files
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
const poolsData = JSON.parse(readFileSync('data/pools.json', 'utf8'));

// Get event
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Get QF ties
console.log('\nQF Results:');
const qfTies = tiesData.items.filter(t => t.eventId === event.id && t.stage === 'QF');
const qfLosers = [];

for (const tie of qfTies) {
  const winnerId = tie.winner === 'A' ? tie.entryAId : tie.winner === 'B' ? tie.entryBId : null;
  const loserId = tie.winner === 'A' ? tie.entryBId : tie.winner === 'B' ? tie.entryAId : null;
  const winner = winnerId ? entriesData.items.find(e => e.id === winnerId) : null;
  const loser = loserId ? entriesData.items.find(e => e.id === loserId) : null;
  
  if (loserId && loser) {
    const scoreDiff = tie.score ? Math.abs(tie.score.A - tie.score.B) : 0;
    const gamesWon = tie.score ? (tie.winner === 'A' ? tie.score.B : tie.score.A) : 0;
    
    qfLosers.push({
      entryId: loserId,
      name: loser.name,
      scoreDiff,
      gamesWon,
      score: tie.score
    });
    
    console.log(`  ${tie.label}: ${winner?.name} ${tie.score?.A}-${tie.score?.B} ${loser?.name} (diff: ${scoreDiff}, games won: ${gamesWon})`);
  }
}

// Find best loser (closest score, then most games won)
qfLosers.sort((a, b) => {
  if (a.scoreDiff !== b.scoreDiff) return a.scoreDiff - b.scoreDiff; // Smaller diff is better
  return b.gamesWon - a.gamesWon; // More games won is better
});

console.log('\nBest QF loser:');
const bestLoser = qfLosers[0];
console.log(`  ${bestLoser.name} (diff: ${bestLoser.scoreDiff}, games won: ${bestLoser.gamesWon})`);

// Update SF2 with best loser
console.log('\nUpdating SF2...');
const sf2 = tiesData.items.find(t => t.eventId === event.id && t.stage === 'SF' && t.label === 'SF2');

if (sf2) {
  sf2.entryBId = bestLoser.entryId;
  sf2.phB = null;
  console.log(`  SF2 side B set to ${bestLoser.name}`);
} else {
  console.error('SF2 not found');
}

// Write updated data
console.log('\nWriting updated data files...');
writeFileSync('data/ties.json', JSON.stringify(tiesData, null, 2));
console.log('  ✓ ties.json updated');

console.log('\n✓ SF2 updated with best QF loser!');
console.log('Restart the server to see the changes.');
