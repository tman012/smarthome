'use strict';
// v2.9.136–137: walk-up cards after a hidden WebView wakes, Fully motion
// with a lagging screensaver, HA motion, Rooms → idle goHome, a 5-minute
// shared cooldown, and a 5-minute idle cadence on the Fire tablet.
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
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const TABLET = { width: 1280, height: 800 };
const SCREEN = 'switch.fire_tablet_screensaver';
const MOTION = 'binary_sensor.fire_tablet_motion';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

function addEntity(fx, entity_id, state, attributes = {}) {
  const now = new Date().toISOString();
  fx.states = [...(fx.states || []), {
    entity_id, state, attributes: { friendly_name: entity_id, ...attributes },
    last_changed: now, last_updated: now,
  }];
}

async function stack({ screensaver = 'off', motion } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  addEntity(fixtures, SCREEN, screensaver);
  if (motion !== undefined) addEntity(fixtures, MOTION, motion, { device_class: 'motion' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const luma = { async handle(req, res, rest) {
    if (rest === '/home') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ released: [], movies: [], shows: [] }));
      return true;
    }
    return false;
  } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, luma });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, { clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (clock) await page.clock.install();
  await page.goto(s.url + '/');
  await page.waitForSelector('#hv:not([hidden])');
  return { ctx, page, errors };
}

function shownCard() {
  const on = (id) => {
    const el = document.getElementById(id);
    return !!(el && el.classList.contains('on') && !el.classList.contains('off'));
  };
  if (on('wxHourly')) return 'hourly';
  if (on('wxDaily')) return 'daily';
  if (on('wxGame1')) return 'game1';
  if (on('wxGame2')) return 'game2';
  return '';
}

async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#clkTime') && document.querySelector('#clkTime').textContent);
  await page.waitForFunction(() => window.__shForecast && window.__shForecast.data() && window.__shForecast.data().daily && window.__shForecast.data().daily.length >= 3);
  await page.waitForFunction(() => window.__shForecast.data().hourly && window.__shForecast.data().hourly.length >= 4);
}

function cardOn() {
  const on = (id) => {
    const el = document.getElementById(id);
    return !!(el && el.classList.contains('on') && !el.classList.contains('off') && el.getClientRects().length);
  };
  return on('wxHourly') || on('wxDaily') || on('wxGame1') || on('wxGame2');
}

async function setPageHidden(page, hidden) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('a walk-up while the WebView is hidden shows a card once it becomes visible', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    assert.equal(await page.evaluate(cardOn), false, 'starts calm');
    await setPageHidden(page, true);
    await page.evaluate(() => window.onScreensaverStop && window.onScreensaverStop());
    assert.equal(await page.evaluate(cardOn), false, 'no card while hidden');
    assert.ok(await page.evaluate(() => window.__shForecast.pendingUntil() > Date.now()), 'pending walk-up is queued');
    await setPageHidden(page, false);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), true, 'card appears after becoming visible');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Fully onMotion shows a card even when HA still says the screensaver is on', { skip }, async () => {
  const s = await stack({ screensaver: 'on' });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    assert.equal(await page.evaluate(cardOn), false);
    await page.evaluate(() => window.onMotion && window.onMotion());
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), true, 'motion is not dropped while HA screensaver lags on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('HA binary_sensor.fire_tablet_motion off → on triggers a walk-up card', { skip }, async () => {
  const s = await stack({ screensaver: 'off', motion: 'off' });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    assert.equal(await page.evaluate(cardOn), false);
    s.mock.setState(MOTION, { state: 'on' });
    await page.waitForFunction(cardOn, null, { timeout: 4000 });
    assert.equal(await page.evaluate(cardOn), true, 'HA motion off→on shows a card');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Rooms → room → idle goHome leaves no .scrim.page blocking Home or walk-up cards', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('#clkTime');
    await openHomeMenu(page);
    await page.waitForSelector('.scrim.in .sheet.menu [data-pill="home"]');
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.scrim.in .sheet.hub.homehub .hub-tiles.six');
    await page.click('.sheet.hub.homehub [data-hub="rooms"]');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm[data-room="family_room"]');
    await page.click('.sheet.rooms .rm[data-room="family_room"]');
    await page.waitForFunction(() => {
      const rv = document.querySelector('#rv:not([hidden])');
      return !!(rv && document.body.dataset.view === 'room'
        && (document.querySelector('#rv .rn') || {}).textContent === 'Family Room'
        && Number(getComputedStyle(rv).opacity) > 0.9);
    });
    assert.ok(await page.$('.scrim.page.under'), 'Rooms sheet is sleeping under the room');
    await page.waitForFunction(() => window.__shIdle);
    await page.evaluate(() => window.__shIdle.fire());
    await page.waitForFunction(() => {
      const hv = document.getElementById('hv');
      const cs = hv && !hv.hidden && getComputedStyle(hv);
      const clk = document.querySelector('#clkTime');
      return document.body.dataset.view === 'home'
        && !document.querySelector('.scrim.page')
        && (!document.getElementById('npo') || document.getElementById('npo').hidden)
        && cs && cs.visibility === 'visible' && Number(cs.opacity) > 0.9
        && clk && clk.getClientRects().length > 0;
    });
    const after = await page.evaluate(() => {
      const hv = document.getElementById('hv');
      const cs = hv && getComputedStyle(hv);
      const clk = document.querySelector('#clkTime');
      return {
        view: document.body.dataset.view,
        scrimPage: !!document.querySelector('.scrim.page'),
        sleeping: !!document.querySelector('.scrim.page.under'),
        hvVisibility: cs && cs.visibility,
        hvOpacity: cs && Number(cs.opacity),
        clockVisible: !!(clk && clk.getClientRects().length),
      };
    });
    assert.equal(after.view, 'home');
    assert.equal(after.scrimPage, false, 'no leftover page scrim');
    assert.equal(after.sleeping, false);
    assert.equal(after.hvVisibility, 'visible');
    assert.ok(after.hvOpacity > 0.9, 'walk-up host .hv is visible');
    assert.equal(after.clockVisible, true, 'clock is visible on idle Home');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a 5-minute idle cadence shows a 25s card even when switch.fire_tablet_screensaver is off', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    assert.equal(await page.evaluate(() => window.__shForecast.cooldownMs()), 300_000);
    assert.equal(await page.evaluate(() => window.__shForecast.showMs()), 25_000);
    assert.equal(await page.evaluate(cardOn), false, 'starts calm');
    await page.clock.fastForward(300_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const first = await page.evaluate(shownCard);
    assert.ok(first, 'periodic idle show fires with the screensaver entity present and off');
    await page.clock.fastForward(25_000);
    await page.waitForFunction(() => {
      const el = (id) => document.getElementById(id);
      return !['wxHourly', 'wxDaily', 'wxGame1', 'wxGame2'].some((id) => el(id) && el(id).classList.contains('on'));
    }, null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), false, 'card fades after 25 seconds');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the 5-minute idle cadence does not fire when the screensaver is on or the WebView is hidden', { skip }, async () => {
  const s = await stack({ screensaver: 'on' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.clock.fastForward(300_000);
    assert.equal(await page.evaluate(cardOn), false, 'no periodic card while screensaver is on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }

  const s2 = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s2, { clock: true });
    await ready(page);
    await setPageHidden(page, true);
    await page.clock.fastForward(300_000);
    assert.equal(await page.evaluate(cardOn), false, 'no periodic card while document.hidden');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s2.close(); }
});

test('walk-up shares the 5-minute cooldown and rotates to the next eligible card', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp());
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const first = await page.evaluate(shownCard);
    assert.ok(first === 'hourly' || first === 'daily' || first === 'game1' || first === 'game2', first);
    await page.evaluate(() => window.__shForecast.walkUp());
    assert.equal(await page.evaluate(shownCard), first, 'a second walk-up inside the cooldown does not change the card');
    await page.clock.fastForward(25_000);
    await page.waitForFunction(() => !document.querySelector('.wxp.on'), null, { timeout: 3000 });
    await page.clock.fastForward(300_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const second = await page.evaluate(shownCard);
    assert.ok(second, 'next cadence show appears after 5 minutes');
    if (first === 'hourly') assert.equal(second, 'daily', 'rotates hourly → daily');
    else if (first === 'daily') assert.equal(second, 'hourly', 'rotates daily → hourly');
    else assert.notEqual(second, first, 'rotates to a different eligible card');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
