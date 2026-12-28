'use strict';
// v2.9.269: the phone app's Luma screens against this server's real answers. Only Plex and Luma themselves are fakes: the page, the
// routes and lib/luma.js / lib/plex-lib.js / lib/movie-wheel.js are the real ones, so a field the page reads and the server doesn't
// send fails here (Sources, Resume, Trailer, Movie Wheel, download progress and episode descriptions all broke that way).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { createPlexLib } = require('../lib/plex-lib');
const { startMockHa } = require('../lib/mock-ha');
const { solidPng } = require('./mock-plex');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;

const PNG = solidPng(8, 8, [40, 70, 110]);
const quiet = { log() {}, warn() {}, error() {} };
const SPOT = 7057917; // 1:57:37

// ---- Plex: a half-watched movie with a trailer extra, a show with one season, and enough movies for a wheel ----
const film = (rk, title, extra = {}) => ({ ratingKey: String(rk), type: 'movie', title, titleSort: title, year: 2000, addedAt: rk, summary: 'Plot.', duration: 8000000, contentRating: 'R',
  thumb: `/library/metadata/${rk}/thumb/5`, art: `/library/metadata/${rk}/art/5`, Genre: [{ tag: 'Drama' }], librarySectionTitle: 'Movies', ...extra });
const films = [film(101, 'Half Watched', { viewOffset: SPOT, Guid: [{ id: 'tmdb://603' }] }), ...Array.from({ length: 130 }, (_, i) => film(1000 + i, `Film ${i}`, i < 3 ? { Genre: [{ tag: 'Western' }] } : {}))];
const show = { ratingKey: '202', type: 'show', title: 'A Show', year: 2020, childCount: 1, thumb: '/library/metadata/202/thumb/5', art: '/library/metadata/202/art/5', summary: 'A series.', Guid: [{ id: 'tmdb://1399' }], Genre: [{ tag: 'Drama' }] };
const season = { ratingKey: '203', type: 'season', title: 'Season 1', index: 1, leafCount: 1, parentRatingKey: '202' };
const episode = { ratingKey: '204', type: 'episode', title: 'Pilot', index: 1, parentIndex: 1, grandparentRatingKey: '202', summary: 'The one where it starts.', duration: 1380000, originallyAvailableAt: '2020-01-01' };
const trailer = { ratingKey: '900', type: 'clip', subtype: 'trailer', extraType: 1, title: 'Trailer', Media: [{ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', height: 720, bitrate: 2500, Part: [{ key: '/library/parts/5/6/file.mp4' }] }] };

function startPlex() {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    const list = (Metadata, extra = {}) => {
      const start = Number(u.searchParams.get('X-Plex-Container-Start') || req.headers['x-plex-container-start'] || 0);
      const page = Metadata.slice(start);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ MediaContainer: { size: page.length, totalSize: Metadata.length, Metadata: page, ...extra } }));
    };
    if (p === '/photo/:/transcode' || /\/(thumb|art|clearLogo)\/\d+$/.test(p)) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG); return; }
    if (p === '/library/sections') { list([], { Directory: [{ key: '1', title: 'Movies', type: 'movie' }, { key: '2', title: 'TV Shows', type: 'show' }] }); return; }
    if (p === '/library/sections/1/all') { list(films); return; }
    if (p === '/library/sections/2/all') { list([show]); return; }
    if (p === '/library/metadata/101') { list([{ ...films[0], title: lumaUp.title, Extras: { Metadata: [trailer] } }]); return; }
    if (p === '/library/metadata/202') { list([show]); return; }
    if (p === '/library/metadata/202/children') { list([season]); return; }
    if (p === '/library/metadata/203/children' || p === '/library/metadata/202/allLeaves') { list([episode]); return; }
    if (p === '/library/metadata/900') { list([trailer]); return; }
    if (p === '/library/parts/5/6/file.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 4 }); res.end('mp4!'); return; }
    if (/^\/library\/metadata\/\d+$/.test(p)) { res.writeHead(404); res.end(); return; }
    list([]);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) })));
}

// ---- Luma: its own answers, in its own words ----
const posts = [];
const lumaUp = { sources: true, choices: true, added: false, qbit: true, calendar: true, cancel: true, reviews: true, match: true, title: 'Half Watched', push: true, playing: null };
// Luma is asked from the Saturday before the week; the episodes sit on that week's Sunday, whatever today is. 9 PM New York on Sunday is Monday in UTC.
const plus = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const calendar = (start) => {
  const sun = plus(start, 1);
  const ep = (o) => ({ show: 'A Show', series_id: 1, tmdb_id: 1399, season: 2, episode: 1, title: 'One', air_date: sun, airstamp: `${plus(sun, 1)}T02:00:00+00:00`, runtime: 30, monitored: true, downloaded: false, quality: null, grab: null, poster_path: '/a.jpg', ...o });
  return [ep({}), ep({ episode: 2, title: 'Two', downloaded: true }), ep({ show: 'Had It', series_id: 2, tmdb_id: 2, downloaded: true, quality: '1080p WEB', airstamp: null }),
    ep({ show: 'Week Before', series_id: 3, air_date: start, airstamp: `${start}T15:00:00+00:00` })];
};
const releases = [
  { title: 'Half.Watched.1080p.WEB-DL.x265', quality: 'WEBDL-1080p', size: 4294967296, seeders: 90, indexer: 'TrackerB', protocol: 'torrent', download_url: 'https://t.example/x265', info_hash: 'd' },
  { title: 'Half.Watched.1080p.BluRay', quality: 'Bluray-1080p', size: 9594967296, seeders: 9, indexer: 'TrackerB', protocol: 'torrent', download_url: 'https://t.example/br', info_hash: 'e' },
  { title: 'Half.Watched.1080p.WEB-DL.x264', quality: 'WEBDL-1080p', size: 8589934592, seeders: 12, leechers: 1, indexer: 'TrackerB', protocol: 'torrent', download_url: 'https://t.example/b', info_hash: 'b' },
  { title: 'Half.Watched.2160p.REMUX', quality: 'Remux-2160p', size: 56808632124, seeders: 583, leechers: 0, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/a', info_hash: 'a' },
];
const packs = [{ title: 'A.Show.S01.1080p.WEB-DL', quality: 'WEBDL-1080p', size: 8589934592, seeders: 40, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/s1', info_hash: 'c' },
  { title: 'A.Show.S01E02.1080p.WEB-DL', quality: 'WEBDL-1080p', size: 858993459, seeders: 70, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/e2', info_hash: 'f' },
  { title: 'A.Show.S01E03-E04.1080p.WEB-DL', quality: 'WEBDL-1080p', size: 1858993459, seeders: 7, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/e34', info_hash: '0' }];
const seasonsOf = [{ season_number: 0, name: 'Specials', episode_count: 3 }, { season_number: 1, name: 'Season 1', episode_count: 8 }, { season_number: 2, name: 'Season 2', episode_count: 6 }];
async function lumaFetch(url, o = {}) {
  const u = new URL(url); const p = u.pathname;
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  if ((o.method || 'GET') !== 'GET') { posts.push({ path: p, body: JSON.parse(o.body || '{}') });
    if (p === '/api/push/subscribe') return lumaUp.push ? json({ success: true }) : json({ error: 'no' }, 500);
    if (p.startsWith('/api/downloads/cancel/')) return lumaUp.cancel ? json({ success: true, files_deleted: true }) : json({ success: false, error: 'That download has finished, so it was left alone' }, 409); if (p === '/api/plex/match/101/apply') { if (!lumaUp.match) return json({ error: 'Plex did not apply the match. Try again.' }, 502); lumaUp.title = 'The Real One'; return json({ ok: true, rating_key: 101 }); }
    if (p === '/api/check-ownership-batch') { posts.pop(); return json({ results: { 'movie:half watched_2020': { owned: true, rating_key: 101 }, 'movie:not owned_2026': { owned: false } } }); } if (p === '/api/settings/tv/shows') lumaUp.added = true; return json({ ok: true, success: true }); }
  if (p === '/api/plex/resume_info/101') return json({ has_resume_point: true, offset_ms: SPOT, time_string: '1:57:37' });
  if (p.startsWith('/api/plex/resume_info/')) return json({ has_resume_point: false, offset_ms: 0, time_string: '0:00' });
  if (p === '/api/settings/rooms') return json({ rooms: [{ id: 'den', name: 'Den', devices: [{ id: 'shield', host: '10.0.0.9', services: [{ id: 'plex', type: 'plex' }] }] }] });
  if (p === '/api/sources/all-results') return lumaUp.sources ? json({ releases: u.searchParams.get('media_type') === 'tv' ? packs : releases, trackers: [{ name: 'TrackerA', status: 'ok' }, { name: 'TrackerDown', status: 'error' }, { name: 'TrackerBusy', status: 'rate' }] }) : json({ error: 'down' }, 500);
  if (!lumaUp.choices && /profiles$|add-options$/.test(p)) return json({ error: 'Sign in first' }, 401);
  if (p === '/api/movies/watchlist/profiles') return json([{ id: 1, name: 'Any' }, { id: 9, name: '4K Remux' }]);
  if (p === '/api/settings/tv/add-options') return json({ profiles: [{ id: 3, name: 'HD', default: true }, { id: 7, name: '4K', default: false }], libraries: [{ id: 'p_tv', name: 'TV' }, { id: 'p_kids', name: 'Kids' }] });
  if (/^\/api\/tv\/seasons\/(1399|1400)$/.test(p)) return json({ success: true, seasons: seasonsOf });
  if (p === '/api/settings/tv/shows/by-tmdb/1400') return lumaUp.added ? json({ monitor: 'none', monitored: true }) : json({ error: 'Not found' }, 404);
  if (p === '/api/tv/1399') return json({ id: 1399, name: 'A Show', plex_rating_key: '202' });
  if (p === '/api/tv/1400') return json({ id: 1400, name: 'New Show', first_air_date: '2024-01-01', number_of_seasons: 2, overview: 'Plot.' });
  if (p === '/api/downloads/queue') return json(lumaUp.qbit ? { downloads: [{ title: 'Coming Down', name: 'Coming.Down.2026.1080p-GRP', hash: 'a'.repeat(40), tmdb_id: 604, media_type: 'movie', progress: 0.5, status: 'downloading', speed: 5242880, eta: '12m', size_total: 4294967296, tracker: 'IPT' }] } : { downloads: [], unavailable: true });
  if (p === '/api/downloads/history') return json({ history: [{ tmdb_title: 'A Show', tmdb_id: 1399, media_type: 'tv', season: 1, episode: 1, episode_title: 'Pilot', completed_timestamp: Math.floor(Date.now() / 1000) - 7200, origin_label: 'TV Auto', torrent_name: 'A.Show.S01E01-GRP', tracker: 'BHD', success: true }] });
  if (p === '/api/settings/tv/calendar') return lumaUp.calendar ? json({ episodes: calendar(u.searchParams.get('start')) }) : json({}, 500);
  if (p === '/api/movies/watchlist/tmdb-ids') return json({ tmdb_ids: [] });
  if (u.host === 'i.ytimg.com') return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
  if (p === '/api/plex/sessions/active') return lumaUp.playing ? json(lumaUp.playing) : json({ rooms: [] });
  if (p === '/api/push/vapid-key') return json({ publicKey: 'B'.repeat(87), enabled: true });
  if (u.host === 'images.plex.tv') return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
  if (p === '/api/home') return json({ continue_watching: [], pills: [], rails: [
    { id: 'what_youre_missing', title: 'Discover More', type: 'movie', items: [{ key: 'missing-604', type: 'movie', tmdb_id: 604, title: 'Not Owned', subtitle: '2026' }, { key: 'missing-605', type: 'movie', tmdb_id: 605, title: 'Another' }] },
    { id: 'watchlist', title: 'Coming Soon', type: 'movie', items: [{ key: 'watchlist-606', type: 'movie', tmdb_id: 606, title: 'Soon' }] }] });
  if (p === '/api/plex/file-info/101') return json({ library: 'Movies', versions: [{ resolution: '1080', size_bytes: 15853691340, bitrate_kbps: 22469, duration_ms: 5644681, container: 'mkv', parts: [{ path: '/Media/Video/Half <Watched>.mkv',
    video_streams: [{ display: 'AVC 1080p' }], audio_streams: [{ display: 'DTS-HD 5.1' }, { display: 'Commentary', default: true }], subtitle_streams: [{ display: 'English', forced: true }] }] }] });
  if (p === '/api/plex/match/101/search') return json({ results: [{ guid: 'plex://movie/old', name: 'Half Watched', year: 2020, current: true, thumb: null },
    { guid: 'plex://movie/new', name: 'The Real One', year: 1999, current: false, thumb: 'https://images.plex.tv/photo?url=https%3A%2F%2Fmetadata-static.plex.tv%2Fa.jpg' }, { guid: 'plex://movie/x', name: 'Elsewhere', year: 2001, thumb: 'https://evil.example/a.jpg' }] });
  if (p === '/api/plex/match/202/search') return json({ results: [] });
  if (p === '/api/reviews/top') return json({ reviews: lumaUp.reviews ? [{ kind: 'critic', username: 'A Critic', publication: 'The Paper', message: 'First <b>line</b>.', fresh: true, score_text: '4/5', top_critic: true, date: '2026-01-05T12:00:00' },
    { kind: 'audience', username: 'Viewer', message: 'The butler did it.', has_spoilers: true }] : [] });
  if (p === '/search') return json({ movies: [], tv_shows: [], people: u.searchParams.get('type') === 'person' && /jan/i.test(u.searchParams.get('q')) ? [{ id: 70, name: 'Jane Star', known_for_department: 'Acting', profile_path: '/j.jpg', known_for: [{ title: 'Half Watched' }] }] : [] });
  if (p === '/api/tmdb/person_by_id/71/credits' || p === '/api/tmdb/person_by_id/70/credits') return json({ person: { name: 'Jane Star', known_for: 'Acting', biography: 'Born to act.', birthday: '1980-02-03', birthplace: 'Ohio' }, credits: [
    { tmdb_id: 603, title: 'Half Watched', year: 2020, media_type: 'movie', credit_type: 'cast', role: 'Lead' }, { tmdb_id: 604, title: 'Not Owned', year: 2026, media_type: 'movie', credit_type: 'cast', role: 'Cop', directed: true },
    { tmdb_id: 9, title: 'Late Show', year: 2021, media_type: 'tv', credit_type: 'cast', role: 'Self - Guest' }] });
  if (p === '/api/movie/604') return json({ id: 604, credits: { cast: [{ id: 71, name: 'Jane Star', character: 'Cop' }] }, title: 'Not Owned', release_date: '2026-01-01', overview: 'Plot.', videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'irVNGjRFZGk', official: true }] } });
  return json({}, 404);
}

let mockHa; let plexSrv; let plex; let app; let base; let browser; let ctx; let page; let cacheDir;
const errors = [];
before(async () => {
  if (skip) return;
  mockHa = await startMockHa({ simulate: true });
  plexSrv = await startPlex();
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-luma-'));
  plex = createPlexLib({ url: plexSrv.url, token: 'tok', cacheDir, log: quiet, warm: false });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, log: quiet, plex, luma: createLuma({ base: 'http://luma.test', key: 'k', log: quiet, fetchImpl: lumaFetch, plex }) });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await ctx.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'player' }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/mobile#home`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__shMobile);
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (plex) plex.close();
  if (plexSrv) await plexSrv.close();
  if (mockHa) await mockHa.close();
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true });
});

const open = async (kind, rk, tmdb = '') => {
  posts.length = 0;
  await page.evaluate(async ([k, r, t]) => {
    const { ctx: c } = window.__shMobile;
    c.closeSheet(true);
    const src = document.querySelector('script[src*="/js/mobile/app.js"]').getAttribute('src');
    (await import(src.replace('app.js', 'media.js'))).openLumaCard(k, r, t, c);
  }, [kind, rk, tmdb]);
  await page.waitForSelector('.ld-actions');
};
const posted = async (p) => {
  for (let i = 0; i < 100 && !posts.some((x) => x.path === p); i++) await new Promise((r) => setTimeout(r, 20));
  return (posts.find((x) => x.path === p) || {}).body;
};
const tap = (sel) => page.locator(sel).first().click();

const sheetText = () => page.locator('.m-sheet-body').last().innerText();
const step = (label) => page.locator('.m-sheet').last().locator('.gm-row', { hasText: label }).click();

test('Sources for a movie: resolution, then the releases with the recommended one open, and Download sends the one tapped', { skip }, async () => {
  await open('movie', '101');
  await tap('[data-mv-sources]');
  await page.waitForSelector('[data-gm-pick]');
  assert.deepEqual((await page.locator('.gm-row b').allInnerTexts()), ['4K', '1080p']);
  assert.match(await sheetText(), /TrackerBusy reached its search limit\. Try again in a few minutes\.\s+Not searched: TrackerDown$/);
  assert.doesNotMatch(await sheetText(), /Half Watched/, 'the title is not repeated');
  await step('4K'); // one type only: that step is skipped
  assert.match(await sheetText(), /4K · Remux[\s\S]*Recommended[\s\S]*2160p\.REMUX[\s\S]*52\.9 GB · 583 seeders · TrackerA[\s\S]*Download/);
  await tap('[data-gm-back]');
  await step('1080p');
  await step('WEB-DL');
  assert.match(await page.locator('.gm-rel.rec').innerText(), /Half\.Watched\.1080p\.WEB-DL\.x264/, 'x264 before a better seeded x265');
  await tap('[data-gm-rel]:not(.rec [data-gm-rel])');
  assert.equal(posts.length, 0);
  await tap('[data-grab]');
  assert.equal((await posted('/api/downloads/add')).torrent_url, 'https://t.example/x265');
  await page.waitForFunction(() => document.querySelector('[data-grab]')?.textContent === 'Sent');
});

test('Sources for an owned show opens on its season; one episode can be picked, and Back reaches a season that is not owned', { skip }, async () => {
  await open('show', '202');
  await tap('[data-sh-sources]');
  await page.waitForSelector('[data-gm-pick]');
  assert.deepEqual(await page.locator('.gm-row b').allInnerTexts(), ['Full season', 'Several episodes', 'Episode 2']);
  await step('Episode 2');
  await tap('[data-grab]');
  const b = await posted('/api/settings/tv/grab');
  assert.deepEqual([b.tmdb_id, b.season, b.episode, b.download_url], [1399, 1, 2, 'https://t.example/e2']);
  await tap('[data-gm-back]');
  posts.length = 0;
  await step('Full season');
  await tap('[data-grab]');
  const p = await posted('/api/settings/tv/grab');
  assert.deepEqual([p.season, p.episode, p.download_url], [1, null, 'https://t.example/s1']);
  await tap('[data-gm-back]');
  await tap('[data-gm-back]');
  assert.match(await sheetText(), /Which season\?[\s\S]*Season 1\s+8 episodes\s+Season 2\s+6 episodes · Not in your library/);
  await step('Season 2');
  await page.waitForFunction(() => /No download sources found/.test([...document.querySelectorAll('.m-sheet-body')].pop().textContent));
});

test('a show that is not in the library: chosen seasons, quality and library go to Luma, and the page then says it is there', { skip }, async () => {
  await open('show', '', '1400');
  await tap('[data-sh-add]');
  await page.waitForSelector('[data-gm-add]');
  assert.equal(await page.locator('[data-gm-prof].on').innerText(), 'HD');
  assert.equal(await page.locator('[data-gm-add]').isDisabled(), true, 'two libraries: one must be picked');
  await tap('[data-gm-lib="p_kids"]');
  await tap('[data-gm-mon="pick"]');
  assert.equal(await page.locator('[data-gm-add]').isDisabled(), true, 'no season picked yet');
  await tap('[data-gm-sn="2"]');
  await tap('[data-gm-prof="7"]');
  await tap('[data-gm-add]');
  assert.deepEqual(await posted('/api/settings/tv/shows'), { tmdb_id: 1400, seasons: [2], profile_id: 7, path_id: 'p_kids' });
  await page.waitForSelector('[data-sh-added]');
  assert.equal(await page.locator('.m-sheet').count(), 0);
  // and Sources asks which season first
  await tap('[data-sh-sources]');
  await page.waitForSelector('[data-gm-season]');
  assert.doesNotMatch(await sheetText(), /Not in your library/);
});

test('Upgrade on an owned movie, and Add to Watchlist on any other, send the quality picked', { skip }, async () => {
  await open('movie', '101');
  assert.equal(await page.locator('[data-mv-wl]').count(), 0);
  await tap('[data-mv-upgrade]');
  await step('4K Remux');
  assert.deepEqual(await posted('/api/movies/watchlist'), { tmdb_id: 603, title: 'Half Watched', year: 2000, profile_id: 9 });
  await page.waitForSelector('.ld-act.green[data-mv-wl]');
  await open('movie', '', '604');
  assert.equal(await page.locator('[data-mv-upgrade]').count(), 0);
  await tap('[data-mv-wl]');
  await step('Any');
  assert.equal((await posted('/api/movies/watchlist')).profile_id, 1);
  await page.waitForSelector('.ld-watch-pill.wl-in');
});

test('when Luma refuses its choices the sheets say so', { skip }, async () => {
  lumaUp.choices = false;
  try {
    await open('movie', '101');
    await tap('[data-mv-upgrade]');
    await page.waitForSelector('[data-gm-retry]');
    lumaUp.choices = true;
    await tap('[data-gm-retry]');
    await page.waitForSelector('[data-gm-q]');
  } finally { lumaUp.choices = true; }
});

test('Sources says so when the trackers could not be searched, instead of "none found"', { skip }, async () => {
  lumaUp.sources = false;
  try {
    await open('movie', '101');
    await tap('[data-mv-sources]');
    await page.waitForFunction(() => /couldn’t search/.test(document.querySelector('.m-sheet-body')?.textContent || ''));
  } finally { lumaUp.sources = true; }
});

for (const [name, sel, offset] of [['Resume starts at the saved spot', `[data-start-at="${SPOT}"]`, SPOT], ['Play from beginning starts at 0', '[data-start-at="0"]', 0]]) {
  test(`a half-watched movie: ${name}`, { skip }, async () => {
    await open('movie', '101');
    assert.equal((await page.locator('[data-mv-play]').innerText()).trim(), 'Resume');
    await tap('[data-mv-play]');
    await tap('[data-pick-tv="den"]');
    await page.waitForSelector('[data-start-at]');
    assert.match(await page.locator('.lpb-list').innerText(), /Resume from 1:57:37[\s\S]*Play from beginning/);
    assert.equal(posts.length, 0, 'nothing plays before the choice');
    await tap(sel);
    const b = await posted('/api/player/play');
    assert.deepEqual([b.rating_key, b.resume_offset, b.room_id], [101, offset, 'den']);
  });
}

test('an episode shows its description, and with no saved spot plays straight away', { skip }, async () => {
  await open('show', '202');
  await page.waitForSelector('[data-ep-play]');
  assert.match(await page.locator('[data-ep-play]').innerText(), /The one where it starts\./);
  await tap('[data-ep-play]');
  await tap('[data-pick-tv="den"]');
  const b = await posted('/api/player/play');
  assert.deepEqual([b.rating_key, b.resume_offset], [204, 0]);
});

test('Trailer: a library title plays the Plex trailer, any other its YouTube trailer', { skip }, async () => {
  await open('movie', '101');
  await tap('[data-mv-trailer]');
  assert.equal(await page.locator('.m-video-box video').getAttribute('src'), '/api/luma/trailer/900');
  assert.equal((await fetch(`${base}/api/luma/trailer/900`)).headers.get('content-type'), 'video/mp4');
  await open('movie', '', '604');
  await tap('[data-mv-trailer]');
  assert.match(await page.locator('.m-video-box iframe').getAttribute('src'), /\/embed\/irVNGjRFZGk\?/);
});

test('Movie Wheel deals movies, spins and names a pick', { skip }, async () => {
  await page.evaluate(() => { const { ctx: c, go } = window.__shMobile; c.closeSheet(true); go('media', 'wheel'); });
  await page.waitForSelector('[data-wh-spin]:not([disabled])');
  assert.equal(await page.locator('[data-wheel-g] text').count(), 12);
  await tap('[data-wh-spin]');
  await page.waitForSelector('[data-wh-open]');
  assert.match(await page.locator('.m-ctrl.on').innerText(), /Tonight’s Pick: (Film \d+|Half Watched)/);
});

const goTo = (...a) => page.evaluate((x) => { const { ctx: c, go } = window.__shMobile; c.closeSheet(true); go(...x); }, a);
const text = () => page.locator('[data-lp-body]').last().innerText(); // the sheet on top

test('Activity: progress, speed and time left; the arrow shows the file and tracker; a row opens its title', { skip }, async () => {
  await goTo('more', 'activity');
  await page.waitForSelector('.lp-bar i');
  assert.match(await text(), /Coming Down\s+50% · 5\.0 MB\/s · 12m left[\s\S]*A Show\s+S1E1 Pilot · TV Auto · 2h ago/);
  assert.equal(await page.locator('.lp-bar i').getAttribute('style'), 'width:50%');
  assert.doesNotMatch(await text(), /Coming\.Down\.2026/);
  await tap('[data-lp-file]');
  assert.match(await text(), /Coming\.Down\.2026\.1080p-GRP\s+Tracker: IPT · 4\.0 GB/);
  await tap('[data-lp-open="show:1399"]');
  await page.waitForSelector('.ld-actions');
});

test('Cancel Download asks first, sends only the ID, and shows why Luma refused', { skip }, async () => {
  posts.length = 0;
  await goTo('more', 'activity');
  await tap('[data-lp-file]');
  await tap('[data-lp-cancel]');
  await tap('[data-no]');
  assert.equal(posts.length, 0);
  lumaUp.cancel = false;
  try {
    await tap('[data-lp-cancel]');
    await tap('[data-yes]');
    await page.waitForFunction(() => /it was left alone/.test(document.body.innerText));
  } finally { lumaUp.cancel = true; }
  await page.waitForFunction(() => !document.querySelector('[data-yes]'));
  await tap('[data-lp-cancel]');
  await tap('[data-yes]');
  await page.waitForFunction(() => /Download canceled/.test(document.body.innerText));
  assert.deepEqual(posts.map((x) => [x.path, x.body]), Array(2).fill([`/api/downloads/cancel/${'a'.repeat(40)}`, {}]));
  for (const hash of ['all', `${'a'.repeat(40)}|${'b'.repeat(40)}`, null]) {
    assert.equal((await fetch(`${base}/api/luma/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hash }) })).status, 400);
  }
  assert.equal(posts.length, 2);
});

test('Activity says qBittorrent is not answering instead of "nothing downloading"', { skip }, async () => {
  lumaUp.qbit = false;
  try {
    await goTo('home');
    await new Promise((r) => setTimeout(r, 4100)); // the server keeps the queue 4 s
    await goTo('more', 'activity');
    await page.waitForFunction(() => /qBittorrent isn’t answering/.test(document.querySelector('[data-lp-body]')?.textContent || ''));
  } finally { lumaUp.qbit = true; }
});

test('the TV Calendar pill on Media opens the calendar: New York days, episodes together, and what is missing', { skip }, async () => {
  await goTo('home');
  await goTo('media');
  await tap('[data-lh-pill="tv-calendar"]');
  await page.waitForSelector('.cal-day.today');
  assert.equal(await page.locator('.cal-day').count(), 7);
  await tap('[data-cal-week="-7"]');
  await page.waitForFunction(() => !document.querySelector('.cal-day.today'));
  await page.locator('.cal-day').first().click();
  assert.match(await text(), /Sunday, [\s\S]*9 PM\s+A Show\s+S02E01–E02 · 2 episodes\s+Missing\s+Time not announced\s+Had It\s+S02E01 · One\s+In library · 1080p WEB/);
  assert.doesNotMatch(await text(), /Week Before/);
  await page.locator('.cal-day').nth(3).click();
  assert.match(await text(), /Nothing airs this day/);
  await tap('[data-cal-today]');
  await page.waitForSelector('.cal-day.today.on');
  lumaUp.calendar = false;
  try {
    await tap('[data-cal-week="7"]');
    await page.waitForSelector('[data-lp-retry]');
  } finally { lumaUp.calendar = true; }
  await tap('[data-lp-retry]');
  await page.waitForSelector('.cal-day');
  assert.equal((await fetch(`${base}/api/luma/tvcalendar?week=nope`)).status, 400);
});

test('Libraries: the pill on Media lists them; a library loads on scroll, jumps to a letter, filters by genre, and Back returns', { skip }, async () => {
  await goTo('home');
  await goTo('media');
  await tap('[data-lh-pill="libraries"]');
  await page.waitForSelector('[data-lib="Movies"]');
  assert.deepEqual(await page.locator('[data-lib]').allInnerTexts(), ['Movies', 'TV Shows']);
  await tap('[data-lib="Movies"]');
  const count = () => page.locator('[data-lib-grid] .m-poster').count();
  await page.waitForSelector('[data-lib-grid] .m-poster');
  assert.match(await text(), /131 titles/);
  for (let i = 0; i < 40 && (await count()) < 131; i++) { await page.evaluate(() => { [...document.querySelectorAll('.m-page-body')].pop().scrollTop = 1e6; }); await page.waitForTimeout(50); }
  assert.equal(await count(), 131);
  const box = await page.locator('[data-lib-az]').boundingBox();
  await page.mouse.click(box.x + 12, box.y + box.height * (8.5 / 27)); // H
  await page.waitForFunction(() => document.querySelectorAll('[data-lib-grid] .m-poster').length === 1);
  assert.match(await page.locator('[data-lib-grid]').innerText(), /Half Watched/);
  await tap('[data-lib-up]');
  await page.waitForFunction(() => document.querySelectorAll('[data-lib-grid] .m-poster').length === 61);
  await tap('[data-lib-genre]');
  await tap('[data-g="Western"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-lib-grid] .m-poster').length === 3);
  assert.equal(await page.locator('[data-lib-az]').isVisible(), false);
  const shut = () => page.evaluate(() => [...document.querySelectorAll('.m-page > .m-notch')].pop().click());
  await shut();
  await page.waitForFunction(() => location.hash === '#media/library' && document.querySelectorAll('.m-page').length === 2);
  assert.deepEqual(await page.locator('[data-lib]').allInnerTexts(), ['Movies', 'TV Shows']);
  await tap('[data-lib="Movies"]');
  await page.goBack(); // the phone's own Back does the same
  await page.waitForFunction(() => location.hash === '#media/library' && document.querySelectorAll('.m-page').length === 2);
  await tap('[data-lib="Movies"]');
  await page.waitForSelector('[data-lib-grid] .m-poster');
  await page.reload();
  await page.waitForSelector('[data-lib-grid] .m-poster');
  assert.match(await page.locator('.m-top-title').innerText(), /^Movies$/);
  await shut();
  await page.waitForFunction(() => location.hash === '#home' && !document.querySelector('.m-page')); // opened by its address: Home is under it
  assert.deepEqual(errors, []);
});

const pageText = () => page.evaluate(() => document.body.innerText);
test('Reviews on a title: critics with their verdict, a spoiler hidden until tapped, nothing when there are none', { skip }, async () => {
  await open('movie', '101');
  await page.waitForSelector('[data-rev]');
  const rail = await page.locator('.rv-rail').innerText();
  assert.match(rail, /A Critic\s+The Paper · Top critic\s+4\/5\s+First <b>line<\/b>\./);
  assert.doesNotMatch(rail, /butler/);
  await tap('[data-rev="1"]');
  await page.waitForFunction(() => /The butler did it/.test(document.querySelector('.rv-list')?.innerText || ''));
  assert.match(await page.locator('.rv-list').innerText(), /January 5, 2026/);
  lumaUp.reviews = false;
  try {
    await open('movie', '', '604');
    await page.waitForSelector('[data-cast]');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-rev]').count(), 0);
  } finally { lumaUp.reviews = true; }
});

test('a cast member opens their page: the right person, what is in the library, and their other work', { skip }, async () => {
  await open('movie', '', '604');
  await tap('[data-cast="Jane Star"]');
  await page.waitForSelector('[data-pp-open]');
  assert.match(await pageText(), /Born February 3, 1980\s+Ohio\s+Born to act\./);
  assert.equal(await page.locator('[data-pp-open]').count(), 2);
  assert.equal(await page.locator('.pp-own').count(), 1);
  await tap('[data-pp-sort]');
  assert.match(await page.locator('[data-pp-open]').first().innerText(), /Not Owned/);
  await tap('[data-pp-g="directing"]');
  assert.equal(await page.locator('[data-pp-open]').count(), 1);
  await tap('[data-pp-g="self"]');
  assert.match(await page.locator('[data-pp-open]').innerText(), /Late Show/);
  await tap('[data-pp-g="acting"]');
  await tap('[data-pp-open="movie:101:603"]');
  await page.waitForSelector('[data-mv-play]');
});

test('Search finds people; the server says so when a person is unknown', { skip }, async () => {
  await page.evaluate(() => { const { ctx: c } = window.__shMobile; c.closeSheet(true); c.openSearch(); });
  await page.locator('[data-ls-in]').fill('jane');
  await page.waitForSelector('[data-person="70"]');
  await tap('.ls-shelf [data-ls-f="movies"]');
  assert.equal(await page.locator('[data-person]').count(), 0);
  await tap('.ls-shelf [data-ls-f="people"]');
  assert.match(await page.locator('[data-person]').innerText(), /Jane Star\s+Acting · Half Watched/);
  await tap('[data-person]');
  await page.waitForSelector('[data-pp-open]');
  const st = async (q) => (await fetch(`${base}/api/luma/${q}`)).status;
  assert.deepEqual([await st('person?name=Nobody&kind=movie&tmdb=604'), await st('person?name=Jane&kind=x'), await st('people?q=j')], [404, 400, 400]);
});

test('Movie Wheel filters: genre, unwatched and rating narrow it, Clear undoes them, and an empty wheel says so', { skip }, async () => {
  await goTo('media', 'wheel');
  const says = (re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('.wf-n')?.textContent || ''), re);
  await says('^131 movies match');
  await tap('[data-wf="genre"]');
  await tap('[data-v="Western"]');
  await says('^3 movies match');
  assert.equal(await page.locator('[data-wheel-g] text').count(), 3);
  await tap('[data-wf="rated"]');
  await tap('[data-v="90"]');
  await says('No movies match');
  assert.equal(await page.locator('[data-wh-spin]').isDisabled(), true);
  await tap('[data-wf-clear]');
  await says('^131 movies match');
  await tap('[data-wf="unwatched"]');
  await page.waitForSelector('[data-wf="unwatched"].on');
  await tap('[data-wf-clear]');
  await tap('[data-wf="actor"]');
  await page.locator('[data-wf-q]').fill('zz');
  await page.waitForFunction(() => /Nobody by that name|Couldn’t search/.test(document.querySelector('[data-wf-out]')?.textContent || ''));
  assert.deepEqual(errors, []);
});

const hold = async (sel, ms = 600, dx = 0) => {
  await page.locator(sel).scrollIntoViewIfNeeded();
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + 40, b.y + 40);
  await page.mouse.down();
  if (dx) { await page.waitForTimeout(100); await page.mouse.move(b.x + 40 + dx, b.y + 40); }
  await page.waitForTimeout(ms);
  await page.mouse.up();
};
test('Media: holding a missing movie hides it, holding one on the watchlist removes it; a tap or a swipe does neither', { skip }, async () => {
  await goTo('home');
  await goTo('media');
  const missing = '[data-rail="what_youre_missing"] [data-luma-card$=":604"]';
  await page.waitForSelector(missing);
  posts.length = 0;
  await hold(missing, 600, 30);
  assert.equal(await page.locator('[data-yes]').count(), 0);
  await page.evaluate(() => window.__shMobile.ctx.closeSheet(true));
  await hold(missing);
  await page.waitForTimeout(150);
  assert.match(await sheetText(), /Not Owned\s+It won’t be suggested again/);
  assert.equal(await page.locator('.ld-portal').count(), 0, 'the hold does not also open the title');
  await tap('[data-no]');
  assert.equal(posts.length, 0);
  await hold(missing);
  await page.waitForTimeout(150);
  await tap('[data-yes]');
  await page.waitForFunction((x) => !document.querySelector(x), missing);
  assert.deepEqual(posts[0], { path: '/api/rails/what-youre-missing/dismiss', body: { tmdb_id: 604 } });
  assert.equal(await page.locator('[data-rail="what_youre_missing"] [data-luma-card]').count(), 1);
  await hold('[data-rail="watchlist"] [data-luma-card]');
  await page.waitForTimeout(150);
  await tap('[data-yes]');
  await page.waitForFunction(() => !document.querySelector('[data-rail="watchlist"]'));
  assert.equal(posts[1].path, '/api/movies/watchlist/606');
  await tap('[data-rail="what_youre_missing"] [data-luma-card]');
  await page.waitForSelector('.ld-portal');
});

test('File Info shows the copy tapped; Fix Match changes only to a match Plex offered, then the title opens afresh', { skip }, async () => {
  await open('movie', '101');
  await tap('[data-mv-file="0"]');
  await page.waitForSelector('.fi-path');
  assert.match(await sheetText(), /1080p[\s\S]*14\.8 GB[\s\S]*22\.5 Mbps[\s\S]*1h 34m[\s\S]*Half <Watched>\.mkv[\s\S]*Commentary Playing by default[\s\S]*English Forced/);
  await tap('[data-fi-fix]');
  await page.waitForSelector('[data-fm-pick="1"]');
  assert.equal(await page.locator('[data-fm-pick="0"]').count(), 0, 'the current match cannot be picked');
  const arts = await page.locator('[data-fm-out] img').evaluateAll((l) => l.map((i) => i.getAttribute('src')));
  assert.equal(arts.length, 1);
  assert.match(arts[0], /^\/api\/luma\/img\/match\/[a-f0-9]{16}$/);
  assert.equal((await fetch(base + arts[0])).headers.get('content-type'), 'image/png');
  posts.length = 0;
  const pick = async () => { await tap('[data-fm-pick="1"]'); await tap('[data-yes]'); };
  await tap('[data-fm-pick="1"]');
  await tap('[data-no]');
  assert.equal(posts.length, 0);
  lumaUp.match = false;
  await pick();
  await page.waitForFunction(() => /Plex did not apply the match/.test(document.body.innerText));
  lumaUp.match = true;
  await page.waitForSelector('[data-fm-pick="1"]');
  await pick();
  await page.waitForFunction(() => !document.querySelector('.m-sheet') && /The Real One/.test(document.querySelector('.ld-portal')?.innerHTML || ''));
  assert.deepEqual(posts.at(-1), { path: '/api/plex/match/101/apply', body: { guid: 'plex://movie/new', name: 'The Real One', year: 1999 } });
  const n = posts.length;
  const send = async (b, r = 'match') => (await fetch(`${base}/api/luma/${r}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status;
  assert.deepEqual([await send({ rk: '101', id: 'f'.repeat(16) }), await send({ rk: '101', id: 'plex://movie/x' }), await send({ rk: '102', id: arts[0].slice(-16) }), await send({ tmdb: 'x' }, 'dismiss')], [410, 410, 410, 400]);
  assert.equal(posts.length, n);
});

test('a show in the library has Fix Match too', { skip }, async () => {
  await open('show', '202');
  await tap('[data-sh-fix]');
  await page.waitForFunction(() => /Plex found nothing by that name/.test(document.querySelector('[data-fm-out]')?.textContent || ''));
  assert.deepEqual(errors, []);
});

const PLAYING = { rooms: [
  { roomName: 'Den', session: { ratingKey: '204', type: 'episode', title: 'Pilot', grandparentTitle: 'A Show', parentIndex: '1', index: '1', grandparentThumb: '/library/metadata/202/thumb/5', thumb: '/library/metadata/204/thumb/5', state: 'paused', viewOffset: 600000, duration: 1380000 }, activity: null },
  { roomName: 'Loft <b>', session: null, activity: { appName: 'YouTube', title: 'A Video', thumb: 'https://img.youtube.com/vi/abcdefghijk/hqdefault.jpg', position: 60, duration: 0, state: 'playing' } },
  { roomName: 'Patio', session: null, activity: { appName: 'Live TV', title: 'Watching Live TV', thumb: 'https://evil.example/a.jpg', state: 'playing' } },
  { roomName: 'Attic', session: null, activity: null }, { roomName: 'Porch', session: null, activity: null }],
unmatched: [{ userName: 'Pat', playerName: 'Den', ratingKey: '101', type: 'movie', title: 'Half Watched', year: '2000', thumb: '/library/metadata/101/thumb/5', state: 'playing', viewOffset: 1000000, duration: 8000000 }] };
test('Now Playing: each room, then friends; a title in the library opens; a failure never reads as nothing playing', { skip }, async () => {
  lumaUp.playing = null;
  await goTo('home');
  await goTo('media');
  await tap('[data-lh-pill="rooms"]');
  await page.waitForSelector('[data-lp-retry]');
  lumaUp.playing = PLAYING;
  await tap('[data-lp-retry]');
  await page.waitForSelector('.np-where');
  assert.match(await text(), /Den\s+A Show\s+S1 E1 · Pilot\s+Paused · 13m left\s+Loft <b>\s+A Video\s+YouTube\s+Playing\s+Patio\s+Live TV\s+Playing\s+Nothing playing in Attic or Porch\.\s+Friends & Family\s+Pat · Den\s+Half Watched\s+2000\s+Playing · 1h 57m left/);
  const arts = await page.locator('[data-lp-body] img').evaluateAll((l) => l.map((i) => i.getAttribute('src')));
  assert.equal(arts.length, 3, 'an unknown address is not used');
  assert.equal(arts[1], '/api/luma/img/yt/abcdefghijk');
  assert.equal((await fetch(base + arts[1])).status, 200);
  await tap('[data-lp-open="show:202"]');
  await page.waitForSelector('.ld-portal');
});

test('Notifications: on signs the phone up with Luma, a test reaches it, off forgets it; a failed sign-up stays off', { skip }, async () => {
  const p2 = await ctx.newPage();
  await p2.addInitScript(() => {
    let sub = null;
    const make = () => ({ endpoint: 'https://web.push.apple.com/abc', options: {}, toJSON() { return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }; }, async unsubscribe() { sub = null; return true; } });
    window.PushManager = window.PushManager || class {};
    window.Notification = class { static permission = 'default'; static async requestPermission() { this.permission = 'granted'; return 'granted'; } };
    Object.defineProperty(navigator.serviceWorker, 'ready', { value: Promise.resolve({ pushManager: { getSubscription: async () => sub, subscribe: async () => (sub = make()) } }) });
  });
  p2.on('pageerror', (e) => errors.push(e.message));
  await p2.goto(`${base}/mobile#more`);
  await p2.waitForFunction(() => window.__shMobile);
  await p2.locator('[data-m-act="notifications"]').click();
  posts.length = 0;
  lumaUp.push = false;
  await p2.locator('[data-push-sw]:not([disabled])').click();
  await p2.waitForFunction(() => /Couldn’t change notifications/.test(document.body.innerText));
  await p2.waitForSelector('[data-push-sw][aria-checked="false"]:not([disabled])');
  lumaUp.push = true;
  posts.length = 0;
  await p2.locator('[data-push-sw]').click();
  await p2.locator('[data-push-test]').click();
  await p2.waitForFunction(() => /Sent\. It should arrive/.test(document.body.innerText));
  await p2.locator('[data-push-sw]').click();
  await p2.waitForSelector('[data-push-sw][aria-checked="false"]:not([disabled])');
  const endpoint = 'https://web.push.apple.com/abc';
  assert.deepEqual(posts, [{ path: '/api/push/subscribe', body: { endpoint, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } } }, { path: '/api/push/test', body: { endpoint } }, { path: '/api/push/unsubscribe', body: { endpoint } }]);
  // Luma would post to this address: only a browser maker's push service will do
  for (const bad of ['http://web.push.apple.com/a', 'https://192.168.1.1/a', 'https://web.push.apple.com.evil.example/a', 'https://web.push.apple.com:8443/a', 'https://x@fcm.googleapis.com/a', 7]) {
    const r = await fetch(`${base}/api/luma/push/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: bad }) });
    assert.equal(r.status, 400, String(bad));
  }
  assert.equal(posts.length, 3);
  // a tapped notification: at the start and on coming back, once
  const leave = (l) => p2.evaluate(async (x) => (await caches.open('smarthome-link-v1')).put('/link', new Response(JSON.stringify({ at: Date.now(), ...x }))), l);
  await leave({ kind: 'movie', tmdb: '603' });
  await p2.reload();
  await p2.waitForSelector('.ld-portal');
  await leave({ page: 'activity' });
  await p2.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p2.waitForFunction(() => location.hash === '#more/activity');
  await p2.evaluate(() => window.__shMobile.go('home'));
  await leave({ page: 'activity', at: Date.now() - 600000 });
  await p2.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p2.waitForTimeout(300);
  assert.equal(await p2.evaluate(() => location.hash), '#home', 'an old one is dropped');
  await p2.close();
  assert.deepEqual(errors, []);
});

test('the Sources sheet: a centered heading under the grabber, no close button; pulling it down or a tap outside closes only it', { skip }, async () => {
  await open('movie', '101');
  const pull = (sel, by) => page.evaluate(([q, dy]) => {
    const el = document.querySelector(q); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + 10;
    const fire = (type, cy) => { const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: cy }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    fire('touchstart', y); fire('touchmove', y + dy / 2); fire('touchmove', y + dy); fire('touchend', y + dy);
  }, [sel, by]);
  for (const shut of ['.m-sheet .m-notch', '.m-sheet-body', '']) {
    await tap('[data-mv-sources]');
    await page.waitForSelector('[data-gm-pick]');
    await page.waitForTimeout(260);
    const at = await page.evaluate(() => { const b = (q) => document.querySelector(q).getBoundingClientRect(); const h = b('.m-sheet h3'); const g = b('.m-sheet .m-notch'); return { x: document.querySelectorAll('.m-sheet svg path[d^="M6 6l12"]').length, off: Math.abs(h.x + h.width / 2 - (g.x + g.width / 2)), under: h.y >= g.bottom }; });
    assert.equal(at.x, 0);
    assert.ok(at.off < 1.5 && at.under, JSON.stringify(at));
    if (shut) {
      await pull(shut, 40);
      await page.waitForTimeout(260);
      assert.equal(await page.locator('.m-sheet').count(), 1, 'a small pull springs back');
      await pull(shut, 160);
    } else await page.mouse.click(195, 30);
    await page.waitForFunction(() => !document.querySelector('.m-sheet'));
    assert.equal(await page.locator('.ld-portal').count(), 1, 'the title stays open');
  }
});

test('Home: the bar stays put while it scrolls, changes in the house do not rebuild it, and nothing playing offers what was being watched', { skip }, async () => {
  await goTo('home');
  await page.waitForSelector('.hm-wx');
  await page.evaluate(() => { document.querySelector('.hm-nav').mark = 1; document.querySelector('.hm-wx').mark = 1; document.querySelector('.m-stage').style.minHeight = '3000px'; });
  const bar = () => page.evaluate(() => document.querySelector('.hm-nav').getBoundingClientRect().y);
  const a = await bar();
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.waitForTimeout(100);
  assert.equal(await bar(), a);
  assert.ok(await page.evaluate(() => scrollY) > 500);
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.__shMobile.go('home'); });
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.hm-nav').mark, document.querySelector('.hm-wx').mark, scrollY > 500]), [1, 1, true], 'nothing that reads the same is drawn again');
  await page.evaluate(() => { document.querySelector('.m-stage').style.minHeight = ''; window.scrollTo(0, 0); });
  await tap('.hm-nav [data-sub="cameras"]');
  assert.equal(await page.evaluate(() => location.hash), '#smarthome/cameras');
  assert.deepEqual(errors, []);
});
