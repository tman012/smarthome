'use strict';
// v2.9.158: Settings room rows have Fire-tablet Move Up / Move Down buttons that
// persist rooms.order, and the Lights grid + compact column follow that order live.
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
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const DESK = { viewport: { width: 1440, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29158-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, dataDir, close: async () => { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

async function open(s, viewport, pathName) {
  const ctx = await browser.newContext(viewport);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const posts = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/api/settings')) posts.push(req);
  });
  await page.goto(s.url + pathName, { waitUntil: 'domcontentloaded' });
  return { ctx, page, errors, posts };
}

const gridKeys = (page) => page.$$eval('.cp-grid .cp-room', (els) => els.map((e) => e.dataset.room));
const visibleSettingsOrder = (settings) => {
  const hidden = new Set(settings.rooms.hidden || []);
  return (settings.rooms.order || []).filter((k) => !hidden.has(k));
};

test('Settings Move Up / Move Down persist rooms.order and the Lights page follows it without a reload', { skip }, async () => {
  const s = await stack();
  try {
    const kiosk = await open(s, FIRE, '/');
    await kiosk.page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
    const beforeGrid = await gridKeys(kiosk.page);
    assert.ok(beforeGrid.includes('kitchen') && beforeGrid.includes('family_room'));

    const settings = await open(s, DESK, '/settings');
    await settings.page.waitForSelector('#page [data-room="kitchen"] .room-head [data-move="room"]');
    const first = settings.page.locator('#page [data-room="kitchen"] .room-head [data-move="room"][data-dir="-1"]');
    const last = settings.page.locator('#page [data-room]:last-of-type .room-head [data-move="room"][data-dir="1"]');
    // First room in Settings (attic in the fixture) has Up disabled; last has Down disabled.
    assert.equal(await settings.page.locator('#page [data-room]:first-of-type .room-head [data-move="room"][data-dir="-1"]').isDisabled(), true);
    assert.equal(await settings.page.locator('#page [data-room]:last-of-type .room-head [data-move="room"][data-dir="1"]').isDisabled(), true);
    const kitchenUp = await first.boundingBox();
    assert.ok(kitchenUp && kitchenUp.width >= 40 && kitchenUp.height >= 40, `room move target ${kitchenUp && kitchenUp.width}x${kitchenUp && kitchenUp.height}`);

    const listed = () => settings.page.evaluate(() => [...document.querySelectorAll('#page [data-room]')].map((el) => el.dataset.room));
    const kitchenPos = async () => (await listed()).indexOf('kitchen');
    const beforeList = await listed();
    const beforePos = beforeList.indexOf('kitchen');
    assert.ok(beforePos > 0, 'Kitchen is not the first Settings row, so Move Up is enabled');
    await first.click();
    await settings.page.waitForFunction((n) => {
      const keys = [...document.querySelectorAll('#page [data-room]')].map((el) => el.dataset.room);
      return keys.indexOf('kitchen') === n - 1;
    }, beforePos);

    const saved = await settings.page.waitForFunction(async () => {
      const r = await fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' });
      const j = await r.json();
      return j && j.ok && j.settings && j.settings.rooms && j.settings.rooms.order;
    });
    // Wait until persisted order has kitchen one slot earlier than the fixture's original position.
    let persisted;
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
      persisted = await settings.page.evaluate(async () => {
        const r = await fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' });
        return (await r.json()).settings;
      });
      const idx = persisted.rooms.order.indexOf('kitchen');
      if (idx === beforePos - 1) break;
      await sleep(50);
      persisted = null;
    }
    assert.ok(persisted, 'POST /api/settings persisted the new rooms.order');
    assert.equal(persisted.rooms.order.indexOf('kitchen'), beforePos - 1);
    assert.ok(settings.posts.some((req) => req.method() === 'POST'), 'a POST /api/settings was sent');
    // Reordering keeps every room Settings was already showing (hidden included).
    assert.deepEqual(persisted.rooms.order.slice().sort(), beforeList.slice().sort());
    assert.deepEqual(persisted.rooms.order[beforePos - 1], 'kitchen');

    const want = visibleSettingsOrder(persisted);
    await kiosk.page.waitForFunction((want) => {
      const keys = [...document.querySelectorAll('.cp-grid .cp-room')].map((e) => e.dataset.room);
      return keys.length === want.length && keys.every((k, i) => k === want[i]);
    }, want);
    assert.deepEqual(await gridKeys(kiosk.page), want, 'Lights grid follows the new Settings order without a reload');

    await kiosk.page.click('.cp-room[data-room="kitchen"]');
    await kiosk.page.waitForSelector('.cp-root.detail .cp-room[data-room="kitchen"].sel');
    assert.deepEqual(await gridKeys(kiosk.page), want, 'compact left column uses the same order');

    assert.deepEqual(kiosk.errors, []);
    assert.deepEqual(settings.errors, []);
    await kiosk.ctx.close();
    await settings.ctx.close();
  } finally { await s.close(); }
});
