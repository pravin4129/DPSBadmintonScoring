export const session = { token: localStorage.getItem('token'), user: JSON.parse(localStorage.getItem('user') || 'null') };
export function setSession(token, user) {
  session.token = token; session.user = user;
  token ? (localStorage.setItem('token', token), localStorage.setItem('user', JSON.stringify(user))) : (localStorage.removeItem('token'), localStorage.removeItem('user'));
}

function add(el, kids) { for (const k of kids.flat(9)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k)); }
export const put = (el, ...kids) => { add(el, kids); return el; };
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  add(el, kids);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);

export async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(session.token ? { Authorization: 'Bearer ' + session.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || res.statusText); e.status = res.status; e.data = data; throw e; }
  return data;
}

let toastTimer;
export function toast(msg, err) {
  let t = $('#toast'); if (!t) { t = h('div', { id: 'toast' }); document.body.append(t); }
  t.textContent = msg; t.className = 'show' + (err ? ' err' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), err ? 5000 : 2200);
}
export const fail = (e) => toast(e.data?.errors ? e.message + ': ' + e.data.errors.map((x) => x.msg).join('; ') : e.data?.refs ? e.message + ': ' + e.data.refs.join(', ') : e.message, true);
export const run = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) toast(okMsg); return r ?? true; } catch (e) { fail(e); return null; } };

export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  if (!head) return [];
  const keys = head.map((k) => k.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}
const csvCell = (v) => { v = String(v ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
export const toCsv = (head, rows) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
export function download(name, text, type = 'text/csv') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove();
}
export const fmtTime = (t) => (t ? new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export const el2 = (tag, cls, ...k) => h(tag, { class: cls }, ...k);
