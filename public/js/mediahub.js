// v2.9.223: the Media hub. One page beside the sidebar: the five sections as photo tiles (Music, Movies, TV Shows, Live TV, Sports),
// Continue Watching (the owner's Plex On Deck: movies and episodes), New Movies and New on TV, then the Browse pills.
// It paints at once from the last answer (memory, then localStorage) and refreshes behind the screen; artwork fades in when it has
// loaded instead of trickling in. A movie opens its Movies details, an episode or a show opens TV Shows; Back from there returns here.
// Data: GET /api/luma/hub (Plex directly, served stale-while-refreshing).
// v2.9.244: no Now Playing pill; the top right is Search, every movie and show (Movies & TV, picked on the search page).
import { esc } from './util.js';
import { store } from './store.js';

const API = '/api/luma';
const LS = 'sh.media.hub.v1';
const okImg = (p) => (typeof p === 'string' && p.startsWith(`${API}/img/plex?`) ? p : '');
const withW = (p, w) => { const u = okImg(p); return u ? (/[?&]w=/.test(u) ? u.replace(/([?&]w=)\d+/, `$1${w}`) : `${u}&w=${w}`) : ''; };

const P = {
  music: '<path d="M9 18V5.5l11-2v12.5"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  movies: '<path d="M4 10h16v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="m4 10-.6-3.2a1.4 1.4 0 0 1 1.1-1.6l12.8-2.4a1.4 1.4 0 0 1 1.6 1.1L19.5 7 4 10z"/><path d="m8.2 4.4 2.2 4.1M12.9 3.6l2.2 4.1"/>',
  shows: '<rect x="3" y="5" width="18" height="12.5" rx="2"/><path d="M8.5 21h7M12 17.5V21"/>',
  livetv: '<rect x="3" y="7" width="18" height="12.5" rx="2"/><path d="m8 3 4 4 4-4"/><circle cx="17.5" cy="10.5" r="0.9" fill="currentColor"/>',
  sports: '<circle cx="12" cy="12" r="8.5"/><path d="m12 7.5 4.2 3-1.6 5h-5.2l-1.6-5z"/><path d="M12 3.5v4M20.3 9.6l-4.1 0.9M16.9 19.2l-2.3-3.7M7.1 19.2l2.3-3.7M3.7 9.6l4.1 0.9"/>',
  play: '<path d="M7 4.8v14.4a.8.8 0 0 0 1.2.7l11.3-7.2a.8.8 0 0 0 0-1.4L8.2 4.1A.8.8 0 0 0 7 4.8z" fill="currentColor" stroke="none"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
};
const ic = (n) => `<svg class="mh-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;

export const SECTIONS = [
  { key: 'music', label: 'Music', line: 'Spotify on every speaker', img: '/img/media/music.jpg' },
  { key: 'movies', label: 'Movies', line: 'Your Plex library', img: '/img/media/movies.jpg' },
  { key: 'shows', label: 'TV Shows', line: 'Series and new episodes', img: '/img/media/shows.jpg' },
  { key: 'livetv', label: 'Live TV', line: 'Channels and guide', img: '/img/media/livetv.jpg' },
  { key: 'sports', label: 'Sports', line: 'Scores and schedules', img: '/img/media/sports.jpg' },
];

let MEM = null; // { at, d }
function cached() {
  if (MEM) return MEM;
  try { const j = JSON.parse(localStorage.getItem(LS) || 'null'); if (j && j.d) MEM = j; } catch { /* none */ }
  return MEM;
}
let flight = null;
function fetchHub() {
  if (flight) return flight;
  flight = fetch(`${API}/hub`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (d && Array.isArray(d.continue)) {
      MEM = { at: Date.now(), d };
      try { localStorage.setItem(LS, JSON.stringify(MEM)); } catch { /* full */ }
    }
    return d;
  }).catch(() => null).finally(() => { flight = null; });
  return flight;
}
// Read ahead as the app starts, so the first visit to Media is already filled.
export function prefetchHub() { if (!MEM || Date.now() - MEM.at > 60e3) fetchHub(); }

// Artwork: a plain <img> that fades in once decoded (no grey boxes popping in one by one).
const img = (src, cls = '') => (src ? `<img class="mh-img${cls ? ` ${cls}` : ''}" src="${esc(src)}" alt="" decoding="async" loading="lazy" draggable="false">` : '');

function tile(s) {
  return `<button type="button" class="mh-tile" data-hub="${esc(s.key)}" aria-label="${esc(s.label)}">
    <span class="mh-tile-img" style="background-image:url('${esc(s.img)}')"></span>
    <span class="mh-tile-tx"><b>${esc(s.label)}</b></span></button>`; // v2.9.259: just the name: no corner icon, no line under it
}
function wide(it) {
  const art = withW(it.art, 780) || withW(it.still, 480) || withW(it.poster, 342);
  const pct = it.progress > 0.01 ? Math.max(3, Math.round(it.progress * 100)) : 0;
  const sub = it.kind === 'episode' ? it.sub : it.sub || '';
  const attrs = it.kind === 'episode' ? `data-show="${esc(it.show)}" data-ep="${esc(it.rk)}"` : `data-movie="${esc(it.rk)}"`;
  return `<button type="button" class="mh-wide${pct ? '' : ' nop'}" ${attrs} aria-label="${esc(it.title)}">
    <span class="mh-wide-art">${img(art)}</span>
    <span class="mh-wide-cap"><b>${esc(it.title)}</b>${sub ? `<i>${esc(sub)}</i>` : ''}</span>
    ${pct ? `<span class="mh-prog"><i style="width:${pct}%"></i></span>` : it.kind === 'episode' ? '<span class="mh-badge">Up next</span>' : ''}</button>`;
}
function poster(it) {
  const attrs = it.kind === 'show' ? `data-show="${esc(it.rk)}"` : `data-movie="${esc(it.rk)}"`;
  return `<button type="button" class="mh-poster" ${attrs} aria-label="${esc(it.title)}">
    <span class="mh-poster-art">${img(withW(it.poster, 342))}</span>
    <b>${esc(it.title)}</b><i>${esc(it.sub || '')}</i></button>`;
}
function rail(title, items, kind, all) {
  if (!items || !items.length) return '';
  return `<section class="mh-sec"><header><h2>${esc(title)}</h2>${all ? `<button type="button" class="mh-all" data-all="${esc(all)}">See all${ic('chev')}</button>` : ''}</header>
    <div class="mh-rail ${kind}">${items.map(kind === 'wide' ? wide : poster).join('')}</div></section>`;
}
function bodyHtml(d) {
  if (!d) return '<div class="mh-skel"><span></span><span></span><span></span></div>';
  return `${rail('Continue Watching', d.continue, 'wide')}
    ${rail('New Movies', d.released && d.released.length ? d.released : d.movies, 'poster', 'movies')}
    ${rail('New on TV', d.shows, 'poster', 'shows')}`;
}

let H = null; // { main, el, unsub }

// v2.9.246: the Christmas Movie Wheel banner (Settings > Media switches it off). Its line: tonight's pick, or the countdown.
const wheelOn = () => !(store.settings && store.settings.xmasWheel && store.settings.xmasWheel.on === false);
// Christmas mode opens the wheel from Dec 1 to Christmas Day (when Settings offers it); the rest of the year it is Movie Night
const wheelXmas = (d = new Date()) => !(store.settings && store.settings.xmasWheel && store.settings.xmasWheel.xmasMode === false) && d.getMonth() === 11 && d.getDate() <= 25;
function wheelBanner() {
  const xmas = wheelXmas();
  const n = 12; const seg = 360 / n;
  const minis = Array.from({ length: n }, (_, i) => {
    const a0 = ((i * seg - seg / 2) * Math.PI) / 180; const a1 = (((i + 1) * seg - seg / 2) * Math.PI) / 180;
    return `<path d="M0 0L${(30 * Math.sin(a0)).toFixed(2)} ${(-30 * Math.cos(a0)).toFixed(2)}A30 30 0 0 1 ${(30 * Math.sin(a1)).toFixed(2)} ${(-30 * Math.cos(a1)).toFixed(2)}Z" fill="${i % 2 ? (xmas ? '#13704A' : '#1A1A22') : (xmas ? '#C8202C' : '#9E1B26')}"/>`;
  }).join('');
  return `<button type="button" class="mh-xwheel${xmas ? '' : ' cinema'}" data-xwheel aria-label="${xmas ? 'Christmas Movie Wheel' : 'Movie Wheel'}">
    ${xmas ? `<span class="mh-xw-snow" aria-hidden="true">${'<i></i>'.repeat(14)}</span>` : ''}
    <span class="mh-xw-wheel" aria-hidden="true"><svg viewBox="-34 -34 68 68"><circle r="33" fill="#F6D27A"/><g class="mh-xw-rot">${minis}</g><circle r="8" fill="#F6D27A" stroke="#fff6d8" stroke-width="1.5"/></svg></span>
    <span class="mh-xw-tx"><small>${xmas ? 'Christmas Movie Wheel' : 'Movie Wheel'}</small><b data-xw-line>${xmas ? 'Spin for tonight\'s movie' : 'Can\'t decide? Build a wheel and spin for tonight\'s movie'}</b></span>
    <span class="mh-xw-go" data-xw-go>Spin</span></button>`;
}
function paintWheelLine(l) {
  const b = H && H.el.querySelector('[data-xw-line]'); if (!b || !l || l.mode === 'night') return;
  const go = H.el.querySelector('[data-xw-go]');
  const left = l.daysLeft > 1 ? `${l.daysLeft} days until Christmas` : l.daysLeft === 1 ? 'Christmas Eve!' : l.daysLeft === 0 ? 'Merry Christmas!' : '';
  if (l.today) { b.textContent = `Tonight: ${l.today.title}`; if (go) go.textContent = 'Watch'; }
  else b.textContent = left ? `${left} · Spin for tonight's movie` : 'Spin for tonight\'s movie';
}

function wireImages(root) {
  for (const im of root.querySelectorAll('img.mh-img:not(.in)')) {
    if (im.complete && im.naturalWidth) im.classList.add('in');
    else { im.addEventListener('load', () => im.classList.add('in'), { once: true }); im.addEventListener('error', () => im.classList.add('gone'), { once: true }); }
  }
}
function paintBody(d) {
  if (!H) return;
  const host = H.el.querySelector('[data-mh-body]');
  host.innerHTML = bodyHtml(d);
  wireImages(host);
}

// Back from a movie's details or a show returns to this page.
const back = () => { const m = H && H.main; if (m && m.isConnected) mountHub(m); };
async function onClick(e) {
  const t = e.target.closest('button');
  if (!t || !H) return;
  const main = H.main;
  try {
    if (t.matches('[data-movie]')) { const m = await import('./movies.js'); return m.mountMovies(main, { view: 'details', rk: t.dataset.movie, exit: back }); }
    if (t.matches('[data-show]')) { const m = await import('./tvshows.js'); return m.mountTv(main, { view: 'show', rk: t.dataset.show, ep: t.dataset.ep || '', exit: back }); }
    if (t.matches('[data-all="movies"]')) { const m = await import('./movies.js'); return m.mountMovies(main, { view: 'browse', sort: 'added', exit: back }); }
    if (t.matches('[data-all="shows"]')) { const m = await import('./tvshows.js'); return m.mountTv(main, { view: 'browse', sort: 'added', exit: back }); }
    if (t.matches('[data-xwheel]')) { const m = await import('./xmas-wheel.js'); return m.openWheel(); }
    if (t.matches('[data-gsearch]')) { const m = await import('./movies.js'); return m.mountMovies(main, { view: 'search', scope: 'all', exit: back }); }
  } catch (err) { console.error(err); }
}

// main: the shell's .cp-main. The section tiles carry data-hub, so the shell's own handler opens them (control-panel.js openHubCard).
export function mountHub(main) {
  main.innerHTML = `<div class="mh-page" data-mh>
    <header class="mh-head"><h1>Media</h1>
      <button type="button" class="mh-search" data-gsearch aria-label="Search movies and TV shows">${ic('search')}<span>Search</span></button></header>
    <div class="mh-tiles">${SECTIONS.map(tile).join('')}</div>
    ${wheelOn() ? wheelBanner() : ''}
    <div data-mh-body></div>
    <section class="mh-sec mh-browse"><header><h2>Browse</h2></header><div class="mh-genres" data-hub-genres></div></section>
  </div>`;
  H = { main, el: main.querySelector('[data-mh]') };
  H.el.addEventListener('click', onClick);
  // Read ahead on touch: the show or movie starts loading at pointerdown, so it is usually there by the time the tap completes.
  H.el.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('[data-show], [data-movie]'); if (!t) return;
    if (t.dataset.show) import('./tvshows.js').then((m) => m.warmShow && m.warmShow(t.dataset.show)).catch(() => {});
    else import('./movies.js').then((m) => m.warmMovie && m.warmMovie(t.dataset.movie)).catch(() => {});
  }, { passive: true });
  if (wheelOn()) import('./xmas-wheel.js').then((m) => m.wheelLine()).then((l) => paintWheelLine(l)).catch(() => {});
  const c = cached();
  paintBody(c ? c.d : null);
  if (!c || Date.now() - c.at > 15e3) fetchHub().then((d) => { if (d && H && H.el.isConnected) paintBody(d); });
  import('./video.js').then((m) => { if (H && H.el.isConnected) m.mountMediaPills(H.el.querySelector('[data-hub-genres]')); }).catch((err) => console.error(err));
  // The Movies and TV Shows landings are read ahead, so the next tap is instant.
  import('./movies.js').then((m) => m.prefetchMovies && m.prefetchMovies()).catch(() => {});
  import('./tvshows.js').then((m) => m.prefetchTv && m.prefetchTv()).catch(() => {});
  import('./sports.js').then((m) => m.prefetchSports && m.prefetchSports()).catch(() => {});
}
