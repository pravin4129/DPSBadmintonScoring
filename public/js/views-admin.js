import * as E from './engine.js';
import { put, h, api, run, toast, parseCsv, download, fmtTime } from './util.js';
import { S, ix, load, entryName, sideLabel } from './store.js';

const rerender = () => window.dispatchEvent(new Event('rerender'));
const act = async (fn, msg) => { const r = await run(fn, msg); if (r) { await load(); rerender(); } return r; };
const field = (label, input) => h('label', null, label, input);
const inp = (o = {}) => h('input', o);
const opts = (list, cur) => list.map(([v, t]) => h('option', { value: v, selected: v === cur }, t));
const sel = (list, cur, o = {}) => h('select', o, opts(list, cur));
const DEFAULT_AGE_CUTOFF = '2027-01-01';
const ageOnDate = (dob, cutoff) => { const d = new Date(dob), c = new Date(cutoff); let a = c.getFullYear() - d.getFullYear(); const m = c.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && c.getDate() < d.getDate())) a--; return a; };

// Touch drag & drop (HTML5 drag events don't fire on phones): press and hold an item, then drag it
// onto any element with a data-drop attribute. A quick swipe still scrolls the page.
function touchDrag(el, onDrop) {
  let timer = null, ghost = null, over = null, sx = 0, sy = 0, dx = 0, dy = 0;
  const mark = (z) => { if (over !== z) { over?.classList.remove('drop-over'); z?.classList.add('drop-over'); over = z; } };
  const end = () => { clearTimeout(timer); timer = null; ghost?.remove(); ghost = null; el.classList.remove('dragging'); mark(null); };
  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('select, button')) return;
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    timer = setTimeout(() => {
      const r = el.getBoundingClientRect(); dx = sx - r.left; dy = sy - r.top;
      ghost = el.cloneNode(true); ghost.classList.add('drag-ghost');
      Object.assign(ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
      document.body.append(ghost); el.classList.add('dragging'); navigator.vibrate?.(15);
    }, 250);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (!ghost) { if (Math.hypot(t.clientX - sx, t.clientY - sy) > 8) clearTimeout(timer); return; }
    e.preventDefault();
    Object.assign(ghost.style, { left: t.clientX - dx + 'px', top: t.clientY - dy + 'px' });
    mark(document.elementFromPoint(t.clientX, t.clientY)?.closest('[data-drop]') || null);
    if (t.clientY < 90) scrollBy(0, -14); else if (t.clientY > innerHeight - 60) scrollBy(0, 14);
  }, { passive: false });
  el.addEventListener('touchend', () => { const z = ghost && over; end(); if (z) onDrop(z.dataset.drop); });
  el.addEventListener('touchcancel', end);
  el.addEventListener('contextmenu', (e) => { if (timer || ghost) e.preventDefault(); });
}

const TEMPLATES = {
  players: 'player_id,name,gender,category,date_of_birth,flat,phone,email,club,status,unavailability_reason\nP001,Aarav Kumar,M,Men,1995-04-12,A044,,,DPS,available,\nP002,Anaya Sharma,F,Women,1996-08-30,B026,,,DPS,available,\nP003,Riyaan Khatai,M,Under 10 Boys,2016-12-15,A001,,,DPS,available,\nP004,Tanishi Pal,F,Under 10 Girls,2016-03-20,A002,,,DPS,available,',
  singles: 'player_id,seed\nP001,1\nP002,',
  doubles: 'player1_id,player2_id,pair_name,seed\nP001,P003,Aarav & Dev,1',
  mixed: 'male_player_id,female_player_id,pair_name,seed\nP001,P002,Aarav & Anaya,1',
  team: 'team_name,player_id,role,seed\nSmashers,P001,captain,1\nSmashers,P014,player,1\nSmashers,P022,player,1',
};

function uploader(kind, url) {
  const ta = h('textarea', { rows: 5, placeholder: 'Paste CSV here or choose a file' }), out = h('div');
  const file = h('input', { type: 'file', accept: '.csv,text/csv', onchange: async (e) => { const f = e.target.files[0]; if (f) { ta.value = await f.text(); preview(); } } });
  async function preview() {
    const rows = parseCsv(ta.value); if (!rows.length) return toast('No rows found', true);
    const r = await run(() => api('POST', url, { rows, commit: false })); if (!r) return;
    const cols = Object.keys(r.rows[0]?.data || {}).filter((k) => k !== 'existing');
    out.replaceChildren(h('p', null, h('b', null, `${r.valid} valid`), ' · ', h('b', { class: r.errors ? 'err' : '' }, `${r.errors} with errors`)),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Line', 'Status', ...cols, 'Errors'].map((c) => h('th', null, c)))),
        h('tbody', null, r.rows.map((x) => h('tr', { class: x.errors.length ? '' : 'q' }, h('td', null, x.line), h('td', null, x.status), ...cols.map((c) => h('td', null, x.data[c] ?? '')), h('td', { class: 'err' }, x.errors.join('; '))))))),
      h('p', null, h('button', { class: 'btn', disabled: !r.valid, onclick: async () => { if (await act(() => api('POST', url, { rows, commit: true }), `Imported ${r.valid} valid row(s)`)) { ta.value = ''; out.replaceChildren(); } } }, `Import ${r.valid} valid row(s) only`), ' ', h('button', { class: 'btn alt', onclick: () => out.replaceChildren() }, 'Cancel')));
  }
  return h('div', null, h('div', { class: 'row' }, h('button', { class: 'btn alt sm', onclick: () => download(kind + '-template.csv', TEMPLATES[kind] + '\n') }, 'Download template'), file), ta, h('p', null, h('button', { class: 'btn', onclick: preview }, 'Preview')), out);
}

let setupTab = 'tournament';

export function setup(root) {
  const t = S.pub.tournament, A = S.admin, f = {};
  if (!A) return put(root, h('p', null, 'Loading admin data...'));
  const rsOpts = [['', 'Automatic (by match date)'], ...S.pub.ruleSets.map((r) => [r.id, r.name])];
  const tf = h('div', { class: 'card' }, h('h2', null, 'Tournament'), h('div', { class: 'form' },
    field('Name', (f.name = inp({ value: t.name }))), field('Venue', (f.venue = inp({ value: t.venue || '' }))), field('Start date', (f.startDate = inp({ type: 'date', value: t.startDate }))), field('End date', (f.endDate = inp({ type: 'date', value: t.endDate }))),
    field('Time zone', (f.timezone = inp({ value: t.timezone }))), field('Courts (comma separated)', (f.courts = inp({ value: t.courts.join(', ') }))), field('Minimum rest (min)', (f.minRest = inp({ type: 'number', value: t.minRest }))), field('Match length for clash check (min)', (f.matchMinutes = inp({ type: 'number', value: t.matchMinutes }))),
    field('Default scoring rules', (f.ruleSetId = sel(rsOpts, t.ruleSetId || ''))), h('label', { class: 'chk' }, (f.allow = inp({ type: 'checkbox', checked: !!t.allowMultiScoring })), 'Referees may score several matches at once'),
    h('button', { class: 'btn', onclick: () => act(() => api('PUT', '/api/tournament', { name: f.name.value, venue: f.venue.value, startDate: f.startDate.value, endDate: f.endDate.value, timezone: f.timezone.value, courts: f.courts.value.split(','), minRest: +f.minRest.value, matchMinutes: +f.matchMinutes.value, ruleSetId: f.ruleSetId.value, allowMultiScoring: f.allow.checked }), 'Saved') }, 'Save')),
    h('p', { class: 'mut' }, 'Automatic: BWF 3x21 until 3 Jan 2027, BWF 3x15 from 4 Jan 2027.'));

  const r = {};
  const rules = h('div', { class: 'card' }, h('h2', null, 'Scoring rules'), h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Name', 'Games', 'Points', 'Deuce', 'Cap', 'Interval at', 'Break s', 'Change ends at', ''].map((x) => h('th', null, x)))),
    h('tbody', null, S.pub.ruleSets.map((x) => h('tr', null, [x.name, x.games, x.points, x.deuce ? 'On' : 'Off', x.cap, x.intervalAt || 'Off', x.breakSec || '-', x.changeEndsAt || '-',
      x.builtin ? h('td', null, h('span', { class: 'mut' }, 'Built-in')) : h('td', null, h('button', { class: 'btn sm alt', onclick: () => {
        r.name.value = x.name; r.games.value = x.games; r.points.value = x.points; r.cap.value = x.cap; r.intervalAt.value = x.intervalAt; r.breakSec.value = x.breakSec; r.changeEndsAt.value = x.changeEndsAt; r.deuce.checked = x.deuce;
        window.scrollTo(0, document.body.scrollHeight);
      } }, 'Edit'), ' ', h('button', { class: 'btn sm red', onclick: () => confirm('Delete rule set ' + x.name + '?') && act(() => api('DELETE', '/api/rule-sets/' + x.id), 'Deleted') }, 'Delete'))
    ].map((c) => h('td', null, c)))))),
    h('h3', null, 'Add/Edit custom rule set'), h('div', { class: 'form' }, field('Name', (r.name = inp({ value: 'Custom' }))), field('Games (1, 3, 5)', (r.games = sel([[1, '1'], [3, '3'], [5, '5']], 3))), field('Points per game', (r.points = inp({ type: 'number', value: 21 }))), field('Cap', (r.cap = inp({ type: 'number', value: 30 }))),
    field('Interval at (0 = off)', (r.intervalAt = inp({ type: 'number', value: 11 }))), field('Break between games (s)', (r.breakSec = inp({ type: 'number', value: 120 }))), field('Change ends at (final game)', (r.changeEndsAt = inp({ type: 'number', value: 11 }))), h('label', { class: 'chk' }, (r.deuce = inp({ type: 'checkbox', checked: true })), 'Deuce (win by 2)'),
    h('p', null, h('button', { class: 'btn', onclick: async () => {
      const body = { name: r.name.value, games: +r.games.value, points: +r.points.value, cap: +r.cap.value, intervalAt: +r.intervalAt.value, breakSec: +r.breakSec.value, changeEndsAt: +r.changeEndsAt.value, deuce: r.deuce.checked };
      const existing = S.pub.ruleSets.find(rs => rs.name === r.name.value && !rs.builtin);
      if (existing) {
        await act(() => api('PUT', '/api/rule-sets/' + existing.id, body), 'Rule set updated');
      } else {
        await act(() => api('POST', '/api/rule-sets', body), 'Rule set added');
      }
    } }, 'Add/Update rule set'))));

  const e = {};
  const teamBox = h('div', { class: 'form', style: 'margin-top:10px;display:none' }, field('Men in squad', (e.men = inp({ type: 'number', value: 5 }))), field('Women in squad', (e.women = inp({ type: 'number', value: 2 }))),
    field('Tie slots (in order)', (e.tpl = inp({ value: E.DEFAULT_TEMPLATE.map((s) => s.id).join(', ') }))), field('Max matches / player', (e.max = inp({ type: 'number', value: 2 }))), field('Min matches / player', (e.min = inp({ type: 'number', value: 1 }))),
    field('Singles / player', (e.sing = inp({ type: 'number', value: 1 }))), field('Same pair times', (e.pair = inp({ type: 'number', value: 1 }))), field('Back-to-back', (e.b2b = sel([['warn', 'Warn'], ['block', 'Block'], ['off', 'Off']], 'warn'))),
    h('label', { class: 'chk' }, (e.stop = inp({ type: 'checkbox' })), 'Stop the tie once a team has won'));
  const isTeam = () => e.type.value === 'team';
  const evForm = h('div', { class: 'card' }, h('h2', null, 'Events'),
    h('div', { class: 'grid' }, S.pub.events.map((x) => {
      const started = S.pub.matches.some((m) => m.eventId === x.id && ['In progress', 'Suspended', 'Completed', 'Confirmed'].includes(m.state));
      return h('div', { class: 'card ev-card' },
        h('a', { class: 'ev-link', href: '#/admin/event/' + x.id }, h('b', null, x.name), h('div', { class: 'mut' }, `${x.type} · ${x.status}`)),
        started ? h('div', { class: 'ev-actions' }, h('button', { class: 'btn-reset', title: 'Erase all results and return every match to its start state', onclick: () => confirm(`Reset ALL matches of "${x.name}"?

Pool matches go back to the start state, all scores/results are erased, and the knockout bracket (and team line-ups) are removed.`) && act(() => api('POST', `/api/events/${x.id}/reset-matches`), `${x.name}: matches reset`) }, h('span', { class: 'ico' }, '↺'), 'Reset matches')) : null);
    })),
    h('h3', null, 'New event'), h('div', { class: 'form' }, field('Name', (e.name = inp({ placeholder: "Men's Singles" }))),
      field('Type', (e.type = sel([['singles', 'Singles'], ['doubles', 'Doubles'], ['mixed', 'Mixed doubles'], ['team', 'Team']], 'singles', { onchange: () => teamBox.style.display = isTeam() ? '' : 'none' }))),
      field('Gender', (e.gender = sel([['male', 'Male'], ['female', 'Female'], ['open', 'Open']], 'male'))), field('Min age', (e.minAge = inp({ type: 'number' }))), field('Max age', (e.maxAge = inp({ type: 'number' }))), field('Age cut-off date', (e.cutoff = inp({ type: 'date' }))),
      field('Qualifiers per pool', (e.q = inp({ type: 'number', value: 2 }))), field('Scoring rules', (e.rs = sel(rsOpts, '')))),
    teamBox,
    h('p', null, h('button', { class: 'btn', onclick: () => {
      const body = { name: e.name.value, type: e.type.value, gender: e.gender.value, minAge: e.minAge.value, maxAge: e.maxAge.value, ageCutoff: e.cutoff.value, qualifiersPerPool: +e.q.value, ruleSetId: e.rs.value };
      if (isTeam()) {
        const slots = e.tpl.value.split(/[\s,]+/).filter(Boolean).map((id) => ({ id: id.toUpperCase(), type: id.slice(0, 2).toUpperCase() }));
        if (slots.some((s) => !E.SLOT_GENDERS[s.type])) return toast('Slot ids must start with MS, WS, MD, WD or XD (e.g. MS1)', true);
        Object.assign(body, { gender: 'open', squad: { men: +e.men.value, women: +e.women.value }, template: slots, stopAtWin: e.stop.checked, constraints: { maxPerPlayer: +e.max.value, minPerPlayer: +e.min.value, maxSinglesPerPlayer: +e.sing.value, maxPairRepeat: +e.pair.value, backToBack: e.b2b.value } });
      }
      act(() => api('POST', '/api/events', body), 'Event created');
    } }, 'Create event')));

  const u = {}, teams = A.entries.filter((x) => S.pub.events.find((ev) => ev.id === x.eventId)?.type === 'team');
  const users = h('div', { class: 'card' }, h('h2', null, 'Users'),
    h('button', { class: 'btn alt sm', onclick: async () => {
      if (!confirm('Reset ALL user passwords to "123456"?')) return;
      await act(() => api('POST', '/api/users/reset-passwords'), 'All passwords reset to 123456');
    } }, 'Reset all passwords to 123456'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Username', 'Name', 'Role', 'Team', ''].map((x) => h('th', null, x)))),
    h('tbody', null, A.users.map((x) => h('tr', null, h('td', null, x.username), h('td', null, x.name), h('td', null, x.role), h('td', null, x.entryId ? entryName(x.entryId) : ''), h('td', null, h('button', { class: 'btn sm red', onclick: () => confirm('Delete user ' + x.username + '?') && act(() => api('DELETE', '/api/users/' + x.id), 'Deleted') }, 'Delete')))))),
    h('h3', null, 'Add user'), h('div', { class: 'form' }, field('Username', (u.username = inp())), field('Password', (u.password = inp({ type: 'password' }))), field('Display name', (u.name = inp())), field('Role', (u.role = sel([['referee', 'Referee'], ['captain', 'Team captain'], ['organiser', 'Organiser'], ['player', 'Player']], 'referee'))),
      field('Team (captains)', (u.entry = sel([['', '-'], ...teams.map((x) => [x.id, x.name])], ''))), h('button', { class: 'btn', onclick: () => act(() => api('POST', '/api/users', { username: u.username.value, password: u.password.value, name: u.name.value, role: u.role.value, entryId: u.entry.value }), 'User added') }, 'Add')));

  // DPS Team Event entries
  const teamEvent = S.pub.events.find(e => e.name === 'DPS Team Event');
  let teamEventSection = null;
  if (teamEvent) {
    const teamEntries = A.entries.filter(e => e.eventId === teamEvent.id);
    teamEventSection = h('div', { class: 'card' },
      h('h2', null, 'DPS Team Event Entries (', teamEntries.length, ')'),
      teamEntries.length === 0 ? h('p', { class: 'mut' }, 'No teams in the event') :
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Entry ID', 'Team Name', 'Seed', ''].map((x) => h('th', null, x)))),
        h('tbody', null, teamEntries.map((e) => h('tr', null,
          [e.id, e.name, e.seed || ''].map((c) => h('td', null, c)),
          h('td', null, h('button', { class: 'btn sm red', onclick: async () => {
            if (!confirm(`Remove ${e.name} from the event?`)) return;
            if (await act(() => api('DELETE', `/api/entries/${e.id}`), 'Entry removed from event')) {
              // Data refreshed by act()
            }
          } }, 'Remove'))
        )))
      )),
      h('div', { class: 'form', style: 'margin-top:10px' },
        field('Add Team', sel([['', '-'], ...A.teams.map(t => [t.id, t.name])].filter(([id]) => !teamEntries.find(e => e.name === A.teams.find(t => t.id === id)?.name)), '')),
        h('button', { class: 'btn', onclick: async () => {
          const teamId = document.querySelector('select').value;
          if (!teamId) return toast('Please select a team', true);
          const team = A.teams.find(t => t.id === teamId);
          if (!team) return toast('Team not found', true);
          const importRows = team.playerIds.map((pid, i) => ({
            team_name: team.name,
            player_id: pid,
            role: i === 0 ? 'captain' : 'player',
            seed: null
          }));
          try {
            const result = await run(() => api('POST', `/api/events/${teamEvent.id}/entries/import`, { rows: importRows, commit: true }));
            if (result.errors > 0) {
              toast(`Import failed: ${result.errors} errors`, true);
            } else {
              toast(`Added ${team.name} to event`);
              // Data refreshed by act()
            }
          } catch (err) {
            toast(`Failed to add team: ${err.message}`, true);
          }
        } }, 'Add Team')
      )
    );
  }

  const misc = h('div', { class: 'card' }, h('h2', null, 'Data'),
    !S.pub.events.length ? h('p', null, h('button', { class: 'btn alt', onclick: () => confirm('Load demo players, a singles event and a team event?') && act(() => api('POST', '/api/demo'), 'Demo data loaded (captain1..4 / 123456)') }, 'Load demo data')) : null,
    h('p', { class: 'mut' }, 'Backups: ' + (A.backups.join(', ') || 'none yet')), h('h3', null, 'Recent changes'),
    h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('tbody', null, A.audit.slice(0, 15).map((x) => h('tr', null, h('td', null, x.time.slice(0, 16).replace('T', ' ')), h('td', null, x.action), h('td', null, x.entityId), h('td', null, x.reason || '')))))));

  const tabs = [
    ['tournament', 'Tournament', [tf]],
    ['rules', 'Scoring rules (' + S.pub.ruleSets.length + ')', [rules]],
    ['events', 'Events (' + S.pub.events.length + ')', [evForm, teamEventSection]],
    ['users', 'Users (' + A.users.length + ')', [users]],
    ['data', 'Data & audit', [misc]],
  ];
  if (!tabs.some((x) => x[0] === setupTab)) setupTab = 'tournament';
  put(root, h('h1', null, 'Tournament setup'),
    h('div', { class: 'tabs' }, tabs.map(([id, label]) => h('button', { class: id === setupTab ? 'on' : '', onclick: () => { setupTab = id; rerender(); } }, label))),
    ...tabs.find((x) => x[0] === setupTab)[2]);
}

export function ociStorage(root) {
  const FILES = ['tournaments', 'ruleSets', 'players', 'teams', 'events', 'entries', 'pools', 'ties', 'matches', 'users', 'auditLog', 'lineups'];
  const FILE_NAMES = { tournaments: 'tournaments', ruleSets: 'rule-sets', players: 'players', teams: 'teams', events: 'events', entries: 'entries', pools: 'pools', ties: 'ties', matches: 'matches', users: 'users', auditLog: 'audit-log', lineups: 'lineups' };
  const ociBackupState = { loading: false };
  
  const ociBrowser = h('div', { class: 'card' }, h('h2', null, 'OCI Object Storage'),
    h('div', { class: 'row' },
      ociBackupState.loading ? h('span', { class: 'mut' }, 'Backing up...') :
      h('button', { class: 'btn alt', onclick: async () => {
        if (!confirm('Backup all data to OCI?')) return;
        ociBackupState.loading = true;
        rerender();
        try {
          await run(() => api('POST', '/api/oci/backup', { folderName: '' }), 'Data backed up to OCI');
          toast('Backup completed successfully');
          await load();
          rerender();
        } catch (err) {
          toast('Backup failed: ' + err.message, true);
        } finally {
          ociBackupState.loading = false;
          rerender();
        }
      } }, 'Backup to OCI')
    ),
    h('div', null,
      h('h3', null, 'Collections'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Collection', 'Filename', ''].map((x) => h('th', null, x)))),
        h('tbody', null, FILES.map((key) => h('tr', null,
          h('td', null, key),
          h('td', null, FILE_NAMES[key] + '.json'),
          h('td', null,
            h('button', { class: 'btn sm', disabled: ociBackupState.loading, onclick: async () => {
              const filename = FILE_NAMES[key] + '.json';
              try {
                const data = await run(() => api('GET', `/api/oci/load-json?folderName=&filename=${filename}`));
                download(filename, JSON.stringify(data.items || data, null, 2));
                toast('Downloaded ' + filename);
              } catch (err) {
                toast('Failed to download: ' + err.message, true);
              }
            } }, 'Download')
          )
        )))
      ))
    )
  );
  
  put(root, h('h1', null, 'OCI Storage'), ociBrowser);
}

// Persistent search state for players view
let playersSearchState = { query: '' };
// Track which player is being edited inline
let inlineEditState = { editingId: null, editData: {} };
// Store reference to table body for efficient updates
let playersTableBody = null;

export function players(root) {
  const f = {}, A = S.admin;
  if (!A) return put(root, h('p', null, 'Loading admin data...'));

  // Check if player is in any declared lineups
  const isInDeclaredLineup = (playerId, adminData = A) => {
    const lineups = adminData.lineups || [];
    for (const lineup of lineups) {
      if (!lineup.lineup) continue;
      for (const slotId in lineup.lineup) {
        const players = lineup.lineup[slotId] || [];
        if (players.includes(playerId)) {
          return true;
        }
      }
    }
    return false;
  };

  const fill = (p) => { f.id.value = p.id; f.name.value = p.name; f.gender.value = p.gender; f.category.value = p.category || ''; f.dob.value = p.dob || ''; f.flat.value = p.flat || ''; f.phone.value = p.phone || ''; f.email.value = p.email || ''; f.club.value = p.club || ''; f.status.value = p.status || 'available'; f.unavailabilityReason.value = p.unavailabilityReason || ''; window.scrollTo(0, 0); };

  // Filter players based on search query
  const filteredPlayers = A.players.filter((p) => {
    if (!playersSearchState.query) return true;
    const q = playersSearchState.query.toLowerCase();
    const searchFields = [p.id, p.name, p.flat, p.phone, p.email, p.club, p.category, p.gender].filter(Boolean).join(' ').toLowerCase();
    return searchFields.includes(q);
  });

  // Function to render player rows (for efficient search updates)
  const renderPlayerRows = () => {
    const tbody = document.getElementById('players-tbody');
    if (!tbody) return;

    const adminData = S.admin;
    if (!adminData) return;

    const currentPlayers = adminData.players.filter((p) => {
      if (!playersSearchState.query) return true;
      const q = playersSearchState.query.toLowerCase();
      const searchFields = [p.id, p.name, p.flat, p.phone, p.email, p.club, p.category, p.gender].filter(Boolean).join(' ').toLowerCase();
      return searchFields.includes(q);
    });

    tbody.replaceChildren(...currentPlayers.map((p) => {
      const isUnavailable = p.status === 'unavailable';
      const inLineup = isInDeclaredLineup(p.id, adminData);
      const isEditing = inlineEditState.editingId === p.id;

      if (isEditing) {
        const edit = inlineEditState.editData;
        return h('tr', { class: 'editing-row' },
          h('td', null, h('input', { value: edit.id || p.id, style: 'width:60px;padding:4px', oninput: (e) => { edit.id = e.target.value; } })),
          h('td', null, h('input', { value: edit.name || p.name, style: 'width:120px;padding:4px', oninput: (e) => { edit.name = e.target.value; } })),
          h('td', null, sel([['M', 'Male'], ['F', 'Female']], edit.gender || p.gender, { style: 'width:70px;padding:4px', onchange: (e) => { edit.gender = e.target.value; } })),
          h('td', null, sel([['', '-'], ['Men', 'Men'], ['Women', 'Women'], ['Boys', 'Boys'], ['Girls', 'Girls'], ['Under 10 Boys', 'Under 10 Boys'], ['Under 10 Girls', 'Under 10 Girls'], ['Under 12 Boys', 'Under 12 Boys'], ['Under 12 Girls', 'Under 12 Girls'], ['Under 14 Boys', 'Under 14 Boys'], ['Under 14 Girls', 'Under 14 Girls'], ['Under 16 Boys', 'Under 16 Boys'], ['Under 16 Girls', 'Under 16 Girls'], ['Under 18 Boys', 'Under 18 Boys'], ['Under 18 Girls', 'Under 18 Girls']], edit.category || p.category || '', { style: 'width:100px;padding:4px', onchange: (e) => { edit.category = e.target.value; } })),
          h('td', null, h('input', { type: 'date', value: edit.dob || p.dob || '', style: 'width:120px;padding:4px', oninput: (e) => { edit.dob = e.target.value; } })),
          h('td', null, h('input', { value: edit.flat || p.flat || '', style: 'width:60px;padding:4px', oninput: (e) => { edit.flat = e.target.value; } })),
          h('td', null, h('input', { value: edit.phone || p.phone || '', style: 'width:100px;padding:4px', oninput: (e) => { edit.phone = e.target.value; } })),
          h('td', null, h('input', { value: edit.club || p.club || '', style: 'width:80px;padding:4px', oninput: (e) => { edit.club = e.target.value; } })),
          h('td', null, h('div', null,
            sel([['available', 'Available'], ['unavailable', 'Unavailable']], edit.status || p.status || 'available', { style: 'width:100px;padding:4px;margin-bottom:4px', onchange: (e) => { edit.status = e.target.value; } }),
            sel([['', '-'], ['injured', 'Injured'], ['sick', 'Sick'], ['away', 'Away'], ['other', 'Other']], edit.unavailabilityReason || p.unavailabilityReason || '', { style: 'width:100px;padding:4px', onchange: (e) => { edit.unavailabilityReason = e.target.value; } })
          )),
          h('td', null, h('div', { class: 'row' },
            h('button', { class: 'btn sm', onclick: async () => {
              if (edit.status === 'unavailable' && isInDeclaredLineup(p.id)) {
                toast('Cannot mark player as unavailable: they are in a declared lineup', true);
                return;
              }
              try {
                const rowData = {
                  player_id: edit.id || p.id,
                  name: edit.name || p.name,
                  gender: edit.gender || p.gender,
                  category: edit.category || p.category,
                  date_of_birth: edit.dob || p.dob,
                  flat: edit.flat || p.flat,
                  phone: edit.phone || p.phone,
                  email: p.email,
                  club: edit.club || p.club,
                  status: edit.status || p.status,
                  unavailability_reason: edit.unavailabilityReason || p.unavailabilityReason
                };
                await run(() => api('POST', '/api/players/import', { commit: true, rows: [rowData] }).then((x) => {
                  if (x.errors) throw new Error(x.rows[0].errors.join('; '));
                }));
                toast('Saved');
                inlineEditState.editingId = null;
                inlineEditState.editData = {};
                await load();
                renderPlayerRows();
              } catch (e) {
                toast(e.message, true);
              }
            } }, '💾'),
            h('button', { class: 'btn sm alt', title: 'Cancel', onclick: () => { inlineEditState.editingId = null; inlineEditState.editData = {}; renderPlayerRows(); } }, '✕')
          ))
        );
      }

      return h('tr', { class: 'click' + (isUnavailable ? ' unavailable-row' : '') },
        h('td', null, p.id),
        h('td', null, p.name),
        h('td', null, p.gender),
        h('td', null, p.category || ''),
        h('td', null, p.dob || ''),
        h('td', null, p.flat || ''),
        h('td', null, p.phone || ''),
        h('td', null, p.club || ''),
        h('td', null, h('span', { class: 'badge' + (isUnavailable ? ' warn' : ' ok') }, isUnavailable ? `Unavailable (${p.unavailabilityReason || 'No reason'})` : (inLineup ? 'Available (in lineup)' : 'Available'))),
        h('td', null, h('div', { class: 'row' },
          h('button', { class: 'btn sm alt', title: 'Edit', onclick: (ev) => { ev.stopPropagation(); inlineEditState.editingId = p.id; inlineEditState.editData = {}; renderPlayerRows(); } }, '✎'),
          h('button', { class: 'btn sm red', title: 'Delete', onclick: (ev) => { ev.stopPropagation(); confirm('Delete ' + p.name + '?') && act(() => api('DELETE', '/api/players/' + p.id), 'Deleted'); } }, '🗑')
        ))
      );
    }));

    // Update the count display
    const countEl = document.querySelector('h2');
    if (countEl) {
      countEl.textContent = `Players (${currentPlayers.length}${playersSearchState.query ? ` of ${adminData.players.length}` : ''})`;
    }
  };
  
  put(root, h('h1', null, 'Player master'), h('div', { class: 'card' }, h('h2', null, 'Add or edit a player'), h('div', { class: 'form' },
    field('Player ID', (f.id = inp())), field('Name', (f.name = inp())), field('Gender', (f.gender = sel([['M', 'Male'], ['F', 'Female']], 'M'))), field('Category', (f.category = sel([['', '-'], ['Men', 'Men'], ['Women', 'Women'], ['Boys', 'Boys'], ['Girls', 'Girls'], ['Under 8 Boys', 'Under 8 Boys'], ['Under 8 Girls', 'Under 8 Girls'], ['Under 10 Boys', 'Under 10 Boys'], ['Under 10 Girls', 'Under 10 Girls'], ['Under 12 Boys', 'Under 12 Boys'], ['Under 12 Girls', 'Under 12 Girls'], ['Under 14 Boys', 'Under 14 Boys'], ['Under 14 Girls', 'Under 14 Girls'], ['Under 16 Boys', 'Under 16 Boys'], ['Under 16 Girls', 'Under 16 Girls'], ['Under 18 Boys', 'Under 18 Boys'], ['Under 18 Girls', 'Under 18 Girls']], ''))), field('Date of birth', (f.dob = inp({ type: 'date' }))), field('Flat', (f.flat = inp())), field('Phone', (f.phone = inp())), field('Email', (f.email = inp())), field('Club', (f.club = inp())),
    field('Status', (f.status = sel([['available', 'Available'], ['unavailable', 'Unavailable']], 'available'))),
    field('Unavailability reason', (f.unavailabilityReason = sel([['', '-'], ['injured', 'Injured'], ['sick', 'Sick'], ['away', 'Away'], ['other', 'Other']], ''))),
    h('button', { class: 'btn', onclick: async () => {
      // Validate: cannot mark unavailable if in declared lineup
      if (f.status.value === 'unavailable' && isInDeclaredLineup(f.id.value)) {
        toast('Cannot mark player as unavailable: they are in a declared lineup', true);
        return;
      }
      const r = await run(() => api('POST', '/api/players/import', { commit: true, rows: [{ player_id: f.id.value, name: f.name.value, gender: f.gender.value, category: f.category.value, date_of_birth: f.dob.value, flat: f.flat.value, phone: f.phone.value, email: f.email.value, club: f.club.value, status: f.status.value, unavailability_reason: f.unavailabilityReason.value }] }).then((x) => { if (x.errors) throw new Error(x.rows[0].errors.join('; ')); })); if (r) { toast('Saved'); await load(); renderPlayerRows(); } } }, 'Save player'))),
  h('div', { class: 'card' }, h('h2', null, 'Upload players (CSV)'), uploader('players', '/api/players/import')),
  h('h2', null, `Players (${filteredPlayers.length}${playersSearchState.query ? ` of ${S.admin?.players?.length || A.players.length}` : ''})`),
  h('div', { style: 'margin-bottom:12px' }, h('input', {
    type: 'search',
    placeholder: 'Search by ID, name, flat, phone, email, club...',
    value: playersSearchState.query,
    style: 'width:100%;padding:8px 12px;border:1px solid var(--line);border-radius:6px;font-size:14px',
    oninput: (e) => { playersSearchState.query = e.target.value.trim(); renderPlayerRows(); }
  })),
  h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['ID', 'Name', 'Gender', 'Category', 'Date of birth', 'Flat', 'Phone', 'Club', 'Status', ''].map((x) => h('th', null, x)))),
    h('tbody', { id: 'players-tbody', ref: (el) => { playersTableBody = el; } }, []))))

  // Initial render of table rows
  setTimeout(renderPlayerRows, 0);
}

export function teams(root) {
  const A = S.admin;
  if (!A) return put(root, h('p', null, 'Loading admin data...'));

  // Create player map from admin data
  const playerMap = new Map();
  for (const p of A.players) {
    playerMap.set(p.id, p);
  }

  const state = {
    expandedTeam: null,
    editingTeam: null,
    editName: '',
    editPlayers: new Set(),
    editCaptain: '',
    selectedPlayer: null
  };

  // Find which players are already in other teams
  const getPlayersInOtherTeams = (excludeTeamId) => {
    const set = new Set();
    for (const team of A.teams) {
      if (team.id === excludeTeamId) continue;
      for (const pid of team.playerIds || []) {
        set.add(pid);
      }
    }
    return set;
  };

  const toggleExpand = (teamId) => {
    if (state.expandedTeam === teamId) {
      state.expandedTeam = null;
      state.editingTeam = null;
      state.selectedPlayer = null;
    } else {
      state.expandedTeam = teamId;
      state.editingTeam = null;
      state.selectedPlayer = null;
    }
    render();
  };

  const startEdit = (team) => {
    state.editingTeam = team.id;
    state.expandedTeam = team.id;
    state.editPlayers = new Set(team.playerIds || []);
    state.editCaptain = team.captainId || '';
    state.editName = team.name;
    state.selectedPlayer = null;
    render();
  };

  const startNew = () => {
    state.editingTeam = 'new';
    state.expandedTeam = 'new';
    state.editName = '';
    state.editPlayers = new Set();
    state.editCaptain = '';
    state.selectedPlayer = null;
    render();
  };

  const cancelEdit = () => {
    state.editingTeam = null;
    state.editName = '';
    state.editPlayers = new Set();
    state.editCaptain = '';
    state.selectedPlayer = null;
    render();
  };

  const saveTeam = async () => {
    const playerIds = Array.from(state.editPlayers);
    const captainId = state.editCaptain || null;
    const name = state.editName;

    if (!name) return toast('Team name is required', true);
    if (!playerIds.length) return toast('Add at least one player', true);
    if (captainId && !playerIds.includes(captainId)) return toast('Captain must be in the player list', true);

    // Validate all players have valid category
    for (const pid of playerIds) {
      const player = playerMap.get(pid);
      if (!player || !player.category) {
        return toast('All players must have a valid category', true);
      }
    }

    const r = await run(() => state.editingTeam === 'new'
      ? api('POST', '/api/teams', { name, playerIds, captainId })
      : api('PATCH', `/api/teams/${state.editingTeam}`, { name, playerIds, captainId }));

    if (r) {
      toast('Saved');
      state.selectedPlayer = null;
      cancelEdit();
      await load();
      rerender();
    }
  };

  const deleteTeam = async (teamId) => {
    if (!confirm('Delete this team?')) return;
    if (await act(() => api('DELETE', '/api/teams/' + teamId), 'Deleted')) {
      state.expandedTeam = null;
      state.editingTeam = null;
      state.selectedPlayer = null;
    }
  };

  const togglePlayer = (playerId) => {
    if (state.editPlayers.has(playerId)) {
      state.editPlayers.delete(playerId);
      if (state.editCaptain === playerId) state.editCaptain = '';
    } else {
      state.editPlayers.add(playerId);
    }
    render();
  };

  const selectPlayer = (playerId) => {
    state.selectedPlayer = state.selectedPlayer === playerId ? null : playerId;
    render();
  };

  const movePlayerToTeam = () => {
    if (state.selectedPlayer && !state.editPlayers.has(state.selectedPlayer)) {
      state.editPlayers.add(state.selectedPlayer);
      state.selectedPlayer = null;
      render();
    }
  };

  const movePlayerFromTeam = () => {
    if (state.selectedPlayer && state.editPlayers.has(state.selectedPlayer)) {
      state.editPlayers.delete(state.selectedPlayer);
      if (state.editCaptain === state.selectedPlayer) state.editCaptain = '';
      state.selectedPlayer = null;
      render();
    }
  };

  const setCaptain = (captainId) => {
    state.editCaptain = captainId;
  };

  const setName = (name) => {
    state.editName = name;
  };

  const render = () => {
    root.replaceChildren();
    
    const teamCards = A.teams.map((t) => {
      const isExpanded = state.expandedTeam === t.id;
      const isEditing = state.editingTeam === t.id;

      const header = h('div', { class: 'row sp', style: 'cursor:pointer', onclick: () => toggleExpand(t.id) },
        h('div', null,
          h('b', null, t.name),
          h('span', { class: 'mut', style: 'margin-left:8px' }, `(${t.men}M+${t.women}W) · Captain: ${t.captainId ? playerMap.get(t.captainId)?.name || t.captainId : '-'}`),
          t.captainId && playerMap.get(t.captainId) ? h('span', { class: 'mut', style: 'margin-left:8px' }, `· Flat: ${playerMap.get(t.captainId).flat || '-'} · Mobile: ${playerMap.get(t.captainId).phone || '-'}`) : null
        ),
        h('div', { class: 'row' },
          h('button', { class: 'btn sm red', onclick: (e) => { e.stopPropagation(); deleteTeam(t.id); } }, 'Delete'),
          h('span', { style: 'margin-left:8px' }, isExpanded ? '▼' : '▶')
        )
      );

      let content = null;
      if (isExpanded) {
        if (isEditing) {
          const playersInOtherTeams = getPlayersInOtherTeams(t.id);
          const availablePlayers = A.players.filter(p =>
            !state.editPlayers.has(p.id) &&
            !playersInOtherTeams.has(p.id)
          );
          const teamPlayers = Array.from(state.editPlayers).map(pid => playerMap.get(pid)).filter(Boolean);
          const captainOptions = [['', '-'], ...Array.from(state.editPlayers).map((pid) => [pid, playerMap.get(pid)?.name || pid])];
          content = h('div', { style: 'padding-top:12px;border-top:1px solid var(--line);margin-top:8px' },
            h('h3', null, 'Add players to ', t.name),
            h('div', { class: 'row', style: 'gap:20px;margin-top:10px' },
              h('div', { style: 'flex:1' },
                h('h4', null, 'Available Players (', availablePlayers.length, ')'),
                availablePlayers.length === 0 ? h('p', { class: 'mut' }, 'No available players (players not in other teams can be added)') :
                h('div', { class: 'scroll', style: 'max-height:300px;border:1px solid var(--line);padding:10px' },
                  availablePlayers.map((p) => h('div', {
                    style: 'padding:8px;border-bottom:1px solid var(--line);cursor:pointer;' + (state.selectedPlayer === p.id ? 'background:#e3f2fd;' : ''),
                    onclick: () => selectPlayer(p.id)
                  },
                    h('b', null, p.name),
                    h('div', { class: 'mut', style: 'font-size:12px' }, `${p.id} · ${p.gender} · Category: ${p.category || '-'} · Flat: ${p.flat || '-'}`)
                  ))
                )
              ),
              h('div', { style: 'display:flex;flex-direction:column;justify-content:center;align-items:center;gap:10px' },
                h('button', { class: 'btn', onclick: movePlayerToTeam, disabled: !state.selectedPlayer || state.editPlayers.has(state.selectedPlayer) }, '→'),
                h('button', { class: 'btn', onclick: movePlayerFromTeam, disabled: !state.selectedPlayer || !state.editPlayers.has(state.selectedPlayer) }, '←')
              ),
              h('div', { style: 'flex:1' },
                h('h4', null, 'Team Players (', teamPlayers.length, ')'),
                h('div', { class: 'scroll', style: 'max-height:300px;border:1px solid var(--line);padding:10px' },
                  teamPlayers.map((p) => h('div', {
                    style: 'padding:8px;border-bottom:1px solid var(--line);cursor:pointer;' + (state.selectedPlayer === p.id ? 'background:#e3f2fd;' : ''),
                    onclick: () => selectPlayer(p.id)
                  },
                    h('b', null, p.name),
                    h('div', { class: 'mut', style: 'font-size:12px' }, `${p.id} · ${p.gender} · Category: ${p.category || '-'} · Flat: ${p.flat || '-'}`)
                  ))
                )
              )
            ),
            h('div', { class: 'form', style: 'margin-top:10px' },
              field('Captain', sel(captainOptions, state.editCaptain, { onchange: (e) => setCaptain(e.target.value) })),
              h('div', { class: 'row' },
                h('button', { class: 'btn', onclick: saveTeam }, 'Save'),
                h('button', { class: 'btn alt', onclick: cancelEdit }, 'Cancel')
              )
            )
          );
        } else {
          const players = (t.playerIds || []).map((pid) => playerMap.get(pid)).filter(Boolean);
          content = h('div', { style: 'padding-top:12px;border-top:1px solid var(--line);margin-top:8px' },
            h('h3', null, 'Players (', players.length, ')'),
            players.length === 0 ? h('p', { class: 'mut' }, 'No players in this team') :
            h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
              h('thead', null, h('tr', null, ['ID', 'Name', 'Gender', 'Category', 'Flat', 'Mobile', 'Captain', ''].map((x) => h('th', null, x)))),
              h('tbody', null, players.map((p) => h('tr', null,
                [p.id, p.name, p.gender, p.category || '', p.flat || '', p.phone || '', t.captainId === p.id ? '✓' : ''].map((c) => h('td', null, c)),
                h('td', null, h('button', { class: 'btn sm red', onclick: async (e) => {
                  e.stopPropagation();
                  if (!confirm(`Remove ${p.name} from ${t.name}?`)) return;
                  const newPlayerIds = t.playerIds.filter(pid => pid !== p.id);
                  const newCaptainId = t.captainId === p.id ? null : t.captainId;
                  if (await act(() => api('PATCH', `/api/teams/${t.id}`, { name: t.name, playerIds: newPlayerIds, captainId: newCaptainId }), 'Player removed')) {
                    state.expandedTeam = null;
                  }
                } }, 'Remove'))
              )))
            )),
            h('div', { style: 'margin-top:10px' },
              h('a', { href: '#', onclick: (e) => { e.preventDefault(); startEdit(t); }, style: 'color:var(--blue);text-decoration:none;font-weight:600' }, '+ Add player')
            )
          );
        }
      }

      return h('div', { class: 'card' }, header, content);
    });

    let newTeamCard = null;
    if (state.expandedTeam === 'new') {
      const playersInOtherTeams = getPlayersInOtherTeams(null);
      const availablePlayers = A.players.filter(p =>
        !state.editPlayers.has(p.id) &&
        (p.category === 'Men' || p.category === 'Women') &&
        !playersInOtherTeams.has(p.id)
      );
      const teamPlayers = Array.from(state.editPlayers).map(pid => playerMap.get(pid)).filter(Boolean);
      const captainOptions = [['', '-'], ...Array.from(state.editPlayers).map((pid) => [pid, playerMap.get(pid)?.name || pid])];
      newTeamCard = h('div', { class: 'card' },
        h('div', { class: 'row sp' },
          h('b', null, 'New team'),
          h('button', { class: 'btn sm alt', onclick: cancelEdit }, 'Cancel')
        ),
        h('div', { style: 'padding-top:12px;border-top:1px solid var(--line);margin-top:8px' },
          h('div', { class: 'form' },
            field('Team name', inp({ value: state.editName, onchange: (e) => setName(e.target.value) })),
            h('div', { class: 'row', style: 'gap:20px;margin-top:10px' },
              h('div', { style: 'flex:1' },
                h('h4', null, 'Available Players (', availablePlayers.length, ')'),
                availablePlayers.length === 0 ? h('p', { class: 'mut' }, 'No available players (players not in other teams can be added)') :
                h('div', { class: 'scroll', style: 'max-height:300px;border:1px solid var(--line);padding:10px' },
                  availablePlayers.map((p) => h('div', {
                    style: 'padding:8px;border-bottom:1px solid var(--line);cursor:pointer;' + (state.selectedPlayer === p.id ? 'background:#e3f2fd;' : ''),
                    onclick: () => selectPlayer(p.id)
                  },
                    h('b', null, p.name),
                    h('div', { class: 'mut', style: 'font-size:12px' }, `${p.id} · ${p.gender} · Category: ${p.category || '-'} · Flat: ${p.flat || '-'}`)
                  ))
                )
              ),
              h('div', { style: 'display:flex;flex-direction:column;justify-content:center;align-items:center;gap:10px' },
                h('button', { class: 'btn', onclick: movePlayerToTeam, disabled: !state.selectedPlayer || state.editPlayers.has(state.selectedPlayer) }, '→'),
                h('button', { class: 'btn', onclick: movePlayerFromTeam, disabled: !state.selectedPlayer || !state.editPlayers.has(state.selectedPlayer) }, '←')
              ),
              h('div', { style: 'flex:1' },
                h('h4', null, 'Team Players (', teamPlayers.length, ')'),
                h('div', { class: 'scroll', style: 'max-height:300px;border:1px solid var(--line);padding:10px' },
                  teamPlayers.map((p) => h('div', {
                    style: 'padding:8px;border-bottom:1px solid var(--line);cursor:pointer;' + (state.selectedPlayer === p.id ? 'background:#e3f2fd;' : ''),
                    onclick: () => selectPlayer(p.id)
                  },
                    h('b', null, p.name),
                    h('div', { class: 'mut', style: 'font-size:12px' }, `${p.id} · ${p.gender} · Category: ${p.category || '-'} · Flat: ${p.flat || '-'}`)
                  ))
                )
              )
            ),
            field('Captain', sel(captainOptions, state.editCaptain, { onchange: (e) => setCaptain(e.target.value) })),
            h('div', { class: 'row' },
              h('button', { class: 'btn', onclick: saveTeam }, 'Save'),
              h('button', { class: 'btn alt', onclick: cancelEdit }, 'Cancel')
            )
          )
        )
      );
    }

    put(root, h('h1', null, 'Team master'),
      h('button', { class: 'btn', onclick: startNew }, '+ Add new team'),
      h('div', { style: 'margin-top:12px' }, teamCards),
      newTeamCard
    );
  };

  render();
}


const bracketStages = (cfg) => {
  const O = ['QF', 'SF', 'F'], s = cfg.stages || O.slice(Math.max(0, O.indexOf(cfg.startRound || 'QF')));
  return O.filter((x) => x === 'F' || s.includes(x));
};

function manualBracketEditor(event, eventId) {
  const cfg = event.bracketConfig || {};
  const stages = bracketStages(cfg);
  const eventPools = S.pub.pools.filter((p) => p.eventId === eventId);
  const totalQualifiers = eventPools.reduce((sum, p) => sum + (p.qualifiers || 2), 0);
  const defaultQF = totalQualifiers === 6 ? 3 : 4;
  const defaultSF = totalQualifiers === 6 ? 2 : 4;
  const count = (s) => (s === 'F' ? 1 : (cfg.counts?.[s] !== undefined ? cfg.counts[s] : (s === 'QF' ? defaultQF : defaultSF)));
  const pools = eventPools.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const letter = (p) => String(p.name).replace(/^pool\s*/i, '').trim().toUpperCase();
  const poolChoices = [['', '- select -']];
  pools.forEach((p) => { const n = S.pub.entries.filter((e) => e.poolId === p.id).length; for (let i = 1; i <= n; i++) poolChoices.push([letter(p) + i, letter(p) + i + (i <= (p.qualifiers ?? 2) ? '' : ' (non-qualifier)')]); });
  const nx = pools.filter((p) => S.pub.entries.filter((e) => e.poolId === p.id).length > (p.qualifiers ?? 2)).length;
  for (let i = 1; i <= nx; i++) poolChoices.push(['X' + i, 'X' + i + ' - best next-placed #' + i]);
  const earlier = [], sections = {};
  stages.forEach((stage) => {
    const n = count(stage), saved = (cfg.rounds || {})[stage] || (stage === stages[0] ? cfg.matchups : null) || [], choices = [...poolChoices];
    earlier.forEach(({ s, c }) => {
      for (let i = 1; i <= c; i++) choices.push([`W:${s}${i}`, `Winner of ${s}${i}`]);
      choices.push([`BL:${s}`, `Best remaining ${s} team (most wins, then point difference)`]);
      if (c > 2) choices.push([`BL2:${s}`, `2nd best remaining ${s} team`]);
    });
    sections[stage] = Array.from({ length: n }, (_, i) => ({ a: sel(choices, (saved[i] || {}).sideA || ''), b: sel(choices, (saved[i] || {}).sideB || '') }));
    earlier.push({ s: stage, c: n });
  });
  const save = () => {
    const rounds = {};
    for (const st of stages) rounds[st] = sections[st].map((r) => ({ sideA: r.a.value, sideB: r.b.value }));
    const all = Object.values(rounds).flat().flatMap((m) => [m.sideA, m.sideB]);
    if (all.some((x) => !x)) return toast('Select both sides for every fixture', true);
    if (new Set(all).size !== all.length) return toast('A slot is used more than once', true);
    return act(() => api('PATCH', '/api/events/' + eventId, { bracketConfig: { ...cfg, stages, rounds } }), 'Knockout fixtures saved');
  };
  return h('div', { style: 'margin-top:16px;padding:12px;border:1px solid #ddd;border-radius:6px' },
    h('h3', null, 'Knockout fixtures (' + stages.join(' → ') + ')'),
    h('p', { class: 'mut' }, 'A1 = Pool A winner, A2 = runner-up, etc. X1, X2 = best next-placed teams across pools. Later rounds can take "Winner of QF1" or "Best remaining QF team". Define fixtures here for custom matchups, then click Generate Bracket. If no fixtures are defined, the bracket will be generated automatically.'),
    stages.map((stage) => h('div', null,
      h('h4', null, { QF: 'Quarter-finals', SF: 'Semi-finals', F: 'Final' }[stage]),
      h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Fixture', 'Side A', '', 'Side B'].map((x) => h('th', null, x)))),
        h('tbody', null, sections[stage].map((r, i) => h('tr', null, h('td', null, stage === 'F' ? 'F' : stage + (i + 1)), h('td', null, r.a), h('td', null, 'v'), h('td', null, r.b))))))),
    h('button', { class: 'btn', style: 'margin-top:10px', onclick: save }, 'Save fixtures'));
}

export function eventAdmin(root) {
  const A = S.admin;
  if (!A) return put(root, h('p', null, 'Loading admin data...'));

  const eventId = window.location.hash.split('/').pop();
  const event = S.pub.events.find(e => e.id === eventId);

  if (!event) return put(root, h('p', null, 'Event not found'));

  const eventEntries = A.entries.filter(e => e.eventId === eventId);
  const eventPools = S.pub.pools.filter(p => p.eventId === eventId);
  const eventTeams = eventEntries.map(e => {
    const team = A.teams.find(t => t.id === e.teamId);
    return { ...e, team };
  }).filter(e => e.team);
  
  const isSingles = event.type === 'singles';
  
  // For singles events, get player entries (calculated dynamically)
  const getPlayerEntries = () => isSingles ? A.entries.filter(e => e.eventId === eventId && e.playerIds && e.playerIds.length > 0) : eventEntries;

  // Pool allocation: mouse drag (desktop), press-and-hold drag (touch) or the "Move to" picker
  const poolOf = (entryId) => eventPools.find((p) => p.entryIds.includes(entryId))?.id || '';
  const moveTo = async (entryId, poolId) => {
    if ((poolId || '') === poolOf(entryId)) return;
    const pool = eventPools.find((p) => p.id === poolId);
    try {
      if (await run(() => api('POST', '/api/pools/move', { entryId, poolId: poolId || null }))) { toast(pool ? 'Moved to ' + pool.name : 'Moved to unassigned'); await load(); rerender(); }
    } catch (err) { toast('Cannot move: ' + err.message + (pool ? '. Delete fixtures first.' : ''), true); }
  };
  const dropZone = (poolId, cls, ...kids) => h('div', {
    class: 'pool-zone ' + cls, 'data-drop': poolId,
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drop-over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('drop-over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop-over'); const id = e.dataTransfer.getData('text/plain'); if (id) moveTo(id, poolId); },
  }, ...kids);
  const poolItem = (t) => {
    const li = h('li', {
      class: 'pool-item', draggable: 'true',
      ondragstart: (e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); },
      ondragend: (e) => e.currentTarget.classList.remove('dragging'),
    },
      h('span', { class: 'pool-grip', 'aria-hidden': 'true' }, '⠿'),
      h('span', { class: 'pool-name' }, t.name),
      sel([['', 'Unassigned'], ...eventPools.map((p) => [p.id, p.name])], poolOf(t.id), { class: 'pool-move', 'aria-label': 'Move ' + t.name + ' to', onchange: (e) => moveTo(t.id, e.target.value) }));
    touchDrag(li, (poolId) => moveTo(t.id, poolId));
    return li;
  };

  put(root, h('h1', null, event.name),
    h('div', { class: 'card' },
      h('h2', null, 'Event Details'),
      h('p', null, `Type: ${event.type} · Status: ${event.status} · Entries: ${eventEntries.length}`)
    ),
    h('div', { class: 'card' },
      h('div', { class: 'row sp' }, h('h2', null, 'Pool Assignments (', eventPools.length, ')'),
        eventPools.length ? h('button', { class: 'btn alt sm', onclick: async () => {
          if (await act(() => api('POST', `/api/events/${eventId}/pools/add`, {}), 'Pool added')) { /* refreshed by act() */ }
        } }, '+ Add pool') : null),
      h('div', { style: 'background:#e3f2fd;padding:10px;border-radius:4px;margin-bottom:15px' },
        h('strong', null, 'How to reassign ' + (isSingles ? 'players' : 'teams') + ' (Drag & Drop):'),
        h('ol', { style: 'margin:5px 0;padding-left:20px' },
          h('li', null, 'Go to "Fixtures" section and click "Delete Fixtures" to remove all pool matches'),
          h('li', null, 'Drag a ' + (isSingles ? 'player' : 'team') + ' from one pool box and drop it into another (on a phone: press and hold, then drag, or pick the pool from its dropdown)'),
          h('li', null, 'Drag a ' + (isSingles ? 'player' : 'team') + ' to "Unassigned ' + (isSingles ? 'Players' : 'Teams') + '" to remove it from pools'),
          h('li', null, 'Click "Generate Fixtures" in the Fixtures section to create match schedule')
        ),
        h('p', { style: 'margin-top:10px;color:#d32f2f;font-weight:600' }, 'Important: Delete fixtures first before moving ' + (isSingles ? 'players' : 'teams') + ' between pools.')
      ),
      eventPools.length === 0 ? h('div', null,
        h('p', { class: 'mut' }, 'No pools created yet'),
        h('div', { class: 'form', style: 'margin-top:10px' },
          field('Number of pools', inp({ type: 'number', value: 3, min: 1, max: 26 })),
          field('Distribution method', sel([['snake', 'Snake (seeded)'], ['random', 'Random'], ['manual', 'Manual']], 'snake')),
          h('button', { class: 'btn', onclick: async () => {
            const count = document.querySelector('input[type="number"]').value;
            const method = document.querySelector('select').value;
            if (!count || count < 1) return toast('Enter number of pools', true);
            if (await act(() => api('POST', `/api/events/${eventId}/pools`, { count: +count, method }), 'Pools created successfully')) {
              // Data refreshed by act()
            }
          } }, 'Create Pools')
        )
      ) : h('div', null,
        h('div', { style: 'display:flex;gap:20px;flex-wrap:wrap;margin-top:20px' },
          ...eventPools.map((p) => {
            const poolEntries = p.entryIds.map(eid => eventEntries.find(e => e.id === eid)).filter(Boolean);
            const poolItems = isSingles ? poolEntries.map(e => {
              const player = A.players.find(p => e.playerIds && e.playerIds.includes(p.id));
              return player ? { id: e.id, name: player.name } : null;
            }).filter(Boolean) : poolEntries;
            const currentEntries = getPlayerEntries();
            const filteredPoolItems = poolItems.filter(item => currentEntries.some(e => e.id === item.id));
            return dropZone(p.id, 'pool',
              h('div', { class: 'row sp' }, h('h4', null, p.name, ' (', filteredPoolItems.length, ')'),
                h('button', { class: 'btn sm red', onclick: async () => {
                  if (!confirm(`Delete ${p.name}? Its ${isSingles ? 'players' : 'teams'} become unassigned.`)) return;
                  if (await act(() => api('DELETE', `/api/pools/${p.id}`), `${p.name} deleted`)) { /* refreshed by act() */ }
                } }, 'Delete pool')),
              (() => {
                const q = inp({ type: 'number', min: 0, max: Math.max(filteredPoolItems.length, 1), value: p.qualifiers ?? 2, style: 'width:60px' });
                return h('div', { class: 'row', style: 'gap:8px;align-items:center;margin:6px 0' },
                  h('span', { class: 'mut' }, 'Qualify to next round:'), q,
                  h('button', { class: 'btn alt sm', onclick: async () => {
                    const v = +q.value;
                    if (!Number.isInteger(v) || v < 0) return toast('Enter a whole number (0 or more)', true);
                    if (v > filteredPoolItems.length) return toast(`${p.name} has only ${filteredPoolItems.length} ${isSingles ? 'players' : 'teams'}`, true);
                    if (await act(() => api('PATCH', `/api/pools/${p.id}`, { qualifiers: v }), `${p.name}: top ${v} qualify`)) { /* refreshed by act() */ }
                  } }, 'Save'));
              })(),
              filteredPoolItems.length === 0 ? h('em', { class: 'mut' }, 'No ' + (isSingles ? 'players' : 'teams')) :
              h('ul', { class: 'pool-list' }, filteredPoolItems.map(poolItem))
            );
          }),
          dropZone('', 'unassigned',
            h('h4', null, 'Unassigned ' + (isSingles ? 'Players' : 'Teams')),
            h('p', { class: 'mut', style: 'font-size:12px' }, (isSingles ? 'Players' : 'Teams') + ' not in any pool. Drag one into a pool box (on a phone: press and hold, then drag) or use its pool picker; drop a ' + (isSingles ? 'player' : 'team') + ' here to unassign it.'),
            (() => {
              const assignedIds = new Set(eventPools.flatMap(p => p.entryIds));
              const currentEntries = getPlayerEntries();
              const unassignedEntries = currentEntries.filter(e => !assignedIds.has(e.id));
              const unassignedItems = isSingles ? unassignedEntries.map(e => {
                const player = A.players.find(p => e.playerIds && e.playerIds.includes(p.id));
                return player ? { id: e.id, name: player.name } : null;
              }).filter(Boolean) : unassignedEntries;
              return unassignedItems.length === 0 ? h('em', { class: 'mut' }, 'No unassigned ' + (isSingles ? 'players' : 'teams')) :
              h('ul', { class: 'pool-list' }, unassignedItems.map(poolItem));
            })()
          )
        )
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, isSingles ? 'Player Entries (' + getPlayerEntries().length + ')' : 'Team Entries (' + eventTeams.length + ')'),
      isSingles ? (
        (() => {
          const entries = getPlayerEntries();
          return entries.length === 0 ? h('p', { class: 'mut' }, 'No players in this event') :
          h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
            h('thead', null, h('tr', null, ['Entry ID', 'Player Name', 'Pool', 'Seed', ''].map((x) => h('th', null, x)))),
            h('tbody', null, entries.map((e) => {
              const pool = eventPools.find(p => p.entryIds.includes(e.id));
              const player = A.players.find(p => e.playerIds && e.playerIds.includes(p.id));
              return h('tr', null,
                [e.id, player ? player.name : '-', pool ? pool.name : '-', e.seed || ''].map((c) => h('td', null, c)),
                h('td', null, h('button', { class: 'btn sm red', onclick: async () => {
                  if (!confirm(`Remove ${player ? player.name : 'player'} from this event?`)) return;
                  if (await act(() => api('DELETE', `/api/entries/${e.id}`), 'Entry removed from event')) {
                    // Data refreshed by act()
                  }
                } }, 'Remove'))
              );
            }))
          ));
        })()
      ) : (
        eventTeams.length === 0 ? h('p', { class: 'mut' }, 'No teams in this event') :
        h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
          h('thead', null, h('tr', null, ['Entry ID', 'Team Name', 'Pool', 'Seed', ''].map((x) => h('th', null, x)))),
          h('tbody', null, eventTeams.map((e) => {
            const pool = eventPools.find(p => p.entryIds.includes(e.id));
            return h('tr', null,
              [e.id, e.team.name, pool ? pool.name : '-', e.seed || ''].map((c) => h('td', null, c)),
              h('td', null, h('button', { class: 'btn sm red', onclick: async () => {
                if (!confirm(`Remove ${e.team.name} from this event?`)) return;
                if (await act(() => api('DELETE', `/api/entries/${e.id}`), 'Entry removed from event')) {
                  // Data refreshed by act()
                }
              } }, 'Remove'))
            );
          }))
        ))
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, isSingles ? 'Add Player Entry' : 'Add Team Entry'),
      isSingles ? (
        h('div', null,
          h('p', { class: 'mut' }, 'Add individual players to this singles event'),
          h('button', { class: 'btn alt', style: 'margin-bottom:10px', onclick: async () => {
            const cutoff = event.ageCutoff || DEFAULT_AGE_CUTOFF;
            const wantG = event.gender === 'male' ? 'M' : event.gender === 'female' ? 'F' : null;
            const sameEvents = S.pub.events.filter(x => x.type === 'singles' && x.gender === event.gender && x.maxAge != null).sort((a, b) => a.maxAge - b.maxAge);
            const taken = new Set(A.entries.filter(e => sameEvents.some(x => x.id === e.eventId)).flatMap(e => e.playerIds || []));
            const eligible = A.players.filter(p => {
              if (!p.dob || (wantG && p.gender !== wantG) || taken.has(p.id)) return false;
              const age = ageOnDate(p.dob, event.ageCutoff || DEFAULT_AGE_CUTOFF);
              if (event.minAge != null && age < event.minAge) return false;
              const best = sameEvents.find(x => age <= x.maxAge && (x.minAge == null || age >= x.minAge));
              return best && best.id === event.id;
            });
            if (!eligible.length) return toast(`No unassigned players with a date of birth fit ${event.name} (age on ${cutoff} within ${event.minAge ?? 0}-${event.maxAge})`, true);
            if (!confirm(`Add ${eligible.length} players (age on ${cutoff}) to ${event.name}?`)) return;
            const r = await run(() => api('POST', `/api/events/${eventId}/entries/import`, { rows: eligible.map(p => ({ player_id: p.id })), commit: true }));
            if (!r) return;
            toast(r.errors ? `Added ${r.entries}, ${r.errors} row(s) had errors` : `Added ${r.entries} players`, !!r.errors);
            await load(); rerender();
          } }, `Auto-populate players (${event.name})`),
          (() => {
            const playerSel = sel([['', '-'], ...A.players.map(p => [p.id, p.name])].filter(([id]) => !id || !getPlayerEntries().find(e => e.playerIds && e.playerIds.includes(id))), ''), seedInp = inp({ type: 'number', placeholder: 'Optional' });
            return h('div', { class: 'form' }, field('Player', playerSel), field('Seed', seedInp),
              h('button', { class: 'btn', onclick: async () => {
                if (!playerSel.value) return toast('Please select a player', true);
                const r = await run(() => api('POST', `/api/events/${eventId}/entries/import`, { rows: [{ player_id: playerSel.value, seed: seedInp.value }], commit: true }));
                if (!r) return;
                if (r.errors) return toast(r.rows.flatMap(x => x.errors).join('; '), true);
                toast('Player added'); await load(); rerender();
              } }, 'Add Player'));
          })()
        )
      ) : (
        h('div', null,
          h('p', { class: 'mut' }, 'Add a team from the Team Master to this event'),
          h('div', { class: 'form' },
            field('Team', sel([['', '-'], ...A.teams.map(t => [t.id, t.name])].filter(([id]) => !eventTeams.find(e => e.teamId === id)), '')),
            field('Seed', inp({ type: 'number', placeholder: 'Optional' })),
            h('button', { class: 'btn', onclick: async () => {
              const teamId = document.querySelector('select').value;
              const seed = document.querySelector('input[type="number"]').value;
              if (!teamId) return toast('Please select a team', true);

              const team = A.teams.find(t => t.id === teamId);
              if (!team) return toast('Team not found', true);

              // Build import rows for team entry
              const importRows = team.playerIds.map((pid, i) => ({
                team_name: team.name,
                player_id: pid,
                role: i === 0 ? 'captain' : 'player',
                seed: seed || null
              }));

              try {
                const result = await run(() => api('POST', `/api/events/${eventId}/entries/import`, { rows: importRows, commit: true }));
                if (result.errors > 0) {
                  toast(`Import failed: ${result.errors} errors`, true);
                } else {
                  toast(`Added ${team.name} to event`);
                  // Data refreshed by act()
                }
              } catch (err) {
                toast(`Failed to add team: ${err.message}`, true);
              }
            } }, 'Add Team')
          )
        )
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Fixtures'),
      h('p', { class: 'mut' }, 'Generate round-robin matches for all pools'),
      h('div', { class: 'row' },
        h('button', { class: 'btn alt sm', onclick: async () => {
          if (!confirm('This will delete all pool fixtures but keep pool assignments. Continue?')) return;
          try {
            const result = await run(() => api('DELETE', `/api/events/${eventId}/fixtures`));
            if (result) {
              toast('Fixtures deleted. You can now move teams between pools.');
              await load();
              rerender();
            }
          } catch (err) {
            toast('Failed: ' + err.message, true);
          }
        } }, 'Delete Fixtures'),
        h('button', { class: 'btn', onclick: async () => {
          if (!confirm('This will generate fixtures for all pools. Continue?')) return;
          if (await act(() => api('POST', `/api/events/${eventId}/fixtures`), 'Fixtures generated successfully')) {
            // Data refreshed by act()
          }
        } }, 'Generate Fixtures')
      )
    ),
    !isSingles ? h('div', { class: 'card' },
      h('h2', null, 'Tie Template Configuration'),
      h('p', { class: 'mut' }, 'Configure the match slots for each team vs team tie'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Slot ID', 'Type'].map((x) => h('th', null, x)))),
        h('tbody', null, (event.template || []).map((s) => h('tr', null,
          [s.id, s.type].map((c) => h('td', null, c))
        )))
      )),
      h('p', { class: 'mut', style: 'margin-top:10px' }, 'Current template has ' + (event.template?.length || 0) + ' slots. Each pair of teams plays ' + (event.template?.length || 0) + ' matches.')
    ) : null,
    h('div', { class: 'card' },
      h('h2', null, 'Knockout Bracket'),
      h('p', { class: 'mut' }, 'Generate knockout bracket from pool qualifiers'),
      h('div', { class: 'form' },
        (() => {
          const typeSel = sel([['auto', 'Automatic (seeded by standings)'], ['manual', 'Manual (custom matchups)']], (event.bracketConfig || {}).type || 'auto');
          const current = event.bracketConfig || {}, st = bracketStages(current), cnt = current.counts || {};
          const eventPools = S.pub.pools.filter((p) => p.eventId === eventId);
          const totalQualifiers = eventPools.reduce((sum, p) => sum + (p.qualifiers || 2), 0);
          const defaultQF = totalQualifiers === 6 ? 3 : 4; // 3 QF for 6 qualifiers, 4 QF for 8
          const defaultSF = totalQualifiers === 6 ? 2 : 4;
          const qfChk = inp({ type: 'checkbox' }), sfChk = inp({ type: 'checkbox' }), qfN = inp({ type: 'number', min: 1, max: 8, value: cnt.QF || defaultQF }), sfN = inp({ type: 'number', min: 1, max: 4, value: cnt.SF || defaultSF });
          qfChk.checked = st.includes('QF'); sfChk.checked = st.includes('SF');
          const roundSel = sel([['QF', 'Quarter-finals'], ['SF', 'Semi-finals'], ['F', 'Final']], current.startRound || 'QF');
          return h('div', null,
            field('Bracket type', typeSel),
            field('Starting round', roundSel),
            h('label', { class: 'chk' }, qfChk, 'Include Quarter-finals'),
            field('Quarter-final fixtures', qfN),
            h('label', { class: 'chk' }, sfChk, 'Include Semi-finals'),
            field('Semi-final fixtures', sfN),
            h('p', { class: 'mut' }, `Total qualifiers: ${totalQualifiers} (from ${eventPools.length} pools). Adjust fixtures to match: ${totalQualifiers} qualifiers → ${defaultQF} QF, ${defaultSF} SF. The Final is always played.`),
            h('button', { class: 'btn alt', style: 'margin-top:10px', onclick: async () => {
              const type = typeSel.value;
              const startRound = roundSel.value;
              const stages = [qfChk.checked ? 'QF' : null, sfChk.checked ? 'SF' : null, 'F'].filter(Boolean);
              const config = { ...current, type, stages, startRound, counts: { QF: +qfN.value || defaultQF, SF: +sfN.value || defaultSF } };
              await act(() => api('PATCH', `/api/events/${eventId}`, { bracketConfig: config }), 'Bracket configuration saved');
            } }, 'Save Configuration')
          );
        })()
      ),
      manualBracketEditor(event, eventId),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => {
          if (!confirm('This will generate knockout bracket from pool standings. All pool matches must be completed. Continue?')) return;
          if (await act(() => api('POST', `/api/events/${eventId}/bracket`), 'Bracket generated successfully')) {
            // Data refreshed by act()
          }
        } }, 'Generate Bracket'),
        event.bracketPublished ? h('button', { class: 'btn red', onclick: async () => {
          if (!confirm('Unpublish bracket? This will hide it from everyone and unlock pool matches for editing. Continue?')) return;
          if (await act(() => api('POST', `/api/events/${eventId}/bracket/unpublish`), 'Bracket unpublished')) {
            // Data refreshed by act()
          }
        } }, 'Unpublish Bracket') : h('button', { class: 'btn alt', onclick: async () => {
          if (!confirm('Publish bracket to make it visible to everyone?')) return;
          if (await act(() => api('POST', `/api/events/${eventId}/bracket/publish`), 'Bracket published')) {
            // Data refreshed by act()
          }
        } }, 'Publish Bracket')
      ),
      event.bracketPublished ? h('p', { class: 'mut', style: 'margin-top:10px' }, 'Bracket is published and visible to all.') : h('p', { class: 'mut', style: 'margin-top:10px' }, 'Bracket is draft - only visible to organisers.')
    )
  );
}
