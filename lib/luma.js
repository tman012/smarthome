'use strict';
const { rankTitles } = require('./searchRank');
const { sendText } = require('./compress');
const createTvSetup = require('./tv-setup');
// Media: Home rails, libraries, browse, genres, in-library search, details and Plex art are served
// from Plex directly when PLEX_URL and PLEX_TOKEN are set (lib/plex-lib.js). Titles not in Plex
// (search + /tmovie and /tshow details) use Luma's TMDB metadata endpoints. Playback, rooms,
// Sources, watchlist and grabs still go through a narrow proxy to Luma (LUMA_URL, the luma-test
// instance). The popup calls /api/luma/<route>; the browser never reaches Luma or Plex itself and
// never sees a Luma admin, settings, automation, download or tracker route. Luma's service key is
// sent only from this server. Outbound Luma calls are deduped, concurrency-capped, and back off on
// 4xx so a tight retry cannot flood Luma.
// The TV writes are Play and Shuffle: Luma's /api/player/play for a configured room (Shuffle first asks
// /api/plex/playqueue), with the target host resolved by Luma from the room id.
const { Readable } = require('stream');
const crypto = require('crypto');

const RK = /^\d{1,9}$/;
const ROOM_ID = /^[\w-]{1,40}$/;
const TID = /^\d{1,9}$/;
const SID = /^[a-f0-9]{16}$/;
const PLEX_IMG = /^\/library\/metadata\/\d{1,9}\/(thumb|art|clearLogo)\/\d{1,12}$/;
const TMDB_IMG = /^\/[A-Za-z0-9_-]{8,64}\.(jpg|png|svg|webp)$/;
const TMDB_SIZES = new Set(['w92', 'w185', 'w300', 'w342', 'w500', 'w780', 'w1280', 'original']);
const WIDTHS = new Set(['150', '300', '342', '480', '500', '600', '780', '1280', '1920']);
const IMG_PASS = ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified'];

function createLuma({ base = 'http://192.168.1.62:5002', key = '', log = console, fetchImpl = fetch, warm = false, plex = null } = {}) {
  const root = String(base || '').replace(/\/+$/, '');
  const apiKey = String(key || '');
  const cache = new Map();

  const lumaFlight = new Map();
  const lumaBlocked = new Map();
  let lumaActive = 0;
  const lumaWait = [];
  const LUMA_MAX = 8;
  const pathKey = (p) => String(p || '').split('?')[0];
  function lumaAcquire() {
    if (lumaActive < LUMA_MAX) { lumaActive += 1; return Promise.resolve(); }
    return new Promise((ok) => lumaWait.push(ok));
  }
  function lumaRelease() {
    const n = lumaWait.shift();
    if (n) n();
    else lumaActive = Math.max(0, lumaActive - 1);
  }
  function lumaGate(path) {
    const k = pathKey(path);
    const b = lumaBlocked.get(k);
    if (b && b.until > Date.now()) return b.status || 404;
    return 0;
  }
  function lumaNote(path, status) {
    const k = pathKey(path);
    if (status >= 400 && status < 500) {
      const prev = lumaBlocked.get(k) || { n: 0 };
      const wait = Math.min(5 * 60e3, 4000 * (2 ** Math.min(prev.n, 6)));
      lumaBlocked.set(k, { until: Date.now() + wait, n: prev.n + 1, status });
    } else if (status >= 200 && status < 400) lumaBlocked.delete(k);
  }

  async function up(path, { method = 'GET', body = null, timeout = 15000, raw = false, signal } = {}) {
    // The 4xx backoff is for reads (an endpoint this Luma lacks). An action (Play, Shuffle, Add…) is a tap: always sent, and its
    // refusal (a 409 when the TV didn't start) never blocks the next try.
    const isRead = method === 'GET';
    const blocked = isRead ? lumaGate(path) : 0;
    if (blocked) {
      if (raw) { const e = new Error('luma backoff'); e.status = blocked; throw e; }
      return { status: blocked, ok: false, j: null };
    }
    const flightKey = (method === 'GET' && !raw) ? `${method} ${path}` : '';
    if (flightKey && lumaFlight.has(flightKey)) return lumaFlight.get(flightKey);
    const run = (async () => {
      await lumaAcquire();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeout);
      if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
      try {
        const r = await fetchImpl(root + path, {
          method, signal: ac.signal, redirect: 'manual',
          headers: { 'X-API-Key': apiKey, Accept: raw ? 'image/*' : 'application/json', 'Accept-Encoding': 'identity', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!raw && isRead) lumaNote(path, r.status);
        if (raw) return { r, done: () => { clearTimeout(timer); lumaRelease(); } };
        const txt = await r.text();
        clearTimeout(timer);
        let j = null; try { j = JSON.parse(txt); } catch { /* not json */ }
        return { status: r.status, ok: r.ok, j };
      } catch (e) {
        clearTimeout(timer);
        if (raw) throw e;
        return { status: 0, ok: false, j: null };
      } finally {
        if (!raw) lumaRelease();
      }
    })();
    if (flightKey) {
      lumaFlight.set(flightKey, run);
      run.finally(() => { if (lumaFlight.get(flightKey) === run) lumaFlight.delete(flightKey); });
    }
    return run;
  }
  const tvSetup = createTvSetup({ up, log });
  // a read that fails on the network or with a 5xx is tried once more; 4xx is never retried
  const getJ = async (p, opts = {}) => {
    if (lumaGate(p)) return null;
    let r = await up(p, opts);
    if ((r.status === 0 || r.status >= 500) && opts.retry !== false) { await new Promise((ok) => setTimeout(ok, 350)); r = await up(p, opts); }
    return r.ok && r.j && typeof r.j === 'object' ? r.j : null;
  };
  const inflight = new Map();
  async function cached(k, ttl, fn, { stale = 0 } = {}) {
    const c = cache.get(k);
    const age = c ? Date.now() - c.at : Infinity;
    if (age < ttl) return c.v;
    const run = () => {
      if (!inflight.has(k)) {
        inflight.set(k, Promise.resolve().then(fn).then((v) => {
          if (v != null) { cache.delete(k); cache.set(k, { at: Date.now(), v }); if (cache.size > 300) cache.delete(cache.keys().next().value); }
          return v;
        }).finally(() => inflight.delete(k)));
      }
      return inflight.get(k);
    };
    // a stale answer is served at once while a fresh one is fetched behind it
    if (age < ttl + stale) { run().catch(() => {}); return c.v; }
    const v = await run();
    return v != null ? v : (c ? c.v : null);
  }

  // ---------- image urls (always this server's /api/luma/img/*) ----------
  function plexImg(u, w) {
    if (typeof u !== 'string' || !u) return '';
    let p = u;
    if (p.startsWith('/api/img/plex')) { try { p = new URL(p, 'http://x').searchParams.get('url') || ''; } catch { return ''; } }
    if (!PLEX_IMG.test(p)) return '';
    return `/api/luma/img/plex?url=${encodeURIComponent(p)}${w ? `&w=${w}` : ''}`;
  }
  function tmdbImg(p, size) {
    if (typeof p !== 'string' || !p) return '';
    let path = p;
    const m = p.match(/^https:\/\/image\.tmdb\.org\/t\/p\/[a-z0-9]+(\/[^/?#]+)$/);
    if (m) path = m[1];
    if (!TMDB_IMG.test(path)) return '';
    return `/api/luma/img/tmdb?path=${encodeURIComponent(path)}&size=${size}`;
  }
  const str = (v, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

  // ---------- Luma exact mobile Home (/api/home rails + continue_watching + pills, proxied safely) ----------
  const cleanUb = (ub) => {
    if (!ub || typeof ub !== 'object') return null;
    const out = {};
    for (const k of ['topLeft', 'topRight', 'bottomRight', 'bottomLeft']) {
      const raw = String(ub[k] || '').trim().replace(/^#/, '').toLowerCase();
      if (!/^[0-9a-f]{6}$/.test(raw)) return null;
      out[k] = `#${raw}`;
    }
    return out;
  };
  const mapLumaCard = (x, fallbackType) => {
    if (!x || typeof x !== 'object' || !x.title) return null;
    const rawType = String(x.type || fallbackType || 'movie').toLowerCase();
    const kind = (rawType === 'show' || rawType === 'tv' || rawType === 'episode') ? 'show' : 'movie';
    const rkRaw = kind === 'show'
      ? String(x.show_key || x.rating_key || (RK.test(String(x.key || '')) ? x.key : ''))
      : String(x.rating_key || (RK.test(String(x.key || '')) ? x.key : ''));
    const rk = RK.test(rkRaw) ? rkRaw : '';
    const tmdb = num(x.tmdb_id) || num(x.tmdb_hint) || null;
    if (!rk && !tmdb) return null;
    const poster = plexImg(x.poster, 342) || tmdbImg(x.poster, 'w342') || '';
    const art = plexImg(x.art, 480) || plexImg(x.art_path, 480) || tmdbImg(x.backdrop_path, 'w780') || '';
    const backdrop = plexImg(x.art_path, 1280) || plexImg(x.art, 1280) || tmdbImg(x.backdrop_path, 'w1280') || '';
    const logo = tmdbImg(x.clearlogo_url, 'w500') || plexImg(x.clearlogo_url, 500) || '';
    const ub = cleanUb(x.ultrablur);
    const sub = str(String(x.subtitle || x.year || ''), 80);
    const year = num(x.year) || (/^\d{4}$/.test(sub) ? Number(sub) : null);
    const progress = num(x.progress);
    return {
      key: str(String(x.key || rk || tmdb), 64),
      kind,
      rk,
      ...(tmdb ? { tmdb } : {}),
      title: str(x.title, 200),
      subtitle: sub,
      ...(year ? { year } : {}),
      ...(x.label ? { label: str(String(x.label), 32) } : {}),
      ...(x.content_rating ? { rating: str(String(x.content_rating), 16) } : {}),
      ...(Array.isArray(x.genres) && x.genres.length ? { genres: x.genres.map((g) => str(String(g), 32)).filter(Boolean).slice(0, 2) } : {}),
      ...(progress != null && progress > 0 ? { progress: Math.max(0, Math.min(1, progress)) } : {}),
      ...(poster ? { poster } : {}),
      ...(art ? { art } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(logo ? { logo } : {}),
      ...(ub ? { ultrablur: ub } : {}),
    };
  };
  async function lumaHome({ fresh = false } = {}) {
    if (fresh) { const c = cache.get('lumaHome'); if (c) c.at = 0; }
    return cached('lumaHome', 60e3, async () => {
      const d = await getJ('/api/home', { timeout: 20000 });
      if (d && (Array.isArray(d.continue_watching) || Array.isArray(d.rails))) {
        const cw = (d.continue_watching || []).map((x) => mapLumaCard(x, x && x.type)).filter(Boolean);
        const rails = (d.rails || []).map((r) => {
          if (!r || !Array.isArray(r.items)) return null;
          const items = r.items.map((x) => mapLumaCard(x, r.type)).filter(Boolean);
          if (!items.length) return null;
          return { id: str(String(r.id || ''), 48), title: str(r.title, 80), type: str(r.type, 20), items };
        }).filter(Boolean);
        const pills = Array.isArray(d.pills)
          ? d.pills.filter((p) => p && p.enabled && p.id !== 'storage').map((p) => ({ id: str(p.id, 32), title: str(p.title || p.default_title, 40) }))
          : [];
        return { continue_watching: cw, rails, pills };
      }
      // Graceful fallback when Luma /api/home is unreachable: use Plex hub
      if (plex && plex.configured && typeof plex.hub === 'function') {
        const h = await plex.hub().catch(() => null);
        if (h) {
          const toCard = (it, defKind) => {
            const k = it.kind === 'episode' || defKind === 'show' ? 'show' : 'movie';
            return {
              key: `${k}-${it.show || it.rk}`,
              kind: k,
              rk: String(it.show || it.rk || ''),
              title: it.title || '',
              subtitle: it.sub || '',
              ...(it.rating ? { rating: it.rating } : {}),
              ...(it.genres ? { genres: it.genres } : {}),
              ...(it.progress ? { progress: it.progress } : {}),
              ...(it.poster ? { poster: it.poster } : {}),
              ...(it.art || it.still ? { art: it.art || it.still, backdrop: it.art || it.still } : {}),
              ...(it.logo ? { logo: it.logo } : {}),
              ...(it.ultrablur ? { ultrablur: it.ultrablur } : {}),
            };
          };
          const rails = [];
          if ((h.released || []).length) rails.push({ id: 'released', title: 'Recently Released', type: 'movie', items: h.released.map((x) => toCard(x, 'movie')) });
          if ((h.movies || []).length) rails.push({ id: 'movies', title: 'Movies', type: 'movie', items: h.movies.map((x) => toCard(x, 'movie')) });
          if ((h.shows || []).length) rails.push({ id: 'shows', title: 'TV Shows', type: 'show', items: h.shows.map((x) => toCard(x, 'show')) });
          return { continue_watching: (h.continue || []).map((x) => toCard(x, x.kind)), rails, pills: [] };
        }
      }
      return null;
    }, { stale: 6 * 3600e3 });
  }

  // ---------- home: recently released movies, plus recently added movies and TV ----------
  const card = (x, kind) => {
    const rk = String(kind === 'show' ? (x.show_key || x.key || x.rating_key || '') : (x.key || x.rating_key || ''));
    if (!RK.test(rk)) return null;
    return { kind, rk, title: str(x.title, 200), sub: str(String(x.year || x.subtitle || ''), 40), poster: plexImg(x.poster || x.poster_url, 342), art: plexImg(x.art_path || x.backdrop_url, 780) };
  };
  function railByTitle(rails, type, title) {
    return (rails || []).find((r) => r && /^\d+$/.test(String(r.id)) && r.type === type && r.title === title) || null;
  }
  function pickRail(rails, type, title) {
    return railByTitle(rails, type, title) || (rails || []).find((r) => r && /^\d+$/.test(String(r.id)) && r.type === type && r.title !== 'Recently Released') || null;
  }
  const movieCards = (rail) => ((rail && rail.items) || []).map((x) => card(x, 'movie')).filter(Boolean);
  async function home({ fresh = false } = {}) {
    // fresh: the pull-to-reload waits for a new read (the old rows if it fails); 'bg': the timer refreshes behind the old rows
    if (fresh) { const c = cache.get('home'); if (c) c.at = fresh === 'bg' ? Date.now() - 60e3 - 1 : 0; }
    return cached('home', 60e3, async () => {
      if (plex && plex.configured) {
        const out = await plex.home();
        if (out && warm) readAhead(out);
        return out;
      }
      const d = await getJ('/api/home', { timeout: 20000 });
      if (!d || !Array.isArray(d.rails)) return null;
      const rr = railByTitle(d.rails, 'movie', 'Recently Released');
      const mv = pickRail(d.rails, 'movie', 'Movies'); const tv = pickRail(d.rails, 'show', 'TV Shows');
      const seen = new Set();
      const shows = [];
      for (const x of (tv && tv.items) || []) {
        const c = card(x, 'show'); if (!c || seen.has(c.rk)) continue;
        seen.add(c.rk); shows.push({ ...c, sub: str(x.subtitle, 40) });
      }
      const out = { released: movieCards(rr), movies: movieCards(mv), shows };
      if (warm) readAhead(out);
      return out;
    }, { stale: 6 * 3600e3 });
  }


  // ---------- libraries: every Plex movie and TV library, then one page of a library ----------
  const LIB_NAME = (s) => {
    const n = str(s, 80);
    return n && !/[\\/]/.test(n) && !n.includes('..') ? n : '';
  };
  const GENRE_NAME = (s) => {
    const n = str(s, 40);
    return n && !/[\\/]/.test(n) && !n.includes('..') ? n : '';
  };
  function libCard(x, fallback) {
    const rk = String(x.rating_key || x.ratingKey || x.key || '');
    if (!RK.test(rk)) return null;
    const typ = x.type || x.metadata_type;
    if (typ === 'episode' || typ === 4 || typ === '4') return null;
    let kind = fallback;
    if (typ === 'show' || typ === 'tv' || typ === 2 || typ === '2') kind = 'show';
    else if (typ === 'movie' || typ === 1 || typ === '1') kind = 'movie';
    if (kind !== 'movie' && kind !== 'show') return null;
    const year = x.year != null && String(x.year).match(/^\d{4}$/) ? String(x.year) : '';
    return { kind, rk, title: str(x.title, 200), sub: year || str(x.subtitle || x.sub, 40), poster: plexImg(x.poster_url || x.thumbPath || x.poster, 342) };
  }
  async function libraries() {
    return cached('libs', 60e3, async () => {
      if (plex && plex.configured) {
        const d = await plex.libraries();
        return d && Array.isArray(d.libraries) ? { libraries: d.libraries } : null;
      }
      const d = await getJ('/api/home/libraries', { timeout: 15000 });
      if (!d || !Array.isArray(d.libraries)) return null;
      const out = []; const seen = new Set();
      for (const x of d.libraries) {
        if (!x || (x.source && x.source !== 'plex')) continue;
        const kind = x.type === 'show' ? 'show' : x.type === 'movie' ? 'movie' : '';
        const name = LIB_NAME(x.title);
        if (!kind || !name) continue;
        const k = name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ name, kind });
      }
      return { libraries: out };
    }, { stale: 6 * 3600e3 });
  }
  const parseSort = (s) => {
    const t = String(s || '').trim().toLowerCase();
    if (!t || t === 'title') return 'title';
    if (t === 'added' || t === 'added_date' || t === 'added_at') return 'added';
    if (t === 'released' || t === 'release_date' || t === 'originallyavailableat') return 'released';
    if (t === 'rating') return 'rating';
    if (t === 'year') return 'year';
    return '';
  };
  const parseDir = (s, sort) => {
    const t = String(s || '').trim().toLowerCase();
    if (t === 'asc' || t === 'desc') return t;
    return sort === 'title' ? 'asc' : 'desc';
  };
  const lumaSort = (id, cached) => {
    if (id === 'added') return cached ? 'added_at' : 'added_date';
    if (id === 'released' || id === 'year') return 'year';
    if (id === 'rating') return 'rating';
    return 'title';
  };
  async function browse({ name, offset = 0, limit = 48, genre, sort, dir } = {}) {
    const lib = LIB_NAME(name);
    if (!lib) return null;
    offset = Math.max(0, Math.min(1000000, Number(offset) || 0));
    limit = Math.max(1, Math.min((plex && plex.configured) ? 5000 : 100, Number(limit) || 48));
    const g = GENRE_NAME(genre);
    const so = parseSort(sort);
    const direction = parseDir(dir, so);
    if (!so) return null;
    return cached(`lib:${lib}:${offset}:${limit}:${g}:${so}:${direction}`, 60e3, () => {
      if (plex && plex.configured) return plex.browse({ name: lib, offset, limit, genre: g, sort: so, dir: direction });
      return browseFetch(lib, offset, limit, g, so, direction);
    });
  }
  async function browseFetch(lib, offset, limit, genre, sort, direction) {
    const qLive = `library=${encodeURIComponent(lib)}&offset=${offset}&limit=${limit}&sort=${encodeURIComponent(lumaSort(sort, false))}&direction=${direction}${genre ? `&genre=${encodeURIComponent(genre)}` : ''}`;
    const qCache = `library=${encodeURIComponent(lib)}&offset=${offset}&limit=${limit}&sort=${encodeURIComponent(lumaSort(sort, true))}&direction=${direction}${genre ? `&genre=${encodeURIComponent(genre)}` : ''}`;
    let d = await getJ(`/api/library/browse?${qLive}`, { timeout: 20000 });
    if (!d || d.error || !Array.isArray(d.movies)) d = await getJ(`/api/library/browse/cached?${qCache}`, { timeout: 20000 });
    if (!d || !Array.isArray(d.movies)) return null;
    const kindHint = /tv|show/i.test(lib) ? 'show' : 'movie';
    const items = d.movies.map((x) => libCard(x, kindHint)).filter(Boolean);
    const total = Number.isFinite(Number(d.total)) ? Number(d.total) : offset + items.length;
    const hasMore = d.has_more != null ? !!d.has_more : (offset + (d.movies || []).length) < total;
    return { name: lib, items, total, offset, limit, hasMore, hasBefore: offset > 0, articles: !d.from_cache && sort === 'title', sort, dir: direction, genre: genre || '' };
  }
  const parseLetter = (s) => {
    const t = String(s || '').trim();
    if (t === '#') return '#';
    return t.length === 1 && /[A-Za-z]/.test(t) ? t.toUpperCase() : '';
  };
  const sortKey = (title, articles) => {
    let t = String(title || '').trim();
    if (articles) t = t.replace(/^(?:the|an|a)\s+/i, '');
    const c = (t.charAt(0) || '').toUpperCase();
    return /[A-Z]/.test(c) ? c : '#';
  };
  const keyCmp = (a, b) => {
    if (a === b) return 0;
    if (a === '#') return -1;
    if (b === '#') return 1;
    return a < b ? -1 : 1;
  };
  async function letterPage({ name, letter, limit = 48, genre, sort, dir } = {}) {
    const lib = LIB_NAME(name);
    const L = parseLetter(letter);
    const g = GENRE_NAME(genre);
    const so = parseSort(sort);
    if (!lib || !L || so !== 'title') return null;
    limit = Math.max(1, Math.min((plex && plex.configured) ? 5000 : 100, Number(limit) || 48));
    if (plex && plex.configured) return plex.letterPage({ name: lib, letter: L, limit, genre: g, sort: 'title', dir: parseDir(dir, 'title') });
    const first = await browse({ name: lib, offset: 0, limit: 1, genre: g, sort: 'title', dir: parseDir(dir, 'title') });
    if (!first) return null;
    const total = first.total || 0;
    if (!total) return { ...first, letter: L, items: [], offset: 0, limit, hasMore: false, hasBefore: false };
    const articles = !!first.articles;
    const hit = await cached(`libletter:${lib}:${L}:${articles ? 1 : 0}:${total}:${g}`, 60e3, async () => {
      const keys = new Map();
      if (first.items[0]) keys.set(0, sortKey(first.items[0].title, articles));
      const keyAt = async (i) => {
        if (keys.has(i)) return keys.get(i);
        const p = await browse({ name: lib, offset: i, limit: 1, genre: g, sort: 'title', dir: 'asc' });
        const k = p && p.items[0] ? sortKey(p.items[0].title, articles) : '{';
        keys.set(i, k);
        return k;
      };
      let lo = 0, hi = total;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (keyCmp(await keyAt(mid), L) < 0) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    });
    const offset = hit >= total ? Math.max(0, total - Math.min(limit, total)) : hit;
    const page = await browse({ name: lib, offset, limit, genre: g, sort: 'title', dir: parseDir(dir, 'title') });
    if (!page) return null;
    return { ...page, letter: L, offset, hasBefore: offset > 0, genre: g };
  }


  async function genres({ library } = {}) {
    const named = LIB_NAME(library);
    return cached(`genres:${named || '*'}`, 30 * 60e3, async () => {
      if (plex && plex.configured) return plex.genres({ library: named });
      // Do not call Luma /api/library/genres: luma-test 404s that path, and a past tight
      // or per-title retry of it flooded Luma with thousands of requests. One cached
      // browse?limit=1 per movie library (at most 8) is enough to read the genre list.
      let libs;
      if (named) libs = [{ name: named }];
      else {
        const all = await libraries();
        libs = ((all && all.libraries) || []).filter((l) => l && l.kind === 'movie').slice(0, 8);
      }
      const out = [];
      const seen = new Set();
      const add = (raw) => {
        const n = GENRE_NAME(typeof raw === 'string' ? raw : (raw && (raw.tag || raw.name || raw.title)) || '');
        const k = n.toLowerCase();
        if (!n || seen.has(k)) return;
        seen.add(k); out.push(n);
      };
      const names = named ? [named] : ['Movies', ...libs.map((l) => l.name)].filter((n, i, a) => a.indexOf(n) === i).slice(0, 8);
      for (const name of names) {
        const b = await getJ(`/api/library/browse?library=${encodeURIComponent(name)}&limit=1`, { timeout: 12000 });
        for (const raw of (b && b.genres) || []) add(raw);
      }
      out.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
      return { genres: out, libraries: (named ? [named] : libs.map((l) => l.name)) };
    }, { stale: 6 * 3600e3 });
  }

  // ---------- read-ahead: the details behind the home rows, two at a time, so a tap opens at once ----------
  const ahead = []; let aheadOn = 0;
  function readAhead(h) {
    const list = [...(h.released || []), ...(h.movies || []), ...(h.shows || [])];
    for (const x of list) if (!ahead.some((a) => a.kind === x.kind && a.rk === x.rk)) ahead.push({ kind: x.kind, rk: x.rk });
    pump();
  }
  function pump() {
    while (aheadOn < 2 && ahead.length) {
      const a = ahead.shift(); aheadOn += 1;
      const k = (a.kind === 'show' ? 's' : 'm') + a.rk; const c = cache.get(k);
      const job = c && Date.now() - c.at < 25 * 60e3 ? Promise.resolve() : (a.kind === 'show' ? show(a.rk) : movie(a.rk));
      job.catch(() => {}).finally(() => { aheadOn -= 1; setTimeout(pump, 150); });
    }
  }

  // ---------- search: Plex library titles plus TMDb (via Luma's metadata endpoint) for titles not in the library ----------
  // v2.9.10: one list, best match first whether or not it is in the library (owned titles carry owned: true and take
  // TMDb's popularity when TMDb lists them too); loose library matches are dropped when real matches exist.
  const normKey = (t, y) => `${String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${y || ''}`;
  const yearOf = (x) => { const y = x.year || String(x.release_date || x.first_air_date || '').slice(0, 4); return /^\d{4}$/.test(String(y)) ? Number(y) : null; };
  async function findAll(q) {
    return cached(`q${q.toLowerCase()}`, 60e3, async () => {
      const [lib, all] = await Promise.all([
        (plex && plex.configured && typeof plex.search === 'function')
          ? plex.search(q).catch(() => null)
          : getJ(`/api/library/search?q=${encodeURIComponent(q)}`, { timeout: 12000 }),
        getJ(`/search?q=${encodeURIComponent(q)}&type=all`, { timeout: 12000 }),
      ]);
      if (!lib && !all) return null;
      const owned = []; const byKey = new Map(); const byTmdb = new Map();
      const adoptOwned = (o) => {
        if (!o || !RK.test(String(o.rk))) return;
        owned.push(o);
        const y = o.year || (o.sub && /^\d{4}$/.test(String(o.sub)) ? Number(o.sub) : null);
        if (!byKey.has(`${o.kind}|${normKey(o.title, y)}`)) byKey.set(`${o.kind}|${normKey(o.title, y)}`, o);
        if (num(o.tmdb)) byTmdb.set(`${o.kind}:${num(o.tmdb)}`, o);
      };
      if (lib && Array.isArray(lib.results)) {
        for (const x of lib.results) adoptOwned(x && x.owned !== false ? { ...x, owned: true } : x);
      }
      const own = (arr, kind) => {
        for (const x of Array.isArray(arr) ? arr : []) {
          const rk = String(x.rating_key || ''); if (!RK.test(rk)) continue;
          const y = yearOf(x);
          adoptOwned({ kind, rk, title: str(x.title, 200), sub: y ? String(y) : '', year: y, poster: plexImg(x.poster_url, 342), owned: true, tmdb: num(x.tmdb_id) || undefined });
        }
      };
      if (!lib || !Array.isArray(lib.results)) { own(lib && lib.movies, 'movie'); own(lib && lib.tv_shows, 'show'); }
      const more = [];
      const add = (arr, kind) => {
        const ok = kind === 'tmovie' ? 'movie' : 'show';
        for (const x of Array.isArray(arr) ? arr : []) {
          const id = num(x.id); if (!id || !TID.test(String(id))) continue;
          const title = str(x.title || x.name, 200); if (!title) continue;
          const y = yearOf(x);
          const pop = { votes: num(x.vote_count) || 0, popularity: num(x.popularity) || 0, rank: num(x.relevance_rank) ?? 1e9 };
          const o = byTmdb.get(`${ok}:${id}`) || byKey.get(`${ok}|${normKey(title, y)}`);
          if (o) { if (o.rank == null || pop.rank < o.rank) Object.assign(o, pop); if (title !== o.title && !o.alt) o.alt = title; continue; }
          more.push({ kind, rk: String(id), title, sub: y ? String(y) : '', poster: tmdbImg(x.poster_path, 'w342'), ...pop });
        }
      };
      add(all && all.movies, 'tmovie'); add(all && all.tv_shows, 'tshow');
      const results = rankTitles(q, [...owned, ...more]).slice(0, 48)
        .map(({ votes, popularity, rank, alt, owned: o, ...x }) => (o ? { ...x, owned: true } : x));
      return { results };
    });
  }

  // ---------- detail ----------
  function ratingsOf(r) {
    r = r && typeof r === 'object' ? r : {};
    const sc = (o) => (o && num(o.score) != null ? num(o.score) : null);
    const out = {};
    if (sc(r.imdb) != null) out.imdb = { score: sc(r.imdb) }; // v2.9.262: the shape Details reads (plex-lib's); a bare number hid IMDb on titles outside the library
    if (sc(r.rotten_tomatoes_critic) != null) out.rtc = { score: sc(r.rotten_tomatoes_critic), fresh: r.rotten_tomatoes_critic.fresh !== false && sc(r.rotten_tomatoes_critic) >= 60 };
    if (sc(r.rotten_tomatoes_audience) != null) out.rta = { score: sc(r.rotten_tomatoes_audience), upright: r.rotten_tomatoes_audience.upright !== false && sc(r.rotten_tomatoes_audience) >= 60 };
    if (sc(r.metacritic) != null) out.mc = sc(r.metacritic);
    return out;
  }
  function trailerOf(t) {
    const vids = (((t || {}).videos || {}).results || []).filter((v) => v && v.site === 'YouTube' && /^[\w-]{6,20}$/.test(v.key || ''));
    const score = (v) => (v.type === 'Trailer' ? 8 : v.type === 'Teaser' ? 2 : 0) + (v.official ? 4 : 0) + ((v.iso_639_1 || 'en') === 'en' ? 2 : 0) + (/official trailer/i.test(v.name || '') ? 1 : 0);
    const best = vids.filter((v) => v.type === 'Trailer' || v.type === 'Teaser').sort((a, b) => score(b) - score(a))[0];
    return best ? best.key : '';
  }
  function castOf(plexCast, t, crewJob) {
    const tc = ((t || {}).credits || {});
    const prof = new Map();
    for (const c of tc.cast || []) if (c && c.name && c.profile_path) prof.set(c.name.toLowerCase(), c.profile_path);
    for (const c of tc.crew || []) if (c && c.name && c.profile_path && !prof.has(c.name.toLowerCase())) prof.set(c.name.toLowerCase(), c.profile_path);
    const lead = [];
    for (const p of crewJob || []) if (p && p.name) lead.push({ name: str(p.name, 80), role: p.job, photo: tmdbImg(prof.get(p.name.toLowerCase()), 'w185') });
    let list = (Array.isArray(plexCast) && plexCast.length ? plexCast : (tc.cast || [])).map((c) => {
      const name = str(c.tag || c.name, 80); if (!name) return null;
      return { name, role: str(c.role || c.character, 80), photo: tmdbImg(prof.get(name.toLowerCase()) || c.profile_path, 'w185') };
    }).filter(Boolean);
    const seen = new Set(lead.map((x) => x.name));
    list = list.filter((x) => !seen.has(x.name));
    return [...lead, ...list].slice(0, 30);
  }
  async function logoFor(plexLogo, tmdbId) {
    const p = plexImg(plexLogo, 0);
    if (p) return p;
    if (!tmdbId) return '';
    const d = await getJ(`/api/clearlogo/${tmdbId}`, { timeout: 5000 });
    return d ? tmdbImg(d.clearlogo_url, 'w500') : '';
  }
  async function fillRt(ratings, title, year) {
    if (ratings.rtc && ratings.rta) return ratings;
    const d = await getJ(`/api/rt/reviews?title=${encodeURIComponent(title)}${year ? `&year=${year}` : ''}`, { timeout: 6000 });
    if (!d || !d.success) return ratings;
    const o = { ...ratings };
    if (!o.rtc && num(d.critic_score) != null) o.rtc = { score: num(d.critic_score), fresh: num(d.critic_score) >= 60 };
    if (!o.rta && num(d.audience_score) != null) o.rta = { score: num(d.audience_score), upright: num(d.audience_score) >= 60 };
    return o;
  }

  async function movie(rk) {
    return cached(`m${rk}`, 30 * 60e3, async () => {
      if (plex && plex.configured) return plex.movie(rk);
      const p = await getJ(`/api/plex/movie/${rk}`);
      if (!p || !p.title) return null;
      const tid = num(p.tmdb_id);
      const [t, logo, ratings] = await Promise.all([
        tid ? getJ(`/api/movie/${tid}`, { timeout: 8000 }) : null,
        logoFor(p.clearlogo_url, tid),
        fillRt(ratingsOf(p.ratings), p.title, p.year),
      ]);
      const libs = Object.entries(p.library_keys && typeof p.library_keys === 'object' ? p.library_keys : {})
        .filter(([, k]) => RK.test(String(k))).map(([name, k]) => ({ name: str(name, 60), rk: String(k) }));
      const mins = num(p.duration) ? Math.round(p.duration / 60000) : num(t && t.runtime);
      return {
        kind: 'movie', rk, tmdb: tid, title: str(p.title, 200), year: num(p.year), runtime: mins || null,
        rating: str(p.content_rating, 12), genres: (p.genres || []).map((g) => str(g.tag || g, 30)).filter(Boolean).slice(0, 3),
        summary: str(p.summary || (t && t.overview), 1200), tagline: str(t && t.tagline, 200),
        backdrop: plexImg(p.backdrop_url, 1280) || tmdbImg(t && t.backdrop_path, 'w1280'),
        poster: plexImg(p.poster_url, 342), logo, ratings, trailer: trailerOf(t),
        cast: castOf(p.cast, t, (p.directors || []).map((d) => ({ name: d.name || d.tag, job: 'Director' }))),
        libraries: libs.length ? libs : [{ name: str(p.library_name, 60) || 'Library', rk }], inLibrary: true,
      };
    }, { stale: 12 * 3600e3 });
  }

  async function show(rk) {
    return cached(`s${rk}`, 30 * 60e3, async () => {
      if (plex && plex.configured) return plex.show(rk);
      const p = await getJ(`/api/plex/tv/${rk}`);
      if (!p || !p.title) return null;
      const tid = num(p.tmdb_id);
      const [t, logo, ss] = await Promise.all([
        tid ? getJ(`/api/tv/${tid}`, { timeout: 8000 }) : null, logoFor(null, tid), getJ(`/api/plex/tv/${rk}/seasons`),
      ]);
      const ratings = ratingsOf(p.ratings);
      const seasons = ((ss && ss.seasons) || []).filter((s) => s && num(s.index) != null && RK.test(String(s.ratingKey)))
        .map((s) => ({ n: num(s.index), rk: String(s.ratingKey), title: str(s.title, 60), count: num(s.leafCount) || 0, poster: plexImg(s.thumbPath, 300) }))
        .sort((a, b) => (a.n === 0) - (b.n === 0) || a.n - b.n);
      const net = t && Array.isArray(t.networks) && t.networks[0] ? str(t.networks[0].name, 40) : '';
      return {
        kind: 'show', rk, tmdb: tid, tvdb: num(p.tvdb_id) || num(t && t.external_ids && t.external_ids.tvdb_id), title: str(p.title, 200), year: num(p.year),
        seasonsCount: seasons.filter((s) => s.n > 0).length || num(p.childCount) || null, network: net,
        rating: str(p.content_rating || p.contentRating, 12), genres: (p.genres || []).map((g) => str(g.tag || g, 30)).filter(Boolean).slice(0, 3),
        summary: str(p.summary || (t && t.overview), 1200), tagline: str(p.tagline || (t && t.tagline), 200),
        backdrop: plexImg(p.artPath, 1280) || tmdbImg(t && t.backdrop_path, 'w1280'), poster: plexImg(p.thumbPath, 342),
        logo, ratings, trailer: trailerOf(t),
        cast: castOf(p.cast, t, ((t && t.created_by) || []).map((c) => ({ name: c.name, job: 'Creator' }))),
        seasons, inLibrary: true,
      };
    }, { stale: 12 * 3600e3 });
  }

  // ---------- a title from TMDb (search): the library's own view when Luma has it, else TMDb's ----------
  function certOf(t) {
    const us = (((t || {}).release_dates || {}).results || []).find((r) => r && r.iso_3166_1 === 'US');
    const c = us && (us.release_dates || []).map((d) => d && d.certification).find((x) => x);
    return str(c, 12);
  }
  const tmovie = (tid) => cached(`TM${tid}`, 30 * 60e3, () => tmovieBuild(tid), { stale: 12 * 3600e3 });
  const tshow = (tid) => cached(`TT${tid}`, 30 * 60e3, () => tshowBuild(tid), { stale: 12 * 3600e3 });
  async function tmovieBuild(tid) {
    const t = await getJ(`/api/movie/${tid}`, { timeout: 12000 });
    if (!t || !(t.title || t.original_title)) return null;
    const prk = String(t.plex_rating_key || '');
    if (RK.test(prk)) { const lib = await movie(prk); if (lib) return lib; }
    const title = str(t.title || t.original_title, 200);
    const year = num(String(t.release_date || '').slice(0, 4));
    const [logo, ratings] = await Promise.all([logoFor(null, tid), fillRt(ratingsOf(t.ratings), title, year)]);
    const dirs = (((t.credits || {}).crew) || []).filter((c) => c && c.job === 'Director').map((c) => ({ name: c.name, job: 'Director' }));
    return {
      kind: 'movie', rk: '', tmdb: Number(tid), title, year, runtime: num(t.runtime) || null, rating: certOf(t),
      genres: (t.genres || []).map((g) => str(g && g.name, 30)).filter(Boolean).slice(0, 3),
      summary: str(t.overview, 1200), tagline: str(t.tagline, 200),
      backdrop: tmdbImg(t.backdrop_path, 'w1280'), poster: tmdbImg(t.poster_path, 'w342'), logo, ratings, trailer: trailerOf(t),
      cast: castOf(null, t, dirs), libraries: [], inLibrary: false,
    };
  }
  async function tshowBuild(tid) {
    const t = await getJ(`/api/tv/${tid}`, { timeout: 12000 });
    if (!t || !(t.name || t.original_name)) return null;
    const prk = String(t.plex_rating_key || '');
    if (RK.test(prk)) { const lib = await show(prk); if (lib) return lib; }
    const title = str(t.name || t.original_name, 200);
    const cr = (((t.content_ratings || {}).results) || []).find((r) => r && r.iso_3166_1 === 'US');
    const logo = await logoFor(null, tid);
    return {
      kind: 'show', rk: '', tmdb: Number(tid), title, year: num(String(t.first_air_date || '').slice(0, 4)),
      seasonsCount: num(t.number_of_seasons) || null, network: Array.isArray(t.networks) && t.networks[0] ? str(t.networks[0].name, 40) : '',
      rating: str(cr && cr.rating, 12), genres: (t.genres || []).map((g) => str(g && g.name, 30)).filter(Boolean).slice(0, 3),
      summary: str(t.overview, 1200), tagline: str(t.tagline, 200),
      backdrop: tmdbImg(t.backdrop_path, 'w1280'), poster: tmdbImg(t.poster_path, 'w342'), logo, ratings: ratingsOf(t.ratings), trailer: trailerOf(t),
      cast: castOf(null, t, ((t.created_by) || []).map((c) => ({ name: c.name, job: 'Creator' }))), seasons: [], inLibrary: false,
    };
  }

  // ---------- Luma's own movie watchlist (never Radarr) ----------
  const okId = (v) => Number.isInteger(v) && v > 0 && v <= 1e9;
  // v2.9.270: the choices the phone's Upgrade / Add to Watchlist and Add Show offer: names and ids. Never cached: they are Luma's settings.
  const named = (l, id) => (Array.isArray(l) ? l : []).filter((p) => p && id(p.id) && p.name).map((p) => ({ id: p.id, name: str(p.name, 80), ...(p.default ? { default: true } : {}) }));
  async function choices(p) {
    const r = await up(p, { timeout: 10000 }); lumaBlocked.delete(pathKey(p));
    return r.ok ? r.j : null;
  }
  async function movieProfiles() {
    const d = await choices('/api/movies/watchlist/profiles');
    return Array.isArray(d) ? { profiles: named(d, okId) } : null;
  }
  async function tvOptions() {
    const d = await choices('/api/settings/tv/add-options');
    return d && Array.isArray(d.profiles) && Array.isArray(d.libraries) ? { profiles: named(d.profiles, okId), libraries: named(d.libraries, (v) => LIB_ID.test(String(v))) } : null;
  }
  // every season TMDb lists, in the library or not
  async function tvSeasons(tid) {
    const d = await cached(`tsl${tid}`, 10 * 60e3, () => getJ(`/api/tv/seasons/${tid}?light=1`, { timeout: 15000 }));
    return d && Array.isArray(d.seasons) ? { seasons: d.seasons.filter((x) => x && Number.isInteger(x.season_number) && x.season_number >= 0)
      .map((x) => ({ n: x.season_number, title: str(x.name, 60) || `Season ${x.season_number}`, count: num(x.episode_count) || 0 })) } : null;
  }
  async function watchIds(force = false) {
    if (force) cache.delete('wl');
    const d = await cached('wl', 20e3, () => getJ('/api/movies/watchlist/tmdb-ids', { timeout: 8000 }));
    return d && Array.isArray(d.tmdb_ids) ? { ids: d.tmdb_ids.filter((x) => Number.isInteger(x)) } : null;
  }
  async function watchAdd(body) {
    const tid = Number(body.tmdb); const title = str(body.title, 300); const year = body.year == null ? null : Number(body.year);
    const profile = body.profile == null ? null : body.profile; // v2.9.270: the phone picks a quality; without one Luma uses its default
    if (profile !== null && !okId(profile)) return { status: 400, j: { ok: false } };
    if (!Number.isInteger(tid) || tid < 1 || tid > 1e9 || !title || (year != null && (!Number.isInteger(year) || year < 1870 || year > 2200))) return { status: 400, j: { ok: false } };
    const r = await up('/api/movies/watchlist', { method: 'POST', body: { tmdb_id: tid, title, ...(year ? { year } : {}), ...(profile ? { profile_id: profile } : {}) }, timeout: 10000 });
    cache.delete('wl');
    return r.ok ? { status: 200, j: { ok: true } } : { status: r.status && r.status < 500 ? r.status : 502, j: { ok: false, error: "Couldn't add" } };
  }
  async function watchRemove(tid) {
    const r = await up(`/api/movies/watchlist/${tid}`, { method: 'DELETE', timeout: 10000 });
    cache.delete('wl'); cache.delete('lumaHome');
    return r.ok || r.status === 404 ? { status: 200, j: { ok: true } } : { status: r.status && r.status < 500 ? r.status : 502, j: { ok: false, error: "Couldn't remove" } };
  }

  // ---------- Sources: Luma's trackers for a movie; a grab names one of the releases listed here ----------
  const lists = new Map();
  // v2.9.10: each release is bucketed as Luma's Sources does (sourcesUtils / sourcesShared): a resolution from the quality
  // or the title (4K/UHD without a number is 2160p), and a type: Remux, Blu-ray, WEB-DL or Other (rips, HDTV, ISO...).
  const resOf = (quality, title) => {
    const m = String(quality || '').match(/(\d{3,4}p)/i) || String(title || '').match(/(\d{3,4}p)/i);
    if (m) return m[1].toLowerCase();
    return /\b(4k|uhd)\b/i.test(`${quality || ''} ${title || ''}`) ? '2160p' : 'Unknown';
  };
  const typeOf = (text) => {
    const t = ` ${String(text || '').toUpperCase().replace(/[._]/g, ' ')} `;
    if (/\bREMUX\b/.test(t)) return 'REMUX';
    if (/\bWEB[ -]?RIP\b|\bBD[ -]?RIP\b|\bBR[ -]?RIP\b|\bDVD[ -]?RIP\b|\bHDTV\b|\bPDTV\b|\bSDTV\b|\bTELESYNC\b|\bTELECINE\b|\bCAMRIP\b|\bCAM\b|\bSCREENER\b|\bSCR\b|\bBDMV\b|\bISO\b|\bR5\b/.test(t)) return 'Other';
    if (/\bWEB[ -]?DL\b|\bWEB\b/.test(t)) return 'WEB-DL';
    if (/\bBLU[ -]?RAY\b/.test(t)) return 'BLURAY';
    return 'Other';
  };
  // v2.9.276: the trackers Luma left out to stay under their search limit, listed only when there are some
  const restingOf = (runs) => {
    const l = [...new Set(runs.flatMap((d) => (d && Array.isArray(d.trackers) ? d.trackers : [])).filter((t) => t && t.status === 'rate').map((t) => str(t.name, 40)).filter(Boolean))];
    return l.length ? { resting: l } : {};
  };
  async function sources(tid, title, year) {
    const qs = new URLSearchParams({ title, media_type: 'movie', tmdb_id: String(tid) }); if (year) qs.set('year', String(year));
    const d = await getJ(`/api/sources/all-results?${qs}`, { timeout: 60000, retry: false });
    if (!d || !Array.isArray(d.releases)) return null;
    const rel = d.releases.filter((x) => x && typeof x.title === 'string' && (x.protocol || 'torrent') === 'torrent').map((x) => {
      const q = str(x.quality, 60);
      return {
        title: str(x.title, 300), size: num(x.size) || 0, seeders: num(x.seeders) || 0, peers: num(x.leechers) || 0, indexer: str(x.indexer, 60) || 'Unknown',
        res: resOf(q, x.title), type: typeOf(`${q} ${x.title}`), age: num(x.age), rejected: x.rejected === true || x.rejected === 'True',
        url: typeof x.download_url === 'string' ? x.download_url : '', hash: str(x.info_hash, 64),
      };
    }).sort((a, b) => b.seeders - a.seeders).slice(0, 200);
    const sid = crypto.randomBytes(8).toString('hex');
    lists.set(sid, { at: Date.now(), tid, title, year, rel });
    for (const [k, v] of lists) if (Date.now() - v.at > 30 * 60e3 || lists.size > 40) lists.delete(k);
    const trackers = (Array.isArray(d.trackers) ? d.trackers : []).filter((t) => t && t.status && t.status !== 'ok').map((t) => str(t.name, 40)).filter(Boolean);
    return { sid, releases: rel.map((x, i) => ({ id: i, title: x.title, size: x.size, seeders: x.seeders, peers: x.peers, indexer: x.indexer, res: x.res, type: x.type, age: x.age == null ? null : Math.round(x.age), rejected: x.rejected, grab: !!x.url })), down: trackers, ...restingOf([d]) };
  }
  // v2.9.243: a season of a show, as Luma's TV Sources finds it: "<Title> S02" and the bare title, no year (release names carry
  // SxxEyy, never the year), only releases that cover that season (Luma's coversSeason); a grab is the season pack through Luma's
  // own TV path (/api/settings/tv/grab), which adds the show to Luma's TV first when it isn't there.
  const coversSeason = (title, season) => {
    const t = String(title || '').replace(/[._]+/g, ' ');
    let marked = false;
    for (const m of t.matchAll(/\b(?:S|Seasons?\s*)(\d{1,2})\s*(?:-|\u2013|to)\s*(?:S|Season\s*)?(\d{1,2})\b/gi)) {
      marked = true; const lo = Number(m[1]); const hi = Number(m[2]);
      if (season >= Math.min(lo, hi) && season <= Math.max(lo, hi)) return true;
    }
    const stripped = t.replace(/\b(?:S|Seasons?\s*)\d{1,2}\s*(?:-|\u2013|to)\s*(?:S|Season\s*)?\d{1,2}\b/gi, ' ');
    for (const m of stripped.matchAll(/\bS(\d{1,2})(?:\s?E\d{1,3})*\b|\bSeason\s*(\d{1,2})\b|\b(\d{1,2})x\d{2,3}\b/gi)) {
      marked = true; if (Number(m[1] ?? m[2] ?? m[3]) === season) return true;
    }
    return marked ? false : /\b(complete|collection|all seasons)\b/i.test(t);
  };
  const isEpisode = (title) => /\bS\d{1,2}\s?E\d{1,3}\b|\b\d{1,2}x\d{2,3}\b/i.test(String(title || '').replace(/[._]+/g, ' '));
  // v2.9.270: the episode a release is of: its number, 'multi' for several (S01E01-E03, S01E01E02), or null for a season pack
  const episodeOf = (title) => {
    const t = String(title || '').replace(/[._]+/g, ' ');
    if (/\bS\d{1,2}\s?E\d{1,3}(?:\s?-\s?E\d{1,3}|-\d{1,3}\b|\s?E\d{1,3})/i.test(t)) return 'multi';
    const m = t.match(/\bS\d{1,2}\s?E(\d{1,3})\b/i) || t.match(/\b\d{1,2}x(\d{2,3})\b/i);
    return m ? Number(m[1]) : null;
  };
  // v2.9.270: a tracker search also finds other shows ("Law and Order S02E13 Severance", "House of the Dragon S02" for House): the name
  // before the season must be the show's, give or take a year, a country, a leading "The" or a [group]. No season marker: not judged.
  const showKey = (v) => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^\s*\[[^\]]*\]/, '').replace(/['\u2019]/g, '').replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '').replace(/(?: (?:(?:19|20)\d\d|us|uk|au|nz|ca))+$/, '');
  const namesShow = (release, title) => {
    const i = String(release).replace(/_/g, ' ').search(/\bS\d{1,2}(?=\b|\s?E\d)|\bSeasons?[\s.]*\d|\b\d{1,2}x\d{2,3}\b|\bComplete\b/i);
    return i < 0 || showKey(String(release).slice(0, i)) === showKey(title);
  };
  // episodes: single episodes are listed too, each with its `ep`, and `down` names the trackers that weren't searched (the phone's Sources)
  async function tvSources(tid, title, season, episodes = false) {
    const pad = String(season).padStart(2, '0');
    const runs = await Promise.all([`${title} S${pad}`, title].map((q) => getJ(`/api/sources/all-results?${new URLSearchParams({ title: q, media_type: 'tv', tmdb_id: String(tid) })}`, { timeout: 60000, retry: false })));
    if (runs.every((d) => !d || !Array.isArray(d.releases))) return null;
    const seen = new Set(); const rel = [];
    for (const d of runs) {
      for (const x of (d && Array.isArray(d.releases) ? d.releases : [])) {
        if (!x || typeof x.title !== 'string' || (x.protocol || 'torrent') !== 'torrent') continue;
        if (!coversSeason(x.title, season) || (!episodes && isEpisode(x.title))) continue;   // the season pack, not single episodes
        if (episodes && !namesShow(x.title, title)) continue;
        const k = String(x.info_hash || '').toLowerCase() || x.title.replace(/[^a-z0-9]/gi, '').toLowerCase();
        if (seen.has(k)) continue; seen.add(k);
        const q = str(x.quality, 60);
        rel.push({
          title: str(x.title, 300), size: num(x.size) || 0, seeders: num(x.seeders) || 0, peers: num(x.leechers) || 0, indexer: str(x.indexer, 60) || 'Unknown',
          res: resOf(q, x.title), type: typeOf(`${q} ${x.title}`), age: num(x.age), rejected: x.rejected === true || x.rejected === 'True',
          url: typeof x.download_url === 'string' ? x.download_url : '', hash: str(x.info_hash, 64), q, ep: episodes ? episodeOf(x.title) : null,
        });
      }
    }
    rel.sort((a, b) => b.seeders - a.seeders); rel.splice(episodes ? 400 : 200);
    const sid = crypto.randomBytes(8).toString('hex');
    lists.set(sid, { at: Date.now(), tid, title, season, tv: true, rel });
    const down = [...new Set(runs.flatMap((d) => (d && Array.isArray(d.trackers) ? d.trackers : [])).filter((t) => t && t.status && t.status !== 'ok').map((t) => str(t.name, 40)).filter(Boolean))];
    for (const [k, v] of lists) if (Date.now() - v.at > 30 * 60e3 || lists.size > 40) lists.delete(k);
    return { sid, releases: rel.map((x, i) => ({ id: i, title: x.title, size: x.size, seeders: x.seeders, peers: x.peers, indexer: x.indexer, res: x.res, type: x.type, age: x.age == null ? null : Math.round(x.age), rejected: x.rejected, grab: !!x.url, ...(episodes ? { ep: x.ep } : {}) })), ...(episodes ? { down, ...restingOf(runs) } : {}) };
  }
  // v2.9.243: a show in Luma's TV (Luma's answer to a show's Watchlist): is it there, and add it with what to monitor. Adding
  // makes Luma search for the monitored episodes. A 4xx here is an answer about one show, so it never backs the route off.
  const LIB_ID = /^[\w-]{1,64}$/;
  const TV_MONITOR = new Set(['all', 'future', 'missing', 'first_season', 'last_season']);
  async function tvStatus(tid) {
    const p = `/api/settings/tv/shows/by-tmdb/${tid}`;
    const r = await up(p, { timeout: 10000 }); lumaBlocked.delete(pathKey(p));
    if (r.status === 404) return { inLuma: false };
    if (!r.ok || !r.j) return null;
    return { inLuma: true, monitor: str(r.j.monitor, 20), monitored: r.j.monitored !== false };
  }
  async function tvAdd(body) {
    const tid = Number(body.tmdb); const monitor = String(body.monitor || 'future');
    // v2.9.270 (the phone's Add Show): seasons monitors just those, instead of monitor; profile and library are Luma's ids
    const { seasons = null, profile = null, library = null } = body;
    if (!Number.isInteger(tid) || tid < 1 || tid > 1e9 || !TV_MONITOR.has(monitor)
      || (seasons !== null && !(Array.isArray(seasons) && seasons.length && seasons.length <= 200 && seasons.every((n) => Number.isInteger(n) && n >= 0 && n <= 9999)))
      || (profile !== null && !okId(profile)) || (library !== null && !(typeof library === 'string' && LIB_ID.test(library)))) return { status: 400, j: { ok: false } };
    const r = await up('/api/settings/tv/shows', { method: 'POST', timeout: 30000,
      body: { tmdb_id: tid, ...(seasons ? { seasons } : { monitor }), ...(profile ? { profile_id: profile } : {}), ...(library ? { path_id: library } : {}) } });
    lumaBlocked.delete(pathKey('/api/settings/tv/shows'));
    log.log && log.log(`[luma] tv add ${tid} ${seasons ? `S${seasons.join(',')}` : monitor} -> ${r.status}`);
    if (r.ok) return { status: 200, j: { ok: true } };
    if (r.status === 409) return { status: 200, j: { ok: true, already: true } };
    return { status: r.status && r.status < 500 ? r.status : 502, j: { ok: false, error: str(r.j && r.j.error, 160) || "Couldn't add the show" } };
  }

  async function grab(body) {
    const sid = String(body.sid || ''); const id = Number(body.id);
    if (!SID.test(sid) || !Number.isInteger(id) || id < 0) return { status: 400, j: { ok: false } };
    const l = lists.get(sid); const x = l && l.rel[id];
    if (!l || !x || !x.url) return { status: 410, j: { ok: false, error: 'Search again' } };
    if (l.tv) {
      log.log && log.log(`[luma] tv grab ${l.tid} S${l.season} ${x.indexer}`);
      const r = await up('/api/settings/tv/grab', { method: 'POST', timeout: 60000, body: { tmdb_id: l.tid, season: l.season, episode: Number.isInteger(x.ep) ? x.ep : null, download_url: x.url, title: x.title, indexer: x.indexer, quality: x.q || null, size: Math.max(0, Math.round(x.size || 0)) } });
      lumaBlocked.delete(pathKey('/api/settings/tv/grab'));
      const j = r.j || {};
      if (r.ok && j.ok) return { status: 200, j: { ok: true, already: !!j.existing } };
      return { status: r.status && r.status < 500 && r.status !== 200 ? r.status : 502, j: { ok: false, error: str(j.error, 160) || "Couldn't add download" } };
    }
    log.log && log.log(`[luma] grab ${l.tid} ${x.indexer}`);
    const r = await up('/api/downloads/add', { method: 'POST', timeout: 60000, body: { torrent_url: x.url, torrent_name: x.title, tmdb_data: { tmdb_id: l.tid, media_type: 'movie', title: l.title, year: l.year || null } } });
    const j = r.j || {};
    if (r.ok) return { status: 200, j: { ok: true } };
    return { status: r.status && r.status < 500 ? r.status : 502, j: { ok: false, error: str(j.error || j.message, 160) || "Couldn't add download" } };
  }

  async function mergePlexSeason(p, tid, n) {
    const tm = await cached(`ts${tid}`, 10 * 60e3, () => getJ(`/api/tv/seasons/${tid}`, { timeout: 25000 }));
    const ts = ((tm && tm.seasons) || []).find((x) => x && x.season_number === n);
    const teps = (ts && ts.episodes) || [];
    if (!teps.length) return p;
    const own = new Map((p.episodes || []).map((e) => [e.n, e]));
    const list = teps.map((e) => {
      const en = num(e.episode_number); if (en == null) return null;
      const o = own.get(en);
      return {
        n: en,
        title: (o && o.title) || str(e.name || e.title, 160),
        air: (o && o.air) || str(e.air_date, 10),
        runtime: (o && o.runtime) || num(e.runtime) || null,
        overview: (o && o.overview) || str(e.overview, 600),
        still: (o && o.still) || tmdbImg(e.still_path, 'w300'),
        rk: (o && o.rk) || '',
      };
    }).filter(Boolean);
    for (const o of (p.episodes || [])) if (!list.some((e) => e.n === o.n)) list.push(o);
    list.sort((a, b) => a.n - b.n);
    return {
      n: p.n, title: p.title || str(ts && ts.name, 60) || (n ? `Season ${n}` : 'Specials'),
      overview: p.overview || str(ts && ts.overview, 800), episodes: list,
    };
  }
  async function season(rk, n, fast = false) {
    if (plex && plex.configured) {
      const p = await plex.season(rk, n);
      if (!p) return null;
      const s = await plex.show(rk);
      const tid = s && num(s.tmdb);
      if (!tid) return p;
      if (fast) return { ...p, pending: true };
      return mergePlexSeason(p, tid, n);
    }
    const s = await show(rk);
    if (!s) return null;
    const own = s.tvdb ? await cached(`o${s.tvdb}`, 2 * 60e3, () => getJ(`/api/tv/ownership/${s.tvdb}?title=${encodeURIComponent(s.title)}${s.year ? `&year=${s.year}` : ''}`, { timeout: 20000 })) : null;
    const eps = (own && own.episodes) || {};
    const tm = s.tmdb ? await cached(`ts${s.tmdb}`, 10 * 60e3, () => getJ(`/api/tv/seasons/${s.tmdb}`, { timeout: 25000 })) : null;
    const ts = ((tm && tm.seasons) || []).find((x) => x && x.season_number === n);
    const list = ((ts && ts.episodes) || []).map((e) => {
      const en = num(e.episode_number); if (en == null) return null;
      const o = eps[`s${n}e${en}`];
      return {
        n: en, title: str(e.name || e.title, 160), air: str(e.air_date, 10), runtime: num(e.runtime) || (o && num(o.runtime)) || null,
        overview: str(e.overview, 600), still: tmdbImg(e.still_path, 'w300'), rk: o && o.owned && RK.test(String(o.rating_key)) ? String(o.rating_key) : '',
      };
    }).filter(Boolean);
    // Luma's ownership index can name another library's copy of the show. When Plex says this show has the season but
    // the index has none of it, ask Luma for each episode of this show (its per-episode lookup, a few at a time).
    const plexSeason = s.seasons.find((x) => x.n === n);
    if (!fast && plexSeason && plexSeason.count > 0 && !list.some((e) => e.rk)) {
      const todo = list.slice(0, 40);
      for (let i = 0; i < todo.length; i += 4) {
        await Promise.all(todo.slice(i, i + 4).map(async (e) => {
          const d = await cached(`e${rk}.${n}.${e.n}`, 5 * 60e3, () => getJ(`/api/tv/episodes?show_rating_key=${rk}&season=${n}&episode=${e.n}`, { timeout: 15000 }));
          const k = d && d.success && d.episode && String(d.episode.rating_key || '');
          if (k && RK.test(k)) e.rk = k;
        }));
      }
    }
    // Plex has episodes TMDb doesn't list: show them from ownership alone
    for (const [k, o] of Object.entries(eps)) {
      const m = k.match(/^s(\d+)e(\d+)$/);
      if (!m || Number(m[1]) !== n || list.some((e) => e.n === Number(m[2])) || !RK.test(String(o.rating_key))) continue;
      list.push({ n: Number(m[2]), title: `Episode ${m[2]}`, air: '', runtime: num(o.runtime), overview: '', still: '', rk: String(o.rating_key) });
    }
    list.sort((a, b) => a.n - b.n);
    const pending = fast && !!plexSeason && plexSeason.count > 0 && !list.some((e) => e.rk);
    return { n, title: str(ts && ts.name, 60) || (n ? `Season ${n}` : 'Specials'), overview: str(ts && ts.overview, 800), episodes: list, ...(pending ? { pending: true } : {}) };
  }

  async function reviews(title, year, type, detail = false) { // detail (v2.9.273, the phone): whether one gives the story away
    const d = await getJ(`/api/reviews/top?title=${encodeURIComponent(title)}${year ? `&year=${year}` : ''}${type === 'tv' ? '&media_type=tv' : ''}`, { timeout: 12000 });
    if (!d) return null;
    return {
      reviews: (Array.isArray(d.reviews) ? d.reviews : []).slice(0, 12).map((r) => ({
        name: str(r.username || r.display_name, 80), pub: str(r.publication, 80), text: str(r.message, 900),
        fresh: r.fresh === true, rotten: r.fresh === false, top: !!r.top_critic, critic: r.kind === 'critic', date: str(r.date, 10), score: str(r.score_text, 20),
        ...(detail && r.has_spoilers ? { spoilers: true } : {}),
      })).filter((r) => r.text),
    };
  }

  // ---------- v2.9.274: file info, Fix Match, and dismissing a missing movie (the phone) ----------
  async function fileInfo(rk) {
    const d = await getJ(`/api/plex/file-info/${rk}`, { timeout: 20000 });
    if (!d || !Array.isArray(d.versions)) return null;
    const res = (v) => { const r = String(v.resolution || '').toLowerCase(); return r === '4k' ? '4K' : /^\d+$/.test(r) ? `${r}p` : r ? r.toUpperCase() : v.height ? `${v.height}p` : ''; };
    const list = (l) => (Array.isArray(l) ? l : []).map((s) => ({ name: str(s && s.display, 160), sel: !!(s && s.selected), def: !!(s && s.default), forced: !!(s && s.forced), external: !!(s && s.external) })).filter((s) => s.name);
    const tracks = (l) => { const a = list(l); const on = a.some((s) => s.sel) ? 'sel' : 'def'; let one = false; return a.map(({ sel, def, ...s }) => { const hit = !one && (on === 'sel' ? sel : def); one = one || hit; return { ...s, on: hit }; }); };
    return {
      library: str(d.library, 60),
      versions: d.versions.slice(0, 10).map((v) => ({
        resolution: res(v), size: num(v.size_bytes) || 0, kbps: num(v.bitrate_kbps) || 0, ms: num(v.duration_ms) || 0, container: str(v.container, 12),
        parts: (Array.isArray(v.parts) ? v.parts : []).slice(0, 10).map((p) => ({ path: str(p.path, 600), video: tracks(p.video_streams), audio: tracks(p.audio_streams), subs: tracks(p.subtitle_streams) })),
      })),
    };
  }
  // The matches Plex offered, by an id of ours: a change names one of them, and a poster is only ever one of theirs.
  const matches = new Map();
  const matchId = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  function matchPoster(id, u) {
    let x; try { x = new URL(String(u || ''), 'http://luma'); } catch { return ''; }
    if (x.host === 'luma') return plexImg(String(u), 150);
    const own = tmdbImg(x.searchParams.get('url') || '', 'w185');
    if (own) return own;
    return x.protocol === 'https:' && x.host === 'images.plex.tv' ? `/api/luma/img/match/${id}` : '';
  }
  async function matchSearch(rk, title, year) {
    const d = await getJ(`/api/plex/match/${rk}/search?title=${encodeURIComponent(title)}${year ? `&year=${year}` : ''}`, { timeout: 50000, retry: false });
    if (!d || !Array.isArray(d.results)) return null;
    return { results: d.results.filter((r) => r && r.guid && r.name).map((r) => {
      const id = matchId(`${rk}|${r.guid}`);
      const poster = matchPoster(id, r.thumb);
      matches.delete(id);
      matches.set(id, { rk: String(rk), guid: String(r.guid), name: str(r.name, 300), year: num(r.year), art: poster.includes('/img/match/') ? String(r.thumb) : '' });
      if (matches.size > 300) matches.delete(matches.keys().next().value);
      return { id, name: str(r.name, 200), year: num(r.year), poster, current: r.current === true };
    }) };
  }
  // What this server remembers of a title; the TMDB pages too, as one of them may have led to it.
  function forgetTitle(rk) {
    if (plex && typeof plex.forget === 'function') plex.forget(rk);
    for (const k of cache.keys()) if (k === `m${rk}` || k === `s${rk}` || k === 'lumaHome' || k === 'home' || /^(TM|TT|po\.)/.test(k)) cache.delete(k);
  }
  async function matchApply(j) {
    const m = SID.test(String(j.id || '')) ? matches.get(j.id) : null;
    if (!m || m.rk !== String(j.rk)) return { status: 410, j: { ok: false, error: 'Search again, then pick a match' } };
    const r = await up(`/api/plex/match/${m.rk}/apply`, { method: 'POST', body: { guid: m.guid, name: m.name, ...(m.year ? { year: m.year } : {}) }, timeout: 90000 });
    forgetTitle(m.rk);
    if (!r.ok || !r.j || !r.j.ok) return { status: 502, j: { ok: false, error: str(r.j && r.j.error, 160) || 'Plex didn\u2019t change the match' } };
    // Plex fills in the artwork and ids a little later
    for (const s of [15, 60]) setTimeout(() => forgetTitle(m.rk), s * 1000).unref();
    return { status: 200, j: { ok: true } };
  }
  const matchArt = (res, id) => outsideArt(res, (matches.get(id) || {}).art);
  // a picture from an address this server chose, never one the browser sent
  async function outsideArt(res, url) {
    if (!url) { send(res, 404, { ok: false }); return; }
    try {
      const r = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'image/*' } });
      const type = r.headers.get('content-type') || '';
      const b = r.ok && /^image\/(jpeg|png|webp)\b/.test(type) ? Buffer.from(await r.arrayBuffer()) : null;
      if (!b || b.length > 2e6) { send(res, 502, { ok: false }); return; }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': b.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      res.end(b);
    } catch { if (!res.headersSent) send(res, 502, { ok: false }); }
  }
  async function dismissMissing(j) {
    if (!okId(j.tmdb)) return { status: 400, j: { ok: false } };
    const r = await up('/api/rails/what-youre-missing/dismiss', { method: 'POST', body: { tmdb_id: j.tmdb }, timeout: 15000 });
    if (!r.ok || !r.j || !r.j.ok) return { status: 502, j: { ok: false, error: 'Luma couldn\u2019t hide it' } };
    for (const k of cache.keys()) if (k === 'lumaHome' || k.startsWith('wym.')) cache.delete(k);
    return { status: 200, j: { ok: true } };
  }

  // ---------- v2.9.275: what is playing in each room and on friends' TVs, and this phone's notifications ----------
  const YT = /^https:\/\/(?:img\.youtube\.com|i\.ytimg\.com)\/vi\/([\w-]{11})\/\w+\.jpg$/;
  const playArt = (u) => plexImg(u, 150) || tmdbImg(u, 'w185') || (YT.test(u || '') ? `/api/luma/img/yt/${YT.exec(u)[1]}` : '');
  const rkIn = (u) => { const x = /^\/library\/metadata\/(\d{1,9})\//.exec(u || ''); return x ? x[1] : ''; };
  const times = (pos, dur) => ({ pos: Math.max(0, num(pos) || 0), dur: Math.max(0, num(dur) || 0) });
  function plexPlay(s) {
    const tv = s.type === 'episode';
    if (!tv && s.type !== 'movie') return { title: str(s.title, 160), sub: '', app: 'Plex', kind: '', rk: '', art: playArt(s.thumb), paused: s.state === 'paused', ...times(s.viewOffset / 1000, s.duration / 1000) };
    return { app: 'Plex', kind: tv ? 'show' : 'movie', rk: tv ? rkIn(s.grandparentThumb) : (/^\d{1,9}$/.test(s.ratingKey) ? String(s.ratingKey) : ''),
      title: str(tv ? s.grandparentTitle : s.title, 160), sub: tv ? [s.parentIndex && s.index ? `S${s.parentIndex} E${s.index}` : '', str(s.title, 120)].filter(Boolean).join(' \u00b7 ') : str(s.year, 4),
      art: playArt(tv ? s.grandparentThumb || s.thumb : s.thumb), paused: s.state === 'paused', ...times(s.viewOffset / 1000, s.duration / 1000) };
  }
  function appPlay(a) {
    const app = str(a.appName, 40); const t = str(a.title, 160);
    const live = /^(watching live tv$|playing in\b)/i.test(t);
    return { app, kind: '', rk: '', title: (live ? 'Live TV' : t) || app || 'Playing', sub: str(a.subtitle, 120), art: playArt(a.thumb) || playArt(a.art), paused: a.state === 'paused', ...times(a.position, a.duration) };
  }
  const playing = () => cached('playing', 3000, async () => {
    const d = await getJ('/api/plex/sessions/active', { timeout: 20000, retry: false });
    if (!d || !Array.isArray(d.rooms) || !Array.isArray(d.unmatched)) return null; // Luma answers a failure with no unmatched list
    return {
      rooms: d.rooms.map((r) => ({ name: str(r.roomName, 60), play: r.session ? plexPlay(r.session) : r.activity ? appPlay(r.activity) : null })),
      friends: d.unmatched.map((s) => ({ name: str(s.userName, 60) || 'Someone', device: str(s.playerName, 60), play: plexPlay(s) })),
    };
  });

  // Only a browser maker's own push service: Luma posts to this address.
  const PUSH_HOST = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
  const pushEndpoint = (e) => { try { const u = new URL(e); return typeof e === 'string' && u.protocol === 'https:' && !u.port && !u.username && PUSH_HOST.test(u.hostname); } catch { return false; } };
  async function pushKey() {
    const d = await getJ('/api/push/vapid-key');
    return d && /^[\w-]{80,100}$/.test(d.publicKey || '') ? { key: d.publicKey } : null;
  }
  async function pushPost(what, j) {
    if (!pushEndpoint(j.endpoint)) return { status: 400, j: { ok: false } };
    const k = j.keys || {};
    if (what === 'subscribe' && !(/^[\w-]{80,100}=*$/.test(k.p256dh || '') && /^[\w-]{16,40}=*$/.test(k.auth || ''))) return { status: 400, j: { ok: false } };
    const r = await up(`/api/push/${what}`, { method: 'POST', body: { endpoint: j.endpoint, ...(what === 'subscribe' ? { keys: { p256dh: k.p256dh, auth: k.auth } } : {}) } });
    if (r.ok && r.j && (r.j.ok || r.j.success)) return { status: 200, j: { ok: true } };
    return { status: r.status === 404 || r.status === 429 ? r.status : 502, j: { ok: false, error: r.status === 429 ? 'Wait a minute, then try again' : 'Luma didn\u2019t answer' } };
  }

  // ---------- v2.9.273: people, for the phone's search and cast ----------
  async function people(q) {
    const d = await cached(`pq.${q.toLowerCase()}`, 10 * 60e3, () => getJ(`/search?q=${encodeURIComponent(q)}&type=person`, { timeout: 12000 }));
    if (!d || !Array.isArray(d.people)) return null;
    return { people: d.people.filter((p) => p && TID.test(String(p.id)) && p.name).slice(0, 12).map((p) => ({
      id: p.id, name: str(p.name, 80), known: str(p.known_for_department, 30), photo: tmdbImg(p.profile_path, 'w185'),
      titles: (Array.isArray(p.known_for) ? p.known_for : []).map((k) => str(k && (k.title || k.name), 60)).filter(Boolean).slice(0, 2).join(', '),
    })) };
  }
  // A cast member's TMDB id: from that title's own credits (two people can share a name), else the one person with exactly that name.
  async function personId(name, kind, tmdb) {
    const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const same = (p) => p && fold(p.name) === fold(name) && TID.test(String(p.id));
    if (tmdb) {
      const t = await cached(`pc.${kind}${tmdb}`, 30 * 60e3, () => getJ(`/api/${kind === 'show' ? 'tv' : 'movie'}/${tmdb}`, { timeout: 12000 }));
      const c = (t && t.credits) || {};
      const hit = [...(c.cast || []), ...(c.crew || []), ...((t && t.created_by) || [])].find(same);
      if (hit) return hit.id;
    }
    const d = await people(name);
    const hits = ((d && d.people) || []).filter(same);
    return hits.length ? hits[0].id : null;
  }
  async function person(id) {
    const d = await cached(`pp.${id}`, 30 * 60e3, () => getJ(`/api/tmdb/person_by_id/${id}/credits`, { timeout: 25000 }));
    if (!d || !Array.isArray(d.credits) || !d.person) return null;
    const p = d.person;
    const list = d.credits.filter((c) => c && c.title && TID.test(String(c.tmdb_id))).slice(0, 300);
    const batch = (tv) => list.filter((c) => (c.media_type === 'tv') === tv).map((c) => ({ title: c.title, year: c.year, tmdb_id: c.tmdb_id }));
    // which of them are in Plex; without an answer the page still shows, with no marks
    const own = await cached(`po.${id}`, 60e3, async () => {
      const r = await up('/api/check-ownership-batch', { method: 'POST', body: { movies: batch(false), tv: batch(true) }, timeout: 15000 }).catch(() => null);
      return r && r.ok && r.j && !r.j.degraded ? r.j.results : null;
    });
    return {
      id: Number(id), name: str(p.name, 80), known: str(p.known_for, 30), photo: tmdbImg(p.profile_url, 'w185'), bio: str(p.biography, 4000),
      born: str(p.birthday, 10), died: str(p.deathday, 10), place: str(p.birthplace, 80),
      credits: list.map((c) => {
        const tv = c.media_type === 'tv';
        const o = own && own[`${tv ? 'tv' : 'movie'}:${String(c.title).toLowerCase()}_${c.year || ''}`];
        const rk = o && o.owned && RK.test(String(o.rating_key)) ? String(o.rating_key) : '';
        const self = c.credit_type === 'cast' && /^(self|himself|herself|themselves)\b/i.test(c.role || '');
        return { kind: tv ? 'show' : 'movie', tmdb: c.tmdb_id, rk, title: str(c.title, 200), year: num(c.year), role: str(c.role, 80), poster: tmdbImg(c.poster_url, 'w342'),
          in: [self ? 'self' : c.credit_type === 'cast' ? 'acting' : c.directed ? '' : 'crew', c.directed ? 'directing' : ''].filter(Boolean) };
      }),
    };
  }

  // ---------- playback ----------
  // Public rooms for the panel: ids and names only. The device host stays on the server
  // so Play/Shuffle can send Luma UI's client_ip without exposing an address to the browser.
  function mapRooms(d, { hosts = false } = {}) {
    const def = (d.defaultPlaybackTarget && d.defaultPlaybackTarget.roomId) || '';
    return {
      rooms: (Array.isArray(d.rooms) ? d.rooms : []).filter((r) => r && ROOM_ID.test(String(r.id))).map((r) => ({
        id: String(r.id), name: str(r.name, 60) || 'TV', default: String(r.id) === def,
        devices: (Array.isArray(r.devices) ? r.devices : []).filter((x) => x && ROOM_ID.test(String(x.id))).map((x) => ({
          id: String(x.id), available: !!(x.host || x.available),
          ...(hosts ? { host: typeof x.host === 'string' ? x.host : '' } : {}),
          services: (Array.isArray(x.services) ? x.services : []).filter((s) => s && ROOM_ID.test(String(s.id))).map((s) => ({ id: String(s.id), type: s.type === 'plex' ? 'plex' : 'kodi' })),
        })),
      })),
    };
  }
  async function rooms() {
    const d = await getJ('/api/settings/rooms', { timeout: 10000 });
    if (!d) return null;
    return mapRooms(d);
  }
  async function roomsForPlay() {
    const d = await getJ('/api/settings/rooms', { timeout: 10000 });
    if (!d) return null;
    return mapRooms(d, { hosts: true });
  }
  async function resume(rk) {
    const d = await getJ(`/api/plex/resume_info/${rk}`, { timeout: 8000 });
    if (!d) return { resume: false, offset: 0, at: '' };
    return { resume: !!d.has_resume_point && num(d.offset_ms) > 0, offset: num(d.offset_ms) || 0, at: str(d.time_string, 12) };
  }
  // The room's TV as Luma's own Play sends it: room, device and service ids from Luma's room settings.
  async function target(body) {
    const rs = await roomsForPlay();
    const r = rs && rs.rooms.find((x) => x.id === String(body.room));
    if (!r) return { err: { status: 404, j: { ok: false, error: 'Unknown room' } } };
    const dev = r.devices.find((d) => d.id === body.device) || r.devices.find((d) => d.available && d.services.some((s) => s.type === 'plex')) || r.devices.find((d) => d.available);
    if (!dev || !dev.available) return { err: { status: 409, j: { ok: false, error: `${r.name} is not set up` } } };
    const svc = dev.services.find((s) => s.id === body.service) || dev.services.find((s) => s.type === 'plex') || dev.services[0];
    return { r, ids: { room_id: r.id, device_id: dev.id, ...(svc ? { service_id: svc.id } : {}) }, client_ip: dev.host || '' };
  }
  // Same POST /api/player/play body Luma's PlaybackModal initiatePlayback / startPlayback sends.
  // client_ip is the device host from Luma's room settings, never an address from the browser.
  function playPayload(t, rk, offset, playQueueId) {
    const out = {
      rating_key: Number(rk),
      client_ip: t.client_ip || '',
      room_id: t.ids.room_id,
      resume_offset: offset,
    };
    if (playQueueId != null) out.play_queue_id = playQueueId;
    if (t.ids.device_id) out.device_id = t.ids.device_id;
    if (t.ids.service_id) out.service_id = t.ids.service_id;
    return out;
  }
  async function playOn(r, out, what) {
    const res = await up('/api/player/play', { method: 'POST', body: out, timeout: 120000 });
    const j = res.j || {};
    if (res.ok && j.success !== false) return { status: 200, j: { ok: true, room: r.name } };
    return { status: res.status && res.status < 500 ? res.status : 502, j: { ok: false, room: r.name, error: str(j.message || j.error, 160) || `Couldn't ${what} in ${r.name}` } };
  }
  async function play(body) {
    const rk = String(body.rk || ''); const room = String(body.room || '');
    if (!RK.test(rk) || !ROOM_ID.test(room)) return { status: 400, j: { ok: false } };
    const off = body.offset == null ? 0 : Number(body.offset);
    if (!Number.isInteger(off) || off < 0 || off > 1e9) return { status: 400, j: { ok: false } };
    const t = await target(body); if (t.err) return t.err;
    log.log && log.log(`[luma] play ${rk} -> ${t.r.name}`);
    return playOn(t.r, playPayload(t, rk, off), 'play');
  }
  // Shuffle a show or season the way Luma's own UI does it (PlaybackModal proceedAfterServiceSelect
  // + initiatePlayback): POST /api/plex/playqueue { rating_key, shuffle: true }, then POST /api/player/play
  // with rating_key, client_ip (the room device host), room_id, resume_offset 0, play_queue_id, device_id
  // and service_id. /api/player/play runs Luma's wake (Harmony/ADB/WoL) and Plex client launch. The
  // browser still only sends rk and room.
  async function shuffle(body) {
    const rk = String(body.rk || ''); const room = String(body.room || '');
    if (!RK.test(rk) || !ROOM_ID.test(room) || Object.keys(body).some((k) => k !== 'rk' && k !== 'room')) return { status: 400, j: { ok: false } };
    const t = await target(body); if (t.err) return t.err;
    const q = await up('/api/plex/playqueue', { method: 'POST', body: { rating_key: Number(rk), shuffle: true }, timeout: 20000 });
    const pq = q.j || {};
    const id = Number(pq.play_queue_id);
    if (!q.ok || pq.success === false || !Number.isInteger(id) || id < 1) return { status: q.status === 404 ? 501 : 502, j: { ok: false, room: t.r.name, error: q.status === 404 ? 'Shuffle is not available' : `Couldn't shuffle in ${t.r.name}` } };
    log.log && log.log(`[luma] shuffle ${rk} pq=${id} -> ${t.r.name}`);
    return playOn(t.r, playPayload(t, rk, 0, id), 'shuffle');
  }
  // What Shuffle would send, without creating a play queue or starting playback.
  async function shufflePlan(body) {
    const rk = String(body.rk || ''); const room = String(body.room || '');
    if (!RK.test(rk) || !ROOM_ID.test(room) || Object.keys(body).some((k) => k !== 'rk' && k !== 'room')) return { status: 400, j: { ok: false } };
    const t = await target(body); if (t.err) return t.err;
    const play = playPayload(t, rk, 0, 0);
    delete play.play_queue_id;
    return {
      status: 200,
      j: {
        ok: true, dryRun: true, room: t.r.name,
        playqueue: { method: 'POST', path: '/api/plex/playqueue', body: { rating_key: Number(rk), shuffle: true } },
        play: { method: 'POST', path: '/api/player/play', body: { ...play, play_queue_id: 'from /api/plex/playqueue' } },
      },
    };
  }

  // ---------- v2.9.259: Activity and Watchlist (the More page), read-only from Luma ----------
  // Activity: Luma's download queue (/api/downloads/queue) and the last 30 finished downloads (/api/downloads/history).
  // v2.9.272: cancel a download that hasn't finished. Luma decides whether it is one, and whether its partial files can go.
  const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  async function cancelDownload(j) {
    if (typeof j.hash !== 'string' || !HASH.test(j.hash)) return { status: 400, j: { ok: false } };
    const r = await up(`/api/downloads/cancel/${j.hash}`, { method: 'POST', body: {}, timeout: 120000 }).catch(() => null);
    cache.delete('act:q');
    if (r && r.ok && r.j && r.j.success) return { status: 200, j: { ok: true, filesDeleted: r.j.files_deleted === true } };
    return { status: r && r.status === 409 ? 409 : 502, j: { ok: false, error: str(r && r.j && r.j.error, 200) || 'Luma couldn\u2019t cancel the download' } };
  }

  // detail (v2.9.271, the phone): each one's file name and tracker too, and whether qBittorrent answered
  async function activity(detail = false) {
    const [q, h] = await Promise.all([
      cached('act:q', 4e3, () => getJ('/api/downloads/queue', { timeout: 8000 })).catch(() => null),
      cached('act:h', 30e3, () => getJ('/api/downloads/history?limit=30', { timeout: 10000 })).catch(() => null),
    ]);
    if (!q && !h) return null;
    const active = ((q && q.downloads) || []).map((d) => ({
      title: str(d.title || d.name, 200), year: num(d.year) || null, tmdb: num(d.tmdb_id) || null, kind: d.media_type === 'tv' ? 'show' : 'movie',
      progress: Math.max(0, Math.min(1, Number(d.progress) || 0)), eta: str(d.eta, 30), status: str(d.status, 20) || 'downloading',
      size: num(d.size_total) || 0, left: num(d.size_remaining) || 0, speed: num(d.speed) || 0, poster: tmdbImg(d.poster_path, 'w185'),
      ...(detail ? { hash: HASH.test(d.hash) ? d.hash : '', file: str(d.name, 300), tracker: str(d.tracker, 60) } : {}),
    })).filter((x) => x.title).slice(0, 40);
    const recent = ((h && h.history) || []).map((d) => ({
      title: str(d.tmdb_title || d.torrent_name, 200), year: num(d.tmdb_year) || null, tmdb: num(d.tmdb_id) || null, kind: d.media_type === 'tv' ? 'show' : 'movie',
      season: num(d.season), episode: num(d.episode), episodeTitle: str(d.episode_title, 120),
      at: num(d.completed_timestamp) ? num(d.completed_timestamp) * 1000 : null, origin: str(d.origin_label, 40), ok: d.success !== false,
      poster: tmdbImg(d.poster_path, 'w185'), ...(detail ? { file: str(d.torrent_name, 300), tracker: str(d.tracker, 60) } : {}),
    })).filter((x) => x.title).slice(0, 30);
    return { active, recent, ...(detail ? { unavailable: !q || q.unavailable === true } : {}) };
  }
  // Watchlist: the movies on Luma's watchlist (ids, then each one's TMDB card), and TV premieres: shows Luma follows whose series
  // or a new season starts in the next year (Luma's TV calendar, six 62-day windows), first episode not yet in the library.
  async function wlMovie(tid) {
    return cached(`WLM${tid}`, 6 * 3600e3, async () => {
      const t = await getJ(`/api/movie/${tid}`, { timeout: 12000 });
      if (!t || !(t.title || t.original_title)) return null;
      return { tmdb: Number(tid), title: str(t.title || t.original_title, 200), year: num(String(t.release_date || '').slice(0, 4)) || null, release: str(t.release_date, 10), poster: tmdbImg(t.poster_path, 'w342') };
    }, { stale: 48 * 3600e3 });
  }
  async function watchlistAll() {
    const ids = await cached('wl', 20e3, () => getJ('/api/movies/watchlist/tmdb-ids', { timeout: 8000 })).catch(() => null);
    const tids = ((ids && ids.tmdb_ids) || []).map(Number).filter((n) => TID.test(String(n))).slice(0, 120);
    const movies = [];
    for (let i = 0; i < tids.length; i += 6) {
      const part = await Promise.all(tids.slice(i, i + 6).map((t) => wlMovie(t).catch(() => null)));
      movies.push(...part.filter(Boolean));
    }
    const today = nyDay(Date.now());
    // a show that aired in the last 45 days is running all year (a weekly show's season number just rolls over): not a premiere
    const recentWin = await cached(`wlcal.prev.${today}`, 30 * 60e3, () => getJ(`/api/settings/tv/calendar?start=${addDays(today, -45)}&days=45`, { timeout: 15000 }), { stale: 12 * 3600e3 }).catch(() => null);
    const onAir = new Set(((recentWin && recentWin.episodes) || []).map((e) => String(e.series_id || e.tmdb_id || e.show)));
    const firsts = new Map();
    for (let w = 0; w < 6; w += 1) {
      const start = addDays(today, w * 62);
      const d = await cached(`wlcal.${start}`, 30 * 60e3, () => getJ(`/api/settings/tv/calendar?start=${start}&days=62`, { timeout: 15000 }), { stale: 12 * 3600e3 }).catch(() => null);
      for (const e of (d && d.episodes) || []) {
        if (Number(e.episode) !== 1 || e.downloaded || !e.air_date) continue;
        const k = String(e.series_id || e.tmdb_id || e.show);
        if (firsts.has(k) || onAir.has(k)) continue;
        firsts.set(k, {
          tmdb: num(e.tmdb_id) || null, title: str(e.show, 200), year: num(e.year) || null, season: num(e.season) || 1, airDate: str(e.air_date, 10),
          poster: tmdbImg(e.poster_path, 'w342'),
        });
      }
    }
    const tv = [...firsts.values()].sort((a, b) => (a.airDate < b.airDate ? -1 : a.airDate > b.airDate ? 1 : 0));
    return { movies, tv };
  }

  // ---------- v2.9.261: What you're missing, the full list (Luma v379 /api/rails/what-youre-missing/all) ----------
  // Every well-rated, released movie the library doesn't have (Luma leaves out owned, downloading, watchlisted and
  // dismissed ones). The rules come from the page: rating level, genre, decade and sort; the list is cached a minute per
  // query and handed out 60 at a time so the tablet never lays out a thousand posters at once.
  // v2.9.262: IMDb's rating and votes (Luma v381 builds the list from IMDb's datasets)
  // v2.9.262 (Luma v382): the list's own rules are Luma's settings (level 'list': no minimums sent); the others only tighten them
  const WYM_LEVELS = { list: null, great: [7.0, 25000], best: [7.5, 100000], top: [8.0, 200000] };
  const WYM_LANGS = new Set(['any', 'en', 'foreign']);
  const WYM_SORTS = new Set(['rating', 'votes', 'year', 'popular']);
  function listRules(r) {
    r = r && typeof r === 'object' ? r : {};
    return { minRating: Number(r.min_rating) || 6.5, minVotes: num(r.min_votes) || 25000,
      languages: (Array.isArray(r.languages) ? r.languages : ['en']).filter((x) => typeof x === 'string' && /^[a-z]{2}$/.test(x)).slice(0, 40) };
  }
  async function missingList(sp) {
    const level = sp.get('level') in WYM_LEVELS ? sp.get('level') : 'list';
    const language = WYM_LANGS.has(sp.get('language')) ? sp.get('language') : 'any';
    const lv = WYM_LEVELS[level];
    const sort = WYM_SORTS.has(sp.get('sort')) ? sp.get('sort') : 'rating';
    const genre = /^\d{1,6}$/.test(sp.get('genre') || '') ? sp.get('genre') : '';
    const decade = /^(19[0-9]|20[0-9])0$/.test(sp.get('decade') || '') ? sp.get('decade') : '';
    const offset = Math.max(0, Math.min(5000, num(sp.get('offset')) || 0));
    const limit = Math.max(1, Math.min(120, num(sp.get('limit')) || 60));
    const q = `${lv ? `min_rating=${lv[0]}&min_votes=${lv[1]}&` : ''}sort=${sort}&language=${language}${genre ? `&genre=${genre}` : ''}${decade ? `&decade=${decade}` : ''}`;
    const d = await cached(`wym.${q}`, 60e3, async () => { const r = await getJ(`/api/rails/what-youre-missing/all?${q}`, { timeout: 30000 }); return r && r.plex_ok !== false ? r : null; }, { stale: 6 * 3600e3 });
    if (!d || !Array.isArray(d.movies) || d.plex_ok === false) { cache.delete(`wym.${q}`); return null; }
    const items = d.movies.slice(offset, offset + limit).map((m) => ({
      tmdb: num(m.tmdb_id), title: str(m.title, 200), year: num(m.year) || null,
      rating: Math.round((Number(m.imdb_rating) || 0) * 10) / 10, votes: num(m.imdb_votes) || 0, poster: tmdbImg(m.poster_path, 'w342'),
    })).filter((m) => m.tmdb && m.title);
    return {
      items, total: num(d.total) || 0, offset, level, sort, genre, decade, language, building: !!d.building && !d.pool_size,
      rules: listRules(d.list_rules),
      genres: (d.genres || []).map((g) => ({ id: num(g.id), name: str(g.name, 30), count: num(g.count) || 0 })).filter((g) => g.id && g.name).slice(0, 20),
    };
  }

  // ---------- v2.9.145: Coming Soon, this week's episodes from Luma's TV calendar ----------
  // GET /api/settings/tv/calendar?start=<today in New York>&days=7 (tv_calendar.calendar: the shows in the
  // selected TV libraries, by air date). The raw week is cached 15 min (stale served up to 6 h while Luma is
  // away); day/time labels are worked out per request in America/New_York. Posters go through this server's
  // /api/luma/img/tmdb proxy, so the tablet never reaches TMDB or Luma itself. Never throws: a Luma that is
  // down, or that refuses the service key, yields { ok: false, items: [] } and the TV view just skips the rail.
  const TZ = 'America/New_York';
  const nyDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const nyHour = (t) => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(t)));
  const nyWeekday = (day) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${day}T12:00:00Z`));
  function nyTime(t) {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(t));
    const v = (k) => (p.find((x) => x.type === k) || {}).value || '';
    const mm = v('minute');
    return `${v('hour')}${mm && mm !== '00' ? `:${mm}` : ''} ${v('dayPeriod').toUpperCase()}`;
  }
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  const pad2 = (n) => String(n).padStart(2, '0');
  let csWhy = '';
  async function comingSoonWeek(start) {
    const path = `/api/settings/tv/calendar?start=${start}&days=7`;
    return cached(`cs.${start}`, 15 * 60e3, async () => {
      let r = await up(path, { timeout: 12000 });
      if (r.status === 0 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 350)); r = await up(path, { timeout: 12000 }); }
      if (!r.ok || !r.j || !Array.isArray(r.j.episodes)) {
        csWhy = r.status === 401 || r.status === 403 ? 'auth' : r.status === 404 ? 'unsupported' : 'unreachable';
        return null;
      }
      csWhy = '';
      return r.j.episodes.slice(0, 400);
    }, { stale: 6 * 3600e3 });
  }
  function comingSoonItems(eps, now) {
    const today = nyDay(now);
    const tomorrow = addDays(today, 1);
    const last = addDays(today, 6);
    const groups = new Map();
    for (const e of eps || []) {
      if (!e || typeof e !== 'object') continue;
      const show = str(e.show, 120); if (!show) continue;
      const stamp = typeof e.airstamp === 'string' && Number.isFinite(Date.parse(e.airstamp)) ? Date.parse(e.airstamp) : null;
      const day = stamp != null ? nyDay(stamp) : (typeof e.air_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.air_date) ? e.air_date : '');
      if (!day || day < today || day > last) continue;
      if (stamp != null && stamp < now - 3 * 3600e3) continue; // already aired earlier today
      const season = num(e.season); const ep = num(e.episode);
      const k = `${show}|${day}|${season}`;
      let g = groups.get(k);
      if (!g) {
        const tid = num(e.tmdb_id);
        g = { show, day, stamp, season, eps: [], tmdb: tid && TID.test(String(tid)) ? tid : null, poster: tmdbImg(e.poster_path, 'w342'), art: tmdbImg(e.backdrop_path, 'w780'), downloaded: true };
        groups.set(k, g);
      }
      if (stamp != null && (g.stamp == null || stamp < g.stamp)) g.stamp = stamp;
      g.eps.push({ n: ep, title: str(e.title, 160) });
      if (!e.downloaded) g.downloaded = false;
    }
    const out = [];
    for (const g of groups.values()) {
      g.eps.sort((a, b) => (a.n || 0) - (b.n || 0));
      const first = g.eps[0]; const lastEp = g.eps[g.eps.length - 1];
      const s = g.season != null ? `S${pad2(g.season)}` : '';
      const code = first.n == null ? s : g.eps.length > 1 ? `${s}E${pad2(first.n)}\u2013E${pad2(lastEp.n)}` : `${s}E${pad2(first.n)}`;
      const evening = g.stamp != null && nyHour(g.stamp) >= 17;
      const dayLabel = g.day === today ? (evening ? 'Tonight' : 'Today') : g.day === tomorrow ? 'Tomorrow' : nyWeekday(g.day);
      const time = g.stamp != null ? nyTime(g.stamp) : '';
      out.push({
        kind: 'tshow', rk: g.tmdb ? String(g.tmdb) : '', title: g.show, code,
        epTitle: g.eps.length > 1 ? `${g.eps.length} episodes` : first.title,
        date: g.day, day: dayLabel, time, when: time ? `${dayLabel} \u00b7 ${time}` : dayLabel,
        poster: g.poster, art: g.art, count: g.eps.length, downloaded: g.downloaded,
        _t: g.stamp != null ? g.stamp : Date.parse(`${g.day}T23:59:00Z`),
      });
    }
    out.sort((a, b) => a.date.localeCompare(b.date) || a._t - b._t || a.title.localeCompare(b.title));
    return out.slice(0, 30).map(({ _t, ...x }) => x);
  }
  async function comingSoon({ now = Date.now() } = {}) {
    const start = nyDay(now);
    let eps = null;
    try { eps = await comingSoonWeek(start); } catch { eps = null; }
    if (!Array.isArray(eps)) return { ok: false, start, days: 7, items: [], reason: csWhy || 'unreachable' };
    return { ok: true, start, days: 7, items: comingSoonItems(eps, now) };
  }

  // ---------- v2.9.271: the phone's TV calendar: the week (Sunday to Saturday, New York days) that holds a day, every show Luma follows ----------
  const EP_RANK = ['failed', 'missing', 'downloading', 'upcoming', 'unmonitored', 'downloaded']; // several episodes at once show the worst
  async function tvCalendar(day, now = Date.now()) {
    const today = nyDay(now);
    const d0 = day || today;
    const start = addDays(d0, -new Date(`${d0}T12:00:00Z`).getUTCDay());
    // asked from the day before to the day after: an air date can be a day off the New York one
    const d = await cached(`tvc.${start}`, 60e3, () => getJ(`/api/settings/tv/calendar?start=${addDays(start, -1)}&days=9`, { timeout: 15000 }));
    if (!d || !Array.isArray(d.episodes)) return null;
    const groups = new Map();
    for (const e of d.episodes) {
      const show = str(e && e.show, 120); if (!show) continue;
      const stamp = typeof e.airstamp === 'string' && Number.isFinite(Date.parse(e.airstamp)) ? Date.parse(e.airstamp) : null;
      const on = stamp != null ? nyDay(stamp) : str(e.air_date, 10);
      const aired = stamp != null ? stamp + (num(e.runtime) || 30) * 60e3 <= now : on < today;
      const state = e.downloaded ? 'downloaded' : e.grab === 'downloading' ? 'downloading' : !e.monitored ? 'unmonitored' : e.grab === 'failed' ? 'failed' : aired ? 'missing' : 'upcoming';
      const k = [e.series_id || show, on, e.season, stamp].join('|');
      if (!groups.has(k)) groups.set(k, { on, stamp, show, tmdb: num(e.tmdb_id) || null, season: num(e.season), poster: tmdbImg(e.poster_path, 'w185'), eps: [] });
      groups.get(k).eps.push({ n: num(e.episode), title: str(e.title, 160), state, quality: str(e.quality, 30) });
    }
    const list = [...groups.values()].sort((a, b) => (a.stamp ?? Infinity) - (b.stamp ?? Infinity) || a.show.localeCompare(b.show));
    const item = ({ stamp, show, tmdb, season: s, poster, eps }) => {
      eps.sort((a, b) => a.n - b.n);
      const last = eps[eps.length - 1];
      return { show, tmdb, poster, time: stamp != null ? nyTime(stamp) : '', state: EP_RANK.find((r) => eps.some((e) => e.state === r)), quality: eps[0].quality,
        code: `S${pad2(s ?? 0)}E${pad2(eps[0].n ?? 0)}${eps.length > 1 ? `\u2013E${pad2(last.n ?? 0)}` : ''}`, title: eps.length > 1 ? `${eps.length} episodes` : eps[0].title };
    };
    return { today, start, days: Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((x) => ({ day: x, items: list.filter((g) => g.on === x).map(item) })) };
  }

  // ---------- images ----------
  async function image(req, res, kind, sp) {
    if (kind === 'plex' && plex && plex.configured) return plex.image(req, res, sp);
    let path;
    if (kind === 'plex') {
      const u = sp.get('url') || ''; const w = sp.get('w') || '';
      if (!PLEX_IMG.test(u) || (w && !WIDTHS.has(w))) return false;
      path = `/api/img/plex?url=${encodeURIComponent(u)}${w ? `&w=${w}` : ''}`;
    } else {
      const p = sp.get('path') || ''; const s = sp.get('size') || 'w500';
      if (!TMDB_IMG.test(p) || !TMDB_SIZES.has(s)) return false;
      path = `/api/img/tmdb?path=${encodeURIComponent(p)}&size=${s}`;
    }
    let r; let done;
    try { ({ r, done } = await up(path, { raw: true, timeout: 20000 })); } catch { send(res, 502, { ok: false }); return true; }
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !/^image\//.test(ct)) { done(); try { await r.body?.cancel(); } catch { /* gone */ } send(res, r.status === 404 ? 404 : 502, { ok: false }); return true; }
    const h = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" };
    for (const k of IMG_PASS) { const v = r.headers.get(k); if (v) h[k] = v; }
    if (r.headers.get('content-encoding')) delete h['content-length'];
    if (!h['cache-control'] || /no-store|no-cache/.test(h['cache-control'])) h['cache-control'] = 'private, max-age=86400';
    res.writeHead(200, h);
    if (!r.body || req.method === 'HEAD') { done(); res.end(); return true; }
    const src = Readable.fromWeb(r.body);
    src.on('error', () => { try { res.destroy(); } catch { /* gone */ } });
    src.on('end', done);
    res.on('close', () => { done(); src.destroy(); });
    src.pipe(res);
    return true;
  }

  function send(res, code, body) {
    sendText(res, code, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  }
  function readBody(req, limit = 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { if (size > limit) return; size += c.length; if (size > limit) { reject(Object.assign(new Error('large'), { status: 413 })); return; } chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString()));
      req.on('error', reject);
    });
  }
  const reply = (res, v) => (v ? send(res, 200, v) : send(res, 502, { ok: false, error: 'Media is not reachable' }));

  // rest = the path after /api/luma. -> true when handled.
  async function handle(req, res, rest, search) {
    if (!apiKey) { send(res, 503, { ok: false, error: 'Media is not set up' }); return true; }
    if (search && search.length > 700) { send(res, 400, { ok: false }); return true; }
    const sp = new URLSearchParams(search || '');
    const m = req.method;
    let x;
    if (m === 'GET' || m === 'HEAD') {
      if ((x = rest.match(/^\/img\/(plex|tmdb)$/))) { if (!(await image(req, res, x[1], sp))) send(res, 400, { ok: false }); return true; }
      // v2.9.218: the tablet's trailer player streams a Plex trailer extra through the server (the Plex token never reaches the browser).
      if ((x = rest.match(/^\/trailer\/(\d{1,9})$/))) {
        if (!(plex && plex.configured && typeof plex.trailer === 'function')) { send(res, 404, { ok: false }); return true; }
        return plex.trailer(req, res, x[1]);
      }
      if (m === 'HEAD') return false;
      if (rest === '/home') { reply(res, await home({ fresh: sp.get('fresh') === '1' })); return true; }
      if (rest === '/luma-home') { reply(res, await lumaHome({ fresh: sp.get('fresh') === '1' })); return true; }
      if (rest === '/libraries') { reply(res, await libraries()); return true; }
      // Movies: the landing page's hero and rows, straight from Plex (nothing from Luma).
      if (rest === '/movies/search' || rest === '/movies/browse') {
        if (!(plex && plex.configured && typeof plex.moviesSearch === 'function')) { send(res, 503, { ok: false }); return true; }
        if (rest === '/movies/search') {
          const q = (sp.get('q') || '').trim();
          if (q.length > 100) { send(res, 400, { ok: false }); return true; }
          const v = await plex.moviesSearch(q).catch(() => null);
          v ? send(res, 200, v) : send(res, 502, { ok: false }); return true;
        }
        const sort = parseSort(sp.get('sort') || 'title');
        const offset = Number(sp.get('offset') || 0); const limit = Number(sp.get('limit') || 40);
        if (!sort || !Number.isFinite(offset) || offset < 0 || offset > 1e6 || !Number.isFinite(limit)) { send(res, 400, { ok: false }); return true; }
        const library = (sp.get('library') || '').trim(); const genre = (sp.get('genre') || '').trim();
        if (library.length > 80 || genre.length > 60) { send(res, 400, { ok: false }); return true; }
        const v = await plex.moviesBrowse({ sort, dir: parseDir(sp.get('direction'), sort), offset, limit, library, genre }).catch(() => null);
        v ? send(res, 200, v) : send(res, library ? 404 : 502, { ok: false }); return true;
      }
      if (rest === '/movies/facets') {
        if (!(plex && plex.configured && typeof plex.moviesFacets === 'function')) { send(res, 503, { ok: false }); return true; }
        const v = await plex.moviesFacets().catch(() => null); // v2.9.258: not cached here, so a library switched off in Settings leaves at once (the indexes are cached)
        v ? send(res, 200, v) : send(res, 502, { ok: false }); return true;
      }
      if (rest === '/movies/home') { if (!(plex && plex.configured && typeof plex.moviesHome === 'function')) { send(res, 503, { ok: false }); return true; } const v = await plex.moviesHome().catch(() => null); v ? send(res, 200, v) : send(res, 502, { ok: false }); return true; }
      // v2.9.223: the Media hub and the TV Shows page, from Plex directly (On Deck with episodes, TV browse and search).
      if (rest === '/hub' || rest === '/tv/home') {
        const fn = rest === '/hub' ? 'hub' : 'tvHome';
        if (!(plex && plex.configured && typeof plex[fn] === 'function')) { send(res, 503, { ok: false }); return true; }
        const v = await cached(rest, 15e3, () => plex[fn](), { stale: 6 * 3600e3 }).catch(() => null);
        v ? send(res, 200, v) : send(res, 502, { ok: false }); return true;
      }
      // v2.9.314: the phone's Home. What is in progress, last watched first, as Plex has it now (/hub and /luma-home may answer with an older list).
      if (rest === '/continue') {
        if (!(plex && plex.configured && typeof plex.onDeck === 'function')) { send(res, 503, { ok: false }); return true; }
        const v = await plex.onDeck(60).catch(() => null);
        v ? send(res, 200, { ok: true, items: v }) : send(res, 502, { ok: false }); return true;
      }
      if (rest === '/tv/search' || rest === '/tv/browse') {
        if (!(plex && plex.configured)) { send(res, 503, { ok: false }); return true; }
        const v = rest === '/tv/search' ? await plex.tvSearch(sp.get('q') || '').catch(() => null)
          : await plex.tvBrowse({ sort: sp.get('sort'), dir: sp.get('dir'), offset: sp.get('offset'), limit: sp.get('limit') }).catch(() => null);
        v ? send(res, 200, v) : send(res, 502, { ok: false }); return true;
      }
      if (rest === '/coming-soon') { send(res, 200, await comingSoon()); return true; }
      if (rest === '/genres') {
        const library = LIB_NAME(sp.get('library') || '');
        if (sp.has('library') && !library) { send(res, 400, { ok: false }); return true; }
        reply(res, await genres({ library })); return true;
      }
      if (rest === '/library') {
        const name = LIB_NAME(sp.get('name') || '');
        const offset = Number(sp.get('offset') || 0); const limit = Number(sp.get('limit') || 48);
        const letter = sp.has('letter') ? parseLetter(sp.get('letter')) : '';
        const genre = sp.has('genre') ? GENRE_NAME(sp.get('genre') || '') : '';
        const sort = parseSort(sp.get('sort') || 'title');
        const dir = parseDir(sp.get('direction') || sp.get('dir'), sort);
        if (sp.has('letter') && !letter) { send(res, 400, { ok: false }); return true; }
        if (sp.has('genre') && !genre) { send(res, 400, { ok: false }); return true; }
        if (sp.has('sort') && !parseSort(sp.get('sort'))) { send(res, 400, { ok: false }); return true; }
        if (sp.has('direction') && !/^(asc|desc)$/i.test(sp.get('direction') || '')) { send(res, 400, { ok: false }); return true; }
        if (!name || !Number.isFinite(offset) || offset < 0 || offset > 1e6 || !Number.isFinite(limit)) { send(res, 400, { ok: false }); return true; }
        if (letter && sort !== 'title') { send(res, 400, { ok: false }); return true; }
        reply(res, letter ? await letterPage({ name, letter, limit, genre, sort, dir }) : await browse({ name, offset, limit, genre, sort, dir })); return true;
      }
      if (rest === '/search') {
        const q = (sp.get('q') || '').trim();
        if (!q) { send(res, 200, { results: [] }); return true; }
        if (q.length > 100) { send(res, 400, { ok: false }); return true; }
        reply(res, await findAll(q)); return true;
      }
      if (rest === '/playing') { reply(res, await playing()); return true; }
      if (rest === '/push/key') { reply(res, await pushKey()); return true; }
      if ((x = rest.match(/^\/img\/yt\/([\w-]{11})$/))) { await outsideArt(res, `https://i.ytimg.com/vi/${x[1]}/hqdefault.jpg`); return true; }
      if ((x = rest.match(/^\/fileinfo\/(\d{1,9})$/))) { reply(res, await fileInfo(x[1])); return true; }
      if ((x = rest.match(/^\/match\/(\d{1,9})$/))) {
        const title = (sp.get('title') || '').trim(); const year = sp.get('year') || '';
        if (!title || title.length > 200 || (year && !/^(18|19|20)\d\d$/.test(year))) { send(res, 400, { ok: false }); return true; }
        reply(res, await matchSearch(x[1], title, year)); return true;
      }
      if ((x = rest.match(/^\/img\/match\/([a-f0-9]{16})$/))) { await matchArt(res, x[1]); return true; }
      if (rest === '/people') {
        const q = (sp.get('q') || '').trim();
        if (q.length < 2 || q.length > 100) { send(res, 400, { ok: false }); return true; }
        reply(res, await people(q)); return true;
      }
      if ((x = rest.match(/^\/person\/(\d{1,9})$/))) { reply(res, await person(x[1])); return true; }
      if (rest === '/person') {
        const name = (sp.get('name') || '').trim(); const kind = sp.get('kind'); const tmdb = sp.get('tmdb') || '';
        if (!name || name.length > 80 || !['movie', 'show'].includes(kind) || (tmdb && !TID.test(tmdb))) { send(res, 400, { ok: false }); return true; }
        const id = await personId(name, kind, tmdb);
        id ? reply(res, await person(id)) : send(res, 404, { ok: false }); return true;
      }
      if ((x = rest.match(/^\/tmovie\/(\d{1,9})$/))) { const v = await tmovie(x[1]); v ? send(res, 200, v) : send(res, 404, { ok: false }); return true; }
      if ((x = rest.match(/^\/tshow\/(\d{1,9})$/))) { const v = await tshow(x[1]); v ? send(res, 200, v) : send(res, 404, { ok: false }); return true; }
      if (rest === '/watchlist') { reply(res, await watchIds(sp.get('fresh') === '1')); return true; }
      if (rest === '/watchlist/profiles') { reply(res, await movieProfiles()); return true; }
      if (rest === '/tvoptions') { reply(res, await tvOptions()); return true; }
      if ((x = rest.match(/^\/tvseasons\/(\d{1,9})$/))) { reply(res, await tvSeasons(Number(x[1]))); return true; }
      if ((x = rest.match(/^\/tvstatus\/(\d{1,9})$/))) { reply(res, await tvStatus(Number(x[1]))); return true; }
      if (rest === '/sources' && sp.get('type') === 'tv') {
        const tid = sp.get('tmdb') || ''; const title = (sp.get('title') || '').trim(); const season = Number(sp.get('season'));
        if (!TID.test(tid) || Number(tid) < 1 || !title || title.length > 200 || !Number.isInteger(season) || season < 1 || season > 99) { send(res, 400, { ok: false }); return true; }
        reply(res, await tvSources(Number(tid), title, season, sp.get('episodes') === '1')); return true;
      }
      if (rest === '/sources') {
        const tid = sp.get('tmdb') || ''; const title = (sp.get('title') || '').trim(); const year = sp.get('year') || '';
        if (!TID.test(tid) || Number(tid) < 1 || !title || title.length > 200 || (year && !/^\d{4}$/.test(year))) { send(res, 400, { ok: false }); return true; }
        reply(res, await sources(Number(tid), title, year ? Number(year) : null)); return true;
      }
      if ((x = rest.match(/^\/movie\/(\d{1,9})\/similar$/))) {
        if (!(plex && plex.configured && typeof plex.similar === 'function')) { send(res, 200, { items: [] }); return true; }
        const v = await plex.similar(x[1]).catch(() => null); send(res, 200, v || { items: [] }); return true;
      }
      if (rest === '/ultrablur/image') {
        const corners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map((k) => String(sp.get(k) || '').trim().toLowerCase());
        if (!corners.every((c) => /^[0-9a-f]{6}$/.test(c))) { send(res, 400, { ok: false }); return true; }
        if (plex && plex.configured && typeof plex.ultraBlurImage === 'function') {
          await plex.ultraBlurImage(corners, res);
          return true;
        }
        const qs = `topLeft=${corners[0]}&topRight=${corners[1]}&bottomRight=${corners[2]}&bottomLeft=${corners[3]}`;
        let r; let done;
        try { ({ r, done } = await up(`/api/plex/ultrablur/image?${qs}`, { raw: true, timeout: 15000 })); } catch { send(res, 502, { ok: false }); return true; }
        const ct = r.headers.get('content-type') || '';
        if (!r.ok || !/^image\//.test(ct)) { done(); try { await r.body?.cancel(); } catch { /* gone */ } send(res, r.status === 404 ? 404 : 502, { ok: false }); return true; }
        res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
        if (!r.body || req.method === 'HEAD') { done(); res.end(); return true; }
        const src = Readable.fromWeb(r.body);
        src.on('error', () => { try { res.destroy(); } catch { /* gone */ } });
        src.on('end', done);
        res.on('close', () => { done(); src.destroy(); });
        src.pipe(res);
        return true;
      }
      if ((x = rest.match(/^\/ultrablur\/(\d{1,9})$/))) {
        let c = null;
        if (plex && plex.configured && typeof plex.ultraBlur === 'function') c = await plex.ultraBlur(x[1]).catch(() => null);
        if (!c) {
          const upc = await getJ(`/api/plex/ultrablur/${x[1]}`, { timeout: 6000 }).catch(() => null);
          if (upc && (upc.topLeft || upc.topRight || upc.bottomRight || upc.bottomLeft)) c = upc;
        }
        send(res, 200, c || { topLeft: null, topRight: null, bottomRight: null, bottomLeft: null });
        return true;
      }
      if ((x = rest.match(/^\/tmdb-colors\/(\d{1,9})$/))) {
        const type = sp.get('type') === 'tv' ? '?type=tv' : '';
        const upc = await getJ(`/api/tmdb/colors/${x[1]}${type}`, { timeout: 8000 }).catch(() => null);
        send(res, 200, upc && (upc.topLeft || upc.topRight || upc.bottomRight || upc.bottomLeft)
          ? upc : { topLeft: null, topRight: null, bottomRight: null, bottomLeft: null });
        return true;
      }
      if ((x = rest.match(/^\/movie\/(\d{1,9})$/))) { const v = await movie(x[1]); v ? send(res, 200, v) : send(res, 404, { ok: false }); return true; }
      if ((x = rest.match(/^\/show\/(\d{1,9})$/))) { const v = await show(x[1]); v ? send(res, 200, v) : send(res, 404, { ok: false }); return true; }
      if ((x = rest.match(/^\/show\/(\d{1,9})\/season\/(\d{1,3})$/))) { const v = await season(x[1], Number(x[2]), sp.get('fast') === '1'); v ? send(res, 200, v) : send(res, 404, { ok: false }); return true; }
      if (rest === '/reviews') {
        const title = (sp.get('title') || '').trim(); const year = sp.get('year') || '';
        if (!title || title.length > 200 || (year && !/^\d{4}$/.test(year))) { send(res, 400, { ok: false }); return true; }
        reply(res, await reviews(title, year, sp.get('type'), sp.get('detail') === '1')); return true;
      }
      if (rest === '/rooms') { reply(res, await rooms()); return true; }
      if (rest === '/tvsetup/scenes') { const r = await tvSetup(m, '/scenes'); send(res, r.status, r.j); return true; }
      if (rest === '/tvcalendar') {
        const week = sp.get('week') || '';
        if (week && !(/^20\d\d-\d\d-\d\d$/.test(week) && Number.isFinite(Date.parse(`${week}T12:00:00Z`)))) { send(res, 400, { ok: false }); return true; }
        reply(res, await tvCalendar(week)); return true;
      }
      if (rest === '/activity') { const v = await activity(sp.get('detail') === '1'); v ? send(res, 200, v) : send(res, 502, { ok: false }); return true; }
      if (rest === '/watchlist/all') { send(res, 200, await watchlistAll()); return true; }
      if (rest === '/missing') { const v = await missingList(sp); v ? send(res, 200, v) : send(res, 502, { ok: false }); return true; }
      if ((x = rest.match(/^\/resume\/(\d{1,9})$/))) { send(res, 200, await resume(x[1])); return true; }
      return false;
    }
    if (m === 'POST' && (rest === '/watchlist' || rest === '/grab' || rest === '/tvadd' || rest === '/cancel' || rest === '/match' || rest === '/dismiss' || /^\/push\/(subscribe|unsubscribe|test)$/.test(rest))) {
      let j;
      try { j = JSON.parse((await readBody(req)) || '{}'); } catch (e) { send(res, e.status || 400, { ok: false }); return true; }
      if (!j || typeof j !== 'object' || Array.isArray(j)) { send(res, 400, { ok: false }); return true; }
      const r = rest === '/grab' ? await grab(j) : rest === '/tvadd' ? await tvAdd(j) : rest === '/cancel' ? await cancelDownload(j) : rest === '/match' ? await matchApply(j) : rest === '/dismiss' ? await dismissMissing(j) : rest.startsWith('/push/') ? await pushPost(rest.slice(6), j) : await watchAdd(j);
      send(res, r.status, r.j);
      return true;
    }
    if (m === 'POST' && rest.startsWith('/tvsetup/')) { // app.js has checked that it comes from the house
      let j;
      try { j = JSON.parse((await readBody(req)) || '{}'); } catch (e) { send(res, e.status || 400, { ok: false }); return true; }
      const r = await tvSetup(m, rest.slice(8), j && typeof j === 'object' ? j : {});
      if (!r) return false;
      send(res, r.status, r.j); return true;
    }
    if (m === 'DELETE' && (x = rest.match(/^\/watchlist\/(\d{1,9})$/))) {
      if (Number(x[1]) < 1) { send(res, 400, { ok: false }); return true; }
      const r = await watchRemove(x[1]); send(res, r.status, r.j); return true;
    }
    if (m === 'POST' && (rest === '/play' || rest === '/shuffle')) {
      let j;
      try { j = JSON.parse((await readBody(req)) || '{}'); } catch (e) { send(res, e.status || 400, { ok: false }); return true; }
      if (!j || typeof j !== 'object' || Array.isArray(j)) { send(res, 400, { ok: false }); return true; }
      const r = rest === '/shuffle' ? await shuffle(j) : await play(j);
      send(res, r.status, r.j);
      return true;
    }
    return false;
  }

  // the first Media open is quick: the library index and home rows are read once shortly after start
  if (warm) {
    const boot = () => {
      if (plex && plex.configured) plex.warm().catch(() => {});
      else if (apiKey) home().catch(() => {});
    };
    const t = setTimeout(boot, plex && plex.configured ? 800 : 8000); if (t.unref) t.unref();
    const iv = setInterval(() => { home({ fresh: 'bg' }).catch(() => {}); }, 10 * 60e3); if (iv.unref) iv.unref();
  }

  return { handle, rooms, shuffle, shufflePlan, play, comingSoon, activity, watchlistAll, missingList, base: root, configured: !!apiKey };
}

module.exports = { createLuma };
