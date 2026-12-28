// v2.9.270: getting media from the phone app, through Luma: Sources (season, full season or episode, resolution, type, then the
// releases with a recommended one first), Add a show (what to monitor, quality, library) and a movie's quality (Upgrade, or Add to
// Watchlist). Luma does the searching, choosing and downloading; a release's link never reaches the browser, a grab names { sid, id }.
import { esc } from '../util.js';
import { IC } from './icons.js';

const API = '/api/luma';

export async function getJ(url) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (r.status === 401) { location.replace('/pin.html?next=/mobile'); return null; }
  return r.ok ? r.json() : null;
}

export async function postJ(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'same-origin', cache: 'no-store' });
  if (r.status === 401) { location.replace('/pin.html?next=/mobile'); return null; }
  return r.json().catch(() => null);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const row = (attr, label, sub = '', side = '') => `<button type="button" class="gm-row" ${attr}><span class="gm-row-tx"><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${side ? `<span class="gm-n">${esc(side)}</span>` : ''}${IC.chev(17)}</button>`;

// ---------- Sources ----------
const TYPES = ['REMUX', 'BLURAY', 'WEB-DL', 'Other'];
const typeLabel = (t) => ({ REMUX: 'Remux', BLURAY: 'Blu-ray' }[t] || t);
const resLabel = (r) => (r === '2160p' ? '4K' : r === 'Unknown' ? 'Other' : r);
const fileSize = (b) => (b > 0 ? `${(b / 1073741824).toFixed(1)} GB` : '');
const SCOPE = { season: 'Full season', multi: 'Several episodes' };
const scopeOf = (x) => (x.ep == null ? 'season' : String(x.ep));
const scopeLabel = (k) => SCOPE[k] || `Episode ${k}`;

// The pick Luma's own Sources recommends: IPTorrents first; below 4K, a plain 720p/1080p WEB-DL or Blu-ray over x265; then seeders.
const isIpt = (x) => /(^|[^A-Z0-9])(IPT|IPTORRENTS)($|[^A-Z0-9])/i.test(x.indexer || '');
const isX265 = (x) => /x\.?\s?265|h\.?\s?265|hevc/i.test(x.title);
const isPlain = (x) => (x.res === '720p' || x.res === '1080p') && x.type !== 'REMUX' && !isX265(x)
  && (x.type === 'WEB-DL' || x.type === 'BLURAY' || /\bWEB[ -]?RIP\b/i.test(x.title));
const better = (a, b) => (Number(isIpt(b)) - Number(isIpt(a)))
  || (a.res !== '2160p' && b.res !== '2160p' ? (Number(isPlain(b)) - Number(isPlain(a))) || (Number(isX265(a)) - Number(isX265(b))) : 0)
  || (b.seeders - a.seeders);
const recommended = (list) => list.filter((x) => x.grab && !x.rejected && x.seeders > 0).sort(better)[0] || null;

const STEPS = {
  scope: { title: 'Full season or episode', key: scopeOf, label: scopeLabel, order: (a, b) => (SCOPE[b] ? 1 : 0) - (SCOPE[a] ? 1 : 0) || (a === 'season' ? -1 : b === 'season' ? 1 : a - b) },
  res: { title: 'Resolution', key: (x) => x.res, label: resLabel, order: (a, b) => (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0) },
  type: { title: 'Type', key: (x) => x.type, label: typeLabel, order: (a, b) => TYPES.indexOf(a) - TYPES.indexOf(b) },
};
const ORDER = ['scope', 'res', 'type'];

// type 'tv': season is where it opens (null: ask first); ownedSeasons marks the ones already in the library.
export async function openSourcesSheet({ tmdb, title, year, type = 'movie', season = null, ownedSeasons = null, ctx }) {
  const tv = type === 'tv';
  const sheet = ctx.openSheet({ title: 'Sources', stack: true, plain: true, html: '' });
  const { body } = sheet;
  let seasons = [];
  let list = [];
  let down = [];
  let resting = []; // trackers Luma is keeping under their search limit
  let sid = '';
  let search = 0; // the newest search: an older answer is dropped
  let picked = {}; // step -> value
  let sort = 'seeders';
  let open = null; // the release showing its Download button
  let sent = new Set();
  const alive = () => body.isConnected;

  const matching = (upTo) => list.filter((x) => ORDER.slice(0, upTo).every((k) => picked[k] == null || STEPS[k].key(x) === picked[k]));
  const options = (i) => {
    const s = STEPS[ORDER[i]];
    const m = new Map();
    for (const x of matching(i)) m.set(s.key(x), (m.get(s.key(x)) || 0) + 1);
    return [...m.entries()].sort((a, b) => s.order(a[0], b[0]));
  };
  // the first step still to be chosen; a step with one option chooses itself
  const settle = () => {
    for (let i = 0; i < ORDER.length; i++) {
      if (picked[ORDER[i]] != null) continue;
      const o = options(i);
      if (o.length > 1) return i;
      if (o.length) picked[ORDER[i]] = o[0][0];
    }
    return ORDER.length;
  };
  // the step Back returns to: the last one chosen that had a choice (-1: the seasons, null: none)
  const backTo = (at) => {
    for (let i = at - 1; i >= 0; i--) if (options(i).length > 1) return i;
    return seasons.length > 1 ? -1 : null;
  };
  // the releases open on the recommended one, ready to download
  const openBest = () => { const r = settle() === ORDER.length ? recommended(matching(ORDER.length)) : null; open = r ? r.id : null; };
  const top = (back, label) => (back == null && !label ? '' : `<div class="gm-top">${back == null ? '<span class="gm-back"></span>' : `<button type="button" class="gm-back" data-gm-back="${back}" aria-label="Back">${IC.back(19)}</button>`}<span class="gm-crumb">${esc(label)}</span></div>`);
  const trail = (upTo) => [tv && season != null ? `Season ${season}` : '', ...ORDER.slice(0, upTo).map((k) => (picked[k] == null || (!tv && k === 'scope') ? '' : STEPS[k].label(picked[k])))].filter(Boolean).join(' · ');
  const missed = () => {
    const off = down.filter((n) => !resting.includes(n));
    return `${resting.length ? `<p class="gm-note">${esc(resting.join(' and '))} reached ${resting.length > 1 ? 'their' : 'its'} search limit. Try again in a few minutes.</p>` : ''}${off.length ? `<p class="gm-note">Not searched: ${esc(off.join(', '))}</p>` : ''}`;
  };

  const release = (x, rec) => {
    const facts = [fileSize(x.size), plural(x.seeders, 'seeder'), x.indexer, x.age == null ? '' : x.age < 1 ? 'Today' : `${x.age}d old`].filter(Boolean).join(' · ');
    const on = open === x.id;
    return `<div class="gm-rel${rec ? ' rec' : ''}${on ? ' on' : ''}">
      <button type="button" class="gm-rel-t" data-gm-rel="${x.id}" aria-expanded="${on}">${rec ? '<i class="gm-tag">Recommended</i>' : ''}<b>${esc(x.title)}</b><small>${esc(facts)}</small></button>
      ${on ? `${x.rejected ? '<p class="gm-note">Luma’s rules would skip this one.</p>' : ''}${x.grab
    ? `<button type="button" class="m-act-btn pri" data-grab="${x.id}"${sent.has(x.id) ? ' disabled' : ''}>${sent.has(x.id) ? 'Sent' : `${IC.activity(16)}Download`}</button>`
    : '<p class="gm-note">This tracker gave no download link.</p>'}` : ''}
    </div>`;
  };

  const paintSeasons = () => {
    body.innerHTML = `<h4 class="gm-h">Which season?</h4><div class="gm-list">${seasons.map((s) => row(`data-gm-season="${s.n}"`, s.title,
      [s.count ? plural(s.count, 'episode') : '', ownedSeasons ? (ownedSeasons.has(s.n) ? '' : 'Not in your library') : ''].filter(Boolean).join(' · '))).join('')}</div>`;
    body.scrollTop = 0;
  };

  const paint = (keepScroll = false) => {
    const at = settle();
    const y = body.scrollTop;
    if (!list.length) {
      body.innerHTML = `${top(backTo(0), trail(0))}<div class="m-empty">No download sources found right now.</div>${missed()}`;
    } else if (at < ORDER.length) {
      const s = STEPS[ORDER[at]];
      body.innerHTML = `${top(backTo(at), trail(at))}<h4 class="gm-h">${s.title}</h4><div class="gm-list">${options(at).map(([k, n]) => row(`data-gm-pick="${esc(k)}"`, s.label(k), '', plural(n, 'source'))).join('')}</div>${missed()}`;
    } else {
      const all = matching(ORDER.length);
      const rec = recommended(all);
      const rest = all.filter((x) => x !== rec).sort((a, b) => (sort === 'date' ? (a.age ?? 1e9) - (b.age ?? 1e9) : 0) || b.seeders - a.seeders);
      body.innerHTML = `${top(backTo(ORDER.length), trail(ORDER.length))}
        ${rec ? release(rec, true) : ''}
        ${rest.length ? `<div class="gm-sort"><span>${rec ? `${rest.length} more` : plural(rest.length, 'source')}</span>${[['seeders', 'Seeders'], ['date', 'Newest']].map(([k, l]) => `<button type="button" class="m-chip${sort === k ? ' on' : ''}" data-gm-sort="${k}">${l}</button>`).join('')}</div>
        <div class="gm-list">${rest.map((x) => release(x, false)).join('')}</div>` : ''}${missed()}`;
    }
    body.scrollTop = keepScroll ? y : 0;
  };

  const run = async () => {
    const mine = ++search;
    list = []; down = []; resting = []; picked = {}; open = null; sent = new Set();
    body.innerHTML = `${top(tv && seasons.length > 1 ? -1 : null, trail(0))}<div class="gm-wait"><div class="lpb-spin lg"></div><p>Searching your trackers…</p></div>`;
    const qs = new URLSearchParams({ tmdb: String(tmdb || ''), title: title || '' });
    if (tv) { qs.set('type', 'tv'); qs.set('season', String(season)); qs.set('episodes', '1'); } else if (year) qs.set('year', String(year));
    const d = await getJ(`${API}/sources?${qs}`).catch(() => null);
    if (mine !== search || !alive()) return;
    if (!d || !Array.isArray(d.releases)) {
      body.innerHTML = `${top(tv && seasons.length > 1 ? -1 : null, trail(0))}<div class="m-empty">Luma couldn’t search its trackers. Try again in a moment.</div><div class="gm-foot"><button type="button" class="m-act-btn" data-gm-retry>Try Again</button></div>`;
      return;
    }
    list = d.releases;
    down = Array.isArray(d.down) ? d.down : [];
    resting = Array.isArray(d.resting) ? d.resting : [];
    sid = d.sid;
    openBest();
    paint();
  };

  body.addEventListener('click', async (e) => {
    const hit = (a) => e.target.closest(`[data-${a}]`);
    let b;
    if ((b = hit('gm-season'))) { ctx.haptic(6); season = Number(b.dataset.gmSeason); run(); return; }
    if ((b = hit('gm-back'))) {
      ctx.haptic(6);
      const i = Number(b.dataset.gmBack);
      if (i < 0) { search++; paintSeasons(); return; }
      ORDER.slice(i).forEach((k) => { delete picked[k]; });
      open = null;
      paint();
      return;
    }
    if ((b = hit('gm-pick'))) {
      ctx.haptic(6);
      picked[ORDER[settle()]] = b.dataset.gmPick;
      openBest();
      paint();
      return;
    }
    if ((b = hit('gm-sort'))) { ctx.haptic(6); sort = b.dataset.gmSort; paint(true); return; }
    if ((b = hit('gm-rel'))) { const id = Number(b.dataset.gmRel); open = open === id ? null : id; paint(true); return; }
    if (hit('gm-retry')) { ctx.haptic(6); run(); return; }
    b = hit('grab');
    if (!b || b.disabled) return;
    ctx.haptic(10);
    const id = Number(b.dataset.grab);
    const from = sid;
    b.disabled = true;
    b.textContent = 'Sending…';
    const r = await postJ(`${API}/grab`, { sid: from, id }).catch(() => null);
    if (r && r.ok) {
      ctx.toast(r.already ? 'Already downloading' : 'Download started');
      if (from === sid) sent.add(id);
      if (alive() && b.isConnected) b.textContent = 'Sent';
    } else {
      if (b.isConnected) { b.disabled = false; b.innerHTML = `${IC.activity(16)}Download`; }
      ctx.toast((r && r.error) || 'Luma couldn’t start that download');
    }
  });

  if (!tv) { run(); return; }
  body.innerHTML = '<div class="gm-wait"><div class="lpb-spin lg"></div></div>';
  seasons = await loadSeasons(tmdb);
  if (!alive()) return;
  if (season == null && seasons.length === 1) season = seasons[0].n;
  if (season == null && !seasons.length) { body.innerHTML = '<div class="m-empty">Luma couldn’t list this show’s seasons. Try again in a moment.</div>'; return; }
  if (season == null) paintSeasons(); else run();
}

async function loadSeasons(tmdb) {
  const d = await getJ(`${API}/tvseasons/${encodeURIComponent(tmdb)}`).catch(() => null);
  return ((d && d.seasons) || []).filter((s) => s.n > 0);
}

// ---------- A movie's quality: Upgrade for one in the library, Add to Watchlist for any other ----------
export async function openQualitySheet({ movie, owned, onDone, ctx }) {
  const sheet = ctx.openSheet({ title: owned ? 'Upgrade Quality' : 'Select Quality', stack: true, html: '<div class="gm-wait"><div class="lpb-spin lg"></div></div>' });
  const { body } = sheet;
  const load = async () => {
    const d = await getJ(`${API}/watchlist/profiles`).catch(() => null);
    if (!body.isConnected) return;
    const list = (d && d.profiles) || [];
    body.innerHTML = list.length
      ? `<p class="gm-note l">${owned ? `Luma looks for a better copy of ${esc(movie.title)} in the quality you pick.` : `Luma downloads ${esc(movie.title)} when it finds the quality you pick.`}</p>
        <div class="gm-list">${list.map((p) => row(`data-gm-q="${p.id}"`, p.name)).join('')}</div>`
      : '<div class="m-empty">Luma couldn’t list its quality profiles.</div><div class="gm-foot"><button type="button" class="m-act-btn" data-gm-retry>Try Again</button></div>';
  };
  let busy = false;
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-gm-retry]')) { ctx.haptic(6); load(); return; }
    const b = e.target.closest('[data-gm-q]');
    if (!b || busy) return;
    busy = true;
    ctx.haptic(8);
    b.classList.add('busy');
    const r = await postJ(`${API}/watchlist`, { tmdb: movie.tmdb, title: movie.title, year: movie.year, profile: Number(b.dataset.gmQ) }).catch(() => null);
    busy = false;
    if (r && r.ok) {
      ctx.toast(owned ? 'Luma will look for a better copy' : 'Added to Watchlist');
      if (body.isConnected) ctx.closeSheet();
      onDone();
    } else {
      b.classList.remove('busy');
      ctx.toast((r && r.error) || 'Couldn’t add to Watchlist');
    }
  });
  load();
}

// ---------- Add a show to Luma's TV ----------
const MONITORS = [['all', 'Entire series', 'Every season, aired and coming'], ['future', 'Future episodes', 'Only episodes that haven’t aired yet'],
  ['first_season', 'First season', 'Season 1 only'], ['last_season', 'Latest season', 'The newest season only'], ['pick', 'Choose seasons', 'Only the ones you tap']];
export const monitorLabel = (s) => { const m = MONITORS.find((x) => x[0] === (s && s.monitor)); return m ? `Getting: ${m[1].toLowerCase()}` : ''; };

export async function openAddShowSheet({ show, onDone, ctx }) {
  const sheet = ctx.openSheet({ title: 'Add to Watchlist', stack: true, html: '<div class="gm-wait"><div class="lpb-spin lg"></div></div>' });
  const { body } = sheet;
  let opts = null;
  let seasons = [];
  let busy = false;
  const pick = { monitor: 'all', seasons: new Set(), profile: null, library: null };
  const ready = () => !busy && (pick.monitor !== 'pick' || pick.seasons.size > 0) && (opts.libraries.length < 2 || pick.library);
  const chips = (attr, items) => `<div class="gm-chips">${items.map(([v, l, on]) => `<button type="button" class="m-chip${on ? ' on' : ''}" ${attr}="${esc(v)}" aria-pressed="${!!on}">${esc(l)}</button>`).join('')}</div>`;
  const paint = () => {
    const y = body.scrollTop;
    body.innerHTML = `<p class="gm-note l">What should Luma get of ${esc(show.title)}?</p>
      <div class="gm-list" role="radiogroup">${MONITORS.filter(([k]) => k !== 'pick' || seasons.length > 1).map(([k, l, d]) => `<button type="button" class="gm-row${pick.monitor === k ? ' on' : ''}" role="radio" aria-checked="${pick.monitor === k}" data-gm-mon="${k}"><span class="gm-row-tx"><b>${l}</b><small>${d}</small></span>${pick.monitor === k ? IC.check(18) : ''}</button>`).join('')}</div>
      ${pick.monitor === 'pick' ? chips('data-gm-sn', seasons.map((s) => [s.n, s.title, pick.seasons.has(s.n)])) : ''}
      ${opts.profiles.length ? `<h4 class="gm-h">Quality</h4>${chips('data-gm-prof', opts.profiles.map((p) => [p.id, p.name, pick.profile === p.id]))}` : ''}
      ${opts.libraries.length > 1 ? `<h4 class="gm-h">Which library?</h4>${chips('data-gm-lib', opts.libraries.map((p) => [p.id, p.name, pick.library === p.id]))}` : ''}
      <div class="gm-foot"><button type="button" class="m-act-btn pri" data-gm-add${ready() ? '' : ' disabled'}>${busy ? 'Adding…' : `${IC.plus(16)}Add Show`}</button></div>`;
    body.scrollTop = y;
  };
  const load = async () => {
    const [o, s] = await Promise.all([getJ(`${API}/tvoptions`).catch(() => null), loadSeasons(show.tmdb)]);
    if (!body.isConnected) return;
    if (!o || !Array.isArray(o.profiles) || !Array.isArray(o.libraries)) {
      body.innerHTML = '<div class="m-empty">Luma couldn’t list its quality profiles.</div><div class="gm-foot"><button type="button" class="m-act-btn" data-gm-retry>Try Again</button></div>';
      return;
    }
    opts = o;
    seasons = s;
    const def = o.profiles.find((p) => p.default);
    pick.profile = def ? def.id : null;
    paint();
  };
  body.addEventListener('click', async (e) => {
    const hit = (a) => e.target.closest(`[data-gm-${a}]`);
    let b;
    if (hit('retry')) { ctx.haptic(6); load(); return; }
    if (busy || !opts) return;
    if ((b = hit('mon'))) { ctx.haptic(6); pick.monitor = b.dataset.gmMon; paint(); return; }
    if ((b = hit('sn'))) { ctx.haptic(6); const n = Number(b.dataset.gmSn); if (!pick.seasons.delete(n)) pick.seasons.add(n); paint(); return; }
    if ((b = hit('prof'))) { ctx.haptic(6); pick.profile = Number(b.dataset.gmProf); paint(); return; }
    if ((b = hit('lib'))) { ctx.haptic(6); pick.library = b.dataset.gmLib; paint(); return; }
    if (!hit('add') || !ready()) return;
    ctx.haptic(10);
    busy = true;
    paint();
    const r = await postJ(`${API}/tvadd`, {
      tmdb: show.tmdb,
      ...(pick.monitor === 'pick' ? { seasons: [...pick.seasons].sort((x, y) => x - y) } : { monitor: pick.monitor }),
      ...(pick.profile != null ? { profile: pick.profile } : {}),
      ...(pick.library ? { library: pick.library } : {}),
    }).catch(() => null);
    busy = false;
    if (r && r.ok) {
      ctx.toast(r.already ? 'Already in Luma' : 'Added. Luma will look for the episodes');
      if (body.isConnected) ctx.closeSheet();
      onDone();
    } else {
      if (body.isConnected) paint();
      ctx.toast((r && r.error) || 'Couldn’t add the show');
    }
  });
  load();
}
