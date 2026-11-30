'use strict';
// v2.9.124: the light picker's brightness slider is tall (about the color circle's height, centered beside it) and a little
// wider, in the full picker and the brightness-only one. A tap sets the level where it lands, a drag follows the finger, and
// both send light.turn_on with brightness_pct as before. It stays clear of DONE at 1280x800. Mock Home Assistant only.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const SHOTS = process.env.SHOT_DIR || '';

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape, withColorLight } = require('../lib/state-fixture');

const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const fx = withColorLight(withLiveShape(makeStateFixtures()), ISLAND);
  const fixtures = { ...fx, states: fx.states.map((s) => (s.entity_id === TABLE ? { ...s, state: 'on', attributes: { friendly_name: s.attributes.friendly_name, supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: 94 } } : s)) };
  const mock = await startMockHa({ simulate: false, fixtures });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}
const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; });
const briCalls = (s, id) => s.mock.calls.filter((c) => c.domain === 'light' && c.service === 'turn_on' && c.data && c.data.entity_id === id && c.data.brightness_pct != null);
async function lastPct(s, id, want, ms = 3000) {
  for (let t = 0; t < ms; t += 50) { const c = briCalls(s, id).at(-1); if (c && Math.abs(c.data.brightness_pct - want) <= 3) return c.data.brightness_pct; await sleep(50); }
  const c = briCalls(s, id).at(-1); return c ? c.data.brightness_pct : null;
}

test('the brightness slider is tall beside the circle, clear of DONE, and a tap or drag sets brightness_pct', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/?room=kitchen`);
    await page.waitForSelector('#alp:not([hidden])');
    await page.click('#alp');
    await page.waitForSelector(`.al-tile[data-id="${ISLAND}"] [data-pick]`);

    // the full picker (white or color)
    await page.click(`.al-tile[data-id="${ISLAND}"] [data-pick]`);
    await page.waitForSelector('.al-picker [data-stage]');
    await sleep(150);
    const stage = await box(page, '.al-stage'); const bri = await box(page, '.al-btn'); const done = await box(page, '.al-done');
    const pct = await box(page, '.al-pct'); const picker = await box(page, '.al-picker');
    assert.ok(bri.w >= 100 && bri.w <= 116, `about 1.5x wider: ${bri.w}`);
    assert.ok(bri.h >= 0.85 * stage.h, `about as tall as the circle: ${bri.h} vs ${stage.h}`);
    assert.ok(Math.abs(bri.cy - stage.cy) <= 6, `centered beside it: ${bri.cy} vs ${stage.cy}`);
    assert.ok(bri.x > stage.r + 30, 'beside the circle, not over it');
    assert.ok(bri.r <= picker.r - 20 && bri.b <= picker.b - 20, 'inside the picker');
    for (const r of [bri, pct]) assert.ok(r.y >= done.b + 4 || r.r <= done.x - 4, `clear of DONE ${JSON.stringify(r)} ${JSON.stringify(done)}`);
    assert.ok(pct.b <= bri.y && Math.abs(pct.cx - bri.cx) <= 2, 'the percent sits centered above it');
    assert.ok(await page.$('.al-btn .al-sun svg') && await page.$('.al-btn .al-fill'));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'light-picker.png') });

    // a tap a quarter of the way up sets ~25%
    await page.mouse.click(bri.cx, bri.b - bri.h * 0.25);
    assert.ok(Math.abs((await lastPct(s, ISLAND, 25)) - 25) <= 3, 'tap sets the level where it lands');
    assert.equal(await page.$eval('.al-pct', (e) => e.textContent), `${await page.$eval('[data-bri]', (e) => e.getAttribute('aria-valuenow'))}%`);
    // a drag up to 90% follows the finger
    await page.mouse.move(bri.cx, bri.b - bri.h * 0.4);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(bri.cx, bri.b - bri.h * (0.4 + 0.05 * i)); await sleep(20); }
    await page.mouse.up();
    assert.ok(Math.abs((await lastPct(s, ISLAND, 90)) - 90) <= 3, 'drag follows the finger');
    const fillH = await page.$eval('.al-fill', (e) => e.getBoundingClientRect().height);
    assert.ok(Math.abs(fillH / bri.h - 0.9) < 0.05, `fill follows: ${fillH / bri.h}`);
    // dragging below the bottom stays at 1%, never off
    await page.mouse.move(bri.cx, bri.y + 20); await page.mouse.down(); await page.mouse.move(bri.cx, bri.b + 80, { steps: 6 }); await page.mouse.up();
    assert.equal(await lastPct(s, ISLAND, 1), 1);
    assert.equal(s.mock.calls.filter((c) => c.service === 'turn_off').length, 0);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'light-picker-after.png') });
    await page.click('.al-done');
    await page.waitForFunction(() => !document.querySelector('.al-pickscrim'));

    // the brightness-only picker gets the same slider
    await page.click(`.al-tile[data-id="${TABLE}"] [data-pick]`);
    await page.waitForSelector('.al-picker.solo');
    await sleep(150);
    const b2 = await box(page, '.al-btn'); const d2 = await box(page, '.al-done');
    assert.equal(Math.round(b2.h), Math.round(bri.h)); assert.equal(Math.round(b2.w), Math.round(bri.w));
    assert.ok(b2.y >= d2.b + 4);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'light-picker-solo.png') });
    await page.mouse.click(b2.cx, b2.b - b2.h * 0.6);
    assert.ok(Math.abs((await lastPct(s, TABLE, 60)) - 60) <= 3);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
