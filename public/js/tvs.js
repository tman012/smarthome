// TV's: one card per room that has a TV, every TV drawn as the Family Room OLED on its stand, with what is playing on its screen.
// Playing rooms first, then paused, then off. A tap on a TV opens its remote (tvremote.js). The list comes from /api/tvs when the screen opens and again when a media
// player changes or the Plex movie changes (never on a timer); the progress bars count forward on the page.
import { esc, tileHtml } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { subscribe } from './store.js';
import { load } from './lazy.js';

let cache = { at: 0, v: null };
let flight = null;
export function fetchTvs(maxAge = 0) {
  if (cache.v && Date.now() - cache.at < maxAge) return Promise.resolve(cache.v);
  if (flight) return flight;
  flight = fetch('/api/tvs', { cache: 'no-store', credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && j.ok && Array.isArray(j.rooms)) { cache = { at: Date.now(), v: j }; warmTvArt(j); return j; } return null; })
    .catch(() => null)
    .finally(() => { flight = null; });
  return flight;
}

// A Home Assistant TV's picture is a frame the TV takes when asked, which can take a few seconds the first time. Ask for the pictures of
// the TVs that are on as soon as the list arrives, so the server and the browser have them by the time a card draws.
const warmed = new Set();
function warmTvArt(j) {
  for (const c of (j && j.rooms) || []) {
    if (c.state === 'off' || !okArt(c.art) || warmed.has(c.art)) continue;
    warmed.add(c.art);
    const i = new Image();
    i.decoding = 'async';
    i.src = c.art;
  }
}
// The picture fades in over the card's own gradient once it has loaded; one that fails to load is dropped, never left as a black screen.
function bindArt(root) {
  for (const img of root.querySelectorAll('.tvc-screen img')) {
    if (img.complete && img.naturalWidth) img.classList.add('in');
    else {
      img.addEventListener('load', () => img.classList.add('in'), { once: true });
      img.addEventListener('error', () => img.remove(), { once: true });
    }
  }
}

const clock = (s) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const x = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const okArt = (p) => (typeof p === 'string' && /^\/api\/(media\/|luma\/img\/plex\?)/.test(p) ? p : '');

const EQ = '<span class="tvc-eq"><i></i><i></i><i></i><i></i></span>';
const PAUSE = '<span class="tvc-eq pause"><i></i><i></i></span>';
const ROOM_LOOK = {
  family_room: ['#2e1d17', '#1d120e', '226,214,196'],
  master_bedroom: ['#1f2733', '#12171f', '86,112,196'],
  living_room: ['#2f2418', '#1c140c', '240,190,90'],
  office: ['#1c2b2a', '#111a19', '120,150,150'],
};
const LOOKS = Object.values(ROOM_LOOK);
function look(room) {
  if (ROOM_LOOK[room]) return ROOM_LOOK[room];
  let h = 0;
  for (const ch of room) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return LOOKS[h % LOOKS.length];
}

function cardHtml(c) {
  const on = c.state !== 'off';
  const [w1, w2, g] = look(c.room);
  const art = okArt(c.art);
  const pct = c.dur ? Math.min(1, c.pos / c.dur) : 0;
  const osd = on && c.title
    ? `<div class="tvc-osd"><b>${esc(c.title)}</b>${c.sub ? `<span>${esc(c.sub)}</span>` : ''}${c.dur ? `<div class="tvc-pr"><div class="tvc-bar"><i style="transform:scaleX(${pct.toFixed(4)})"></i></div><em>-${clock(c.dur - c.pos)}</em></div>` : ''}</div>`
    : '';
  const screen = on
    ? `<div class="tvc-screen${c.state === 'paused' ? ' paused' : ''}${art ? '' : ' noart'}">${tileHtml(c)}${art ? `<img src="${esc(art)}" alt="" decoding="async">` : ''}<i class="tvc-tint"></i>${c.state === 'paused' ? '<i class="tvc-pausemark"></i>' : ''}${osd}<i class="tvc-glare"></i></div>`
    : '<div class="tvc-screen off"><i class="tvc-glare"></i></div>';
  const chip = c.state === 'playing' ? `<span class="tvc-chip on">${EQ}Playing</span>` : c.state === 'paused' ? `<span class="tvc-chip">${PAUSE}Paused</span>` : '<span class="tvc-chip off">Off</span>';
  const app = on && c.app ? `<span class="tvc-app">${c.ab ? `<i class="tvc-ab ${esc(c.ab)}"></i>` : ''}${esc(c.app)}</span>` : '<span></span>';
  const time = on && c.dur ? `<span class="tvc-time" data-tvc-time>${c.state === 'paused' ? 'Paused at ' : ''}${clock(c.pos)} / ${clock(c.dur)}</span>` : '<span></span>';
  return `<div class="tvc" role="button" tabindex="0" aria-label="${esc(c.name)}" data-room="${esc(c.room)}" data-name="${esc(c.name)}" data-state="${esc(c.state)}" data-pos="${Math.round(c.pos)}" data-dur="${Math.round(c.dur)}">
    <div class="tvc-scene${on ? '' : ' dark'}" style="--w1:${w1};--w2:${w2};--g:${g}"><i class="tvc-glow"></i><i class="tvc-cons"></i>
      <div class="tvc-tv"><div class="tvc-frame">${screen}<i class="tvc-led"></i></div><div class="tvc-stand"><i class="neck"></i><i class="base"></i></div></div></div>
    <div class="tvc-meta"><div class="r1"><b>${esc(c.name)}</b>${chip}</div><div class="r2">${app}${time}</div></div></div>`;
}

// The Home hub's TV's tile: a small TV whose screen shows the first playing room's picture, with "N Playing" (or "All off") on it.
export function paintMiniScreen(el, j) {
  if (!el || !j) return;
  const c = j.playing ? j.rooms.find((x) => x.state === 'playing') : null;
  const art = c ? okArt(c.art) : '';
  const sig = `${j.playing}|${c ? c.room : ''}|${art}`;
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.className = `tvc-screen${c ? (art ? '' : ' noart') : ' off'}`;
  const chip = j.playing ? `<span class="htv-chip">${EQ}${Number(j.playing) || 0} Playing</span>` : '<span class="htv-chip off">All off</span>';
  el.innerHTML = `${art ? `<img src="${esc(art)}" alt="" decoding="async">` : ''}${c ? '<i class="tvc-tint"></i>' : ''}<i class="tvc-glare"></i>${chip}`;
  bindArt(el.parentNode);
}

export function openTvs() {
  const html = `
    <div class="hub-bg hub-bg-home" data-hub-bg><img src="/img/wallpaper-blur.jpg" alt="" decoding="async"></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow("TV's")}
    <div class="tvc-count" data-tvc-count hidden></div>
    <div class="tvc-grid" data-tvc-grid></div>`;
  const sheet = openSheet({ cls: 'hub tvs', label: "TV's", html, page: true });
  bindBack(sheet);
  const el = sheet.el;
  const img = el.querySelector('[data-hub-bg] img');
  if (img) { const show = () => img.classList.add('in'); if (img.complete) show(); else img.addEventListener('load', show, { once: true }); }
  const grid = el.querySelector('[data-tvc-grid]');
  const count = el.querySelector('[data-tvc-count]');
  let sig = '';
  let anchor = performance.now();
  let tick = 0;

  const paint = (j) => {
    if (!el.isConnected || !j) return;
    const next = JSON.stringify(j.rooms.map((c) => [c.room, c.state, c.title, c.sub, c.app, c.ab, c.art, c.dur]));
    anchor = performance.now();
    if (next !== sig) {
      sig = next;
      grid.innerHTML = j.rooms.length ? j.rooms.map(cardHtml).join('') : `<p class="tvc-empty">No TV's</p>`;
      bindArt(grid);
    } else {
      for (const card of grid.querySelectorAll('.tvc')) {
        const c = j.rooms.find((x) => x.room === card.dataset.room);
        if (c) { card.dataset.pos = String(Math.round(c.pos)); card.dataset.dur = String(Math.round(c.dur)); }
      }
    }
    count.hidden = false;
    count.innerHTML = j.playing ? `${EQ}${j.playing} Playing` : 'All off';
    run();
  };
  const run = () => {
    clearTimeout(tick);
    tick = 0;
    if (!el.isConnected || document.hidden) return;
    const dt = (performance.now() - anchor) / 1000;
    let live = false;
    for (const card of grid.querySelectorAll('.tvc[data-state="playing"]')) {
      const dur = Number(card.dataset.dur);
      if (!dur) continue;
      live = true;
      const pos = Math.min(dur, Number(card.dataset.pos) + dt);
      const fill = card.querySelector('.tvc-bar i');
      const left = card.querySelector('.tvc-pr em');
      const time = card.querySelector('[data-tvc-time]');
      if (fill) fill.style.transform = `scaleX(${(pos / dur).toFixed(4)})`;
      if (left) left.textContent = `-${clock(dur - pos)}`;
      if (time) time.textContent = `${clock(pos)} / ${clock(dur)}`;
    }
    if (live) tick = setTimeout(run, 1000);
  };

  // A tap on a TV opens that room's remote full screen; Back there returns to this grid.
  const openCard = (card) => {
    if (!card) return;
    const j = cache.v;
    const seed = j && j.rooms.find((x) => x.room === card.dataset.room);
    import('./tvremote.js').then((m) => m.openRemote(card.dataset.room, card.dataset.name || '', seed ? { state: seed.state, title: seed.title, sub: seed.sub, app: seed.app, ab: seed.ab, art: seed.art, pos: seed.pos, dur: seed.dur } : undefined)).catch((err) => console.error(err));
  };
  grid.addEventListener('click', (e) => openCard(e.target.closest('.tvc')));
  grid.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('tvc')) { e.preventDefault(); openCard(e.target); } });

  fetchTvs(3000).then(paint);
  // A player change asks for the list again. The request waits until the last list is a few seconds old but is never dropped (an event inside
  // that window used to be answered from the old list and then forgotten, so a quick second change stayed on screen as the first).
  let soonT = 0;
  const soon = () => {
    if (soonT) return;
    soonT = setTimeout(() => { soonT = 0; if (el.isConnected && !document.hidden) fetchTvs(0).then(paint); }, Math.max(300, 3000 - (Date.now() - cache.at)));
  };
  const off = subscribe((type, id) => {
    if (!el.isConnected) { off(); return; }
    if (type === 'entity' && typeof id === 'string' && id.startsWith('media_player.')) soon();
  });
  // A TV's screen can change with no event at all (a channel change inside an app): while this screen is open and the page is visible,
  // and a TV is on, look again every 5 s. Nothing runs when the page is hidden or the screen is closed.
  const poll = setInterval(() => {
    if (!el.isConnected) { clearInterval(poll); return; }
    if (document.hidden || !cache.v || !cache.v.rooms.some((c) => c.state !== 'off')) return;
    fetchTvs(0).then(paint);
  }, 5000);
  let movieKey = null;
  load('moviepl').then((m) => {
    m.initMovieNow();
    const stop = m.onMovieNow((n) => {
      if (!el.isConnected) { stop(); return; }
      const key = n ? `${n.rk}|${n.state}` : '';
      if (movieKey === null) { movieKey = key; return; }
      if (key !== movieKey) { movieKey = key; fetchTvs(0).then(paint); }
    });
  }).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (!document.hidden && el.isConnected) { fetchTvs(3000).then(paint); run(); } });
  return sheet;
}
