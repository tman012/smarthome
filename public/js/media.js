// The Media popup: library browse and art through /api/luma (Plex-direct on the server, Luma for Play). Search, Recently Released movies, the newest movies and TV in the library, and
// Luma's expanded view for a title (art, logo, ratings, plot; Play on a room's TV, Trailer, Cast, Reviews, and Seasons for
// a show). Everything goes through /api/luma/*, the server's narrow proxy to Luma.
// v2.9.9: opens from memory (the last rows show at once and refresh quietly), details read ahead on touch and are kept,
// every read is retried, pull down at the top reloads the rows, search is Luma's (library, then Find More from TMDb),
// and a movie has Luma's Watchlist and Sources. v2.9.47: Libraries opens every Plex movie and TV library as a scrollable grid; the rails stay as they are. v2.9.49: a right-edge A-Z slider jumps the paged grid by title letter.
import { esc, ms } from './util.js';
import { openSheet, svg, backRow, bindBack, setBackLabel } from './sheet.js';
import { store } from './store.js';
import { fxIc, heroHtml, roomPickHtml } from './roompick.js';

const API = '/api/luma';
const LS_ROOM = 'sh.media.room';
const LS_HOME = 'sh.media.home';
const LS_GRID = 'sh.media.libGrid';
function gridKey(name, sort, dir, genre) { return `${name}|${sort || 'title'}|${dir || ''}|${genre || ''}`; }
function readGrid(name, sort, dir, genre) {
  try {
    const all = JSON.parse(lsGet(LS_GRID, '{}')) || {};
    const v = all[gridKey(name, sort, dir, genre)];
    if (v && Array.isArray(v.items) && Date.now() - (v.at || 0) < 6 * 3600e3) return v;
  } catch { /* private mode */ }
  return null;
}
function writeGrid(name, sort, dir, genre, rec) {
  try {
    const all = JSON.parse(lsGet(LS_GRID, '{}')) || {};
    all[gridKey(name, sort, dir, genre)] = { items: (rec.items || []).slice(0, 120), total: rec.total, start: rec.start || 0, at: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > 12) {
      keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0)).slice(0, keys.length - 12).forEach((k) => { delete all[k]; });
    }
    lsSet(LS_GRID, JSON.stringify(all));
  } catch { /* quota */ }
}
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const ok = (p) => (typeof p === 'string' && p.startsWith(`${API}/img/`) ? p : '');
const img = (p, cls = '', alt = '') => (ok(p) ? `<img class="md-fade${cls ? ` ${cls}` : ''}" src="${esc(p)}" alt="${esc(alt)}" decoding="async">` : '');
const initials = (n) => String(n || '').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const hm = (mins) => (mins ? (mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60 ? `${mins % 60}m` : ''}`.trim() : `${mins}m`) : '');
const DF = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const fmtDate = (d) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return ''; return DF.format(new Date(`${d}T12:00:00`)); };
const wait = (ms_) => new Promise((r) => setTimeout(r, ms_));

const I = {
  play: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>',
  trailer: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="2.5"/><path d="M7 2.5v19M17 2.5v19M2.5 12h19M2.5 7H7M2.5 17H7M17 17h4.5M17 7h4.5"/></svg>',
  cast: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  reviews: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>',
  seasons: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  tv: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  inwl: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  sources: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M4 19h16"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  tomato: (fresh) => `<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">${fresh ? '<circle cx="12" cy="13.5" r="8.5" fill="#FA320A"/><path d="M8.5 4.5c1.6.4 2.6 1.3 3.5 2.6.9-1.3 2.2-2.2 4-2.4-1 1.3-1.4 2.3-1.3 3.4-1.7-.9-3.6-.9-5.4.2.3-1.4 0-2.6-.8-3.8z" fill="#00912D"/>' : '<path d="M4 9.5l3.5-.5 1-3 2.5 2.5 3-2 .5 3.5 4 .5-2 3 2.5 3-4 .5-.5 3.5-3-2-2.5 2.5-1-3-3.5-.5 2-3z" fill="#0AC855"/>'}</svg>`,
  popcorn: (up) => `<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">${up ? '<path d="M6 10h12l-1.6 11H7.6z" fill="#FA320A"/><path d="M9 10.5l.5 10M12 10.5v10M15 10.5l-.5 10" stroke="#fff" stroke-width="1.2"/><circle cx="8" cy="8" r="2.6" fill="#FFD700"/><circle cx="12" cy="6.5" r="3" fill="#FFE45C"/><circle cx="16" cy="8" r="2.6" fill="#FFD700"/>' : '<path d="M6 10h12l-1.6 11H7.6z" fill="#0AC855" transform="rotate(-12 12 15)"/><circle cx="7" cy="20" r="1.6" fill="#FFE45C"/><circle cx="17.5" cy="20.5" r="1.4" fill="#FFE45C"/>'}</svg>`,
};

// a read is tried three times on a drop or 5xx; 4xx is never retried. Identical in-flight GETs share one request.
const apiFlight = new Map();
const apiBackoff = new Map();
async function api(p, opts = {}) {
  const read = !opts.method || opts.method === 'GET';
  const path = String(p || '').split('?')[0];
  const until = apiBackoff.get(path) || 0;
  if (until > Date.now()) { const e = new Error('backoff'); e.status = 429; throw e; }
  const key = `${opts.method || 'GET'} ${p}`;
  if (read && apiFlight.has(key)) return apiFlight.get(key);
  const job = (async () => {
    const tries = read ? 3 : 1;
    for (let i = 0; ; i += 1) {
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), opts.timeout || 15000);
      let r = null; let j = null;
      try {
        r = await fetch(API + p, { cache: 'no-store', ...opts, signal: ac.signal });
        j = await r.json().catch(() => null);
      } catch { r = null; } finally { clearTimeout(timer); }
      if (r && r.ok) { apiBackoff.delete(path); apiBackoff.delete(`${path}:n`); return j; }
      const retry = !r || r.status >= 500;
      if (!retry) {
        const n = (apiBackoff.get(`${path}:n`) || 0) + 1;
        apiBackoff.set(`${path}:n`, n);
        apiBackoff.set(path, Date.now() + Math.min(5 * 60e3, 4000 * (2 ** Math.min(n - 1, 6))));
        const e = new Error(`HTTP ${r.status}`); e.status = r.status; e.body = j; throw e;
      }
      if (i + 1 >= tries) { const e = new Error(`HTTP ${r ? r.status : 0}`); e.status = r ? r.status : 0; e.body = j; throw e; }
      await wait(i ? 1200 : 400);
    }
  })();
  if (read) {
    apiFlight.set(key, job);
    job.finally(() => { if (apiFlight.get(key) === job) apiFlight.delete(key); }).catch(() => {}); // the caller handles the error
  }
  return job;
}
const send = (p, method, body) => api(p, { method, headers: { 'Content-Type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body), timeout: 60000 });
// kept for the life of the page, so the popup reopens at once
const MEM = { home: null, det: new Map(), wl: null, wlAt: 0, cs: null };
const detPath = (kind, rk) => ({ movie: `/movie/${rk}`, show: `/show/${rk}`, tmovie: `/tmovie/${rk}`, tshow: `/tshow/${rk}` }[kind]);
function loadDetail(kind, rk) {
  const k = `${kind}:${rk}`; const c = MEM.det.get(k);
  if (c && Date.now() - c.at < 10 * 60e3) return c.p;
  const p = api(detPath(kind, rk));
  MEM.det.set(k, { at: Date.now(), p });
  p.catch(() => { if (MEM.det.get(k) && MEM.det.get(k).p === p) MEM.det.delete(k); });
  if (MEM.det.size > 120) MEM.det.delete(MEM.det.keys().next().value);
  return p;
}
// resolves once the image has decoded (or failed). Successful decodes are cached for re-entry.
const DEC = new Map();
function decoded(src, max = 1500) {
  if (!ok(src)) return Promise.resolve(false);
  let p = DEC.get(src);
  if (!p) {
    p = new Promise((r) => {
      const i = new Image();
      i.decoding = 'async';
      i.onload = () => (i.decode ? i.decode().then(() => r(true), () => r(true)) : r(true));
      i.onerror = () => r(false);
      i.src = src;
    }).then((good) => {
      if (!good && DEC.get(src) === p) DEC.delete(src);
      return good;
    });
    DEC.set(src, p);
    if (DEC.size > 80) {
      const first = DEC.keys().next().value;
      if (first !== src) DEC.delete(first);
    }
  }
  if (max == null) return p;
  return Promise.race([p, wait(max).then(() => false)]);
}

export function openMedia(opts = {}) {
  const S = { closed: false, q: '', seq: 0, dseq: 0, cur: null, toastT: 0, searchT: 0, home: null, more: false, sr: null, view: 'home', lib: null };
  const AZ = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const html = `
    ${backRow('Movies')}
    <div class="md-top"><label class="au-sbox glass md-sbox"><span class="si">${svg('search', 22)}</span><input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search Movies and TV" aria-label="Search"><button type="button" class="au-clear" data-clear aria-label="Clear" hidden>${svg('close', 18)}</button></label><button type="button" class="md-libs-btn glass" data-libs>Libraries</button></div>
    <div class="md-ptr" data-ptr aria-hidden="true"><i></i></div>
    <div class="md-scroll" data-scroll></div>
    <div class="md-az" data-az hidden><b class="md-az-bubble" data-az-bubble hidden></b>${AZ.map((l) => `<span data-az-l="${l}">${l}</span>`).join('')}</div>
    <div class="md-x" data-x hidden></div>
    <div class="tv-toast" data-toast hidden></div>`;
  const sheet = openSheet({ cls: 'media', label: 'Movies', html, onClose, page: true });
  const el = sheet.el;
  sheet.onEscape = () => {
    if (el.querySelector('.md-lay')) { closeLayer(); return true; }
    if (el.querySelector('.md-trl')) { closeTrailer(); return true; }
    if (el.querySelector('.md-seas')) { closeSeasons(); return true; }
    if (el.classList.contains('md-open')) { closeDetail(); return true; }
    return false;
  };
  const $ = (s) => el.querySelector(s);
  const scroller = $('[data-scroll]'); const xv = $('[data-x]'); const input = $('input[type="search"]'); const clearBtn = $('[data-clear]');

  const onSettings = () => {
    if (S.closed || S.q) return;
    if (S.view === 'favs') { renderFavs({ quiet: true }); return; }
    if (!S.cur) renderHome({ fresh: false });
  };
  document.addEventListener('sh:settings', onSettings);
  function onClose() { S.closed = true; document.removeEventListener('sh:settings', onSettings); clearTimeout(S.toastT); clearTimeout(S.searchT); clearTimeout(S.idleT); clearTimeout(S.azT); clearTimeout(S.preT); unfit(); }

  // pictures fade in once loaded; one that fails leaves the tile or initials behind it
  el.addEventListener('load', (e) => { if (e.target && e.target.tagName === 'IMG' && !e.target.hasAttribute('data-bd-art') && !e.target.hasAttribute('data-logo')) e.target.classList.add('in'); }, true);
  el.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG' && e.target.closest('.md-ph')) e.target.remove(); }, true);
  el.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.remove(); }, true);
  const settle = (root) => { for (const i of root.querySelectorAll('img.md-fade')) if (i.complete && i.naturalWidth) i.classList.add('in'); };

  function toast(text, kind = '', hold = 2600) {
    const t = $('[data-toast]'); clearTimeout(S.toastT);
    t.textContent = text; t.className = `tv-toast ${kind}`; t.hidden = false;
    if (hold) S.toastT = setTimeout(() => { t.hidden = true; }, hold);
  }

  // ---------- home and search ----------
  const poster = (x) => `<button type="button" class="md-pc" data-k="${x.kind}" data-rk="${esc(x.rk)}"><span class="md-pi"><b>${esc(initials(x.title))}</b>${img(x.poster)}${x.owned ? `<i class="md-own">${I.check}In Library</i>` : ''}</span><span class="md-pt">${esc(x.title)}</span><span class="md-ps">${esc(x.sub || '')}</span></button>`;
  const row = (title, list) => (list.length ? `<section class="md-rail"><h3>${esc(title)}</h3><div class="md-hs">${list.map(poster).join('')}</div></section>` : '');
  function paint(h, now = false) {
    const box = document.createElement('div'); box.className = `md-page${now ? ' in' : ''}`; box.innerHTML = h;
    scroller.replaceChildren(box); scroller.scrollTop = 0; settle(box);
    if (!now) requestAnimationFrame(() => box.classList.add('in'));
  }
  const rowsOn = () => (store.settings && store.settings.media && store.settings.media.rows) || {};
  const homeHtml = (d) => {
    const on = rowsOn();
    // v2.9.145: Movies shows movie rails only (no Recently Added TV); TV gets Coming Soon above Recently Added TV.
    const html = S.showsOnly
      ? `<div class="md-tvtop" data-tvtop>${tvTopHtml(d)}</div>`
      : ((on.released === false ? '' : row('Recently Released', d.released || [])) + (on.movies === false ? '' : row('Recently Added Movies', d.movies || [])));
    return html || '<div class="md-empty">Nothing here yet</div>';
  };
  const firstPosters = (d) => (S.showsOnly ? (d.shows || []).slice(0, 6) : [...(d.released || []).slice(0, 6), ...(d.movies || []).slice(0, 6)]);
  // ---------- v2.9.145 TV: "Coming Soon This Week" (Luma's TV calendar, via /api/luma/coming-soon) above Recently Added TV ----------
  const csPoster = (x) => `<button type="button" class="md-pc md-cs" data-k="tshow" data-rk="${esc(x.rk || '')}"${x.rk ? '' : ' disabled'}><span class="md-pi"><b>${esc(initials(x.title))}</b>${img(x.art || x.poster)}<i class="md-when">${esc(x.when || x.day || '')}</i><span class="md-cs-t">${esc(x.title)}</span></span><span class="md-ps">${esc([x.code, x.epTitle].filter(Boolean).join(' \u00b7 '))}</span></button>`;
  const csRow = (list) => (list.length ? `<section class="md-rail md-cs-rail" data-cs><h3>Coming Soon This Week</h3><div class="md-hs">${list.map(csPoster).join('')}</div></section>` : '');
  const tvTopHtml = (d) => csRow((MEM.cs && MEM.cs.d && MEM.cs.d.items) || []) + `<div data-tv-recent>${row('Recently Added TV', (d && d.shows) || [])}</div>`;
  function paintTvTop() {
    const h = scroller.querySelector('[data-tvtop]'); if (!h) return;
    const html = tvTopHtml(MEM.home && MEM.home.d);
    if (h.innerHTML === html) return;
    h.innerHTML = html; settle(h);
    if (S.view === 'lib' && S.lib) paintGrid(S.lib);
  }
  async function fillTvTop() {
    paintTvTop();
    const jobs = [];
    if (!MEM.cs || Date.now() - MEM.cs.at > 10 * 60e3) {
      jobs.push(api('/coming-soon').then((d) => { MEM.cs = { at: Date.now(), d: d && Array.isArray(d.items) ? d : { items: [] } }; }).catch(() => { if (!MEM.cs) MEM.cs = { at: Date.now() - 9 * 60e3, d: { items: [] } }; }));
    }
    if (!MEM.home || Date.now() - MEM.home.at > 60e3) {
      jobs.push(api('/home').then((d) => { if (d) { MEM.home = { at: Date.now(), d }; lsSet(LS_HOME, JSON.stringify(d)); } }).catch(() => {}));
    }
    if (!jobs.length) return;
    await Promise.all(jobs);
    if (S.closed) return;
    const firsts = [...(((MEM.cs && MEM.cs.d.items) || []).slice(0, 6)), ...(((MEM.home && MEM.home.d.shows) || []).slice(0, 6))];
    await Promise.all(firsts.map((x) => decoded(x.poster, 700)));
    if (!S.closed) paintTvTop();
  }
  const tvTopOn = (name, genre) => S.entry === 'shows' && !genre && !!S.tvLib && name === S.tvLib;
  const tvTopSlot = (name, genre) => (tvTopOn(name, genre) ? `<div class="md-tvtop" data-tvtop>${tvTopHtml(MEM.home && MEM.home.d)}</div>` : '');
  const LS_SORT = 'sh.media.libSort';
  const SORTS = [
    { id: 'title', label: 'Title', def: 'asc' },
    { id: 'added', label: 'Date Added', def: 'desc' },
    { id: 'released', label: 'Release Date', def: 'desc' },
    { id: 'rating', label: 'Rating', def: 'desc' },
    { id: 'year', label: 'Year', def: 'desc' },
  ];
  const libSort = (name) => {
    let all = {};
    try { all = JSON.parse(lsGet(LS_SORT, '{}')) || {}; } catch { all = {}; }
    const s = all[name] || {};
    const id = SORTS.some((x) => x.id === s.sort) ? s.sort : 'title';
    const dir = s.dir === 'asc' || s.dir === 'desc' ? s.dir : (SORTS.find((x) => x.id === id) || SORTS[0]).def;
    return { sort: id, dir };
  };
  const saveLibSort = (name, sort, dir) => {
    let all = {};
    try { all = JSON.parse(lsGet(LS_SORT, '{}')) || {}; } catch { all = {}; }
    all[name] = { sort, dir };
    lsSet(LS_SORT, JSON.stringify(all));
    if (S.lib && S.lib.name === name) { S.lib.sort = sort; S.lib.dir = dir; }
  };
  const titleSortOn = () => !!(S.lib && S.lib.sort === 'title');
  const sortQuery = (L) => `&sort=${encodeURIComponent(L.sort || 'title')}&direction=${encodeURIComponent(L.dir || 'asc')}`;
  const setView = (v) => {
    S.view = v;
    // the search bar on Favorites finds Plex TV shows to add; everywhere else it is Luma's search
    const ph = v === 'favs' ? 'Search TV Shows' : 'Search Movies and TV';
    if (input.placeholder !== ph) input.placeholder = ph;
    const b = $('[data-libs]'); if (b) b.classList.toggle('on', v === 'libs' || v === 'lib');
    const az = $('[data-az]'); if (az) az.hidden = v !== 'lib' || !titleSortOn();
    if (v !== 'lib' || !titleSortOn()) { const bub = $('[data-az-bubble]'); if (bub) bub.hidden = true; S.azOn = false; }
  };
  const setMediaBack = (label) => setBackLabel(el, label);
  const libHead = (title, { sort = false } = {}) => { setMediaBack(title); return `<div class="md-libh"><h3>${esc(title)}</h3>${sort ? '<button type="button" class="md-sort-btn glass" data-sort-open>Sort</button>' : ''}</div>`; }
  async function renderLibs({ fresh = false } = {}) {
    const seq = ++S.seq; setView('libs'); S.lib = null;
    if (!fresh && MEM.libs && Date.now() - MEM.libs.at < 60e3) {
      const list = MEM.libs.d.libraries || [];
      paint(libHead('Libraries') + (list.length ? `<div class="md-libs">${list.map((l) => `<button type="button" class="md-lib glass" data-lib="${esc(l.name)}" data-kind="${l.kind}">${esc(l.name)}</button>`).join('')}</div>` : '<div class="md-empty">Nothing here yet</div>'));
      return true;
    }
    let d;
    try { d = await api('/libraries'); } catch { if (seq === S.seq) { setView('libs'); paint(`${libHead('Libraries')}<div class="md-empty">Media is not reachable</div>`); } return false; }
    if (seq !== S.seq || S.closed) return false;
    MEM.libs = { at: Date.now(), d: d || { libraries: [] } };
    const list = (d && d.libraries) || [];
    paint(libHead('Libraries') + (list.length ? `<div class="md-libs">${list.map((l) => `<button type="button" class="md-lib glass" data-lib="${esc(l.name)}" data-kind="${l.kind}">${esc(l.name)}</button>`).join('')}</div>` : '<div class="md-empty">Nothing here yet</div>'));
    return true;
  }
  function gridMetrics(host) {
    const w = (host && host.clientWidth) || scroller.clientWidth || 800;
    const min = 168, gapX = 18, gapY = 24;
    const cols = Math.max(1, Math.floor((w + gapX) / (min + gapX)));
    const cw = (w - gapX * (cols - 1)) / cols;
    const rowH = cw * 1.5 + 10 + 22 + 18 + gapY;
    return { cols, rowH, cw, gapX, gapY };
  }
  function paintGrid(L) {
    const host = scroller.querySelector('[data-lib-grid]');
    if (!host || !L) return;
    const m = gridMetrics(host);
    const total = L.items.length;
    const rows = Math.ceil(total / m.cols) || 0;
    host.style.minHeight = `${Math.max(0, rows * m.rowH)}px`;
    host.setAttribute('data-virt', '1');
    // v2.9.145: rails can sit above the grid (TV), so rows are measured from the grid's own top
    const gridTop = Math.max(0, host.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
    const top = Math.max(0, scroller.scrollTop - gridTop);
    // the A-Z slider steps aside while the TV rails above the grid are in view
    const azEl = $('[data-az]'); if (azEl) azEl.classList.toggle('md-az-away', gridTop > 60 && scroller.scrollTop < gridTop - 60);
    const viewH = scroller.clientHeight || 800;
    const firstRow = Math.max(0, Math.floor(top / m.rowH) - 2);
    const lastRow = Math.min(rows, Math.ceil((top + viewH) / m.rowH) + 3);
    const from = firstRow * m.cols;
    const to = Math.min(total, lastRow * m.cols);
    const html = [];
    for (let i = from; i < to; i += 1) {
      const it = L.items[i];
      if (!it) continue;
      const col = i % m.cols;
      const row = Math.floor(i / m.cols);
      const left = col * (m.cw + m.gapX);
      const topPx = row * m.rowH;
      html.push(`<button type="button" class="md-pc" data-k="${it.kind}" data-rk="${esc(it.rk)}" data-i="${i}" style="width:${m.cw}px;transform:translate(${left}px,${topPx}px)"><span class="md-pi"><b>${esc(initials(it.title))}</b>${img(it.poster)}${it.owned ? `<i class="md-own">${I.check}In Library</i>` : ''}</span><span class="md-pt">${esc(it.title)}</span><span class="md-ps">${esc(it.sub || '')}</span></button>`);
    }
    host.innerHTML = html.join('');
    settle(host);
    prefetchLib((L.items || []).slice(from, to));
  }
  let virtRaf = 0;
  function onLibScroll() {
    if (S.view !== 'lib' || !S.lib) return;
    if (virtRaf) return;
    virtRaf = requestAnimationFrame(() => { virtRaf = 0; if (S.view === 'lib' && S.lib) paintGrid(S.lib); });
  }
  async function renderLib(name, { reset = true, letter, start, genre } = {}) {
    const seq = ++S.seq;
    const g = genre || (S.lib && S.lib.genre) || '';
    const saved = libSort(name);
    if (reset || !S.lib || S.lib.name !== name || (g && S.lib.genre !== g)) S.lib = { name, items: [], start: 0, total: 0, hasMore: true, hasBefore: false, loading: false, letter: '', genre: g, sort: saved.sort, dir: saved.dir };
    const L = S.lib;
    L.genre = g || L.genre || '';
    if (!L.sort) { L.sort = saved.sort; L.dir = saved.dir; }
    setView('lib');
    L.loading = true;
    const head = L.genre || name;
    const gq = L.genre ? `&genre=${encodeURIComponent(L.genre)}` : '';
    const sq = sortQuery(L);
    const paintedFromCache = { on: false };
    if (reset && letter == null && start == null) {
      paint(`${tvTopSlot(name, L.genre)}${libHead(head, { sort: true })}<div class="md-grid" data-lib-grid></div>`);
      if (tvTopOn(name, L.genre)) fillTvTop();
      const snap = readGrid(name, L.sort, L.dir, L.genre);
      if (snap && snap.items.length) {
        L.items = snap.items;
        L.start = snap.start || 0;
        L.total = snap.total || snap.items.length;
        L.hasMore = L.start + L.items.length < L.total;
        L.hasBefore = L.start > 0;
        paintGrid(L);
        prefetchLib(L.items);
        paintedFromCache.on = true;
      }
    }
    let path;
    if (letter && L.sort === 'title') path = `/library?name=${encodeURIComponent(name)}&letter=${encodeURIComponent(letter)}&limit=48${gq}${sq}`;
    else {
      const off = start != null ? start : (reset ? 0 : L.start + L.items.length);
      const lim = reset && start == null && letter == null ? 48 : 48;
      path = `/library?name=${encodeURIComponent(name)}&offset=${off}&limit=${lim}${gq}${sq}`;
    }
    let d;
    try { d = await api(path); } catch {
      if (seq === S.seq) L.loading = false;
      if (seq === S.seq && reset && !letter && !paintedFromCache.on) { paint(`${tvTopSlot(name, L.genre)}${libHead(head, { sort: true })}<div class="md-empty">Media is not reachable</div>`); if (tvTopOn(name, L.genre)) fillTvTop(); }
      return paintedFromCache.on;
    }
    if (seq !== S.seq || S.closed) return false;
    const items = (d && d.items) || [];
    const off = d && d.offset != null ? Number(d.offset) : (start != null ? start : (reset || letter ? 0 : L.start + L.items.length));
    if (reset || letter || !L.items.length) { L.items = items; L.start = off; }
    else if (start != null && start < L.start) {
      const have = new Set(L.items.map((x) => x.rk));
      L.items = items.filter((x) => !have.has(x.rk)).concat(L.items);
      L.start = off;
    } else {
      const have = new Set(L.items.map((x) => x.rk));
      L.items = L.items.concat(items.filter((x) => !have.has(x.rk)));
    }
    L.total = d && d.total != null ? d.total : L.start + L.items.length;
    L.hasMore = !!(d && d.hasMore);
    L.hasBefore = L.start > 0;
    L.letter = letter || L.letter || '';
    L.loading = false;
    if (!scroller.querySelector('[data-lib-grid]')) { paint(`${tvTopSlot(name, L.genre)}${libHead(head, { sort: true })}<div class="md-grid" data-lib-grid></div>`); if (tvTopOn(name, L.genre)) fillTvTop(); }
    paintGrid(L);
    if (reset || letter) prefetchLib(L.items);
    writeGrid(name, L.sort, L.dir, L.genre, L);
    if (!L.items.length) {
      const gEl = scroller.querySelector('[data-lib-grid]');
      if (gEl && !scroller.querySelector('.md-empty')) gEl.insertAdjacentHTML('afterend', '<div class="md-empty">Nothing here yet</div>');
    } else {
      const empty = scroller.querySelector('.md-empty');
      if (empty) empty.remove();
    }
    if ((reset || letter) && L.hasMore && L.total > L.items.length) {
      const rest = Math.min(2000, Math.max(0, L.total - L.items.length));
      const fillOff = L.start + L.items.length;
      api(`/library?name=${encodeURIComponent(name)}&offset=${fillOff}&limit=${rest}${gq}${sq}`).then((more) => {
        if (seq !== S.seq || S.closed || S.lib !== L) return;
        const extra = (more && more.items) || [];
        if (!extra.length) return;
        const have = new Set(L.items.map((x) => x.rk));
        L.items = L.items.concat(extra.filter((x) => !have.has(x.rk)));
        L.total = more.total != null ? more.total : L.total;
        L.hasMore = !!more.hasMore;
        writeGrid(name, L.sort, L.dir, L.genre, L);
        paintGrid(L);
      }).catch(() => {});
    }
    return true;
  }
  const moreLib = () => { if (S.view === 'lib' && S.lib && S.lib.hasMore && !S.lib.loading) renderLib(S.lib.name, { reset: false, genre: S.lib.genre }); };
  const prevLib = () => {
    if (S.view !== 'lib' || !S.lib || !S.lib.hasBefore || S.lib.loading) return;
    renderLib(S.lib.name, { reset: false, start: Math.max(0, S.lib.start - 48), genre: S.lib.genre });
  };
  function azLetterAt(y) {
    const az = $('[data-az]'); if (!az) return '';
    const r = az.getBoundingClientRect();
    const t = Math.max(0, Math.min(0.999, (y - r.top) / Math.max(1, r.height)));
    return AZ[Math.floor(t * AZ.length)];
  }
  function showAzBubble(letter, y) {
    const az = $('[data-az]'); const bub = $('[data-az-bubble]');
    if (!az || !bub) return;
    bub.textContent = letter || '';
    bub.hidden = !letter;
    if (letter) bub.style.top = `${y - az.getBoundingClientRect().top}px`;
    for (const s of az.querySelectorAll('[data-az-l]')) s.classList.toggle('on', s.getAttribute('data-az-l') === letter);
  }
  function jumpLib(letter) {
    if (S.view !== 'lib' || !S.lib || !letter || S.lib.sort !== 'title') return;
    if (S.azGo === letter && S.lib.letter === letter) return;
    clearTimeout(S.azT);
    S.azGo = letter;
    return renderLib(S.lib.name, { letter, reset: true, genre: S.lib.genre });
  }
  function prefetchArts(d) {
    if (!d) return;
    if (ok(d.backdrop)) decoded(d.backdrop, 8000);
    if (ok(d.logo)) decoded(d.logo, 8000);
  }
  function prefetchDetail(kind, rk) {
    if (!kind || !rk) return;
    loadDetail(kind, rk).then(prefetchArts).catch(() => {});
  }
  function prefetchLib(items) {
    clearTimeout(S.preT);
    S.preT = setTimeout(() => {
      const list = (items || []).slice(0, 24);
      for (const x of list) {
        if (S.closed) return;
        prefetchDetail(x.kind, x.rk);
      }
    }, 160);
  }
  function openSort() {
    if (!S.lib) return;
    const cur = { sort: S.lib.sort || 'title', dir: S.lib.dir || 'asc' };
    const opts = SORTS.map((s) => `<button type="button" class="md-sort-opt${s.id === cur.sort ? ' on' : ''}" data-sort-id="${s.id}">${esc(s.label)}</button>`).join('');
    layer(`<div class="tv-card md-sort-card" data-sort-card><b class="tv-ct2">Sort</b><div class="md-sort-opts">${opts}</div><div class="md-sort-dir"><button type="button" class="md-sort-way${cur.dir === 'asc' ? ' on' : ''}" data-dir="asc">↑</button><button type="button" class="md-sort-way${cur.dir === 'desc' ? ' on' : ''}" data-dir="desc">↓</button></div></div>`);
  }
  function applySort(sort, dir) {
    if (!S.lib) return;
    const spec = SORTS.find((s) => s.id === sort) || SORTS[0];
    const next = { sort: spec.id, dir: dir === 'asc' || dir === 'desc' ? dir : spec.def };
    saveLibSort(S.lib.name, next.sort, next.dir);
    S.azGo = '';
    closeLayer();
    return renderLib(S.lib.name, { reset: true, genre: S.lib.genre });
  }

  // the last rows show at once (this page's memory, else the panel's saved copy); fresh rows replace them quietly
  async function renderHome({ fresh = false } = {}) {
    const seq = ++S.seq; setView('home'); S.lib = null;
    if (!MEM.home) { try { const j = JSON.parse(lsGet(LS_HOME, 'null')); if (j && Array.isArray(j.movies)) MEM.home = { at: 0, d: j }; } catch { /* none */ } }
    const shown = !fresh && MEM.home ? MEM.home : null;
    if (shown) { paint(homeHtml(shown.d)); idlePrefetch(shown.d); if (Date.now() - shown.at < 60e3) return true; }
    let d;
    try { d = await api(fresh ? '/home?fresh=1' : '/home'); } catch {
      if (seq === S.seq && !S.closed && !shown && !fresh) paint('<div class="md-empty">Media is not reachable</div>');
      return false;
    }
    const same = MEM.home && JSON.stringify(MEM.home.d) === JSON.stringify(d);
    MEM.home = { at: Date.now(), d }; lsSet(LS_HOME, JSON.stringify(d));
    if (seq !== S.seq || S.closed) return true;
    if (shown && same) return true;
    // first posters decode before the rows appear, so they land together
    await Promise.all(firstPosters(d).map((x) => decoded(x.poster, 900)));
    if (seq !== S.seq || S.closed) return true;
    if (shown || fresh) { const y = scroller.scrollTop; paint(homeHtml(d), true); scroller.scrollTop = y; } else paint(homeHtml(d));
    idlePrefetch(d);
    return true;
  }
  // the first titles of each row read ahead while the panel is idle
  function idlePrefetch(d) {
    clearTimeout(S.idleT);
    S.idleT = setTimeout(async () => {
      for (const x of [...(d.released || []).slice(0, 4), ...(d.movies || []).slice(0, 4), ...(d.shows || []).slice(0, 4)]) {
        if (S.closed) return;
        await loadDetail(x.kind, x.rk).catch(() => null);
      }
    }, 1200);
  }

  // Luma's search: what is in the library first, then Find More for titles from TMDb
  const grid = (l) => `<div class="md-grid">${l.map(poster).join('')}</div>`;
  function paintSearch() {
    const d = S.sr; if (!d) return;
    const list = d.results || [];
    if (!list.length) { paint(`<div class="md-empty">No results for “${esc(S.q)}”</div>`); return; }
    paint(`<section class="md-rail">${grid(list)}</section>`);
  }
  async function runSearch() {
    if (S.view === 'favs') return runFavSearch();
    const q = S.q; const seq = ++S.seq;
    if (q.length < 2) { if (!q) renderHome(); return; }
    setView('home'); S.lib = null;
    let d; try { d = await api(`/search?q=${encodeURIComponent(q)}`); } catch { if (seq === S.seq) paint('<div class="md-empty">Media is not reachable</div>'); return; }
    if (seq !== S.seq || S.closed) return;
    S.sr = d;
    await Promise.all((d.results || []).slice(0, 10).map((x) => decoded(x.poster, 700)));
    if (seq !== S.seq || S.closed) return;
    paintSearch();
  }
  input.addEventListener('input', () => {
    S.q = input.value.trim(); clearBtn.hidden = !input.value;
    clearTimeout(S.searchT); S.searchT = setTimeout(runSearch, S.q ? 280 : 0);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.searchT); runSearch(); input.blur(); } });
  clearBtn.addEventListener('click', (e) => { e.preventDefault(); input.value = ''; S.q = ''; clearBtn.hidden = true; if (S.view === 'favs') renderFavs(); else renderHome(); input.focus(); });
  scroller.addEventListener('scroll', () => {
    if (document.activeElement === input && Date.now() > (S.quiet || 0)) input.blur();
    if (S.view === 'lib') {
      onLibScroll();
      if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 900) moreLib();
      if (scroller.scrollTop < 400) prevLib();
    }
  }, { passive: true });
  {
    const az = $('[data-az]');
    const onAz = (e) => {
      if (az.hidden) return;
      if (e.type === 'pointerdown') { az.setPointerCapture(e.pointerId); S.azOn = true; }
      if (!S.azOn && e.type !== 'pointerdown') return;
      const letter = azLetterAt(e.clientY);
      showAzBubble(letter, e.clientY);
      if (letter && letter !== S.azGo) { clearTimeout(S.azT); S.azT = setTimeout(() => jumpLib(letter), 80); }
      e.preventDefault();
    };
    const endAz = (e) => {
      if (!S.azOn) return;
      S.azOn = false;
      const letter = azLetterAt(e.clientY);
      showAzBubble(letter, e.clientY);
      clearTimeout(S.azT);
      jumpLib(letter);
      setTimeout(() => { if (!S.azOn) { const b = $('[data-az-bubble]'); if (b) b.hidden = true; } }, 240);
    };
    az.addEventListener('pointerdown', onAz);
    az.addEventListener('pointermove', onAz);
    az.addEventListener('pointerup', endAz);
    az.addEventListener('pointercancel', endAz);
  }
  input.addEventListener('focus', () => { S.quiet = Date.now() + 600; });

  // ---------- the expanded view ----------
  function ratingsHtml(r) {
    const out = [];
    if (r.rtc) out.push(`<span class="md-rt">${I.tomato(r.rtc.fresh)}<b>${r.rtc.score}%</b></span>`);
    if (r.rta) out.push(`<span class="md-rt">${I.popcorn(r.rta.upright)}<b>${r.rta.score}%</b></span>`);
    const im = r.imdb && typeof r.imdb === 'object' ? r.imdb.score : r.imdb; // v2.9.262: either shape
    if (im != null) out.push(`<span class="md-rt"><i class="md-imdb">IMDb</i><b>${Number(im).toFixed(1)}</b></span>`);
    if (r.mc != null) out.push(`<span class="md-rt"><i class="md-mc ${r.mc >= 61 ? 'g' : r.mc >= 40 ? 'y' : 'r'}">${r.mc}</i><b>Metacritic</b></span>`);
    return out.length ? `<div class="md-rts">${out.join('')}</div>` : '';
  }
  function detailHtml(d) {
    const meta = d.kind === 'movie'
      ? [d.year, hm(d.runtime), d.rating, (d.genres || []).join(', ')]
      : [d.year, d.seasonsCount ? `${d.seasonsCount} Season${d.seasonsCount === 1 ? '' : 's'}` : '', d.network, d.rating, (d.genres || []).join(', ')];
    const acts = [
      d.inLibrary ? `<button type="button" class="md-pill pri" data-act="play">${I.play}<span>${d.kind === 'movie' ? 'Play' : 'Watch'}</span></button>` : '',
      d.kind === 'movie' && d.tmdb && !d.inLibrary ? wlPill(d) : '',
      d.kind === 'show' && d.inLibrary && d.rk ? `<button type="button" class="md-pill" data-act="shuffle">${I.shuffle}<span>Shuffle</span></button>` : '',
      d.kind === 'movie' && d.tmdb ? `<button type="button" class="md-pill" data-act="sources">${I.sources}<span>Sources</span></button>` : '',
      d.kind === 'show' && (d.seasons || []).length ? `<button type="button" class="md-pill" data-act="seasons">${I.seasons}<span>Seasons</span></button>` : '',
      d.trailer ? `<button type="button" class="md-pill" data-act="trailer">${I.trailer}<span>Trailer</span></button>` : '',
      (d.cast || []).length ? `<button type="button" class="md-pill" data-act="cast">${I.cast}<span>Cast</span></button>` : '',
      d.kind === 'movie' ? `<button type="button" class="md-pill" data-act="reviews">${I.reviews}<span>Reviews</span></button>` : '',
    ].join('');
    // Backdrop stays empty (the dark .md-x) until the final art has decoded. Never seed the poster or list art into it.
    return `<div class="md-ex" data-detail-rk="${esc(d.rk)}" data-detail-kind="${esc(d.kind)}">
      <div class="md-bd"></div><i class="md-scr"></i>
      ${backRow('', 'data-act="back"')}
      <div class="md-info">
        <div class="md-logo"><h2>${esc(d.title)}</h2></div>
        <div class="md-meta">${meta.filter(Boolean).map((m) => `<span>${esc(m)}</span>`).join('<i>·</i>')}</div>
        <div class="md-low">
          ${d.summary ? `<p class="md-plot">${esc(d.summary)}</p>` : '<p class="md-plot"></p>'}
          <div class="md-acts">${acts}</div>
        </div>
      </div>
      <div class="md-shelf" data-shelf hidden></div>
    </div>`;
  }
  function seedFromGrid(kind, rk) {
    const pc = [...el.querySelectorAll('.md-pc')].find((n) => n.dataset.k === kind && n.dataset.rk === String(rk));
    if (!pc) return null;
    const imgEl = pc.querySelector('.md-pi img');
    const poster = (imgEl && imgEl.getAttribute('src')) || '';
    const yearTxt = ((pc.querySelector('.md-ps') || {}).textContent || '').trim();
    const year = /^\d{4}$/.test(yearTxt) ? Number(yearTxt) : '';
    const known = kind === 'movie' || kind === 'show';
    const tmdb = (!known && (kind === 'tmovie' || kind === 'tshow') && /^\d+$/.test(String(rk))) ? Number(rk) : undefined;
    return {
      kind: kind === 'tmovie' ? 'movie' : kind === 'tshow' ? 'show' : kind,
      rk, title: ((pc.querySelector('.md-pt') || {}).textContent || '').trim(), year, poster,
      backdrop: '', summary: '', inLibrary: known, seed: true,
      ...(tmdb ? { tmdb } : {}),
    };
  }
  function showTitle(root, seq) {
    const box = root.querySelector('.md-logo'); if (!box) return;
    if (seq !== S.dseq || S.closed) return;
    if (!box.classList.contains('has-logo')) box.classList.add('show-title');
  }
  async function showLogo(root, src, seq, allowTitle = true) {
    const box = root.querySelector('.md-logo'); if (!box) return;
    if (!ok(src)) { if (allowTitle) showTitle(root, seq); return; }
    const ready = await decoded(src, 2500);
    if (seq !== S.dseq || S.closed) return;
    if (!ready) { showTitle(root, seq); return; }
    let im = box.querySelector('[data-logo]');
    if (!im) {
      im = document.createElement('img');
      im.alt = '';
      im.setAttribute('data-logo', '');
      box.prepend(im);
    }
    if (im.getAttribute('src') !== src) im.src = src;
    const apply = () => {
      if (seq !== S.dseq || S.closed) return;
      if (im.naturalWidth) {
        box.classList.remove('show-title');
        im.classList.add('in');
        box.classList.add('has-logo');
      } else showTitle(root, seq);
    };
    // already decoded off-DOM; a second img.decode() on a large bitmap can hang and leave the logo at opacity 0
    const arm = () => { if (im.naturalWidth) requestAnimationFrame(apply); };
    im.addEventListener('error', () => { if (seq !== S.dseq) return; im.remove(); box.classList.remove('has-logo'); showTitle(root, seq); }, { once: true });
    im.addEventListener('load', arm, { once: true });
    if (im.complete) arm();
  }
  async function showArt(root, src, seq) {
    if (!ok(src)) return;
    const ready = await decoded(src, 8000);
    if (seq !== S.dseq || S.closed || !ready) return;
    const bd = root.querySelector('.md-bd'); if (!bd) return;
    let im = root.querySelector('[data-bd-art]');
    if (im && im.getAttribute('src') === src && im.classList.contains('in')) return;
    if (!im) {
      im = document.createElement('img');
      im.className = 'md-fade md-bdi md-bd-art';
      im.alt = '';
      im.decoding = 'async';
      im.setAttribute('data-bd-art', '');
      bd.appendChild(im);
    }
    if (im.getAttribute('src') !== src) im.src = src;
    const go = () => { if (seq === S.dseq && !S.closed && im.naturalWidth) im.classList.add('in'); };
    // already decoded off-DOM; don't call element.decode() again (a 3MB backdrop can hang there)
    const arm = () => { if (im.naturalWidth) requestAnimationFrame(go); };
    im.addEventListener('load', arm, { once: true });
    if (im.complete) arm();
  }
function upgradeDetail(d, seq) {
    const root = xv.querySelector('.md-ex'); if (!root) return;
    const plot = root.querySelector('.md-plot');
    if (plot && d.summary) plot.textContent = d.summary;
    const metaEl = root.querySelector('.md-meta');
    if (metaEl) {
      const meta = d.kind === 'show'
        ? [d.year, d.seasonsCount ? `${d.seasonsCount} Season${d.seasonsCount === 1 ? '' : 's'}` : '', d.network, d.rating, (d.genres || []).join(', ')]
        : [d.year, hm(d.runtime), d.rating, (d.genres || []).join(', ')];
      metaEl.innerHTML = meta.filter(Boolean).map((m) => `<span>${esc(m)}</span>`).join('<i>·</i>');
    }
    const acts = root.querySelector('.md-acts');
    if (acts) {
      const bits = [
        d.inLibrary ? `<button type="button" class="md-pill pri" data-act="play">${I.play}<span>${d.kind === 'movie' ? 'Play' : 'Watch'}</span></button>` : '',
        d.kind === 'movie' && d.tmdb && !d.inLibrary ? wlPill(d) : '',
        d.kind === 'show' && d.inLibrary && d.rk ? `<button type="button" class="md-pill" data-act="shuffle">${I.shuffle}<span>Shuffle</span></button>` : '',
        d.kind === 'movie' && d.tmdb ? `<button type="button" class="md-pill" data-act="sources">${I.sources}<span>Sources</span></button>` : '',
        d.kind === 'show' && (d.seasons || []).length ? `<button type="button" class="md-pill" data-act="seasons">${I.seasons}<span>Seasons</span></button>` : '',
        d.trailer ? `<button type="button" class="md-pill" data-act="trailer">${I.trailer}<span>Trailer</span></button>` : '',
        (d.cast || []).length ? `<button type="button" class="md-pill" data-act="cast">${I.cast}<span>Cast</span></button>` : '',
        d.kind === 'movie' ? `<button type="button" class="md-pill" data-act="reviews">${I.reviews}<span>Reviews</span></button>` : '',
      ].join('');
      acts.innerHTML = bits;
    }
    showLogo(root, d.logo, seq);
    if (ok(d.backdrop)) showArt(root, d.backdrop, seq);
    settle(root);
  }
  function paintDetail(d, { fade = false, seq } = {}) {
    const rec = seq != null ? seq : S.dseq;
    const shown = xv.querySelector('[data-detail-rk]') && xv.querySelector('[data-detail-rk]').getAttribute('data-detail-rk');
    const same = shown != null && (shown === String(d.rk) || (d.tmdb != null && shown === String(d.tmdb)));
    if (same && !d.seed) { upgradeDetail(d, rec); return; }
    xv.innerHTML = detailHtml(d);
    showLogo(xv, d.logo, rec, !d.seed);
    if (!d.seed && ok(d.backdrop)) showArt(xv, d.backdrop, rec);
    settle(xv);
    if (fade) requestAnimationFrame(() => xv.classList.add('in'));
  }
  async function openDetail(kind, rk) {
    const seq = ++S.dseq;
    xv.hidden = false;
    const already = xv.classList.contains('in');
    if (!already) xv.className = 'md-x';
    el.classList.add('md-open');
    const seed = seedFromGrid(kind, rk);
    if (seed) { S.cur = seed; paintDetail(seed, { fade: !already, seq }); }
    else if (!already) requestAnimationFrame(() => xv.classList.add('in'));
    let d;
    try { d = await loadDetail(kind, rk); } catch {
      if (seq !== S.dseq || S.closed) return;
      xv.innerHTML = `<div class="md-ex md-err">${backRow('', 'data-act="back"')}<div class="md-errb"><div class="md-empty sm">Couldn't load details</div><button type="button" class="md-pill" data-act="retry" data-k="${esc(kind)}" data-rk="${esc(rk)}"><span>Try Again</span></button></div></div>`;
      requestAnimationFrame(() => xv.classList.add('in'));
      return;
    }
    if (seq !== S.dseq || S.closed) return;
    // In-library details use a Plex ratingKey; TMDb-only titles use rk '' and tmdb as the id from search.
    if (!d || (String(d.rk) !== String(rk) && (d.tmdb == null || String(d.tmdb) !== String(rk)))) return;
    S.cur = d;
    paintDetail(d, { fade: !xv.classList.contains('in'), seq });
    if (ok(d.backdrop)) showArt(xv, d.backdrop, seq);
    prefetchArts(d);
    if (d.kind === 'movie' && d.tmdb) refreshWl();
  }
  // hover or press starts the final backdrop and logo decode so open is usually instant
  const preTile = (e) => {
    const pc = e.target.closest && e.target.closest('.md-pc'); if (!pc) return;
    prefetchDetail(pc.dataset.k, pc.dataset.rk);
  };
  el.addEventListener('pointerdown', preTile, { passive: true });
  el.addEventListener('pointerenter', preTile, { passive: true, capture: true });

  // ---------- Watchlist (Luma's own) ----------
  const inWl = (d) => !!(MEM.wl && MEM.wl.has(d.tmdb));
  const wlPill = (d) => `<button type="button" class="md-pill${inWl(d) ? ' on' : ''}" data-act="wl">${inWl(d) ? I.inwl : I.plus}<span>${inWl(d) ? 'In Watchlist' : 'Watchlist'}</span></button>`;
  function paintWl() { const d = S.cur; const b = xv.querySelector('[data-act="wl"]'); if (d && b) b.outerHTML = wlPill(d); }
  async function refreshWl(force = false) {
    if (!force && MEM.wl && Date.now() - MEM.wlAt < 30e3) { paintWl(); return; }
    try { const r = await api(`/watchlist${force ? '?fresh=1' : ''}`); MEM.wl = new Set(r.ids || []); MEM.wlAt = Date.now(); } catch { return; }
    if (!S.closed) paintWl();
  }
  async function toggleWl() {
    const d = S.cur; if (!d || !d.tmdb || S.wlBusy) return;
    if (inWl(d)) {
      layer(`<div class="tv-card"><b class="tv-ct2">Remove from Watchlist?</b><div class="md-ctt">${esc(d.title)}</div><div class="tv-mb"><button type="button" class="tv-btn" data-cancel><span>Cancel</span></button><button type="button" class="tv-watch" data-wlrm><span>Remove</span></button></div></div>`);
      return;
    }
    S.wlBusy = true;
    try {
      await send('/watchlist', 'POST', { tmdb: d.tmdb, title: d.title, year: d.year || null });
      (MEM.wl = MEM.wl || new Set()).add(d.tmdb); MEM.wlAt = Date.now();
      if (S.cur === d) { paintWl(); toast('Added to Watchlist', 'ok'); }
    } catch { if (!S.closed) toast("Couldn't add to Watchlist", 'err', 4000); }
    S.wlBusy = false;
  }
  async function removeWl() {
    const d = S.cur; closeLayer(); if (!d || !d.tmdb) return;
    try {
      await send(`/watchlist/${d.tmdb}`, 'DELETE');
      if (MEM.wl) MEM.wl.delete(d.tmdb); MEM.wlAt = Date.now();
      if (S.cur === d) { paintWl(); toast('Removed from Watchlist', 'ok'); }
    } catch { if (!S.closed) toast("Couldn't remove from Watchlist", 'err', 4000); }
  }

  // ---------- Sources (Luma's trackers), segmented as Luma's Sources: resolution, then type, then the releases ----------
  const gb = (b) => (b ? `${(b / 1073741824).toFixed(2)} GB` : '\u2014');
  const SRC_TYPES = ['REMUX', 'BLURAY', 'WEB-DL', 'Other'];
  const resLabel = (r) => (/2160|4k|uhd/i.test(r || '') ? '4K' : r || 'Unknown');
  const typeLabel = (t) => (t === 'REMUX' ? 'Remux' : t === 'BLURAY' ? 'Blu-ray' : t || '');
  const nSources = (n) => `${n} ${n === 1 ? 'source' : 'sources'}`;
  const resVal = (r) => { const m = String(r || '').match(/(\d{3,4})p/i); return m ? Number(m[1]) : -1; };
  const seedFmt = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const isIpt = (x) => /(^|[^A-Z0-9])(IPT|IPTORRENTS)($|[^A-Z0-9])/i.test(x.indexer || '');
  const is4k = (x) => /2160|4k|uhd/i.test(x.res || '');
  const isStd = (x) => (x.res === '720p' || x.res === '1080p') && x.type !== 'REMUX' && !/\bREMUX\b/i.test(x.title)
    && (x.type === 'WEB-DL' || x.type === 'BLURAY' || /\b(?:WEB[ -]?DL|WEBDL|WEB[ -]?RIP|WEBRIP|BLU[ -]?RAY|BLURAY)\b/i.test(x.title)) && !/x\.?\s?265|h\.?\s?265|hevc/i.test(x.title);
  const isX265 = (x) => /x\.?\s?265|h\.?\s?265|hevc/i.test(x.title);
  const bucketRank = (a, b) => (Number(isIpt(b)) - Number(isIpt(a)))
    || (!is4k(a) && !is4k(b) ? (Number(isStd(b)) - Number(isStd(a))) || (Number(isX265(a)) - Number(isX265(b))) : 0)
    || (b.seeders - a.seeders);
  const best = (l) => l.reduce((m, x) => (!m || bucketRank(x, m) < 0 ? x : m), null);
  function srcGroups(list) {
    const g = new Map();
    for (const x of list) { const r = x.res || 'Unknown'; if (!g.has(r)) g.set(r, new Map()); const t = g.get(r); if (!t.has(x.type)) t.set(x.type, []); t.get(x.type).push(x); }
    return [...g.keys()].sort((a, b) => resVal(b) - resVal(a)).map((res) => {
      const t = g.get(res);
      const types = [...t.keys()].sort((a, b) => (SRC_TYPES.indexOf(a) + 1 || 99) - (SRC_TYPES.indexOf(b) + 1 || 99))
        .map((type) => ({ type, items: t.get(type).sort((a, b) => b.seeders - a.seeders) }));
      return { res, n: types.reduce((s, x) => s + x.items.length, 0), types };
    });
  }
  const seedPills = (items) => {
    const m = new Map(); for (const x of items) if (!m.has(x.indexer) || x.seeders > m.get(x.indexer)) m.set(x.indexer, x.seeders);
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 6);
    return top.length ? `<span class="md-sps">${top.map(([i, n]) => `<i>${esc(i)}<em><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>${seedFmt(n)}</em></i>`).join('')}</span>` : '';
  };
  const relRow = (x, rec) => `<button type="button" class="md-rel${rec ? ' rec' : ''}${x.rejected ? ' off' : ''}" data-rel="${x.id}"${x.grab ? '' : ' disabled'}><span class="md-rch">${esc(x.indexer)}</span><span class="md-rlt">${esc(x.title)}</span><span class="md-rlm"><b>${gb(x.size)}</b><span>${x.age != null ? `${x.age}d ago` : '\u2014'}</span><em>${x.seeders} seeders</em></span></button>`;
  function srcHtml() {
    const src = S.src; const d = src.d; const g = srcGroups(src.list);
    const head = d.year ? `${d.title} (${d.year})` : d.title;
    const grp = g.find((x) => x.res === src.res); const tg = grp && grp.types.find((x) => x.type === src.type);
    let sub = head; let body;
    if (!src.list.length) body = '<div class="md-empty sm">No sources</div>';
    else if (src.lvl === 'all' && tg) {
      const rec = best(tg.items); const rows = [rec, ...tg.items.filter((x) => x !== rec)];
      sub = `${resLabel(grp.res)} \u00b7 ${typeLabel(tg.type)}`;
      body = rows.map((x) => relRow(x, x === rec)).join('');
    } else if (src.lvl === 'type' && grp) {
      sub = `${head} \u00b7 ${resLabel(grp.res)}`;
      body = grp.types.map((t) => {
        const open = src.type === t.type; const rec = open ? best(t.items) : null;
        return `<div class="md-segw"><button type="button" class="md-seg${open ? ' on' : ''}" data-seg-type="${esc(t.type)}"><span class="md-segh"><b>${esc(typeLabel(t.type))}</b><span>${nSources(t.items.length)}</span></span>${seedPills(t.items)}</button>${rec ? `<div class="md-recw"><p>Recommended</p>${relRow(rec, true)}<div class="md-seeall">${t.items.length > 1 ? `<button type="button" data-seeall>See all ${t.items.length}<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>` : `<span>${nSources(1)}</span>`}</div></div>` : ''}</div>`;
      }).join('');
    } else {
      body = g.map((r) => `<button type="button" class="md-seg" data-seg-res="${esc(r.res)}"><span class="md-segh"><b>${esc(resLabel(r.res))}</b><span>${nSources(r.n)}</span></span></button>`).join('');
    }
    const up = src.lvl === 'type' || src.lvl === 'all';
    return `<div class="tv-card md-src">${up ? `<button type="button" class="md-sup" data-srcup aria-label="Back">${svg('back', 22)}</button>` : ''}<b class="tv-ct2">Sources</b><div class="md-ctt">${esc(sub)}</div><div class="md-srl md-fadein" data-srl>${body}</div></div>`;
  }
  function paintSources(keepScroll) {
    const old = el.querySelector('.md-lay [data-srl]'); const top = keepScroll && old ? old.scrollTop : 0;
    const lay = el.querySelector('.md-lay');
    if (lay && lay.querySelector('.md-src')) { lay.innerHTML = srcHtml(); const n = lay.querySelector('[data-srl]'); if (n) n.scrollTop = top; } else layer(srcHtml());
  }
  function srcNav(a) {
    const src = S.src; if (!src) return;
    if (a.res != null) { src.res = a.res; src.type = null; src.lvl = 'type'; const g = srcGroups(src.list).find((x) => x.res === a.res); if (g && g.types.length === 1) src.type = g.types[0].type; return paintSources(); }
    if (a.type != null) { src.type = src.type === a.type ? null : a.type; return paintSources(true); }
    if (a.all) { src.lvl = 'all'; return paintSources(); }
    if (a.up) { if (src.lvl === 'all') src.lvl = 'type'; else { src.lvl = 'res'; src.res = null; src.type = null; } return paintSources(); }
  }
  async function showSources() {
    const d = S.cur; if (!d || !d.tmdb) return;
    const seq = (S.srcSeq = (S.srcSeq || 0) + 1);
    layer(`<div class="tv-card md-src"><b class="tv-ct2">Sources</b><div class="md-ctt">${esc(d.year ? `${d.title} (${d.year})` : d.title)}</div><div class="md-srl" data-srl><i class="md-spin"></i></div></div>`);
    let r; try { r = await api(`/sources?tmdb=${d.tmdb}&title=${encodeURIComponent(d.title)}${d.year ? `&year=${d.year}` : ''}`, { timeout: 70000 }); } catch { r = null; }
    const box = el.querySelector('.md-lay [data-srl]');
    if (seq !== S.srcSeq || S.closed || !box) return;
    if (!r) { box.innerHTML = '<div class="md-empty sm">Couldn\'t search sources</div>'; box.classList.add('md-fadein'); return; }
    S.src = { sid: r.sid, list: r.releases || [], d, lvl: 'res', res: null, type: null };
    const g = srcGroups(S.src.list);
    if (g.length === 1) { S.src.lvl = 'type'; S.src.res = g[0].res; if (g[0].types.length === 1) S.src.type = g[0].types[0].type; }
    paintSources();
  }
  function confirmGrab(id) {
    const src = S.src; const x = src && src.list.find((v) => v.id === id); if (!x) return;
    S.pick = id;
    layer(`<div class="tv-card"><b class="tv-ct2">Download?</b><div class="md-ctt">${esc([resLabel(x.res), typeLabel(x.type), x.size ? gb(x.size) : ''].filter(Boolean).join(' \u00b7 '))}</div><span class="md-rch">${esc(x.indexer)}</span><div class="md-rlc">${esc(x.title)}</div><div class="tv-mb"><button type="button" class="tv-btn" data-srcback><span>Cancel</span></button><button type="button" class="tv-watch" data-grab><span>Download</span></button></div></div>`);
  }
  async function grab() {
    const src = S.src; const id = S.pick; closeLayer(); if (!src) return;
    toast('Adding download', 'busy', 0);
    try { await send('/grab', 'POST', { sid: src.sid, id }); if (!S.closed) toast('Download added', 'ok'); }
    catch (e) { if (!S.closed) toast((e.body && e.body.error) || "Couldn't add download", 'err', 4000); }
  }

  function closeDetail() {
    S.dseq++; S.cur = null; closeLayer();
    el.classList.remove('md-open');
    xv.classList.remove('in');
    setTimeout(() => { if (!S.cur) { xv.hidden = true; xv.innerHTML = ''; } }, 220);
  }

  // ---------- shelves: cast, reviews, seasons ----------
  function shelf(h, cls) {
    const sh = xv.querySelector('[data-shelf]'); if (!sh) return null;
    sh.className = `md-shelf ${cls}`; sh.innerHTML = `<button type="button" class="md-shx" data-act="shelfx" aria-label="Close">${svg('close', 20)}</button>${h}`;
    sh.hidden = false; settle(sh);
    const op = xv.querySelector('.md-plot.open'); if (op) togglePlot(op, true);
    xv.querySelector('.md-ex').classList.add('shelved');
    requestAnimationFrame(() => sh.classList.add('in'));
    return sh;
  }
  function closeShelf() {
    const sh = xv.querySelector('[data-shelf]'); if (!sh || sh.hidden) return false;
    sh.classList.remove('in'); const ex = xv.querySelector('.md-ex'); if (ex) ex.classList.remove('shelved');
    setTimeout(() => { if (!sh.classList.contains('in')) { sh.hidden = true; sh.innerHTML = ''; } }, 220);
    return true;
  }
  function showCast() {
    const d = S.cur; if (!d) return;
    shelf(`<h3>Cast</h3><div class="md-hs md-cast">${d.cast.map((c) => `<div class="md-person"><span class="md-ph"><b>${esc(initials(c.name))}</b>${img(c.photo)}</span><b>${esc(c.name)}</b><span>${esc(c.role || '')}</span></div>`).join('')}</div>`, 'cast');
  }
  async function showReviews() {
    const d = S.cur; if (!d) return;
    const seq = S.dseq;
    const sh = shelf('<h3>Reviews</h3><div class="md-hs md-revs" data-revs></div>', 'revs');
    let r; try { r = await api(`/reviews?title=${encodeURIComponent(d.title)}${d.year ? `&year=${d.year}` : ''}&type=${d.kind === 'show' ? 'tv' : 'movie'}`); } catch { r = null; }
    if (seq !== S.dseq || S.closed || !sh || !sh.classList.contains('revs')) return;
    const list = (r && r.reviews) || [];
    const box = sh.querySelector('[data-revs]');
    box.innerHTML = list.length ? list.map((v) => `<div class="md-rev">${v.fresh || v.rotten ? `<span class="md-rv-i">${I.tomato(v.fresh)}</span>` : ''}<p>${esc(v.text)}</p><div class="md-rv-by"><b>${esc(v.name || v.pub || 'Critic')}</b><span>${esc([v.name ? v.pub : '', v.top ? 'Top Critic' : '', fmtDate(v.date)].filter(Boolean).join(' · '))}</span></div></div>`).join('') : '<div class="md-empty sm">No reviews yet</div>';
    box.classList.add('md-fadein');
  }

  // Seasons: a full layer over the expanded view, season tabs across the top and the season's episodes below
  async function showSeasons(n) {
    const d = S.cur; if (!d || d.kind !== 'show') return;
    const list = d.seasons || [];
    const pick = n != null ? n : (list.find((s) => s.n > 0) || list[0] || {}).n;
    let lay = xv.querySelector('.md-seas');
    if (!lay) {
      lay = document.createElement('div'); lay.className = 'md-seas';
      lay.innerHTML = `${backRow('Seasons', 'data-act="seasonsx"')}<div class="md-stabs" data-stabs></div><div class="md-eps" data-eps></div>`;
      xv.querySelector('.md-ex').append(lay);
      requestAnimationFrame(() => lay.classList.add('in'));
    }
    const tabs = lay.querySelector('[data-stabs]');
    tabs.innerHTML = list.map((s) => `<button type="button" class="md-tab${s.n === pick ? ' on' : ''}" data-season="${s.n}">${esc(s.n ? `Season ${s.n}` : 'Specials')}</button>`).join('');
    const on = tabs.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const eps = lay.querySelector('[data-eps]');
    eps.classList.remove('md-fadein'); eps.innerHTML = '';
    const seq = (S.sseq = (S.sseq || 0) + 1);
    let sd; try { sd = await api(`/show/${d.rk}/season/${pick}?fast=1`); } catch { sd = null; }
    if (seq !== S.sseq || S.closed || !lay.isConnected) return;
    if (!sd) { eps.innerHTML = '<div class="md-empty sm">Couldn\'t load episodes</div>'; eps.classList.add('md-fadein'); return; }
    paintEps(eps, sd);
    // The first read is Plex-owned episodes only; the full season (missing and upcoming too) follows.
    if (sd.pending) {
      let full = null; try { full = await api(`/show/${d.rk}/season/${pick}`); } catch { full = null; }
      if (seq !== S.sseq || S.closed || !lay.isConnected || !full) return;
      const y = eps.scrollTop; paintEps(eps, full, true); eps.scrollTop = y;
    }
  }
  function epOrb(e) {
    if (e.rk) return 'own';
    const air = String(e.air || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(air)) {
      const t = new Date();
      const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
      if (air > today) return 'up';
    }
    return 'miss';
  }
  function paintEps(eps, sd, again = false) {
    const sTitle = sd.n ? `Season ${sd.n}` : 'Specials';
    eps.innerHTML = (sd.episodes || []).map((e) => {
      const label = `${sTitle}, Episode ${e.n}`;
      const body = `<span class="md-est"><b>${e.n}</b>${img(e.still)}<i class="md-orb ${epOrb(e)}" aria-hidden="true"></i></span><div class="md-etx"><b>${e.n}. ${esc(e.title)}</b><span>${esc([fmtDate(e.air), hm(e.runtime)].filter(Boolean).join(' · '))}</span>${e.overview ? `<p>${esc(e.overview)}</p>` : ''}</div>`;
      return e.rk
        ? `<button type="button" class="md-ep" data-act="playep" data-rk="${esc(e.rk)}" data-label="${esc(label)}" aria-label="Play">${body}</button>`
        : `<div class="md-ep">${body}</div>`;
    }).join('') || '<div class="md-empty sm">No episodes</div>';
    settle(eps);
    if (!again) { eps.scrollTop = 0; requestAnimationFrame(() => eps.classList.add('md-fadein')); }
  }
  function closeSeasons() { const lay = xv.querySelector('.md-seas'); if (!lay) return false; lay.classList.remove('in'); setTimeout(() => lay.remove(), 220); return true; }

  // Trailer: YouTube, inside the popup
  function showTrailer() {
    const d = S.cur; if (!d || !/^[\w-]{6,20}$/.test(d.trailer || '')) return;
    const t = document.createElement('div'); t.className = 'md-trl';
    t.innerHTML = `${backRow('Trailer', 'data-act="trailerx"')}<iframe src="https://www.youtube-nocookie.com/embed/${d.trailer}?autoplay=1&rel=0&modestbranding=1&playsinline=1" title="${esc(d.title)} Trailer" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    xv.append(t); requestAnimationFrame(() => t.classList.add('in'));
  }
  function closeTrailer() { const t = xv.querySelector('.md-trl'); if (!t) return false; t.remove(); return true; }

  // ---------- Play: Luma's playback on a room's TV ----------
  let roomsP = null;
  const getRooms = () => (roomsP = roomsP || api('/rooms').then((d) => (d && d.rooms) || []).catch(() => { roomsP = null; return null; }));
  function layer(h) { closeLayer(); const d = document.createElement('div'); d.className = 'tv-lay md-lay'; d.innerHTML = h; el.append(d); requestAnimationFrame(() => d.classList.add('in')); }
  function closeLayer() { const d = el.querySelector('.md-lay'); if (d) d.remove(); }
  async function startPlay(rk, label) {
    const d = S.cur; if (!d) return;
    S.play = { rk, label };
    if (d.kind === 'movie' && rk === d.rk && (d.libraries || []).length > 1) {
      layer(`<div class="tv-card"><b class="tv-ct2">${esc(d.title)}</b><div class="tv-rooms">${d.libraries.map((l) => `<button type="button" class="tv-row" data-ver="${esc(l.rk)}"><span class="tv-lg">${I.play}</span><span class="tv-rt"><b>${esc(l.name)}</b></span></button>`).join('')}</div></div>`);
      return;
    }
    return chooseRoom();
  }
  async function chooseRoom() {
    const raw = await getRooms();
    if (S.closed || !S.play) return;
    if (!raw) { toast('Media is not reachable', 'err', 4000); return; }
    const st = (store.settings && store.settings.playTo) || { order: [], hidden: [] };
    const hide = new Set(st.hidden || []);
    let rooms = raw.filter((r) => !hide.has(r.id));
    if (st.order && st.order.length) {
      const rank = (id) => { const i = st.order.indexOf(id); return i < 0 ? st.order.length : i; };
      rooms = rooms.slice().sort((a, b) => rank(a.id) - rank(b.id) || rooms.indexOf(a) - rooms.indexOf(b));
    }
    const usable = rooms.filter((r) => r.devices.some((x) => x.available));
    if (!usable.length) { toast('No TV rooms found', 'err'); return; }
    const last = lsGet(LS_ROOM, '');
    const first = usable.find((r) => r.id === last) || usable.find((r) => r.default) || usable[0];
    const list = [first, ...usable.filter((r) => r !== first)];
    roomsLayer(list);
  }
  async function pickRoom(roomId) {
    const p = S.play; if (!p) return;
    const rooms = (await getRooms()) || []; const room = rooms.find((r) => r.id === roomId);
    if (!room) { closeLayer(); return; }
    p.room = room;
    if (p.shuffle) return go(0);
    let rs = { resume: false };
    try { rs = await api(`/resume/${p.rk}`); } catch { /* from the start */ }
    if (S.closed || S.play !== p) return;
    if (rs.resume && rs.offset > 0) {
      layer(`<div class="tv-card"><b class="tv-ct2">${esc(room.name)}</b><div class="md-ctt">${esc(p.label ? `${S.cur.title} · ${p.label}` : S.cur.title)}</div><div class="md-rsm"><button type="button" class="tv-watch" data-go="${rs.offset}">${I.play}<span>Resume from ${esc(rs.at)}</span></button><button type="button" class="tv-btn" data-go="0"><span>Play from Beginning</span></button></div></div>`);
      return;
    }
    go(0);
  }
  async function go(offset) {
    const p = S.play; if (!p || !p.room) return;
    closeLayer(); S.play = null;
    toast(`${p.shuffle ? 'Shuffling' : 'Starting'} in ${p.room.name}`, 'busy', 0);
    try {
      const body = p.shuffle ? { rk: p.rk, room: p.room.id } : { rk: p.rk, room: p.room.id, offset };
      const r = await fetch(`${API}/${p.shuffle ? 'shuffle' : 'play'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (S.closed) return;
      if (j.ok) { lsSet(LS_ROOM, p.room.id); toast(`${p.shuffle ? 'Shuffling' : 'Playing'} in ${j.room || p.room.name}`, 'ok'); }
      else toast(j.error || `Couldn't ${p.shuffle ? 'shuffle' : 'play'} in ${p.room.name}`, 'err', 4000);
    } catch { if (!S.closed) toast(`Couldn't reach ${p.room.name}`, 'err', 4000); }
  }

  // The plot: three lines; a tap opens the full text and lifts the block by the extra lines (up to the back button, then it
  // scrolls), a second tap closes it and everything settles back where it was.
  function togglePlot(pl, close) {
    const x = pl.closest('.md-x'); const info = pl.closest('.md-info'); if (!x || !info) return;
    const shut = parseFloat(getComputedStyle(pl).minHeight) || 0;
    if (close || (pl.classList.contains('open') && !pl.dataset.closing)) {
      if (!pl.classList.contains('open')) return;
      pl.dataset.closing = '1'; pl.scrollTop = 0; pl.style.maxHeight = `${shut}px`; info.style.setProperty('--lift', '0px');
      const done = () => { pl.removeEventListener('transitionend', done); if (!pl.dataset.closing) return; delete pl.dataset.closing; pl.classList.remove('open'); pl.style.maxHeight = ''; info.style.removeProperty('--lift'); };
      pl.addEventListener('transitionend', done); setTimeout(done, 420);
      return;
    }
    if (!pl.textContent.trim()) return;
    delete pl.dataset.closing; pl.classList.add('open');
    const logo = info.querySelector('.md-logo'); const top = (logo || info).getBoundingClientRect().top - x.getBoundingClientRect().top;
    const full = Math.min(pl.scrollHeight, shut + Math.max(0, top - 84));
    pl.style.maxHeight = `${full}px`; info.style.setProperty('--lift', `${Math.max(0, full - shut)}px`);
  }

  // ---------- taps ----------
  el.addEventListener('click', (e) => {
    const t = e.target;
    const pl = t.closest('.md-x .md-plot'); if (pl && !t.closest('.md-lay')) { togglePlot(pl); return; }
    const lay = t.closest('.md-lay');
    if (lay) {
      if (t === lay) { S.play = null; S.fav = null; return closeLayer(); }
      const fa = t.closest('[data-fav-act]');
      if (fa) {
        const f = S.fav; S.fav = null;
        if (!f) return closeLayer();
        if (fa.dataset.favAct === 'go') { closeLayer(); return openDetail('show', f.rk); }
        if (fa.dataset.favAct === 'add' || fa.dataset.favAct === 'remove') { closeLayer(); return editFav(fa.dataset.favAct, f); }
        S.play = { rk: f.rk, label: '', shuffle: true, fav: f };
        return chooseRoom();
      }
      if (t.closest('[data-cancel]')) return closeLayer();
      if (t.closest('[data-wlrm]')) return removeWl();
      const sr = t.closest('[data-seg-res]'); if (sr) return srcNav({ res: sr.dataset.segRes });
      const st = t.closest('[data-seg-type]'); if (st) return srcNav({ type: st.dataset.segType });
      if (t.closest('[data-seeall]')) return srcNav({ all: true });
      if (t.closest('[data-srcup]')) return srcNav({ up: true });
      const rl = t.closest('[data-rel]'); if (rl) return confirmGrab(Number(rl.dataset.rel));
      if (t.closest('[data-grab]')) return grab();
      if (t.closest('[data-srcback]')) return reopenSources();
      const v = t.closest('[data-ver]'); if (v) { S.play.rk = v.dataset.ver; return chooseRoom(); }
      const rb = t.closest('[data-room]'); if (rb) return pickRoom(rb.dataset.room);
      const g = t.closest('[data-go]'); if (g) return go(Number(g.dataset.go) || 0);
      const sid = t.closest('[data-sort-id]');
      if (sid && S.lib) {
        const spec = SORTS.find((s) => s.id === sid.dataset.sortId) || SORTS[0];
        const dir = spec.id === S.lib.sort ? (S.lib.dir || spec.def) : spec.def;
        return applySort(spec.id, dir);
      }
      const dw = t.closest('[data-dir]'); if (dw && S.lib) return applySort(S.lib.sort || 'title', dw.dataset.dir);
      return;
    }
    const a = t.closest('[data-act]');
    if (a) {
      const act = a.dataset.act;
      if (act === 'back') return closeDetail();
      if (act === 'retry') return openDetail(a.dataset.k, a.dataset.rk);
      if (act === 'wl') return toggleWl();
      if (act === 'sources') return showSources();
      if (act === 'play') return startPlay(S.cur && S.cur.rk, '');
      if (act === 'shuffle') { if (!S.cur || !S.cur.rk) return; S.play = { rk: S.cur.rk, label: '', shuffle: true }; return chooseRoom(); }
      if (act === 'playep') return startPlay(a.dataset.rk, a.dataset.label || '');
      if (act === 'trailer') return showTrailer();
      if (act === 'trailerx') return closeTrailer();
      if (act === 'cast') return showCast();
      if (act === 'reviews') return showReviews();
      if (act === 'shelfx') return closeShelf();
      if (act === 'seasons') return showSeasons();
      if (act === 'seasonsx') return closeSeasons();
    }
    const sn = t.closest('[data-season]'); if (sn) return showSeasons(Number(sn.dataset.season));
    if (t.closest('[data-sort-open]')) { input.blur(); return openSort(); }
    if (t.closest('[data-libs]')) {
      input.blur();
      if (S.q) { input.value = ''; S.q = ''; clearBtn.hidden = true; }
      if (S.view === 'libs') return renderHome();
      return renderLibs();
    }
    if (t.closest('[data-lib-back], [data-hub-back]')) {
      input.blur();
      if (xv.querySelector('.md-trl')) { closeTrailer(); return; }
      if (xv.querySelector('.md-seas')) { closeSeasons(); return; }
      if (el.querySelector('.md-x.in [data-act="back"]')) { closeDetail(); return; }
      if (S.view === 'favs' && S.q) { input.value = ''; S.q = ''; clearBtn.hidden = true; return renderFavs(); }
      if (S.entry === 'genre' || (S.entry === 'favorites' && S.view === 'favs') || ((S.entry === 'shows' || S.entry === 'library') && S.view === 'lib')) { sheet.close(); return; }
      if (S.view === 'lib') return renderLibs();
      if (S.view === 'libs') return renderHome();
      sheet.close();
      return;
    }
    const lb = t.closest('[data-lib]'); if (lb) { input.blur(); return renderLib(lb.dataset.lib); }
    const pc = t.closest('.md-pc');
    if (pc && pc.dataset.favSr) { input.blur(); return favSearchMenu(pc.dataset.rk); }
    if (pc && pc.dataset.fav) { input.blur(); const pt = pc.querySelector('.md-pt'); return favMenu(pc.dataset.rk, pt ? pt.textContent : ''); }
    if (pc) { input.blur(); return openDetail(pc.dataset.k, pc.dataset.rk); }
    // a tap on the art closes an open shelf
    if (xv.contains(t) && !t.closest('.md-shelf') && !t.closest('.md-seas')) closeShelf();
  });

  // ---------- keyboard on the Fire / iPad ----------
  const vv = window.visualViewport; let kbCovered = 0; let kbTimer = 0;
  function fit() {
    kbTimer = 0; if (S.closed || !vv) return;
    const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop); const up = covered > 80;
    sheet.scrim.classList.toggle('kb', up);
    if (up) { sheet.scrim.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`); sheet.scrim.style.setProperty('--kb', `${covered}px`); }
    else { sheet.scrim.style.removeProperty('--vv-top'); sheet.scrim.style.removeProperty('--kb'); }
    kbCovered = up ? covered : 0;
  }
  function onViewport() { if (!vv) return; const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop); clearTimeout(kbTimer); if (covered < kbCovered) kbTimer = setTimeout(fit, 300); else fit(); }
  function unfit() { clearTimeout(kbTimer); if (vv) { vv.removeEventListener('resize', onViewport); vv.removeEventListener('scroll', onViewport); } }
  if (vv) { vv.addEventListener('resize', onViewport); vv.addEventListener('scroll', onViewport); }

  // the last Sources list comes back after a Cancel, without searching again
  function reopenSources() {
    if (!S.src) { closeLayer(); return; }
    closeLayer(); paintSources();
  }

  // ---------- pull down at the top to reload the rows ----------
  const ptr = $('[data-ptr]'); const P = { y: 0, on: false, d: 0, busy: false };
  const canPull = () => !S.q && !el.classList.contains('md-open') && !el.querySelector('.md-lay') && scroller.scrollTop <= 0;
  scroller.addEventListener('touchstart', (e) => { if (P.busy || !canPull() || e.touches.length !== 1) { P.on = false; return; } P.on = true; P.y = e.touches[0].clientY; P.d = 0; }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (!P.on) return;
    const dy = e.touches[0].clientY - P.y;
    if (dy <= 0 || scroller.scrollTop > 0) { P.d = 0; ptr.style.transform = ''; ptr.classList.remove('vis', 'arm'); return; }
    P.d = Math.min(dy * 0.5, 90);
    ptr.classList.add('vis'); ptr.classList.toggle('arm', P.d >= 60);
    ptr.style.transform = `translate(-50%, ${P.d}px) rotate(${P.d * 4}deg)`;
  }, { passive: true });
  const endPull = async () => {
    if (!P.on) return; P.on = false;
    if (P.d < 60) { ptr.style.transform = ''; ptr.classList.remove('vis', 'arm'); return; }
    P.busy = true; ptr.classList.add('spin'); ptr.style.transform = 'translate(-50%, 56px)';
    const t0 = Date.now();
    if (S.view === 'libs') await renderLibs({ fresh: true });
    else if (S.view === 'lib' && S.lib) await renderLib(S.lib.name, { reset: true, genre: S.lib.genre });
    else if (S.view === 'favs') await renderFavs();
    else await renderHome({ fresh: true });
    await wait(Math.max(0, 500 - (Date.now() - t0)));
    ptr.classList.remove('spin', 'vis', 'arm'); ptr.style.transform = ''; P.busy = false;
  };
  scroller.addEventListener('touchend', endPull, { passive: true });
  scroller.addEventListener('touchcancel', endPull, { passive: true });

  // ---------- Favorites: the shows saved in Settings as posters (Plex); a tap asks Party Mode or Go to Show ----------
  const LS_FAV = 'sh.media.favorites';
  const favPoster = (x) => `<button type="button" class="md-pc" data-k="show" data-rk="${esc(x.rk)}" data-fav="1"><span class="md-pi"><b>${esc(initials(x.title))}</b>${img(x.poster)}</span><span class="md-pt">${esc(x.title)}</span><span class="md-ps">${esc(x.sub || '')}</span></button>`;
  const favsHtml = (list) => { S.favs = list; return favsHtml0(list); };
  const favsHtml0 = (list) => `${libHead('Favorites')}${list.length ? `<div class="md-grid" data-fav-grid>${list.map(favPoster).join('')}</div>` : '<div class="md-empty">No favorites</div>'}`;
  const favKey = (list) => list.map((x) => `${x.rk}|${x.title}|${x.sub || ''}|${x.poster || ''}`).join('\n');
  async function renderFavs({ quiet = false } = {}) {
    const seq = ++S.seq; setView('favs'); S.lib = null;
    const saved = (store.settings && store.settings.favorites && Array.isArray(store.settings.favorites.items)) ? store.settings.favorites.items : null;
    let mem = [];
    try { mem = JSON.parse(lsGet(LS_FAV, '[]')) || []; } catch { mem = []; }
    const byRk = new Map(mem.filter((x) => x && x.rk).map((x) => [String(x.rk), x]));
    const first = saved ? saved.map((f) => byRk.get(String(f.rk)) || { kind: 'show', rk: String(f.rk), title: f.title, sub: '', poster: '' }) : mem;
    let shown = '';
    if (first.length || saved) { shown = favKey(first); if (!quiet || !scroller.querySelector('[data-fav-grid]')) paint(favsHtml(first)); }
    else paint(libHead('Favorites'));
    let d = null;
    try {
      const r = await fetch('/api/favorites', { credentials: 'same-origin', cache: 'no-store' });
      d = r.ok ? await r.json() : null;
    } catch { d = null; }
    if (seq !== S.seq || S.closed || S.view !== 'favs') return;
    if (!d || !Array.isArray(d.items)) { if (!shown) paint(`${libHead('Favorites')}<div class="md-empty">Media is not reachable</div>`); return; }
    lsSet(LS_FAV, JSON.stringify(d.items.slice(0, 60)));
    if (favKey(d.items) === shown && scroller.querySelector('[data-fav-grid], .md-empty')) return;
    const top = scroller.scrollTop;
    paint(favsHtml(d.items), true);
    scroller.scrollTop = top;
  }
  // The Favorites popups: the show's Plex backdrop as a header, its poster, logo (or title) and year; Party Mode and Go to Show as
  // two buttons; Party Mode's rooms as one button each. The backdrop and logo come from the show's detail (read ahead on touch).
  function favInfo(rk, title) {
    const it = (S.favs || []).find((x) => String(x.rk) === String(rk)) || {};
    return { rk: String(rk), title: it.title || title || '', year: it.sub || '', poster: ok(it.poster) ? it.poster : '', art: '', logo: '' };
  }
  function fxHero(f) {
    const meta = `<span class="fx-brand" data-fx-brand>${f.logo ? `<img class="fx-logo" src="${esc(f.logo)}" alt="">` : ''}<b class="fx-tt">${esc(f.title)}</b></span>${f.year ? `<span class="fx-sub">${esc(f.year)}</span>` : ''}`;
    return heroHtml({ art: img(f.art), poster: img(f.poster), mark: f.title, meta });
  }
  // backdrop and logo from the show's detail; painted into an open popup as they arrive
  function fxDetail(f) {
    loadDetail('show', f.rk).then((d) => {
      if (!d || S.closed) return;
      f.art = ok(d.backdrop) ? d.backdrop : f.art;
      f.logo = ok(d.logo) ? d.logo : f.logo;
      if (!f.poster && ok(d.poster)) f.poster = d.poster;
      if (!f.year && d.year) f.year = String(d.year);
      const lay = el.querySelector('.md-lay .fx-card'); if (!lay || lay.dataset.rk !== f.rk) return;
      const art = lay.querySelector('[data-fx-art]');
      if (art && f.art && !art.querySelector('img')) art.innerHTML = `<img class="md-fade" src="${esc(f.art)}" alt="" decoding="async">`;
      const po = lay.querySelector('.fx-poster');
      if (po && f.poster && !po.querySelector('img')) po.insertAdjacentHTML('beforeend', img(f.poster));
      const brand = lay.querySelector('[data-fx-brand]');
      if (brand && f.logo && !brand.querySelector('img')) {
        brand.insertAdjacentHTML('afterbegin', `<img class="fx-logo" src="${esc(f.logo)}" alt="">`);
      }
    }).catch(() => {});
  }
  function favMenu(rk, title) {
    const f = favInfo(rk, title);
    S.fav = f;
    layer(`<div class="fx-card" data-rk="${esc(f.rk)}">${fxHero(f)}<div class="fx-acts"><button type="button" class="fx-btn pri" data-fav-act="party">${fxIc('shuffle')}<span>Party Mode</span></button><button type="button" class="fx-btn sec" data-fav-act="go">${fxIc('show')}<span>Go to Show</span></button></div></div>`);
    fxDetail(f);
  }
  // v2.9.125: the search bar on Favorites finds Plex TV shows (the Settings picker's search, never Luma). A result's popup
  // adds it to Favorites or removes it, or goes to the show.
  const favSet = () => {
    const ids = new Set((S.favs || []).map((x) => String(x.rk)));
    const saved = store.settings && store.settings.favorites && store.settings.favorites.items;
    if (Array.isArray(saved)) { ids.clear(); for (const x of saved) ids.add(String(x.rk)); }
    return ids;
  };
  const srPoster = (x, on) => `<button type="button" class="md-pc" data-k="show" data-rk="${esc(x.rk)}" data-fav-sr="1"><span class="md-pi"><b>${esc(initials(x.title))}</b>${img(x.poster)}${on ? `<i class="md-own">${I.check}In Favorites</i>` : ''}</span><span class="md-pt">${esc(x.title)}</span><span class="md-ps">${esc(x.sub || '')}</span></button>`;
  const favSearchHtml = (list) => { const on = favSet(); return `${libHead('Favorites')}<div class="md-grid" data-fav-search>${list.map((x) => srPoster(x, on.has(String(x.rk)))).join('')}</div>`; };
  async function runFavSearch() {
    const q = S.q; const seq = ++S.seq;
    if (!q) { S.fsr = null; return renderFavs(); }
    if (q.length < 2) return;
    let d = null;
    try {
      const r = await fetch(`/api/favorites/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', cache: 'no-store' });
      d = r.ok ? await r.json() : null;
    } catch { d = null; }
    if (seq !== S.seq || S.closed || S.view !== 'favs' || q !== S.q) return;
    if (!d || !Array.isArray(d.items)) { paint(`${libHead('Favorites')}<div class="md-empty">Media is not reachable</div>`); return; }
    S.fsr = d.items;
    if (!d.items.length) { paint(`${libHead('Favorites')}<div class="md-empty">No results for “${esc(q)}”</div>`); return; }
    paint(favSearchHtml(d.items));
  }
  function favSearchMenu(rk) {
    const it = (S.fsr || []).find((x) => String(x.rk) === String(rk)); if (!it) return;
    const f = { rk: String(it.rk), title: it.title || '', year: it.sub || '', poster: ok(it.poster) ? it.poster : '', art: '', logo: '' };
    S.fav = f;
    const on = favSet().has(f.rk);
    const first = on
      ? `<button type="button" class="fx-btn sec" data-fav-act="remove">${fxIc('unfav')}<span>Remove from Favorites</span></button>`
      : `<button type="button" class="fx-btn pri" data-fav-act="add">${fxIc('fav')}<span>Add to Favorites</span></button>`;
    layer(`<div class="fx-card fx-sr" data-rk="${esc(f.rk)}">${fxHero(f)}<div class="fx-acts">${first}<button type="button" class="fx-btn sec" data-fav-act="go">${fxIc('show')}<span>Go to Show</span></button></div></div>`);
    fxDetail(f);
  }
  async function editFav(op, f) {
    let d = null;
    try {
      const r = await fetch('/api/favorites', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, rk: f.rk, title: f.title }) });
      d = r.ok ? await r.json() : null;
    } catch { d = null; }
    if (S.closed) return;
    if (!d || !Array.isArray(d.items)) { toast('Could not save', 'err'); return; }
    // what Favorites shows now, before the settings echo
    const card = { kind: 'show', rk: f.rk, title: f.title, sub: f.year || '', poster: f.poster || '' };
    const keep = (list) => (op === 'add' ? [...list.filter((x) => String(x.rk) !== f.rk), card] : list.filter((x) => String(x.rk) !== f.rk));
    S.favs = keep(S.favs || []);
    let mem = []; try { mem = JSON.parse(lsGet(LS_FAV, '[]')) || []; } catch { mem = []; }
    lsSet(LS_FAV, JSON.stringify(keep(mem).slice(0, 60)));
    if (store.settings) store.settings = { ...store.settings, favorites: { ...(store.settings.favorites || {}), items: d.items } };
    if (S.view === 'favs' && S.q && S.fsr) { const top = scroller.scrollTop; paint(favSearchHtml(S.fsr), true); scroller.scrollTop = top; }
  }

  // Every TV room picker: Favorites' Party Mode, Watch and Shuffle on a show, movie or episode. Header from what will play.
  function roomsLayer(list) {
    const p = S.play; const f = p.fav; const d = S.cur || {};
    const action = f ? 'Party Mode' : p.shuffle ? 'Shuffle' : d.kind === 'movie' ? 'Play' : 'Watch';
    const title = f ? f.title : [d.title, p.label].filter(Boolean).join(' \u00b7 ');
    const key = f ? f.rk : String(d.rk || p.rk || '');
    const art = f ? f.art : (ok(d.backdrop) || ok(d.art) || '');
    const poster = f ? f.poster : (ok(d.poster) || '');
    layer(roomPickHtml({ key, action, title, art: img(art), poster: img(poster), rooms: list }));
    if (f) fxDetail(f);
  }

  async function openTv() {
    S.showsOnly = true;
    let list = (MEM.libs && MEM.libs.d.libraries) || [];
    if (!list.length) {
      try {
        const d = await api('/libraries');
        MEM.libs = { at: Date.now(), d: d || { libraries: [] } };
        list = MEM.libs.d.libraries || [];
      } catch { list = []; }
    }
    const tv = list.find((l) => l.kind === 'show' && /tv|show/i.test(l.name)) || list.find((l) => l.kind === 'show');
    if (tv) { S.tvLib = tv.name; return renderLib(tv.name); }
    const r = renderHome();
    fillTvTop();
    return r;
  }
  S.entry = opts.favorites ? 'favorites' : opts.genre ? 'genre' : opts.library ? 'library' : opts.shows ? 'shows' : 'home';
  setBackLabel(el, opts.favorites ? 'Favorites' : opts.shows ? 'TV Shows' : (opts.genre || opts.library || 'Movies'));
  S.showsOnly = !!opts.shows;
  if (opts.favorites) renderFavs();
  else if (opts.genre) renderLib(opts.library || 'Movies', { reset: true, genre: opts.genre });
  else if (opts.library) renderLib(opts.library);
  else if (opts.shows) openTv();
  else renderHome();
  if (opts.kind && opts.rk) openDetail(opts.kind, opts.rk);
  return sheet;
}
