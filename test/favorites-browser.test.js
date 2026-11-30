'use strict';
// v2.9.122: the Favorites pill in Video Home, its poster grid, the Party Mode / Go to Show popup, the room picker, and the
// Favorites and Buttons sections of Settings. A fake Luma and a fake Plex only; nothing real is contacted or played.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu, request } = require('./helpers');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const ROOMS = { rooms: [
  { id: 'lr', name: 'Living Room', devices: [{ id: 'dev-lr', host: '10.0.0.21', services: [{ id: 'svc-lr', type: 'plex' }] }] },
  { id: 'fam', name: 'Family Room', devices: [{ id: 'dev-fam', host: '10.0.0.22', services: [{ id: 'svc-fam', type: 'plex' }] }] },
], defaultPlaybackTarget: { roomId: 'lr' } };
const J = {
  '/api/home': { rails: [] },
  '/api/home/libraries': { libraries: [{ id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true }, { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true }] },
  '/api/library/browse': { movies: [], total: 0, genres: ['Comedy', 'Drama'] },
  '/api/plex/tv/501': { title: "Blue's Clues & You!", year: 2019, summary: 'Blue and Josh', thumbPath: '/library/metadata/501/thumb/9', artPath: '/library/metadata/501/art/9' },
  '/api/plex/tv/501/seasons': { seasons: [{ index: 1, ratingKey: 601, title: 'Season 1', leafCount: 20 }] },
  '/api/settings/rooms': ROOMS,
};

// a 2x2 PNG for every Plex picture
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mN8z8DwnwEIGBkZGBgYAAAhFQMBhD4z3gAAAABJRU5ErkJggg==', 'base64');

function fakePlex() {
  const cards = {
    501: { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019', poster: '' },
    502: { kind: 'show', rk: '502', title: 'Bluey', sub: '2018', poster: '' },
  };
  return {
    configured: true,
    async warm() {},
    async card(rk) { return cards[rk] || null; },
    async search() { return { results: [cards[501], cards[502], { kind: 'movie', rk: '9', title: 'Blue Movie', sub: '2001' }] }; },
  };
}

async function start() {
  const posts = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const p = u.pathname + u.search;
    if (u.pathname === '/api/img/plex') return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    if ((o.method || 'GET') === 'POST') {
      posts.push({ path: u.pathname, body: JSON.parse(o.body || '{}') });
      if (u.pathname === '/api/plex/playqueue') return new Response('{"success":true,"play_queue_id":4711}', { status: 200 });
      return new Response('{"success":true}', { status: 200 });
    }
    const hit = J[p] || J[u.pathname];
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-favb-'));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ favorites: { items: [{ rk: '501', title: "Blue's Clues & You!" }, { rk: '502', title: 'Bluey' }] } }));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir, log: { log() {}, warn() {}, error() {} }, plex: fakePlex(), luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { posts, port, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

const SHOTS = process.env.SHOT_DIR || '';
const shot = async (page, name) => { if (SHOTS) { await new Promise((r) => setTimeout(r, 400)); await page.screenshot({ path: path.join(SHOTS, name) }); } };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function waitSettings(port, pred) {
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const r = await request(port, { path: '/api/settings' });
    if (r.json && r.json.settings && pred(r.json.settings)) return r.json.settings;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error('settings were not saved in time');
}

test('Favorites: an italic pill like the genres, Plex posters, a centered Party Mode / Go to Show popup, and Party Mode shuffles the show in the chosen room', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/?room=kitchen`);
    await page.waitForSelector('#homeBtn', { state: 'attached' });
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video [data-fav-pill]');
    const pill = await page.$eval('.sheet.hub.video [data-fav-pill]', (e) => ({ text: e.textContent, cls: e.className, style: getComputedStyle(e).fontStyle, first: e === e.parentElement.firstElementChild }));
    assert.deepEqual(pill, { text: 'Favorites', cls: 'hub-pill', style: 'italic', first: true });
    await page.waitForSelector('.sheet.hub.video .hub-pill[data-genre="Comedy"]');
    const looks = await page.$$eval('.sheet.hub.video .hub-pill', (els) => els.map((e) => { const c = getComputedStyle(e); return [c.fontStyle, c.fontSize, c.fontWeight, c.height, c.backgroundColor].join('|'); }));
    assert.equal(new Set(looks).size, 1, 'the Favorites pill looks exactly like the genre pills');

    await shot(page, 'fav-video-home.png');
    await page.click('.sheet.hub.video [data-fav-pill]');
    await page.waitForSelector('.sheet.media [data-fav-grid] .md-pc');
    await shot(page, 'fav-grid.png');
    assert.equal(await page.$eval('.sheet.media .md-libh h3', (e) => e.textContent), 'Favorites');
    assert.equal(await page.$eval('.sheet.media .md-libh h3', (e) => getComputedStyle(e).fontStyle), 'normal');
    assert.deepEqual(await page.$$eval('.sheet.media [data-fav-grid] .md-pt', (els) => els.map((e) => e.textContent)), ["Blue's Clues & You!", 'Bluey']);
    assert.deepEqual(await page.$$eval('.sheet.media [data-fav-grid] .md-ps', (els) => els.map((e) => e.textContent)), ['2019', '2018']);

    // the popup: centered, two choices, closes on a tap outside
    await page.click('.sheet.media [data-fav-grid] .md-pc[data-rk="501"]');
    await page.waitForSelector('.sheet.media .md-lay.in .fx-card');
    assert.deepEqual(await page.$$eval('.fx-card [data-fav-act]', (els) => els.map((e) => [e.dataset.favAct, e.textContent, e.tagName])), [['party', 'Party Mode', 'BUTTON'], ['go', 'Go to Show', 'BUTTON']]);
    // the header: the show's backdrop and poster from Plex, the title (no logo here) and the year
    await page.waitForSelector('.fx-card [data-fx-art] img.in');
    assert.ok(await page.$('.fx-card .fx-poster img'));
    assert.equal(await page.$eval('.fx-card .fx-tt', (e) => [e.textContent, getComputedStyle(e).display !== 'none', getComputedStyle(e).fontStyle].join('|')), "Blue's Clues & You!|true|normal");
    assert.equal(await page.$eval('.fx-card .fx-sub', (e) => e.textContent), '2019');
    const look = await page.$eval('.fx-card', (c) => { const p = c.querySelector('.fx-btn.pri'); const q = c.querySelector('.fx-btn.sec'); const a = p.getBoundingClientRect(); const b = q.getBoundingClientRect(); return { side: Math.abs(a.top - b.top) < 1 && b.left > a.right, pri: getComputedStyle(p).backgroundColor, h: Math.round(a.height) }; });
    assert.deepEqual(look, { side: true, pri: 'rgba(255, 248, 238, 0.95)', h: 64 });
    const box = await page.$eval('.fx-card', (e) => { const r = e.getBoundingClientRect(); const l = e.closest('.md-lay').getBoundingClientRect(); return { dx: Math.abs((r.left + r.right) / 2 - (l.left + l.right) / 2), dy: Math.abs((r.top + r.bottom) / 2 - (l.top + l.bottom) / 2) }; });
    assert.ok(box.dx < 2 && box.dy < 2, `centered ${JSON.stringify(box)}`);
    await shot(page, 'fav-popup.png');
    await page.mouse.click(30, 780);
    await page.waitForFunction(() => !document.querySelector('.sheet.media .md-lay'));
    assert.deepEqual(s.posts, []);

    // Go to Show: the show's detail page; Back returns to Favorites
    await page.click('.sheet.media [data-fav-grid] .md-pc[data-rk="501"]');
    await page.click('.fx-card [data-fav-act="go"]');
    await page.waitForSelector('.sheet.media .md-x.in');
    await page.waitForFunction(() => (document.querySelector('.sheet.media .md-x.in') || {}).textContent.includes('Blue and Josh'));
    await page.click('.sheet.media .md-x.in [data-act="back"]');
    await page.waitForFunction(() => !document.querySelector('.sheet.media .md-x.in'));
    assert.ok(await page.$('.sheet.media [data-fav-grid]'));
    assert.deepEqual(s.posts, []);

    // Party Mode: the room picker, then a whole-show shuffle in the chosen room
    await page.click('.sheet.media [data-fav-grid] .md-pc[data-rk="501"]');
    await page.click('.fx-card [data-fav-act="party"]');
    await page.waitForSelector('.sheet.media .md-lay .fx-card .fx-room[data-room]');
    assert.deepEqual(await page.$$eval('.md-lay .fx-room', (els) => els.map((e) => [e.tagName, e.querySelector('b').textContent, !!e.querySelector('.fx-chip svg'), !!e.querySelector('.fx-chev')])), [['BUTTON', 'Living Room', true, true], ['BUTTON', 'Family Room', true, true]]);
    assert.deepEqual(await page.$eval('.md-lay .fx-card .fx-meta', (e) => [e.querySelector('.fx-h').textContent, e.querySelector('.fx-sub').textContent]), ['Party Mode', "Blue's Clues & You!"]);
    assert.ok(await page.$('.md-lay .fx-card .fx-poster img'));
    await shot(page, 'fav-rooms.png');
    await page.click('.md-lay .fx-room[data-room="fam"]');
    await page.waitForFunction(() => /Shuffling in Family Room/.test((document.querySelector('.sheet.media [data-toast]') || {}).textContent || '') && document.querySelector('.sheet.media [data-toast]').classList.contains('ok'));
    assert.deepEqual(s.posts, [
      { path: '/api/plex/playqueue', body: { rating_key: 501, shuffle: true } },
      { path: '/api/player/play', body: { rating_key: 501, client_ip: '10.0.0.22', room_id: 'fam', resume_offset: 0, play_queue_id: 4711, device_id: 'dev-fam', service_id: 'svc-fam' } },
    ]);
    await page.click('.sheet.media [data-hub-back]');
    await page.waitForSelector('.sheet.hub.video');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Settings: Favorites adds, orders and removes Plex shows; Buttons changes the Blues room, show and cooldown', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/settings#favorites`);
    await page.waitForSelector('[data-fav-q]');
    assert.equal(await page.locator('h1').innerText(), 'Favorites');
    assert.deepEqual(await page.$$eval('[data-fav-rm]', (els) => els.map((e) => e.closest('.row').querySelector('.lab').textContent)), ["Blue's Clues & You!", 'Bluey']);
    await page.click('[data-fav-rm="502"]');
    await waitSettings(s.port, (st) => st.favorites.items.length === 1);
    await page.fill('[data-fav-q]', 'blue');
    await page.waitForSelector('[data-fav-results] [data-fav-add="502"]');
    assert.equal(await page.$('[data-fav-results] [data-fav-add="9"]'), null, 'movies are not offered');
    await shot(page, 'settings-fav-search.png');
    await page.click('[data-fav-results] [data-fav-add="502"]');
    let st = await waitSettings(s.port, (x) => x.favorites.items.length === 2);
    assert.deepEqual(st.favorites.items, [{ rk: '501', title: "Blue's Clues & You!" }, { rk: '502', title: 'Bluey' }]);
    await page.click('[data-move="fav"][data-id="502"][data-dir="-1"]');
    st = await waitSettings(s.port, (x) => x.favorites.items[0].rk === '502');

    await page.click('[data-nav="buttons"]');
    await page.waitForSelector('[data-btn-room="blues"]');
    assert.equal(await page.locator('h1').innerText(), 'Buttons');
    assert.equal(await page.$eval('[data-btn-room="blues"]', (e) => e.value), 'Living Room');
    assert.equal(await page.$eval('[data-btn-cooldown="blues"]', (e) => e.value), '300');
    assert.match(await page.$eval('[data-btn="blues"]', (e) => e.textContent), /Blue's Clues & You!/);
    await page.selectOption('[data-btn-room="blues"]', 'Family Room');
    st = await waitSettings(s.port, (x) => x.buttons.items[0].room === 'Family Room');
    await page.click('[data-btn-show="blues"]');
    await page.fill('[data-btn-q="blues"]', 'blu');
    await page.waitForSelector('[data-btn-results="blues"] [data-btn-pick][data-rk="502"]');
    await page.click('[data-btn-results="blues"] [data-btn-pick][data-rk="502"]');
    st = await waitSettings(s.port, (x) => x.buttons.items[0].show === 'Bluey');
    assert.equal(st.buttons.items[0].rk, '502');
    await shot(page, 'settings-buttons.png');
    await page.fill('[data-btn-cooldown="blues"]', '120');
    st = await waitSettings(s.port, (x) => x.buttons.items[0].cooldownSeconds === 120);
    const b = st.buttons.items[0];
    assert.deepEqual([b.id, b.deviceId, b.press, b.room, b.show, b.rk, b.cooldownSeconds, b.enabled], ['blues', '58b3aa6c36f39b54baf9e9a4b9054ce3', 'short', 'Family Room', 'Bluey', '502', 120, true]);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
