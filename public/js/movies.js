// Movies: the page inside the shell, beside the permanent sidebar, on the app-wide background.
// Landing: a featured hero (the newest Recently Released title), Continue Watching (the owner's own On Deck), New Releases and Recently
// Added, each tile plain artwork with the title and year underneath. The top-right magnifier searches the Plex movie libraries and the
// grid button opens Browse All; both show results in the same tile style and a tap opens the details. Details: poster, title, meta,
// picture and sound badges, synopsis, Play Movie, Trailer, cast and crew. Where do you want to watch: the TV rooms from the existing
// play-to-room list, each on the same room photo the Home screen uses (custom uploads included). Now Playing: the owner's movie from
// Plex with the room's controls.
// Every title, row, picture, badge and person comes from Plex (/api/luma/movies/home, /movies/search, /movies/browse, /movie/<rk>);
// playback hand-off is the existing POST /api/luma/play. Nothing is read from Luma's catalog.
import { esc } from './util.js';
import { roomPhotoUrl, setRoomImages } from './room-photos.js';
import { store } from './store.js';
import { sendToRoom } from './movies-send.js';
import { railHtml } from './movies-rail.js';
import { detailsRefHtml, dropBlankCast } from './movies-details-ref.js'; // MOCKUP ONLY

const API = '/api/luma';
const LS_ROOM = 'sh.media.room';
const okImg = (p) => (typeof p === 'string' && p.startsWith(`${API}/img/plex?`) ? p : '');
const withW = (p, w) => { const u = okImg(p); return u ? (/[?&]w=/.test(u) ? u.replace(/([?&]w=)\d+/, `$1${w}`) : `${u}&w=${w}`) : ''; };
const slug = (s) => String(s || '').toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const P = {
  clap: '<path d="M4 10h16v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="m4 10-.6-3.2a1.4 1.4 0 0 1 1.1-1.6l12.8-2.4a1.4 1.4 0 0 1 1.6 1.1L19.5 7 4 10z"/><path d="m8.2 4.4 2.2 4.1M12.9 3.6l2.2 4.1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
  play: '<path d="M7 4.8v14.4a.8.8 0 0 0 1.2.7l11.3-7.2a.8.8 0 0 0 0-1.4L8.2 4.1A.8.8 0 0 0 7 4.8z" fill="currentColor" stroke="none"/>',
  star: '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  more: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  warn: '<path d="M12 6.5v7M12 17.4v.2"/>',
  check: '<path d="m6.5 12.5 3.6 3.6 7.4-8"/>',
  tv: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8 20.5h8"/>',
  trailer: '<rect x="3" y="8" width="18" height="12.5" rx="1.8"/><path d="m3.3 8-.5-2.6 15.6-2.9.5 2.6M7.6 4.6l2 3.1M12.4 3.7l2 3.1"/><path d="m10.5 11.6 4 2.6-4 2.6z" fill="currentColor"/>',
  rew: '<path d="M11.5 6.5v11L3.5 12zM20.5 6.5v11l-8-5.5z" fill="currentColor" stroke="none"/>',
  fwd: '<path d="M12.5 6.5v11l8-5.5zM3.5 6.5v11l8-5.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5.5v13M16 5.5v13" stroke-width="3.2"/>',
  vol: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.2 6.5a8 8 0 0 1 0 11"/>',
  cc: '<rect x="3.5" y="5" width="17" height="12.5" rx="2.4"/><path d="M10.4 10a2 2 0 1 0 0 2.6M16.4 10a2 2 0 1 0 0 2.6"/><path d="M10 17.5 12 20l2-2.5"/>',
  audio: '<path d="M4 10v4M7.5 7v10M11 4.5v15M14.5 8v8M18 6v12M21 10.5v3"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2V16h5v-.1c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
  remote: '<rect x="7.5" y="2.5" width="9" height="19" rx="3"/><circle cx="12" cy="8" r="1.8"/><path d="M12 13v.1M12 16.5v.1"/>',
  power: '<path d="M12 3.5v8"/><path d="M7 6.5a7.5 7.5 0 1 0 10 0"/>',
};
const ic = (n, cls = '') => `<svg class="mv-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
// The Plex chevron stands in until Settings > App Logos (v2.9.195) has the app's own logo.
const PLEX_MARK = '<svg class="mv-app" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="5.5" fill="#1F1F1F"/><path d="M8.6 5.2h3.9l4.1 6.8-4.1 6.8H8.6l4.1-6.8z" fill="#E5A00D"/></svg>';

const runtime = (m) => (m && m.runtime ? `${Math.floor(m.runtime / 60) ? `${Math.floor(m.runtime / 60)}h ` : ''}${m.runtime % 60}m` : '');
const metaLine = (m, order = 'yrt') => (order === 'yrt' ? [m.year, m.rating, runtime(m)] : [m.year, runtime(m), m.rating]).filter(Boolean).map((x) => esc(String(x))).join('<i class="mv-dot">·</i>');
function badges(q) {
  if (!q) return '';
  const b = [];
  if (q.uhd) b.push('<span class="mv-bdg k">4K</span>');
  if (q.dv) b.push('<span class="mv-bdg"><svg viewBox="0 0 24 16" aria-hidden="true"><path d="M2 2h4.5a6 6 0 0 1 0 12H2zM22 2h-4.5a6 6 0 0 0 0 12H22z" fill="currentColor"/></svg>Dolby Vision</span>');
  else if (q.hdr) b.push('<span class="mv-bdg">HDR</span>');
  if (q.atmos) b.push('<span class="mv-bdg"><svg viewBox="0 0 24 16" aria-hidden="true"><path d="M2 2h4.5a6 6 0 0 1 0 12H2zM22 2h-4.5a6 6 0 0 0 0 12H22z" fill="currentColor"/></svg>Atmos</span>');
  return b.join('');
}
const clock = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const getJ = async (p) => { const r = await fetch(p, { credentials: 'same-origin' }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

let S = null;

// Details, Where do you want to watch and Now Playing are full-bleed: the sidebar leaves while they are up and returns with the landing page.
function setFull(on) { document.documentElement.classList.toggle('mv-full', !!on); }
// A long title keeps the reference's wide letter spacing as far as it fits, then tightens it and, last, the size.
function fit(el) {
  if (!el || !el.clientWidth) return;
  el.style.letterSpacing = ''; el.style.fontSize = '';
  const avail = el.clientWidth;
  let ls = parseFloat(getComputedStyle(el).letterSpacing) || 0; const fs0 = parseFloat(getComputedStyle(el).fontSize);
  let guard = 0;
  while (el.scrollWidth > avail + 1 && ls > fs0 * 0.1 && guard++ < 60) { ls -= fs0 * 0.01; el.style.letterSpacing = `${ls}px`; }
  let fs = fs0;
  while (el.scrollWidth > avail + 1 && fs > fs0 * 0.55 && guard++ < 120) { fs -= 1; el.style.fontSize = `${fs}px`; }
}
const fitAll = (root) => root.querySelectorAll('[data-fit]').forEach(fit);

// The TV device each room's player is (the device groups in lib/tvs.js); the app is the room's Plex service from the play-to-room list.
const DEVICE = { family_room: 'Shield TV', foyer: 'Shield TV', living_room: 'Google TV', master_bedroom: 'Google TV', basement: 'Google TV' };
// The Family Room plays through Plezy on its SHIELD; every other Plex room plays in the Plex app.
const APP = { family_room: 'Plezy' };

function card(it, { progress = true } = {}) {
  const art = withW(it.art, 780) || withW(it.poster, 342);
  const prog = progress && it.progress != null ? `<span class="mv-prog"><i style="width:${Math.max(3, Math.round(it.progress * 100))}%"></i></span>` : '';
  return `<button type="button" class="mv-card${prog ? ' has-prog' : ''}" data-rk="${esc(it.rk)}" aria-label="${esc(it.title)}">
    <span class="mv-card-img"${art ? ` style="background-image:url('${esc(art)}')"` : ''}></span>
    <span class="mv-card-cap"><b>${esc(it.title)}</b><i>${esc(it.sub || it.year || '')}</i></span>${prog}</button>`;
}
// Every rail: the Continue Watching tile size, up to 10 movies, then a View All tile (public/js/movies-rail.js).
const row = (title, items, opts = {}) => railHtml({ title, items, key: slug(title), esc, ic, card, ...opts });

function landingHtml(d) {
  const h = d.hero;
  const hero = h ? `<section class="mv-hero" data-rk="${esc(h.rk)}">
      <span class="mv-hero-img" style="background-image:url('${esc(withW(h.backdrop, 1280))}')"></span>
      <div class="mv-hero-body"><h2 class="mv-caps hero" data-fit>${esc(h.title)}</h2>
        <div class="mv-meta">${metaLine(h)}<span class="mv-bdgs">${badges(h.quality)}</span></div>
        <div class="mv-acts"><button type="button" class="mv-btn pri" data-play="${esc(h.rk)}">${ic('play')}<span>Play</span></button><button type="button" class="mv-btn" data-rk="${esc(h.rk)}">${ic('info')}<span>Details</span></button></div>
      </div></section>` : '';
  return `<div class="mv-page mv-landing">
    <header class="mv-head"><h1>${ic('clap')}<span>Movies</span></h1><div class="mv-head-btns"><button type="button" class="mv-round" data-search aria-label="Search">${ic('search')}</button><button type="button" class="mv-round" data-all="browse" aria-label="Browse">${ic('grid')}</button></div></header>
    ${hero}
    ${row('Continue Watching', d.continue)}
    ${row('New Releases', d.released, { progress: false })}
    ${row('Recently Added', d.recent, { progress: false })}
  </div>`;
}

function personHtml(p) {
  const photo = typeof p.photo === 'string' && p.photo.startsWith('/api/') ? p.photo : '';
  const role = p.role || p.job || '';
  return `<div class="mv-person"><span class="mv-face"${photo ? ` style="background-image:url('${esc(photo)}')"` : ''}>${photo ? '' : esc(String(p.name).split(/\s+/).map((w) => w[0]).slice(0, 2).join(''))}</span><b>${esc(String(p.name).replace(/\s+/, '\n'))}</b>${role ? `<em>${esc(role)}</em>` : ''}</div>`;
}
// Six people for the Cast & Crew row: the ones Plex has a photo for, actors first, then crew (the director).
function castPick(m) {
  const all = (m.cast || []).filter((p) => p && p.name);
  const withPhoto = all.filter((p) => p.photo);
  const actors = withPhoto.filter((p) => !p.job);
  const crew = withPhoto.filter((p) => p.job);
  return [...actors, ...crew].slice(0, 8);
}
function detailsHtml(m) {
  const shown = castPick(m);
  return `<div class="mv-page mv-details">
    <span class="mv-bd" style="background-image:url('${esc(withW(m.backdrop, 1280))}')"></span>
    <button type="button" class="mv-round back" data-back aria-label="Back">${ic('back')}</button><span class="mv-kicker">MOVIES</span>
    <h2 class="mv-caps big" data-fit>${esc(m.title)}</h2>
    <div class="mv-acts"><button type="button" class="mv-btn pri lg" data-play="${esc(m.rk)}">${ic('play')}<span>Watch</span></button>${m.plexTrailer ? `<button type="button" class="mv-btn lg trl" data-trailer="${esc(m.plexTrailer)}">${ic('trailer')}<span>Trailer</span></button>` : ''}<button type="button" class="mv-btn lg txt" data-info>${ic('info')}<span>Info</span></button><button type="button" class="mv-btn lg txt" data-reviews><span>Reviews</span></button></div>
    ${shown.length ? `<section class="mv-cast"><div class="mv-people">${shown.map(personHtml).join('')}</div></section>` : ''}
  </div>`;
}

// The TV rooms of the existing play-to-room list, in the Settings > Play To order with hidden rooms left out, and only rooms with a
// working player. Each card is the room's Home photo (roomPhotoUrl, so a custom upload wins).
async function watchRooms() {
  const [raw, imgs] = await Promise.all([getJ(`${API}/rooms`).catch(() => null), getJ('/api/room-images').catch(() => null)]);
  if (imgs && imgs.images) setRoomImages(imgs.images);
  const st = (store.settings && store.settings.playTo) || { order: [], hidden: [] };
  const hide = new Set(st.hidden || []);
  let rooms = ((raw && raw.rooms) || []).filter((r) => !hide.has(r.id) && r.devices.some((x) => x.available));
  if (st.order && st.order.length) { const rank = (id) => { const i = st.order.indexOf(id); return i < 0 ? st.order.length : i; }; rooms = rooms.slice().sort((a, b) => rank(a.id) - rank(b.id)); }
  return rooms.map((r) => {
    const key = slug(r.name);
    const dev = r.devices.find((x) => x.available);
    const app = dev && dev.services.some((s) => s.type === 'plex') ? 'Plex' : (dev && dev.services.some((s) => s.type === 'kodi') ? 'Kodi' : '');
    return { id: r.id, name: r.name, default: !!r.default, photo: roomPhotoUrl({ key, name: r.name }), line: [DEVICE[key] || 'TV', APP[key] || app].filter(Boolean).join(' · ') };
  });
}
function whereHtml(m, rooms, sel) {
  const rows = Math.max(1, Math.ceil(rooms.length / 2));
  const rh = Math.min(179, Math.floor((730 - 211 - 28 - (rows - 1) * 20) / rows));
  const sh = 211 + rows * rh + (rows - 1) * 20 + 28;
  return `<div class="mv-modal" data-modal role="dialog" aria-modal="true" aria-label="Where do you want to watch?">
    <div class="mv-sheet" style="--rh:${rh}; --sh:${sh}">
      <h2 class="mv-wh2">Where do you want to watch?</h2>
      <div class="mv-caps wt" data-fit>${esc(m.title)}</div>
      <button type="button" class="mv-round mv-x" data-close aria-label="Close">${ic('x')}</button>
      <div class="mv-rooms">${rooms.map((r) => `<button type="button" class="mv-room${r.id === sel ? ' sel' : ''}" data-room="${esc(r.id)}">
        <span class="mv-room-img"${r.photo ? ` style="background-image:url('${esc(r.photo)}')"` : ''}></span>
        <span class="mv-room-txt">${ic('tv')}<b>${esc(r.name)}</b><em>${esc(r.line)}</em></span>${r.id === sel ? `<i class="mv-check">${ic('check')}</i>` : ''}</button>`).join('')}</div>
    </div></div>`;
}

function nowHtml(n, room) {
  const pct = n.dur ? Math.max(0, Math.min(100, (n.pos / n.dur) * 100)) : 0;
  const btn = (k, label, cls = '') => `<button type="button" class="mv-glass${cls ? ` ${cls}` : ''}" data-np="${k}">${ic(k === 'volume' ? 'vol' : k === 'subtitles' ? 'cc' : k === 'lighting' ? 'bulb' : k)}<span>${label}</span></button>`;
  return `<div class="mv-page mv-now">
    <span class="mv-bd now" style="background-image:url('${esc(withW(n.backdrop, 1280))}')"></span>
    <button type="button" class="mv-round" data-back aria-label="Close">${ic('down')}</button>
    <span class="mv-kicker">NOW PLAYING<i class="mv-dot">•</i>${esc(String(room || n.room || '').toUpperCase())}</span>
    <button type="button" class="mv-round more" data-more aria-label="More">${ic('more')}</button>
    <h2 class="mv-caps big" data-fit>${esc(n.title)}</h2>
    <div class="mv-nsrc">${PLEX_MARK}<span>${n.state === 'paused' ? 'Paused' : 'Playing'}${n.app ? ` · ${esc(n.app)}` : ''}</span></div>
    <div class="mv-bar"><i style="width:${pct.toFixed(2)}%"></i><b style="left:${pct.toFixed(2)}%"></b></div>
    <span class="mv-t l">${clock(n.pos)}</span><span class="mv-t r">${clock(n.dur)}</span>
    <button type="button" class="mv-tpb rw" data-np="rew" aria-label="Rewind">${ic('rew')}</button><button type="button" class="mv-tpb ppb" data-np="pp" aria-label="${n.state === 'paused' ? 'Play' : 'Pause'}">${ic(n.state === 'paused' ? 'play' : 'pause')}</button><button type="button" class="mv-tpb ff" data-np="fwd" aria-label="Fast forward">${ic('fwd')}</button>
    <div class="mv-glassrow">${btn('volume', 'Volume')}${btn('subtitles', 'Subtitles')}${btn('audio', 'Audio', 'on')}${btn('lighting', 'Lighting')}${btn('remote', 'Remote')}${btn('power', 'Power', 'pwr')}</div>
  </div>`;
}

function toast(text, kind = '') {
  if (!S) return;
  let t = S.main.querySelector('.mv-toast');
  if (!t) { t = document.createElement('div'); t.className = 'mv-toast'; S.main.appendChild(t); }
  t.textContent = text; t.dataset.k = kind; t.classList.add('in');
  clearTimeout(S.toastT); S.toastT = setTimeout(() => t.classList.remove('in'), kind === 'busy' ? 60000 : 3000);
}

async function showLanding() {
  const d = S.home || (S.home = await getJ(`${API}/movies/home`));
  S.view = 'landing'; setFull(false); S.page.innerHTML = landingHtml(d); fitAll(S.page);
}
// Search and Browse All: the same tiles as the landing rows, on their own pages beside the sidebar. A tap opens the details; Back there
// returns to the page it came from, with the query or the loaded list as it was.
const SORTS = [['title', 'A\u2013Z'], ['added', 'Recently Added'], ['released', 'Newest'], ['rating', 'Top Rated']];
const gridHtml = (items) => items.map((it) => card(it)).join('');
function headHtml(mid) {
  return `<header class="mv-head"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button>${mid}</div></header>`;
}
function searchHtml(q) {
  return `<div class="mv-page mv-listpg mv-searchpg">${headHtml(`<label class="mv-sbox">${ic('search')}<input type="search" data-q value="${esc(q)}" placeholder="Search movies" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></label>`)}
    <div class="mv-grid" data-grid></div></div>`;
}
function browseHtml(b) {
  return `<div class="mv-page mv-listpg mv-browsepg">${headHtml(`<h1><span>All Movies</span></h1><nav class="mv-sorts">${SORTS.map(([k, l]) => `<button type="button" data-sort="${k}"${k === b.sort ? ' class="on"' : ''}>${l}</button>`).join('')}</nav>`)}
    <div class="mv-grid" data-grid>${gridHtml(b.items)}</div></div>`;
}
async function showSearch(q = '') {
  S.view = 'search'; S.q = q; setFull(false);
  S.page.innerHTML = searchHtml(q);
  const input = S.page.querySelector('[data-q]');
  if (q) runSearch(q); else input.focus();
}
let searchSeq = 0;
async function runSearch(q) {
  const seq = ++searchSeq; const grid = S.page.querySelector('[data-grid]'); if (!grid) return;
  q = q.trim();
  if (!q) { grid.innerHTML = ''; return; }
  let res = [];
  try { res = (await getJ(`${API}/movies/search?q=${encodeURIComponent(q)}`)).results || []; } catch { res = null; }
  if (seq !== searchSeq || !S || S.view !== 'search') return;
  const g = S.page.querySelector('[data-grid]'); if (!g) return;
  g.innerHTML = res === null ? '<p class="mv-none">Search is unavailable</p>' : res.length ? gridHtml(res) : '<p class="mv-none">No movies found</p>';
  g.scrollTop = 0;
}
async function loadBrowse(more) {
  const b = S.br; if (!b || b.busy || (more && !b.hasMore)) return;
  b.busy = true;
  try {
    const j = await getJ(`${API}/movies/browse?sort=${b.sort}&offset=${more ? b.items.length : 0}&limit=40`);
    if (S.br !== b) return;
    if (!more) b.items = [];
    b.items.push(...(j.items || [])); b.hasMore = !!j.hasMore;
    const g = S.page.querySelector('[data-grid]');
    if (g) { if (more) g.insertAdjacentHTML('beforeend', gridHtml(j.items || [])); else { g.innerHTML = gridHtml(b.items); g.scrollTop = 0; } }
  } catch { toast("Couldn't load movies", 'err'); } finally { b.busy = false; }
}
async function showBrowse(sort, keep) {
  if (!keep) S.br = { sort: sort || 'title', items: [], hasMore: true, busy: false, top: 0 };
  S.view = 'browse'; setFull(false);
  S.page.innerHTML = browseHtml(S.br);
  const g = S.page.querySelector('[data-grid]');
  g.addEventListener('scroll', () => { S.br.top = g.scrollTop; if (g.scrollTop + g.clientHeight > g.scrollHeight - 300) loadBrowse(true); });
  if (keep) g.scrollTop = S.br.top; else await loadBrowse(false);
}
// Back from the details (or from a list page) goes to the page it was opened from, else the landing.
async function goBack() {
  if (S.page.querySelector('[data-popwrap]')) return closePop();
  const from = S.ret; S.ret = null;
  if (S.view === 'details' || S.view === 'where') {
    if (from && from.v === 'search') return showSearch(from.q);
    if (from && from.v === 'browse' && S.br) return showBrowse(S.br.sort, true);
  }
  return showLanding();
}
async function openDetails(rk) {
  if (S.view === 'search') S.ret = { v: 'search', q: S.q };
  else if (S.view === 'browse') S.ret = { v: 'browse' };
  else S.ret = null;
  return showDetails(rk);
}
async function showDetails(rk) {
  const m = await getJ(`${API}/movie/${encodeURIComponent(rk)}`);
  S.cur = m; S.view = 'details'; setFull(true); S.page.innerHTML = (typeof location !== 'undefined' && true /* MOCKUP ONLY: always the reference-style details */) ? detailsRefHtml(m, { esc, ic, withW }) : detailsHtml(m); fitAll(S.page); dropBlankCast(S.page);
}
async function openWhere(rk) {
  const m = S.cur && S.cur.rk === String(rk) ? S.cur : await getJ(`${API}/movie/${encodeURIComponent(rk)}`);
  S.cur = m;
  const rooms = await watchRooms();
  if (!rooms.length) { toast('No TV rooms found', 'err'); return; }
  let last = ''; try { last = localStorage.getItem(LS_ROOM) || ''; } catch { /* none */ }
  const sel = (rooms.find((r) => r.id === last) || rooms.find((r) => r.default) || rooms[0]).id;
  closeModal();
  setFull(true);
  S.page.insertAdjacentHTML('beforeend', whereHtml(m, rooms, sel));
  S.rooms = rooms; fitAll(S.page);
}
// v2.9.210: Info (plot, year, runtime, rating) and Reviews (Plex ratings and critic snippets) pop-ups on Details.
function popShell(kind, title, body) {
  return `<div class="mv-pop" data-pop="${kind}" data-popwrap role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="mv-popcard"><header><h3>${esc(title)}</h3><button type="button" class="mv-round mv-popx" data-popclose aria-label="Close">${ic('x')}</button></header>
      <div class="mv-popbody">${body}</div></div></div>`;
}
function infoPopHtml(m) {
  const meta = metaLine(m, 'yrr');
  return popShell('info', 'Info', `${meta ? `<div class="mv-meta lg pop">${meta}</div>` : ''}${m.summary ? `<p class="mv-popplot">${esc(m.summary)}</p>` : ''}`);
}
function reviewsPopHtml(m) {
  const r = m.ratings || {};
  const pct = (x) => (x && x.score != null ? `${Math.round(x.score)}%` : '');
  const cells = [];
  if (r.rtc) cells.push(`<div class="mv-rate"><b>${pct(r.rtc)}</b><span>Rotten Tomatoes Critics</span></div>`);
  if (r.rta) cells.push(`<div class="mv-rate"><b>${pct(r.rta)}</b><span>Rotten Tomatoes Audience</span></div>`);
  if (r.imdb) cells.push(`<div class="mv-rate"><b>${esc(String(r.imdb.score))}</b><span>IMDb</span></div>`);
  if (m.tmdbRating != null) cells.push(`<div class="mv-rate"><b>${esc(String(m.tmdbRating))}</b><span>TMDB</span></div>`);
  const revs = (m.reviews || []).map((v) => `<blockquote class="mv-rev${v.fresh === true ? ' fresh' : v.fresh === false ? ' rotten' : ''}"><p>${esc(v.text)}</p><footer>${esc([v.critic, v.source].filter(Boolean).join(' · '))}</footer></blockquote>`).join('');
  return popShell('reviews', 'Reviews', `${cells.length ? `<div class="mv-rates">${cells.join('')}</div>` : ''}${revs ? `<div class="mv-revs">${revs}</div>` : ''}`);
}
function openPop(kind) {
  const m = S && S.cur; if (!m) return;
  closePop();
  S.page.insertAdjacentHTML('beforeend', kind === 'info' ? infoPopHtml(m) : reviewsPopHtml(m));
}
function closePop() { const p = S && S.page.querySelector('[data-popwrap]'); if (p) p.remove(); }

function closeModal() { const m = S && S.page.querySelector('[data-modal]'); if (m) { m.remove(); setFull(S.view !== 'landing'); } }

// The existing play-to-room hand-off: resume point, then POST /api/luma/play { rk, room, offset }. The chosen room card shows the
// progress: Sending to <Room>..., then Playing in <Room> (the sheet closes a moment later) or a failure line (the sheet stays so another
// room can be tried).
function paintRoom(id, state, text) {
  const cards = [...S.page.querySelectorAll('.mv-room')];
  const busy = state === 'sending' || state === 'ok';
  for (const c of cards) {
    const me = c.dataset.room === id;
    const em = c.querySelector('em');
    if (em && em.dataset.line === undefined) em.dataset.line = em.textContent;
    c.classList.remove('sending', 'ok', 'err');
    c.classList.toggle('sel', me);
    c.classList.toggle('dim', busy && !me);
    c.disabled = busy;
    c.querySelector('.mv-check')?.remove();
    if (em) { em.textContent = me ? text : em.dataset.line; em.classList.toggle('st', me); }
    if (me) {
      c.classList.add(state);
      c.insertAdjacentHTML('beforeend', `<i class="mv-check ${state}">${state === 'ok' ? ic('check') : state === 'err' ? ic('warn') : ''}</i>`);
    }
  }
}
async function playIn(roomId) {
  const m = S.cur; const room = (S.rooms || []).find((r) => r.id === roomId);
  if (!m || !room || S.sending) return;
  S.sending = true;
  const ok = await sendToRoom({
    room,
    onState: ({ state, text }) => { if (S && S.page.querySelector('.mv-room')) paintRoom(room.id, state, text); },
    post: async () => {
      let offset = 0;
      try { const rs = await getJ(`${API}/resume/${m.rk}`); if (rs.resume && rs.offset > 0) offset = rs.offset; } catch { /* from the start */ }
      const r = await fetch(`${API}/play`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rk: m.rk, room: room.id, offset }) });
      return r.json().catch(() => ({}));
    },
  });
  if (S) S.sending = false;
  if (ok) {
    try { localStorage.setItem(LS_ROOM, room.id); } catch { /* fine */ }
    setTimeout(() => { if (S && !S.sending && S.page.querySelector('[data-modal]')) closeModal(); }, 1800);
  }
}

// Opens on the Movies page; with the page not mounted it mounts it first (into the shell's .cp-main).
// The existing watchlist route (POST /api/luma/watchlist), the same one the old details page used.
async function addToWatchlist() {
  const m = S.cur; if (!m || !m.tmdb) { toast("Couldn't add", 'err'); return; }
  try {
    const r = await fetch(`${API}/watchlist`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tmdb: m.tmdb, title: m.title, year: m.year || null }) });
    const j = await r.json().catch(() => ({}));
    toast(j.ok ? 'Added to Watchlist' : "Couldn't add", j.ok ? 'ok' : 'err');
  } catch { toast("Couldn't add", 'err'); }
}

export async function showNowPlaying() {
  if (!S) { const main = document.querySelector('.cp-main'); if (!main) return false; await mountMovies(main, { view: 'now' }); return S && S.view === 'now'; }
  const j = await getJ('/api/plex/now');
  if (!j || !j.now) return false;
  S.view = 'now'; setFull(true); S.page.innerHTML = nowHtml(j.now, j.now.room); fitAll(S.page);
  return true;
}

async function onClick(e) {
  const t = e.target.closest('button, [data-rk]');
  if (!t || !S) return;
  try {
    if (t.matches('[data-close]') || (e.target.matches('[data-modal]'))) return S.sending ? undefined : closeModal();
    if (t.matches('[data-room]')) return playIn(t.dataset.room);
    if (t.matches('[data-play]')) return openWhere(t.dataset.play);
    if (t.matches('[data-popclose]') || e.target.matches('[data-popwrap]')) return closePop();
    if (t.matches('[data-info]')) return openPop('info');
    if (t.matches('[data-reviews]')) return openPop('reviews');
    if (t.matches('[data-add]')) return addToWatchlist();
    if (t.matches('[data-back]')) return goBack();
    if (t.matches('[data-search]')) return showSearch('');
    if (t.matches('[data-sort]')) { if (S.br && S.br.sort !== t.dataset.sort) return showBrowse(t.dataset.sort); return; }
    if (t.matches('[data-all]')) { const k = t.dataset.all; return showBrowse(k === 'new_releases' ? 'released' : k === 'recently_added' ? 'added' : 'title'); }
    if (t.matches('[data-rk]')) return openDetails(t.dataset.rk);
  } catch (err) { console.error(err); }
}

// main: the shell's .cp-main. opts.view: 'landing' (default), 'details', 'where' or 'now'; opts.rk for details and where.
export async function mountMovies(main, opts = {}) {
  main.innerHTML = '<div class="mv-root"><div class="mv-scroll"></div></div>';
  S = { main, page: main.querySelector('.mv-scroll'), view: '', home: null, cur: null, rooms: null, toastT: 0 };
  document.documentElement.classList.add('mv-open');
  main.querySelector('.mv-root').addEventListener('click', onClick);
  let qT = 0;
  main.querySelector('.mv-root').addEventListener('input', (e) => { if (!e.target.matches('[data-q]')) return; S.q = e.target.value; clearTimeout(qT); const v = e.target.value; qT = setTimeout(() => runSearch(v), 250); });
  if (opts.view === 'now') { if (await showNowPlaying()) return; }
  if (opts.view === 'details' || opts.view === 'where') { await showDetails(opts.rk); if (opts.view === 'where') await openWhere(opts.rk); return; }
  await showLanding();
}
export function unmountMovies() { S = null; document.documentElement.classList.remove('mv-open', 'mv-full'); }
