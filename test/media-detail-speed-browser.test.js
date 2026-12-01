'use strict';
// Seed the detail sheet from the poster so the title is on screen before the delayed metadata returns.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', host: '10.0.0.9', services: [{ id: 's1', type: 'plex' }] }] }], defaultPlaybackTarget: { roomId: 'fam' } };
const LIBS = { libraries: [
  { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
] };
const MOVIE = {
  rating_key: 1000, title: 'Title 001', year: 2000, type: 'movie',
  poster_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F1000%2Fthumb%2F5',
};
function browse() {
  return { movies: [MOVIE], total: 1, from_cache: true, has_more: false };
}
const DETAIL = {
  rating_key: 1000, title: 'Title 001', year: 2000, type: 'movie', in_library: true,
  summary: 'A long plot that arrives later.', runtime: 120, rating: 'PG',
  genres: ['Action'], tmdb_id: 11,
  poster_url: MOVIE.poster_url, backdrop_url: MOVIE.poster_url,
};

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('a poster opens the detail sheet at once, then the plot fills in', { skip }, async () => {
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url);
    if ((o.method || 'GET') === 'POST') return new Response('{"success":true}', { status: 200 });
    if (u.pathname === '/api/library/browse/cached' || u.pathname === '/api/library/browse') {
      return new Response(JSON.stringify(browse()), { status: 200 });
    }
    if (u.pathname === '/api/plex/movie/1000') {
      await new Promise((r) => setTimeout(r, 750));
      return new Response(JSON.stringify(DETAIL), { status: 200 });
    }
    const hits = {
      '/api/home/libraries': LIBS,
      '/api/settings/rooms': ROOMS,
      '/api/home': { rails: [
        { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026' }] },
        { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013' }] },
      ] },
    };
    const hit = hits[u.pathname + u.search] || hits[u.pathname];
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await page.waitForSelector('.gang[data-id]');
    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media .md-pc');
    await page.click('.sheet.media [data-libs]');
    await page.waitForSelector('.sheet.media [data-lib="Movies"]');
    await page.click('.sheet.media [data-lib="Movies"]');
    await page.waitForSelector('.sheet.media [data-lib-grid] .md-pc');
    const t0 = Date.now();
    await page.click('.sheet.media [data-lib-grid] .md-pc');
    await page.waitForFunction(() => {
      const h = document.querySelector('.sheet.media .md-x.in .md-logo h2');
      return h && !h.hidden && h.textContent.trim() === 'Title 001';
    });
    const seedMs = Date.now() - t0;
    assert.ok(seedMs < 400, `seed paint should be well under the 750ms metadata delay, was ${seedMs}ms`);
    const plotBefore = await page.$eval('.sheet.media .md-x.in .md-plot', (el) => el.textContent.trim());
    assert.equal(plotBefore, '');
    await page.waitForFunction(() => {
      const p = document.querySelector('.sheet.media .md-x.in .md-plot');
      return p && p.textContent.includes('arrives later');
    });
    const filledMs = Date.now() - t0;
    assert.ok(filledMs >= 700, `plot should wait on the delayed metadata, was ${filledMs}ms`);
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
