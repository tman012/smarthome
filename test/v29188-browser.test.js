'use strict';
// v2.9.188 (mock Home Assistant, a fake Luma and a fake Plex only; nothing real is contacted or played):
// the Media hub shows Favorites and the curated genre pills again. Favorites opens the saved shows,
// and Party Mode posts the same play-queue + player/play body it always did (no real TV is called).
// SHOT_DIR=<dir> also writes the render.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mN8z8DwnwEIGBkZGBgYAAAhFQMBhD4z3gAAAABJRU5ErkJggg==', 'base64');

const ROOMS = { rooms: [
  { id: 'lr', name: 'Living Room', devices: [{ id: 'dev-lr', host: '10.0.0.21', services: [{ id: 'svc-lr', type: 'plex' }] }] },
  { id: 'fam', name: 'Family Room', devices: [{ id: 'dev-fam', host: '10.0.0.22', services: [{ id: 'svc-fam', type: 'plex' }] }] },
], defaultPlaybackTarget: { roomId: 'lr' } };

const J = {
  '/api/home': { rails: [
    { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026', poster_url: '/library/metadata/9/thumb/1' }] },
  ] },
  '/api/home/libraries': { libraries: [{ id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true }, { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true }] },
  '/api/library/browse': { movies: [{ rating_key: 21, title: 'A Comedy', year: 2020, type: 'movie', thumbPath: '/library/metadata/21/thumb/1' }], total: 1, genres: ['Comedy', 'Drama'] },
  '/api/plex/tv/501': { title: "Blue's Clues & You!", year: 2019, summary: 'Blue and Josh', thumbPath: '/library/metadata/501/thumb/9', artPath: '/library/metadata/501/art/9' },
  '/api/plex/tv/501/seasons': { seasons: [{ index: 1, ratingKey: 601, title: 'Season 1', leafCount: 20 }] },
  '/api/settings/rooms': ROOMS,
};

function fakePlex() {
  const cards = {
    501: { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019', poster: '' },
    502: { kind: 'show', rk: '502', title: 'Bluey', sub: '2018', poster: '' },
  };
  return {
    configured: true,
    async warm() {},
    async card(rk) { return cards[rk] || null; },
    async search() { return { results: Object.values(cards) }; },
    async genres() { return { genres: ['Science Fiction', 'Drama', 'Children', 'Comedy', 'Documentary'], libraries: ['Movies'] }; },
  };
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const posts = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url);
    if (u.pathname === '/api/img/plex' || u.pathname.startsWith('/api/img/')) {
      return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    if ((o.method || 'GET') === 'POST') {
      posts.push({ path: u.pathname, body: JSON.parse(o.body || '{}') });
      if (u.pathname === '/api/plex/playqueue') return new Response('{"success":true,"play_queue_id":4711}', { status: 200 });
      return new Response('{"success":true}', { status: 200 });
    }
    const hit = J[u.pathname + u.search] || J[u.pathname];
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-188-'));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    favorites: { items: [{ rk: '501', title: "Blue's Clues & You!" }, { rk: '502', title: 'Bluey' }] },
  }));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const plex = fakePlex();
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir,
    log: { log() {}, warn() {}, error() {} },
    plex,
    luma: createLuma({ base: 'http://luma.test', key: 'k', log: { log() {}, warn() {}, error() {} }, fetchImpl, plex }),
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { posts, mock, app, port, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

test('Media hub: Favorites and genre pills sit in Browse under the tiles, Favorites opens the saved shows, and Party Mode posts the play request without calling a real TV', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${s.url}/`);
    await page.click('.cp-nav [data-tab="media"]');
    await page.waitForSelector('.mh-genres [data-fav-pill]');
    await page.waitForSelector('.mh-genres .hub-pill[data-genre="Comedy"]');
    const pills = await page.$$eval('.mh-genres .hub-pill', (els) => els.map((e) => ({
      text: e.textContent, fav: e.hasAttribute('data-fav-pill'), genre: e.dataset.genre || '', style: getComputedStyle(e).fontStyle,
    })));
    assert.deepEqual(pills.map((p) => p.text), ['Favorites', 'Sci-Fi', 'Drama', 'Kids', 'Comedy', 'Documentaries']);
    assert.equal(pills[0].fav, true);
    assert.ok(pills.every((p) => p.style === 'normal'), 'v2.9.223: clean upright glass pills');
    const fit = await page.evaluate(() => {
      const vh = innerHeight;
      const cards = [...document.querySelectorAll('.mh-tile')].map((el) => el.getBoundingClientRect().bottom);
      document.querySelector('.mh-genres').scrollIntoView({ block: 'end' });
      const row = document.querySelector('.mh-genres').getBoundingClientRect();
      return { cardsOn: cards.every((b) => b <= vh), pillsOn: row.bottom <= vh + 1 && row.top >= 0, browse: !!document.querySelector('.mh-browse [data-hub-genres]') };
    });
    assert.equal(fit.cardsOn, true, 'the five tiles fit on the first screen');
    assert.equal(fit.pillsOn, true, 'the pill row scrolls fully into view');
    assert.equal(fit.browse, true, 'the pills are the Browse section');
    if (SHOT) { await sleep(300); await page.screenshot({ path: path.join(SHOT, 'media-genres-favs-v29188.png') }); }

    await page.click('.mh-genres [data-fav-pill]');
    await page.waitForSelector('.sheet.media [data-fav-grid] .md-pc');
    assert.equal(await page.$eval('.sheet.media .md-libh h3', (e) => e.textContent), 'Favorites');
    assert.deepEqual(await page.$$eval('.sheet.media [data-fav-grid] .md-pt', (els) => els.map((e) => e.textContent)), ["Blue's Clues & You!", 'Bluey']);

    await page.click('.sheet.media [data-fav-grid] .md-pc[data-rk="501"]');
    await page.waitForSelector('.fx-card [data-fav-act="party"]');
    await page.click('.fx-card [data-fav-act="party"]');
    await page.waitForSelector('.fx-room[data-room="fam"]');
    await page.click('.fx-room[data-room="fam"]');
    await page.waitForFunction(() => /Shuffling in Family Room/.test((document.querySelector('[data-toast]') || {}).textContent || ''));
    assert.deepEqual(s.posts, [
      { path: '/api/plex/playqueue', body: { rating_key: 501, shuffle: true } },
      { path: '/api/player/play', body: { rating_key: 501, client_ip: '10.0.0.22', room_id: 'fam', resume_offset: 0, play_queue_id: 4711, device_id: 'dev-fam', service_id: 'svc-fam' } },
    ]);

    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.mh-genres [data-fav-pill]');
    await page.click('.mh-genres .hub-pill[data-genre="Comedy"]');
    await page.waitForFunction(() => (document.querySelector('.sheet.media .md-libh h3') || {}).textContent === 'Comedy');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
