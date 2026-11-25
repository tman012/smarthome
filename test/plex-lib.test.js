'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib } = require('../lib/plex-lib');
const { createLuma } = require('../lib/luma');

const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffd9', 'hex');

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
    if (u.pathname === '/photo/:/transcode' || /^\/library\/metadata\/\d+\/(thumb|art|clearLogo)\//.test(u.pathname)) {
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
      const m = movies.find((x) => String(x.ratingKey) === '1000') || movie(11, 'A Movie', 2013, { logo: true, summary: 'Plot' });
      if (u.pathname.endsWith('/11')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(mc([movie(11, 'A Movie', 2013, { logo: true, summary: 'Plot' })]))); return;
      }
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




test('Recently Released is originallyAvailableAt desc, capped at today, skips missing and future, across movie libraries', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-rr-'));
  const movies = [
    movie(92199, 'Tenzing', 2026, { originallyAvailableAt: '2026-10-16' }),
    movie(78778, 'Americana', 2025, { originallyAvailableAt: '2025-08-22' }),
    movie(1, 'Future Film', 2026, { originallyAvailableAt: '2026-12-01' }),
    movie(2, 'No Date', 2026, { more: { originallyAvailableAt: '' } }),
    movie(3, 'Carry-On', 2024, { originallyAvailableAt: '2024-12-13' }),
  ];
  const rr = [
    movie(91691, 'The Cycle', 2026, { originallyAvailableAt: '2026-10-21' }),
    movie(91212, 'Clean Hands', 2026, { originallyAvailableAt: '2026-10-16' }),
    movie(91216, 'Tenzing', 2026, { originallyAvailableAt: '2026-10-16' }),
  ];
  const up = await plexServer({
    movies,
    movies4k: [],
    extraDirs: [{ key: '9', title: 'Recently Released', type: 'movie' }],
    extraAll: { '/library/sections/9/all': rr },
  });
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false, today: '2026-11-25' });
  try {
    const home = await plex.home();
    assert.deepEqual(home.released.map((x) => x.title), ['The Cycle', 'Tenzing', 'Clean Hands', 'Americana', 'Carry-On']);
    assert.equal(home.released[1].rk, '92199', 'deduped Tenzing prefers the Movies library copy');
    assert.ok(!home.released.some((x) => x.title === 'Future Film' || x.title === 'No Date'));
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
