import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

// Configurable reference date for age calculation (format: YYYY-MM-DD)
// Default: January 1, 2027
const REFERENCE_DATE = process.env.REFERENCE_DATE || '2027-01-01';

// Define age categories (under X means age < X)
const AGE_CATEGORIES = [
  { maxAge: 8, label: 'Under 8' },
  { maxAge: 10, label: 'Under 10' },
  { maxAge: 12, label: 'Under 12' },
  { maxAge: 14, label: 'Under 14' },
  { maxAge: 16, label: 'Under 16' },
  { maxAge: 18, label: 'Under 18' },
];

function calculateAge(dob) {
  if (!dob) return null;
  const birthDate = new Date(dob);
  const referenceDate = new Date(REFERENCE_DATE);
  
  let age = referenceDate.getFullYear() - birthDate.getFullYear();
  const monthDiff = referenceDate.getMonth() - birthDate.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && referenceDate.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
}

function getCategory(age, gender) {
  if (!age) return gender === 'M' ? 'Men' : 'Women';
  
  for (const cat of AGE_CATEGORIES) {
    if (age < cat.maxAge) {
      return `${cat.label} ${gender === 'M' ? 'Boys' : 'Girls'}`;
    }
  }
  
  return gender === 'M' ? 'Men' : 'Women';
}

// Load players
const playersFile = path.join(DATA_DIR, 'players.json');
const playersData = JSON.parse(fs.readFileSync(playersFile, 'utf8'));

console.log(`Reference date for age calculation: ${REFERENCE_DATE}`);
console.log(`Total players: ${playersData.items.length}`);

let updated = 0;
let noDob = 0;

playersData.items.forEach(player => {
  const age = calculateAge(player.dob);
  const oldCategory = player.category;
  const newCategory = getCategory(age, player.gender);
  
  if (oldCategory !== newCategory) {
    player.category = newCategory;
    updated++;
    console.log(`Updated: ${player.name} | Age: ${age || 'N/A'} | ${oldCategory} → ${newCategory}`);
  }
  
  if (!player.dob) {
    noDob++;
  }
});

// Save updated players
fs.writeFileSync(playersFile, JSON.stringify(playersData, null, 2));

console.log(`\nSummary:`);
console.log(`- Updated: ${updated} players`);
console.log(`- No DOB: ${noDob} players (kept as Men/Women)`);
console.log(`- Total: ${playersData.items.length} players`);
