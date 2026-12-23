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

// Add missing player
console.log('Adding Hitesh Modi...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

const playerImport = await api('POST', '/players/import', {
  rows: [{
    player_id: 'P080',
    name: 'Hitesh Modi',
    gender: 'M',
    date_of_birth: '',
    phone: '',
    email: '',
    club: 'DPS'
  }],
  commit: true
}, token);

console.log(`Player import: ${playerImport.valid} valid, ${playerImport.errors} errors`);

// Update Rally Rulers team
console.log('\nUpdating Rally Rulers to include Hitesh Modi...');
const adminData = await api('GET', '/admin', null, token);
const rallyRulers = adminData.teams.find(t => t.name === 'Rally Rulers');

if (rallyRulers) {
  const playerIds = [...rallyRulers.playerIds, 'P080'];
  await api('PATCH', `/teams/${rallyRulers.id}`, {
    playerIds,
    captainId: rallyRulers.captainId
  }, token);
  console.log(`Updated Rally Rulers to ${playerIds.length} players`);
} else {
  console.log('Rally Rulers team not found');
}

console.log('\nDone!');
