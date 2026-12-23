import { readFileSync, writeFileSync } from 'fs';

console.log('Loading data files...');

// Load all data files
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));

// Get event
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Update tie scores based on match results
console.log('\nUpdating tie scores...');
const eventTies = tiesData.items.filter(t => t.eventId === event.id);

for (const tie of eventTies) {
  console.log(`\nTie: ${tie.label} (${tie.id})`);
  
  // Get matches for this tie
  const tieMatches = matchesData.items.filter(m => m.tieId === tie.id);
  console.log(`  Matches: ${tieMatches.length}`);
  
  // Calculate score based on match winners
  let scoreA = 0, scoreB = 0;
  
  for (const match of tieMatches) {
    if (match.state === 'Completed' || match.state === 'Confirmed') {
      if (match.winner === 'A') {
        scoreA++;
      } else if (match.winner === 'B') {
        scoreB++;
      }
      console.log(`    ${match.label}: ${match.winner === 'A' ? 'A' : match.winner === 'B' ? 'B' : 'draw'} wins`);
    } else {
      console.log(`    ${match.label}: ${match.state} (not completed)`);
    }
  }
  
  // Update tie score
  tie.score = { A: scoreA, B: scoreB };
  
  // Determine winner if applicable
  const totalMatches = tieMatches.length;
  const winThreshold = Math.floor(totalMatches / 2) + 1;
  
  if (scoreA >= winThreshold) {
    tie.winner = 'A';
    tie.state = 'Completed';
  } else if (scoreB >= winThreshold) {
    tie.winner = 'B';
    tie.state = 'Completed';
  } else if (tieMatches.length > 0 && tieMatches.every(m => m.state === 'Completed' || m.state === 'Confirmed')) {
    // All matches completed but no clear winner (tie)
    tie.state = 'In progress';
    tie.needsDecision = true;
  } else {
    tie.state = 'In progress';
  }
  
  console.log(`  Score: A ${scoreA} - B ${scoreB}`);
  console.log(`  State: ${tie.state}`);
  if (tie.winner) {
    const entryId = tie.winner === 'A' ? tie.entryAId : tie.entryBId;
    const entry = entriesData.items.find(e => e.id === entryId);
    console.log(`  Winner: ${entry?.name || 'TBD'}`);
  }
}

// Write updated data
console.log('\nWriting updated data files...');
writeFileSync('data/ties.json', JSON.stringify(tiesData, null, 2));
console.log('  ✓ ties.json updated');

console.log('\n✓ Tie scores updated!');
console.log('Restart the server to see the changes.');
