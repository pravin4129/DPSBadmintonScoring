import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';

console.log('Loading data files...');

// Load all data files
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
const ruleSetsData = JSON.parse(readFileSync('data/rule-sets.json', 'utf8'));

// Load rallies from directory
const ralliesDir = 'data/rallies';
if (!existsSync(ralliesDir)) {
  mkdirSync(ralliesDir, { recursive: true });
}

const ralliesData = { items: [] };
try {
  const rallyFiles = readdirSync(ralliesDir).filter(f => f.endsWith('.json'));
  for (const file of rallyFiles) {
    const rallyData = JSON.parse(readFileSync(join(ralliesDir, file), 'utf8'));
    ralliesData.items.push(rallyData);
  }
} catch (err) {
  console.log('No existing rallies found');
}

// Get event
const event = eventsData.items.find(e => e.name === 'DPS Team Event');
if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Get rule sets
const ruleSets = ruleSetsData.items;

// Get pool matches
console.log('\nFetching pool matches...');
const poolMatches = matchesData.items.filter(m => m.eventId === event.id && m.stage === 'POOL');
console.log(`Total pool matches: ${poolMatches.length}`);

// Filter matches that need to be completed
const matchesToComplete = poolMatches.filter(m => 
  m.state !== 'Confirmed' && m.state !== 'Completed' && m.state !== 'Not played'
);
console.log(`Matches to complete: ${matchesToComplete.length}`);

if (matchesToComplete.length === 0) {
  console.log('\nAll pool matches are already completed!');
  process.exit(0);
}

// Function to generate random score for a match
function generateRandomScore(rules) {
  const points = rules.points || 21;
  const games = rules.games || 3;
  const deuce = rules.deuce;
  const cap = rules.cap || (deuce ? points + 2 : points);

  // Generate random number of games won by each team
  let gamesA = 0, gamesB = 0;
  const maxGames = Math.floor(games / 2) + 1;
  
  // Random winner
  const winner = Math.random() < 0.5 ? 'A' : 'B';
  
  // Generate game scores
  const gameResults = [];
  let totalGames = 0;
  
  while (totalGames < games) {
    if (totalGames >= maxGames - 1) {
      // Last game - winner must win
      if (winner === 'A') {
        gamesA++;
      } else {
        gamesB++;
      }
      break;
    }
    
    // Generate random game score
    let scoreA = Math.floor(Math.random() * (cap - 15)) + 15;
    let scoreB = Math.floor(Math.random() * (cap - 15)) + 15;
    
    // Ensure someone wins
    if (scoreA === scoreB) {
      scoreA = scoreA + 2;
    }
    
    // Cap at max points
    scoreA = Math.min(scoreA, cap);
    scoreB = Math.min(scoreB, cap);
    
    if (scoreA > scoreB) {
      gamesA++;
    } else {
      gamesB++;
    }
    
    gameResults.push([scoreA, scoreB]);
    totalGames++;
  }
  
  return {
    games: gameResults,
    winner: gamesA > gamesB ? 'A' : 'B',
    wins: { A: gamesA, B: gamesB }
  };
}

// Function to build rallies from game scores
function buildRalliesFromGames(gameResults) {
  const rallies = [];
  let timestamp = Date.now();
  
  for (const [scoreA, scoreB] of gameResults) {
    let currentA = 0, currentB = 0;
    
    while (currentA < scoreA || currentB < scoreB) {
      // Alternate points randomly with slight bias towards the game winner
      if (currentA < scoreA && (currentB >= scoreB || Math.random() < 0.5)) {
        rallies.push({ s: 'A', t: timestamp++ });
        currentA++;
      } else if (currentB < scoreB) {
        rallies.push({ s: 'B', t: timestamp++ });
        currentB++;
      }
    }
  }
  
  return rallies;
}

// Complete each match
console.log('\nRandomly completing matches...');
let completed = 0;
let failed = 0;

for (const match of matchesToComplete) {
  try {
    console.log(`\nProcessing match: ${match.label} (${match.id})`);
    
    // Get match rule set
    const ruleSet = ruleSets.find(rs => rs.id === match.ruleSetId) || ruleSets[0];
    console.log(`  Rule set: ${ruleSet.name}`);
    
    // Generate random score
    const scoreResult = generateRandomScore(ruleSet);
    console.log(`  Generated score: A ${scoreResult.wins.A}-${scoreResult.wins.B} B`);
    console.log(`  Games: ${scoreResult.games.map(g => g.join('-')).join(', ')}`);
    
    // Build rallies
    const rallies = buildRalliesFromGames(scoreResult.games);
    console.log(`  Rallies: ${rallies.length}`);
    
    // Store rallies in individual file
    const rallyFilePath = join(ralliesDir, `${match.id}.json`);
    writeFileSync(rallyFilePath, JSON.stringify({ id: match.id, matchId: match.id, rallies }, null, 2));
    console.log(`  ✓ Rallies stored to ${match.id}.json`);
    
    // Update match state
    match.state = 'Confirmed';
    match.result = {
      winner: scoreResult.winner,
      type: 'normal',
      games: scoreResult.games
    };
    match.winner = scoreResult.winner;
    match.live = {
      games: scoreResult.games,
      wins: scoreResult.wins,
      score: {
        A: scoreResult.games[scoreResult.games.length - 1][0],
        B: scoreResult.games[scoreResult.games.length - 1][1]
      }
    };
    match.confirmedAt = new Date().toISOString();
    console.log(`  ✓ Match completed`);
    
    completed++;
  } catch (err) {
    console.error(`  ✗ Failed: ${err.message}`);
    failed++;
  }
}

// Write updated data files
console.log('\nWriting updated data files...');
writeFileSync('data/matches.json', JSON.stringify(matchesData, null, 2));
console.log('  ✓ matches.json updated');
console.log('  ✓ Rallies stored in data/rallies/ directory');

console.log(`\n========================================`);
console.log(`Completed: ${completed}/${matchesToComplete.length}`);
console.log(`Failed: ${failed}/${matchesToComplete.length}`);
console.log(`========================================`);

if (completed > 0) {
  console.log('\n✓ Pool matches completed!');
  console.log('Restart the server to see the changes.');
  console.log('You can now generate the knockout bracket:');
  console.log('  node scripts/generate-knockout-bracket-direct.mjs');
}
