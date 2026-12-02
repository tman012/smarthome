'use strict';
// v2.9.136–138: instant wake despite a stale HA screensaver, group bursts
// of 10s cards, Rooms → idle goHome, and a shared 5-minute cooldown.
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

const liveGames = {
  async cards() {
    return {
      ttl: 8000,
      game1: {
        slot: 'game1', state: 'in', clock: 'Q2 8:42',
        us: { id: '33', name: 'Ravens', score: '14', color: '#29126f' },
        opp: { id: '34', name: 'Texans', score: '7', color: '#03202f' },
      },
    };
  },
  async teams() { return { nfl: [], cfb: [] }; },
};

async function stack({ screensaver = 'off', motion, games } = {}) {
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
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, luma, ...(games ? { games } : {}) });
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


test('visibilitychange to visible shows the first card immediately even while HA still says the screensaver is on', { skip }, async () => {
  const s = await stack({ screensaver: 'on' });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    assert.equal(await page.evaluate(cardOn), false, 'starts calm under a stale screensaver-on');
    const t0 = Date.now();
    await setPageHidden(page, true);
    await setPageHidden(page, false);
    await page.waitForFunction(cardOn, null, { timeout: 2000 });
    const ms = Date.now() - t0;
    assert.ok(ms < 800, `card 1 must appear in well under a second, got ${ms}ms`);
    const first = await page.evaluate(shownCard);
    assert.ok(first, 'first card of the group is visible');
    assert.equal(await page.evaluate(() => window.__shForecast.localWakeUntil() > Date.now()), true, 'a local wake window is active');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a 5-minute idle cadence plays the whole group at 10s each, then fades, even with the screensaver entity off', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    assert.equal(await page.evaluate(() => window.__shForecast.cooldownMs()), 300_000);
    assert.equal(await page.evaluate(() => window.__shForecast.showMs()), 10_000);
    assert.equal(await page.evaluate(cardOn), false, 'starts calm');
    await page.clock.fastForward(300_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const first = await page.evaluate(shownCard);
    assert.equal(first, 'hourly', 'burst starts with the first eligible card');
    await page.clock.fastForward(10_000);
    await page.waitForFunction(() => {
      const el = document.getElementById('wxDaily');
      return !!(el && el.classList.contains('on'));
    }, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'daily', 'second card follows after 10s');
    await page.clock.fastForward(10_000);
    await page.waitForFunction(() => !document.querySelector('.wxp.on'), null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), false, 'group fades after the last card');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a group burst includes a ready sports card, 10s each, then fades', { skip }, async () => {
  const s = await stack({ screensaver: 'off', games: liveGames });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.waitForFunction(() => window.__shGames && typeof window.__shGames.data === 'function' && window.__shGames.data() && window.__shGames.data().game1 && window.__shGames.data().game1.us, null, { timeout: 4000 });
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const order = [];
    order.push(await page.evaluate(shownCard));
    await page.clock.fastForward(10_000);
    await page.waitForFunction((prev) => {
      const on = (id) => { const el = document.getElementById(id); return !!(el && el.classList.contains('on') && !el.classList.contains('off')); };
      const cur = on('wxHourly') ? 'hourly' : on('wxDaily') ? 'daily' : on('wxGame1') ? 'game1' : on('wxGame2') ? 'game2' : '';
      return cur && cur !== prev;
    }, order[0], { timeout: 3000 });
    order.push(await page.evaluate(shownCard));
    await page.clock.fastForward(10_000);
    await page.waitForFunction((prev) => {
      const on = (id) => { const el = document.getElementById(id); return !!(el && el.classList.contains('on') && !el.classList.contains('off')); };
      const cur = on('wxHourly') ? 'hourly' : on('wxDaily') ? 'daily' : on('wxGame1') ? 'game1' : on('wxGame2') ? 'game2' : '';
      return cur && cur !== prev;
    }, order[1], { timeout: 3000 });
    order.push(await page.evaluate(shownCard));
    assert.deepEqual(order, ['game1', 'hourly', 'daily'], `group order was ${order.join(' → ')}`);
    await page.clock.fastForward(10_000);
    await page.waitForFunction(() => !document.querySelector('.wxp.on'), null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), false, 'fades after the last card');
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

test('walk-up shares the 5-minute cooldown after the group burst finishes', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp());
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'hourly');
    await page.evaluate(() => window.__shForecast.walkUp());
    assert.equal(await page.evaluate(shownCard), 'hourly', 'a second walk-up mid-burst does not restart the group');
    await page.clock.fastForward(10_000);
    assert.equal(await page.evaluate(shownCard), 'daily');
    await page.clock.fastForward(10_000);
    await page.waitForFunction(() => !document.querySelector('.wxp.on'), null, { timeout: 3000 });
    await page.evaluate(() => window.__shForecast.walkUp());
    assert.equal(await page.evaluate(cardOn), false, 'cooldown starts when the burst ends, not when it begins');
    await page.clock.fastForward(300_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'hourly', 'the next burst starts the group again');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('navigating away or the screensaver turning on mid-burst cancels remaining cards', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => window.__shForecast.burstActive()), true);
    await page.goto(s.url + '/?room=kitchen');
    await page.waitForSelector('.gang[data-id]');
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room');
    assert.equal(await page.evaluate(() => !document.getElementById('wxHourly') || !document.getElementById('wxHourly').getClientRects().length), true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }

  const s2 = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s2, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'hourly');
    s2.mock.setState(SCREEN, { state: 'on' });
    await page.waitForFunction(() => !document.querySelector('.wxp.on') && !(window.__shForecast && window.__shForecast.burstActive()), null, { timeout: 4000 });
    await page.clock.fastForward(10_000);
    assert.equal(await page.evaluate(cardOn), false, 'later cards do not appear after screensaver turns on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s2.close(); }
});
