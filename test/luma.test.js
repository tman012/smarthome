'use strict';
// The Media proxy (/api/luma/*): fixed Luma reads only, the service key stays on the server, Play names a configured room,
// nothing else (settings, automations, downloads, trackers, watchlist writes) is reachable; remote needs the PIN.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createLuma } = require('../lib/luma');

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', name: '10.0.0.9', host: '10.0.0.9', connectPort: 5555, macAddress: 'aa', services: [{ id: 's1', type: 'plex', kodi_password: 'pw' }] }] }, { id: 'off', name: 'Den', devices: [{ id: 'd2', host: '', services: [] }] }], defaultPlaybackTarget: { roomId: 'fam', deviceId: 'd1', serviceId: 's1' } };
const J = {
  '/api/home': { rails: [{ id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026', poster: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F9%2Fthumb%2F5&w=300' }] }, { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013', poster: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F11%2Fthumb%2F5&w=300' }, { key: '../x', title: 'Bad' }] }, { id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E2' }, { key: '32', show_key: '30', title: 'A Show', subtitle: 'S1 E3' }] }, { id: 'trakt_shows', type: 'show', title: 'Trending', items: [{ key: '1' }] }] },
  '/api/plex/movie/11': { title: 'A Movie', year: 2013, tmdb_id: 77, duration: 6704096, content_rating: 'R', genres: [{ tag: 'Comedy' }], summary: 'Plot', backdrop_url: '/api/img/plex?url=/library/metadata/11/art/5', poster_url: '/api/img/plex?url=/library/metadata/11/thumb/5', clearlogo_url: null, library_keys: { Movies: 11, '4K Movies': 12 }, cast: [{ tag: 'Jane Doe', role: 'Hero' }], directors: [{ name: 'Dee Rector' }], ratings: { imdb: { score: 7.1 }, rotten_tomatoes_critic: { score: 91, fresh: true } } },
  '/api/movie/77': { videos: { results: [{ site: 'YouTube', type: 'Teaser', key: 'teaser12345' }, { site: 'YouTube', type: 'Trailer', official: true, key: 'trailer1234' }] }, credits: { cast: [{ name: 'Jane Doe', profile_path: '/janedoe1234.jpg' }] } },
  '/api/clearlogo/77': { clearlogo_url: 'https://image.tmdb.org/t/p/original/logo12345678.png' },
  '/api/rt/reviews?title=A%20Movie&year=2013': { success: true, critic_score: 91, audience_score: 80 },
  '/api/plex/resume_info/11': { has_resume_point: true, offset_ms: 60000, time_string: '1:00' },
  '/api/library/search?q=movie': { movies: [{ rating_key: '11', title: 'A Movie', year: 2013, tmdb_id: 77 }], tv_shows: [] },
  '/search?q=movie&type=all': { movies: [{ id: 77, title: 'A Movie', release_date: '2013-05-01', relevance_rank: 0 }, { id: 88, title: 'Other Film', release_date: '2027-03-01', poster_path: '/other1234.jpg', relevance_rank: 2 }], tv_shows: [{ id: 99, name: 'A Series', first_air_date: '2020-01-01', relevance_rank: 1 }], people: [{ id: 5, name: 'Movie Person' }] },
  '/api/library/search?q=the%20box': { movies: [{ rating_key: '21', title: 'The Boxer', year: 1997 }, { rating_key: '22', title: 'The Boy', year: 2016 }, { rating_key: '23', title: 'A Bronx Tale', year: 1993 }, { rating_key: '24', title: 'The Box', year: 2009, tmdb_id: 22825, poster_url: '/api/img/plex?url=/library/metadata/24/thumb/1' }], tv_shows: [] },
  '/search?q=the%20box&type=all': { movies: [{ id: 22825, title: 'The Box', release_date: '2009-11-06', vote_count: 1977, relevance_rank: 1 }, { id: 4001, title: 'Girl in the Box', release_date: '2016-01-01', vote_count: 167, relevance_rank: 6 }], tv_shows: [{ id: 5001, name: 'The Box', first_air_date: '2021-01-01', vote_count: 35, relevance_rank: 0 }, { id: 5002, name: 'The Box of Delights', first_air_date: '1984-01-01', vote_count: 13, relevance_rank: 8 }, { id: 5003, name: 'Mystery in the Box', first_air_date: '2024-01-01', vote_count: 3, relevance_rank: 3 }], people: [] },
  '/api/movie/88': { id: 88, title: 'Other Film', release_date: '2027-03-01', runtime: 101, overview: 'Soon', backdrop_path: '/otherbd123.jpg', genres: [{ name: 'Drama' }], release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG-13' }] }] } },
  '/api/movie/77?x': {},
  '/api/movies/watchlist/tmdb-ids': { tmdb_ids: [88] },
  '/api/sources/all-results?title=Other+Film&media_type=movie&tmdb_id=88&year=2027': { success: true, releases: [
    { title: 'Other Film 2027 1080p WEB-DL', size: '5000', seeders: '10', leechers: '1', indexer: 'T1', quality: 'WEBDL-1080P', protocol: 'torrent', download_url: '/api/trackers/release/abc', info_hash: 'h' },
    { title: 'Other Film 2027 2160p UHD BluRay REMUX', size: '9000', seeders: '3', leechers: '0', indexer: 'T2', quality: '2160P Remux', protocol: 'torrent', download_url: '/api/trackers/release/def' },
  ], trackers: [] },
};
const WRITES = { 'POST /api/movies/watchlist': { success: true }, 'DELETE /api/movies/watchlist/88': { success: true }, 'POST /api/downloads/add': { success: true },
  'POST /api/settings/tv/grab': { ok: true, series_id: 4 } };
// v2.9.243: a show in Luma's TV (status, add) and its season Sources
J['/api/settings/tv/shows/by-tmdb/500'] = { id: 4, tmdb_id: 500, monitor: 'future', monitored: true };
J['/api/sources/all-results?title=Sev+S02&media_type=tv&tmdb_id=600'] = { releases: [
  { title: 'Sev.S02.1080p.WEB-DL', size: 7000, seeders: 30, indexer: 'T1', quality: 'WEBDL-1080p', protocol: 'torrent', download_url: '/api/trackers/release/s2', info_hash: 'aa' },
  { title: 'Sev.S02E03.1080p.WEB-DL', size: 900, seeders: 50, indexer: 'T1', quality: 'WEBDL-1080p', protocol: 'torrent', download_url: '/api/trackers/release/e3' },
  { title: 'Other.Show.S02E13.Sev.1080p.WEB-DL', size: 900, seeders: 99, indexer: 'T1', quality: 'WEBDL-1080p', protocol: 'torrent', download_url: '/api/trackers/release/o13' }] };
J['/api/sources/all-results?title=Sev&media_type=tv&tmdb_id=600'] = { releases: [
  { title: 'Sev.S02.1080p.WEB-DL', size: 7000, seeders: 30, indexer: 'T1', quality: 'WEBDL-1080p', protocol: 'torrent', download_url: '/api/trackers/release/s2', info_hash: 'AA' },
  { title: 'Sev.S01.2160p.WEB-DL', size: 9000, seeders: 9, indexer: 'T2', quality: 'WEBDL-2160p', protocol: 'torrent', download_url: '/api/trackers/release/s1' },
  { title: 'Sev S01-S02 Complete 1080p BluRay', size: 20000, seeders: 4, indexer: 'T2', quality: 'Bluray-1080p', protocol: 'torrent', download_url: '/api/trackers/release/pk' }] };
async function upstream() {
  const seen = []; let up77 = 0;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: b });
      if (req.headers['x-api-key'] !== 'k3y') { res.writeHead(401); res.end('{}'); return; }
      if (req.url.startsWith('/api/img/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG); return; }
      if (req.url === '/api/settings/rooms') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(ROOMS)); return; }
      if (req.url === '/api/player/play') {
        // rating key 77: the TV didn't start the first time (Luma's 409 "Plezy playback failed"), then it does
        if (JSON.parse(b || '{}').rating_key === 77 && ++up77 === 1) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end('{"success":false,"message":"Plezy playback failed in Family Room"}'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"success":true}'); return;
      }
      if (req.method === 'POST' && req.url === '/api/plex/playqueue') { const q = JSON.parse(b || '{}'); res.writeHead(q.rating_key === 404 ? 404 : 200, { 'Content-Type': 'application/json' }); res.end(q.rating_key === 13 ? '{"success":false,"error":"x"}' : '{"success":true,"play_queue_id":4321,"shuffled":true}'); return; }
      if (req.method === 'POST' && req.url === '/api/settings/tv/shows') { const q = JSON.parse(b || '{}'); res.writeHead(q.tmdb_id === 500 ? 409 : 201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(q.tmdb_id === 500 ? { error: 'Already added', series_id: 4 } : { ok: true, series_id: 9 })); return; }
      const w = WRITES[`${req.method} ${req.url}`];
      if (w) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(w)); return; }
      let j = req.method === 'GET' ? J[req.url] : null;
      if (j == null && req.method === 'GET' && typeof J.browse === 'function') j = J.browse(req.url);
      res.writeHead(j ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j || {}));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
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
  const req = http.request({ host: '127.0.0.1', port, path, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => { const b = Buffer.concat(c); let j = null; try { j = JSON.parse(b.toString()); } catch { /* binary */ } ok({ status: res.statusCode, headers: res.headers, body: b, json: j }); }); });
  req.on('error', bad); if (opts.body) req.write(opts.body); req.end();
});
const mk = (base) => createLuma({ base, key: 'k3y', log: { log() {} } });

test('home: recently released movies, the newest movies and TV (one card per show), images through this server only', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const r = await call(f.port, '/api/luma/home');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.released.map((x) => [x.rk, x.title, x.sub]), [['9', 'A New Film', '2026']]);
    assert.deepEqual(r.json.movies.map((x) => x.rk), ['11']);
    assert.deepEqual(r.json.shows.map((x) => [x.rk, x.sub]), [['30', 'S1 E2']]);
    assert.equal(r.json.movies.some((x) => x.rk === '9'), false, 'released titles stay on their own row');
    assert.match(r.json.released[0].poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F9%2Fthumb%2F5&w=342$/);
    assert.match(r.json.movies[0].poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F11%2Fthumb%2F5&w=342$/);
    const i = await call(f.port, r.json.movies[0].poster);
    assert.equal(i.status, 200); assert.equal(i.headers['content-type'], 'image/png');
    assert.match(i.headers['content-security-policy'], /default-src 'none'/);
    const s = await call(f.port, '/api/luma/search?q=movie');
    assert.deepEqual(s.json.results.map((x) => [x.kind, x.rk, x.title, x.sub, !!x.owned]), [['movie', '11', 'A Movie', '2013', true]],
      'one list: the library title is badged, not repeated from TMDb; titles that do not fit the query are dropped; no people');
    const b = await call(f.port, '/api/luma/search?q=the%20box');
    assert.deepEqual(b.json.results.map((x) => [x.title, x.sub, !!x.owned]), [
      ['The Box', '2009', true], ['The Box', '2021', false], ['The Box of Delights', '1984', false],
      ['Girl in the Box', '2016', false], ['Mystery in the Box', '2024', false], ['The Boxer', '1997', true],
    ], 'The Box first (in the library, badged, with TMDb popularity), then starts with, contains, partial; loose library matches dropped');
  } finally { await f.close(); await up.close(); }
});

test('the expanded movie: art, logo, ratings, trailer, cast, versions; In Library', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const d = (await call(f.port, '/api/luma/movie/11')).json;
    assert.equal(d.title, 'A Movie'); assert.equal(d.runtime, 112); assert.equal(d.inLibrary, true);
    assert.equal(d.trailer, 'trailer1234');
    assert.equal(d.logo, '/api/luma/img/tmdb?path=%2Flogo12345678.png&size=w500');
    assert.deepEqual(d.ratings, { imdb: { score: 7.1 }, rtc: { score: 91, fresh: true }, rta: { score: 80, upright: true } });
    assert.deepEqual(d.cast.map((c) => [c.name, c.role]), [['Dee Rector', 'Director'], ['Jane Doe', 'Hero']]);
    assert.equal(d.cast[1].photo, '/api/luma/img/tmdb?path=%2Fjanedoe1234.jpg&size=w185');
    assert.deepEqual(d.libraries, [{ name: 'Movies', rk: '11' }, { name: '4K Movies', rk: '12' }]);
    assert.equal((await call(f.port, '/api/luma/movie/404')).status, 404);
  } finally { await f.close(); await up.close(); }
});

test('the key goes upstream only from the server; browser headers never do', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const h = { Cookie: 'sh_session=secret', 'X-Forwarded-For': '1.2.3.4', 'CF-Connecting-IP': '1.2.3.4', 'X-API-Key': 'mine' };
    await call(f.port, '/api/luma/home', { headers: h });
    for (const s of up.seen) {
      assert.equal(s.headers['x-api-key'], 'k3y');
      for (const k of ['cookie', 'x-forwarded-for', 'cf-connecting-ip', 'origin', 'referer']) assert.equal(s.headers[k], undefined, k);
    }
    const r = await call(f.port, '/api/luma/home');
    assert.ok(!r.body.toString().includes('k3y'));
    const nokey = await front(createLuma({ base: up.base, key: '', log: {} }));
    try { assert.equal((await call(nokey.port, '/api/luma/home')).status, 503); } finally { await nokey.close(); }
  } finally { await f.close(); await up.close(); }
});

test('only the Media routes pass: settings, automations, downloads, trackers, watchlist and odd images are refused before Luma', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const n = up.seen.length;
    for (const [p, m] of [
      ['/api/luma/settings/movies', 'GET'], ['/api/luma/settings/rooms', 'GET'], ['/api/luma/settings/automation/genre-roulette', 'GET'],
      ['/api/luma/downloads/add', 'POST'], ['/api/luma/sources/all-results', 'GET'], ['/api/luma/trackers', 'GET'], ['/api/luma/radarr/movie/grab', 'POST'],
      ['/api/luma/movies/watchlist', 'POST'], ['/api/luma/movie/11', 'POST'], ['/api/luma/home', 'POST'], ['/api/luma/../api/settings/movies', 'GET'],
      ['/api/luma/img/plex?url=http://evil/x', 'GET'], ['/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2%3Fx', 'GET'], ['/api/luma/img/tmdb?path=/../../x.jpg&size=w500', 'GET'],
      ['/api/luma/img/tmdb?path=/abcdefgh.jpg&size=w9999', 'GET'], ['/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2&w=7', 'GET'],
      ['/api/luma/reviews?title=x&year=19999', 'GET'],
    ]) {
      const r = await call(f.port, p, { method: m }); assert.ok([400, 404].includes(r.status), `${m} ${p} -> ${r.status}`);
    }
    assert.equal(up.seen.length, n);
  } finally { await f.close(); await up.close(); }
});

test('rooms come back without hosts, ports or passwords; Play names a configured room and never an address', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const r = await call(f.port, '/api/luma/rooms');
    assert.ok(!/10\.0\.0\.9|5555|pw|kodi|mac/i.test(r.body.toString()));
    assert.deepEqual(r.json.rooms.map((x) => [x.id, x.name, x.default]), [['fam', 'Family Room', true], ['off', 'Den', false]]);
    const post = (b) => call(f.port, '/api/luma/play', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ rk: '11', room: 'fam', offset: 60000, client_ip: '10.6.6.6', host: '10.6.6.6' });
    assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true, room: 'Family Room' });
    const last = up.seen.filter((s) => s.url === '/api/player/play').at(-1);
    assert.deepEqual(JSON.parse(last.body), { rating_key: 11, client_ip: '10.0.0.9', room_id: 'fam', resume_offset: 60000, device_id: 'd1', service_id: 's1' });
    const plays = () => up.seen.filter((s) => s.url === '/api/player/play').length;
    const before = plays();
    assert.equal((await post({ rk: '11', room: 'nope' })).status, 404);
    assert.equal((await post({ rk: '11', room: 'off' })).status, 409);
    assert.equal((await post({ rk: 'x', room: 'fam' })).status, 400);
    assert.equal((await post({ rk: '11', room: 'fam', offset: -1 })).status, 400);
    assert.equal((await call(f.port, '/api/luma/play', { method: 'POST', body: 'x'.repeat(5000) })).status, 413);
    assert.equal(plays(), before);
    const rs = await call(f.port, '/api/luma/resume/11');
    assert.deepEqual(rs.json, { resume: true, offset: 60000, at: '1:00' });
    // a play the TV didn't start is a failure line, and tapping the room again sends it again (no backoff on Play)
    const miss = await post({ rk: '77', room: 'fam' });
    assert.deepEqual([miss.status, miss.json.ok, miss.json.error], [409, false, 'Plezy playback failed in Family Room']);
    const again = await post({ rk: '77', room: 'fam' });
    assert.deepEqual([again.status, again.json], [200, { ok: true, room: 'Family Room' }], 'the retry reaches Luma');
  } finally { await f.close(); await up.close(); }
});

test('Shuffle is Luma prod\'s own: a shuffled play queue from /api/plex/playqueue, then /api/player/play with its play_queue_id on the room\'s TV', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const post = (b) => call(f.port, '/api/luma/shuffle', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ rk: '30', room: 'fam' });
    assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true, room: 'Family Room' });
    const writes = up.seen.filter((s) => s.method === 'POST');
    assert.deepEqual(writes.map((s) => s.url), ['/api/plex/playqueue', '/api/player/play']);
    assert.deepEqual(JSON.parse(writes[0].body), { rating_key: 30, shuffle: true });
    assert.deepEqual(JSON.parse(writes[1].body), { rating_key: 30, client_ip: '10.0.0.9', room_id: 'fam', resume_offset: 0, play_queue_id: 4321, device_id: 'd1', service_id: 's1' });
    assert.ok(writes.every((s) => s.headers['x-api-key'] === 'k3y'));
    const n = () => up.seen.filter((s) => s.method === 'POST').length;
    const before = n();
    assert.equal((await post({ rk: '30', room: 'fam', client_ip: '10.6.6.6' })).status, 400, 'nothing but rk and room');
    assert.equal((await post({ rk: 'x', room: 'fam' })).status, 400);
    assert.equal((await post({ rk: '30', room: 'nope' })).status, 404);
    assert.equal((await post({ rk: '30', room: 'off' })).status, 409);
    assert.equal(n(), before, 'no queue and no play for a refused request');
    const bad = await post({ rk: '13', room: 'fam' });
    assert.equal(bad.status, 502);
    assert.equal(up.seen.filter((s) => s.url === '/api/player/play').length, 1, 'a failed queue never plays');
    const gone = await post({ rk: '404', room: 'fam' });
    assert.deepEqual([gone.status, gone.json.error], [501, 'Shuffle is not available']);
  } finally { await f.close(); await up.close(); }
});

test('Luma unreachable: a quick 502, no hang', async () => {
  const f = await front(createLuma({ base: 'http://127.0.0.1:1', key: 'k', log: {} }));
  try { assert.equal((await call(f.port, '/api/luma/home')).status, 502); assert.equal((await call(f.port, '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2')).status, 502); } finally { await f.close(); }
});

test('in the app: /api/luma needs the PIN from outside, a cross-site Play is refused, and the CSP allows only the trailer and Sports frames', async () => {
  const { startStack, REMOTE_HOST } = require('./helpers');
  const up = await upstream();
  const s = await startStack({ appOptions: { luma: mk(up.base) } });
  try {
    const port = s.port;
    const lan = { Host: '192.168.1.62:5091' };
    const r = await call(port, '/api/luma/home', { headers: lan });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-security-policy'], /frame-src 'self' https:\/\/www\.youtube-nocookie\.com;/);
    assert.equal((await call(port, '/api/luma/home', { headers: { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9' } })).status, 401);
    const n = up.seen.length;
    const x = await call(port, '/api/luma/play', { method: 'POST', headers: { ...lan, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"rk":"11","room":"fam"}' });
    assert.equal(x.status, 403);
    const y = await call(port, '/api/luma/shuffle', { method: 'POST', headers: { ...lan, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"rk":"30","room":"fam"}' });
    assert.equal(y.status, 403, 'a cross-site Shuffle is refused');
    assert.equal((await call(port, '/api/luma/shuffle', { method: 'POST', headers: { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'application/json' }, body: '{"rk":"30","room":"fam"}' })).status, 401, 'remote without the PIN');
    assert.equal(up.seen.length, n);
    assert.equal((await call(port, '/api/luma/nope', { headers: lan })).status, 404);
  } finally { await s.close(); await up.close(); }
});

test('a stale home is served at once while a fresh one loads; a season answers fast first when Luma still has to match it', async () => {
  let n = 0;
  const fetchImpl = async (url) => {
    const p = new URL(url).pathname + new URL(url).search;
    if (p === '/api/home') { n += 1; await new Promise((r) => setTimeout(r, n > 1 ? 150 : 0)); return new Response(JSON.stringify({ rails: [{ id: '2', type: 'movie', title: 'Movies', items: [{ key: String(10 + n), title: `M${n}` }] }] }), { status: 200 }); }
    if (p === '/api/plex/tv/30') return new Response(JSON.stringify({ title: 'S', year: 2020, tmdb_id: 5, tvdb_id: 6 }), { status: 200 });
    if (p === '/api/plex/tv/30/seasons') return new Response(JSON.stringify({ seasons: [{ index: 1, ratingKey: 301, leafCount: 2 }] }), { status: 200 });
    if (p.startsWith('/api/tv/ownership/6')) return new Response(JSON.stringify({ episodes: {} }), { status: 200 });
    if (p === '/api/tv/seasons/5') return new Response(JSON.stringify({ seasons: [{ season_number: 1, episodes: [{ episode_number: 1, name: 'One' }, { episode_number: 2, name: 'Two' }] }] }), { status: 200 });
    if (p.startsWith('/api/tv/episodes?show_rating_key=30&season=1&episode=')) { const e = new URL(url).searchParams.get('episode'); return new Response(JSON.stringify({ success: true, episode: { rating_key: 400 + Number(e) } }), { status: 200 }); }
    return new Response('{}', { status: 404 });
  };
  const l = createLuma({ base: 'http://luma', key: 'k', log: {}, fetchImpl });
  const f = await front(l);
  try {
    const realNow = Date.now;
    const a = (await call(f.port, '/api/luma/home')).json;
    assert.equal(a.movies[0].title, 'M1');
    assert.deepEqual(a.released, []);
    Date.now = () => realNow() + 120e3;
    try {
      const t0 = realNow(); const b = (await call(f.port, '/api/luma/home')).json;
      assert.equal(b.movies[0].title, 'M1', 'the stale rows at once'); assert.ok(realNow() - t0 < 120);
      await new Promise((r) => setTimeout(r, 250));
      assert.equal((await call(f.port, '/api/luma/home')).json.movies[0].title, 'M2', 'then the fresh ones');
    } finally { Date.now = realNow; }
    const fast = (await call(f.port, '/api/luma/show/30/season/1?fast=1')).json;
    assert.equal(fast.pending, true); assert.deepEqual(fast.episodes.map((e) => e.rk), ['', '']);
    const full = (await call(f.port, '/api/luma/show/30/season/1')).json;
    assert.equal(full.pending, undefined); assert.deepEqual(full.episodes.map((e) => e.rk), ['401', '402']);
  } finally { await f.close(); }
});

test('with Plex-direct, a season is the library episodes first, then TMDb fills in missing and upcoming ones', async () => {
  const seen = []; let up77 = 0;
  const plex = {
    configured: true,
    async show() { return { rk: '30', tmdb: 5, title: 'S', seasons: [{ n: 1, rk: '301', count: 1 }] }; },
    async season() {
      return { n: 1, title: 'Season 1', overview: '', episodes: [
        { n: 1, title: 'Pilot', air: '2020-01-01', runtime: 42, overview: 'x', still: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F401%2Fthumb%2F1&w=300', rk: '401' },
      ] };
    },
  };
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    seen.push(path);
    if (path === '/api/tv/seasons/5') {
      return new Response(JSON.stringify({ seasons: [{ season_number: 1, name: 'Season 1', episodes: [
        { episode_number: 1, name: 'One', air_date: '2020-01-01', runtime: 41, overview: 'tmdb-1', still_path: '/stillone1.jpg' },
        { episode_number: 2, name: 'Two', air_date: '2020-01-08', runtime: 42, overview: 'tmdb-2', still_path: '/stilltwo2.jpg' },
        { episode_number: 3, name: 'Three', air_date: '2099-12-31', runtime: 43, overview: 'tmdb-3' },
      ] }] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const l = createLuma({ base: 'http://luma', key: 'k', log: {}, fetchImpl, plex });
  const f = await front(l);
  try {
    const fast = (await call(f.port, '/api/luma/show/30/season/1?fast=1')).json;
    assert.equal(fast.pending, true);
    assert.deepEqual(fast.episodes.map((e) => e.rk), ['401']);
    assert.ok(!seen.includes('/api/tv/seasons/5'), 'fast does not wait on TMDb');
    const full = (await call(f.port, '/api/luma/show/30/season/1')).json;
    assert.equal(full.pending, undefined);
    assert.deepEqual(full.episodes.map((e) => ({ n: e.n, rk: e.rk, title: e.title, air: e.air })), [
      { n: 1, rk: '401', title: 'Pilot', air: '2020-01-01' },
      { n: 2, rk: '', title: 'Two', air: '2020-01-08' },
      { n: 3, rk: '', title: 'Three', air: '2099-12-31' },
    ]);
    assert.equal(full.episodes[0].still, '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F401%2Fthumb%2F1&w=300');
    assert.equal(full.episodes[1].still, '/api/luma/img/tmdb?path=%2Fstilltwo2.jpg&size=w300');
    assert.equal(full.episodes[1].overview, 'tmdb-2');
  } finally { await f.close(); }
});


test('search, then a title not in the library: TMDb detail, Luma watchlist add and remove, Sources with opaque ids, a grab by id only', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  const j = (p, m, b) => call(f.port, p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b == null ? undefined : JSON.stringify(b) });
  try {
    const d = (await call(f.port, '/api/luma/tmovie/88')).json;
    assert.equal(d.title, 'Other Film'); assert.equal(d.inLibrary, false); assert.equal(d.tmdb, 88); assert.equal(d.rating, 'PG-13'); assert.equal(d.rk, '');
    assert.equal(d.backdrop, '/api/luma/img/tmdb?path=%2Fotherbd123.jpg&size=w1280');
    assert.deepEqual((await call(f.port, '/api/luma/watchlist')).json, { ids: [88] });
    assert.deepEqual((await j('/api/luma/watchlist', 'POST', { tmdb: 88, title: 'Other Film', year: 2027, profile_id: 9, extra: 'x' })).json, { ok: true });
    const add = up.seen.filter((x) => x.method === 'POST' && x.url === '/api/movies/watchlist').at(-1);
    assert.deepEqual(JSON.parse(add.body), { tmdb_id: 88, title: 'Other Film', year: 2027 });
    assert.equal((await j('/api/luma/watchlist', 'POST', { tmdb: 'x', title: 'Other Film' })).status, 400);
    assert.equal((await j('/api/luma/watchlist/88', 'DELETE')).status, 200);
    assert.ok(up.seen.some((x) => x.method === 'DELETE' && x.url === '/api/movies/watchlist/88'));
    const r = (await call(f.port, '/api/luma/sources?tmdb=88&title=Other%20Film&year=2027')).json;
    assert.match(r.sid, /^[a-f0-9]{16}$/);
    assert.deepEqual(r.releases.map((x) => [x.id, x.res, x.type, x.indexer, x.seeders]), [[0, '1080p', 'WEB-DL', 'T1', 10], [1, '2160p', 'REMUX', 'T2', 3]], 'bucketed as Luma does: resolution and type');
    assert.ok(!JSON.stringify(r).includes('/api/trackers/release'), 'no download links reach the browser');
    assert.equal((await j('/api/luma/grab', 'POST', { sid: r.sid, id: 0, torrent_url: 'http://evil/x' })).status, 200);
    const g = up.seen.filter((x) => x.url === '/api/downloads/add').at(-1);
    assert.deepEqual(JSON.parse(g.body), { torrent_url: '/api/trackers/release/abc', torrent_name: 'Other Film 2027 1080p WEB-DL', tmdb_data: { tmdb_id: 88, media_type: 'movie', title: 'Other Film', year: 2027 } });
    const n = up.seen.length;
    assert.equal((await j('/api/luma/grab', 'POST', { sid: '0000000000000000', id: 0 })).status, 410);
    assert.equal((await j('/api/luma/grab', 'POST', { sid: r.sid, id: 7 })).status, 410);
    assert.equal((await j('/api/luma/grab', 'POST', { url: '/api/trackers/release/abc' })).status, 400);
    assert.equal((await call(f.port, '/api/luma/sources?tmdb=88')).status, 400);
    assert.equal((await j('/api/luma/watchlist/abc', 'DELETE')).status, 404);
    assert.equal((await j('/api/luma/tmovie/88', 'DELETE')).status, 404);
    assert.equal(up.seen.length, n);
  } finally { await f.close(); await up.close(); }
});

test('the pull-to-reload asks Luma for the rows again, past the cache', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    await call(f.port, '/api/luma/home'); await call(f.port, '/api/luma/home');
    const homes = () => up.seen.filter((x) => x.url === '/api/home').length;
    assert.equal(homes(), 1);
    assert.equal((await call(f.port, '/api/luma/home?fresh=1')).status, 200);
    assert.equal(homes(), 2);
  } finally { await f.close(); await up.close(); }
});

test('in the app: a cross-site watchlist remove or grab is refused, remote needs the PIN for them too', async () => {
  const { startStack, REMOTE_HOST } = require('./helpers');
  const up = await upstream();
  const s = await startStack({ appOptions: { luma: mk(up.base) } });
  try {
    const lan = { Host: '192.168.1.62:5091' }; const n = up.seen.length;
    assert.equal((await call(s.port, '/api/luma/watchlist/88', { method: 'DELETE', headers: { ...lan, Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call(s.port, '/api/luma/grab', { method: 'POST', headers: { ...lan, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"sid":"0000000000000000","id":0}' })).status, 403);
    assert.equal((await call(s.port, '/api/luma/watchlist', { method: 'POST', headers: { ...lan, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"tmdb":88,"title":"x"}' })).status, 403);
    assert.equal((await call(s.port, '/api/luma/tvadd', { method: 'POST', headers: { ...lan, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"tmdb":600}' })).status, 403);
    assert.equal((await call(s.port, '/api/luma/tvadd', { method: 'POST', headers: { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'application/json' }, body: '{"tmdb":600}' })).status, 401);
    assert.equal((await call(s.port, '/api/luma/watchlist/88', { method: 'DELETE', headers: { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9' } })).status, 401);
    assert.equal((await call(s.port, '/api/luma/sources?tmdb=88&title=x', { headers: { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9' } })).status, 401);
    assert.equal(up.seen.length, n);
    assert.equal((await call(s.port, '/api/luma/watchlist/88', { method: 'DELETE', headers: { ...lan, Origin: 'http://192.168.1.62:5091' } })).status, 200);
  } finally { await s.close(); await up.close(); }
});

// v2.9.47: the Media card's library list and a paged grid from Luma
J['/api/home/libraries'] = { libraries: [
  { id: 'wym', title: "What you're missing", type: 'movie', source: 'wym', enabled: true },
  { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
  { id: '4', title: '4K Movies', type: 'movie', source: 'plex', enabled: false },
  { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true },
  { id: 'watchlist', title: 'Watchlist', type: 'movie', source: 'watchlist', enabled: true },
  { id: 'trakt_shows', title: 'Trending Shows', type: 'show', source: 'trakt', enabled: true },
  { id: '8', title: 'Photos', type: 'photo', source: 'plex', enabled: true },
  { id: '2b', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
  { id: 'x', title: '../secret', type: 'movie', source: 'plex', enabled: true },
] };
const browsePage = (offset, limit, total) => {
  const movies = [];
  for (let i = offset; i < Math.min(offset + limit, total); i++) {
    movies.push({
      rating_key: 1000 + i,
      title: `Title ${String(i + 1).padStart(3, '0')}`,
      year: 2000 + (i % 26),
      type: 'movie',
      poster_url: `/api/img/plex?url=${encodeURIComponent(`/library/metadata/${1000 + i}/thumb/5`)}`,
      download_url: 'http://tracker.example/secret',
      info_hash: 'abc',
    });
  }
  return { movies, total, offset, limit, has_more: offset + movies.length < total, from_cache: true };
};
J['/api/library/browse/cached?library=Movies&offset=0&limit=48&sort=title&direction=asc'] = browsePage(0, 48, 60);
J['/api/library/browse/cached?library=Movies&offset=48&limit=48&sort=title&direction=asc'] = browsePage(48, 48, 60);
J['/api/library/browse/cached?library=TV%20Shows&offset=0&limit=48&sort=title&direction=asc'] = {
  movies: [
    { ratingKey: 30, title: 'A Show', year: 2020, type: 'show', thumbPath: '/library/metadata/30/thumb/5' },
    { rating_key: 31, title: 'An Episode', type: 'episode', year: 2020 },
    { rating_key: '../9', title: 'Bad' },
  ],
  total: 2, from_cache: true,
};
J['/api/library/browse/cached?library=EmptyLib&offset=0&limit=48&sort=title&direction=asc'] = { movies: [], total: 0, from_cache: true };
J['/api/library/browse?library=EmptyLib&offset=0&limit=48&sort=title&direction=asc'] = {
  movies: [{ rating_key: 77, title: 'Live Only', year: 2021, type: 'movie', poster_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F77%2Fthumb%2F5' }],
  total: 1, has_more: false,
};

test('libraries: Plex movie and TV libraries only, names sanitized, images never leak Luma paths from a title list', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const r = await call(f.port, '/api/luma/libraries');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.libraries, [
      { name: 'Movies', kind: 'movie' },
      { name: '4K Movies', kind: 'movie' },
      { name: 'TV Shows', kind: 'show' },
    ]);
    assert.equal(up.seen.some((s) => s.url === '/api/home/libraries'), true);
    assert.equal((await call(f.port, '/api/luma/libraries', { method: 'POST' })).status, 404);
  } finally { await f.close(); await up.close(); }
});

test('library grid: a cached page, posters through this server, then the next page; TV drops episodes', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const a = await call(f.port, '/api/luma/library?name=Movies');
    assert.equal(a.status, 200);
    assert.equal(a.json.name, 'Movies');
    assert.equal(a.json.items.length, 48);
    assert.equal(a.json.total, 60);
    assert.equal(a.json.hasMore, true);
    assert.equal(a.json.items[0].rk, '1000');
    assert.equal(a.json.items[0].title, 'Title 001');
    assert.equal(a.json.items[0].kind, 'movie');
    assert.match(a.json.items[0].poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F1000%2Fthumb%2F5&w=342$/);
    assert.equal(JSON.stringify(a.json).includes('tracker.example'), false);
    assert.equal(JSON.stringify(a.json).includes('info_hash'), false);
    const b = await call(f.port, '/api/luma/library?name=Movies&offset=48&limit=48');
    assert.equal(b.json.items.length, 12);
    assert.equal(b.json.items[0].rk, '1048');
    assert.equal(b.json.hasMore, false);
    const tv = await call(f.port, '/api/luma/library?name=TV%20Shows');
    assert.deepEqual(tv.json.items.map((x) => [x.kind, x.rk, x.title, x.sub]), [['show', '30', 'A Show', '2020']]);
    assert.match(tv.json.items[0].poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F30%2Fthumb%2F5&w=342$/);
  } finally { await f.close(); await up.close(); }
});

test('library grid falls back to the live browse when the cache is empty; bad names are refused', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const r = await call(f.port, '/api/luma/library?name=EmptyLib');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items.map((x) => x.title), ['Live Only']);
    assert.equal(up.seen.some((s) => s.url.startsWith('/api/library/browse?library=EmptyLib')), true);
    for (const p of ['/api/luma/library?name=', '/api/luma/library?name=../secret', '/api/luma/library?name=Movies%2F..%2Fx', '/api/luma/library?name=a%2Fb']) {
      assert.equal((await call(f.port, p)).status, 400, p);
    }
    assert.equal((await call(f.port, '/api/luma/library', { method: 'POST' })).status, 404);
  } finally { await f.close(); await up.close(); }
});

const LETTER_SORT = [
  [200, '12 Angry Men', 1957],
  [201, '2001: A Space Odyssey', 1968],
  [202, 'An American Werewolf in London', 1981],
  [203, 'The Dark Knight', 2008],
  [204, 'Fargo', 1996],
  [205, 'The Godfather', 1972],
  [206, 'Inception', 2010],
  [207, 'The Matrix', 1999],
  [208, 'Pulp Fiction', 1994],
  [209, 'Seven', 1995],
  [210, 'Zodiac', 2007],
];
const LETTER_RAW = [...LETTER_SORT].sort((a, b) => a[1].localeCompare(b[1]));
const letterMovies = (list, offset, limit, from_cache) => {
  const movies = list.slice(offset, offset + limit).map(([rating_key, title, year]) => ({ rating_key, title, year, type: 'movie', poster_url: `/api/img/plex?url=/library/metadata/${rating_key}/thumb/5` }));
  return { movies, total: list.length, offset, limit, has_more: offset + movies.length < list.length, from_cache };
};
J.browse = (url) => {
  const u = new URL(url, 'http://x');
  if (u.pathname !== '/api/library/browse' && u.pathname !== '/api/library/browse/cached') return null;
  const name = u.searchParams.get('library') || '';
  const offset = Number(u.searchParams.get('offset') || 0);
  const limit = Number(u.searchParams.get('limit') || 48);
  if (name === 'Letters') return letterMovies(LETTER_SORT, offset, limit, false);
  if (name === 'Letters Cache') {
    if (u.pathname !== '/api/library/browse/cached') return null;
    return letterMovies(LETTER_RAW, offset, limit, true);
  }
  const genre = u.searchParams.get('genre') || '';
  if (name === 'Movies' && genre === 'Comedy') {
    return { movies: [
      { rating_key: 2001, title: 'The Mask', year: 1994, type: 'movie', poster_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F2001%2Fthumb%2F5' },
      { rating_key: 2002, title: 'Superbad', year: 2007, type: 'movie' },
    ], total: 2, offset, limit, has_more: false, from_cache: false };
  }
  if (name === '4K Movies' && Number(limit) === 1) {
    return { movies: [], total: 0, genres: ['Action', 'Drama'] };
  }
  if (name === 'Movies') {
    const sort = u.searchParams.get('sort') || 'title';
    const direction = u.searchParams.get('direction') || (sort === 'title' ? 'asc' : 'desc');
    const total = 60;
    if (sort === 'title') {
      const page = browsePage(offset, limit, total);
      page.genres = ['Action', 'Comedy', 'Science Fiction', '../x', ''];
      return page;
    }
    const idxs = [];
    for (let i = 0; i < total; i++) idxs.push(i);
    if (direction === 'desc') idxs.reverse();
    const slice = idxs.slice(offset, offset + limit);
    const movies = slice.map((i) => ({
      rating_key: 1000 + i,
      title: `Title ${String(i + 1).padStart(3, '0')}`,
      year: 2000 + (i % 26),
      type: 'movie',
      poster_url: `/api/img/plex?url=${encodeURIComponent(`/library/metadata/${1000 + i}/thumb/5`)}`,
    }));
    return { movies, total, offset, limit, has_more: offset + movies.length < total, from_cache: u.pathname.endsWith('/cached') };
  }
  return null;
};
J['/api/library/genres?library=Movies'] = { genres: ['Action', 'Comedy', 'Science Fiction', '../x', ''] };
J['/api/library/genres?library=4K%20Movies'] = { genres: ['Action', 'Drama'] };


test('library letter jump uses a server-side offset; live title sort skips a leading The/A/An, cache sort does not', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const m = await call(f.port, '/api/luma/library?name=Letters&letter=M&limit=48');
    assert.equal(m.status, 200);
    assert.equal(m.json.letter, 'M');
    assert.equal(m.json.articles, true);
    assert.equal(m.json.items[0].title, 'The Matrix');
    assert.equal(m.json.offset, 7);
    assert.equal(m.json.hasBefore, true);
    const hash = await call(f.port, '/api/luma/library?name=Letters&letter=%23');
    assert.equal(hash.json.items[0].title, '12 Angry Men');
    assert.equal(hash.json.offset, 0);
    const a = await call(f.port, '/api/luma/library?name=Letters&letter=a');
    assert.equal(a.json.items[0].title, 'An American Werewolf in London');
    const d = await call(f.port, '/api/luma/library?name=Letters&letter=D');
    assert.equal(d.json.items[0].title, 'The Dark Knight');
    const t = await call(f.port, '/api/luma/library?name=Letters&letter=T');
    assert.equal(t.json.items[0].title, 'Zodiac');
    const z = await call(f.port, '/api/luma/library?name=Letters&letter=Z');
    assert.equal(z.json.items[0].title, 'Zodiac');
    const end = await call(f.port, '/api/luma/library?name=Movies&letter=Z&limit=48');
    assert.equal(end.status, 200);
    assert.equal(end.json.items[0].title, 'Title 013');
    assert.equal(end.json.offset, 12);
    const cacheT = await call(f.port, '/api/luma/library?name=Letters%20Cache&letter=T');
    assert.equal(cacheT.json.articles, false);
    assert.equal(cacheT.json.items[0].title, 'The Dark Knight');
    const cacheM = await call(f.port, '/api/luma/library?name=Letters%20Cache&letter=M');
    assert.equal(cacheM.json.items[0].title, 'Pulp Fiction');
    for (const p of ['/api/luma/library?name=Letters&letter=AA', '/api/luma/library?name=Letters&letter=1', '/api/luma/library?name=Letters&letter=']) {
      assert.equal((await call(f.port, p)).status, 400, p);
    }
  } finally { await f.close(); await up.close(); }
});

test('genres come from Plex movie libraries, names are sanitized, and a genre page is a filtered library grid', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const all = await call(f.port, '/api/luma/genres');
    assert.equal(all.status, 200);
    assert.deepEqual(all.json.genres, ['Action', 'Comedy', 'Drama', 'Science Fiction']);
    assert.deepEqual(all.json.libraries, ['Movies', '4K Movies']);
    const one = await call(f.port, '/api/luma/genres?library=Movies');
    assert.deepEqual(one.json.genres, ['Action', 'Comedy', 'Science Fiction']);
    assert.deepEqual(one.json.libraries, ['Movies']);
    assert.equal((await call(f.port, '/api/luma/genres?library=../x')).status, 400);
    const page = await call(f.port, '/api/luma/library?name=Movies&genre=Comedy');
    assert.equal(page.status, 200);
    assert.deepEqual(page.json.items.map((x) => [x.rk, x.title, x.kind]), [['2001', 'The Mask', 'movie'], ['2002', 'Superbad', 'movie']]);
    assert.equal(page.json.hasMore, false);
    assert.ok(page.json.items[0].poster.startsWith('/api/luma/img/plex?'));
    assert.equal((await call(f.port, '/api/luma/library?name=Movies&genre=Foo/Bar')).status, 400);
    assert.equal(up.seen.some((s) => s.url.startsWith('/api/library/browse?library=Movies') && s.url.includes('limit=1')), true);
    assert.equal(up.seen.some((s) => s.url.startsWith('/api/library/genres')), false);
    assert.equal(up.seen.some((s) => s.url.includes('genre=Comedy')), true);
  } finally { await f.close(); await up.close(); }
});

test('library sort is passed to Luma; added uses added_date live and added_at on the cache; a letter jump is only for title sort', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  try {
    const a = await call(f.port, '/api/luma/library?name=Movies&sort=added&direction=desc&limit=8');
    assert.equal(a.status, 200);
    assert.equal(a.json.sort, 'added');
    assert.equal(a.json.dir, 'desc');
    assert.equal(a.json.items[0].title, 'Title 060');
    assert.equal(a.json.offset, 0);
    assert.equal(up.seen.some((s) => s.url.includes('/api/library/browse?') && s.url.includes('sort=added_date') && s.url.includes('direction=desc')), true);
    const y = await call(f.port, '/api/luma/library?name=Movies&sort=year&direction=desc&limit=8');
    assert.equal(y.status, 200);
    assert.equal(y.json.sort, 'year');
    assert.equal((await call(f.port, '/api/luma/library?name=Movies&sort=released&direction=desc&limit=8')).status, 200);
    assert.equal((await call(f.port, '/api/luma/library?name=Movies&sort=nope')).status, 400);
    assert.equal((await call(f.port, '/api/luma/library?name=Movies&direction=sideways')).status, 400);
    assert.equal((await call(f.port, '/api/luma/library?name=Movies&letter=M&sort=added')).status, 400);
  } finally { await f.close(); await up.close(); }
});

test('v2.9.243 a show not in the library: is it in Luma\'s TV, add it with what to monitor, a season\'s packs only, a grab through Luma\'s TV by id', async () => {
  const up = await upstream(); const f = await front(mk(up.base));
  const j = (p, m, b) => call(f.port, p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b == null ? undefined : JSON.stringify(b) });
  try {
    assert.deepEqual((await call(f.port, '/api/luma/tvstatus/500')).json, { inLuma: true, monitor: 'future', monitored: true });
    assert.deepEqual((await call(f.port, '/api/luma/tvstatus/600')).json, { inLuma: false });
    assert.deepEqual((await call(f.port, '/api/luma/tvstatus/600')).json, { inLuma: false }, 'a 404 is an answer, asked again');
    assert.deepEqual((await j('/api/luma/tvadd', 'POST', { tmdb: 600, monitor: 'first_season', path_id: 'x' })).json, { ok: true });
    assert.deepEqual(JSON.parse(up.seen.filter((x) => x.url === '/api/settings/tv/shows').at(-1).body), { tmdb_id: 600, monitor: 'first_season' });
    assert.deepEqual((await j('/api/luma/tvadd', 'POST', { tmdb: 500 })).json, { ok: true, already: true });
    assert.deepEqual((await j('/api/luma/tvadd', 'POST', { tmdb: 601 })).json, { ok: true }, 'a 409 never backs the add off');
    assert.equal((await j('/api/luma/tvadd', 'POST', { tmdb: 600, monitor: 'none' })).status, 400);
    assert.equal((await j('/api/luma/tvadd', 'POST', { tmdb: 'x' })).status, 400);
    const r = (await call(f.port, '/api/luma/sources?type=tv&tmdb=600&title=Sev&season=2')).json;
    assert.deepEqual(r.releases.map((x) => x.title), ['Sev.S02.1080p.WEB-DL', 'Sev S01-S02 Complete 1080p BluRay'], 'season 2 packs, deduped; no single episodes, no other seasons');
    assert.ok(!JSON.stringify(r).includes('/api/trackers/release'));
    assert.deepEqual((await j('/api/luma/grab', 'POST', { sid: r.sid, id: 0, download_url: 'magnet:?x' })).json, { ok: true, already: false });
    assert.deepEqual(JSON.parse(up.seen.filter((x) => x.url === '/api/settings/tv/grab').at(-1).body),
      { tmdb_id: 600, season: 2, episode: null, download_url: '/api/trackers/release/s2', title: 'Sev.S02.1080p.WEB-DL', indexer: 'T1', quality: 'WEBDL-1080p', size: 7000 });
    for (const q of ['type=tv&tmdb=600&title=Sev', 'type=tv&tmdb=600&title=Sev&season=0', 'type=tv&tmdb=x&title=Sev&season=2']) assert.equal((await call(f.port, `/api/luma/sources?${q}`)).status, 400, q);
    assert.equal((await call(f.port, '/api/luma/tvstatus/abc')).status, 404);
    // v2.9.270: the phone's Sources and Add Show
    const e = (await call(f.port, '/api/luma/sources?type=tv&tmdb=600&title=Sev&season=2&episodes=1')).json;
    assert.ok(e.releases.length > r.releases.length && Array.isArray(e.down));
    assert.ok(e.releases.every((x) => /^Sev\b/.test(x.title)), 'an episode of another show named after this one is not listed');
    for (const x of e.releases) assert.equal(x.ep, (x.title.match(/E(\d+)/) || [])[1] ? Number(x.title.match(/E(\d+)/)[1]) : null, x.title);
    assert.deepEqual([...Object.keys(r), ...r.releases.flatMap((x) => Object.keys(x))].filter((k) => k === 'ep' || k === 'down'), [], "the tablet's answer is unchanged");
    assert.equal((await j('/api/luma/tvadd', 'POST', { tmdb: 600, seasons: [1, 2], profile: 3, library: 'p_1' })).status, 200);
    assert.deepEqual(JSON.parse(up.seen.filter((x) => x.url === '/api/settings/tv/shows').at(-1).body), { tmdb_id: 600, seasons: [1, 2], profile_id: 3, path_id: 'p_1' });
    for (const bad of [{ seasons: [] }, { seasons: ['1'] }, { profile: '3' }, { library: '../x' }]) assert.equal((await j('/api/luma/tvadd', 'POST', { tmdb: 600, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await j('/api/luma/watchlist', 'POST', { tmdb: 600, title: 'x', profile: 0 })).status, 400);
  } finally { await f.close(); await up.close(); }
});
