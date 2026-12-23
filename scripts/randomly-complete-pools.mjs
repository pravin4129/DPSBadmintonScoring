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

// Get rule sets
const ruleSetsData = JSON.parse(readFileSync('data/rule-sets.json', 'utf8'));
const ruleSets = ruleSetsData.items;

// Get pool matches
console.log('\nFetching pool matches...');
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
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
    console.log(`\nProcessing match: ${match.label}`);
    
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
    
    // Submit rallies
    console.log(`  Submitting rallies...`);
    await api('PUT', `/api/matches/${match.id}/rallies`, { rallies });
    console.log(`  ✓ Rallies submitted`);
    
    // Confirm match
    console.log(`  Confirming match...`);
    await api('POST', `/api/matches/${match.id}/confirm`, {});
    console.log(`  ✓ Match confirmed`);
    
    completed++;
  } catch (err) {
    console.error(`  ✗ Failed: ${err.message}`);
    failed++;
  }
}

console.log(`\n========================================`);
console.log(`Completed: ${completed}/${matchesToComplete.length}`);
console.log(`Failed: ${failed}/${matchesToComplete.length}`);
console.log(`========================================`);

if (completed > 0) {
  console.log('\n✓ Pool matches completed!');
  console.log('You can now generate the knockout bracket:');
  console.log('  node scripts/generate-knockout-bracket.mjs');
}
