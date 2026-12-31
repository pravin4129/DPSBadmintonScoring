import fs from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load data
const loadJson = (name) => JSON.parse(fs.readFileSync(join(__dirname, 'data', name + '.json'), 'utf8'));

let entries = loadJson('entries').items;
let pools = loadJson('pools').items;
let matches = loadJson('matches').items;
let ties = loadJson('ties').items;

const eventId = 'E-0001';

console.log('Unassigning teams from pools...');

// Remove poolId from all entries for this event
entries = entries.map(e => {
  if (e.eventId === eventId) {
    console.log(`  Unassigning: ${e.name}`);
    return { ...e, poolId: null };
  }
  return e;
});

// Clear entryIds from pools for this event
pools = pools.map(p => {
  if (p.eventId === eventId) {
    console.log(`  Clearing pool: ${p.name}`);
    return { ...p, entryIds: [] };
  }
  return p;
});

// Remove pool fixtures (matches and ties) for this event
const initialMatchCount = matches.filter(m => m.eventId === eventId).length;
const initialTieCount = ties.filter(t => t.eventId === eventId).length;

matches = matches.filter(m => m.eventId !== eventId);
ties = ties.filter(t => t.eventId !== eventId);

console.log(`  Removed ${initialMatchCount} matches and ${initialTieCount} ties`);

// Save data
const saveJson = (name, items) => {
  fs.writeFileSync(join(__dirname, 'data', name + '.json'), JSON.stringify({ schemaVersion: 1, items }, null, 2));
};

saveJson('entries', entries);
saveJson('pools', pools);
saveJson('matches', matches);
saveJson('ties', ties);

console.log('\n✓ All teams unassigned from pools');
console.log('  Teams are now available in "Unassigned Teams" for manual assignment');
console.log('  Pools are empty and ready for team assignment');
console.log('  Fixtures have been removed (regenerate after assigning teams)');
