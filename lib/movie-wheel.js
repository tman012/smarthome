'use strict';
// v2.9.246 / v2.9.268: Movie Night, the Movie Wheel's year-round mode. The family builds tonight's wheel from a Plex movie library:
// genre, decade, actor, Rotten Tomatoes rating threshold (60%+, 70%+, 80%+, 90%+ — preferring RT critics, else RT audience, else Plex
// rating fallback) and unwatched only; the wheel is dealt a handful of random movies that match (Shuffle deals again) and the tablet
// spins it. Nothing is kept on the server: the choices live on the tablet.
//   options(library)        the movie libraries, and this one's genres and decades (with how many movies each)
//   actors(library, q)      actors of the library whose name matches (photo, Plex tag key)
//   deal(filters)           { total, movies: [up to n random matches] }
const crypto = require('crypto');
const { imgUrl } = require('./plex-lib');

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const LIB_RE = /^[\w .&'()-]{1,60}$/;
const GENRE_RE = /^[\w .&'-]{1,40}$/;
const XMAS_LIB_RE = /\b(christmas|xmas)\b/i;

function parseMinRating(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{1,3}$/.test(s)) return 0;
  const n = Number(s);
  return n >= 1 && n <= 100 ? n : 0;
}

function effectiveScore(it, rtVal) {
  if (typeof it.rt === 'number' && Number.isFinite(it.rt)) return it.rt;
  if (typeof rtVal === 'number' && Number.isFinite(rtVal)) return rtVal;
  const fb = Number(it.rating);
  if (Number.isFinite(fb) && fb > 0) return fb <= 10 ? Math.round(fb * 10) : Math.round(fb);
  return null;
}

function shuffleInPlace(a, limit = a.length) {
  const end = Math.min(limit, a.length);
  for (let i = 0; i < end; i++) {
    const j = i + crypto.randomInt(a.length - i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createMovieWheel({ plex, hiddenLibs = () => [], xmasMode = () => true }) {
  const ok = () => plex && plex.configured && typeof plex.wheelPool === 'function';

  async function libraries() {
    if (!ok()) return [];
    const r = await plex.libraries().catch(() => null);
    let h; try { h = hiddenLibs(); } catch { h = []; }
    const hid = new Set((Array.isArray(h) ? h : []).map((n) => String(n).toLowerCase()));
    let xm = true; try { xm = xmasMode() !== false; } catch { xm = true; }
    return ((r && r.libraries) || [])
      .filter((l) => l.kind === 'movie' && !hid.has(String(l.name).toLowerCase()) && (xm || !XMAS_LIB_RE.test(String(l.name))))
      .map((l) => l.name);
  }
  async function pick(name) {
    const libs = await libraries();
    const want = LIB_RE.test(String(name || '')) ? String(name) : '';
    return libs.find((l) => l.toLowerCase() === want.toLowerCase()) || libs.find((l) => l === 'Movies') || libs[0] || '';
  }

  async function options(library) {
    const libs = await libraries();
    const name = await pick(library);
    const pool = name ? await plex.wheelPool(name).catch(() => null) : null;
    const items = (pool && pool.items) || [];
    if (name && typeof plex.warmWheelRt === 'function' && items.some((it) => it.rt == null)) {
      plex.warmWheelRt(name);
    }
    const g = new Map(); const d = new Map();
    for (const it of items) {
      for (const x of it.genres || []) g.set(x, (g.get(x) || 0) + 1);
      if (it.year) { const dec = Math.floor(it.year / 10) * 10; d.set(dec, (d.get(dec) || 0) + 1); }
    }
    return {
      ok: true, libraries: libs, library: name, total: items.length,
      genres: [...g].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([name, n]) => ({ name, n })),
      decades: [...d].filter(([, n]) => n >= 3).sort((a, b) => b[0] - a[0]).map(([decade, n]) => ({ decade, n })),
    };
  }

  async function actors(library, q) {
    const name = await pick(library);
    const query = fold(q).trim();
    if (!name || query.length < 2) return { ok: true, actors: [] };
    const list = await plex.wheelActors(name).catch(() => []);
    const hits = [];
    for (const a of list) {
      const n = fold(a.name);
      const i = n.indexOf(query);
      if (i < 0) continue;
      // a match at the start of the name, or of the surname, first
      hits.push({ a, score: i === 0 ? 0 : n[i - 1] === ' ' ? 1 : 2 });
    }
    hits.sort((x, y) => x.score - y.score || x.a.name.localeCompare(y.a.name));
    return { ok: true, actors: hits.slice(0, 24).map((h) => h.a) };
  }

  async function deal(f = {}) {
    const name = await pick(f.library);
    if (!name) return { ok: false, error: 'No movie library in Plex' };
    const pool = await plex.wheelPool(name).catch(() => null);
    let items = (pool && pool.items) || [];
    const genre = GENRE_RE.test(String(f.genre || '')) ? fold(f.genre) : '';
    const decade = /^\d{4}$/.test(String(f.decade || '')) ? Number(f.decade) : 0;
    const minRating = parseMinRating(f.rated);
    if (genre) items = items.filter((it) => (it.genres || []).some((x) => fold(x) === genre));
    if (decade) items = items.filter((it) => it.year >= decade && it.year <= decade + 9);
    if (f.unwatched) items = items.filter((it) => !it.watched);
    if (/^\d{1,12}$/.test(String(f.actor || ''))) {
      const rks = new Set(await plex.wheelActorMovies(name, f.actor).catch(() => []));
      items = items.filter((it) => rks.has(String(it.rk)));
    }
    const n = Math.max(4, Math.min(16, Number(f.n) || 12));

    const rtMap = new Map();
    const peek = typeof plex.peekRtScore === 'function' ? plex.peekRtScore : () => undefined;
    const fetchRt = typeof plex.wheelRtScores === 'function' ? plex.wheelRtScores : null;

    if (minRating > 0 && items.length) {
      const missing = [];
      for (const it of items) {
        if (typeof it.rt === 'number' && Number.isFinite(it.rt)) continue;
        const p = peek(it.rk);
        if (p !== undefined) rtMap.set(String(it.rk), p);
        else missing.push(String(it.rk));
      }
      if (missing.length && fetchRt) {
        if (missing.length <= 240) {
          const fetched = await fetchRt(missing).catch(() => new Map());
          for (const [k, v] of fetched) rtMap.set(k, v);
        } else {
          // Cold cache on a large library: kick off full background warm and sample random batches right now so the wheel answers immediately.
          if (typeof plex.warmWheelRt === 'function') plex.warmWheelRt(name);
          const shuffled = shuffleInPlace(items.slice());
          const matched = [];
          const scanned = [];
          const BATCH = 60;
          for (let off = 0; off < shuffled.length && matched.length < n && off < BATCH * 6; off += BATCH) {
            const slice = shuffled.slice(off, off + BATCH);
            const need = slice.filter((it) => !(typeof it.rt === 'number' && Number.isFinite(it.rt)) && !rtMap.has(String(it.rk))).map((it) => String(it.rk));
            if (need.length) {
              const fetched = await fetchRt(need).catch(() => new Map());
              for (const [k, v] of fetched) rtMap.set(k, v);
            }
            for (const it of slice) {
              scanned.push(it);
              const s = effectiveScore(it, rtMap.get(String(it.rk)));
              if (s != null && s >= minRating) matched.push(it);
            }
          }
          const estTotal = scanned.length ? Math.max(matched.length, Math.round((matched.length / scanned.length) * items.length)) : matched.length;
          return {
            ok: true, library: name, total: estTotal,
            movies: matched.slice(0, n).map((it) => ({
              rk: String(it.rk), title: it.title, year: it.year || null, poster: imgUrl(it.thumb, 342),
              cr: it.cr || '', rt: effectiveScore(it, rtMap.get(String(it.rk))),
            })),
          };
        }
      }
      items = items.filter((it) => {
        const s = effectiveScore(it, rtMap.get(String(it.rk)));
        return s != null && s >= minRating;
      });
    }

    // a fair random handful (partial Fisher-Yates)
    const a = shuffleInPlace(items.slice(), n);
    return {
      ok: true, library: name, total: items.length,
      movies: a.slice(0, n).map((it) => {
        const rv = rtMap.has(String(it.rk)) ? rtMap.get(String(it.rk)) : peek(it.rk);
        return {
          rk: String(it.rk), title: it.title, year: it.year || null, poster: imgUrl(it.thumb, 342),
          cr: it.cr || '', rt: effectiveScore(it, rv),
        };
      }),
    };
  }

  return { options, actors, deal, libraries };
}

module.exports = { createMovieWheel, parseMinRating, effectiveScore };
