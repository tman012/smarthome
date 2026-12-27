// v2.9.259: two pages from Luma on the More hub, read-only.
// Watchlist: the movies on Luma's watchlist and the TV premieres coming up (shows Luma follows whose series or a new season starts
// within the year), five posters across with the date under each; a tap opens the title's details (movies.js).
// Activity: what Luma is downloading now (progress, speed, time left) and the last 30 finished downloads.
// v2.9.261: What you're missing, the full list (below).
// Data: /api/luma/watchlist/all, /api/luma/activity and /api/luma/missing (lib/luma.js).
import { esc } from './util.js';
import { ic } from './movies.js';

const API = '/api/luma';
let S = null; // { main, kind, tab, exit, timer }

async function getJ(path) {
  const r = await fetch(`${API}${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
const DAY = 864e5;
const fmtDate = (iso) => { const d = new Date(`${iso}T12:00:00`); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
const isFuture = (iso) => !!iso && new Date(`${iso}T23:59:59`).getTime() > Date.now();
function ago(t) {
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
const gb = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.round(b / 1048576)} MB`);
const speed = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB/s` : `${Math.round(b / 1024)} KB/s`);

function shell(title, tools, body) {
  return `<div class="lp-page"><header class="lp-head"><div class="lp-head-l">${S.exit ? `<button type="button" class="mv-round" data-lp-back aria-label="Back">${ic('back')}</button>` : ''}<h1>${esc(title)}</h1></div>${tools}</header>
    <div class="lp-body" data-lp-body>${body}</div></div>`;
}
const skelGrid = () => `<div class="lp-grid">${'<i class="lp-skel"></i>'.repeat(10)}</div>`;

// ---------- Watchlist ----------
function wlCard(x, kind) {
  const line = kind === 'movie'
    ? (x.release ? (isFuture(x.release) ? `Out ${fmtDate(x.release)}` : `Out now`) : 'No release date yet')
    : `${x.season > 1 ? `Season ${x.season}, ` : 'New series, '}${fmtDate(x.airDate)}`;
  const img = x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy" decoding="async" draggable="false">` : '';
  return `<button type="button" class="lp-card" ${x.tmdb ? `data-tm="${kind === 'movie' ? 'movie' : 'show'}:${x.tmdb}"` : 'disabled'}><span class="lp-poster"><span class="lp-ph">${esc(x.title)}</span>${img}</span>`
    + `<span class="lp-cap"><b>${esc(x.title)}</b><small>${esc(line)}</small></span></button>`;
}
function wlBody(d) {
  if (d === undefined) return skelGrid();
  if (!d) return '<p class="lp-none">Luma isn’t answering right now. Try again in a moment.</p>';
  if (S.tab === 'movies') {
    // coming out soonest first; ones already out after them, newest first; no date last
    const up = d.movies.filter((x) => isFuture(x.release)).sort((a, b) => (a.release < b.release ? -1 : 1));
    const out = d.movies.filter((x) => x.release && !isFuture(x.release)).sort((a, b) => (a.release > b.release ? -1 : 1));
    const none = d.movies.filter((x) => !x.release);
    const list = [...up, ...out, ...none];
    return list.length ? `<div class="lp-grid">${list.map((x) => wlCard(x, 'movie')).join('')}</div>` : '<p class="lp-none">No movies on the watchlist. Add one from a movie’s page with + Watchlist.</p>';
  }
  return d.tv.length ? `<div class="lp-grid">${d.tv.map((x) => wlCard(x, 'show')).join('')}</div>` : '<p class="lp-none">No premieres coming up for the shows Luma follows.</p>';
}
function wlTools(d) {
  const n = (k) => (d ? ` <em>${(k === 'movies' ? d.movies : d.tv).length}</em>` : '');
  return `<nav class="lp-seg" role="tablist">${[['movies', 'Movies'], ['tv', 'TV premieres']].map(([k, l]) => `<button type="button" role="tab" data-lp-tab="${k}" aria-selected="${S.tab === k}"${S.tab === k ? ' class="on"' : ''}>${l}${n(k)}</button>`).join('')}</nav>`;
}
let WL = null; // { d, at }
async function paintWatchlist() {
  const d = WL ? WL.d : undefined;
  S.main.innerHTML = shell('Watchlist', wlTools(d), wlBody(d));
  if (WL && Date.now() - WL.at < 60e3) return;
  let nd = null;
  try { nd = await getJ('/watchlist/all'); } catch { nd = WL ? WL.d : null; }
  if (nd) WL = { d: nd, at: Date.now() };
  if (!S || S.kind !== 'watchlist') return;
  const body = S.main.querySelector('[data-lp-body]'); const top = body ? body.scrollTop : 0;
  S.main.innerHTML = shell('Watchlist', wlTools(nd), wlBody(nd));
  const nb = S.main.querySelector('[data-lp-body]'); if (nb) nb.scrollTop = top;
}

// ---------- Activity ----------
function actRow(x, live) {
  const img = x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy" decoding="async" draggable="false">` : '';
  const name = `${x.title}${x.year ? ` (${x.year})` : ''}`;
  if (live) {
    const pct = Math.round(x.progress * 100);
    const state = x.status === 'stalled' ? 'Stalled' : x.status === 'copying' ? 'Copying to the library' : x.status === 'importing' ? 'Adding to the library' : `${speed(x.speed)}${x.eta ? `, ${x.eta} left` : ''}`;
    return `<div class="lp-row live"><span class="lp-thumb">${img}</span><span class="lp-rt"><b>${esc(name)}</b><span class="lp-bar"><i style="transform:scaleX(${(pct / 100).toFixed(3)})"></i></span>`
      + `<small>${pct}% of ${gb(x.size)}<span>${esc(state)}</span></small></span></div>`;
  }
  const ep = x.kind === 'show' && x.season != null ? `Season ${x.season}${x.episode != null ? `, episode ${x.episode}` : ''}${x.episodeTitle ? `: ${x.episodeTitle}` : ''}` : '';
  const sub = [ep, x.origin && !/^(manual|other)$/i.test(x.origin) ? `Added by ${x.origin}` : ''].filter(Boolean).join('. ');
  return `<div class="lp-row${x.ok ? '' : ' failed'}"><span class="lp-thumb">${img}</span><span class="lp-rt"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${x.ok ? '' : '<small class="lp-bad">Didn’t finish</small>'}</span><em>${esc(ago(x.at))}</em></div>`;
}
function actBody(d) {
  if (d === undefined) return `<div class="lp-group">${'<i class="lp-skel r"></i>'.repeat(5)}</div>`;
  if (!d) return '<p class="lp-none">Luma isn’t answering right now. Try again in a moment.</p>';
  const live = d.active.length ? `<h2 class="lp-h2">Downloading</h2><div class="lp-group">${d.active.map((x) => actRow(x, true)).join('')}</div>` : '<p class="lp-quiet">Nothing is downloading right now.</p>';
  const done = d.recent.length ? `<h2 class="lp-h2">Recently downloaded</h2><div class="lp-group">${d.recent.map((x) => actRow(x, false)).join('')}</div>` : '';
  return live + done;
}
async function paintActivity(first) {
  let d;
  if (first) S.main.innerHTML = shell('Activity', '', actBody(undefined));
  try { d = await getJ('/activity'); } catch { d = null; }
  if (!S || S.kind !== 'activity') return;
  const body = S.main.querySelector('[data-lp-body]'); const top = body ? body.scrollTop : 0;
  if (body) body.innerHTML = actBody(d);
  if (body) body.scrollTop = top;
  // while something downloads, the progress moves every 5 seconds; otherwise a look every 30
  clearTimeout(S.timer);
  S.timer = setTimeout(() => paintActivity(false), d && d.active.length ? 5000 : 30000);
}

// ---------- What you're missing (v2.9.261): every well-rated movie the library doesn't have ----------
// Luma's quality pool (v379) with the rules picked here: how well rated, genre, decade and sort. 60 posters at a time; more
// load as the list nears the bottom. A tap opens the movie's page (+ Watchlist, Sources).
// v2.9.262: IMDb's ratings and votes (Luma builds the list from IMDb)
// v2.9.262: the list's own rules are set in Luma (Settings > Automation > Missing movies list); the stricter levels only show when
// they are stricter than that, and the language filter only when Luma's list has English and something else.
const STRICT = [['great', 7.0, 25000], ['best', 7.5, 100000], ['top', 8.0, 200000]];
const votesTxt = (n) => `${Number(n).toLocaleString('en-US')}+ votes`;
const rTxt = (r) => (Number.isInteger(r) ? String(r) : r.toFixed(1));
function levels(d) {
  const r = (d && d.rules) || { minRating: 6.5, minVotes: 25000, languages: ['en'] };
  return [['list', `IMDb ${rTxt(r.minRating)} and up`, `with ${votesTxt(r.minVotes)}`],
    ...STRICT.filter(([, mr, mv]) => mr >= r.minRating && mv >= r.minVotes && (mr > r.minRating || mv > r.minVotes))
      .map(([k, mr, mv]) => [k, `IMDb ${rTxt(mr)} and up`, `with ${votesTxt(mv)}`])];
}
const langsOn = (d) => !!(d && d.rules && d.rules.languages.length > 1 && d.rules.languages.includes('en'));
const LANGS = [['any', 'All languages'], ['en', 'English'], ['foreign', 'Other languages']];
const MSORTS = [['rating', 'Highest rated'], ['votes', 'Most voted'], ['popular', 'Popular now'], ['year', 'Newest']];
const DECADES = ['2020', '2010', '2000', '1990', '1980', '1970'];
let WYM = { level: 'list', sort: 'rating', genre: '', decade: '', language: 'any' }; // the picks survive leaving and coming back
function mCard(x) {
  const img = x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy" decoding="async" draggable="false">` : '';
  return `<button type="button" class="lp-card" data-tm="movie:${x.tmdb}"><span class="lp-poster"><span class="lp-ph">${esc(x.title)}</span>${img}</span>`
    + `<span class="lp-cap"><b>${esc(x.title)}</b><small>${x.year || ''}${x.year ? '<i class="lp-sep"></i>' : ''}<span class="lp-imdb">IMDb</span> ${x.rating.toFixed(1)}</small></span></button>`;
}
function wymTools(d) {
  const lv = levels(d);
  const lvl = lv.find(([k]) => k === WYM.level) || lv[0];
  const g = WYM.genre && d && (d.genres.find((x) => String(x.id) === WYM.genre) || {}).name;
  const btn = (menu, label, on) => `<button type="button" class="mv-sortbtn lp-fbtn${on ? ' on' : ''}" data-lp-menu="${menu}" aria-haspopup="menu"><span>${esc(label)}</span>${ic('down')}</button>`;
  return `<div class="mv-btools lp-tools">${btn('sort', (MSORTS.find(([k]) => k === WYM.sort) || MSORTS[0])[1])}${btn('level', lvl[1])}${btn('genre', g || 'All genres', !!WYM.genre)}${btn('decade', WYM.decade ? `${WYM.decade}s` : 'Any year', !!WYM.decade)}${langsOn(d) ? btn('language', (LANGS.find(([k]) => k === WYM.language) || LANGS[0])[1], WYM.language !== 'any') : ''}`
    + `<span class="mv-bcount" data-bcount>${d ? `${d.total.toLocaleString('en-US')} ${d.total === 1 ? 'movie' : 'movies'}` : ''}</span></div>`;
}
function wymBody(d) {
  if (d === undefined) return skelGrid();
  if (!d) return '<p class="lp-none">Luma isn’t answering right now. Try again in a moment.</p>';
  if (d.building) return '<p class="lp-none">Luma is gathering the list for the first time. It takes a few minutes; come back shortly.</p>';
  if (!d.items.length) return '<p class="lp-none">Nothing missing with these picks. Try a lower rating, or any genre or year.</p>';
  return `<div class="lp-grid" data-lp-grid>${d.items.map(mCard).join('')}</div>${d.items.length < d.total ? '<i class="lp-more" data-lp-more></i>' : ''}`;
}
const wymQuery = (offset) => `/missing?level=${WYM.level}&sort=${WYM.sort}&language=${S && S.wym && !langsOn(S.wym) ? 'any' : WYM.language}${WYM.genre ? `&genre=${WYM.genre}` : ''}${WYM.decade ? `&decade=${WYM.decade}` : ''}&offset=${offset}&limit=60`;
async function paintMissing(keepScroll) {
  const seq = (S.seq = (S.seq || 0) + 1);
  const prev = S.wym;
  const top = keepScroll ? ((S.main.querySelector('[data-lp-body]') || {}).scrollTop || 0) : 0;
  if (!keepScroll) S.main.innerHTML = shell("What you're missing", '', wymTools(prev) + wymBody(undefined));
  let d; try { d = await getJ(wymQuery(0)); } catch { d = null; }
  if (!S || S.kind !== 'missing' || seq !== S.seq) return;
  S.wym = d;
  S.main.innerHTML = shell("What you're missing", '', wymTools(d) + wymBody(d));
  const body = S.main.querySelector('[data-lp-body]');
  if (body) { body.scrollTop = top; body.addEventListener('scroll', onMissingScroll, { passive: true }); }
  if (d && d.building) { clearTimeout(S.timer); S.timer = setTimeout(() => paintMissing(true), 30000); }
}
async function loadMoreMissing() {
  const d = S && S.wym; if (!d || S.loading || d.items.length >= d.total) return;
  S.loading = true; const seq = S.seq;
  let n; try { n = await getJ(wymQuery(d.items.length)); } catch { n = null; }
  if (!S) return;
  S.loading = false;
  if (!n || seq !== S.seq) return;
  d.items.push(...n.items);
  const grid = S.main.querySelector('[data-lp-grid]');
  if (grid) grid.insertAdjacentHTML('beforeend', n.items.map(mCard).join(''));
  if (d.items.length >= d.total || !n.items.length) { const m = S.main.querySelector('[data-lp-more]'); if (m) m.remove(); }
}
function onMissingScroll(e) {
  const b = e.currentTarget;
  if (b.scrollTop + b.clientHeight > b.scrollHeight - b.clientHeight * 1.2) loadMoreMissing();
}
function openMenu(btn, menu) {
  const page = S.main.querySelector('.lp-page'); if (!page) return;
  const old = page.querySelector('[data-popwrap]'); if (old) old.remove();
  const d = S.wym;
  const opts = menu === 'sort' ? MSORTS.map(([k, l]) => [k, l, ''])
    : menu === 'level' ? levels(d)
      : menu === 'genre' ? [['', 'All genres', ''], ...((d && d.genres) || []).map((x) => [String(x.id), x.name, ''])]
        : menu === 'language' ? LANGS.map(([k, l]) => [k, l, ''])
          : [['', 'Any year', ''], ...DECADES.map((y) => [y, `${y}s`, ''])];
  const cur = WYM[menu];
  const rows = opts.map(([k, l, sub]) => `<button type="button" class="pk-row${k === cur ? ' on' : ''}" data-lp-pick="${menu}:${k}" role="menuitemradio" aria-checked="${k === cur}"><span>${esc(l)}${sub ? `<small>${esc(sub)}</small>` : ''}</span>${k === cur ? `<i class="pk-check">${ic('check')}</i>` : ''}</button>`).join('');
  const r = btn.getBoundingClientRect(); const o = page.getBoundingClientRect();
  page.insertAdjacentHTML('beforeend', `<div class="pk-wrap" data-popwrap><div class="pk-menu pk-sortm lp-menu" role="menu" style="top:${Math.round(r.bottom - o.top + 12)}px;left:${Math.round(r.left - o.left)}px"><div class="pk-list">${rows}</div></div></div>`);
}

// ---------- mount ----------
async function onClick(e) {
  if (!S) return;
  if (e.target.matches && e.target.matches('.pk-wrap')) { e.target.remove(); return; }
  const t = e.target.closest('button'); if (!t) return;
  if (t.matches('[data-lp-back]')) { const ex = S.exit; unmountLumaPage(); if (ex) ex(); return; }
  if (t.matches('[data-lp-tab]')) { S.tab = t.dataset.lpTab; paintWatchlist(); return; }
  if (t.matches('[data-lp-menu]')) { openMenu(t, t.dataset.lpMenu); return; }
  if (t.matches('[data-lp-pick]')) {
    const [menu, val] = t.dataset.lpPick.split(':');
    const w = S.main.querySelector('[data-popwrap]'); if (w) w.remove();
    if (WYM[menu] !== val) { WYM = { ...WYM, [menu]: val }; paintMissing(false); }
    return;
  }
  if (t.matches('[data-tm]')) {
    const [kind, id] = t.dataset.tm.split(':');
    const { main, exit, tab, kind: page } = S; const top = (main.querySelector('[data-lp-body]') || {}).scrollTop || 0;
    unmountLumaPage();
    const m = await import('./movies.js');
    m.mountMovies(main, { view: 'tm', tm: { kind, id }, exit: () => { m.unmountMovies(); mountLumaPage(main, page, { exit, tab, top }); } });
  }
}
export function mountLumaPage(main, kind, opts = {}) {
  unmountLumaPage();
  S = { main, kind, tab: opts.tab || 'movies', exit: typeof opts.exit === 'function' ? opts.exit : null, timer: 0 };
  main.addEventListener('click', onClick);
  S.onClick = onClick;
  const restore = () => { if (opts.top) { const b = main.querySelector('[data-lp-body]'); if (b) b.scrollTop = opts.top; } };
  if (kind === 'watchlist') paintWatchlist().then(restore);
  else if (kind === 'missing') paintMissing(false).then(restore);
  else paintActivity(true);
}
export function unmountLumaPage() {
  if (!S) return;
  clearTimeout(S.timer);
  S.main.removeEventListener('click', S.onClick);
  S = null;
}
