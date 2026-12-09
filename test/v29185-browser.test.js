'use strict';
// v2.9.185: room tiles use scrim option B (stronger bottom gradient + fuller name shadow),
// including tiles with a now-playing strip. The real room order is kept. SHOT_DIR writes rooms-v29185.png.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { metnoState, metnoForecasts, sunAttrs } = require('./wx-fixtures');

const DESK = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const { fx } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), forecasts: () => metnoForecasts() });
  mock.addEntity(metnoState({ temperature: 51 }));
  mock.setState('sun.sun', { state: 'below_horizon', attributes: sunAttrs() });
  mock.addEntity({
    entity_id: 'media_player.family_room_shield',
    state: 'playing',
    attributes: {
      friendly_name: 'Family Room SHIELD',
      device_class: 'tv',
      media_title: 'Home Improvement',
      media_content_type: 'tvshow',
      app_name: 'NostalgiaTV',
      source: 'NostalgiaTV',
    },
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-185-'));
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true,
    location: { get: async () => 'Manchester, MD', peek: () => 'Manchester, MD' },
    hosts: [], pin: '', secret: '', dataDir,
    log: { log() {}, warn() {}, error() {} },
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

test('Rooms grid keeps the real order and every tile, including now-playing, uses the local bottom-left fade', { skip }, async () => {
  const s = await stack();
  const ctx = await browser.newContext(DESK);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(s.url + '/');
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
    await page.waitForSelector('.cp-root:not(.detail) .cp-grid .cp-room');
    await page.waitForSelector('.cp-room[data-room="family_room"].np .tile-strip');

    const keys = await page.$$eval('.cp-grid .cp-room', (els) => els.slice(0, 6).map((el) => el.dataset.room));
    assert.deepEqual(keys, ['living_room', 'family_room', 'kitchen', 'dining_room', 'basement', 'basement_closet'], 'the real room order is kept');
    assert.equal(await page.getAttribute('html', 'data-scrim'), null);

    const styles = await page.evaluate(() => {
      const read = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const img = el.querySelector('.cp-room-img');
        const name = el.querySelector('.cp-room-name');
        const after = img ? getComputedStyle(img, '::after') : null;
        return {
          key: el.dataset.room,
          np: el.classList.contains('np'),
          bg: after ? after.backgroundImage : '',
          shadow: name ? getComputedStyle(name).textShadow : '',
        };
      };
      return { kitchen: read('.cp-room[data-room="kitchen"]'), family: read('.cp-room[data-room="family_room"]') };
    });

    assert.equal(styles.kitchen.np, false);
    assert.equal(styles.family.np, true);
    // v2.9.192: the fade is local (a radial from the bottom-left corner under the name plus a light lift at the foot); the top stays clear.
    for (const row of [styles.kitchen, styles.family]) {
      assert.match(norm(row.bg), /radial-gradient/);
      assert.doesNotMatch(norm(row.bg), /0\.96|0\.86/, 'no heavy full-height scrim');
      assert.equal(norm(row.shadow), 'none', 'no glow on the name');
    }
    if (SHOT) {
      fs.mkdirSync(SHOT, { recursive: true });
      await page.screenshot({ path: path.join(SHOT, 'rooms-v29185.png'), fullPage: false });
    }
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await s.close();
  }
});
