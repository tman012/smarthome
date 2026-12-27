'use strict';
// v2.9.157: every room turned on in Settings appears in the Lights grid and in the
// compact left column when a room is open — including "Mikey's Room", whose only
// control is a switch that Settings hid at seed, and a selected room with no lights yet.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SELECTED = ['basement', 'family_room', 'foyer', 'kitchen', 'living_room', 'mikeys_room', 'nursery', 'office', 'master_bedroom'];

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

function loadSettings() {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), 'utf8'));
}

async function stack(settings) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29157-'));
  const st = settings || loadSettings();
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(st));
  const fx = withLiveShape(makeStateFixtures());
  if (!(fx.areas || []).some((a) => a.area_id === 'empty_study')) {
    fx.areas = [...(fx.areas || []), { area_id: 'empty_study', name: "Empty Study" }];
  }
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await sleep(200);
  return { ctx, page, errors };
}

const gridKeys = (page) => page.$$eval('.cp-grid .cp-room', (els) => els.map((e) => e.dataset.room));

test('every Settings-selected room, including Mikey\'s Room with only a hidden switch, is in the Lights grid and the open-room column', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const keys = await gridKeys(page);
    for (const k of SELECTED) assert.ok(keys.includes(k), `${k} should be in the Lights grid: ${keys}`);
    const names = await page.$$eval('.cp-grid .cp-room .cp-room-name', (els) => els.map((e) => e.textContent));
    assert.ok(names.some((n) => /Mikey/i.test(n)), `Mikey's Room is labeled in the grid: ${names}`);
    const photo = await page.$eval('.cp-room[data-room="mikeys_room"] .cp-room-img', (el) => el.style.backgroundImage || '');
    assert.match(photo, /kids-bedroom\.jpg/);

    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-root.detail .cp-room[data-room="kitchen"].sel');
    const compact = await gridKeys(page);
    for (const k of SELECTED) assert.ok(compact.includes(k), `${k} should stay in the compact column: ${compact}`);

    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="mikeys_room"]');
    await page.waitForSelector('.cp-root.detail .cp-room[data-room="mikeys_room"].sel');
    await page.waitForSelector('.cp-detail [data-tog="switch.mikey_room"]');
    const title = await page.$eval('.cp-dfoot b', (el) => el.textContent);
    assert.match(title, /Mikey/i);
    const still = await gridKeys(page);
    for (const k of SELECTED) assert.ok(still.includes(k), `${k} still in the column with Mikey's Room open: ${still}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a selected room with 0 light/switch/fan entities still appears in Lights and opens without crashing', { skip }, async () => {
  const st = loadSettings();
  st.rooms.order = [...st.rooms.order, 'empty_study'];
  st.rooms.hidden = (st.rooms.hidden || []).filter((k) => k !== 'empty_study');
  const s = await stack(st);
  try {
    const { ctx, page, errors } = await open(s);
    const keys = await gridKeys(page);
    assert.ok(keys.includes('empty_study'), `Empty Study is in the Lights grid: ${keys}`);
    assert.ok(keys.includes('mikeys_room'));
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="empty_study"]');
    await page.waitForSelector('.cp-root.detail .cp-room[data-room="empty_study"].sel');
    const empty = await page.$eval('.cp-empty-rows', (el) => el.textContent);
    assert.match(empty, /No lights/i);
    const compact = await gridKeys(page);
    assert.ok(compact.includes('empty_study'));
    assert.ok(compact.includes('mikeys_room'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
