// v2.9.223: TV Shows, the page inside the shell beside the permanent sidebar, in the Movies style (same header, hero, rails, tiles,
// Browse All grid and Where do you want to watch picker). Landing: the newest show as the hero, Continue Watching (episodes from the
// owner's Plex On Deck), New This Week (the TV calendar; a tap finds the show in the library) and Recently Added.
// A show: backdrop, logo or title, year / rating / seasons / network, genres, the plot, Play (the episode On Deck, else S1 E1) and
// Shuffle, then the seasons as pills and that season's episodes (still, number, title, length, air date, plot). An episode plays in a
// TV room through the same POST /api/luma/play the movies use (resume point first); Shuffle is POST /api/luma/shuffle on the show.
// Data: /api/luma/tv/home, /tv/search, /tv/browse, /show/<rk>, /show/<rk>/season/<n>, /coming-soon, /resume/<rk>.
import { esc } from './util.js';
import { ic, fit, watchRooms, whereHtml, paintRoomIn, browseToolsHtml, setBrowseCount, openSortMenuIn } from './movies.js';
import { sendToRoom } from './movies-send.js';
import { preloadArt } from './movies-details-ref.js';
import { landingShell, wideCard, posterCard, rail, mountHero, wirePictures, settlePictures } from './media-landing.js';

const API = '/api/luma';
const LS_ROOM = 'sh.media.room';
const okImg = (p) => (typeof p === 'string' && (p.startsWith(`${API}/img/plex?`) || p.startsWith(`${API}/img/tmdb?`)) ? p : '');
const withW = (p, w) => { const u = okImg(p); if (!u || !u.startsWith(`${API}/img/plex?`)) return u; return /[?&]w=/.test(u) ? u.replace(/([?&]w=)\d+/, `$1${w}`) : `${u}&w=${w}`; };
const getJ = async (p) => { const r = await fetch(p, { credentials: 'same-origin' }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
const fitAll = (root) => root.querySelectorAll('[data-fit]').forEach(fit);
const SHUF = '<svg class="mv-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 4h4v4M4 20 20 4M20 16v4h-4M15 15l5 5M4 4l5 5"/></svg>';

// ---- data, kept between visits and read ahead from the Media hub
let HOME = null; // { at, d }
let homeFlight = null;
function fetchHome() {
  if (!homeFlight) homeFlight = getJ(`${API}/tv/home`).then((d) => { HOME = { at: Date.now(), d }; return d; }).finally(() => { homeFlight = null; });
  return homeFlight;
}
const bdOf = (x) => withW(x && x.backdrop, 1280);
const logoOf = (x) => withW(x && x.logo, 500);
// Read ahead from the Media hub: the landing's data, then its first backdrop and logo, decoded.
export function prefetchTv() {
  const art = (d) => { if (d && d.hero) { preloadArt(bdOf(d.hero)); if (logoOf(d.hero)) preloadArt(logoOf(d.hero)); } };
  if (!HOME || Date.now() - HOME.at > 60e3) fetchHome().then(art).catch(() => {}); else art(HOME.d);
}
let SOON = null;
const shows = new Map(); // rk -> show detail
const seasons = new Map(); // `${rk}:${n}` -> season
const getShow = (rk) => (shows.has(rk) ? Promise.resolve(shows.get(rk)) : getJ(`${API}/show/${rk}`).then((d) => { shows.set(rk, d); return d; }));
// A season paints from the fast answer (Plex only, ~50 ms); the full one (stills and plots filled from TMDB) replaces it when it lands.
const fullDone = new Set();
const getSeason = (rk, n) => { const k = `${rk}:${n}`; return seasons.has(k) ? Promise.resolve(seasons.get(k)) : getJ(`${API}/show/${rk}/season/${n}?fast=1`).then((d) => { if (!seasons.has(k)) seasons.set(k, d); return seasons.get(k); }); };
function fullSeason(rk, n) {
  const k = `${rk}:${n}`;
  if (fullDone.has(k)) return Promise.resolve(null);
  fullDone.add(k);
  return getJ(`${API}/show/${rk}/season/${n}`).then((d) => { if (d && d.episodes && d.episodes.length) { seasons.set(k, d); return d; } return null; }).catch(() => { fullDone.delete(k); return null; });
}
// Read ahead on touch: a show (and the season it will open on) starts loading at pointerdown, before the tap completes.
export function warmShow(rk, season = 0) {
  if (!/^\d{1,9}$/.test(String(rk || ''))) return;
  getShow(String(rk)).then((sh) => { const n = season || ((sh && sh.seasons) || []).filter((x) => x.n > 0).map((x) => x.n)[0] || 1; return getSeason(String(rk), n); }).catch(() => {});
}

let S = null;

const metaLine = (parts) => parts.filter(Boolean).map((x) => esc(String(x))).join('<i class="mv-dot">·</i>');
const seasonsText = (n) => (n ? `${n} Season${n === 1 ? '' : 's'}` : '');
const mins = (m) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`) : '');
const airText = (s) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return ''; const d = new Date(`${s}T12:00:00`); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };

// Search and Browse All: poster tiles; a tap opens the show.
function card(it) {
  return posterCard({ attrs: `data-show="${esc(it.rk)}"`, title: it.title, img: withW(it.poster, 300) || withW(it.art, 480) }, esc);
}
// v2.9.227: the landing (public/js/media-landing.js): a rotating full-bleed hero (the newest shows), Continue Watching and New This
// Week as wide stills, Recently Added as posters.
const HERO_SLIDES = 5;
function showSlide(sh) {
  if (!sh || !sh.rk) return null;
  const meta = [sh.year ? esc(String(sh.year)) : '', sh.rating ? `<span class="ml-cert">${esc(sh.rating)}</span>` : '', esc(seasonsText(sh.seasonsCount)), sh.network ? esc(sh.network) : ''].filter(Boolean).join('<i class="ml-sep"></i>');
  return { key: sh.rk, title: sh.title, logo: logoOf(sh), backdrop: bdOf(sh), meta, rates: [], genres: sh.genres || [], summary: sh.summary || '', play: `data-playshow="${esc(sh.rk)}"`, info: `data-show="${esc(sh.rk)}"` };
}
function heroSlides(d) {
  if (!d.hero) return [];
  const seen = new Set([String(d.hero.rk)]);
  const more = (d.recent || []).filter((x) => x && x.rk && x.art && !seen.has(String(x.rk)) && seen.add(String(x.rk))).slice(0, HERO_SLIDES - 1);
  return [{ data: showSlide(d.hero) }, ...more.map((x) => ({ data: null, load: () => getShow(String(x.rk)).then(showSlide) }))];
}
function landingHtml(d, slides) {
  const ep = (it) => wideCard({ attrs: `data-show="${esc(it.show)}" data-ep="${esc(it.rk)}"`, title: it.title, sub: it.sub || '', img: withW(it.still, 480) || withW(it.art, 480) || withW(it.poster, 342), progress: it.progress }, esc);
  const soon = (it) => wideCard({ attrs: `data-find="${esc(it.title)}"`, title: it.title, sub: it.code || '', badge: it.when || '', img: withW(it.art, 480) || withW(it.still, 480) || withW(it.poster, 342) }, esc);
  const post = (it) => posterCard({ attrs: `data-show="${esc(it.rk)}"`, title: it.title, img: withW(it.poster, 300) || withW(it.art, 480) }, esc);
  const rows = [
    rail({ title: 'Continue Watching', key: 'continue_watching', shape: 'wide', cards: (d.continue || []).slice(0, 12).map(ep), esc, ic }),
    rail({ title: 'New This Week', key: 'new_this_week', shape: 'wide', cards: (SOON || []).slice(0, 12).map(soon), esc, ic }),
    rail({ title: 'Recently Added', key: 'recently_added', all: 'added', cards: (d.recent || []).slice(0, 14).map(post), esc, ic }),
  ];
  return landingShell({ label: 'TV Shows', searchLabel: 'Search TV shows', browseLabel: 'All TV shows', rows, esc, ic, slides });
}

// ---- a show
function episodesHtml(sea, show) {
  if (!sea) return '<div class="shw-eps"><div class="shw-eps-load"><i></i></div></div>';
  if (!sea.episodes || !sea.episodes.length) return '<div class="shw-eps"><p class="mv-none">No episodes in the library</p></div>';
  return `<div class="shw-eps">${sea.episodes.map((e) => `<button type="button" class="shw-ep${e.rk === S.ep ? ' next' : ''}" ${e.rk ? `data-epplay="${esc(e.rk)}"` : 'disabled'} data-n="${e.n}">
      <span class="shw-ep-still">${e.still ? `<img src="${esc(withW(e.still, 480))}" alt="" decoding="async" loading="lazy" draggable="false">` : ''}<i class="shw-ep-play">${ic('play')}</i></span>
      <span class="shw-ep-tx"><b><em>${e.n}</em>${esc(e.title || `Episode ${e.n}`)}</b><small>${metaLine([mins(e.runtime), airText(e.air)])}${e.rk === S.ep ? '<span class="shw-next">Up next</span>' : ''}</small>${e.overview ? `<span class="shw-ep-ov">${esc(e.overview)}</span>` : ''}</span></button>`).join('')}</div>`;
}
function showHtml(sh, n) {
  const ss = (sh.seasons || []).filter((x) => x.count > 0 || x.n > 0);
  const title = sh.logo ? `<img class="shw-logo" src="${esc(withW(sh.logo, 500))}" alt="${esc(sh.title)}" draggable="false">` : `<h2 class="mv-caps shw-title" data-fit>${esc(sh.title)}</h2>`;
  const next = S.nextEp;
  return `<div class="mv-page shw-show">
    <span class="shw-bd" style="background-image:url('${esc(withW(sh.backdrop, 1280))}')"></span>
    <header class="mv-head"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button></div></header>
    <section class="shw-top">
      ${title}
      <div class="mv-meta">${metaLine([sh.year, sh.rating, seasonsText(sh.seasonsCount), sh.network])}</div>
      ${sh.genres && sh.genres.length ? `<div class="shw-genres">${sh.genres.map((g) => `<span>${esc(g)}</span>`).join('')}</div>` : ''}
      ${sh.summary ? `<p class="shw-plot">${esc(sh.summary)}</p>` : ''}
      <div class="mv-acts shw-acts"><button type="button" class="mv-btn pri" data-playnext>${ic('play')}<span data-next-label>${next ? esc(next.label) : 'Play'}</span></button><button type="button" class="mv-btn" data-shuffle>${SHUF}<span>Shuffle</span></button></div>
    </section>
    ${ss.length > 1 ? `<nav class="shw-seasons">${ss.map((x) => `<button type="button" data-season="${x.n}"${x.n === n ? ' class="on"' : ''}>${esc(x.n ? `Season ${x.n}` : 'Specials')}</button>`).join('')}</nav>` : `<h3 class="shw-sh">${esc(ss[0] ? (ss[0].n ? `Season ${ss[0].n}` : 'Specials') : 'Episodes')}</h3>`}
    <div data-eps>${episodesHtml(seasons.get(`${sh.rk}:${n}`) || null, sh)}</div>
  </div>`;
}
// The episode to play for a show: the one On Deck (Continue Watching), else the first episode of the first season.
function deckFor(rk) { const d = HOME && HOME.d; return d && (d.continue || []).find((x) => x.show === String(rk)); }
async function showShow(rk, { ep = '' } = {}) {
  const sh = await getShow(rk);
  if (!sh) throw new Error('show');
  const deck = deckFor(rk);
  const epRk = ep || (deck && deck.rk) || '';
  S.ep = epRk;
  S.nextEp = deck && deck.rk === epRk ? { rk: deck.rk, label: `${deck.progress > 0.01 ? 'Resume' : 'Play'} ${deck.code.replace(' · ', ' ')}`, title: `${sh.title} · ${deck.code}` } : null;
  const ss = (sh.seasons || []).filter((x) => x.count > 0 || x.n > 0);
  const deckSeason = deck && /^S(\d+)/.exec(deck.code || '');
  const n = deckSeason ? Number(deckSeason[1]) : (ss.find((x) => x.n > 0) || ss[0] || { n: 1 }).n;
  setView('show'); S.cur = sh; S.season = n;
  S.page.innerHTML = showHtml(sh, n);
  fitAll(S.page);
  loadSeason(n);
  return sh;
}
async function loadSeason(n) {
  const sh = S.cur; if (!sh) return;
  S.season = n;
  for (const b of S.page.querySelectorAll('[data-season]')) b.classList.toggle('on', Number(b.dataset.season) === n);
  const host = S.page.querySelector('[data-eps]');
  const have = seasons.get(`${sh.rk}:${n}`);
  if (!have) host.innerHTML = episodesHtml(null, sh);
  let sea = have;
  try { sea = have || await getSeason(sh.rk, n); } catch { sea = null; }
  if (!S || S.cur !== sh || S.season !== n) return;
  host.innerHTML = sea ? episodesHtml(sea, sh) : '<div class="shw-eps"><p class="mv-none">Episodes are unavailable</p></div>';
  if (!S.nextEp && sea && sea.episodes && sea.episodes[0] && sea.episodes[0].rk && n === ((sh.seasons || []).find((x) => x.n > 0) || {}).n) {
    const e0 = sea.episodes[0];
    S.nextEp = { rk: e0.rk, label: `Play S${n} E${e0.n}`, title: `${sh.title} · S${n} · E${e0.n}` };
    const l = S.page.querySelector('[data-next-label]'); if (l) l.textContent = S.nextEp.label;
  }
  // the full season (stills and plots from TMDB) replaces the fast one quietly when it differs
  fullSeason(sh.rk, n).then((full) => {
    if (!full || !S || S.cur !== sh || S.season !== n) return;
    const h = S.page.querySelector('[data-eps]'); if (h) h.innerHTML = episodesHtml(full, sh);
  });
}

// ---- lists
const SORTS = [['title', 'A–Z'], ['added', 'Recently Added'], ['released', 'Newest'], ['rating', 'Top Rated']];
const gridHtml = (items) => items.map(card).join('');
const headHtml = (mid) => `<header class="mv-head"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button>${mid}</div></header>`;
async function showSearch(q = '') {
  setView('search'); S.q = q;
  S.page.innerHTML = `<div class="mv-page mv-listpg mv-searchpg">${headHtml(`<label class="mv-sbox">${ic('search')}<input type="search" data-q value="${esc(q)}" placeholder="Search TV shows" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"></label>`)}<div class="mv-grid" data-grid></div></div>`;
  if (q) runSearch(q); else S.page.querySelector('[data-q]').focus();
}
let searchSeq = 0;
async function runSearch(q) {
  const seq = ++searchSeq;
  q = q.trim();
  const g0 = S.page.querySelector('[data-grid]'); if (!g0) return;
  if (!q) { g0.innerHTML = ''; return; }
  let res = [];
  try { res = (await getJ(`${API}/tv/search?q=${encodeURIComponent(q)}`)).results || []; } catch { res = null; }
  if (seq !== searchSeq || !S || S.view !== 'search') return;
  const g = S.page.querySelector('[data-grid]'); if (!g) return;
  g.innerHTML = res === null ? '<p class="mv-none">Search is unavailable</p>' : res.length ? gridHtml(res) : '<p class="mv-none">No shows found</p>';
}
async function loadBrowse(more) {
  const b = S.br; if (!b || b.busy || (more && !b.hasMore)) return;
  b.busy = true;
  try {
    const j = await getJ(`${API}/tv/browse?sort=${b.sort}&offset=${more ? b.items.length : 0}&limit=40`);
    if (!S || S.br !== b) return;
    if (!more) b.items = [];
    b.items.push(...(j.items || [])); b.hasMore = !!j.hasMore;
    if (j.total != null) { b.total = j.total; setBrowseCount(S.page, b.total, 'show'); }
    const g = S.page.querySelector('[data-grid]');
    if (g) { if (more) g.insertAdjacentHTML('beforeend', gridHtml(j.items || [])); else { g.innerHTML = gridHtml(b.items); g.scrollTop = 0; } }
  } catch { toast("Couldn't load shows", 'err'); } finally { b.busy = false; }
}
async function showBrowse(sort, keep) {
  if (!keep) S.br = { sort: sort || 'title', items: [], hasMore: true, busy: false, top: 0 };
  setView('browse');
  // v2.9.259: the same page as All Movies: the title, a Sort button above the posters with the count, five across
  S.page.innerHTML = `<div class="mv-page mv-listpg mv-browsepg">${headHtml('<h1><span>All TV Shows</span></h1>')}${browseToolsHtml(SORTS, S.br.sort, S.br.total, 'show')}<div class="mv-grid" data-grid>${gridHtml(S.br.items)}</div></div>`;
  const g = S.page.querySelector('[data-grid]');
  g.addEventListener('scroll', () => { S.br.top = g.scrollTop; if (g.scrollTop + g.clientHeight > g.scrollHeight - 300) loadBrowse(true); });
  if (keep) g.scrollTop = S.br.top; else await loadBrowse(false);
}
// The landing lives in its own layer (.mv-land) and stays alive while TV Shows is open: the other views paint over it and Back shows it
// again as it was. Fresher data (or New This Week arriving) repaints it only when something changed.
function setView(v) {
  S.view = v;
  const root = S.main.querySelector('.mv-root');
  if (root) root.classList.toggle('on-land', v === 'landing');
  if (v === 'landing') S.page.innerHTML = '';
}
function paintLanding(d) {
  if (!S) return;
  const sig = JSON.stringify([d, SOON]);
  if (S.landSig === sig) return;
  const pg = S.land.querySelector('.ml-landing'); const top = pg ? pg.scrollTop : 0;
  if (S.hero) S.hero.stop();
  S.landSig = sig;
  const slides = heroSlides(d);
  S.land.innerHTML = landingHtml(d, slides);
  const np = S.land.querySelector('.ml-landing'); if (np && top) np.scrollTop = top;
  settlePictures(S.land);
  const hero = S.land.querySelector('[data-hero]');
  S.hero = hero ? mountHero(hero, slides, { esc, ic, scroller: np, isActive: () => !!S && S.view === 'landing' }) : null;
}
async function showLanding() {
  setView('landing'); S.cur = null;
  if (S.hero) S.hero.resume();
  if (HOME) paintLanding(HOME.d);
  else if (!S.landSig) S.land.innerHTML = '<div class="mv-page ml-landing ml-loading"><div class="ml-skel-hero"></div><div class="ml-skel-row"><i></i><i></i><i></i><i></i></div></div>';
  if (!SOON) getJ(`${API}/coming-soon`).then((j) => { SOON = (j && j.items) || []; if (HOME) paintLanding(HOME.d); }).catch(() => { SOON = []; });
  if (!HOME || Date.now() - HOME.at > 60e3) { try { paintLanding(await fetchHome()); } catch { if (!HOME && S) S.land.innerHTML = '<div class="mv-page ml-landing"><p class="mv-none">TV Shows are unavailable</p></div>'; } }
}

// ---- navigation: Back goes to the page the current one was opened from, else the landing (or the Media hub that opened TV Shows)
function go(fn) { S.stack.push({ view: S.view, rk: S.cur && S.cur.rk, q: S.q, ep: S.ep }); return fn(); }
async function goBack() {
  if (S.page.querySelector('[data-modal]')) return closeModal();
  const prev = S.stack.pop();
  if (!prev) { if (S.exit) { const exit = S.exit; unmountTv(); return exit(); } return showLanding(); }
  if (prev.view === 'search') return showSearch(prev.q || '');
  if (prev.view === 'browse') return showBrowse(S.br && S.br.sort, true);
  if (prev.view === 'show' && prev.rk) return showShow(prev.rk, { ep: prev.ep });
  return showLanding();
}
async function findShow(title) {
  try {
    const r = (await getJ(`${API}/tv/search?q=${encodeURIComponent(title)}`)).results || [];
    if (r[0]) return go(() => showShow(r[0].rk));
  } catch { /* below */ }
  toast(`${title} isn't in the library yet`, 'err');
}

// ---- where to watch and play
function toast(text, kind = '') {
  if (!S) return;
  let t = S.main.querySelector('.mv-toast');
  if (!t) { t = document.createElement('div'); t.className = 'mv-toast'; S.main.appendChild(t); }
  t.textContent = text; t.dataset.k = kind; t.classList.add('in');
  clearTimeout(S.toastT); S.toastT = setTimeout(() => t.classList.remove('in'), 3000);
}
function closeModal() { const m = S && S.page.querySelector('[data-modal]'); if (m) m.remove(); document.documentElement.classList.remove('mv-full'); }
async function openWhere(what) {
  const rooms = await watchRooms();
  if (!rooms.length) { toast('No TV rooms found', 'err'); return; }
  let last = ''; try { last = localStorage.getItem(LS_ROOM) || ''; } catch { /* none */ }
  const pick = rooms.find((r) => r.id === last) || rooms.find((r) => r.default) || rooms[0];
  closeModal();
  document.documentElement.classList.add('mv-full');
  S.where = what; S.rooms = rooms;
  S.page.insertAdjacentHTML('beforeend', whereHtml({ title: what.title }, rooms, pick.id));
  fitAll(S.page);
}
async function playIn(roomId) {
  const w = S.where; const room = (S.rooms || []).find((r) => r.id === roomId);
  if (!w || !room || S.sending) return;
  S.sending = true;
  const ok = await sendToRoom({
    room,
    onState: ({ state, text }) => { if (S && S.page.querySelector('.mv-room')) paintRoomIn(S.page, room.id, state, text); },
    post: async () => {
      if (w.shuffle) {
        const r = await fetch(`${API}/shuffle`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rk: w.rk, room: room.id }) });
        return r.json().catch(() => ({}));
      }
      let offset = 0;
      try { const rs = await getJ(`${API}/resume/${w.rk}`); if (rs.resume && rs.offset > 0) offset = rs.offset; } catch { /* from the start */ }
      const r = await fetch(`${API}/play`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rk: w.rk, room: room.id, offset }) });
      return r.json().catch(() => ({}));
    },
  });
  if (S) S.sending = false;
  if (ok) {
    try { localStorage.setItem(LS_ROOM, room.id); } catch { /* fine */ }
    setTimeout(() => { if (S && !S.sending && S.page.querySelector('[data-modal]')) closeModal(); }, 1800);
  }
}
function episodeWhat(epRk) {
  const sh = S.cur; const sea = sh && seasons.get(`${sh.rk}:${S.season}`);
  const e = sea && (sea.episodes || []).find((x) => x.rk === epRk);
  return { rk: epRk, title: sh ? `${sh.title}${e ? ` · S${S.season} · E${e.n}` : ''}` : 'Episode' };
}

async function onClick(e) {
  if (S && e.target.matches('.pk-wrap')) { e.target.remove(); return; } // a tap outside the sort menu closes it
  const t = e.target.closest('button, [data-show]');
  if (!t || !S) return;
  try {
    if (t.matches('[data-close]') || e.target.matches('[data-modal]')) return S.sending ? undefined : closeModal();
    if (t.matches('[data-room]')) return playIn(t.dataset.room);
    if (t.matches('[data-back]')) return goBack();
    // v2.9.244: the shared search (movies.js), on TV Shows; Back returns to this landing
    if (t.matches('[data-search]')) {
      const main = S.main; const exit = S.exit; unmountTv();
      const m = await import('./movies.js');
      return m.mountMovies(main, { view: 'search', scope: 'tv', exit: () => { m.unmountMovies(); return mountTv(main, { exit }); } });
    }
    if (t.matches('[data-sortmenu]')) { if (S.br) openSortMenuIn(S.page, t, SORTS, S.br.sort); return; }
    if (t.matches('[data-sort]')) { const p = S.page.querySelector('[data-popwrap]'); if (p) p.remove(); if (S.br && S.br.sort !== t.dataset.sort) return showBrowse(t.dataset.sort); return; }
    if (t.matches('[data-all]')) return go(() => showBrowse(t.dataset.all === 'added' ? 'added' : 'title'));
    if (t.matches('[data-season]')) return loadSeason(Number(t.dataset.season));
    if (t.matches('[data-epplay]')) return openWhere(episodeWhat(t.dataset.epplay));
    if (t.matches('[data-playnext]')) { if (S.nextEp) return openWhere({ rk: S.nextEp.rk, title: S.nextEp.title }); return toast('Pick an episode below'); }
    if (t.matches('[data-shuffle]')) return S.cur ? openWhere({ rk: S.cur.rk, title: `${S.cur.title} · Shuffle`, shuffle: true }) : undefined;
    if (t.matches('[data-playshow]')) { const rk = t.dataset.playshow; await go(() => showShow(rk)); if (S.nextEp) return openWhere({ rk: S.nextEp.rk, title: S.nextEp.title }); return; }
    if (t.matches('[data-find]')) return findShow(t.dataset.find);
    if (t.matches('[data-show]')) return go(() => showShow(t.dataset.show, { ep: t.dataset.ep || '' }));
  } catch (err) { console.error(err); toast("Couldn't open that show", 'err'); }
}

// main: the shell's .cp-main. opts.view: 'landing' (default), 'show' (opts.rk, opts.ep) or 'browse' (opts.sort); opts.exit: Back from
// the first page calls it (the Media hub passes itself).
export async function mountTv(main, opts = {}) {
  main.innerHTML = '<div class="mv-root shw-root"><div class="mv-land"></div><div class="mv-scroll"></div></div>';
  S = { main, page: main.querySelector('.mv-scroll'), land: main.querySelector('.mv-land'), landSig: '', hero: null, view: '', cur: null, stack: [], toastT: 0, exit: typeof opts.exit === 'function' ? opts.exit : null };
  document.documentElement.classList.add('mv-open');
  document.documentElement.classList.remove('mv-full');
  const rootEl = main.querySelector('.mv-root');
  wirePictures(rootEl);
  rootEl.addEventListener('click', onClick);
  rootEl.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('[data-show], [data-playshow]'); if (!t) return;
    const d = deckFor(t.dataset.show || t.dataset.playshow); const m = d && /^S(\d+)/.exec(d.code || '');
    warmShow(t.dataset.show || t.dataset.playshow, m ? Number(m[1]) : 0);
  }, { passive: true });
  let qT = 0;
  rootEl.addEventListener('input', (e) => { if (!e.target.matches('[data-q]')) return; S.q = e.target.value; clearTimeout(qT); const v = e.target.value; qT = setTimeout(() => runSearch(v), 250); });
  if (!HOME) prefetchTv();
  try {
    if (opts.view === 'show' && opts.rk) { if (!HOME) await fetchHome().catch(() => null); await showShow(String(opts.rk), { ep: opts.ep || '' }); return; }
    if (opts.view === 'browse') { await showBrowse(opts.sort || 'title'); return; }
  } catch (err) { console.error(err); }
  await showLanding();
}
export function unmountTv() { if (S && S.hero) S.hero.stop(); S = null; document.documentElement.classList.remove('mv-open', 'mv-full'); }
