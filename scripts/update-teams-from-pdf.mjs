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

// Login as admin
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;
console.log('Login successful');

// Get existing players to map names to IDs
console.log('Fetching existing players...');
const adminData = await api('GET', '/admin', null, token);
const playerMap = {};
for (const p of adminData.players) {
  playerMap[p.name.toLowerCase()] = p.id;
}

console.log(`Found ${Object.keys(playerMap).length} existing players`);

// Update each team
for (const team of teamRosters) {
  console.log(`\nUpdating team: ${team.name}`);
  
  // Find player IDs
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
  
  // Check if team exists
  const existingTeam = adminData.teams.find(t => t.name === team.name);
  
  if (existingTeam) {
    // Update existing team
    console.log(`  Updating existing team ${existingTeam.id} with ${playerIds.length} players`);
    await api('PATCH', `/teams/${existingTeam.id}`, {
      playerIds,
      captainId
    }, token);
    console.log(`  Updated: ${existingTeam.id}`);
  } else {
    // Create new team
    console.log(`  Creating new team with ${playerIds.length} players`);
    const newTeam = await api('POST', '/teams', {
      name: team.name,
      playerIds,
      captainId
    }, token);
    console.log(`  Created: ${newTeam.id}`);
  }
}

console.log('\nDone!');
console.log('\nNote: Teams have been updated in the Team Master.');
console.log('Now updating event configuration to allow 5 men + 2 women...');

// Update event to allow exactly 5 men + 2 women
const publicData = await api('GET', '/public', null, token);
const teamEvent = publicData.events.find(e => e.name === 'DPS Team Event');

if (teamEvent) {
  await api('PATCH', `/events/${teamEvent.id}`, {
    squad: { men: 5, women: 2 },
    constraints: {
      maxPerPlayer: 2,
      minPerPlayer: 0,
      maxSinglesPerPlayer: 1,
      maxPairRepeat: 1,
      backToBack: 'warn'
    }
  }, token);
  console.log('Event updated to allow 5 men + 2 women');
  console.log('You can now add teams as entries from the UI at #/admin/event/' + teamEvent.id);
} else {
  console.log('DPS Team Event not found');
}
