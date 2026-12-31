import { put, h, api, session, setSession, run, toast } from './util.js';
import { S, load, mergeMatch, go, entryName } from './store.js';
import * as P from './views-public.js';
import * as A from './views-admin.js';
import * as R from './views-referee.js';
import * as C from './views-captain.js';

const root = document.getElementById('app');
const ORG = ['organiser', 'admin'], ADMIN = ['admin'], REF = ['referee', 'organiser', 'admin'], CAP = ['captain', 'organiser', 'admin'];
// [pattern, view, live (re-render on data changes), roles allowed]
const routes = [
  ['', P.liveBoard, true], ['events', P.events, true], ['event/:id', P.eventPage, true], ['pool/:id', P.poolPage, true], ['tie/:id', P.tiePage, true],
  ['match/:id', P.matchPage, true], ['entry/:id', P.entryPage, true], ['player/:id', P.playerPage, true], ['players', P.playersResults, true], ['results', P.eventResults, true], ['login', login],
  ['admin', A.setup, false, ORG], ['admin/players', A.players, false, ORG], ['admin/teams', A.teams, false, ORG], ['admin/event/:id', A.eventAdmin, false, ORG], ['admin/oci', A.ociStorage, false, ADMIN],
  ['ref', R.myMatches, true, REF], ['score/:id', R.scoring, false, REF], ['captain', C.home, false, CAP], ['lineup/:id', C.lineup, false, CAP],
].map(([p, fn, live, roles]) => ({ re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, live, roles }));

let cleanup = null, cur = null;
function render() {
  cleanup?.(); cleanup = null;
  const path = location.hash.replace(/^#\/?/, '');
  cur = routes.find((r) => r.re.test(path)); const params = cur?.re.exec(path)?.groups || {};
  root.replaceChildren();
  if (!S.pub || !S.pub.tournament) { put(root, h('p', { class: 'mut' }, 'Loading…')); return; }
  document.getElementById('tname').textContent = S.pub.tournament.name;
  if (!cur) { put(root, h('p', null, 'Page not found')); } else if (!session.user && cur.fn !== login) { go('#/login'); }
  else if (cur.roles && !cur.roles.includes(session.user?.role)) { put(root, h('p', null, 'Please ', h('a', { href: '#/login' }, 'sign in'), ' with the right role to see this page.')); }
  else { try { const r = cur.fn(root, params); cleanup = typeof r === 'function' ? r : null; } catch (e) { console.error(e); put(root, h('p', { class: 'err' }, 'Something went wrong: ' + e.message)); } }
  nav(path);
}
function nav(path) {
  const u = session.user, links = [['#/', 'Live'], ['#/events', 'Events']];
  if (u?.role === 'organiser' || u?.role === 'admin') links.push(['#/admin', 'Setup'], ['#/admin/players', 'Players'], ['#/admin/teams', 'Teams'], ['#/captain', 'Line-ups']);
  if (u?.role === 'admin') links.push(['#/admin/oci', 'OCI Storage']);
  if (u && REF.includes(u.role)) links.push(['#/ref', 'Referee']);
  if (u?.role === 'captain') links.push(['#/captain', 'My team']);
  if (u) links.push(['#/results', 'Results']);
  const nv = document.getElementById('nav'); nv.replaceChildren(...links.map(([href, t]) => h('a', { href, class: ('#/' + path === href || (href !== '#/' && ('#/' + path).startsWith(href) && !(href === '#/admin' && path.startsWith('admin/players')))) ? 'on' : '' }, t)),
    u ? h('a', { href: '#/login', title: 'Sign out', onclick: async (e) => { e.preventDefault(); setSession(null, null); try { await load(); } catch { /* offline */ } go('#/login'); } }, 'Logout') : h('a', { href: '#/login' }, 'Sign in'));
  const who = document.getElementById('who');
  who.hidden = !u;
  if (u) {
    if (u.role === 'captain' && u.entryId) {
      const entry = S.pub.entries.find(e => e.id === u.entryId);
      who.textContent = entry ? entry.name : 'Captain';
    } else {
      who.textContent = u.role.charAt(0).toUpperCase() + u.role.slice(1);
    }
  }
}

function login(rootEl) {
  const u = session.user;
  if (u) {
    return put(rootEl, h('div', { class: 'card' }, h('h1', null, `Signed in as ${u.name}`), h('p', { class: 'mut' }, u.role), h('button', { class: 'btn', onclick: async () => { setSession(null, null); await load(); go('#/'); } }, 'Sign out')));
  }
  const f = h('form', { class: 'card login-card', onsubmit: async (e) => {
    e.preventDefault();
    const role = f.role.value;
    const teamId = f.team ? f.team.value : null;
    const username = role === 'captain' ? teamId : role;
    const password = f.password.value;
    const r = await run(() => api('POST', '/api/login', { username, password }));
    if (!r) return; setSession(r.token, r.user); await load();
    go({ organiser: '#/admin', referee: '#/ref', captain: '#/captain', admin: '#/admin', player: '#/' }[r.user.role] || '#/');
  } },
  h('div', { class: 'logo' }, '🏸'), h('h1', null, S.pub?.tournament?.name || 'Sign in'), h('p', { class: 'mut sub' }, 'Select your role and sign in'),
  h('div', { class: 'form' },
    h('label', null, 'Role', h('select', { name: 'role', required: true, onchange: (e) => {
      document.getElementById('team-select').style.display = e.target.value === 'captain' ? 'block' : 'none';
    } },
      h('option', { value: '' }, 'Select role'),
      h('option', { value: 'organiser' }, 'Organiser'),
      h('option', { value: 'referee' }, 'Referee'),
      h('option', { value: 'captain' }, 'Captain'),
      h('option', { value: 'player' }, 'Player'),
      h('option', { value: 'admin' }, 'Admin')
    )),
    h('div', { id: 'team-select', style: 'display:none' },
      h('label', null, 'Team', h('select', { name: 'team' },
        h('option', { value: '' }, 'Select team'),
        ...(S.pub?.teams || []).map(t => h('option', { value: t.id }, t.name))
      ))
    ),
    h('label', null, 'Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true, value: '123456' })),
    h('button', { class: 'btn' }, 'Sign in')
  ));
  put(rootEl, h('div', { class: 'login-wrap' }, f));
}

// ---------- Live updates ----------
let tm;
const changed = () => { if (cur?.live) render(); };
const refresh = () => { clearTimeout(tm); tm = setTimeout(async () => { try { await load(); changed(); } catch { /* offline */ } }, 120); };
function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = (e) => { const d = JSON.parse(e.data); if (d.t === 'match') { mergeMatch(d.match); changed(); } else refresh(); };
  es.onopen = () => { setNet(true); refresh(); };
  es.onerror = () => setNet(false);
}
function setNet(on) { document.getElementById('net').className = 'net' + (on ? '' : ' off'); }
window.addEventListener('online', () => { setNet(true); refresh(); });
window.addEventListener('offline', () => setNet(false));
const closeMenu = () => { document.getElementById('nav').classList.remove('open'); document.getElementById('burger').setAttribute('aria-expanded', 'false'); };
document.getElementById('burger').addEventListener('click', () => { const o = document.getElementById('nav').classList.toggle('open'); document.getElementById('burger').setAttribute('aria-expanded', String(o)); });
document.getElementById('nav').addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(); });
document.addEventListener('click', (e) => { if (!e.target.closest('.top')) closeMenu(); });
window.addEventListener('hashchange', () => { closeMenu(); window.scrollTo(0, 0); render(); });
window.addEventListener('rerender', render);

(async () => {
  render();
  try {
    await load();
  } catch (e) {
    if (e.status === 401) { setSession(null, null); await load().catch(() => {}); }
  }
  render(); connect();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
