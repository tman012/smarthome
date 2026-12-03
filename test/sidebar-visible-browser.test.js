'use strict';
// v2.9.151: the left sidebar stays visible. Auto-hide and presence/screensaver
// detection for the sidebar were removed.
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
const SCREEN = 'switch.fire_tablet_screensaver';
const MOTION = 'binary_sensor.fire_tablet_motion';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

function addEntity(fx, entity_id, state, attributes = {}) {
  const now = new Date().toISOString();
  fx.states = [...(fx.states || []), { entity_id, state, attributes: { friendly_name: entity_id, ...attributes }, last_changed: now, last_updated: now }];
}

async function stack() {
  const fixtures = withLiveShape(makeStateFixtures());
  addEntity(fixtures, SCREEN, 'on');
  addEntity(fixtures, MOTION, 'off', { device_class: 'motion' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29151-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

test('the left sidebar stays visible; no auto-hide class, even if the screensaver is on and motion is off', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-side') && document.querySelector('.cp-grid .cp-room'));
    await sleep(800);

    const shot = await page.evaluate(() => {
      const html = document.documentElement;
      const side = document.querySelector('.cp-side');
      const r = side.getBoundingClientRect();
      const cs = getComputedStyle(side);
      return {
        hiddenClass: html.classList.contains('cp-side-hidden') || html.classList.contains('cp-sidebar-hidden'),
        paneFull: html.classList.contains('cp-pane-full'),
        hasModule: !!window.__shSidebar,
        l: r.left, r: r.right, w: r.width, vis: cs.visibility, op: Number(cs.opacity), pe: cs.pointerEvents, display: cs.display,
      };
    });
    assert.equal(shot.hiddenClass, false, 'no auto-hide class on <html>');
    assert.equal(shot.paneFull, false, 'the pane is not expanded over the sidebar');
    assert.equal(shot.hasModule, false, 'the auto-hide module is not loaded');
    assert.ok(shot.l >= -1 && shot.r > 100 && shot.w > 100, `sidebar is on screen: ${JSON.stringify(shot)}`);
    assert.equal(shot.vis, 'visible');
    assert.ok(shot.op > 0.95);
    assert.notEqual(shot.pe, 'none');
    assert.notEqual(shot.display, 'none');

    // Presence / screensaver changes must not hide it.
    s.mock.setState(MOTION, { state: 'off' });
    s.mock.setState(SCREEN, { state: 'on' });
    await sleep(600);
    const after = await page.evaluate(() => {
      const html = document.documentElement;
      const r = document.querySelector('.cp-side').getBoundingClientRect();
      return { hiddenClass: html.classList.contains('cp-side-hidden') || html.classList.contains('cp-sidebar-hidden'), r: r.right };
    });
    assert.equal(after.hiddenClass, false);
    assert.ok(after.r > 100);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
