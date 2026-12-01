'use strict';
// v2.9.84: the Home hub's Climate and Cameras tiles, at the 1280x800 tablet viewport.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function start() {
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} },
    seedSettings: false,
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

test('the Home hub tiles are centered under the header, with upright labels and a Climate temperature glance', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`${s.url}/?room=kitchen`);
    await page.waitForSelector('.gang[data-id]');
    await page.mouse.click(24, 24);
    await page.waitForFunction(() => document.body.dataset.view === 'home');
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.scrim.in .sheet.hub.homehub');
    assert.equal(await page.$eval('.sheet.hub.homehub .hub-back span', (e) => e.textContent), 'Home');
    assert.deepEqual(await page.$$eval('.sheet.hub.homehub [data-hub]', (b) => b.map((x) => [x.dataset.hub, x.querySelector('b').textContent])), [['climate', 'Climate'], ['cameras', 'Cameras'], ['tvs', "TV's"], ['printer', '3D Printer'], ['lights', 'Lights'], ['rooms', 'Rooms']]);
    assert.deepEqual(await page.$$eval('.sheet.hub.homehub .hub-tile b', (els) => els.map((e) => getComputedStyle(e).fontStyle)), ['normal', 'normal', 'normal', 'normal', 'normal', 'normal']);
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
      return { above: box.top - headerBottom, below: sr.bottom - box.bottom, left: box.left - sr.left, right: sr.right - box.right };
    });
    assert.ok(Math.abs(layout.above - layout.below) <= 2, `vertical centering ${layout.above} vs ${layout.below}`);
    assert.ok(Math.abs(layout.left - layout.right) <= 2, `horizontal centering ${layout.left} vs ${layout.right}`);
    await ctx.close();
  } finally { await s.close(); }
});
