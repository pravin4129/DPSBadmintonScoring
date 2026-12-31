const BASE = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}/api`;
const PASSWORD = process.env.ADMIN_PASSWORD || process.env.DEFAULT_PASSWORD || '123456';
const DRY_RUN = process.argv.includes('--dry-run');
const AGE_CUTOFF = '2027-01-01';
// Age as on AGE_CUTOFF: Under 8 = below 8, Under 12 = 8 to below 12, Under 16 = 12 to below 16
const CATEGORIES = [{ label: 'Under 8', minAge: 0, maxAge: 7 }, { label: 'Under 12', minAge: 8, maxAge: 11 }, { label: 'Under 16', minAge: 12, maxAge: 15 }];
const GENDERS = [{ code: 'M', label: 'Boys', gender: 'male' }, { code: 'F', label: 'Girls', gender: 'female' }];

async function api(method, path, body, token) {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path} failed: ${res.status} ${await res.text()}`);
  return res.json().catch(() => null);
}
const ageOn = (dob, cutoff) => { const d = new Date(dob), c = new Date(cutoff); let a = c.getFullYear() - d.getFullYear(); const m = c.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && c.getDate() < d.getDate())) a--; return a; };
const run = async (msg, fn) => { console.log(`  ${DRY_RUN ? '(dry run) ' : ''}${msg}`); if (!DRY_RUN) return fn(); };

const { token } = await api('POST', '/login', { username: 'admin', password: PASSWORD });
const { players, entries } = await api('GET', '/admin', null, token);
const { events, pools, matches } = await api('GET', '/public', null, token);
const kids = players.filter((p) => p.dob && /boy|girl/i.test(p.category || '')).map((p) => ({ ...p, age: ageOn(p.dob, AGE_CUTOFF) }));
console.log(`Players with DOB (Boys/Girls): ${kids.length}`);

for (const g of GENDERS) for (const cat of CATEGORIES) {
  const name = `${cat.label} ${g.label}`;
  const wanted = kids.filter((p) => p.gender === g.code && p.age >= cat.minAge && p.age <= cat.maxAge);
  console.log(`\n${name} (age ${cat.minAge}-${cat.maxAge}): ${wanted.length} players`);
  let ev = events.find((e) => e.name === name);
  if (!ev) ev = await run('create event', () => api('POST', '/events', { name, type: 'singles', gender: g.gender, minAge: cat.minAge, maxAge: cat.maxAge, ageCutoff: AGE_CUTOFF }, token));
  else if (ev.minAge !== cat.minAge || ev.maxAge !== cat.maxAge || ev.ageCutoff !== AGE_CUTOFF) await run(`age limits ${ev.minAge}-${ev.maxAge} -> ${cat.minAge}-${cat.maxAge}`, () => api('PATCH', `/events/${ev.id}`, { minAge: cat.minAge, maxAge: cat.maxAge, ageCutoff: AGE_CUTOFF }, token));
  if (!ev) continue;

  const evEntries = entries.filter((e) => e.eventId === ev.id);
  const wantedIds = new Set(wanted.map((p) => p.id));
  const remove = evEntries.filter((e) => !e.playerIds.every((id) => wantedIds.has(id)));
  const have = new Set(evEntries.flatMap((e) => e.playerIds));
  const add = wanted.filter((p) => !have.has(p.id));
  if (!remove.length && !add.length) { console.log('  entries already correct'); continue; }

  const evPools = pools.filter((p) => p.eventId === ev.id), hasFixtures = matches.some((m) => m.eventId === ev.id);
  if (hasFixtures) await run('delete pool fixtures (entries changing)', () => api('DELETE', `/events/${ev.id}/fixtures`, null, token));
  for (const e of remove) await run(`remove ${e.name}`, () => api('DELETE', `/entries/${e.id}`, null, token));
  for (const p of add) await run(`add ${p.name} (age ${p.age})`, async () => { const r = await api('POST', `/events/${ev.id}/entries/import`, { commit: true, rows: [{ player_id: p.id }] }, token); if (r.errors) console.log(`    error: ${r.rows[0].errors.join('; ')}`); });
  if (evPools.length) await run(`re-create ${evPools.length} pools`, () => api('POST', `/events/${ev.id}/pools`, { count: evPools.length }, token));
  if (hasFixtures) await run('regenerate pool fixtures', () => api('POST', `/events/${ev.id}/fixtures`, {}, token));
}
