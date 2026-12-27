// Video Home and the Home hub: full-screen panels from the menu. Video Home uses the latest Recently Released
// backdrop at movie-card resolution, a clearLogo (no year), four professional tiles, and a fixed set of genre pills
// from the Plex movie library. The last good backdrop, logo and genres are cached so a slow or down Luma still paints.
// The Home hub groups Climate and Cameras. Back on either hub returns one level, to the Home screen.
import { esc, ms } from './util.js';
import { openSheet, svg, backRow, bindBack } from './sheet.js';
import { load } from './lazy.js';
import { openCameras } from './cameras.js';
import { panelStates, openRooms } from './sidebar.js';
import { store, withOverlays, subscribe } from './store.js';
import { climateGlance } from './summary.js';
import { homeCameras } from './layout.js';
import { fetchTvs, paintMiniScreen } from './tvs.js';
import { firstCameraStill } from './camstill.js';
import { printerTileHtml, startTile, openPrinter } from './printer.js';

const LS_HOME = 'sh.media.home';
const LS_VIDEO = 'sh.video.home';
const IMG_CACHE = 'sh-video-home';
const API = '/api/luma';
const ok = (p) => (typeof p === 'string' && p.startsWith(`${API}/img/`) ? p : '');

function fullArt(p) {
  const u = ok(p);
  if (!u) return '';
  if (/[?&]w=/.test(u)) return u.replace(/([?&]w=)\d+/, '$11280');
  return `${u}${u.includes('?') ? '&' : '?'}w=1280`;
}

const TILES = [
  { key: 'movies', cls: 'hub-ic-movies', mark: 'movies', name: 'Movies' },
  { key: 'tv', cls: 'hub-ic-tv', mark: 'tv', name: 'TV Shows' },
  { key: 'sports', cls: 'hub-ic-sports', mark: 'sports', name: 'Sports' },
  { key: 'livetv', cls: 'hub-ic-livetv', mark: 'live tv', name: 'Live TV' },
];

const HOME_TILES = [
  { key: 'climate', cls: 'hub-ic-climate', mark: 'climate', name: 'Climate' },
  { key: 'cameras', cls: 'hub-ic-cameras', mark: 'cameras', name: 'Cameras' },
  { key: 'tvs', cls: 'hub-ic-tvs', mark: 'tvs', name: 'TVs' },
  { key: 'printer', cls: 'hub-ic-printer', mark: '3d printer', name: '3D Printer' },
  { key: 'lights', cls: 'hub-ic-lights', mark: 'lights', name: 'Lights' },
  { key: 'rooms', cls: 'hub-ic-rooms', mark: 'rooms', name: 'Rooms' },
];

// Fixed order and labels from the Echo Show photo. Each maps to a real Plex movie-library genre.
const PILL_ORDER = [
  { label: 'Sci-Fi', match: [/science fiction/i, /sci-?fi/i, /sci-fi\s*&\s*fantasy/i] },
  { label: 'Drama', match: [/^drama$/i] },
  // Family first: Plex's "Children" tag is on only a few movies (2 in Movies), "Family" is the real kids shelf (151).
  { label: 'Kids', match: [/^family$/i, /^kids\s*&\s*family$/i, /^children$/i, /^kids$/i] },
  { label: 'Comedy', match: [/^comedy$/i] },
  { label: 'Documentaries', match: [/^documentary$/i, /^documentaries$/i] },
];

function pickGenre(list, rec) {
  const names = Array.isArray(list) ? list : [];
  for (const re of rec.match) {
    const hit = names.find((n) => re.test(String(n)));
    if (hit) return { label: rec.label, genre: hit };
  }
  return null;
}

const PILLS_V = 2;
function curatePills(list) {
  return PILL_ORDER.map((rec) => pickGenre(list, rec)).filter(Boolean);
}

const lsHome = () => {
  try {
    const j = JSON.parse(localStorage.getItem(LS_HOME) || 'null');
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
};

const readVideoCache = () => {
  try {
    const j = JSON.parse(localStorage.getItem(LS_VIDEO) || 'null');
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
};

const writeVideoCache = (p) => {
  try { localStorage.setItem(LS_VIDEO, JSON.stringify(p)); } catch { /* quota */ }
};

async function blobSrc(url) {
  if (!url) return '';
  try {
    const c = await caches.open(IMG_CACHE);
    const hit = await c.match(url);
    if (hit) return URL.createObjectURL(await hit.blob());
  } catch { /* Cache API may be missing in some webviews */ }
  return '';
}

async function cacheImg(url) {
  if (!url || url.slice(0, 1) !== '/') return;
  try {
    const c = await caches.open(IMG_CACHE);
    if (await c.match(url)) return;
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (r.ok) await c.put(url, r);
  } catch { /* keep the last cached blob */ }
}

const lumaFlight = new Map();
const lumaBackoff = new Map();
async function luma(path, ms = 8000) {
  const route = String(path || '').split('?')[0];
  const until = lumaBackoff.get(route) || 0;
  if (until > Date.now()) throw new Error('backoff');
  if (lumaFlight.has(path)) return lumaFlight.get(path);
  const job = (async () => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(`${API}${path}`, { credentials: 'same-origin', cache: 'no-store', signal: ac.signal });
      if (r.status >= 400 && r.status < 500) {
        const n = (lumaBackoff.get(`${route}:n`) || 0) + 1;
        lumaBackoff.set(`${route}:n`, n);
        lumaBackoff.set(route, Date.now() + Math.min(5 * 60e3, 4000 * (2 ** Math.min(n - 1, 6))));
        throw new Error('luma');
      }
      if (!r.ok) throw new Error('luma');
      lumaBackoff.delete(route); lumaBackoff.delete(`${route}:n`);
      return await r.json();
    } finally { clearTimeout(t); }
  })();
  lumaFlight.set(path, job);
  job.finally(() => { if (lumaFlight.get(path) === job) lumaFlight.delete(path); }).catch(() => {});
  return job;
}

function pickFeature(d) {
  const list = [...((d && d.released) || []), ...((d && d.movies) || [])];
  return list.find((x) => x && (ok(x.art) || x.rk)) || null;
}

function pickLib(libs) {
  const list = Array.isArray(libs) ? libs : [];
  return list.find((n) => /^movies$/i.test(n)) || list[0] || '';
}

function markSvg(text, cls) {
  return `<svg class="hub-mark ${cls || ''}" viewBox="0 0 200 180" aria-hidden="true"><text x="100" y="102" text-anchor="middle">${esc(text)}</text></svg>`;
}

function tileHtml(t) {
  return `<button type="button" class="hub-tile" data-hub="${t.key}"><span class="hub-ic ${t.cls}">${markSvg(t.mark, t.cls)}</span><b>${esc(t.name)}</b></button>`;
}

function homeTileHtml(t) {
  if (t.key === 'printer') return printerTileHtml(t.name);
  const icon = t.key === 'climate' ? ms('thermostat', 36) : t.key === 'tvs' ? ms('tv', 36) : t.key === 'lights' ? ms('lightbulb', 36) : t.key === 'rooms' ? ms('door_front', 36) : ms('videocam', 36);
  const photo = t.key === 'cameras' ? '<img class="hub-tile-photo" alt="" decoding="async" hidden>' : '';
  const glance = t.key === 'climate' ? '<span class="hub-glance" data-climate-glance></span>' : '';
  if (t.key === 'tvs') return `<button type="button" class="hub-tile hub-tile-${t.key}" data-hub="${t.key}"><span class="hub-ic ${t.cls}"><span class="hub-tile-wash" aria-hidden="true"></span><span class="hub-tile-body"><span class="htv" aria-hidden="true"><span class="tvc-tv"><span class="tvc-frame"><span class="tvc-screen off" data-tvs-screen><i class="tvc-glare"></i></span></span><span class="tvc-stand"><i class="neck"></i><i class="base"></i></span></span></span></span></span><b>${esc(t.name)}</b></button>`;
  return `<button type="button" class="hub-tile hub-tile-${t.key}" data-hub="${t.key}"><span class="hub-ic ${t.cls}">${photo}<span class="hub-tile-wash" aria-hidden="true"></span><span class="hub-tile-body"><span class="hub-tile-ic" aria-hidden="true">${icon}</span>${glance}</span></span><b>${esc(t.name)}</b></button>`;
}

function paintClimateTile(root, entities) {
  const tile = root.querySelector('[data-hub="climate"]');
  const glance = root.querySelector('[data-climate-glance]');
  if (!tile || !glance) return;
  const g = climateGlance(entities);
  if (g.mode) tile.dataset.mode = g.mode;
  else delete tile.dataset.mode;
  glance.innerHTML = g.items.map((it) => `<span class="hub-glance-item"><em>${esc(it.temp)}</em><small>${esc(it.name)}</small></span>`).join('');
}

// The TV's tile is a small TV showing the first playing room's picture and "N Playing" (or "All off"). It reads /api/tvs when the hub opens
// and again when a media player changes.
async function paintTvTile(root, maxAge) {
  const screen = root.querySelector('[data-tvs-screen]');
  if (!screen) return;
  const j = await fetchTvs(maxAge);
  if (!j || !root.isConnected) return;
  paintMiniScreen(screen, j);
}

async function setCameraPhoto(root, entities, settings) {
  const img = root.querySelector('.hub-tile-photo');
  if (!img) return;
  const tile = img.closest('.hub-tile');
  const hit = await firstCameraStill(homeCameras(entities, settings));
  if (!root.isConnected || !hit.id || !hit.response) return;
  let href = '';
  try {
    const blob = await hit.response.blob();
    if (!blob || blob.size < 512) return;
    href = URL.createObjectURL(blob);
  } catch { return; }
  if (!root.isConnected) { URL.revokeObjectURL(href); return; }
  const clear = () => { if (href) { URL.revokeObjectURL(href); href = ''; } };
  img.addEventListener('load', () => {
    if (img.naturalWidth) { img.hidden = false; img.classList.add('in'); if (tile) tile.classList.add('has-photo'); }
    else clear();
  }, { once: true });
  img.addEventListener('error', () => { clear(); img.removeAttribute('src'); if (tile) tile.classList.remove('has-photo'); }, { once: true });
  img.src = href;
}

// Favorites leads the row as a pill like the genres; it opens the shows saved in Settings.
const FAV_PILL = '<button type="button" class="hub-pill" data-fav-pill>Favorites</button>';

function pillsHtml(list, lib) {
  return FAV_PILL + (list || []).map((p) => {
    const label = typeof p === 'string' ? p : p.label;
    const genre = typeof p === 'string' ? p : p.genre;
    return `<button type="button" class="hub-pill" data-genre="${esc(genre)}" data-lib="${esc(lib || '')}">${esc(label)}</button>`;
  }).join('');
}

function paintPills(el, list, lib) {
  if (!el) return;
  el.hidden = false;
  el.innerHTML = pillsHtml(list, lib);
}

// v2.9.188: the Control Panel Media hub shows the same Favorites + genre pills Video Home did, and
// opens the same pages (Favorites to Party Mode / Go to Show, a genre to that library).
export function mountMediaPills(host) {
  if (!host) return;
  const memorized = readVideoCache();
  const genres = cachedPills(memorized);
  const lib0 = (memorized && memorized.library) || '';
  paintPills(host, genres, lib0);
  (async () => {
    let g;
    try { g = await luma('/genres', 8000); } catch { /* keep the cached pills */ }
    if (!host.isConnected) return;
    const list = curatePills((g && g.genres) || []);
    const library = pickLib((g && g.libraries) || []);
    if (!list.length) return;
    paintPills(host, list, library);
    const next = { ...(readVideoCache() || {}), genres: list, pillsV: PILLS_V, library, at: Date.now() };
    writeVideoCache(next);
  })();
  host.addEventListener('click', (e) => {
    if (e.target.closest('[data-fav-pill]')) {
      load('media').then((m) => m.openMedia({ favorites: true })).catch((err) => console.error(err));
      return;
    }
    const pill = e.target.closest('[data-genre]');
    if (!pill) return;
    const name = pill.dataset.genre;
    const library = pill.dataset.lib;
    load('media').then((m) => m.openMedia({ genre: name, library })).catch((err) => console.error(err));
  });
}


function cachedPills(memorized) {
  const raw = (memorized && memorized.genres) || [];
  if (!raw.length) return [];
  // pills saved before v2.9.255 sent Kids to "Children"; wait for the fresh list instead of painting them
  if (raw[0] && typeof raw[0] === 'object' && raw[0].label) return memorized.pillsV === PILLS_V ? raw : [];
  return curatePills(raw);
}

function showImg(img, { onFail, onLoad, net } = {}) {
  const okLoad = () => {
    if (img.naturalWidth) {
      img.classList.add('in');
      if (onLoad) onLoad();
      if (net) cacheImg(net);
    } else fail();
  };
  const fail = () => { img.remove(); if (onFail) onFail(); };
  img.addEventListener('load', okLoad);
  img.addEventListener('error', fail);
  if (img.complete) {
    if (img.naturalWidth) okLoad();
    else fail();
  }
}

async function setBackdrop(bg, src, { preferCache = false } = {}) {
  if (!src || !bg) return;
  let href = src;
  if (preferCache) href = (await blobSrc(src)) || src;
  const cur = bg.querySelector('img');
  if (cur && cur.getAttribute('data-src') === src && cur.naturalWidth) {
    cur.classList.add('in');
    return;
  }
  if (cur && cur.src && cur.src.startsWith('blob:')) try { URL.revokeObjectURL(cur.src); } catch { /* gone */ }
  bg.innerHTML = `<img src="${esc(href)}" alt="" decoding="async" data-hub-art data-src="${esc(src)}">`;
  const img = bg.querySelector('img');
  showImg(img, {
    net: href === src ? src : '',
    onFail: preferCache && href !== src ? () => { setBackdrop(bg, src, { preferCache: false }); } : null,
  });
}

async function setBrand(brand, { logo, title, preferCache = false } = {}) {
  const fallback = () => { brand.innerHTML = title ? `<b class="hub-tt">${esc(title)}</b>` : ''; };
  if (!logo) { fallback(); return; }
  let href = logo;
  if (preferCache) href = (await blobSrc(logo)) || logo;
  brand.innerHTML = `<img class="hub-logo" src="${esc(href)}" alt="${esc(title || '')}" data-hub-logo data-src="${esc(logo)}">`;
  showImg(brand.querySelector('img'), {
    net: href === logo ? logo : '',
    onFail: () => {
      if (preferCache && href !== logo) setBrand(brand, { logo, title, preferCache: false });
      else fallback();
    },
  });
}

export function openVideoHome() {
  const memorized = readVideoCache();
  const cached = lsHome();
  const feat = pickFeature(cached);
  const art = (memorized && memorized.backdrop) || fullArt(feat && feat.art);
  const logo = (memorized && ok(memorized.logo) && memorized.logo) || '';
  const title = (memorized && memorized.title) || (feat && feat.title) || '';
  const genres = cachedPills(memorized);
  const lib = (memorized && memorized.library) || '';
  const html = `
    <div class="hub-bg" data-hub-bg></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow('Video Home')}
    <button type="button" class="hub-now" data-hub-now hidden></button>
    <div class="hub-brand" data-hub-brand>${title && !logo ? `<b class="hub-tt">${esc(title)}</b>` : ''}</div>
    <div class="hub-tiles">${TILES.map(tileHtml).join('')}</div>
    <div class="hub-genres" data-hub-genres>${pillsHtml(genres, lib)}</div>`;
  const sheet = openSheet({ cls: 'hub video', label: 'Video Home', html, page: true });
  const el = sheet.el;
  bindBack(sheet);
  const brand = el.querySelector('[data-hub-brand]');
  const bg = el.querySelector('[data-hub-bg]');
  const pills = el.querySelector('[data-hub-genres]');

  // The movie playing on Plex: a pill that opens the movie Now Playing screen.
  const nowBtn = el.querySelector('[data-hub-now]');
  const paintNow = (n) => {
    if (!n) { nowBtn.hidden = true; return; }
    nowBtn.innerHTML = `<em class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></em><span>${esc(n.title)}</span>${n.room ? `<span>·</span><span>${esc(n.room)}</span>` : ''}`;
    nowBtn.classList.toggle('live', n.state === 'playing');
    nowBtn.hidden = false;
  };
  load('moviepl').then((m) => {
    m.initMovieNow();
    paintNow(m.movieNow());
    const off = m.onMovieNow((n) => { if (!el.isConnected) off(); else paintNow(n); });
  }).catch(() => {});

  const save = (p) => {
    const next = { ...(readVideoCache() || {}), ...p, at: Date.now() };
    writeVideoCache(next);
  };

  if (art) setBackdrop(bg, art, { preferCache: true });
  if (logo || title) setBrand(brand, { logo, title, preferCache: !!logo });

  (async () => {
    let d = cached;
    try { d = await luma('/home', 8000); } catch { /* keep the cached rows */ }
    if (!sheet.el.isConnected) return;
    const f = pickFeature(d) || feat;
    if (f) {
      const backdrop = fullArt(f.art);
      if (backdrop) setBackdrop(bg, backdrop);
      const name = f.title || title;
      if (name && !el.querySelector('.hub-logo')) setBrand(brand, { title: name });
      save({ title: name, backdrop: backdrop || art, rk: f.rk, kind: f.kind });
    }
    if (!f || !f.rk) return;
    const path = f.kind === 'show' ? `/show/${f.rk}` : `/movie/${f.rk}`;
    try {
      const det = await luma(path, 10000);
      if (!sheet.el.isConnected) return;
      const backdrop = fullArt((det && det.backdrop) || (f && f.art) || '');
      if (backdrop) setBackdrop(bg, backdrop);
      const name = (det && det.title) || (f && f.title) || '';
      setBrand(brand, { logo: det && ok(det.logo) ? det.logo : '', title: name });
      save({ title: name, backdrop, logo: det && ok(det.logo) ? det.logo : '', rk: f.rk, kind: f.kind });
    } catch { /* logo and full backdrop stay on the cache if Luma is slow */ }
  })();

  (async () => {
    let g;
    try { g = await luma('/genres', 8000); } catch { /* keep the cached pills */ }
    if (sheet.el !== document.querySelector('.sheet.hub.video')) return;
    const list = curatePills((g && g.genres) || []);
    const library = pickLib((g && g.libraries) || []);
    if (!list.length) return;
    paintPills(pills, list, library);
    save({ genres: list, pillsV: PILLS_V, library });
  })();

  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-hub-now]')) {
      load('moviepl').then((m) => { sheet.close(true); m.initMovieNow(); m.showMovieNow(); }).catch((err) => console.error(err));
      return;
    }
    if (e.target.closest('[data-fav-pill]')) {
      load('media').then((m) => m.openMedia({ favorites: true })).catch((err) => console.error(err));
      return;
    }
    const pill = e.target.closest('[data-genre]');
    if (pill) {
      const name = pill.dataset.genre;
      const library = pill.dataset.lib;
      load('media').then((m) => m.openMedia({ genre: name, library })).catch((err) => console.error(err));
      return;
    }
    const t = e.target.closest('[data-hub]');
    if (!t) return;
    const key = t.dataset.hub;
    if (key === 'movies') load('media').then((m) => m.openMedia()).catch((err) => console.error(err));
    else if (key === 'tv') load('media').then((m) => m.openMedia({ shows: true })).catch((err) => console.error(err));
    else if (key === 'livetv') load('livetv').then((m) => m.openLiveTv()).catch((err) => console.error(err));
    else if (key === 'sports') import('./sports.js').then((m) => m.openSports()).catch((err) => console.error(err));
  });
  return sheet;
}

export function openHomeHub() {
  const ents = withOverlays();
  const st = panelStates(ents, store.lights);
  const tiles = HOME_TILES.filter((t) => t.key === 'tvs' || t.key === 'printer' || t.key === 'lights' || t.key === 'rooms' || (st[t.key] && !st[t.key].hidden));
  const html = `
    <div class="hub-bg hub-bg-home" data-hub-bg></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow('Home')}
    <div class="hub-tiles${tiles.length >= 5 ? ' six' : tiles.length > 3 ? ' four' : tiles.length > 2 ? ' three' : ''}">${tiles.map(homeTileHtml).join('')}</div>`;
  let stopPrinter = () => {};
  const sheet = openSheet({ cls: 'hub homehub', label: 'Home', html, page: true, onClose: () => stopPrinter() });
  bindBack(sheet);
  const img = sheet.el.querySelector('[data-hub-bg] img');
  if (img) showImg(img);
  paintClimateTile(sheet.el, ents);
  setCameraPhoto(sheet.el, ents, store.settings);
  paintTvTile(sheet.el, 4000);
  stopPrinter = startTile(sheet.el);
  const off = subscribe((type, id) => {
    if (!sheet.el.isConnected) { off(); return; }
    if (type === 'snapshot' || type === 'entity' || type === 'settings') paintClimateTile(sheet.el, withOverlays());
    if (type === 'entity' && typeof id === 'string' && id.startsWith('media_player.')) paintTvTile(sheet.el, 8000);
  });
  sheet.el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-hub]');
    if (!t) return;
    const key = t.dataset.hub;
    if (key === 'climate') load('nest').then((m) => m.openThermostats()).catch((err) => console.error(err));
    else if (key === 'cameras') openCameras();
    else if (key === 'tvs') import('./tvs.js').then((m) => m.openTvs()).catch((err) => console.error(err));
    else if (key === 'printer') openPrinter();
    else if (key === 'lights') load('lightshub').then((m) => m.openLightsHub()).catch((err) => console.error(err));
    else if (key === 'rooms') openRooms();
  });
  return sheet;
}
