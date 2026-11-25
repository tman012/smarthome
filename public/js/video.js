// Video Home and the Home hub: full-screen panels from the menu. Video Home uses the latest Recently Released
// backdrop at movie-card resolution, a clearLogo or serif title, four wordmark tiles, and genre pills from the
// Plex movie library. The Home hub groups Climate and Cameras. Back on either hub returns to the Home screen.
import { esc } from './util.js';
import { openSheet, svg } from './sheet.js';
import { load } from './lazy.js';
import { openCameras } from './cameras.js';
import { panelStates } from './sidebar.js';
import { store, withOverlays } from './store.js';

const LS_HOME = 'sh.media.home';
const API = '/api/luma';
const ok = (p) => (typeof p === 'string' && p.startsWith(`${API}/img/`) ? p : '');

// Use the same art source the movie card uses: Plex (or TMDB) at w=1280.
function fullArt(p) {
  const u = ok(p);
  if (!u) return '';
  if (/[?&]w=/.test(u)) return u.replace(/([?&]w=)\d+/, '$11280');
  return `${u}${u.includes('?') ? '&' : '?'}w=1280`;
}

const TILES = [
  { key: 'movies', cls: 'hub-ic-movies', mark: 'movies', name: 'Movies', smile: true },
  { key: 'tv', cls: 'hub-ic-tv', mark: 'TV', name: 'TV' },
  { key: 'sports', cls: 'hub-ic-sports', mark: 'sports', name: 'Sports' },
  { key: 'livetv', cls: 'hub-ic-livetv', mark: 'live tv', name: 'Live TV' },
];

const HOME_TILES = [
  { key: 'climate', cls: 'hub-ic-climate', mark: 'climate', name: 'Climate' },
  { key: 'cameras', cls: 'hub-ic-cameras', mark: 'cameras', name: 'Cameras' },
];

const SMILE = `<svg class="hub-smile" viewBox="0 0 140 22" aria-hidden="true"><path d="M8 6c34 15 88 15 120 1.5" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"/><path d="M118 3.8l13.5 3.4-6.2 10.2" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const lsHome = () => {
  try {
    const j = JSON.parse(localStorage.getItem(LS_HOME) || 'null');
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
};

async function luma(path) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${API}${path}`, { credentials: 'same-origin', cache: 'no-store', signal: ac.signal });
    if (!r.ok) throw new Error('luma');
    return await r.json();
  } finally { clearTimeout(t); }
}

function pickFeature(d) {
  const list = [...((d && d.released) || []), ...((d && d.movies) || [])];
  return list.find((x) => x && (ok(x.art) || x.rk)) || null;
}

function yearOf(feat, det) {
  const y = det && det.year != null ? String(det.year) : '';
  if (/^\d{4}$/.test(y)) return y;
  const sub = feat && feat.sub ? String(feat.sub) : '';
  return /^\d{4}$/.test(sub) ? sub : '';
}

function backRow(label) {
  return `<button type="button" class="hub-back" data-hub-back>${svg('back', 22)}<span>${esc(label)}</span></button>`;
}

function tileHtml(t) {
  return `<button type="button" class="hub-tile" data-hub="${t.key}"><span class="hub-ic ${t.cls}"><span class="hub-wm">${esc(t.mark)}</span>${t.smile ? SMILE : ''}</span><b>${esc(t.name)}</b></button>`;
}

function bindBack(sheet) {
  const btn = sheet.el.querySelector('[data-hub-back]');
  if (btn) btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); sheet.close(); });
}

function showImg(img, onFail) {
  const okLoad = () => { if (img.naturalWidth) img.classList.add('in'); else fail(); };
  const fail = () => { img.remove(); if (onFail) onFail(); };
  img.addEventListener('load', okLoad);
  img.addEventListener('error', fail);
  if (img.complete) {
    if (img.naturalWidth) okLoad();
    else fail();
  }
}

function setBackdrop(bg, src) {
  if (!src) return;
  const cur = bg.querySelector('img');
  if (cur && cur.getAttribute('src') === src) {
    if (cur.naturalWidth) cur.classList.add('in');
    return;
  }
  bg.innerHTML = `<img src="${esc(src)}" alt="" decoding="async" data-hub-art>`;
  const img = bg.querySelector('img');
  showImg(img);
}

function setBrand(brand, { logo, title, year }) {
  const y = year ? `<span class="hub-year">${esc(year)}</span>` : '';
  if (logo) {
    brand.innerHTML = `<img class="hub-logo" src="${esc(logo)}" alt="${esc(title || '')}" data-hub-logo>${y}`;
    showImg(brand.querySelector('img'), () => {
      brand.innerHTML = title ? `<b class="hub-tt">${esc(title)}</b>${y}` : y;
    });
    return;
  }
  brand.innerHTML = title ? `<b class="hub-tt">${esc(title)}</b>${y}` : y;
}

export function openVideoHome() {
  const cached = lsHome();
  const feat = pickFeature(cached);
  const art = fullArt(feat && feat.art);
  const title = feat && feat.title ? feat.title : '';
  const year = yearOf(feat, null);
  const html = `
    <div class="hub-bg" data-hub-bg>${art ? `<img src="${esc(art)}" alt="" decoding="async" data-hub-art>` : ''}</div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow('Video Home')}
    <div class="hub-brand" data-hub-brand>${title ? `<b class="hub-tt">${esc(title)}</b>` : ''}${year ? `<span class="hub-year">${esc(year)}</span>` : ''}</div>
    <div class="hub-tiles">${TILES.map(tileHtml).join('')}</div>
    <div class="hub-genres" data-hub-genres hidden></div>`;
  const sheet = openSheet({ cls: 'hub video', label: 'Video Home', html });
  const el = sheet.el;
  bindBack(sheet);
  const art0 = el.querySelector('[data-hub-art]');
  if (art0) showImg(art0);

  const brand = el.querySelector('[data-hub-brand]');
  const bg = el.querySelector('[data-hub-bg]');
  const apply = (d, det) => {
    const f = pickFeature(d) || feat;
    if (!f && !det) return;
    const backdrop = fullArt((det && det.backdrop) || (f && f.art) || '');
    if (backdrop) setBackdrop(bg, backdrop);
    const name = (det && det.title) || (f && f.title) || '';
    setBrand(brand, { logo: det && ok(det.logo) ? det.logo : '', title: name, year: yearOf(f, det) });
  };

  (async () => {
    let d = cached;
    try { d = await luma('/home'); } catch { /* use the saved rows when Luma is down */ }
    if (!sheet.el.isConnected) return;
    apply(d, null);
    const f = pickFeature(d);
    if (!f || !f.rk) return;
    const path = f.kind === 'show' ? `/show/${f.rk}` : `/movie/${f.rk}`;
    try {
      const det = await luma(path);
      if (!sheet.el.isConnected) return;
      apply(d, det);
    } catch { /* logo and full backdrop are optional if Luma is slow */ }
  })();

  const pills = el.querySelector('[data-hub-genres]');
  (async () => {
    let g;
    try { g = await luma('/genres'); } catch { return; }
    if (sheet.el !== document.querySelector('.sheet.hub.video')) return;
    const list = (g && g.genres) || [];
    const libs = (g && g.libraries) || [];
    const lib = libs[0] || '';
    if (!list.length) return;
    pills.hidden = false;
    pills.innerHTML = list.slice(0, 8).map((name) => `<button type="button" class="hub-pill" data-genre="${esc(name)}" data-lib="${esc(lib)}">${esc(name)}</button>`).join('');
  })();

  el.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-genre]');
    if (pill) {
      const name = pill.dataset.genre;
      const lib = pill.dataset.lib;
      load('media').then((m) => m.openMedia({ genre: name, library: lib })).catch((err) => console.error(err));
      return;
    }
    const t = e.target.closest('[data-hub]');
    if (!t) return;
    const key = t.dataset.hub;
    if (key === 'movies') load('media').then((m) => m.openMedia()).catch((err) => console.error(err));
    else if (key === 'tv') load('media').then((m) => m.openMedia({ shows: true })).catch((err) => console.error(err));
    else if (key === 'livetv') load('livetv').then((m) => m.openLiveTv()).catch((err) => console.error(err));
    else if (key === 'sports') import('./games.js').then((m) => m.openSports({ onBack: () => openVideoHome() })).catch((err) => console.error(err));
  });
  return sheet;
}

export function openHomeHub() {
  const st = panelStates(withOverlays(), store.lights);
  const tiles = HOME_TILES.filter((t) => st[t.key] && !st[t.key].hidden);
  const html = `
    <div class="hub-bg hub-bg-home" data-hub-bg><img src="/img/wallpaper-blur.jpg" alt="" decoding="async"></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow('Home')}
    <div class="hub-tiles">${tiles.map(tileHtml).join('')}</div>`;
  const sheet = openSheet({ cls: 'hub homehub', label: 'Home', html });
  bindBack(sheet);
  const img = sheet.el.querySelector('[data-hub-bg] img');
  if (img) showImg(img);
  sheet.el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-hub]');
    if (!t) return;
    const key = t.dataset.hub;
    if (key === 'climate') load('nest').then((m) => m.openThermostats()).catch((err) => console.error(err));
    else if (key === 'cameras') openCameras();
  });
  return sheet;
}
