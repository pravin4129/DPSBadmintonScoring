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

// Read auction JSON
const auctionPath = 'C:\\Users\\Pravin_Kumar6\\Downloads\\auctions-2026-12-21.json';
const auctionData = JSON.parse(readFileSync(auctionPath, 'utf8'));

// Get players from auction state
const auctionPlayers = auctionData.auctions[0].state.players;

console.log(`Found ${auctionPlayers.length} players in auction data`);

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Map gender to category
const genderToCategory = {
  'Man': 'Men',
  'Woman': 'Women',
  'Boy': 'Boys',
  'Girl': 'Girls'
};

// Import players with category and DOB
console.log('Importing players with category and DOB...');
const playerRows = auctionPlayers.map((p, i) => ({
  player_id: `P${String(i + 1).padStart(3, '0')}`,
  name: p.name,
  gender: p.gender === 'Man' || p.gender === 'Boy' ? 'M' : 'F',
  category: genderToCategory[p.gender] || p.gender,
  date_of_birth: p.dob || '',
  phone: p.mobile || '',
  email: '',
  club: 'DPS'
}));

const playerImport = await api('POST', '/players/import', { rows: playerRows, commit: true }, token);
console.log(`Player import: ${playerImport.valid} valid, ${playerImport.errors} errors`);

// Get player map with DOB
console.log('\nFetching player map...');
const adminData = await api('GET', '/admin', null, token);
const playerMap = {};
for (const p of adminData.players) {
  playerMap[p.name.toLowerCase()] = p;
}

console.log(`Found ${Object.keys(playerMap).length} players in database`);

// Calculate age from DOB
const calculateAge = (dob) => {
  if (!dob) return null;
  const birthDate = new Date(dob);
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const monthDiff = today.getMonth() - birthDate.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
};

// Categorize players by age group
const ageGroups = {
  'Under 8 Boys': [],
  'Under 8 Girls': [],
  'Under 12 Boys': [],
  'Under 12 Girls': [],
  'Under 16 Boys': [],
  'Under 16 Girls': []
};

for (const player of adminData.players) {
  const age = calculateAge(player.dob);
  const gender = player.gender;
  const category = player.category || '';
  
  if (category === 'Boys') {
    if (age <= 8) ageGroups['Under 8 Boys'].push(player);
    else if (age <= 12) ageGroups['Under 12 Boys'].push(player);
    else if (age <= 16) ageGroups['Under 16 Boys'].push(player);
  } else if (category === 'Girls') {
    if (age <= 8) ageGroups['Under 8 Girls'].push(player);
    else if (age <= 12) ageGroups['Under 12 Girls'].push(player);
    else if (age <= 16) ageGroups['Under 16 Girls'].push(player);
  }
}

console.log('\nAge group distribution:');
for (const [group, players] of Object.entries(ageGroups)) {
  console.log(`  ${group}: ${players.length} players`);
}

// Get or create age-group events
console.log('\nGetting/Creating age-group events...');
const publicData = await api('GET', '/public', null, token);
const events = publicData.events;

const eventConfig = [
  { name: 'Under 8 Boys', gender: 'male', minAge: 0, maxAge: 8 },
  { name: 'Under 8 Girls', gender: 'female', minAge: 0, maxAge: 8 },
  { name: 'Under 12 Boys', gender: 'male', minAge: 0, maxAge: 12 },
  { name: 'Under 12 Girls', gender: 'female', minAge: 0, maxAge: 12 },
  { name: 'Under 16 Boys', gender: 'male', minAge: 0, maxAge: 16 },
  { name: 'Under 16 Girls', gender: 'female', minAge: 0, maxAge: 16 }
];

const eventMap = {};
for (const config of eventConfig) {
  let ev = events.find(e => e.name === config.name);
  if (!ev) {
    ev = await api('POST', '/events', {
      name: config.name,
      type: 'singles',
      gender: config.gender,
      minAge: config.minAge,
      maxAge: config.maxAge,
      qualifiersPerPool: 2
    }, token);
    console.log(`Created event: ${ev.id} - ${config.name}`);
  } else {
    console.log(`Found existing event: ${ev.id} - ${config.name}`);
  }
  eventMap[config.name] = ev.id;
}

// Add players to age-group events
console.log('\nAdding players to age-group events...');
for (const [groupName, players] of Object.entries(ageGroups)) {
  const eventId = eventMap[groupName];
  if (!eventId) {
    console.log(`  Event not found for ${groupName}`);
    continue;
  }
  
  if (players.length === 0) {
    console.log(`  No players for ${groupName}`);
    continue;
  }
  
  const rows = players.map(p => ({
    player_id: p.id,
    seed: ''
  }));
  
  const entryImport = await api('POST', `/events/${eventId}/entries/import`, { rows, commit: true }, token);
  console.log(`  ${groupName}: ${entryImport.valid} valid, ${entryImport.errors} errors`);
}

console.log('\nDone!');
console.log('Players imported with category and DOB.');
console.log('Players have been assigned to age-group events based on their age.');
