import { readFileSync } from 'fs';
import * as OCI from '../oci-storage.mjs';
import dotenv from 'dotenv';
dotenv.config();

const PLAYERS_JSON = './data/players.json';

console.log('Reading players.json...');
const playersData = JSON.parse(readFileSync(PLAYERS_JSON, 'utf8'));
console.log(`Found ${playersData.items.length} players`);

console.log('Syncing to OCI...');
await OCI.saveJson('players.json', playersData, true);
console.log('Synced successfully!');
