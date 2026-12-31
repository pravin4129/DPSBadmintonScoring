import { readFileSync } from 'fs';

const BASE = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}/api`;
const PASSWORD = process.env.ADMIN_PASSWORD || process.env.DEFAULT_PASSWORD || '123456';
const DRY_RUN = process.argv.includes('--dry-run');
const AGE_CUTOFF = '2027-01-01';

async function api(method, path, body, token) {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function ageOn(dob, cutoff) {
  const d = new Date(dob), c = new Date(cutoff);
  let a = c.getFullYear() - d.getFullYear();
  const m = c.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && c.getDate() < d.getDate())) a--;
  return a;
}

function getCategory(age) {
  if (age <= 8) return 'Under 8';
  if (age > 8 && age <= 12) return 'Under 12';
  if (age > 12 && age <= 16) return 'Under 16';
  return null;
}

const { token } = await api('POST', '/login', { username: 'admin', password: PASSWORD });
const { players } = await api('GET', '/admin', null, token);
const { events } = await api('GET', '/public', null, token);

const kids = players.filter((p) => p.dob && /boy|girl/i.test(p.category || ''));
console.log(`Found ${kids.length} players with DOB (Boys/Girls)`);

const byCategory = { M: {}, F: {} };
for (const p of kids) {
  const age = ageOn(p.dob, AGE_CUTOFF);
  const cat = getCategory(age);
  if (!cat) continue;
  const key = `${cat} ${p.gender === 'M' ? 'Boys' : 'Girls'}`;
  if (!byCategory[p.gender][cat]) byCategory[p.gender][cat] = [];
  byCategory[p.gender][cat].push({ ...p, age });
}

for (const [gender, cats] of Object.entries(byCategory)) {
  for (const [cat, list] of Object.entries(cats)) {
    console.log(`  ${cat} ${gender === 'M' ? 'Boys' : 'Girls'}: ${list.length} players`);
  }
}

const eventMap = new Map(events.map((e) => [e.name, e]));
const toCreate = [];
for (const [gender, cats] of Object.entries(byCategory)) {
  for (const [cat, list] of Object.entries(cats)) {
    const name = `${cat} ${gender === 'M' ? 'Boys' : 'Girls'}`;
    if (!eventMap.has(name)) {
      toCreate.push({ name, type: 'singles', gender: gender === 'M' ? 'male' : 'female', minAge: cat === 'Under 8' ? 0 : cat === 'Under 12' ? 9 : 13, maxAge: cat === 'Under 8' ? 8 : cat === 'Under 12' ? 12 : 16, ageCutoff: AGE_CUTOFF });
    }
  }
}

// Update existing Under 8 events to include age 8
for (const ev of events) {
  if (ev.name.startsWith('Under 8') && ev.maxAge === 7) {
    if (!DRY_RUN) {
      await api('PATCH', `/events/${ev.id}`, { maxAge: 8 }, token);
      console.log(`  Updated ${ev.name} maxAge to 8`);
    } else {
      console.log(`  (Would update ${ev.name} maxAge to 8)`);
    }
  }
}

if (toCreate.length) {
  console.log(`\nEvents to create: ${toCreate.map((e) => e.name).join(', ')}`);
  if (!DRY_RUN) {
    for (const ev of toCreate) {
      const created = await api('POST', '/events', ev, token);
      eventMap.set(created.name, created);
      console.log(`  Created ${created.name} (${created.id})`);
    }
  } else {
    console.log('  (Dry run, not created)');
  }
} else {
  console.log('\nAll events already exist');
}

const entriesByEvent = {};
const entries = await api('GET', '/admin', null, token).then((d) => d.entries);
for (const e of entries) {
  if (!entriesByEvent[e.eventId]) entriesByEvent[e.eventId] = [];
  entriesByEvent[e.eventId].push(e);
}

const toAdd = [];
for (const [gender, cats] of Object.entries(byCategory)) {
  for (const [cat, list] of Object.entries(cats)) {
    const name = `${cat} ${gender === 'M' ? 'Boys' : 'Girls'}`;
    const ev = eventMap.get(name);
    if (!ev) continue;
    const existing = new Set(entriesByEvent[ev.id]?.map((e) => e.playerIds).flat());
    for (const p of list) {
      if (!existing.has(p.id)) toAdd.push({ event: ev, player: p });
    }
  }
}

if (toAdd.length) {
  console.log(`\nEntries to add: ${toAdd.length}`);
  for (const { event, player } of toAdd) {
    console.log(`  ${event.name}: ${player.name} (age ${player.age})`);
  }
  if (!DRY_RUN) {
    for (const { event, player } of toAdd) {
      const result = await api('POST', `/events/${event.id}/entries/import`, { commit: true, rows: [{ player_id: player.id }] }, token);
      if (result.errors) console.log(`  Error adding ${player.name}: ${result.errors}`);
    }
    console.log(`\nAdded ${toAdd.length} entries`);
  } else {
    console.log('  (Dry run, not added)');
  }
} else {
  console.log('\nAll players already entered in their events');
}
