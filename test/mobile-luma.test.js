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
const films = [film(101, 'Half Watched', { viewOffset: SPOT, Guid: [{ id: 'tmdb://603' }] }), ...Array.from({ length: 14 }, (_, i) => film(110 + i, `Film ${i}`))];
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
    if (p === '/library/metadata/101') { list([{ ...films[0], Extras: { Metadata: [trailer] } }]); return; }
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
const lumaUp = { sources: true };
const releases = [
  { title: 'Half.Watched.1080p.WEB-DL', quality: 'WEBDL-1080p', size: 8589934592, seeders: 12, leechers: 1, indexer: 'TrackerB', protocol: 'torrent', download_url: 'https://t.example/b', info_hash: 'b' },
  { title: 'Half.Watched.2160p.REMUX', quality: 'Remux-2160p', size: 56808632124, seeders: 583, leechers: 0, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/a', info_hash: 'a' },
];
const packs = [{ title: 'A.Show.S01.1080p.WEB-DL', quality: 'WEBDL-1080p', size: 8589934592, seeders: 40, indexer: 'TrackerA', protocol: 'torrent', download_url: 'https://t.example/s1', info_hash: 'c' }];
async function lumaFetch(url, o = {}) {
  const u = new URL(url); const p = u.pathname;
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  if ((o.method || 'GET') !== 'GET') { posts.push({ path: p, body: JSON.parse(o.body || '{}') }); return json({ ok: true, success: true }); }
  if (p === '/api/plex/resume_info/101') return json({ has_resume_point: true, offset_ms: SPOT, time_string: '1:57:37' });
  if (p.startsWith('/api/plex/resume_info/')) return json({ has_resume_point: false, offset_ms: 0, time_string: '0:00' });
  if (p === '/api/settings/rooms') return json({ rooms: [{ id: 'den', name: 'Den', devices: [{ id: 'shield', host: '10.0.0.9', services: [{ id: 'plex', type: 'plex' }] }] }] });
  if (p === '/api/sources/all-results') return lumaUp.sources ? json({ releases: u.searchParams.get('media_type') === 'tv' ? packs : releases, trackers: [] }) : json({ error: 'down' }, 500);
  if (p === '/api/downloads/queue') return json({ downloads: [{ title: 'Coming Down', media_type: 'movie', progress: 0.5, status: 'downloading' }] });
  if (p === '/api/downloads/history') return json({ history: [] });
  if (p === '/api/movies/watchlist/tmdb-ids') return json({ tmdb_ids: [] });
  if (p === '/api/movie/604') return json({ id: 604, title: 'Not Owned', release_date: '2026-01-01', overview: 'Plot.', videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'irVNGjRFZGk', official: true }] } });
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

test('Sources lists what the trackers returned, and Grab downloads the release that was tapped', { skip }, async () => {
  await open('movie', '101');
  await tap('[data-mv-sources]');
  await page.waitForSelector('[data-grab]');
  const rows = await page.locator('.m-sheet .m-ctrl').allInnerTexts();
  assert.equal(rows.length, 2);
  assert.match(rows[0], /2160p\.REMUX[\s\S]*2160p · REMUX · 52\.9 GB · 583 seeds · TrackerA/);
  await page.locator('[data-grab]').nth(1).click();
  assert.equal((await posted('/api/downloads/add')).torrent_url, 'https://t.example/b');
});

test('Sources for a show lists the season pack and grabs it for that season', { skip }, async () => {
  await open('show', '202');
  await tap('[data-sh-sources]');
  await tap('[data-grab]');
  const b = await posted('/api/settings/tv/grab');
  assert.deepEqual([b.tmdb_id, b.season, b.download_url], [1399, 1, 'https://t.example/s1']);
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

test('Activity shows a half-finished download as 50%', { skip }, async () => {
  await page.evaluate(() => window.__shMobile.go('more', 'activity'));
  await page.waitForSelector('.p3-prog-bar i');
  assert.match(await page.locator('[data-lp-body]').innerText(), /Coming Down\s+50%/);
  assert.equal(await page.locator('.p3-prog-bar i').getAttribute('style'), 'width:50%');
  assert.deepEqual(errors, []);
});
