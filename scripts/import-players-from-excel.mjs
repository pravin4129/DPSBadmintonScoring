import { readFileSync } from 'fs';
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

// Read Excel file
const excelPath = 'C:\\Users\\Pravin_Kumar6\\Downloads\\DPS-All-Players-2026-12-21.xlsx';
const workbook = XLSX.readFile(excelPath);
const sheetName = workbook.SheetNames[0];
const worksheet = workbook.Sheets[sheetName];
const data = XLSX.utils.sheet_to_json(worksheet);

console.log(`Found ${data.length} rows in Excel file`);

// Login
console.log('Logging in as admin...');
const login = await api('POST', '/login', { username: 'admin', password: 'admin123' });
const token = login.token;

// Get existing players
console.log('Fetching existing players...');
const adminData = await api('GET', '/admin', null, token);
const existingPlayers = new Set(adminData.players.map(p => p.name.toLowerCase()));

console.log(`Found ${existingPlayers.size} existing players`);

// Find and add missing players
const missingPlayers = [];
for (const row of data) {
  const name = row['Name'];
  if (!name) continue;
  
  const normalizedName = name.toLowerCase().trim();
  
  if (!existingPlayers.has(normalizedName)) {
    missingPlayers.push({
      player_id: `P${String(missingPlayers.length + 80).padStart(3, '0')}`,
      name: name.trim(),
      gender: (row['Category'] || '').toLowerCase().includes('w') || (row['Category'] || '').toLowerCase().includes('f') || (row['Category'] || '').toLowerCase().includes('girl') || (row['Category'] || '').toLowerCase().includes('woman') ? 'F' : 'M',
      date_of_birth: '',
      phone: '',
      email: '',
      club: 'DPS'
    });
  }
}

console.log(`Found ${missingPlayers.length} missing players`);

if (missingPlayers.length === 0) {
  console.log('No missing players to add');
  process.exit(0);
}

// Import missing players
console.log('Importing missing players...');
const playerImport = await api('POST', '/players/import', {
  rows: missingPlayers,
  commit: true
}, token);

console.log(`Player import: ${playerImport.valid} valid, ${playerImport.errors} errors`);

if (playerImport.errors > 0) {
  console.log('Errors:');
  playerImport.rows.forEach((r, i) => {
    if (r.errors.length) {
      console.log(`  Row ${i + 1}: ${missingPlayers[i].name} - ${r.errors.join(', ')}`);
    }
  });
}

console.log('\nDone!');
