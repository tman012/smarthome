// Top-right bell and the notifications popover on the idle Home screen.
import { load } from './lazy.js';

const $ = (id) => document.getElementById(id);
let items = [];
let unread = 0;
let open = false;
let seenOpen = [];
let pollTimer = 0;
let bound = false;

function when(ts) {
  const d = new Date(Number(ts) || 0);
  if (!d.getTime()) return '';
  const now = new Date();
  const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const today = now.toDateString();
  if (d.toDateString() === today) return `Today ${t}`;
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${t}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${t}`;
}

function paintBell() {
  const btn = $('bellBtn');
  const badge = $('bellBadge');
  if (!btn) return;
  const onHome = !document.body.dataset.view || document.body.dataset.view === 'home';
  btn.hidden = !onHome;
  if (!badge) return;
  if (unread > 0) {
    badge.hidden = false;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  } else {
    badge.hidden = true;
    badge.textContent = '';
  }
}

function rowHtml(it) {
  const art = it.art ? `<img src="${escapeHtml(it.art)}" alt="" width="64" height="96">` : '<span class="n-ph"></span>';
  const sub = [it.subtitle, it.tag ? `<em>${escapeHtml(it.tag)}</em>` : ''].filter(Boolean).join(' ');
  return `<button type="button" class="n-row" data-nid="${escapeHtml(it.id)}">${art}<span class="n-meta"><b>${escapeHtml(it.title)}</b><span class="n-sub">${sub}</span><span class="n-when">${escapeHtml(when(it.ts))}</span></span></button>`;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function paintPop() {
  const pop = $('nPop');
  if (!pop) return;
  pop.innerHTML = items.map(rowHtml).join('');
}

function closePop() {
  const pop = $('nPop');
  if (pop) pop.hidden = true;
  const wasOpen = open;
  open = false;
  document.removeEventListener('pointerdown', onOut, true);
  if (wasOpen) markViewed();
}

function onOut(e) {
  const pop = $('nPop');
  const btn = $('bellBtn');
  if (pop && pop.contains(e.target)) return;
  if (btn && btn.contains(e.target)) return;
  closePop();
}

async function markViewed() {
  const ids = seenOpen.slice();
  seenOpen = [];
  if (!ids.length) return;
  try {
    await fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ all: true }),
    });
  } catch { /* keep local */ }
  for (const it of items) if (ids.includes(it.id)) it.read = true;
  unread = 0;
  items = [];
  paintBell();
}

async function markOne(id) {
  try {
    await fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ id }),
    });
  } catch { /* keep local */ }
}

async function refresh() {
  try {
    const res = await fetch('/api/notifications', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    if (!j || j.ok === false) return;
    items = Array.isArray(j.items) ? j.items : [];
    unread = Number(j.unread) || items.filter((x) => !x.read).length;
    paintBell();
    if (open) paintPop();
  } catch { /* calm idle if the API is down */ }
}

function openPop() {
  const pop = $('nPop');
  if (!pop) return;
  paintPop();
  pop.hidden = false;
  open = true;
  seenOpen = items.map((it) => it.id);
  document.addEventListener('pointerdown', onOut, true);
}

async function onRow(id) {
  const it = items.find((x) => x.id === id);
  closePop();
  if (it) await markOne(it.id);
  unread = Math.max(0, unread - 1);
  items = items.filter((x) => x.id !== id);
  paintBell();
  const action = it && it.action;
  if (action && action.kind === 'movie' && action.rk) {
    load('media').then((m) => m.openMedia({ kind: 'movie', rk: String(action.rk) })).catch((err) => console.error(err));
  }
}

export function initNotifications() {
  if (bound) return;
  bound = true;
  const btn = $('bellBtn');
  const pop = $('nPop');
  if (btn) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (open) closePop();
      else openPop();
    });
  }
  if (pop) {
    pop.addEventListener('click', (e) => {
      const row = e.target.closest('[data-nid]');
      if (!row) return;
      onRow(row.dataset.nid);
    });
  }
  document.addEventListener('sh:room', () => {
    if (document.body.dataset.view !== 'home') closePop();
    paintBell();
  });
  refresh();
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 60 * 1000);
  if (pollTimer.unref) pollTimer.unref();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}

export const __shNotes = { refresh, paintBell };
