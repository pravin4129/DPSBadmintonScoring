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

// Read the new JSON file with DOB data
const jsonPath = 'C:\\Users\\Pravin_Kumar6\\OneDrive - Dell Technologies\\Desktop\\New Text Document (2).txt';
const jsonData = JSON.parse(readFileSync(jsonPath, 'utf8'));

// Get players from the top-level players array
const sourcePlayers = jsonData.players;

console.log(`Found ${sourcePlayers.length} players in source data`);
console.log(`Players with DOB: ${sourcePlayers.filter(p => p.dob).length}`);

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Fetch existing players from database
console.log('Fetching existing players from database...');
const adminData = await api('GET', '/admin', null, token);
const existingPlayers = adminData.players;

console.log(`Found ${existingPlayers.length} players in database`);

// Map gender to category
const genderToCategory = {
  'Man': 'Men',
  'Woman': 'Women',
  'Boy': 'Boys',
  'Girl': 'Girls'
};

// Convert DOB from MM/DD/YYYY to YYYY-MM-DD
const convertDob = (dob) => {
  if (!dob) return '';
  const parts = dob.split('/');
  if (parts.length !== 3) return '';
  const [month, day, year] = parts;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};

// Create a map of source players by normalized name
const sourcePlayerMap = new Map();
for (const p of sourcePlayers) {
  const normalizedName = p.name.toLowerCase().trim().replace(/\s+/g, ' ');
  sourcePlayerMap.set(normalizedName, p);
}

// Build import rows to update players
const importRows = [];
let notFound = 0;
let noDob = 0;
let alreadyHasData = 0;

console.log('\nBuilding import rows with category and DOB...');

for (const existing of existingPlayers) {
  const normalizedName = existing.name.toLowerCase().trim().replace(/\s+/g, ' ');
  const sourcePlayer = sourcePlayerMap.get(normalizedName);

  if (!sourcePlayer) {
    notFound++;
    console.log(`  Not found in source: ${existing.name}`);
    continue;
  }

  // Check if player already has all the data we're updating
  if (existing.category && existing.date_of_birth && existing.flat) {
    alreadyHasData++;
    continue;
  }

  const category = genderToCategory[sourcePlayer.gender] || sourcePlayer.gender;
  const dob = convertDob(sourcePlayer.dob) || '';

  if (!sourcePlayer.dob) {
    noDob++;
    console.log(`  No DOB for: ${existing.name}`);
  }

  // Build import row - use existing player_id to trigger update
  importRows.push({
    player_id: existing.id,
    name: existing.name,
    gender: existing.gender,
    category: category,
    date_of_birth: dob,
    flat: sourcePlayer.flat || existing.flat || '',
    phone: existing.phone || sourcePlayer.mobile || '',
    email: existing.email || '',
    club: existing.club || 'DPS'
  });
}

console.log(`\nPrepared ${importRows.length} rows for import`);

// Import the rows
console.log('\nImporting updates...');
const playerImport = await api('POST', '/players/import', { rows: importRows, commit: true }, token);
console.log(`Import result: ${playerImport.valid} valid, ${playerImport.errors} errors`);

// Show details
for (const row of playerImport.rows) {
  if (row.status === 'update') {
    console.log(`  Updated: ${row.data.name} - Category: ${row.data.category}, DOB: ${row.data.dob || 'N/A'}`);
  } else if (row.status === 'error') {
    console.log(`  Error: ${row.data.name} - ${row.errors.join(', ')}`);
  }
}

console.log('\nSummary:');
console.log(`  Total players in database: ${existingPlayers.length}`);
console.log(`  Rows prepared for import: ${importRows.length}`);
console.log(`  Not found in source: ${notFound}`);
console.log(`  No DOB in source: ${noDob}`);
console.log(`  Already has data: ${alreadyHasData}`);
console.log(`  Import valid: ${playerImport.valid}`);
console.log(`  Import errors: ${playerImport.errors}`);

console.log('\nDone!');
