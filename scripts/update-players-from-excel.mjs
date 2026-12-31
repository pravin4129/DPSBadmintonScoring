import { readFileSync, writeFileSync } from 'fs';
import XLSX from 'xlsx';
import path from 'path';

// Configuration
const EXCEL_PATH = 'C:/Users/Pravin_Kumar6/Downloads/DPS-All-Players-2026-12-31.xlsx';
const PLAYERS_JSON = path.join(process.cwd(), 'data', 'players.json');
const BACKUP_DIR = path.join(process.cwd(), 'backups');

// Read Excel file
console.log('Reading Excel file...');
const workbook = XLSX.readFile(EXCEL_PATH);
const sheetName = workbook.SheetNames[0];
const worksheet = workbook.Sheets[sheetName];
const excelData = XLSX.utils.sheet_to_json(worksheet);

console.log(`Found ${excelData.length} rows in Excel file`);

// Read existing players
console.log('Reading existing players...');
const playersData = JSON.parse(readFileSync(PLAYERS_JSON, 'utf8'));
const players = playersData.items;

console.log(`Found ${players.length} existing players`);

// Create a backup
const backupPath = path.join(BACKUP_DIR, `players-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
console.log(`Creating backup at ${backupPath}...`);
writeFileSync(backupPath, JSON.stringify(playersData, null, 2));

// Map category to gender
function categoryToGender(category) {
  const cat = String(category || '').toLowerCase();
  if (cat.includes('women') || cat.includes('girl') || cat.includes('female') || cat.includes('w')) return 'F';
  if (cat.includes('men') || cat.includes('boy') || cat.includes('male') || cat.includes('m')) return 'M';
  return null;
}

// Normalize name for matching
function normalizeName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Create a map of existing players by normalized name
const playersByName = new Map();
for (const p of players) {
  const normName = normalizeName(p.name);
  playersByName.set(normName, p);
}

// Update players
let updated = 0;
let added = 0;
let notFound = [];
const updates = [];
const newPlayers = [];

// Find the next available ID
const existingIds = new Set(players.map(p => p.id));
let nextId = 1;
while (existingIds.has(String(nextId))) {
  nextId++;
}

for (const row of excelData) {
  const name = row['Name'];
  if (!name) continue;

  const normName = normalizeName(name);
  const player = playersByName.get(normName);

  if (player) {
    const category = row['Category'] || '';
    const flat = row['Flat'] || '';
    const gender = categoryToGender(category);

    const update = {
      id: player.id,
      name: name.trim(),
      category: category || null,
      flat: flat || null,
      gender: gender || player.gender // preserve existing gender if not determined
    };

    // Only update if there are changes
    if (player.name !== update.name ||
        player.category !== update.category ||
        player.flat !== update.flat ||
        (gender && player.gender !== gender)) {
      Object.assign(player, update);
      updated++;
      updates.push(update);
      console.log(`Updated: ${name} (Flat: ${flat}, Category: ${category}, Gender: ${gender})`);
    }
  } else {
    // Add new player
    const category = row['Category'] || '';
    const flat = row['Flat'] || '';
    const gender = categoryToGender(category);

    const newPlayer = {
      id: String(nextId++),
      name: name.trim(),
      category: category || null,
      flat: flat || null,
      gender: gender || null,
      phone: null,
      email: null,
      club: null,
      tournamentId: null
    };

    players.push(newPlayer);
    playersByName.set(normName, newPlayer);
    added++;
    newPlayers.push(newPlayer);
    console.log(`Added: ${name} (ID: ${newPlayer.id}, Flat: ${flat}, Category: ${category}, Gender: ${gender})`);
  }
}

// Save updated players
if (updated > 0 || added > 0) {
  console.log(`\nSaving ${updated} updated and ${added} new players...`);
  playersData.items = players;
  writeFileSync(PLAYERS_JSON, JSON.stringify(playersData, null, 2));
  console.log('Saved successfully!');
} else {
  console.log('\nNo updates needed.');
}

// Report
console.log(`\n=== Summary ===`);
console.log(`Total rows in Excel: ${excelData.length}`);
console.log(`Existing players before: ${players.length - added}`);
console.log(`Players updated: ${updated}`);
console.log(`Players added: ${added}`);
console.log(`Total players now: ${players.length}`);

if (updated > 0) {
  console.log('\nUpdated players:');
  updates.forEach(u => console.log(`  - ${u.name} (ID: ${u.id})`));
}

if (added > 0) {
  console.log('\nAdded players:');
  newPlayers.forEach(p => console.log(`  - ${p.name} (ID: ${p.id})`));
}
