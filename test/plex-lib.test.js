'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib } = require('../lib/plex-lib');
const { createLuma } = require('../lib/luma');

const JPEG = fs.readFileSync(path.join(__dirname, 'fixtures/cast-thumb.jpg'));

function mc(meta, extra = {}) {
  return { MediaContainer: { size: meta.length, totalSize: extra.totalSize != null ? extra.totalSize : meta.length, Metadata: meta, Directory: extra.Directory, ...extra } };
}
const movie = (rk, title, year, extra = {}) => ({
  ratingKey: String(rk), title, titleSort: extra.titleSort || title.replace(/^(?:The|A|An)\s+/i, ''), year,
  type: 'movie', addedAt: extra.addedAt || 1000 + rk, originallyAvailableAt: extra.originallyAvailableAt || `${year}-01-01`,
  rating: extra.rating || 0, thumb: `/library/metadata/${rk}/thumb/5`, art: `/library/metadata/${rk}/art/5`,
  clearLogo: extra.logo ? `/library/metadata/${rk}/clearLogo/5` : undefined,
  Image: [
    { type: 'coverPoster', url: `/library/metadata/${rk}/thumb/5` },
    { type: 'background', url: `/library/metadata/${rk}/art/5` },
    { type: 'clearLogo', url: `/library/metadata/${rk}/clearLogo/5` },
  ],
  Genre: extra.genres ? extra.genres.map((tag) => ({ tag })) : [{ tag: 'Comedy' }],
  summary: extra.summary || 'Plot', contentRating: 'R', duration: 5400000,
  Guid: [{ id: 'tmdb://77' }], librarySectionTitle: 'Movies',
  Director: [{ tag: 'Dee Rector' }], Role: [{ tag: 'Jane Doe', role: 'Hero', thumb: `/library/metadata/${rk}/thumb/5` }],
  Rating: [{ image: 'imdb://image.rating', value: 7.1, type: 'audience' }, { image: 'rottentomatoes://image.rating.ripe', value: 9.1, type: 'critic' }],
  ...extra.more,
});

async function plexServer(opts = {}) {
  const seen = [];
  const movies = opts.movies || Array.from({ length: 80 }, (_, i) => movie(1000 + i, `Film ${String(i).padStart(3, '0')}`, 2000 + (i % 20), { addedAt: 2000 - i, genres: i % 7 === 0 ? ['Drama'] : ['Comedy'] }));
  if (!opts.movies) { movies[0].title = 'The Zebra'; movies[0].titleSort = 'Zebra'; }
  const movies4k = opts.movies4k || movies.slice(0, 10);
  const extraDirs = opts.extraDirs || [];
  const extraAll = opts.extraAll || {};
  const sections = { MediaContainer: { Directory: [
    { key: '1', title: 'Movies', type: 'movie' },
    { key: '2', title: 'TV Shows', type: 'show' },
    { key: '3', title: '4K Movies', type: 'movie' },
    ...extraDirs,
  ] } };
  const tv = [{ ratingKey: '30', title: 'A Show', year: 2020, type: 'show', thumb: '/library/metadata/30/thumb/5', art: '/library/metadata/30/art/5', addedAt: 9, titleSort: 'A Show', Genre: [{ tag: 'Drama' }], summary: 'A series', contentRating: 'TV-14', childCount: 2, Studio: [{ tag: 'HBO' }] }];
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, token: req.headers['x-plex-token'] ? 'set' : '' });
    if (req.headers['x-plex-token'] !== 'tok-test') { res.writeHead(401); res.end(); return; }
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/photo/:/transcode' || /^\/library\/metadata\/\d+\/(thumb|art|clearLogo)\//.test(u.pathname) || /^\/library\/people\/\d+\/thumb\/\d+$/.test(u.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return;
    }
    if (u.pathname === '/library/sections') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(sections)); return; }
    if (u.pathname === '/library/sections/1/genre') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ MediaContainer: { Directory: [{ title: 'Comedy' }, { title: 'Drama' }] } })); return;
    }
    const start = Number(u.searchParams.get('X-Plex-Container-Start') || req.headers['x-plex-container-start'] || 0);
    const size = Number(u.searchParams.get('X-Plex-Container-Size') || req.headers['x-plex-container-size'] || 50);
    if (extraAll[u.pathname]) {
      let list = extraAll[u.pathname].slice();
      const g = u.searchParams.get('genre');
      if (g) list = list.filter((m) => (m.Genre || []).some((x) => x.tag === g));
      const slice = list.slice(start, start + size);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc(slice, { totalSize: list.length }))); return;
    }
    if (u.pathname === '/library/sections/1/all' || u.pathname === '/library/sections/3/all') {
      let list = u.pathname.includes('/3/') ? movies4k.slice() : movies.slice();
      const g = u.searchParams.get('genre');
      if (g) list = list.filter((m) => (m.Genre || []).some((x) => x.tag === g));
      const slice = list.slice(start, start + size);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc(slice, { totalSize: list.length }))); return;
    }
    if (u.pathname === '/library/sections/2/all') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc(tv, { totalSize: tv.length }))); return;
    }
    if (u.pathname === '/library/metadata/1000' || u.pathname === '/library/metadata/11') {
      const rk = u.pathname.split('/').pop();
      const m = movies.find((x) => String(x.ratingKey) === rk) || (rk === '11' ? movie(11, 'A Movie', 2013, { logo: true, summary: 'Plot' }) : null);
      if (!m) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc([m]))); return;
    }
    if (u.pathname === '/library/metadata/30') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mc(tv))); return;
    }
    if (u.pathname === '/library/metadata/30/children') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc([{ ratingKey: '301', type: 'season', index: 1, title: 'Season 1', leafCount: 2, thumb: '/library/metadata/301/thumb/5' }]))); return;
    }
    if (u.pathname === '/library/metadata/301/children') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc([
        { ratingKey: '30101', type: 'episode', index: 1, title: 'Pilot', originallyAvailableAt: '2020-01-01', duration: 3600000, summary: 'Start', thumb: '/library/metadata/30101/thumb/5' },
      ]))); return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, port: srv.address().port, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

async function front(l) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!(await l.handle(req, res, u.pathname.slice(9), u.search))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, close: () => new Promise((r) => srv.close(r)) };
}
const call = (port, path, opts = {}) => new Promise((ok, bad) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => {
      const b = Buffer.concat(c); let j = null; try { j = JSON.parse(b.toString()); } catch { /* bin */ }
      ok({ status: res.statusCode, headers: res.headers, body: b, json: j });
    });
  });
  req.on('error', bad); req.end();
});

test('Plex library index: sections, sorted pages, letter jump, genres, details and cached images', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-idx-'));
  const up = await plexServer();
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  try {
    const libs = await plex.libraries();
    assert.deepEqual(libs.libraries.map((l) => l.name), ['Movies', 'TV Shows', '4K Movies']);
    const page = await plex.browse({ name: 'Movies', offset: 0, limit: 10, sort: 'title', dir: 'asc' });
    assert.equal(page.items.length, 10);
    assert.equal(page.total, 80);
    assert.equal(page.hasMore, true);
    assert.ok(page.items[0].poster.startsWith('/api/luma/img/plex?url='));
    assert.ok(!page.items[0].poster.includes(up.base));
    const letter = await plex.letterPage({ name: 'Movies', letter: 'Z', limit: 10, sort: 'title', dir: 'asc' });
    assert.equal(letter.items[0].title, 'The Zebra');
    const g = await plex.genres({ library: 'Movies' });
    assert.ok(g.genres.includes('Comedy') && g.genres.includes('Drama'));
    const drama = await plex.browse({ name: 'Movies', offset: 0, limit: 50, sort: 'title', dir: 'asc', genre: 'Drama' });
    assert.ok(drama.items.length > 0 && drama.items.length < 80);
    const added = await plex.browse({ name: 'Movies', offset: 0, limit: 5, sort: 'added', dir: 'desc' });
    assert.equal(added.items.length, 5);
    const m = await plex.movie('1000');
    assert.equal(m.title, 'The Zebra');
    assert.equal(m.summary, 'Plot');
    assert.ok(decodeURIComponent(m.poster).includes('/thumb/'), m.poster);
    assert.ok(decodeURIComponent(m.backdrop).includes('/art/'), m.backdrop);
    assert.ok(m.logo && decodeURIComponent(m.logo).includes('/clearLogo/'), m.logo);
    const sh = await plex.show('30');
    assert.equal(sh.title, 'A Show');
    assert.equal(sh.seasons[0].n, 1);
    const season = await plex.season('30', 1);
    assert.equal(season.episodes[0].title, 'Pilot');
    const img = await plex._loadImage('/library/metadata/1000/thumb/5', '342');
    assert.ok(img && img.body.length > 16);
    const img2 = await plex._loadImage('/library/metadata/1000/thumb/5', '342');
    assert.equal(img2.cached, true);
    const home = await plex.home();
    assert.ok(home.movies.length && home.released.length && home.shows.length);
    const trans = up.seen.filter((s) => s.url.startsWith('/photo/'));
    assert.ok(trans.length >= 1);
    assert.ok(up.seen.every((s) => s.token === 'set'));
  } finally {
    plex.close();
    await up.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('createLuma with Plex: library and images never reach Luma; play still would', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-luma-'));
  const up = await plexServer();
  let lumaHits = 0;
  const lumaUp = http.createServer((req, res) => { lumaHits += 1; res.writeHead(500); res.end('{}'); });
  await new Promise((r) => lumaUp.listen(0, '127.0.0.1', r));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  const l = createLuma({ base: `http://127.0.0.1:${lumaUp.address().port}`, key: 'k3y', log: { log() {} }, plex });
  const f = await front(l);
  try {
    const libs = await call(f.port, '/api/luma/libraries');
    assert.equal(libs.status, 200);
    assert.equal(libs.json.libraries[0].name, 'Movies');
    const t0 = Date.now();
    const page = await call(f.port, '/api/luma/library?name=Movies&sort=title&direction=asc');
    const ms = Date.now() - t0;
    assert.equal(page.status, 200);
    assert.ok(page.json.items.length >= 10, `got ${page.json.items && page.json.items.length}`);
    assert.ok(page.json.items[0].poster.startsWith('/api/luma/img/plex'));
    const t1 = Date.now();
    const again = await call(f.port, '/api/luma/library?name=Movies&sort=title&direction=asc');
    const ms2 = Date.now() - t1;
    assert.equal(again.status, 200);
    const g = await call(f.port, '/api/luma/genres');
    assert.equal(g.status, 200);
    assert.ok(g.json.genres.includes('Comedy'));
    const det = await call(f.port, '/api/luma/movie/1000');
    assert.equal(det.status, 200);
    assert.equal(det.json.title, 'The Zebra');
    const img = await call(f.port, `/api/luma/img/plex?url=${encodeURIComponent('/library/metadata/1000/thumb/5')}&w=342`);
    assert.equal(img.status, 200);
    assert.match(img.headers['content-type'], /image\//);
    assert.equal(lumaHits, 0, 'library paths must not touch Luma when Plex is configured');
    assert.ok(ms2 <= ms + 50 || ms2 < 50, `re-entry ${ms2}ms vs first ${ms}ms`);
  } finally {
    await f.close();
    plex.close();
    await up.close();
    await new Promise((r) => lumaUp.close(r));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});




test('Recently Released mirrors the Plex Recently Released library sorted by addedAt desc', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-rr-'));
  const movies = [
    movie(92199, 'Tenzing', 2026, { originallyAvailableAt: '2026-10-16', addedAt: 9000 }),
  ];
  const rr = [
    movie(91691, 'The Cycle', 2026, { originallyAvailableAt: '2026-10-21', addedAt: 100 }),
    movie(94792, 'The Social Reckoning', 2026, { originallyAvailableAt: '2026-10-07', addedAt: 600 }),
    movie(94781, 'Street Fighter', 2026, { originallyAvailableAt: '2026-10-14', addedAt: 500 }),
    movie(93039, 'The Odyssey', 2026, { originallyAvailableAt: '2026-07-15', addedAt: 400 }),
    movie(92682, 'Heart of the Beast', 2026, { originallyAvailableAt: '2026-09-23', addedAt: 300 }),
    movie(2, 'Future Film', 2026, { originallyAvailableAt: '2026-12-01', addedAt: 200 }),
  ];
  const up = await plexServer({
    movies,
    movies4k: [],
    extraDirs: [{ key: '9', title: 'Recently Released', type: 'movie' }],
    extraAll: { '/library/sections/9/all': rr },
  });
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  try {
    const home = await plex.home();
    assert.deepEqual(home.released.map((x) => x.title), [
      'The Social Reckoning', 'Street Fighter', 'The Odyssey', 'Heart of the Beast', 'Future Film', 'The Cycle',
    ]);
    assert.ok(!home.released.some((x) => x.title === 'Tenzing'), 'Movies-only titles stay off this rail');
    const found = await plex.search('Zebra');
    assert.deepEqual(found.results, []);
    const tenz = await plex.search('Tenzing');
    assert.equal(tenz.results[0].title, 'Tenzing');
    assert.equal(tenz.results[0].owned, true);
    assert.equal(tenz.results[0].kind, 'movie');
  } finally {
    plex.close();
    await up.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('with Plex configured, in-library search stays on Plex; TMDb-only detail still comes from Luma metadata', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-search-'));
  const up = await plexServer();
  let libSearchHits = 0;
  const lumaUp = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname + u.search;
    if (p.startsWith('/api/library/search')) {
      libSearchHits += 1;
      res.writeHead(500); res.end('{}'); return;
    }
    if (u.pathname === '/search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        movies: [
          { id: 88, title: 'Other Film', release_date: '2027-03-01', poster_path: '/other1234.jpg', relevance_rank: 2 },
        ],
        tv_shows: [],
      }));
      return;
    }
    if (u.pathname === '/api/movie/88') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 88, title: 'Other Film', release_date: '2027-03-01', runtime: 101, overview: 'Soon',
        backdrop_path: '/otherbd123.jpg', poster_path: '/other1234.jpg',
        genres: [{ name: 'Drama' }],
        release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG-13' }] }] },
      }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => lumaUp.listen(0, '127.0.0.1', r));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  const l = createLuma({ base: `http://127.0.0.1:${lumaUp.address().port}`, key: 'k3y', log: { log() {} }, plex });
  const f = await front(l);
  try {
    const owned = await call(f.port, '/api/luma/search?q=Zebra');
    assert.equal(owned.status, 200);
    assert.equal(owned.json.results[0].title, 'The Zebra');
    assert.equal(owned.json.results[0].owned, true);
    assert.equal(owned.json.results[0].kind, 'movie');
    assert.equal(libSearchHits, 0, 'in-library search must not call Luma /api/library/search');

    const missing = await call(f.port, '/api/luma/search?q=Other%20Film');
    assert.equal(missing.status, 200);
    const row = missing.json.results.find((x) => x.title === 'Other Film');
    assert.ok(row, 'TMDb-only title is still in search');
    assert.equal(row.kind, 'tmovie');
    assert.equal(row.rk, '88');
    assert.ok(!row.owned);

    const d = await call(f.port, '/api/luma/tmovie/88');
    assert.equal(d.status, 200);
    assert.equal(d.json.title, 'Other Film');
    assert.equal(d.json.inLibrary, false);
    assert.equal(d.json.tmdb, 88);
    assert.equal(d.json.rk, '');
    assert.equal(d.json.year, 2027);
    assert.equal(d.json.runtime, 101);
    assert.equal(d.json.rating, 'PG-13');
    assert.deepEqual(d.json.genres, ['Drama']);
    assert.equal(d.json.summary, 'Soon');
    assert.equal(d.json.backdrop, '/api/luma/img/tmdb?path=%2Fotherbd123.jpg&size=w1280');
    assert.equal(d.json.poster, '/api/luma/img/tmdb?path=%2Fother1234.jpg&size=w342');
    assert.equal(libSearchHits, 0);
  } finally {
    await f.close();
    plex.close();
    await up.close();
    await new Promise((r) => lumaUp.close(r));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

const { logoOf, imgUrl } = require('../lib/plex-lib');
test('logoOf reads clearLogo from the Image array when clearLogo is missing', () => {
  const logo = logoOf({
    Image: [
      { type: 'coverPoster', url: '/library/metadata/11/thumb/5' },
      { type: 'clearLogo', url: '/library/metadata/11/clearLogo/9' },
    ],
  });
  assert.equal(logo, '/library/metadata/11/clearLogo/9');
  assert.ok(decodeURIComponent(imgUrl(logo, 500)).includes('/clearLogo/9'));
  const { WIDTHS } = require('../lib/plex-lib');
  assert.ok(WIDTHS.has('500'), 'logo width 500 must be allowed');

});

const { photoUrl, isStaticPlexImg, isAllowedPlexImg, PLEX_PERSON_IMG } = require('../lib/plex-lib');
const STATIC_THUMB = 'https://metadata-static.plex.tv/c/people/c62a515be2d7eea53d57d8394e7fb621.jpg';
const STATIC_THUMB_FLAT = 'https://metadata-static.plex.tv/people/11ad404a1e7828279a427383932aaf43.jpg';

test('photoUrl keeps Plex metadata-static and people thumbs, and rejects anything else', () => {
  assert.equal(isStaticPlexImg(STATIC_THUMB), true);
  assert.equal(isStaticPlexImg(STATIC_THUMB_FLAT), true);
  assert.equal(isStaticPlexImg('https://metadata-static.plex.tv/c/people/c62a515be2d7eea53d57d8394e7fb621.jpg?x=1'), false);
  assert.equal(isStaticPlexImg('http://metadata-static.plex.tv/c/people/c62a515be2d7eea53d57d8394e7fb621.jpg'), false);
  assert.equal(isStaticPlexImg('https://evil.example/c/people/c62a515be2d7eea53d57d8394e7fb621.jpg'), false);
  assert.equal(isStaticPlexImg('https://metadata-static.plex.tv/c/people/not-a-hash.jpg'), false);
  assert.equal(isStaticPlexImg('https://metadata-static.plex.tv/other/c62a515be2d7eea53d57d8394e7fb621.jpg'), false);
  const proxy = photoUrl(STATIC_THUMB, 150);
  assert.ok(proxy.startsWith('/api/luma/img/plex?url='));
  assert.ok(decodeURIComponent(proxy).includes(STATIC_THUMB));
  assert.ok(proxy.includes('w=150'));
  const person = '/library/people/239450/thumb/1623456789';
  assert.equal(PLEX_PERSON_IMG.test(person), true);
  assert.equal(isAllowedPlexImg(person), true);
  assert.ok(decodeURIComponent(photoUrl(person, 150)).includes(person));
  assert.ok(decodeURIComponent(photoUrl('/library/metadata/11/thumb/5', 150)).includes('/library/metadata/11/thumb/5'));
  assert.equal(photoUrl('https://image.tmdb.org/t/p/original/abc.jpg', 150), '');
  assert.equal(photoUrl('', 150), '');
});

test('movie details proxy Plex Role thumbs, including metadata-static.plex.tv, and the image route returns JPEG bytes', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-cast-'));
  const staticHits = [];
  const staticSrv = http.createServer((req, res) => {
    staticHits.push({ url: req.url, token: req.headers['x-plex-token'] ? 'set' : '' });
    if (req.url && /\/people\/[0-9a-f]+\.jpg$/i.test(req.url.split('?')[0])) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => staticSrv.listen(0, '127.0.0.1', r));
  const staticBase = `http://127.0.0.1:${staticSrv.address().port}`;

  const films = [
    movie(11, 'Way of the Warrior Kid', 2026, {
      logo: true,
      summary: 'A family action comedy.',
      more: {
        contentRating: 'PG-13',
        duration: 107 * 60000,
        Genre: [{ tag: 'Family' }, { tag: 'Comedy' }, { tag: 'Action' }],
        Director: [{ tag: 'McG', thumb: STATIC_THUMB }],
        Role: [
          { tag: 'Chris Pratt', role: 'Jake', thumb: STATIC_THUMB },
          { tag: 'Jude Hill', role: 'Marc', thumb: STATIC_THUMB_FLAT },
          { tag: 'Linda Cardellini', role: 'Sarah', thumb: '/library/people/99/thumb/7' },
          { tag: 'No Photo Kid', role: 'Extra' },
        ],
      },
    }),
  ];
  const up = await plexServer({ movies: films });
  // people thumb through the Plex server
  const origListeners = up; // plexServer already answers /library/metadata thumbs
  // monkey-patch: wrap is hard; serve people thumbs by restarting? The existing server 404s unknown paths.
  // Recreate a small overlay by also handling people thumbs... we can't. Instead, add a side request
  // path: extend by creating our own request interceptor? We'll hit 404 for people thumbs via transcode.
  // Add people route by listening? Easier: close and use a custom server below? The plexServer 404s.
  // Work around: only assert metadata-static + empty photo here, and add people thumbs to plexServer globally.

  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false, staticOrigin: staticBase });
  try {
    const m = await plex.movie('11');
    assert.equal(m.title, 'Way of the Warrior Kid');
    const photos = (m.cast || []).map((c) => ({ name: c.name, role: c.role || c.job, photo: c.photo }));
    const pratt = photos.find((c) => c.name === 'Chris Pratt');
    const jude = photos.find((c) => c.name === 'Jude Hill');
    const linda = photos.find((c) => c.name === 'Linda Cardellini');
    const extra = photos.find((c) => c.name === 'No Photo Kid');
    const mcg = photos.find((c) => c.name === 'McG');
    assert.ok(pratt && pratt.photo, JSON.stringify(photos));
    assert.ok(decodeURIComponent(pratt.photo).includes(STATIC_THUMB));
    assert.ok(jude && decodeURIComponent(jude.photo).includes(STATIC_THUMB_FLAT));
    assert.ok(linda && decodeURIComponent(linda.photo).includes('/library/people/99/thumb/7'));
    assert.equal(extra.photo, '');
    assert.ok(mcg && mcg.photo && decodeURIComponent(mcg.photo).includes(STATIC_THUMB));

    const luma = createLuma({ base: 'http://luma.test', key: 'k', log: {}, plex, fetchImpl: async () => new Response('{}', { status: 404 }) });
    const f = await front(luma);
    try {
      const img = await call(f.port, pratt.photo);
      assert.equal(img.status, 200, `image status ${img.status} ${img.body && img.body.toString().slice(0, 80)}`);
      assert.match(String(img.headers['content-type'] || ''), /image\/jpeg/);
      assert.ok(img.body.length > 32);
      assert.equal(img.body[0], 0xff);
      assert.equal(img.body[1], 0xd8);
      assert.ok(staticHits.length >= 1, 'static CDN was fetched');
      assert.ok(staticHits.every((h) => h.token === ''), 'Plex token is not sent to metadata-static');
    } finally {
      await f.close();
    }
  } finally {
    plex.close();
    await up.close();
    await new Promise((r) => staticSrv.close(r));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('the Plex metadata request asks for critic reviews (includeReviews=1)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/plex-lib.js'), 'utf8');
  assert.match(src, /includeExtras: 1, includeReviews: 1/);
  assert.match(src, /reviews: reviewsOf\(m\)/);
});

test('ratingsOf keeps the Rotten Tomatoes audience score apart from the critics score', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/plex-lib.js'), 'utf8');
  const vm = require('vm');
  const a = src.indexOf('function ratingsOf(meta) {');
  const b = src.indexOf('\n}\n', a) + 3;
  const ctx = { asArray: (x) => (Array.isArray(x) ? x : x == null ? [] : [x]), num: (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x)) };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + ';this.ratingsOf = ratingsOf;', ctx);
  const ratingsOf = ctx.ratingsOf;
  const r = ratingsOf({ Rating: [
    { image: 'imdb://image.rating', value: 8.5, type: 'audience' },
    { image: 'rottentomatoes://image.rating.ripe', value: 9.3, type: 'critic' },
    { image: 'rottentomatoes://image.rating.upright', value: 9.5, type: 'audience' },
  ] });
  assert.strictEqual(r.rtc && r.rtc.score, 93);
  assert.strictEqual(r.rta && r.rta.score, 95);
});
