'use strict';
// v2.9.51: Video Home and the Home hub replace the Live TV, Media, Climate and Cameras menu buttons.
// A fake Luma only; nothing real is contacted or played.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openHomeMenu } = require('./helpers');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const SHOTS = process.env.SHOT_DIR || '';

const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', host: '10.0.0.9', services: [{ id: 's1', type: 'plex' }] }] }], defaultPlaybackTarget: { roomId: 'fam' } };
const LIBS = { libraries: [
  { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
  { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true },
] };
const J = {
  '/api/home': { rails: [
    { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026', art_path: '/library/metadata/9/art/5' }] },
    { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013' }] },
    { id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E2' }] },
  ] },
  '/api/home/libraries': LIBS,
  '/api/library/genres?library=Movies': { genres: ['Action', 'Comedy', 'Science Fiction', 'Drama', 'Kids'] },
  '/api/plex/movie/9': { title: 'A New Film', year: 2026, tmdb_id: 77, duration: 7200000, summary: 'Plot', backdrop_url: '/api/img/plex?url=/library/metadata/9/art/5', clearlogo_url: '/api/img/plex?url=/library/metadata/9/clearLogo/5' },
  '/api/plex/movie/11': { title: 'A Movie', year: 2013, tmdb_id: 77, duration: 6704096, summary: 'Plot', genres: [{ tag: 'Comedy' }] },
  '/api/settings/rooms': ROOMS,
};

function browse(url) {
  const u = new URL(url);
  const name = u.searchParams.get('library') || '';
  const genre = u.searchParams.get('genre') || '';
  if (name === 'TV Shows') {
    return { movies: [{ ratingKey: 30, title: 'A Show', year: 2020, type: 'show', thumbPath: '/library/metadata/30/thumb/5' }], total: 1, from_cache: true, has_more: false };
  }
  if (name === 'Movies' && genre === 'Comedy') {
    return { movies: [
      { rating_key: 2001, title: 'The Mask', year: 1994, type: 'movie' },
      { rating_key: 2002, title: 'Superbad', year: 2007, type: 'movie' },
    ], total: 2, from_cache: false, has_more: false };
  }
  if (name !== 'Movies') return { movies: [], total: 0, from_cache: true };
  const movies = [];
  for (let i = 0; i < 8; i++) movies.push({ rating_key: 1000 + i, title: `Title ${String(i + 1).padStart(3, '0')}`, year: 2000 + i, type: 'movie' });
  return { movies, total: 8, from_cache: true, has_more: false };
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function start() {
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
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const closed = (page) => page.waitForSelector('.sheet', { state: 'detached' });

test('the menu is Home, Music, Video and Rooms; Video Home has tiles, genre pills, and Movies still has rails and Libraries', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/?room=kitchen`);
    await page.waitForSelector('#clk');
    await page.mouse.click(24, 24);
    await page.waitForFunction(() => document.body.dataset.view === 'home');
    await openHomeMenu(page);
    const btns = await page.$$eval('.sheet.menu [data-pill]', (els) => els.map((e) => [e.dataset.pill, e.querySelector('b').textContent]));
    assert.deepEqual(btns, [['home', 'Home'], ['audio', 'Music'], ['video', 'Video'], ['rooms', 'Rooms']]);
    assert.equal(await page.$('.sheet.menu [data-pill="livetv"], .sheet.menu [data-pill="media"], .sheet.menu [data-pill="climate"], .sheet.menu [data-pill="cameras"]'), null);
    await page.waitForSelector('.scrim.in .sheet.menu');
    await new Promise((r) => setTimeout(r, 200));
    await shot(page, 'panel.png');

    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video');
    assert.equal(await page.$eval('.sheet.hub.video .hub-back span', (e) => e.textContent), 'Video Home');
    const backFont = await page.$eval('.sheet.hub.video .hub-back', (e) => {
      const s = getComputedStyle(e);
      const span = getComputedStyle(e.querySelector('span'));
      const chev = e.querySelector('svg, .ic');
      const r = e.getBoundingClientRect();
      const cr = chev ? chev.getBoundingClientRect() : {};
      return { style: s.fontStyle, weight: s.fontWeight, size: s.fontSize, gap: s.gap, x: Math.round(r.x), y: Math.round(r.y), chev: Math.round(cr.height || 0), spanStyle: span.fontStyle };
    });
    assert.equal(backFont.style, 'normal');
    assert.equal(backFont.spanStyle, 'normal');
    assert.equal(backFont.weight, '700');
    assert.equal(backFont.size, '32px');
    assert.equal(backFont.gap, '22px');
    assert.equal(backFont.x, 48);
    assert.equal(backFont.y, 48);
    assert.equal(backFont.chev, 42);
    assert.deepEqual(await page.$$eval('.sheet.hub.video [data-hub]', (b) => b.map((x) => [x.dataset.hub, x.querySelector('b').textContent])), [['movies', 'Movies'], ['tv', 'TV Shows'], ['sports', 'Sports'], ['livetv', 'Live TV']]);
    const tileFont = await page.$eval('.sheet.hub.video .hub-tile b', (e) => getComputedStyle(e).fontStyle);
    assert.equal(tileFont, 'normal');
    const marks = await page.$$eval('.sheet.hub.video .hub-mark', (els) => els.map((svg) => ({
      text: [...svg.querySelectorAll('text')].map((t) => t.textContent),
      shine: !!svg.querySelector('.hub-mark-shine, rect'),
    })));
    assert.deepEqual(marks.map((m) => m.text), [['movies'], ['tv'], ['sports'], ['live tv']]);
    assert.ok(marks.every((m) => !m.shine && m.text.length === 1));
    await page.waitForSelector('.sheet.hub.video .hub-pill');
    const pills = await page.$$eval('.sheet.hub.video .hub-pill', (b) => b.map((x) => x.textContent));
    assert.deepEqual(pills, ['Favorites', 'Sci-Fi', 'Drama', 'Kids', 'Comedy']);
    assert.equal(await page.$eval('.sheet.hub.video .hub-pill', (e) => getComputedStyle(e).fontStyle), 'italic');
    await page.waitForFunction(() => document.querySelector('.hub-brand .hub-tt, .hub-brand .hub-logo'));
    await page.waitForSelector('.scrim.in .sheet.hub.video');
    await new Promise((r) => setTimeout(r, 200));
    await shot(page, 'video-home.png');

    await page.click('.sheet.hub.video .hub-pill[data-genre="Comedy"]');
    await page.waitForSelector('.sheet.media [data-lib-grid] .md-pc');
    assert.equal(await page.$eval('.sheet.media .md-libh h3', (e) => e.textContent), 'Comedy');
    const titles = await page.$$eval('.sheet.media [data-lib-grid] .md-pt', (els) => els.map((e) => e.textContent));
    assert.deepEqual(titles, ['The Mask', 'Superbad']);
    await page.waitForSelector('.scrim.in .sheet.media');
    await new Promise((r) => setTimeout(r, 200));
    await shot(page, 'genre-grid.png');
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.hub.video');
    await page.click('.sheet.hub.video [data-hub-back]');
    await closed(page);

    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media .md-pc');
    const rails = await page.$$eval('.sheet.media .md-rail h3', (hs) => hs.map((h) => h.textContent));
    assert.deepEqual(rails, ['Recently Released', 'Recently Added Movies', 'Recently Added TV']);
    assert.equal(await page.locator('.sheet.media [data-libs]').textContent(), 'Libraries');
    assert.equal(await page.$eval('.sheet.media > .hub-back', (e) => getComputedStyle(e).fontStyle), 'normal');
    await page.click('.sheet.media .md-pc');
    await page.waitForSelector('.sheet.media .md-x.in .hub-back');
    assert.equal(await page.$('.sheet.media .md-x .tv-back'), null);
    const det = await page.$eval('.sheet.media .md-x.in .hub-back', (e) => {
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      const chev = e.querySelector('svg, .ic');
      const cr = chev ? chev.getBoundingClientRect() : {};
      const span = e.querySelector('span');
      return { text: e.textContent.trim(), hasSpan: !!span, style: s.fontStyle, weight: s.fontWeight, size: s.fontSize, x: Math.round(r.x), y: Math.round(r.y), z: s.zIndex, chev: Math.round(cr.height || 0) };
    });
    assert.equal(det.text, '');
    assert.equal(det.style, 'normal');
    assert.equal(det.weight, '700');
    assert.equal(det.size, '32px');
    assert.equal(det.x, 48);
    assert.equal(det.y, 48);
    assert.equal(det.chev, 42);
    await page.click('.sheet.media .md-x.in [data-act="back"]');
    await page.waitForFunction(() => !document.querySelector('.sheet.media .md-x.in'));
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.hub.video');
    await page.click('.sheet.hub.video [data-hub-back]');
    await closed(page);

    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video [data-hub="tv"]');
    await page.click('.sheet.hub.video [data-hub="tv"]');
    await page.waitForSelector('.sheet.media .md-libh h3');
    assert.equal(await page.$eval('.sheet.media .md-libh h3', (e) => e.textContent), 'TV Shows');
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.hub.video');
    await page.click('.sheet.hub.video [data-hub-back]');
    await closed(page);

    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.sheet.hub.homehub');
    assert.equal(await page.$eval('.sheet.hub.homehub .hub-back span', (e) => e.textContent), 'Home');
    assert.equal(await page.$eval('.sheet.hub.homehub .hub-back', (e) => getComputedStyle(e).fontStyle), 'normal');
    assert.deepEqual(await page.$$eval('.sheet.hub.homehub [data-hub]', (b) => b.map((x) => [x.dataset.hub, x.querySelector('b').textContent])), [['climate', 'Climate'], ['cameras', 'Cameras'], ['tvs', "TV's"], ['printer', '3D Printer']]);
    assert.equal(await page.$eval('.sheet.hub.homehub .hub-tile b', (e) => getComputedStyle(e).fontStyle), 'normal');
    assert.equal(await page.$eval('.sheet.hub.homehub .hub-tile-cameras b', (e) => getComputedStyle(e).fontStyle), 'normal');
    const glance = await page.$$eval('.sheet.hub.homehub [data-climate-glance] .hub-glance-item', (els) => els.map((el) => [el.querySelector('em').textContent, el.querySelector('small').textContent]));
    assert.deepEqual(glance, [['74°', 'Main Floor'], ['72°', 'Second Floor']]);
    assert.equal(await page.$eval('.sheet.hub.homehub [data-hub="climate"]', (e) => e.dataset.mode), 'heat');
    assert.ok(await page.$('.sheet.hub.homehub [data-hub="cameras"] .hub-tile-photo'));
    const layout = await page.evaluate(() => {
      const sheet = document.querySelector('.sheet.hub.homehub');
      const back = sheet.querySelector('.hub-back');
      const tiles = [...sheet.querySelectorAll('.hub-tile')];
      const sr = sheet.getBoundingClientRect();
      const headerBottom = back.getBoundingClientRect().bottom;
      const box = tiles.reduce((a, el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.min(a.top, r.top), bottom: Math.max(a.bottom, r.bottom), left: Math.min(a.left, r.left), right: Math.max(a.right, r.right) };
      }, { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity });
      return {
        above: box.top - headerBottom,
        below: sr.bottom - box.bottom,
        left: box.left - sr.left,
        right: sr.right - box.right,
        fontStyle: [...sheet.querySelectorAll('.hub-tile b')].map((b) => getComputedStyle(b).fontStyle),
      };
    });
    assert.deepEqual(layout.fontStyle, ['normal', 'normal']);
    assert.ok(Math.abs(layout.above - layout.below) <= 2, `vertical centering ${layout.above} vs ${layout.below}`);
    assert.ok(Math.abs(layout.left - layout.right) <= 2, `horizontal centering ${layout.left} vs ${layout.right}`);
    await page.waitForSelector('.scrim.in .sheet.hub.homehub');
    await new Promise((r) => setTimeout(r, 250));
    await shot(page, 'home-hub.png');
    await page.click('.sheet.hub.homehub [data-hub-back]');
    await closed(page);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'home');

    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video');
    await page.click('.sheet.hub.video [data-hub-back]');
    await closed(page);
    assert.deepEqual(errors.filter((e) => !/status of 50\d/.test(e)), []);
    await ctx.close();
  } finally { await s.close(); }
});
