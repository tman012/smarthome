// A room page's TV: when the room has a TV (the TV's settings room map), a big OLED of it fills the right half of the room page with what is
// on its screen (the same /api/tvs picture as the TV's screen) and a state chip; a tap opens the full-screen remote (tvremote.js).
// The list is read when the room opens, on a player change (never dropped), and every 5 seconds while this room page is showing and the page is
// visible. Nothing runs when the page is hidden or another screen is open.
import { esc, tileHtml } from './util.js';
import { subscribe } from './store.js';
import { fetchTvs } from './tvs.js';

const KEY = 'sh.tvrooms';
const EQ = '<span class="tvc-eq"><i></i><i></i><i></i><i></i></span>';
const PAUSE = '<span class="tvc-eq pause"><i></i><i></i></span>';
const okArt = (p) => (typeof p === 'string' && /^\/api\/(media\/|luma\/img\/plex\?)/.test(p) ? p : '');
const LOOK = { family_room: '226,214,196', master_bedroom: '86,112,196', living_room: '240,190,90', office: '120,150,150' };
const clock = (s) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const x = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const srcHtml = (c) => (c.ab ? `<span class="tvr-src icon" role="img" aria-label="${esc(c.app || '')}"><i class="tvc-ab ${esc(c.ab)}"></i></span>` : c.app ? `<span class="tvr-src">${esc(c.app)}</span>` : '');
const progHtml = (c) => {
  if (c.state === 'off' || !c.dur) return '';
  const pct = Math.min(1, (c.pos || 0) / c.dur);
  return `<div class="tvr-prog" data-prog><span data-pos>${clock(c.pos || 0)}</span><div class="bar"><i data-bar style="transform:scaleX(${pct.toFixed(4)})"></i></div><span>${clock(c.dur)}</span></div>`;
};

// The rooms that have a TV, remembered so the next visit lays the page out before the list arrives.
export function knownTvRooms() {
  try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((k) => typeof k === 'string') : []; } catch { return []; }
}
const remember = (j) => {
  try { localStorage.setItem(KEY, JSON.stringify(((j && j.rooms) || []).map((c) => c.room))); } catch { /* storage unavailable: the page just lays out after the list */ }
};

let host = null; // the room page's TV container (#rtv)
let room = '';
let onLayout = () => {};
let sig = '';
let poll = 0;
let has = false;
let soonT = 0;
let off = null;
let tick = 0;
let anchor = 0;

function html(c) {
  const on = c.state !== 'off';
  const art = okArt(c.art);
  const g = LOOK[c.room] || '226,214,196';
  const chip = c.state === 'playing' ? `<span class="tvc-chip on">${EQ}Playing</span>` : c.state === 'paused' ? `<span class="tvc-chip">${PAUSE}Paused</span>` : '<span class="tvc-chip off">Off</span>';
  const screen = on
    ? `<div class="tvc-screen${c.state === 'paused' ? ' paused' : ''}${art ? '' : ' noart'}">${tileHtml(c)}${art ? `<img src="${esc(art)}" alt="" decoding="async">` : ''}<i class="tvc-fade"></i>${c.state === 'paused' ? '<i class="tvc-pausemark"></i>' : ''}${progHtml(c)}<i class="tvc-glare"></i></div>`
    : '<div class="tvc-screen off"><i class="tvc-glare"></i></div>';
  const title = on ? (c.title || '') : '';
  const meta = (title || (c.sub && on)) ? `<div class="rtv-np">${title ? `<h1>${esc(title)}</h1>` : ''}${c.sub && on ? `<div class="sub">${esc(c.sub)}</div>` : ''}</div>` : '';
  return `<div class="rtv-card" role="button" tabindex="0" aria-label="${esc(c.name)}" data-room="${esc(c.room)}" data-name="${esc(c.name)}" data-tv-pos="${Math.round(c.pos || 0)}" data-tv-dur="${Math.round(c.dur || 0)}" data-state="${esc(c.state)}" style="--g:${g}"><i class="tvc-glow"></i><div class="rtv-chip">${chip}${on ? srcHtml(c) : ''}</div><div class="rtv-tv"><div class="tvc-frame">${screen}</div></div>${meta}</div>`;
}

function bindArt() {
  for (const img of host.querySelectorAll('.tvc-screen img')) {
    if (img.complete && img.naturalWidth) img.classList.add('in');
    else {
      img.addEventListener('load', () => img.classList.add('in'), { once: true });
      img.addEventListener('error', () => img.remove(), { once: true }); // a picture that fails is dropped, never left black
    }
  }
}

function run() {
  clearTimeout(tick); tick = 0;
  if (!host || document.hidden) return;
  const card = host.querySelector('.rtv-card');
  if (!card || card.dataset.state !== 'playing') return;
  const dur = Number(card.dataset.tvDur);
  if (!dur) return;
  const pos = Math.min(dur, Number(card.dataset.tvPos) + (performance.now() - anchor) / 1000);
  const bar = host.querySelector('.tvr-prog [data-bar]');
  const t = host.querySelector('.tvr-prog [data-pos]');
  if (bar) bar.style.transform = `scaleX(${(pos / dur).toFixed(4)})`;
  if (t) t.textContent = clock(pos);
  tick = setTimeout(run, 1000);
}

function paint(j) {
  if (!host || !j) return;
  remember(j);
  const c = (j.rooms || []).find((x) => x.room === room);
  if (!c) { has = false; clearInterval(poll); poll = 0; clearTimeout(tick); tick = 0; if (sig !== '-') { sig = '-'; host.textContent = ''; host.hidden = true; } onLayout(false); return; } // no TV here: the page keeps its own layout and nothing polls
  has = true;
  if (!poll) poll = setInterval(refresh, 5000);
  onLayout(true);
  host.hidden = false;
  const next = JSON.stringify([c.room, c.state, c.title, c.sub, c.app, c.ab, c.art, c.dur]);
  if (next === sig) {
    const card = host.querySelector('.rtv-card');
    if (card) { card.dataset.tvPos = String(Math.round(c.pos || 0)); card.dataset.tvDur = String(Math.round(c.dur || 0)); }
    anchor = performance.now();
    run();
    return;
  }
  sig = next;
  host.innerHTML = html(c);
  anchor = performance.now();
  bindArt();
  run();
}

const refresh = () => { if (host && !document.hidden && !document.querySelector('.sheet.tvr, .sheet.tvs')) fetchTvs(0).then(paint); }; // a TV's screen or remote on top has its own
const soon = () => {
  if (soonT || !host || !has) return;
  soonT = setTimeout(() => { soonT = 0; refresh(); }, 1500);
};

function open() {
  const card = host && host.querySelector('.rtv-card');
  if (!card) return;
  const j = { room: card.dataset.room, name: card.dataset.name || '' };
  fetchTvs(60000).then((list) => {
    const seed = list && list.rooms.find((x) => x.room === j.room);
    return import('./tvremote.js').then((m) => m.openRemote(j.room, j.name, seed ? { state: seed.state, title: seed.title, sub: seed.sub, app: seed.app, ab: seed.ab, art: seed.art, pos: seed.pos, dur: seed.dur } : undefined));
  }).catch((err) => console.error(err));
}

let wired = null;
const bound = new WeakSet();
// Shows the TV of this room (or lays the page out without one when the room has none). Safe to call again on every render.
export function attach(el, roomKey, layoutFn) {
  onLayout = layoutFn || onLayout;
  if (host === el && room === roomKey) return; // called on every render of the room page: nothing to do again
  if (host !== el) {
    host = el;
    sig = '';
    if (!bound.has(el)) {
      bound.add(el);
      el.addEventListener('click', (e) => { if (e.target.closest('.rtv-card')) open(); });
      el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('rtv-card')) { e.preventDefault(); open(); } });
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    wired = () => { if (!document.hidden) { refresh(); run(); } };
    document.addEventListener('visibilitychange', wired);
  }
  if (room !== roomKey) { room = roomKey; sig = ''; host.textContent = ''; }
  if (!off) off = subscribe((type, id) => { if (type === 'entity' && typeof id === 'string' && /^(media_player|remote)\./.test(id)) soon(); });
  refresh();
}

// Leaving the room page (Home, another screen): nothing keeps running.
export function detach() {
  clearInterval(poll); poll = 0;
  clearTimeout(soonT); soonT = 0;
  clearTimeout(tick); tick = 0;
  if (off) { off(); off = null; }
  if (host && wired) { document.removeEventListener('visibilitychange', wired); wired = null; }
  if (host) { host.textContent = ''; host.hidden = true; }
  host = null; room = ''; sig = ''; has = false;
}
