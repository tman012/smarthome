'use strict';
// v2.9.131: Menu Home is a 3x2 grid; Lights Option A is room cards. Mock HA only — never toggle real lights.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu, openPill } = require('./helpers');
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

test('Menu Home is a 3x2 grid; Lights opens Option A room cards; Rooms opens from Home, not the top menu', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`${s.url}/`);
    await page.waitForSelector('#clkTime');
    await openHomeMenu(page);
    const menu = await page.$$eval('.sheet.menu [data-pill]', (els) => els.map((e) => e.dataset.pill));
    assert.deepEqual(menu, ['home', 'audio', 'video']);
    assert.equal(await page.$('.sheet.menu [data-pill="rooms"]'), null);
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.sheet.hub.homehub .hub-tiles.six');
    const tiles = await page.$$eval('.sheet.hub.homehub [data-hub]', (b) => b.map((x) => [x.dataset.hub, x.querySelector('b').textContent]));
    assert.deepEqual(tiles, [['climate', 'Climate'], ['cameras', 'Cameras'], ['tvs', "TV's"], ['printer', '3D Printer'], ['lights', 'Lights'], ['rooms', 'Rooms']]);
    await page.click('.sheet.hub.homehub [data-hub="lights"]');
    await page.waitForSelector('.sheet.lightshub .lh-card');
    assert.equal(await page.$eval('.sheet.lightshub .hub-back span', (e) => e.textContent.trim()), 'Lights');
    assert.match(await page.$eval('[data-lh-count]', (e) => e.textContent), /\d+ On/);
    assert.equal(await page.$eval('[data-lh-off]', (e) => e.textContent.trim()), 'All Off');
    const rooms = await page.$$eval('.lh-card', (els) => els.map((e) => ({
      key: e.dataset.room,
      name: e.querySelector('.lh-title b').textContent,
      count: e.querySelector('.lh-n').textContent,
      on: e.classList.contains('on'),
      pills: [...e.querySelectorAll('.lh-pill')].map((p) => p.textContent),
      hasSwitch: !!e.querySelector('[data-master]'),
    })));
    assert.ok(rooms.length >= 2, 'rooms with lights are listed');
    assert.ok(rooms.every((r) => r.hasSwitch && r.pills.length >= 1));
    const ons = rooms.filter((r) => r.on).map((r) => r.key);
    const offs = rooms.filter((r) => !r.on).map((r) => r.key);
    if (ons.length && offs.length) {
      const order = rooms.map((r) => r.key);
      assert.ok(Math.max(...ons.map((k) => order.indexOf(k))) < Math.min(...offs.map((k) => order.indexOf(k))), 'rooms that are on sort first');
    }
    assert.equal(await page.$('#clkTime') && await page.evaluate(() => !!document.querySelector('#clkTime').getClientRects().length), false, 'no clock on Lights');
    const before = s.mock.calls.length;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sheet.lightshub'));
    assert.equal(s.mock.calls.length, before, 'opening Lights did not toggle any device');
    if (await page.$('.sheet.hub.homehub [data-hub="rooms"]')) {
      await page.click('.sheet.hub.homehub [data-hub="rooms"]');
    } else {
      await openPill(page, 'rooms');
    }
    await page.waitForSelector('.sheet.rooms .rm');
    assert.ok((await page.$$('.sheet.rooms .rm')).length > 1);
    await ctx.close();
  } finally { await s.close(); }
});
