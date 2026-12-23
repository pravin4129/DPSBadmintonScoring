import { readFileSync, writeFileSync } from 'fs';

console.log('Loading data files...');

// Load all data files
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const poolsData = JSON.parse(readFileSync('data/pools.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));

// Get event
const event = eventsData.items.find(e => e.name === 'DPS Team Event');
if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);

// Check pool completion
console.log('\nChecking pool match completion...');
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

// Calculate standings for each pool
console.log('\nCalculating pool standings...');
const eventPools = poolsData.items.filter(p => p.eventId === event.id);
const poolStandings = {};

for (const pool of eventPools) {
  const poolMatchesList = poolMatches.filter(m => m.poolId === pool.id);
  const poolEntries = entriesData.items.filter(e => e.poolId === pool.id);
  
  // Calculate wins for each entry
  const entryStats = {};
  for (const entry of poolEntries) {
    entryStats[entry.id] = { wins: 0, gamesWon: 0, gamesLost: 0, pointsFor: 0, pointsAgainst: 0 };
  }
  
  for (const match of poolMatchesList) {
    if (match.state !== 'Completed' && match.state !== 'Confirmed') continue;
    
    const entryAId = match.sideA.entryId || match.entryAId;
    const entryBId = match.sideB.entryId || match.entryBId;
    
    if (match.winner === 'A' && entryAId) {
      entryStats[entryAId].wins++;
    } else if (match.winner === 'B' && entryBId) {
      entryStats[entryBId].wins++;
    }
    
    if (match.result && match.result.games) {
      for (const [scoreA, scoreB] of match.result.games) {
        if (entryAId) {
          entryStats[entryAId].gamesWon += scoreA;
          entryStats[entryAId].gamesLost += scoreB;
          entryStats[entryAId].pointsFor += scoreA;
          entryStats[entryAId].pointsAgainst += scoreB;
        }
        if (entryBId) {
          entryStats[entryBId].gamesWon += scoreB;
          entryStats[entryBId].gamesLost += scoreA;
          entryStats[entryBId].pointsFor += scoreB;
          entryStats[entryBId].pointsAgainst += scoreA;
        }
      }
    }
  }
  
  // Sort entries by wins, then point difference
  const sortedEntries = poolEntries
    .map(e => ({ ...e, ...entryStats[e.id] }))
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      const diffA = a.pointsFor - a.pointsAgainst;
      const diffB = b.pointsFor - b.pointsAgainst;
      return diffB - diffA;
    });
  
  poolStandings[pool.id] = sortedEntries;
  console.log(`  ${pool.name}: ${sortedEntries.map(e => `${e.name} (${e.wins}W)`).join(', ')}`);
}

// Generate knockout bracket (QF, SF, F)
console.log('\nGenerating knockout bracket...');

// Get top 2 from each pool
const qualifiers = [];
for (const pool of eventPools) {
  const standings = poolStandings[pool.id];
  if (standings && standings.length >= 2) {
    qualifiers.push({ entryId: standings[0].id, poolId: pool.id, rank: 1 });
    qualifiers.push({ entryId: standings[1].id, poolId: pool.id, rank: 2 });
  }
}

console.log(`Qualifiers: ${qualifiers.length}`);
qualifiers.forEach(q => {
  const entry = entriesData.items.find(e => e.id === q.entryId);
  const pool = poolsData.items.find(p => p.id === q.poolId);
  console.log(`  ${pool.name} #${q.rank}: ${entry.name}`);
});

if (qualifiers.length < 4) {
  console.error('Not enough qualifiers for knockout (need at least 4)');
  process.exit(1);
}

// Create knockout matches based on Excel sheet structure
// QF1: Pool A winner vs Pool B runner-up
// QF2: Pool B winner vs Pool C runner-up
// QF3: Pool C winner vs Pool A runner-up
// QF4: Best remaining (most wins, then point diff)

const poolA = eventPools.find(p => p.name === 'Pool A');
const poolB = eventPools.find(p => p.name === 'Pool B');
const poolC = eventPools.find(p => p.name === 'Pool C');

if (!poolA || !poolB || !poolC) {
  console.error('Pools A, B, and C not found');
  process.exit(1);
}

const standingsA = poolStandings[poolA.id];
const standingsB = poolStandings[poolB.id];
const standingsC = poolStandings[poolC.id];

if (!standingsA || !standingsB || !standingsC) {
  console.error('Standings not calculated for all pools');
  process.exit(1);
}

// QF1: A1 vs B2
const qf1 = createKnockoutMatch(event, 'QF', 1, standingsA[0], standingsB[1]);
// QF2: B1 vs C2
const qf2 = createKnockoutMatch(event, 'QF', 2, standingsB[0], standingsC[1]);
// QF3: C1 vs A2
const qf3 = createKnockoutMatch(event, 'QF', 3, standingsC[0], standingsA[1]);

// QF4: Best remaining (not used in QF1-3)
const usedEntries = [standingsA[0].id, standingsB[1].id, standingsB[0].id, standingsC[1].id, standingsC[0].id, standingsA[1].id];
const remaining = qualifiers.filter(q => !usedEntries.includes(q.entryId));
// Sort by wins, then point difference
remaining.sort((a, b) => {
  const statA = poolStandings[a.poolId].find(e => e.id === a.entryId);
  const statB = poolStandings[b.poolId].find(e => e.id === b.entryId);
  if (!statA || !statB) return 0;
  if (statB.wins !== statA.wins) return statB.wins - statA.wins;
  const diffA = statA.pointsFor - statA.pointsAgainst;
  const diffB = statB.pointsFor - statB.pointsAgainst;
  return diffB - diffA;
});

const qf4 = remaining.length >= 1 
  ? createKnockoutMatch(event, 'QF', 4, remaining[0], null)
  : null;

// SF1: Winner QF1 vs Winner QF3
const sf1 = createKnockoutMatch(event, 'SF', 1, null, null, qf1, qf3);
// SF2: Winner QF2 vs Winner QF4
const sf2 = createKnockoutMatch(event, 'SF', 2, null, null, qf2, qf4);

// Final: Winner SF1 vs Winner SF2
const final = createKnockoutMatch(event, 'F', 1, null, null, sf1, sf2);

// Add all matches
const knockoutMatches = [qf1, qf2, qf3, qf4, sf1, sf2, final].filter(m => m !== null);

// Calculate next match ID
const maxId = Math.max(...matchesData.items.map(m => parseInt(m.id.replace('M-', '')) || 0));
let nextId = maxId + 1;

for (const match of knockoutMatches) {
  match.id = `M-${String(nextId++).padStart(4, '0')}`;
  matchesData.items.push(match);
}

// Update event
event.bracketPublished = true;

// Write updated data files
console.log('\nWriting updated data files...');
writeFileSync('data/matches.json', JSON.stringify(matchesData, null, 2));
writeFileSync('data/events.json', JSON.stringify(eventsData, null, 2));
console.log('  ✓ matches.json updated');
console.log('  ✓ events.json updated');

console.log(`\n========================================`);
console.log(`Knockout matches created: ${knockoutMatches.length}`);
console.log(`========================================`);

console.log('\nKnockout fixtures:');
knockoutMatches.forEach(m => {
  const nameA = m.sideA.entryId ? entriesData.items.find(e => e.id === m.sideA.entryId)?.name : m.phA;
  const nameB = m.sideB.entryId ? entriesData.items.find(e => e.id === m.sideB.entryId)?.name : m.phB;
  console.log(`  ${m.label}: ${nameA || 'TBD'} vs ${nameB || 'TBD'}`);
});

console.log('\n✓ Knockout bracket generated!');
console.log('Restart the server to see the changes.');

function createKnockoutMatch(event, stage, index, entryA, entryB, feedA, feedB) {
  const match = {
    id: `M-${String(matchesData.items.length + 1).padStart(4, '0')}`,
    eventId: event.id,
    poolId: null,
    tieId: null,
    stage: stage,
    label: `${stage}${index}`,
    round: 1,
    slot: null,
    sideA: {
      entryId: entryA?.id || null,
      playerIds: entryA?.playerIds || [],
      placeholder: entryA ? null : feedA ? `Winner of ${feedA.label}` : 'TBD'
    },
    sideB: {
      entryId: entryB?.id || null,
      playerIds: entryB?.playerIds || [],
      placeholder: entryB ? null : feedB ? `Winner of ${feedB.label}` : 'TBD'
    },
    court: null,
    time: null,
    refereeId: null,
    scorerId: null,
    scorerName: null,
    ruleSetId: event.ruleSetId,
    state: 'Ready',
    live: null,
    result: null,
    winner: null,
    incidents: []
  };
  
  // Set up feeds for placeholder matches
  if (feedA) {
    match.phA = `Winner of ${feedA.label}`;
  }
  if (feedB) {
    match.phB = `Winner of ${feedB.label}`;
  }
  
  return match;
}
