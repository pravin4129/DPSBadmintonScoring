import { readFileSync, writeFileSync } from 'fs';

console.log('Loading data files...');

// Load all data files
const eventsData = JSON.parse(readFileSync('data/events.json', 'utf8'));
const tiesData = JSON.parse(readFileSync('data/ties.json', 'utf8'));
const poolsData = JSON.parse(readFileSync('data/pools.json', 'utf8'));
const entriesData = JSON.parse(readFileSync('data/entries.json', 'utf8'));
const matchesData = JSON.parse(readFileSync('data/matches.json', 'utf8'));

// Get event
const event = eventsData.items.find(e => e.name === 'DPS Team Event');

if (!event) {
  console.error('DPS Team Event not found');
  process.exit(1);
}

console.log(`Found event: ${event.id} - ${event.name}`);
console.log(`Event type: ${event.type}`);

// Check pool completion
console.log('\nChecking pool match completion...');
const poolTies = tiesData.items.filter(t => t.eventId === event.id && t.stage === 'POOL');
const completedPoolTies = poolTies.filter(t => t.state === 'Completed');
const pendingPoolTies = poolTies.filter(t => t.state !== 'Completed' && t.state !== 'Not played');

console.log(`  Total pool ties: ${poolTies.length}`);
console.log(`  Completed: ${completedPoolTies.length}`);
console.log(`  Pending: ${pendingPoolTies.length}`);

if (pendingPoolTies.length > 0) {
  console.error('\nERROR: Cannot generate knockout bracket until all pool ties are completed.');
  console.log('Pending ties:');
  for (const tie of pendingPoolTies) {
    console.log(`  - ${tie.label}: ${tie.state}`);
  }
  process.exit(1);
}

// Calculate standings for each pool
console.log('\nCalculating pool standings...');
const eventPools = poolsData.items.filter(p => p.eventId === event.id);
const poolStandings = {};

for (const pool of eventPools) {
  const poolTiesList = poolTies.filter(t => t.poolId === pool.id);
  const poolEntries = entriesData.items.filter(e => e.poolId === pool.id);
  
  // Calculate wins for each entry
  const entryStats = {};
  for (const entry of poolEntries) {
    entryStats[entry.id] = { wins: 0, gamesWon: 0, gamesLost: 0, pointsFor: 0, pointsAgainst: 0 };
  }
  
  for (const tie of poolTiesList) {
    if (tie.state !== 'Completed') continue;
    
    const entryAId = tie.entryAId;
    const entryBId = tie.entryBId;
    
    if (tie.winner === 'A' && entryAId) {
      entryStats[entryAId].wins++;
    } else if (tie.winner === 'B' && entryBId) {
      entryStats[entryBId].wins++;
    }
    
    if (tie.score) {
      entryStats[entryAId].gamesWon += tie.score.A;
      entryStats[entryAId].gamesLost += tie.score.B;
      entryStats[entryAId].pointsFor += tie.score.A;
      entryStats[entryAId].pointsAgainst += tie.score.B;
      
      entryStats[entryBId].gamesWon += tie.score.B;
      entryStats[entryBId].gamesLost += tie.score.A;
      entryStats[entryBId].pointsFor += tie.score.B;
      entryStats[entryBId].pointsAgainst += tie.score.A;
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

// Generate knockout bracket (QF, SF, F) as ties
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

// Create knockout ties based on Excel sheet structure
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
const qf1 = createKnockoutTie(event, 'QF', 1, standingsA[0], standingsB[1]);
// QF2: B1 vs C2
const qf2 = createKnockoutTie(event, 'QF', 2, standingsB[0], standingsC[1]);
// QF3: C1 vs A2
const qf3 = createKnockoutTie(event, 'QF', 3, standingsC[0], standingsA[1]);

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
  ? createKnockoutTie(event, 'QF', 4, remaining[0], null)
  : null;

// SF1: Winner QF1 vs Winner QF3
const sf1 = createKnockoutTie(event, 'SF', 1, null, null, qf1, qf3);
// SF2: Winner QF2 vs Best QF loser (will be set after QF completes)
const sf2 = createKnockoutTie(event, 'SF', 2, null, null, qf2, null);

// Final: Winner SF1 vs Winner SF2
const final = createKnockoutTie(event, 'F', 1, null, null, sf1, sf2);

// Add all ties
const knockoutTies = [qf1, qf2, qf3, qf4, sf1, sf2, final].filter(t => t !== null);

// Calculate next tie ID
const maxTieId = Math.max(...tiesData.items.map(t => parseInt(t.id.replace('T-', '')) || 0));
let nextTieId = maxTieId + 1;

// Calculate next match ID
const maxMatchId = Math.max(...matchesData.items.map(m => parseInt(m.id.replace('M-', '')) || 0));
let nextMatchId = maxMatchId + 1;

// Check which ties already exist
const existingKnockoutTies = tiesData.items.filter(t => t.eventId === event.id && t.stage !== 'POOL');
const existingLabels = new Set(existingKnockoutTies.map(t => t.label));

// Map to store tie objects with their labels
const tieMap = {};

for (const tie of knockoutTies) {
  let isNewTie = false;
  
  // Skip if tie already exists
  if (existingLabels.has(tie.label)) {
    // Use existing tie
    const existingTie = existingKnockoutTies.find(t => t.label === tie.label);
    tie.id = existingTie.id;
    // Copy properties from existing tie
    Object.assign(tie, existingTie);
    // Store the actual existing tie in the map
    tieMap[tie.label] = existingTie;
  } else {
    isNewTie = true;
    tie.id = `T-${String(nextTieId++).padStart(4, '0')}`;
    tiesData.items.push(tie);
    // Store in map for setting feeds later
    tieMap[tie.label] = tie;
  }
  
  // Clear existing feeds to avoid conflicts
  delete tie.feeds;
  
  // Create match slots for this tie (only if they don't already exist)
  const existingMatches = matchesData.items.filter(m => m.tieId === tie.id);
  const existingSlots = new Set(existingMatches.map(m => m.slot));
  
  for (const slot of event.template) {
    if (existingSlots.has(slot.id)) continue; // Skip if slot already exists
    
    const match = {
      id: `M-${String(nextMatchId++).padStart(4, '0')}`,
      eventId: event.id,
      poolId: null,
      tieId: tie.id,
      stage: tie.stage,
      label: `${tie.label} ${slot.id}`,
      round: tie.round,
      slot: slot.id,
      sideA: {
        entryId: tie.entryAId,
        playerIds: [],
        placeholder: null
      },
      sideB: {
        entryId: tie.entryBId,
        playerIds: [],
        placeholder: null
      },
      court: null,
      time: null,
      refereeId: null,
      scorerId: null,
      scorerName: null,
      ruleSetId: event.ruleSetId,
      state: 'Scheduled',
      live: null,
      result: null,
      winner: null,
      incidents: []
    };
    matchesData.items.push(match);
  }
}

// Add feed information for automatic advancement
// QF1 winner goes to SF1 side A
if (qf1 && sf1) {
  const tieInDb = tiesData.items.find(t => t.id === tieMap['QF1'].id);
  if (tieInDb) {
    tieInDb.feeds = { kind: 'tie', id: tieMap['SF1'].id, side: 'A' };
  }
}
// QF2 winner goes to SF2 side A
if (qf2 && sf2) {
  const tieInDb = tiesData.items.find(t => t.id === tieMap['QF2'].id);
  if (tieInDb) {
    tieInDb.feeds = { kind: 'tie', id: tieMap['SF2'].id, side: 'A' };
  }
}
// QF3 winner goes to SF1 side B
if (qf3 && sf1) {
  const tieInDb = tiesData.items.find(t => t.id === tieMap['QF3'].id);
  if (tieInDb) {
    tieInDb.feeds = { kind: 'tie', id: tieMap['SF1'].id, side: 'B' };
  }
}
// QF4 is not used for SF2 side B anymore (best QF loser logic instead)
// QF4 winner does not advance

// Add feed information to SF ties so they advance to Final
// SF1 winner goes to Final side A
if (sf1 && final) {
  const tieInDb = tiesData.items.find(t => t.id === tieMap['SF1'].id);
  if (tieInDb) {
    tieInDb.feeds = { kind: 'tie', id: tieMap['F1'].id, side: 'A' };
  }
}
// SF2 winner goes to Final side B
if (sf2 && final) {
  const tieInDb = tiesData.items.find(t => t.id === tieMap['SF2'].id);
  if (tieInDb) {
    tieInDb.feeds = { kind: 'tie', id: tieMap['F1'].id, side: 'B' };
  }
}

// Update event
event.bracketPublished = true;

// Write updated data files
console.log('\nWriting updated data files...');
writeFileSync('data/ties.json', JSON.stringify(tiesData, null, 2));
writeFileSync('data/matches.json', JSON.stringify(matchesData, null, 2));
writeFileSync('data/events.json', JSON.stringify(eventsData, null, 2));
console.log('  ✓ ties.json updated');
console.log('  ✓ matches.json updated');
console.log('  ✓ events.json updated');

console.log(`\n========================================`);
console.log(`Knockout ties created: ${knockoutTies.length}`);
console.log(`========================================`);

console.log('\nKnockout fixtures:');
knockoutTies.forEach(t => {
  const nameA = t.entryAId ? entriesData.items.find(e => e.id === t.entryAId)?.name : t.phA;
  const nameB = t.entryBId ? entriesData.items.find(e => e.id === t.entryBId)?.name : t.phB;
  console.log(`  ${t.label}: ${nameA || 'TBD'} vs ${nameB || 'TBD'}`);
});

console.log('\n✓ Knockout bracket generated!');
console.log('Restart the server to see the changes.');

function createKnockoutTie(event, stage, index, entryA, entryB, feedA, feedB) {
  const tie = {
    id: null, // Will be set later
    eventId: event.id,
    poolId: null,
    stage: stage,
    label: `${stage}${index}`,
    round: 1,
    entryAId: entryA?.id || null,
    entryBId: entryB?.id || null,
    phA: entryA ? null : feedA ? `Winner of ${feedA.label}` : 'TBD',
    phB: entryB ? null : feedB ? `Winner of ${feedB.label}` : 'TBD',
    court: null,
    time: null,
    refereeId: null,
    state: 'Scheduled',
    winner: null,
    score: { A: 0, B: 0 },
    lineupSubmitted: {},
    unlocked: {},
    needsDecision: false
  };
  
  return tie;
}
