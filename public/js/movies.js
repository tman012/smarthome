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
import { actsHtml, detailsRefHtml, dropBlankCast, preloadArt, backdropOf, logoOf, similarHtml, rateCells } from './movies-details-ref.js';
import { landingShell, wideCard, posterCard, rail, mountHero, wirePictures, settlePictures } from './media-landing.js';
import { openTrailerPlayer } from './movies-trailer.js';
import { openSources } from './movies-sources.js';

const API = '/api/luma';
const LS_ROOM = 'sh.media.room';
const LS_TRAILER = 'sh.media.trailer';
const okImg = (p) => (typeof p === 'string' && (p.startsWith(`${API}/img/plex?`) || p.startsWith(`${API}/img/tmdb?`)) ? p : '');
// TMDB pictures (titles not in the library) come at the size the server picked
const withW = (p, w) => { const u = okImg(p); if (u && u.startsWith(`${API}/img/tmdb?`)) return u; return u ? (/[?&]w=/.test(u) ? u.replace(/([?&]w=)\d+/, `$1${w}`) : `${u}&w=${w}`) : ''; };
const slug = (s) => String(s || '').toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const P = {
  clap: '<path d="M4 10h16v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="m4 10-.6-3.2a1.4 1.4 0 0 1 1.1-1.6l12.8-2.4a1.4 1.4 0 0 1 1.6 1.1L19.5 7 4 10z"/><path d="m8.2 4.4 2.2 4.1M12.9 3.6l2.2 4.1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
  play: '<path d="M7 4.8v14.4a.8.8 0 0 0 1.2.7l11.3-7.2a.8.8 0 0 0 0-1.4L8.2 4.1A.8.8 0 0 0 7 4.8z" fill="currentColor" stroke="none"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z"/><path d="m3.5 12 8.5 4.5 8.5-4.5"/><path d="m3.5 16 8.5 4.5 8.5-4.5"/>',
  sort: '<path d="M4.5 7h15M7.5 12h9M10.5 17h3"/>',
  star: '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>', // the Live TV chevron (sheet.js), shared by Movies, TV Shows and Sports
  down: '<path d="m6 9 6 6 6-6"/>',
  dl: '<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 19.5h14"/>',
  more: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  tablet: '<rect x="2.5" y="5.5" width="19" height="13" rx="2.2"/><path d="M19 12v.1"/>',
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
export const ic = (n, cls = '') => `<svg class="mv-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
// The Plex chevron stands in until Settings > App Logos (v2.9.195) has the app's own logo.
const PLEX_MARK = '<svg class="mv-app" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="5.5" fill="#1F1F1F"/><path d="M8.6 5.2h3.9l4.1 6.8-4.1 6.8H8.6l4.1-6.8z" fill="#E5A00D"/></svg>';

const runtime = (m) => (m && m.runtime ? `${Math.floor(m.runtime / 60) ? `${Math.floor(m.runtime / 60)}h ` : ''}${m.runtime % 60}m` : '');
const metaLine = (m, order = 'yrt') => (order === 'yrt' ? [m.year, m.rating, runtime(m)] : [m.year, runtime(m), m.rating]).filter(Boolean).map((x) => esc(String(x))).join('<i class="mv-dot">·</i>');
const clock = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const getJ = async (p) => { const r = await fetch(p, { credentials: 'same-origin' }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

let S = null;
// v2.9.223: the landing's data stays in memory between visits (and is read ahead from the Media hub), so Movies opens at once.
let HOME = null; // { at, d }
let homeFlight = null;
function fetchHome() {
  if (!homeFlight) homeFlight = getJ(`${API}/movies/home`).then((d) => { HOME = { at: Date.now(), d }; return d; }).finally(() => { homeFlight = null; });
  return homeFlight;
}
// v2.9.224: a movie's details (and its backdrop and logo, decoded) are read ahead the moment a finger touches its card, and kept a
// few minutes, so Details opens complete. The resume point comes alongside for the Resume button.
const MOVIE = new Map(); // rk -> { at, p }
function getMovie(rk) {
  rk = String(rk);
  const c = MOVIE.get(rk);
  if (c && Date.now() - c.at < 5 * 60e3) return c.p;
  const p = getJ(`${API}/movie/${encodeURIComponent(rk)}`);
  MOVIE.set(rk, { at: Date.now(), p });
  p.catch(() => { if (MOVIE.get(rk) && MOVIE.get(rk).p === p) MOVIE.delete(rk); });
  if (MOVIE.size > 40) MOVIE.delete(MOVIE.keys().next().value);
  return p;
}
const RESUME = new Map(); // rk -> { at, p }
function getResume(rk) {
  rk = String(rk);
  const c = RESUME.get(rk);
  if (c && Date.now() - c.at < 30e3) return c.p;
  const p = getJ(`${API}/resume/${encodeURIComponent(rk)}`).catch(() => null);
  RESUME.set(rk, { at: Date.now(), p });
  return p;
}
export function warmMovie(rk) {
  if (!/^\d{1,9}$/.test(String(rk || ''))) return;
  getMovie(rk).then((m) => { preloadArt(backdropOf(m, withW)); }).catch(() => {});
  getResume(rk);
}
// Read ahead from the Media hub: the landing's data, then its first backdrop and logo, decoded, so the hero is there on arrival.
export function prefetchMovies() {
  const art = (d) => { if (d && d.hero) { preloadArt(backdropOf(d.hero, withW)); preloadArt(logoOf(d.hero, withW)); } };
  if (!HOME || Date.now() - HOME.at > 60e3) fetchHome().then(art).catch(() => {}); else art(HOME.d);
}

// Details, Where do you want to watch and Now Playing are full-bleed: the sidebar leaves while they are up and returns with the landing page.
function setFull(on) { document.documentElement.classList.toggle('mv-full', !!on); }
// A long title keeps the reference's wide letter spacing as far as it fits, then tightens it and, last, the size.
export function fit(el) {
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

// Search and Browse All: poster tiles (title and year in the label); a tap opens the details.
// v2.9.243: Search covers every movie and show (Luma's TMDB search): owned movies open as before, owned shows on TV Shows, and
// titles not in the library (tmovie / tshow, rk = the TMDB id) open their TMDB details with Watchlist and Download.
function card(it) {
  const k = it.kind || 'movie';
  const attrs = k === 'movie' ? `data-rk="${esc(it.rk)}"` : k === 'show' ? `data-showrk="${esc(it.rk)}"` : `data-tm="${k === 'tshow' ? 'show' : 'movie'}:${esc(it.rk)}"`;
  const label = it.sub ? `${it.title} (${it.sub})` : it.title;
  const html = posterCard({ attrs: `${attrs}${k === 'movie' || k === 'show' ? '' : ' data-notlib'}`, title: label, img: withW(it.poster, 300) || withW(it.art, 480) }, esc);
  return k === 'show' || k === 'tshow' ? html.replace('<span class="ml-frame">', '<span class="ml-frame"><i class="mv-kind">TV</i>') : html;
}

// v2.9.227: the landing (public/js/media-landing.js): a rotating full-bleed hero (the newest releases), then Continue Watching as wide
// stills and New Releases / Recently Added as posters.
const HERO_SLIDES = 5;
const cert = (r) => (r ? `<span class="ml-cert">${esc(r)}</span>` : '');
function movieSlide(m) {
  if (!m || !m.rk) return null;
  const meta = [m.year ? esc(String(m.year)) : '', cert(m.rating), runtime(m) ? esc(runtime(m)) : ''].filter(Boolean).join('<i class="ml-sep"></i>');
  return { key: m.rk, title: m.title, logo: logoOf(m, withW), backdrop: backdropOf(m, withW), meta, rates: rateCells(m, esc), genres: m.genres || [], summary: m.summary || '', play: `data-play="${esc(m.rk)}"`, info: `data-rk="${esc(m.rk)}"` };
}
function heroSlides(d) {
  if (!d.hero) return [];
  const seen = new Set([String(d.hero.rk)]);
  const more = (d.released || []).filter((x) => x && x.rk && x.art && !seen.has(String(x.rk)) && seen.add(String(x.rk))).slice(0, HERO_SLIDES - 1);
  return [{ data: movieSlide(d.hero) }, ...more.map((x) => ({ data: null, load: () => getMovie(x.rk).then(movieSlide) }))];
}
function landingHtml(d, slides) {
  const wide = (it) => wideCard({ attrs: `data-rk="${esc(it.rk)}"`, title: it.title, sub: it.sub || '', img: withW(it.art, 480) || withW(it.poster, 342), progress: it.progress }, esc);
  const post = (it) => posterCard({ attrs: `data-rk="${esc(it.rk)}"`, title: it.title, img: withW(it.poster, 300) || withW(it.art, 480) }, esc);
  const rows = [
    rail({ title: 'Continue Watching', key: 'continue_watching', shape: 'wide', cards: (d.continue || []).slice(0, 12).map(wide), esc, ic }),
    rail({ title: 'New Releases', key: 'new_releases', all: 'new_releases', cards: (d.released || []).slice(0, 14).map(post), esc, ic }),
    rail({ title: 'Recently Added', key: 'recently_added', all: 'recently_added', cards: (d.recent || []).slice(0, 14).map(post), esc, ic }),
  ];
  return landingShell({ label: 'Movies', searchLabel: 'Search movies', browseLabel: 'Libraries and genres', browseAttr: 'data-pick', rows, esc, ic, slides });
}

// The TV rooms of the existing play-to-room list, in the Settings > Play To order with hidden rooms left out, and only rooms with a
// working player. Each card is the room's Home photo (roomPhotoUrl, so a custom upload wins).
export async function watchRooms() {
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
// Watch lists the TV rooms. Trailer (trailer = the trailer's rating key) lists This Tablet first, then the same rooms.
// opts (v2.9.228, Sports): tablet: offer This Tablet without a trailer; suffix: the words after the title (' Trailer' for a trailer).
// tabletLabel: the local card's name (Live TV: 'This Device').
export function whereHtml(m, rooms, sel, trailer = '', opts = {}) {
  const tab = opts.tablet != null ? !!opts.tablet : !!trailer;
  const suffix = opts.suffix != null ? opts.suffix : (trailer ? ' Trailer' : '');
  const count = rooms.length + (tab ? 1 : 0);
  const rows = Math.max(1, Math.ceil(count / 2));
  const rh = Math.min(179, Math.floor((730 - 211 - 28 - (rows - 1) * 20) / rows));
  const sh = 211 + rows * rh + (rows - 1) * 20 + 28;
  const chk = (on) => (on ? `<i class="mv-check">${ic('check')}</i>` : '');
  const tablet = tab ? `<button type="button" class="mv-room tablet${sel === 'tablet' ? ' sel' : ''}" data-tablet>
        <span class="mv-room-img tablet"></span>
        <span class="mv-room-txt">${ic('tablet')}<b>${esc(opts.tabletLabel || 'This Tablet')}</b><em>Fire HD 10</em></span>${chk(sel === 'tablet')}</button>` : '';
  return `<div class="mv-modal" data-modal role="dialog" aria-modal="true" aria-label="Where do you want to watch?">
    <div class="mv-sheet" style="--rh:${rh}; --sh:${sh}">
      <h2 class="mv-wh2">Where do you want to watch?</h2>
      <div class="mv-caps wt" data-fit>${esc(m.title)}${esc(suffix)}</div>
      <button type="button" class="mv-round mv-x" data-close aria-label="Close">${ic('x')}</button>
      <div class="mv-rooms${tab ? ' tr' : ''}">${tablet}${rooms.map((r) => `<button type="button" class="mv-room${r.id === sel ? ' sel' : ''}" data-room="${esc(r.id)}">
        <span class="mv-room-img"${r.photo ? ` style="background-image:url('${esc(r.photo)}')"` : ''}></span>
        <span class="mv-room-txt">${ic('tv')}<b>${esc(r.name)}</b><em>${esc(r.line)}</em></span>${chk(r.id === sel)}</button>`).join('')}</div>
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

// The landing lives in its own layer (.mv-land) and is never torn down while Movies is open: the other views paint over it, and Back
// shows it again as it was (scroll, rails, hero), with nothing to fetch or decode. Fresher data repaints it only when it changed.
function setView(v) {
  S.view = v;
  const root = S.main.querySelector('.mv-root');
  if (root) root.classList.toggle('on-land', v === 'landing');
  if (v === 'landing') S.page.innerHTML = '';
}
function paintLanding(d) {
  const sig = JSON.stringify(d);
  if (S.landSig === sig) return;
  const pg = S.land.querySelector('.ml-landing'); const top = pg ? pg.scrollTop : 0;
  if (S.hero) S.hero.stop();
  S.landSig = sig; S.home = d;
  const slides = heroSlides(d);
  S.land.innerHTML = landingHtml(d, slides);
  const np = S.land.querySelector('.ml-landing'); if (np && top) np.scrollTop = top;
  settlePictures(S.land);
  const hero = S.land.querySelector('[data-hero]');
  S.hero = hero ? mountHero(hero, slides, { esc, ic, scroller: np, isActive: () => !!S && S.view === 'landing' }) : null;
}
async function showLanding() {
  if (!S.landSig) {
    if (!HOME) S.land.innerHTML = '<div class="mv-page ml-landing ml-loading"><div class="ml-skel-hero"></div><div class="ml-skel-row"><i></i><i></i><i></i><i></i></div></div>';
    let d;
    try { d = HOME ? HOME.d : await fetchHome(); } catch { if (S) S.land.innerHTML = '<div class="mv-page ml-landing"><p class="mv-none">Movies are unavailable</p></div>'; return; }
    if (!S) return;
    paintLanding(d);
  }
  setView('landing'); setFull(false);
  if (S.hero) S.hero.resume();
  if (HOME && Date.now() - HOME.at > 60e3) fetchHome().then((x) => { if (S) paintLanding(x); }).catch(() => {});
}
// Search and Browse All: the same tiles as the landing rows, on their own pages beside the sidebar. A tap opens the details; Back there
// returns to the page it came from, with the query or the loaded list as it was.
const SORTS = [['title', 'A\u2013Z'], ['added', 'Recently Added'], ['released', 'Newest'], ['rating', 'Top Rated']];
const gridHtml = (items) => items.map((it) => card(it)).join('');
function headHtml(mid) {
  return `<header class="mv-head"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button>${mid}</div></header>`;
}
// v2.9.244: one search for the whole Media section. Opened from Media (All), Movies (Movies) or TV Shows (TV Shows); the chips switch it.
// Results: "Results" centered, one row of 5, then More for the next rows.
const SCOPES = [['all', 'All'], ['movies', 'Movies'], ['tv', 'TV Shows']];
const PLACEHOLDER = { all: 'Search movies & TV shows', movies: 'Search movies', tv: 'Search TV shows' };
const RES_ROW = 5;
function searchHtml(q) {
  const sc = S.scope || 'all';
  return `<div class="mv-page mv-listpg mv-searchpg">${headHtml(`<label class="mv-sbox">${ic('search')}<input type="search" data-q value="${esc(q)}" placeholder="${PLACEHOLDER[sc]}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></label>`
    + `<nav class="mv-scopes" role="tablist" aria-label="Search in">${SCOPES.map(([k, l]) => `<button type="button" role="tab" data-scope="${k}" aria-selected="${k === sc}"${k === sc ? ' class="on"' : ''}>${l}</button>`).join('')}</nav>`)}
    <div class="mv-resbox" data-grid></div></div>`;
}
const inScope = (it) => { const k = it.kind || 'movie'; return S.scope === 'movies' ? (k === 'movie' || k === 'tmovie') : S.scope === 'tv' ? (k === 'show' || k === 'tshow') : true; };
function paintResults(top) {
  const g = S && S.page.querySelector('[data-grid]'); if (!g) return;
  if (S.res === null) { g.innerHTML = '<p class="mv-none">Search is unavailable</p>'; return; }
  if (!S.res) { g.innerHTML = ''; return; }
  // the same title twice (a movie in two Plex libraries, 4K and HD) shows once
  const seen = new Set();
  const list = S.res.filter(inScope).filter((it) => { const k = `${/show/.test(it.kind || '') ? 's' : 'm'}|${String(it.title || '').toLowerCase()}|${it.sub || ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
  if (!list.length) { g.innerHTML = '<p class="mv-none">Nothing found</p>'; return; }
  const n = Math.min(list.length, S.shown || RES_ROW);
  g.innerHTML = `<h2 class="mv-reshead">Results</h2><div class="mv-grid mv-res5">${gridHtml(list.slice(0, n))}</div>`
    + (list.length > n ? `<button type="button" class="mv-moreres" data-more-res aria-label="Show more results"><span>More</span>${ic('down')}</button>` : '');
  if (top !== false) g.scrollTop = 0;
}
// v2.9.258: the title row, then a Sort button on the left above the posters (it drops a menu of the sorts) and the count on the right;
// five posters across with room between them.
const countOf = (n, noun) => (n == null ? '' : `${Number(n).toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`);
const countText = (n) => countOf(n, 'movie');
// Shared with TV Shows: the Sort button with the count on the right, and its glass menu (dropped under the button, inside page).
export function browseToolsHtml(sorts, sort, total, noun) {
  const cur = (sorts.find(([k]) => k === sort) || sorts[0])[1];
  return `<div class="mv-btools"><button type="button" class="mv-sortbtn" data-sortmenu aria-haspopup="menu">${ic('sort')}<span>${esc(cur)}</span>${ic('down')}</button><span class="mv-bcount" data-bcount>${countOf(total, noun)}</span></div>`;
}
export function setBrowseCount(page, total, noun) { const c = page && page.querySelector('[data-bcount]'); if (c) c.textContent = countOf(total, noun); }
export function openSortMenuIn(page, btn, sorts, sort) {
  const old = page.querySelector('[data-popwrap]'); if (old) old.remove();
  const r = btn.getBoundingClientRect(); const o = page.getBoundingClientRect();
  const rows = sorts.map(([k, l]) => `<button type="button" class="pk-row${k === sort ? ' on' : ''}" data-sort="${k}" role="menuitemradio" aria-checked="${k === sort}"><span>${l}</span>${k === sort ? `<i class="pk-check">${ic('check')}</i>` : ''}</button>`).join('');
  page.insertAdjacentHTML('beforeend', `<div class="pk-wrap" data-pop="sort" data-popwrap><div class="pk-menu pk-sortm" role="menu" aria-label="Sort" style="top:${Math.round(r.bottom - o.top + 12)}px;left:${Math.round(r.left - o.left)}px"><div class="pk-list">${rows}</div></div></div>`);
}
function browseHtml(b) {
  const title = b.library && b.genre ? `${b.genre} in ${b.library}` : (b.library || b.genre || 'All Movies');
  return `<div class="mv-page mv-listpg mv-browsepg">${headHtml(`<h1><span>${esc(title)}</span></h1>`)}
    ${browseToolsHtml(SORTS, b.sort, b.total, 'movie')}
    <div class="mv-grid" data-grid>${gridHtml(b.items)}</div></div>`;
}
function openSortMenu(btn) { if (S && S.br) openSortMenuIn(S.page, btn, SORTS, S.br.sort); }
async function showSearch(q = '') {
  setView('search'); S.q = q; setFull(false);
  S.page.innerHTML = searchHtml(q);
  const input = S.page.querySelector('[data-q]');
  if (q) runSearch(q); else input.focus();
}
let searchSeq = 0;
async function runSearch(q) {
  const seq = ++searchSeq; const grid = S.page.querySelector('[data-grid]'); if (!grid) return;
  q = q.trim();
  if (!q) { S.res = undefined; grid.innerHTML = ''; return; }
  let res = [];
  try { res = (await getJ(`${API}/search?q=${encodeURIComponent(q)}`)).results || []; } catch { res = null; }
  if (seq !== searchSeq || !S || S.view !== 'search') return;
  S.res = res; S.shown = RES_ROW;
  paintResults();
}
async function loadBrowse(more) {
  const b = S.br; if (!b || b.busy || (more && !b.hasMore)) return;
  b.busy = true;
  try {
    const fq = `${b.library ? `&library=${encodeURIComponent(b.library)}` : ''}${b.genre ? `&genre=${encodeURIComponent(b.genre)}` : ''}`;
    const j = await getJ(`${API}/movies/browse?sort=${b.sort}&offset=${more ? b.items.length : 0}&limit=40${fq}`);
    if (S.br !== b) return;
    if (!more) b.items = [];
    b.items.push(...(j.items || [])); b.hasMore = !!j.hasMore;
    if (j.total != null) { b.total = j.total; const c = S.page.querySelector('[data-bcount]'); if (c) c.textContent = countText(b.total); }
    const g = S.page.querySelector('[data-grid]');
    if (g) { if (more) g.insertAdjacentHTML('beforeend', gridHtml(j.items || [])); else { g.innerHTML = b.items.length ? gridHtml(b.items) : '<p class="mv-none">No movies here</p>'; g.scrollTop = 0; } }
  } catch { toast("Couldn't load movies", 'err'); } finally { b.busy = false; }
}
// filter: { library, genre } from the Libraries / Genres picker; a sort chip keeps the current filter.
async function showBrowse(sort, keep, filter) {
  const f = filter || (S.br && !keep && S.view === 'browse' ? { library: S.br.library, genre: S.br.genre } : {});
  if (!keep) S.br = { sort: sort || 'title', items: [], hasMore: true, busy: false, top: 0, library: f.library || '', genre: f.genre || '' };
  setView('browse'); setFull(false);
  S.page.innerHTML = browseHtml(S.br);
  const g = S.page.querySelector('[data-grid]');
  g.addEventListener('scroll', () => { S.br.top = g.scrollTop; if (g.scrollTop + g.clientHeight > g.scrollHeight - 300) loadBrowse(true); });
  if (keep) g.scrollTop = S.br.top; else await loadBrowse(false);
}
// Back from the details (or from a list page) goes to the page it was opened from, else the landing.
async function goBack() {
  if (S.page.querySelector('[data-popwrap]')) return closePop();
  // a movie opened from More Like This: Back returns to the movie it was opened from
  if (S.view === 'details' && S.dstack && S.dstack.length) return showDetails(S.dstack.pop());
  if (S.view === 'tdetails') { const from = S.ret; S.ret = null; if (from && from.v === 'search') return showSearch(from.q); if (S.exit) { const exit = S.exit; unmountMovies(); return exit(); } return showLanding(); }
  const from = S.ret; S.ret = null;
  if (S.view === 'details' || S.view === 'where') {
    if (from && from.v === 'search') return showSearch(from.q);
    if (from && from.v === 'browse' && S.br) return showBrowse(S.br.sort, true);
  }
  // A library or genre picked on the landing goes back to the landing.
  if (S.view === 'browse' && S.br && (S.br.library || S.br.genre)) return showLanding();
  // Opened from the Media hub: Back from the page it opened on returns to the hub.
  if (S.exit) { const exit = S.exit; unmountMovies(); return exit(); }
  return showLanding();
}
async function openDetails(rk) {
  if (S.view === 'details' && S.cur) { (S.dstack || (S.dstack = [])).push(S.cur.rk); return showDetails(rk); }
  S.dstack = [];
  if (S.view === 'search') S.ret = { v: 'search', q: S.q };
  else if (S.view === 'browse') S.ret = { v: 'browse' };
  else S.ret = null;
  return showDetails(rk);
}
async function showDetails(rk) {
  getResume(rk);
  const m = await getMovie(rk);
  if (!S) return;
  S.cur = m; setView('details'); setFull(true); S.page.innerHTML = detailsRefHtml(m, { esc, ic, withW }); fitAll(S.page); dropBlankCast(S.page);
  getResume(rk).then((r) => {
    const w = S && S.view === 'details' && S.cur === m && S.page.querySelector('[data-watch]');
    if (w && r && r.resume && r.at) w.textContent = `Resume from ${r.at}`;
  });
  // More Like This fills in below the first screen when Plex answers; empty, the section stays hidden.
  getJ(`${API}/movie/${encodeURIComponent(rk)}/similar`).then((j) => {
    const sec = S && S.view === 'details' && S.cur === m && S.page.querySelector('[data-similar]');
    const items = (j && j.items) || [];
    if (!sec || !items.length) return;
    sec.querySelector('[data-similar-row]').innerHTML = similarHtml(items, { esc, withW });
    sec.hidden = false;
  }).catch(() => {});
}
// More: glide down to the rest of the page (Cast first), stopping where the heading sits clear of the Back button.
function moreBelow() {
  const sc = S && S.page.querySelector('[data-dmscroll]');
  const hero = sc && sc.querySelector('.dm-hero');
  const band = S && S.page.querySelector('.dm-topband');
  if (!sc || !hero) return;
  const top = Math.max(0, hero.offsetHeight - (band ? band.offsetHeight * 0.85 : 0));
  try { sc.scrollTo({ top, behavior: 'smooth' }); } catch { sc.scrollTop = top; }
}
async function openWhere(rk, { trailer = '' } = {}) {
  const m = S.cur && S.cur.rk === String(rk) ? S.cur : await getMovie(rk);
  S.cur = m;
  const rooms = await watchRooms();
  if (!rooms.length && !trailer) { toast('No TV rooms found', 'err'); return; }
  let last = ''; try { last = localStorage.getItem(trailer ? LS_TRAILER : LS_ROOM) || ''; } catch { /* none */ }
  const pick = rooms.find((r) => r.id === last) || (trailer ? null : (rooms.find((r) => r.default) || rooms[0]));
  const sel = pick ? pick.id : 'tablet';
  closeModal();
  setFull(true);
  S.where = { trailer: /^\d{1,9}$/.test(String(trailer)) ? String(trailer) : '' };
  S.page.insertAdjacentHTML('beforeend', whereHtml(m, rooms, sel, S.where.trailer));
  S.rooms = rooms; fitAll(S.page);
}
// Trailer on this tablet: the full-screen player on the server's stream of the Plex trailer; closing it returns to the Details page.
function playOnTablet() {
  const m = S.cur; const rk = S.where && S.where.trailer;
  if (!m || !rk || S.sending) return;
  try { localStorage.setItem(LS_TRAILER, 'tablet'); } catch { /* fine */ }
  closeModal();
  openTrailerPlayer({ host: S.page, src: `${API}/trailer/${rk}`, title: m.title, ic, esc });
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

// v2.9.255: the grid button on the Movies landing: pick Libraries or Genres, then one of them; it opens on the Browse grid.
// v2.9.257: a quiet menu that drops from the button itself: a Libraries | Genres switch, then a plain list (name, and the number of
// movies on the right). No pictures. A tap outside closes it.
let FACETS = null;
const fmtN = (c) => Number(c || 0).toLocaleString('en-US');
function pickHtml(tab, d) {
  const seg = ['libs', 'genres'].map((k) => `<button type="button" role="tab" data-picktab="${k}" aria-selected="${k === tab}"${k === tab ? ' class="on"' : ''}>${k === 'libs' ? 'Libraries' : 'Genres'}</button>`).join('');
  let list;
  if (d === undefined) list = `<div class="pk-list">${'<i class="pk-skel"></i>'.repeat(6)}</div>`;
  else if (!d) list = '<p class="pk-none">Your libraries aren’t reachable right now. Try again in a moment.</p>';
  else {
    const rows = tab === 'libs' ? d.libraries.filter((x) => x.count > 0) : d.genres;
    const key = tab === 'libs' ? 'data-picklib' : 'data-pickgenre';
    list = `<div class="pk-list">${rows.map((x) => `<button type="button" class="pk-row" ${key}="${esc(x.name)}"><span>${esc(x.name)}</span><em>${fmtN(x.count)}</em></button>`).join('')}</div>`;
  }
  return `<div class="pk-wrap" data-pop="pick" data-popwrap data-tab="${tab}"><div class="pk-menu" role="dialog" aria-label="Browse movies">
    <nav class="pk-seg" role="tablist">${seg}</nav><div class="pk-scroll">${list}</div></div></div>`;
}
let PICK_TAB = 'libs';
async function openPick(tab = PICK_TAB) {
  if (!S) return;
  PICK_TAB = tab;
  const had = S.page.querySelector('[data-pop="pick"]');
  const html = pickHtml(tab, FACETS ? FACETS.d : undefined);
  if (had) had.outerHTML = html.replace('class="pk-wrap"', 'class="pk-wrap still"'); else { closePop(); S.page.insertAdjacentHTML('beforeend', html); }
  if (FACETS && Date.now() - FACETS.at < 5 * 60e3) return;
  let d = null;
  try { d = await getJ(`${API}/movies/facets`); } catch { d = FACETS ? FACETS.d : null; }
  if (d && Array.isArray(d.libraries) && Array.isArray(d.genres)) FACETS = { d, at: Date.now() }; else d = null;
  const pop = S && S.page.querySelector('[data-pop="pick"]');
  if (pop && pop.dataset.tab === tab) pop.outerHTML = pickHtml(tab, d).replace('class="pk-wrap"', 'class="pk-wrap still"');
}

function closeModal() { const m = S && S.page.querySelector('[data-modal]'); if (m) { m.remove(); setFull(S.view !== 'landing'); } }

// The existing play-to-room hand-off: resume point, then POST /api/luma/play { rk, room, offset }. The chosen room card shows the
// progress: Sending to <Room>..., then Playing in <Room> (the sheet closes a moment later) or a failure line (the sheet stays so another
// room can be tried).
function paintRoom(id, state, text) { paintRoomIn(S.page, id, state, text); }
export function paintRoomIn(root, id, state, text) {
  const cards = [...root.querySelectorAll('.mv-room')];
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
  const trailer = (S.where && S.where.trailer) || '';
  S.sending = true;
  const ok = await sendToRoom({
    room,
    onState: ({ state, text }) => { if (S && S.page.querySelector('.mv-room')) paintRoom(room.id, state, text); },
    post: async () => {
      let offset = 0;
      // a trailer always starts at the beginning and is sent the same way the movie is, with the trailer's rating key
      if (!trailer) { try { const rs = await getJ(`${API}/resume/${m.rk}`); if (rs.resume && rs.offset > 0) offset = rs.offset; } catch { /* from the start */ } }
      const r = await fetch(`${API}/play`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rk: trailer || m.rk, room: room.id, offset }) });
      return r.json().catch(() => ({}));
    },
  });
  if (S) S.sending = false;
  if (ok) {
    try { localStorage.setItem(trailer ? LS_TRAILER : LS_ROOM, room.id); } catch { /* fine */ }
    setTimeout(() => { if (S && !S.sending && S.page.querySelector('[data-modal]')) closeModal(); }, 1800);
  }
}

// Opens on the Movies page; with the page not mounted it mounts it first (into the shell's .cp-main).
// v2.9.243: a title not in the library: its TMDB details (GET /api/luma/tmovie|tshow/<id>). A movie Plex has after all answers with its
// library entry and opens as usual.
let wlIds = null; let wlAt = 0;
async function watchIds(force) {
  if (!force && wlIds && Date.now() - wlAt < 30e3) return wlIds;
  try { const j = await getJ(`${API}/watchlist${force ? '?fresh=1' : ''}`); wlIds = new Set(j.ids || []); wlAt = Date.now(); } catch { /* unknown */ }
  return wlIds || new Set();
}
async function openTmdb(kind, id) {
  if (S.view === 'search') S.ret = { v: 'search', q: S.q };
  let m; try { m = await getJ(`${API}/${kind === 'show' ? 'tshow' : 'tmovie'}/${encodeURIComponent(id)}`); } catch { toast("Couldn't open", 'err'); return; }
  if (!S) return;
  if (m.rk && m.kind === 'movie') { S.dstack = []; return showDetails(m.rk); }
  if (m.rk && m.kind === 'show') return openShow(m.rk);
  m.kind = kind === 'show' ? 'show' : 'movie';
  if (m.kind === 'movie') m.inWatchlist = (await watchIds()).has(Number(m.tmdb));
  else await tvStatus(m);
  if (!S) return;
  S.cur = m; setView('tdetails'); setFull(true);
  S.page.innerHTML = detailsRefHtml(m, { esc, ic, withW }); fitAll(S.page); dropBlankCast(S.page);
}
// An owned show opens on TV Shows; its Back returns to this search.
async function openShow(rk) {
  const fromSearch = S.view === 'search' || !!(S.ret && S.ret.v === 'search');
  const main = S.main; const q = S.view === 'search' ? S.q : (S.ret && S.ret.q) || ''; const exit = S.exit; const scope = S.scope;
  unmountMovies();
  const t = await import('./tvshows.js');
  // v2.9.259: opened from somewhere other than search (the Watchlist page), Back goes straight back there
  if (!fromSearch && exit) return t.mountTv(main, { view: 'show', rk, exit: () => { t.unmountTv(); return exit(); } });
  return t.mountTv(main, { view: 'show', rk, exit: () => { t.unmountTv(); return mountMovies(main, { view: 'search', q, scope, exit }); } });
}
// v2.9.243: a show's Watchlist is Luma's TV, as in Luma: pick what to monitor; Luma adds the show and looks for those episodes.
const MONITORS = [['all', 'Entire series', 'Every season, aired and coming'], ['future', 'Future episodes', 'Only episodes that haven\u2019t aired yet'],
  ['first_season', 'First season', 'Season 1 only'], ['last_season', 'Latest season', 'The newest season only']];
async function tvStatus(m) {
  try {
    const s = await getJ(`${API}/tvstatus/${encodeURIComponent(m.tmdb)}`);
    m.inLuma = !!s.inLuma; const mm = MONITORS.find((x) => x[0] === s.monitor);
    m.monitorLabel = s.inLuma ? (mm ? `Monitoring: ${mm[1]}` : 'In Luma') : '';
  } catch { m.inLuma = false; }
}
function choiceHtml(kind, title, sub, rows) {
  return `<div class="mv-pop mv-choice" data-pop="${kind}" data-popwrap role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="mv-popcard"><header><h3>${esc(title)}<small>${esc(sub)}</small></h3><button type="button" class="mv-round mv-popx" data-popclose aria-label="Close">${ic('x')}</button></header>
      <div class="mv-popbody mv-choices">${rows}</div></div></div>`;
}
function openMonitor() {
  const m = S.cur; if (!m || !m.tmdb) return;
  if (m.inLuma) { toast(`${m.title} is in Luma${m.monitorLabel ? ` \u00b7 ${m.monitorLabel.replace('Monitoring: ', '')}` : ''}`, 'ok'); return; }
  closePop();
  S.page.insertAdjacentHTML('beforeend', choiceHtml('monitor', 'Watchlist', `${m.title} \u00b7 what should Luma get?`,
    MONITORS.map(([k, l, d]) => `<button type="button" class="mv-choice-row" data-monitor="${k}"><b>${esc(l)}</b><span>${esc(d)}</span></button>`).join('')));
}
async function addShow(monitor) {
  const m = S.cur; closePop(); if (!m || !m.tmdb || S.wlBusy) return;
  S.wlBusy = true; toast('Adding to Luma\u2026', 'busy');
  try {
    const r = await fetch(`${API}/tvadd`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tmdb: m.tmdb, monitor }) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error || 'no');
    const mm = MONITORS.find((x) => x[0] === monitor);
    m.inLuma = true; if (!j.already) m.monitorLabel = `Monitoring: ${mm[1]}`; else await tvStatus(m);
    toast(j.already ? 'Already in Luma' : 'Added \u00b7 Luma will look for the episodes', 'ok');
  } catch (e) { toast(e && e.message && e.message !== 'no' ? e.message : "Couldn't add the show", 'err'); }
  if (!S) return;
  S.wlBusy = false;
  if (S.cur === m) { const a = S.page.querySelector('.dm-acts'); if (a) a.innerHTML = actsHtml(m, { esc, ic }); }
}
function openSeasons() {
  const m = S.cur; if (!m || !m.tmdb) return;
  const n = Math.min(60, Math.max(1, Number(m.seasonsCount) || 1));
  closePop();
  S.page.insertAdjacentHTML('beforeend', choiceHtml('seasons', 'Sources', `${m.title} \u00b7 pick a season`,
    `<div class="mv-seasons">${Array.from({ length: n }, (_, i) => `<button type="button" class="mv-season" data-season="${i + 1}">Season ${i + 1}</button>`).join('')}</div>`));
}

// Luma's watchlist, as Luma does it: add (Luma then searches for the movie itself), or remove after a confirm.
async function toggleWatchlist(btn) {
  const m = S.cur; if (!m || !m.tmdb || S.wlBusy) return;
  if (m.inWatchlist && !btn.dataset.sure) { btn.dataset.sure = '1'; btn.querySelector('span').textContent = 'Remove from Watchlist?'; setTimeout(() => { if (btn.isConnected && btn.dataset.sure) { delete btn.dataset.sure; btn.querySelector('span').textContent = 'In Watchlist'; } }, 3500); return; }
  S.wlBusy = true;
  try {
    const r = m.inWatchlist
      ? await fetch(`${API}/watchlist/${m.tmdb}`, { method: 'DELETE', credentials: 'same-origin' })
      : await fetch(`${API}/watchlist`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tmdb: m.tmdb, title: m.title, year: m.year || null }) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error('no');
    m.inWatchlist = !m.inWatchlist; if (wlIds) wlIds[m.inWatchlist ? 'add' : 'delete'](Number(m.tmdb));
    toast(m.inWatchlist ? 'Added to Watchlist \u00b7 Luma will look for it' : 'Removed from Watchlist', 'ok');
  } catch { toast(m.inWatchlist ? "Couldn't remove" : "Couldn't add", 'err'); }
  if (S) S.wlBusy = false;
  if (S && S.cur === m && btn.isConnected) { delete btn.dataset.sure; btn.classList.toggle('on', m.inWatchlist); btn.innerHTML = `${ic(m.inWatchlist ? 'check' : 'plus')}<span>${m.inWatchlist ? 'In Watchlist' : 'Watchlist'}</span>`; }
}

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
  setView('now'); setFull(true); S.page.innerHTML = nowHtml(j.now, j.now.room); fitAll(S.page);
  return true;
}

async function onClick(e) {
  if (S && e.target.matches('.pk-wrap')) return closePop(); // a tap outside the Libraries / Genres menu closes it
  const t = e.target.closest('button, [data-rk], [data-tm], [data-showrk]');
  if (!t || !S) return;
  try {
    if (t.matches('[data-close]') || (e.target.matches('[data-modal]'))) return S.sending ? undefined : closeModal();
    if (t.matches('[data-room]')) return playIn(t.dataset.room);
    if (t.matches('[data-tablet]')) return playOnTablet();
    if (t.matches('[data-trailer]')) return openWhere(S.cur.rk, { trailer: t.dataset.trailer });
    if (t.matches('[data-play]')) return openWhere(t.dataset.play);
    if (t.matches('[data-popclose]') || e.target.matches('[data-popwrap]')) return closePop();
    if (t.matches('[data-info]')) return openPop('info');
    if (t.matches('[data-reviews]')) return openPop('reviews');
    if (t.matches('[data-add]')) return addToWatchlist();
    if (t.matches('[data-wl]')) return toggleWatchlist(t);
    if (t.matches('[data-sources]')) { const m = S.cur; if (m && m.tmdb) openSources(S.page, m, { esc, ic, toast, art: backdropOf(m, withW) }); return; }
    if (t.matches('[data-tvadd]')) return openMonitor();
    if (t.matches('[data-monitor]')) return addShow(t.dataset.monitor);
    if (t.matches('[data-seasons]')) return openSeasons();
    if (t.matches('[data-season]')) { const m = S.cur; const n = Number(t.dataset.season); closePop(); if (m && m.tmdb) openSources(S.page, m, { esc, ic, toast, art: backdropOf(m, withW) }, { season: n }); return; }
    if (t.matches('[data-tm]')) { const [k, id] = t.dataset.tm.split(':'); return openTmdb(k, id); }
    if (t.matches('[data-showrk]')) return openShow(t.dataset.showrk);
    if (t.matches('[data-more]')) return moreBelow();
    if (t.matches('[data-back]')) return goBack();
    if (t.matches('[data-search]')) { S.scope = 'movies'; return showSearch(''); }
    if (t.matches('[data-pick]')) return openPick();
    if (t.matches('[data-picktab]')) return openPick(t.dataset.picktab);
    if (t.matches('[data-picklib]')) { closePop(); return showBrowse('title', false, { library: t.dataset.picklib }); }
    if (t.matches('[data-pickgenre]')) { closePop(); return showBrowse('title', false, { genre: t.dataset.pickgenre }); }
    if (t.matches('[data-scope]')) {
      S.scope = t.dataset.scope; S.shown = RES_ROW;
      S.page.querySelectorAll('[data-scope]').forEach((b) => { const on = b.dataset.scope === S.scope; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
      const inp = S.page.querySelector('[data-q]'); if (inp) inp.placeholder = PLACEHOLDER[S.scope];
      return paintResults();
    }
    if (t.matches('[data-more-res]')) { S.shown = (S.shown || RES_ROW) + RES_ROW * 2; return paintResults(false); }
    if (t.matches('[data-sortmenu]')) return openSortMenu(t);
    if (t.matches('[data-sort]')) { closePop(); if (S.br && S.br.sort !== t.dataset.sort) return showBrowse(t.dataset.sort); return; }
    if (t.matches('[data-all]')) { const k = t.dataset.all; return showBrowse(k === 'new_releases' ? 'released' : k === 'recently_added' ? 'added' : 'title'); }
    if (t.matches('[data-rk]')) return openDetails(t.dataset.rk);
  } catch (err) { console.error(err); }
}

// main: the shell's .cp-main. opts.view: 'landing' (default), 'details', 'where' or 'now'; opts.rk for details and where.
export async function mountMovies(main, opts = {}) {
  main.innerHTML = '<div class="mv-root"><div class="mv-land"></div><div class="mv-scroll"></div></div>';
  S = { main, page: main.querySelector('.mv-scroll'), land: main.querySelector('.mv-land'), landSig: '', hero: null, view: '', home: null, cur: null, rooms: null, toastT: 0, exit: typeof opts.exit === 'function' ? opts.exit : null };
  wirePictures(main.querySelector('.mv-root'));
  document.documentElement.classList.add('mv-open');
  main.querySelector('.mv-root').addEventListener('click', onClick);
  main.querySelector('.mv-root').addEventListener('pointerdown', (e) => { const t = e.target.closest('[data-rk]'); if (t) warmMovie(t.dataset.rk); }, { passive: true });
  let qT = 0;
  main.querySelector('.mv-root').addEventListener('input', (e) => { if (!e.target.matches('[data-q]')) return; S.q = e.target.value; clearTimeout(qT); const v = e.target.value; qT = setTimeout(() => runSearch(v), 250); });
  if (opts.view === 'now') { if (await showNowPlaying()) return; }
  if (opts.view === 'browse') { await showBrowse(opts.sort || 'title'); return; }
  // v2.9.259: straight to a title's details by TMDB id (the Watchlist page); Back goes to opts.exit
  if (opts.view === 'tm' && opts.tm) { await openTmdb(opts.tm.kind === 'show' ? 'show' : 'movie', opts.tm.id); return; }
  if (opts.view === 'search') { S.scope = SCOPES.some(([k]) => k === opts.scope) ? opts.scope : 'all'; await showSearch(opts.q || ''); return; }
  if (opts.view === 'details' || opts.view === 'where') { await showDetails(opts.rk); if (opts.view === 'where') await openWhere(opts.rk); return; }
  await showLanding();
}
export function unmountMovies() { if (S && S.hero) S.hero.stop(); S = null; document.documentElement.classList.remove('mv-open', 'mv-full'); }
