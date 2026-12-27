'use strict';
// v2.9.246: the Christmas wheel. One spin a day until Christmas picks the family's movie from the Plex "Christmas Hits" library.
// The wheel is the movies chosen in Settings > Media (settings.xmasWheel.movies, Plex rating keys), or, until any are chosen, the
// classics below (found in the library by title and year). A movie the wheel has picked this season comes off it. The picks are kept
// for the house in <dataDir>/xmas-wheel.json, so every tablet shows the same movie of the day; the server spins (a random movie), the
// tablet only animates the wheel to land on it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIBRARY = 'Christmas Hits';
// the classics, family first (title, year)
const CLASSICS = [
  ['Elf', 2003], ['Home Alone', 1990], ['A Christmas Story', 1983], ['Christmas Vacation', 1989], ["It's a Wonderful Life", 1946],
  ['The Polar Express', 2004], ['How the Grinch Stole Christmas', 2000], ['The Santa Clause', 1994], ['The Muppet Christmas Carol', 1992],
  ['Home Alone 2: Lost in New York', 1992], ['Miracle on 34th Street', 1947], ['Jingle All the Way', 1996], ['Arthur Christmas', 2011],
  ['White Christmas', 1954], ['Scrooged', 1988], ['The Christmas Chronicles', 2018], ['Gremlins', 1984], ['Rudolph the Red-Nosed Reindeer', 1964],
];
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RK_RE = /^\d{1,9}$/;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// days from day (YYYY-MM-DD) to Christmas of that year; negative after it
function daysToXmas(day) {
  const m = DAY_RE.exec(day); if (!m) return null;
  const a = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Math.round((Date.UTC(+m[1], 11, 25) - a) / 86400000);
}
// the season a day belongs to: its year (Dec), or the year before for early January
const seasonOf = (day) => { const m = DAY_RE.exec(day); return m ? (+m[2] === 1 ? +m[1] - 1 : +m[1]) : 0; };

function createXmasWheel({ dataDir, plex, settings, log = console }) {
  const file = path.join(dataDir, 'xmas-wheel.json');
  let mem = null;
  function load() {
    if (mem) return mem;
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && Array.isArray(j.picks)) mem = j; } catch { /* none yet */ }
    if (!mem) mem = { season: 0, picks: [] };
    return mem;
  }
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(mem), { mode: 0o600 }); fs.renameSync(tmp, file);
    } catch (e) { if (log && log.warn) log.warn(`xmas wheel save failed: ${e.message}`); }
  }
  // the picks of this day's season (a new season starts empty)
  function picksFor(day) {
    const st = load(); const season = seasonOf(day);
    if (st.season !== season) { st.season = season; st.picks = []; save(); }
    return st.picks;
  }

  async function library() {
    if (!plex || !plex.configured || typeof plex.browse !== 'function') return [];
    const r = await plex.browse({ name: LIBRARY, limit: 1000, sort: 'title' }).catch(() => null);
    return ((r && r.items) || []).filter((x) => x && RK_RE.test(String(x.rk))).map((x) => ({
      rk: String(x.rk), title: String(x.title || ''), year: Number(x.year || x.sub) || null, poster: x.poster || '', art: x.art || '', logo: x.logo || '',
    }));
  }
  function defaults(lib) {
    const out = [];
    for (const [t, y] of CLASSICS) {
      const n = norm(t);
      const hits = lib.filter((x) => norm(x.title) === n || norm(x.title).replace(/^national lampoon s /, '') === n);
      const hit = hits.find((x) => x.year === y) || (hits.length === 1 ? hits[0] : null) || hits[0];
      if (hit && !out.includes(hit)) out.push(hit);
    }
    return out;
  }
  const cfg = () => { const s = (settings && settings.get && settings.get()) || {}; return s.xmasWheel || { on: true, movies: [], dropWatched: true, dropLowRt: true }; };
  // a movie's Rotten Tomatoes score (critics, else audience) and whether the family watched it this season (since Nov 1), from Plex
  const facts = new Map(); // rk -> { at, rt, seen }
  async function factsOf(m) {
    const c = facts.get(m.rk);
    if (c && Date.now() - c.at < 20 * 60e3) return c;
    const [info, vs] = await Promise.all([
      plex && typeof plex.movie === 'function' ? plex.movie(m.rk).catch(() => null) : null,
      plex && typeof plex.viewState === 'function' ? plex.viewState(m.rk).catch(() => null) : null,
    ]);
    const r = (info && info.ratings) || {};
    const rt = r.rtc && r.rtc.score != null ? Number(r.rtc.score) : r.rta && r.rta.score != null ? Number(r.rta.score) : null;
    const rec = { at: Date.now(), rt: Number.isFinite(rt) ? rt : null, lastViewed: vs ? vs.lastViewedAt * 1000 : 0, year: info && info.year ? Number(info.year) : null };
    if (rec.year && !m.year) m.year = rec.year;
    facts.set(m.rk, rec);
    return rec;
  }
  // Nov 1 of the season: a movie watched since then is off the wheel
  const seasonStart = (day) => new Date(seasonOf(day), 10, 1).getTime();
  // the wheel today: movies picked on earlier days are off; (dropWatched) so are movies watched this season; (dropLowRt) the wheel keeps
  // only as many movies as there are spins left (today through Christmas Day), the lowest on Rotten Tomatoes coming off first.
  // Today's pick always stays. Each movie gets `out`: 'picked' | 'watched' | 'rt' | ''.
  async function lineup(day, all, picks) {
    const c = cfg();
    const mine = picks.find((p) => p.day === day);
    const earlier = new Map(picks.filter((p) => p.day !== day).map((p) => [p.rk, p.day]));
    const since = seasonStart(day);
    const list = await Promise.all(all.map(async (m) => { const f = await factsOf(m); return { ...m, rt: f.rt, picked: earlier.get(m.rk) || (mine && mine.rk === m.rk ? day : ''), out: '' }; }));
    for (const m of list) {
      if (earlier.has(m.rk)) m.out = 'picked';
      else if (c.dropWatched !== false && (!mine || mine.rk !== m.rk) && (facts.get(m.rk) || {}).lastViewed >= since) { m.out = 'watched'; m.watched = new Date(facts.get(m.rk).lastViewed).toISOString().slice(0, 10); }
    }
    const left = daysToXmas(day);
    if (c.dropLowRt !== false && left != null && left >= 0) {
      const live = list.filter((m) => !m.out);
      const keep = left + 1;
      if (live.length > keep) {
        const rank = live.slice().sort((a, b) => (mine && a.rk === mine.rk ? -1 : mine && b.rk === mine.rk ? 1 : (b.rt == null ? 50 : b.rt) - (a.rt == null ? 50 : a.rt)));
        for (const m of rank.slice(keep)) m.out = 'rt';
      }
    }
    return list;
  }
  async function wheelMovies(lib) {
    const want = cfg().movies || [];
    if (!want.length) return defaults(lib);
    const by = new Map(lib.map((x) => [x.rk, x]));
    return want.map((rk) => by.get(String(rk))).filter(Boolean);
  }
  // the movies a year is unknown for (the library list may carry none): read once from the movie's details
  async function withYears(list) {
    if (!plex || typeof plex.movie !== 'function') return list;
    await Promise.all(list.filter((x) => !x.year).map(async (x) => { const m = await plex.movie(x.rk).catch(() => null); if (m && m.year) x.year = Number(m.year) || null; }));
    return list;
  }

  async function view(day) {
    const c = cfg();
    const lib = await library();
    const all = await wheelMovies(lib);
    const picks = picksFor(day);
    const today = picks.find((p) => p.day === day) || null;
    return {
      ok: true, on: c.on !== false, day, daysLeft: daysToXmas(day), library: LIBRARY, found: lib.length > 0,
      movies: await lineup(day, all, picks),
      today: today ? { ...(all.find((x) => x.rk === today.rk) || lib.find((x) => x.rk === today.rk) || { rk: today.rk, title: today.title }), day } : null,
      picks: picks.slice().sort((a, b) => (a.day < b.day ? -1 : 1)),
    };
  }

  // spin: a random movie still on the wheel; again: replace today's pick (it goes back on the wheel)
  async function spin(day, { again = false } = {}) {
    const lib = await library();
    const all = await wheelMovies(lib);
    const picks = picksFor(day);
    const mine = picks.find((p) => p.day === day);
    if (mine && !again) return { ok: true, pick: all.find((x) => x.rk === mine.rk) || { rk: mine.rk, title: mine.title }, already: true };
    const live = (await lineup(day, all, picks)).filter((x) => !x.out);
    let left = live.filter((x) => !(mine && x.rk === mine.rk));
    if (!left.length) left = live;
    if (!left.length) return { ok: false, error: all.length ? 'Every movie on the wheel has been picked' : `No movies found in ${LIBRARY}` };
    const pick = left[crypto.randomInt(left.length)];
    const rest = picks.filter((p) => p.day !== day);
    rest.push({ day, rk: pick.rk, title: pick.title });
    load().picks = rest; save();
    await withYears([pick]);
    return { ok: true, pick };
  }
  function reset() { mem = { season: load().season, picks: [] }; save(); return { ok: true }; }

  return { view, spin, reset, library, defaults, _daysToXmas: daysToXmas };
}

module.exports = { createXmasWheel, daysToXmas, CLASSICS, LIBRARY };
