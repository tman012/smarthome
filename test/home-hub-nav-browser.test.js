'use strict';
// v2.9.134: Menu → Home → Rooms → Family Room must show the room (not Home),
// and Back from the room must return to Rooms. Also Back from every other Home hub page.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape, withHomeCameras } = require('../lib/state-fixture');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function start() {
  const base = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(base.fx || base) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} },
    seedSettings: false,
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

function pageState() {
  const vis = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const scrim = el.closest('.scrim');
    if (scrim && (scrim.classList.contains('under') || scrim.classList.contains('out') || getComputedStyle(scrim).visibility === 'hidden')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    return el.getClientRects().length > 0;
  };
  const roomName = (document.querySelector('#rv:not([hidden]) .rn') || {}).textContent || '';
  return {
    view: document.body.dataset.view || '',
    idleHome: vis('#hv:not([hidden])') && vis('#clkTime'),
    menu: vis('.sheet.menu'),
    homeHub: vis('.sheet.hub.homehub'),
    rooms: vis('.sheet.rooms'),
    room: document.body.dataset.view === 'room' && vis('#rv:not([hidden])'),
    roomName,
    lights: vis('.sheet.lightshub'),
    climate: vis('.sheet.climate'),
    cameras: vis('.sheet.cams'),
    tvs: vis('.sheet.hub.tvs'),
    printer: vis('.sheet.hub.printer'),
  };
}

async function backToHub(page) {
  await page.click('.scrim.in .sheet [data-hub-back]');
  await page.waitForFunction(() => {
    const hub = document.querySelector('.sheet.hub.homehub');
    const scrim = hub && hub.closest('.scrim');
    return !!(scrim && scrim.classList.contains('in') && !scrim.classList.contains('under'));
  });
}

test('Menu → Home → Rooms → Family Room shows the room; Back returns to Rooms; other hub pages Back to < HOME', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/`);
    await page.waitForSelector('#clkTime');
    let st = await page.evaluate(pageState);
    assert.equal(st.idleHome, true, 'starts on idle Home');
    assert.equal(st.menu || st.homeHub || st.room, false);

    await openHomeMenu(page);
    await page.waitForSelector('.scrim.in .sheet.menu [data-pill="home"]');
    st = await page.evaluate(pageState);
    assert.equal(st.menu, true, 'tapping Home opens the Menu (Home / Music / Video)');
    assert.deepEqual(await page.$$eval('.sheet.menu [data-pill]', (els) => els.map((e) => e.dataset.pill)), ['home', 'audio', 'video']);

    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.scrim.in .sheet.hub.homehub .hub-tiles.six');
    st = await page.evaluate(pageState);
    assert.equal(st.homeHub, true, 'Home opens the 3x2 hub');
    assert.equal(st.menu, false);

    await page.click('.sheet.hub.homehub [data-hub="rooms"]');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm[data-room="family_room"]');
    st = await page.evaluate(pageState);
    assert.equal(st.rooms, true, 'Rooms list opens');
    assert.equal(st.homeHub, false, 'Home hub is under Rooms, not on top');

    await page.click('.sheet.rooms .rm[data-room="family_room"]');
    await page.waitForFunction(() => {
      const rv = document.querySelector('#rv:not([hidden])');
      return !!(rv && document.body.dataset.view === 'room'
        && (document.querySelector('#rv .rn') || {}).textContent === 'Family Room'
        && Number(getComputedStyle(rv).opacity) > 0.9);
    });
    st = await page.evaluate(pageState);
    assert.equal(st.room, true, 'Family Room is active');
    assert.equal(st.roomName, 'Family Room');
    assert.equal(st.homeHub, false, 'clicking Family Room must not open Home on top');
    assert.equal(st.idleHome, false, 'clicking Family Room must not show idle Home');
    assert.equal(st.rooms, false, 'Rooms is not on top of the room plate');
    assert.ok(await page.$eval('#hb', (e) => e.classList.contains('from-rooms') && /rooms/i.test(e.textContent) && e.getClientRects().length > 0));

    await page.click('#hb');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm');
    st = await page.evaluate(pageState);
    assert.equal(st.rooms, true, 'Back from Family Room returns to Rooms');
    assert.equal(st.room, false, 'Family Room is no longer showing');
    assert.equal(st.homeHub, false);
    assert.equal(st.idleHome, false);

    await page.click('.sheet.rooms [data-hub-back]');
    await page.waitForFunction(() => {
      const hub = document.querySelector('.sheet.hub.homehub');
      const scrim = hub && hub.closest('.scrim');
      return !!(scrim && scrim.classList.contains('in') && !scrim.classList.contains('under'));
    });
    st = await page.evaluate(pageState);
    assert.equal(st.homeHub, true, 'Back from Rooms returns to the Home hub');

    const pages = [
      ['lights', '.sheet.lightshub', 'Lights'],
      ['climate', '.sheet.climate', 'Climate'],
      ['cameras', '.sheet.cams', 'Cameras'],
      ['tvs', '.sheet.hub.tvs', "TV's"],
      ['printer', '.sheet.hub.printer', '3D Printer'],
    ];
    for (const [key, sel, label] of pages) {
      await page.click(`.sheet.hub.homehub [data-hub="${key}"]`);
      await page.waitForSelector(`.scrim.in ${sel}`);
      st = await page.evaluate(pageState);
      const flag = key === 'tvs' ? 'tvs' : key === 'printer' ? 'printer' : key;
      assert.equal(st[flag], true, `${label} opened from the Home hub`);
      assert.equal(st.homeHub, false, `${label} must sit on top of the Home hub`);
      await backToHub(page);
      st = await page.evaluate(pageState);
      assert.equal(st.homeHub, true, `Back from ${label} returns to < HOME`);
      assert.equal(st[flag], false, `${label} closed`);
    }

    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
