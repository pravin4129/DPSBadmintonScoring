import XLSX from 'xlsx';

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

// Read Excel file with all players
const excelPath = 'C:\\Users\\Pravin_Kumar6\\Downloads\\DPS-All-Players-2026-12-21.xlsx';
const workbook = XLSX.readFile(excelPath);
const sheetName = workbook.SheetNames[0];
const worksheet = workbook.Sheets[sheetName];
const excelData = XLSX.utils.sheet_to_json(worksheet);

console.log(`Found ${excelData.length} players in Excel file`);

// Team rosters from PDF
const teamRosters = [
  {
    name: 'Agni Aces',
    captain: 'Harshit Srivastava',
    players: ['Harshit Srivastava', 'Gaurav Bhatt', 'Ashwini', 'Sai Chandradhar B', 'Kuldeep Sharma', 'Tanvi Yasmin', 'Prashant Rathi']
  },
  {
    name: 'Court Crushers',
    captain: 'Manish Raj',
    players: ['Manish Raj', 'Rashmi Prasad', 'Praveen', 'Suraj Dsouza', 'Vishwa', 'Aditya Acharya', 'Anant Kumar']
  },
  {
    name: 'Net Ninjas',
    captain: 'Daksh Goyal',
    players: ['Daksh Goyal', 'Sunil HC', 'Roshal Barot', 'Aryan Vinju', 'Vandana Gupta', 'Roopa Hegde', 'Nagraj B']
  },
  {
    name: 'Rally Rulers',
    captain: 'Jahnavi Penumetsa',
    players: ['Jahnavi Penumetsa', 'Hitesh Modi', 'Ravi Kant Kumar', 'Amarendra', 'Ranjana singh', 'Abhishek Srivastava', 'Anand Hegde']
  },
  {
    name: 'Podium Predators',
    captain: 'Bhanu anand',
    players: ['Bhanu anand', 'Rohit', 'Sidharth Krishna', 'Vishal Gupta', 'Sweety Sinha', 'Kiran Kumari', 'Shashi Kumar']
  },
  {
    name: 'Dropshot Dynamos',
    captain: 'Aman Raj',
    players: ['Aman Raj', 'Pravin Kumar', 'Dayaa', 'Romi adarsh', 'Vivek Pandey', 'Fathima Zohra', 'Anurag mittal']
  },
  {
    name: 'Garuda Smashers',
    captain: 'Sudheer Shetty',
    players: ['Sudheer Shetty', 'Kankona', 'Shreyas', 'Vishnu Sai S', 'Bibhu', 'Vandana G', 'RaviTeja Palabathuni']
  },
  {
    name: 'DPS Dynamites',
    captain: 'Ravi',
    players: ['Ravi', 'Shankar Tharoor', 'Rakesh Khatai', 'Sanjeeb Kumar Sahu', 'Sireesha', 'Manisha Modi', 'Rohit Singh']
  },
  {
    name: 'Birdie Bandits',
    captain: 'Ankit Pandey',
    players: ['Ankit Pandey', 'Ritika Kumari', 'Shivam Garg', 'Sumeet Kumar', 'Gowtham Alluri', 'Shikha Agarwal', 'Akhib Nayaz']
  }
];

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Import all players from Excel
console.log('\nImporting players from Excel...');
const playerRows = excelData.map((row, i) => ({
  player_id: `P${String(i + 1).padStart(3, '0')}`,
  name: row['Name'].trim(),
  gender: (row['Category'] || '').toLowerCase().includes('w') || (row['Category'] || '').toLowerCase().includes('f') || (row['Category'] || '').toLowerCase().includes('girl') || (row['Category'] || '').toLowerCase().includes('woman') ? 'F' : 'M',
  date_of_birth: '',
  phone: '',
  email: '',
  club: 'DPS'
}));

const playerImport = await api('POST', '/players/import', { rows: playerRows, commit: true }, token);
console.log(`Player import: ${playerImport.valid} valid, ${playerImport.errors} errors`);

// Get player map
console.log('\nFetching player map...');
const adminData = await api('GET', '/admin', null, token);
const playerMap = {};
for (const p of adminData.players) {
  playerMap[p.name.toLowerCase()] = p.id;
}

console.log(`Found ${Object.keys(playerMap).length} players in database`);

// Create teams
console.log('\nCreating teams...');
for (const team of teamRosters) {
  console.log(`\nCreating team: ${team.name}`);
  
  const playerIds = [];
  let captainId = null;
  
  for (const playerName of team.players) {
    const normalized = playerName.toLowerCase();
    const playerId = playerMap[normalized];
    
    if (playerId) {
      playerIds.push(playerId);
      if (playerName === team.captain) {
        captainId = playerId;
      }
    } else {
      console.log(`  Player not found: ${playerName}`);
    }
  }
  
  if (playerIds.length === 0) {
    console.log(`  Skipping: no players found`);
    continue;
  }
  
  const teamData = await api('POST', '/teams', { name: team.name, playerIds, captainId }, token);
  console.log(`  Created: ${teamData.id} (${playerIds.length} players)`);
}

// Create team event
console.log('\nCreating DPS Team Event...');
const teamEvent = await api('POST', '/events', {
  name: 'DPS Team Event',
  type: 'team',
  gender: 'open',
  squad: { men: 5, women: 2 },
  template: [
    { id: 'MS1', type: 'MS' },
    { id: 'MS2', type: 'MS' },
    { id: 'MD1', type: 'MD' },
    { id: 'WS1', type: 'WS' },
    { id: 'WD1', type: 'WD' },
    { id: 'XD1', type: 'XD' },
    { id: 'MS3', type: 'MS' }
  ],
  stopAtWin: true,
  constraints: {
    maxPerPlayer: 2,
    minPerPlayer: 0,
    maxSinglesPerPlayer: 1,
    maxPairRepeat: 1,
    backToBack: 'warn'
  }
}, token);
console.log(`Team event created: ${teamEvent.id}`);

// Create age-group events
console.log('\nCreating age-group events...');
const ageGroups = [
  { name: 'Under 8 Boys', gender: 'male', minAge: 0, maxAge: 8 },
  { name: 'Under 8 Girls', gender: 'female', minAge: 0, maxAge: 8 },
  { name: 'Under 12 Boys', gender: 'male', minAge: 0, maxAge: 12 },
  { name: 'Under 12 Girls', gender: 'female', minAge: 0, maxAge: 12 },
  { name: 'Under 16 Boys', gender: 'male', minAge: 0, maxAge: 16 },
  { name: 'Under 16 Girls', gender: 'female', minAge: 0, maxAge: 16 },
];

for (const ag of ageGroups) {
  const ev = await api('POST', '/events', {
    name: ag.name,
    type: 'singles',
    gender: ag.gender,
    minAge: ag.minAge,
    maxAge: ag.maxAge,
    qualifiersPerPool: 2
  }, token);
  console.log(`Created: ${ev.id}`);
}

console.log('\nDone!');
console.log('You can now add teams as entries to the DPS Team Event from the UI at #/admin/event/' + teamEvent.id);
