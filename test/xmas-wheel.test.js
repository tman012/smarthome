// v2.9.246: the Christmas Movie Wheel (lib/xmas-wheel.js): the classics found by title and year, a spin a day kept for the house,
// picked movies off the wheel, Spin again, a new season starting empty, the movies chosen in Settings, and the settings sanitizer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createXmasWheel, daysToXmas } = require('../lib/xmas-wheel');
const { clean } = require('../lib/settings');

const LIB = [
  ['1', 'Elf', 2003], ['2', 'Home Alone', 1990], ['3', 'Miracle on 34th Street', 1994], ['4', 'Miracle on 34th Street', 1947],
  ['5', 'A Christmas Story', 1983], ['6', 'Bad Santa', 2003], ['7', 'Gremlins', 1984],
].map(([rk, title, y]) => ({ rk, title, sub: String(y), poster: `/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F${rk}%2Fthumb%2F1&w=342` }));
const fakePlex = { configured: true, browse: async ({ name }) => (name === 'Christmas Hits' ? { items: LIB } : null), movie: async () => null };
function make(cfg = { on: true, movies: [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-'));
  const settings = { get: () => ({ xmasWheel: cfg }) };
  return { dir, w: createXmasWheel({ dataDir: dir, plex: fakePlex, settings, log: { warn() {} } }) };
}

test('days until Christmas', () => {
  assert.equal(daysToXmas('2026-12-10'), 15);
  assert.equal(daysToXmas('2026-12-24'), 1);
  assert.equal(daysToXmas('2026-12-25'), 0);
  assert.equal(daysToXmas('2026-12-26'), -1);
});

test('the classics are found by title and year (the 1947 Miracle, not the 1994 one); Bad Santa is not one of them', async () => {
  const { w } = make();
  const v = await w.view('2026-12-10');
  assert.equal(v.daysLeft, 15); assert.equal(v.on, true); assert.equal(v.found, true);
  const rks = v.movies.map((m) => m.rk);
  assert.ok(rks.includes('4') && !rks.includes('3'), 'Miracle on 34th Street (1947)');
  assert.ok(!rks.includes('6'));
  assert.deepEqual(rks.slice(0, 2), ['1', '2'], 'Elf, then Home Alone');
});

test('one spin a day, kept for the house: a second spin gives the same movie; Spin again picks another; an earlier pick is off the wheel', async () => {
  const { w, dir } = make();
  const a = await w.spin('2026-12-10');
  assert.ok(a.ok && a.pick.rk);
  const b = await w.spin('2026-12-10');
  assert.equal(b.pick.rk, a.pick.rk); assert.equal(b.already, true);
  const v = await w.view('2026-12-10');
  assert.equal(v.today.rk, a.pick.rk);
  assert.equal(v.movies.find((m) => m.rk === a.pick.rk).picked, '2026-12-10');
  for (let i = 0; i < 12; i++) assert.ok((await w.spin('2026-12-10', { again: true })).ok, 'Spin again always finds one');
  const again = await w.spin('2026-12-10', { again: true });
  const before = (await w.view('2026-12-10')).today.rk;
  assert.equal(again.pick.rk, before);
  // the next days never repeat a movie picked earlier
  const seen = new Set([before]);
  for (const d of ['2026-12-11', '2026-12-12', '2026-12-13']) { const r = await w.spin(d); assert.ok(!seen.has(r.pick.rk), `${d}: ${r.pick.rk} repeats`); seen.add(r.pick.rk); }
  // the picks are on disk
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'xmas-wheel.json'), 'utf8'));
  assert.equal(disk.picks.length, 4); assert.equal(disk.season, 2026);
  // when every movie has been picked, it says so
  for (const d of ['2026-12-14', '2026-12-15']) await w.spin(d);
  const done = await w.spin('2026-12-16');
  assert.equal(done.ok, false); assert.match(done.error, /Every movie/);
});

test('Spin again never gives the same movie back', async () => {
  const { w } = make();
  let last = (await w.spin('2026-12-10')).pick.rk;
  for (let i = 0; i < 20; i++) { const r = await w.spin('2026-12-10', { again: true }); assert.notEqual(r.pick.rk, last); last = r.pick.rk; }
});

test('a new season starts empty; Start over clears the picks', async () => {
  const { w } = make();
  await w.spin('2025-12-20');
  assert.equal((await w.view('2026-12-01')).picks.length, 0, '2026 starts empty');
  await w.spin('2026-12-01'); await w.spin('2026-12-02');
  assert.equal((await w.view('2027-01-01')).picks.length, 2, 'New Year still belongs to the 2026 season');
  w.reset();
  assert.equal((await w.view('2026-12-02')).picks.length, 0);
});

test('the movies chosen in Settings are the wheel (in that order); unknown ones are left out', async () => {
  const { w } = make({ on: false, movies: ['6', '7', '999'] });
  const v = await w.view('2026-12-10');
  assert.equal(v.on, false);
  assert.deepEqual(v.movies.map((m) => m.rk), ['6', '7']);
});

test('settings: the wheel is on unless switched off; movies are rating keys', () => {
  assert.deepEqual(clean({}).xmasWheel, { on: true, look: 'auto', xmasMode: true, dropWatched: true, dropLowRt: true, movies: [] });
  assert.deepEqual(clean({ xmasWheel: { on: false, look: 'cinema', xmasMode: false, dropLowRt: false, movies: ['12', 'x', '12', '<b>', 5] } }).xmasWheel, { on: false, look: 'cinema', xmasMode: false, dropWatched: true, dropLowRt: false, movies: ['12', '5'] });
  assert.equal(clean({ xmasWheel: { look: 'neon' } }).xmasWheel.look, 'auto');
});

// a Plex with Rotten Tomatoes scores and watch dates
function richPlex(rt, viewed) {
  return { configured: true, browse: async () => ({ items: LIB }), movie: async (rk) => ({ year: null, ratings: rt[rk] != null ? { rtc: { score: rt[rk] } } : {} }), viewState: async (rk) => ({ viewCount: viewed[rk] ? 1 : 0, lastViewedAt: viewed[rk] ? Math.floor(new Date(viewed[rk]).getTime() / 1000) : 0 }) };
}
function makeRich(rt, viewed, cfg = { on: true, movies: [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-'));
  return createXmasWheel({ dataDir: dir, plex: richPlex(rt, viewed), settings: { get: () => ({ xmasWheel: cfg }) }, log: { warn() {} } });
}
const RT = { 1: 85, 2: 66, 4: 96, 5: 87, 7: 87, 6: 30 };

test('a movie watched this season (since Nov 1) comes off the wheel; one watched last Christmas stays; it is never spun', async () => {
  const w = makeRich(RT, { 1: '2025-12-24T20:00:00', 2: '2026-12-06T20:00:00' });
  const v = await w.view('2026-12-10');
  const by = Object.fromEntries(v.movies.map((m) => [m.rk, m]));
  assert.equal(by['2'].out, 'watched', 'Home Alone, watched Dec 6');
  assert.equal(by['2'].watched, '2026-12-06');
  assert.equal(by['1'].out, '', 'Elf, watched last year, stays');
  assert.equal(by['4'].rt, 96);
  for (let i = 0; i < 15; i++) assert.notEqual((await w.spin('2026-12-10', { again: i > 0 })).pick.rk, '2');
});

test('the wheel keeps one movie for each spin left (today through Christmas Day): the lowest on Rotten Tomatoes come off; today\'s pick stays even if low', async () => {
  // Dec 23: 2 days left, 3 spins (23rd, 24th, 25th); 5 classics -> the 2 lowest (Home Alone 66, Elf 85) are off
  const w = makeRich(RT, {});
  let v = await w.view('2026-12-23');
  assert.deepEqual(v.movies.filter((m) => m.out === 'rt').map((m) => m.rk).sort(), ['1', '2']);
  assert.equal(v.movies.filter((m) => !m.out).length, 3);
  // the 24th: 2 spins left; the 23rd's pick is off as picked, so one more comes off
  const p23 = (await w.spin('2026-12-23')).pick.rk;
  assert.ok(['4', '5', '7'].includes(p23));
  v = await w.view('2026-12-24');
  assert.equal(v.movies.find((m) => m.rk === p23).out, 'picked');
  assert.equal(v.movies.filter((m) => !m.out).length, 2);
  // today's pick stays on the wheel though it would be cut
  const w2 = makeRich({ ...RT, 4: 5 }, {});
  let got = null;
  for (let i = 0; i < 40 && got !== '4'; i++) got = (await w2.spin('2026-12-20', { again: i > 0 })).pick.rk; // 6 spins left, 5 movies: no cut yet
  assert.equal(got, '4');
  const v2 = await w2.view('2026-12-20');
  assert.equal(v2.movies.find((m) => m.rk === '4').out, '');
});

test('Settings can switch either rule off', async () => {
  const w = makeRich(RT, { 2: '2026-12-06T20:00:00' }, { on: true, movies: [], dropWatched: false, dropLowRt: false });
  const v = await w.view('2026-12-24');
  assert.deepEqual(v.movies.filter((m) => m.out).map((m) => m.rk), []);
});

// v2.9.246 / v2.9.268: Movie Night (lib/movie-wheel.js)
const { createMovieWheel } = require('../lib/movie-wheel');
const POOL = [
  { rk: '10', title: 'Big', year: 1988, genres: ['Comedy', 'Family'], cr: 'PG', rt: 98, rating: 7.3, watched: true, thumb: '/library/metadata/10/thumb/1' },
  { rk: '11', title: 'Splash', year: 1984, genres: ['Comedy', 'Romance'], cr: 'PG', rt: 91, rating: 6.3, watched: false, thumb: '/library/metadata/11/thumb/1' },
  { rk: '12', title: 'Heat', year: 1995, genres: ['Crime', 'Action'], cr: 'R', rt: 84, rating: 8.3, watched: false, thumb: '/library/metadata/12/thumb/1' },
  { rk: '13', title: 'Toy Story', year: 1995, genres: ['Animation', 'Family', 'Comedy'], cr: 'G', rt: null, rating: 8.0, watched: false, thumb: '/library/metadata/13/thumb/1' },
  { rk: '14', title: 'Clueless', year: 1995, genres: ['Comedy'], cr: 'PG-13', rt: 55, rating: 7.2, watched: false, thumb: '/library/metadata/14/thumb/1' },
];
const nightPlex = {
  configured: true,
  libraries: async () => ({ libraries: [{ name: 'Movies', kind: 'movie' }, { name: 'TV Shows', kind: 'show' }, { name: 'Christmas Hits', kind: 'movie' }] }),
  wheelPool: async (name) => (name === 'Movies' ? { name, items: POOL } : { name, items: [] }),
  wheelActors: async () => [{ key: '1', name: 'Tom Hanks', photo: '' }, { key: '2', name: 'Tom Hardy', photo: '' }, { key: '3', name: 'Hilary Swank', photo: '' }, { key: '4', name: 'Renée Zellweger', photo: '' }],
  wheelActorMovies: async (name, key) => (key === '1' ? ['10', '11', '13'] : []),
  wheelRtScores: async (rks) => new Map(rks.map((k) => [String(k), String(k) === '13' ? 100 : null])),
};

test('Movie Night: the movie libraries only; genres and decades with counts', async () => {
  const w = createMovieWheel({ plex: nightPlex });
  const o = await w.options();
  assert.deepEqual(o.libraries, ['Movies', 'Christmas Hits']);
  assert.equal(o.library, 'Movies'); assert.equal(o.total, 5);
  assert.deepEqual(o.genres[0], { name: 'Comedy', n: 4 });
  assert.deepEqual(o.decades.map((d) => d.decade), [1990]); // the 1980s have only 2 (under 3 are left out)
});

test('Movie Night: every filter narrows the deal (genre, decade, Rotten Tomatoes rating, unwatched, actor); never more than n; posters through the image proxy', async () => {
  const w = createMovieWheel({ plex: nightPlex });
  const rks = async (f) => (await w.deal(f)).movies.map((m) => m.rk).sort();
  assert.deepEqual(await rks({ genre: 'comedy' }), ['10', '11', '13', '14']);
  assert.deepEqual(await rks({ decade: '1990' }), ['12', '13', '14']);
  // RT score preferred over fallback rating (rk 14 has rt 55 even though rating is 7.2, so excluded from 60%+; rk 13 fetches RT 100 via wheelRtScores)
  assert.deepEqual(await rks({ rated: '60' }), ['10', '11', '12', '13']);
  assert.deepEqual(await rks({ rated: '80' }), ['10', '11', '12', '13']);
  assert.deepEqual(await rks({ rated: '90' }), ['10', '11', '13']);
  assert.deepEqual(await rks({ rated: 'kids' }), ['10', '11', '12', '13', '14'], 'legacy MPAA values are ignored');
  assert.deepEqual(await rks({ unwatched: true, genre: 'Comedy' }), ['11', '13', '14']);
  assert.deepEqual(await rks({ actor: '1', unwatched: true }), ['11', '13']);
  assert.deepEqual(await rks({ genre: 'Western' }), []);
  const d = await w.deal({ n: 4 });
  assert.equal(d.movies.length, 4); assert.equal(d.total, 5);
  assert.match(d.movies[0].poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F1\d%2Fthumb%2F1&w=342$/);
  assert.equal((await w.deal({ library: 'TV Shows' })).library, 'Movies', 'a TV library is not a choice');
});

test('Movie Night: actor search matches the start of a name or surname first, ignores accents, needs two letters', async () => {
  const w = createMovieWheel({ plex: nightPlex });
  assert.deepEqual((await w.actors('', 'tom')).actors.map((a) => a.name), ['Tom Hanks', 'Tom Hardy']);
  assert.deepEqual((await w.actors('', 'zell')).actors.map((a) => a.name), ['Renée Zellweger']);
  assert.deepEqual((await w.actors('', 'renee')).actors.map((a) => a.name), ['Renée Zellweger']);
  assert.deepEqual((await w.actors('', 's')).actors, []);
});

test('Movie Night: hidden libraries and Christmas libraries (when Christmas mode is off) are excluded from the wheel', async () => {
  const plex = {
    ...nightPlex,
    libraries: async () => ({
      libraries: [
        { name: 'Movies', kind: 'movie' },
        { name: '4K Movies', kind: 'movie' },
        { name: '3D', kind: 'movie' },
        { name: 'Christmas', kind: 'movie' },
        { name: 'Christmas Hits', kind: 'movie' },
        { name: 'TV Shows', kind: 'show' },
      ],
    }),
  };
  let hidden = ['3d'];
  let xm = true;
  const w = createMovieWheel({ plex, hiddenLibs: () => hidden, xmasMode: () => xm });
  assert.deepEqual((await w.options()).libraries, ['Movies', '4K Movies', 'Christmas', 'Christmas Hits']);
  assert.equal((await w.deal({ library: '3D' })).library, 'Movies', 'a hidden library falls back to Movies');

  xm = false;
  assert.deepEqual((await w.options()).libraries, ['Movies', '4K Movies']);
  assert.equal((await w.deal({ library: 'Christmas' })).library, 'Movies', 'Christmas library falls back to Movies when Christmas mode is off');
  assert.equal((await w.deal({ library: 'Christmas Hits' })).library, 'Movies', 'Christmas Hits falls back to Movies when Christmas mode is off');

  xm = true;
  hidden = ['3D', 'Christmas', 'Christmas Hits'];
  assert.deepEqual((await w.options()).libraries, ['Movies', '4K Movies']);
});

test('Movie Night API: /api/movie-wheel respects xmasWheel.xmasMode and media.hiddenLibs from Settings', async () => {
  const { startStack } = require('./helpers');
  const plex = {
    ...nightPlex,
    async warm() {},
    close() {},
    libraries: async () => ({
      libraries: [
        { name: 'Movies', kind: 'movie' },
        { name: '4K Movies', kind: 'movie' },
        { name: '3D', kind: 'movie' },
        { name: 'Christmas', kind: 'movie' },
        { name: 'Christmas Hits', kind: 'movie' },
      ],
    }),
  };
  const s = await startStack({ appOptions: { plex } });
  try {
    const hdr = { Origin: `http://127.0.0.1:${s.port}` };
    let o = await s.req({ path: '/api/movie-wheel/options' });
    assert.deepEqual(o.json.libraries, ['Movies', '4K Movies', '3D', 'Christmas', 'Christmas Hits']);

    const cur = (await s.req({ path: '/api/settings' })).json.settings;
    await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { ...cur, xmasWheel: { ...cur.xmasWheel, xmasMode: false } } });
    o = await s.req({ path: '/api/movie-wheel/options' });
    assert.deepEqual(o.json.libraries, ['Movies', '4K Movies', '3D']);
    const d = await s.req({ path: '/api/movie-wheel/deal?library=Christmas' });
    assert.equal(d.json.library, 'Movies');

    const cur2 = (await s.req({ path: '/api/settings' })).json.settings;
    await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { ...cur2, media: { ...cur2.media, hiddenLibs: ['3D'] } } });
    o = await s.req({ path: '/api/movie-wheel/options' });
    assert.deepEqual(o.json.libraries, ['Movies', '4K Movies']);
  } finally {
    await s.close();
  }
});

test('Movie Wheel frontend: Christmas mode switcher and mode switching are disabled when xmasMode is off', async () => {
  const { store } = await import('../public/js/store.js');
  const { defaultMode } = await import('../public/js/xmas-wheel.js');
  const dec10 = new Date(2026, 11, 10);
  store.settings = { xmasWheel: { on: true, xmasMode: true } };
  assert.equal(defaultMode(dec10), 'xmas');
  store.settings = { xmasWheel: { on: true, xmasMode: false } };
  assert.equal(defaultMode(dec10), 'night');
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'xmas-wheel.js'), 'utf8');
  assert.match(js, /if \(mode === 'xmas' && !xmasOffered\(\)\) return;/, 'setMode refuses Christmas when disabled');
  assert.match(js, /subscribe\(\(type\) => \{ if \(type === 'settings' \|\| type === 'snapshot'\) onSettings\(\); \}\)/, 'live settings updates refresh the open wheel');
});
