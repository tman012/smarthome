'use strict';
// v2.9.47: Libraries on the Media card opens a library list and a scrollable poster grid.
// The existing home rails stay as they are. A fake Luma only; nothing real is contacted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const SHOTS = process.env.SHOT_DIR || '';

const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', host: '10.0.0.9', services: [{ id: 's1', type: 'plex' }] }] }], defaultPlaybackTarget: { roomId: 'fam' } };
function movie(i) {
  return {
    rating_key: 1000 + i,
    title: `Title ${String(i + 1).padStart(3, '0')}`,
    year: 2000 + (i % 26),
    type: 'movie',
    poster_url: `/api/img/plex?url=${encodeURIComponent(`/library/metadata/${1000 + i}/thumb/5`)}`,
  };
}
const LIBS = { libraries: [
  { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
  { id: '4', title: '4K Movies', type: 'movie', source: 'plex', enabled: false },
  { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true },
  { id: '9', title: 'Letters', type: 'movie', source: 'plex', enabled: true },
  { id: 'watchlist', title: 'Watchlist', type: 'movie', source: 'watchlist', enabled: true },
] };
const J = {
  '/api/home': { rails: [
    { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026' }] },
    { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013' }] },
    { id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E2' }] },
  ] },
  '/api/home/libraries': LIBS,
  '/api/plex/movie/11': { title: 'A Movie', year: 2013, tmdb_id: 77, duration: 6704096, summary: 'Plot', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/movie/1000': { title: 'Title 001', year: 2000, tmdb_id: 77, duration: 6704096, summary: 'Plot', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/tv/30': { title: 'A Show', year: 2020, tmdb_id: 5, summary: 'A show.', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/tv/30/seasons': { seasons: [{ index: 1, ratingKey: 301, leafCount: 2 }] },
  '/api/tv/seasons/5': { seasons: [{ season_number: 1, episodes: [{ episode_number: 1, name: 'One' }, { episode_number: 2, name: 'Two' }] }] },
  '/api/settings/rooms': ROOMS,
};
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
function browse(url) {
  const u = new URL(url);
  const name = u.searchParams.get('library') || '';
  const offset = Number(u.searchParams.get('offset') || 0);
  const limit = Number(u.searchParams.get('limit') || 48);
  const sort = u.searchParams.get('sort') || 'title';
  const direction = u.searchParams.get('direction') || (sort === 'title' ? 'asc' : 'desc');
  if (name === 'TV Shows') {
    return { movies: [{ ratingKey: 30, title: 'A Show', year: 2020, type: 'show', thumbPath: '/library/metadata/30/thumb/5' }], total: 1, from_cache: true, has_more: false };
  }
  if (name === 'Letters') {
    const movies = LETTER_SORT.slice(offset, offset + limit).map(([rating_key, title, year]) => ({
      rating_key, title, year, type: 'movie', poster_url: `/api/img/plex?url=/library/metadata/${rating_key}/thumb/5`,
    }));
    return { movies, total: LETTER_SORT.length, from_cache: false, has_more: offset + movies.length < LETTER_SORT.length };
  }
  if (name !== 'Movies') return { movies: [], total: 0, from_cache: true };
  const total = 60;
  const idxs = [];
  for (let i = 0; i < total; i++) idxs.push(i);
  if (sort !== 'title' && direction === 'desc') idxs.reverse();
  const slice = idxs.slice(offset, offset + limit);
  const movies = slice.map((i) => movie(i));
  return { movies, total, from_cache: true, has_more: offset + movies.length < total };
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('Libraries on the Media card: the rails stay, the list opens, a library scrolls, a title opens the existing detail', { skip }, async () => {
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const p = u.pathname + u.search;
    if ((o.method || 'GET') === 'POST') return new Response('{"success":true}', { status: 200 });
    if (u.pathname === '/api/library/browse/cached' || u.pathname === '/api/library/browse') {
      return new Response(JSON.stringify(browse(url)), { status: 200 });
    }
    const hit = J[p] || J[u.pathname];
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await page.waitForSelector('.gang[data-id]');
    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media .md-pc');
    const rails = await page.$$eval('.sheet.media .md-rail h3', (hs) => hs.map((h) => h.textContent));
    assert.deepEqual(rails, ['Recently Released', 'Recently Added Movies', 'Recently Added TV']);
    assert.equal(await page.locator('.sheet.media [data-libs]').textContent(), 'Libraries');
    assert.equal(await page.locator('.sheet.media .md-libs-btn.on').count(), 0);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'card-with-libraries.png') });

    await page.click('.sheet.media [data-libs]');
    await page.waitForSelector('.sheet.media [data-lib="Movies"]');
    const names = await page.$$eval('.sheet.media [data-lib]', (b) => b.map((x) => x.textContent));
    assert.deepEqual(names, ['Movies', '4K Movies', 'TV Shows', 'Letters']);
    assert.equal(await page.locator('.sheet.media .md-rail').count(), 0, 'home rails are not shown in the library list');
    assert.ok(await page.locator('.sheet.media .md-libs-btn.on').count());
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'library-list.png') });

    await page.click('.sheet.media [data-lib="Movies"]');
    await page.waitForSelector('.sheet.media [data-lib-grid] .md-pc[data-rk="1000"]');
    assert.equal(await page.locator('.sheet.media .md-libh h3').textContent(), 'Movies');
    const firstCount = await page.locator('.sheet.media [data-lib-grid] .md-pc').count();
    assert.equal(firstCount, 48);
    await page.evaluate(() => { const s = document.querySelector('.sheet.media [data-scroll]'); s.scrollTop = s.scrollHeight; });
    await page.waitForFunction(() => document.querySelectorAll('.sheet.media [data-lib-grid] .md-pc').length >= 60);
    assert.equal(await page.locator('.sheet.media [data-lib-grid] .md-pc').count(), 60);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'library-grid-scrolled.png') });

    await page.click('.sheet.media [data-lib-grid] .md-pc[data-rk="1000"]');
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="play"]');
    assert.equal(await page.locator('.sheet.media .md-x.in .md-logo h2, .sheet.media .md-x.in .md-logo img').count() > 0, true);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'title-detail.png') });
    await page.click('.sheet.media [data-act="back"]');
    await page.waitForFunction(() => !document.querySelector('.sheet.media.md-open'));
    assert.ok(await page.locator('.sheet.media [data-lib-grid] .md-pc').count());
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.media [data-lib="Movies"]');
    await page.click('.sheet.media [data-lib="Letters"]');
    await page.waitForSelector('.sheet.media [data-lib-grid] .md-pc');
    const letters = await page.$$eval('.sheet.media [data-az] [data-az-l]', (els) => els.map((e) => e.textContent));
    assert.deepEqual(letters, '#ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
    assert.equal(await page.locator('.sheet.media [data-az]').isVisible(), true);
    const box = await page.locator('.sheet.media [data-az]').boundingBox();
    assert.ok(box && box.width >= 40);
    const yM = box.y + ((13 + 0.5) / 27) * box.height;
    const xM = box.x + box.width / 2;
    await page.mouse.move(xM, yM);
    await page.mouse.down();
    await page.waitForSelector('.sheet.media [data-az-bubble]:not([hidden])');
    assert.equal((await page.locator('.sheet.media [data-az-bubble]').textContent()).trim(), 'M');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'library-grid-az.png') });
    await page.mouse.up();
    await page.waitForFunction(() => {
      const t = document.querySelector('.sheet.media [data-lib-grid] .md-pc .md-pt');
      return t && t.textContent === 'The Matrix';
    });
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.media [data-lib="Movies"]');
    await page.click('.sheet.media [data-lib="Movies"]');
    await page.waitForSelector('.sheet.media [data-sort-open]');
    await page.click('.sheet.media [data-sort-open]');
    await page.waitForSelector('.sheet.media .md-lay [data-sort-card]');
    const sortOpts = await page.$$eval('.sheet.media [data-sort-id]', (els) => els.map((e) => e.textContent));
    assert.deepEqual(sortOpts, ['Title', 'Date Added', 'Release Date', 'Rating', 'Year']);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'sort-popup.png') });
    await page.click('.sheet.media [data-sort-id="added"]');
    await page.waitForFunction(() => {
      const t = document.querySelector('.sheet.media [data-lib-grid] .md-pc .md-pt');
      return t && t.textContent === 'Title 060';
    });
    assert.equal(await page.locator('.sheet.media [data-az]').isVisible(), false);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'grid-sorted-date-added.png') });
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.media [data-lib="Movies"]');
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.media .md-rail h3');
    const rails2 = await page.$$eval('.sheet.media .md-rail h3', (hs) => hs.map((h) => h.textContent));
    assert.deepEqual(rails2, ['Recently Released', 'Recently Added Movies', 'Recently Added TV']);
    assert.equal(errors.join('\n'), '');
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
