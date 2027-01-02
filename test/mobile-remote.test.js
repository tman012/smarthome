'use strict';
// v2.9.298: the phone app's TV Remote is only a remote. Every /api/tvs answer here is made up and every tap is caught: no TV is reached.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };
const KEYS = ['power', 'menu', 'up', 'down', 'left', 'right', 'ok', 'back', 'play_pause', 'home', 'vol_down', 'mute', 'vol_up'];
const ROOMS = [{ room: 'foyer', name: 'Foyer', state: 'playing', title: 'VLC' }, { room: 'office', name: 'Office', state: 'off' }];
const CARD = { state: 'playing', title: 'A Show', sub: 'S1 E5 · Pilot', app: 'Plex', art: '/api/media/pic', pos: 60, dur: 3600 };
const sent = []; const errors = [];
let refuse = false; let mockHa; let app; let browser; let page;

before(async () => {
  if (skip) return;
  mockHa = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, log: quiet });
  app.start();
  await app.listen(0, '127.0.0.1');
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/tvs', (r) => r.fulfill({ json: { ok: true, rooms: ROOMS } }));
  await page.route('**/api/tvs/control*', (r) => {
    const q = r.request();
    if (q.method() === 'POST') { sent.push(q.postDataJSON()); return r.fulfill({ status: refuse ? 409 : 200, json: { ok: !refuse } }); }
    const office = q.url().includes('office');
    return r.fulfill({ json: { ok: true, card: office ? { state: 'off' } : CARD, caps: { on: !office, ok: office ? [] : KEYS } } });
  });
  await page.route('**/api/media/pic', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' }));
  await page.goto(`http://127.0.0.1:${app.server.address().port}/mobile#smarthome/tvs`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.rmt-key.lit');
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mockHa) await mockHa.close();
});

test('nothing over the remote, and no words on its keys', { skip }, async () => {
  const got = await page.evaluate(() => ({
    chips: document.querySelectorAll('.m-page .m-chip, .m-page .m-top').length,
    words: [...document.querySelectorAll('.rmt [data-tv-cmd]')].map((b) => b.textContent.trim()).join(''),
    apps: document.querySelectorAll('[data-tv-app]').length,
    volume: (([u, d]) => u.x === d.x && u.bottom <= d.top)(['vol_up', 'vol_down'].map((a) => document.querySelector(`[data-tv-cmd="${a}"]`).getBoundingClientRect())),
    unnamed: [...document.querySelectorAll('.rmt button')].filter((b) => !b.getAttribute('aria-label')).length,
    arcs: ['vol_down', 'vol_up'].map((a) => document.querySelector(`[data-tv-cmd="${a}"] path:not(.f)`).getAttribute('d').match(/a/g).length),
    name: document.querySelector('.rmt-head .rmt-tv').innerText.trim(),
  }));
  assert.deepEqual(got, { chips: 0, words: '', apps: 0, volume: true, unnamed: 0, arcs: [1, 2], name: 'Foyer' });
});

test('what is playing is over the dial, and its time runs; the keys stay as they were', { skip }, async () => {
  await page.waitForFunction(() => { const i = document.querySelector('.rmt-screen img'); return !i.hidden && i.naturalWidth; });
  const look = () => page.evaluate(() => ({ cap: document.querySelector('.rmt-cap').innerText.split('\n').filter(Boolean), time: document.querySelector('.rmt-time').textContent,
    over: document.querySelector('.rmt-np').getBoundingClientRect().bottom <= document.querySelector('.rmt-dpad').getBoundingClientRect().top }));
  const a = await look();
  assert.deepEqual([a.cap, a.over], [['A Show', 'S1 E5 · Pilot'], true]);
  assert.match(a.time, /^1:0\d \/ 1:00:00$/);
  await page.evaluate(() => { document.querySelector('.rmt-ok').dataset.same = '1'; });
  await page.waitForFunction((t) => document.querySelector('.rmt-time').textContent !== t, a.time);
  Object.assign(CARD, { state: 'paused', title: 'Another' });
  await page.waitForFunction(() => /Another\s+S1 E5 · Pilot · Paused/.test(document.querySelector('.rmt-cap').innerText), null, { timeout: 9000 });
  assert.equal(await page.getAttribute('.rmt-ok', 'data-same'), '1');
});

test('the remote fills the page, with every key on it, on phones of each size', { skip }, async () => {
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [430, 932]]) {
    await page.setViewportSize({ width, height });
    const g = await page.evaluate(() => {
      const r = document.querySelector('.rmt').getBoundingClientRect(); const body = document.querySelector('.m-page-body');
      const kids = [...document.querySelector('.rmt').children].map((k) => k.getBoundingClientRect());
      return { top: r.top, bottom: r.bottom, scroll: body.scrollHeight - body.clientHeight, wide: body.scrollWidth - body.clientWidth,
        overlap: kids.some((k, i) => i && k.top < kids[i - 1].bottom - 0.5), small: Math.min(...[...document.querySelectorAll('.rmt-key')].map((k) => k.getBoundingClientRect().height)) };
    });
    assert.ok(g.top < 50 && height - g.bottom < 20 && g.scroll <= 0 && g.wide <= 0 && !g.overlap && g.small >= 32, `${width}x${height}: ${JSON.stringify(g)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
});

test('each key sends its own command, wherever on it the finger lands', { skip }, async () => {
  sent.length = 0;
  const ring = await page.locator('.rmt-dpad').boundingBox();
  const at = { up: [0.5, 0.1], down: [0.5, 0.9], left: [0.1, 0.5], right: [0.9, 0.5], ok: [0.5, 0.5] };
  for (const k of KEYS) {
    if (at[k]) await page.touchscreen.tap(ring.x + ring.width * at[k][0], ring.y + ring.height * at[k][1]);
    else await page.tap(`[data-tv-cmd="${k}"]`);
  }
  await page.waitForTimeout(700);
  assert.deepEqual(sent.map((s) => s.action), KEYS);
  assert.ok(sent.every((s) => s.room === 'foyer'));
});

test('a refused tap says so; the name at the top picks another TV, and it stays picked', { skip }, async () => {
  await page.evaluate(() => window.__shMobile.go('home'));
  await page.evaluate(() => window.__shMobile.go('smarthome', 'tvs', { room: 'foyer' })); // as from Home's card
  await page.waitForSelector('[data-tv-cmd="home"]:not(:disabled)');
  refuse = true;
  await page.tap('[data-tv-cmd="home"]');
  await page.waitForFunction(() => document.body.innerText.includes('The TV did not take that'));
  refuse = false;
  await page.tap('.rmt-tv');
  await page.tap('.m-sheet [data-tv-room="office"]');
  await page.waitForFunction(() => document.querySelector('.rmt-tv').innerText.trim() === 'Office' && document.querySelectorAll('.rmt [data-tv-cmd]:not(:disabled)').length === 0);
  assert.equal(await page.innerText('.rmt-none'), 'TV is off');
  await page.waitForTimeout(6500); // past the next look at the TVs
  assert.equal((await page.innerText('.rmt-tv')).trim(), 'Office');
  assert.equal(await page.locator('.m-sheet').count(), 0);
  assert.deepEqual(errors, []);
});

test('the picture opens what is playing when it is in the library, and nothing otherwise', { skip }, async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.__shMobile.go('smarthome', 'tvs', { room: 'foyer' }));
  delete CARD.media;
  await page.waitForFunction(() => document.querySelector('.rmt-screen').disabled, null, { timeout: 9000 });
  Object.assign(CARD, { state: 'playing', title: 'A Show', media: 'show:38501' });
  await page.waitForSelector('.rmt-screen:enabled', { timeout: 9000 });
  const asked = page.waitForRequest(/\/38501\b/);
  const n = sent.length;
  await page.click('.rmt-screen');
  await page.waitForSelector('.ld-portal');
  await asked;
  assert.equal(sent.length, n, 'nothing is sent to the TV');
  CARD.media = 'person:1';
  await page.evaluate(() => window.__shMobile.ctx.closeSheet(true));
  await page.waitForFunction(() => document.querySelector('.rmt-screen').disabled, null, { timeout: 9000 });
  assert.deepEqual(errors, []);
});
