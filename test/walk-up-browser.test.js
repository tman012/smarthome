'use strict';
// v2.9.136–139: instant wake despite a stale HA screensaver, a unified 3-row
// stack for 25s, Rooms → idle goHome, and a shared 10-minute cooldown.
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

const twoGames = {
  async cards() {
    return {
      ttl: 8000,
      game1: {
        slot: 'game1', league: 'nfl', state: 'pre',
        day: 'Today', time: '8:15 PM', network: 'Prime Video',
        us: { id: '33', name: 'Ravens', color: '#241773' },
        opp: { id: '4', name: 'Bengals', color: '#fb4f14' },
      },
      game2: {
        slot: 'game2', league: 'cfb', state: 'pre',
        day: 'Wed', time: '7:00 PM', network: 'BTN',
        us: { id: '120', name: 'Terps', color: '#e03a3e' },
        opp: { id: '127', name: 'Michigan State', color: '#18453b' },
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
  const el = document.getElementById('idleStack');
  return (el && el.classList.contains('on') && !el.classList.contains('off') && !el.hidden) ? 'stack' : '';
}

async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#clkTime') && document.querySelector('#clkTime').textContent);
  await page.waitForFunction(() => window.__shForecast && window.__shForecast.data() && window.__shForecast.data().daily && window.__shForecast.data().daily.length >= 3);
  await page.waitForFunction(() => window.__shForecast.data().hourly && window.__shForecast.data().hourly.length >= 4);
}

function cardOn() {
  const el = document.getElementById('idleStack');
  return !!(el && el.classList.contains('on') && !el.classList.contains('off') && !el.hidden && el.getClientRects().length);
}

function stackRows() {
  const vis = (id) => {
    const el = document.getElementById(id);
    return !!(el && !el.hidden && el.innerHTML && el.getClientRects().length);
  };
  return { hero: vis('idleHero'), hours: vis('idleHours'), sports: vis('idleSports') };
}

function stackFaded() {
  const el = document.getElementById('idleStack');
  return !el || el.hidden || el.classList.contains('off') || !el.classList.contains('on') || !el.getClientRects().length;
}

function boxesOverlap(a, b, pad) {
  if (!a || !b || a.width < 1 || b.width < 1) return false;
  const p = pad || 0;
  return a.left < b.right - p && a.right > b.left + p && a.top < b.bottom - p && a.bottom > b.top + p;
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
    await page.waitForFunction(() => window.__shPanel);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-nav button[data-tab="more"]');
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-card[data-hub="rooms"]');
    await page.click('.cp-card[data-hub="rooms"]');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm[data-room="family_room"], .sheet.rooms .rm[data-room="family_room"]');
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

test('a 10-minute idle cadence shows all three rows at once for 25s, then fades, even with the screensaver entity off', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    assert.equal(await page.evaluate(() => window.__shForecast.cooldownMs()), 600_000);
    assert.equal(await page.evaluate(() => window.__shForecast.showMs()), 25_000);
    assert.equal(await page.evaluate(cardOn), false, 'starts calm');
    await page.clock.fastForward(600_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'stack');
    const rows = await page.evaluate(stackRows);
    assert.equal(rows.hero, true, 'hero current + 5-day row is visible');
    assert.equal(rows.hours, true, 'hourly strip is visible at the same time');
    await page.clock.fastForward(25_000);
    await page.waitForFunction(stackFaded, null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), false, 'stack fades after 25s');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a walk-up shows weather, hourly, and a ready sports card together, then fades after 25s', { skip }, async () => {
  const s = await stack({ screensaver: 'off', games: liveGames });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.waitForFunction(() => window.__shGames && typeof window.__shGames.data === 'function' && window.__shGames.data() && window.__shGames.data().game1 && window.__shGames.data().game1.us, null, { timeout: 4000 });
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'stack');
    const rows = await page.evaluate(stackRows);
    assert.equal(rows.hero, true, 'hero weather is visible');
    assert.equal(rows.hours, true, 'hourly strip is visible');
    assert.equal(rows.sports, true, 'sports card is visible at the same time');
    const live = await page.evaluate(() => (document.querySelector('#idleSports .is-when') || {}).textContent);
    assert.match(String(live || ''), /14–7|Q2 8:42/);
    await page.clock.fastForward(25_000);
    await page.waitForFunction(stackFaded, null, { timeout: 3000 });
    assert.equal(await page.evaluate(cardOn), false, 'fades after 25s');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the 10-minute idle cadence does not fire when the screensaver is on or the WebView is hidden', { skip }, async () => {
  const s = await stack({ screensaver: 'on' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.clock.fastForward(600_000);
    assert.equal(await page.evaluate(cardOn), false, 'no periodic card while screensaver is on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }

  const s2 = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s2, { clock: true });
    await ready(page);
    await setPageHidden(page, true);
    await page.clock.fastForward(600_000);
    assert.equal(await page.evaluate(cardOn), false, 'no periodic card while document.hidden');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s2.close(); }
});

test('walk-up shares the 10-minute cooldown after the stack fades', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp());
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'stack');
    await page.evaluate(() => window.__shForecast.walkUp());
    assert.equal(await page.evaluate(shownCard), 'stack', 'a second walk-up mid-show does not restart the stack');
    await page.clock.fastForward(25_000);
    await page.waitForFunction(stackFaded, null, { timeout: 3000 });
    await page.evaluate(() => window.__shForecast.walkUp());
    assert.equal(await page.evaluate(cardOn), false, 'cooldown starts when the show ends, not when it begins');
    await page.clock.fastForward(600_000);
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'stack', 'the next show starts after the 10-minute cooldown');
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
    assert.equal(await page.evaluate(() => { const el = document.getElementById('idleStack'); return !el || el.hidden || !el.getClientRects().length || el.classList.contains('off'); }), true, 'stack is not visible in the room view');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }

  const s2 = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s2, { clock: true });
    await ready(page);
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    assert.equal(await page.evaluate(shownCard), 'stack');
    s2.mock.setState(SCREEN, { state: 'on' });
    await page.waitForFunction(() => {
      const el = document.getElementById('idleStack');
      const faded = !el || el.hidden || el.classList.contains('off') || !el.classList.contains('on');
      return faded && !(window.__shForecast && window.__shForecast.burstActive());
    }, null, { timeout: 4000 });
    await page.clock.fastForward(25_000);
    assert.equal(await page.evaluate(cardOn), false, 'the stack stays gone after screensaver turns on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s2.close(); }
});

test('the 3-row stack does not overlap the house lockup, bell, or clock and stays inside the viewport', { skip }, async () => {
  const s = await stack({ screensaver: 'off', games: twoGames });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    await page.waitForFunction(() => window.__shGames && window.__shGames.data && window.__shGames.data() && window.__shGames.data().game1, null, { timeout: 4000 });
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const layout = await page.evaluate(() => {
      const box = (id) => {
        const el = document.getElementById(id);
        if (!el || el.hidden) return null;
        const r = el.getBoundingClientRect();
        return { id, l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
      };
      const hits = (a, b) => a && b && a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
      const stack = box('idleStack');
      const hero = box('idleHero');
      const hours = box('idleHours');
      const sports = box('idleSports');
      const house = box('houseLock');
      const bell = box('bellBtn');
      const clock = box('clk');
      const vw = window.innerWidth, vh = window.innerHeight;
      const clipped = [stack, hero, hours, sports].filter(Boolean).filter((b) => b.l < -1 || b.t < -1 || b.r > vw + 1 || b.b > vh + 1).map((b) => b.id);
      return {
        stack, hero, hours, sports, house, bell, clock,
        overlaps: {
          house: hits(stack, house),
          bell: hits(stack, bell),
          clock: hits(stack, clock),
        },
        clipped,
        rows: { hero: !!(hero && hero.h > 20), hours: !!(hours && hours.h > 20), sports: !!(sports && sports.h > 20) },
      };
    });
    assert.equal(layout.overlaps.house, false, 'stack does not overlap the House | Main Floor lockup');
    assert.equal(layout.overlaps.bell, false, 'stack does not overlap the bell');
    assert.equal(layout.overlaps.clock, false, 'stack does not overlap the clock');
    assert.deepEqual(layout.clipped, [], 'stack rows stay inside the viewport');
    assert.equal(layout.rows.hero && layout.rows.hours && layout.rows.sports, true, 'all three rows are visible');
    const vw = await page.evaluate(() => window.innerWidth);
    const { hero, hours, sports } = layout;
    assert.ok(Math.abs(hero.w / vw - 0.86) < 0.04, `row 1 width ${hero.w}/${vw} should be ~86%`);
    assert.ok(Math.abs(hours.w / vw - 0.79) < 0.04, `row 2 width ${hours.w}/${vw} should be ~79%`);
    assert.ok(Math.abs(sports.w / vw - 0.70) < 0.04, `row 3 width ${sports.w}/${vw} should be ~70%`);
    assert.ok(hero.w > hours.w && hours.w > sports.w, 'staggered pyramid: daily widest, sports narrowest');
    assert.ok(hero.h > sports.h && sports.h > hours.h, `daily tallest, sports thicker than hourly (h=${hero.h}/${hours.h}/${sports.h})`);
    const titles = await page.evaluate(() => [...document.querySelectorAll('.is-game-meta b')].map((b) => b.textContent));
    assert.ok(titles.some((s) => /Ravens vs /i.test(s)), `Ravens matchup visible: ${titles}`);
    assert.ok(titles.some((s) => /Terps vs /i.test(s)), `Terps matchup visible: ${titles}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});


test('a single sports card stays compact and centered instead of stretching the row', { skip }, async () => {
  const s = await stack({ screensaver: 'off', games: liveGames });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    await page.waitForFunction(() => window.__shGames && window.__shGames.data && window.__shGames.data() && window.__shGames.data().game1, null, { timeout: 4000 });
    await page.evaluate(() => window.__shForecast.walkUp({ force: true }));
    await page.waitForFunction(cardOn, null, { timeout: 3000 });
    const geo = await page.evaluate(() => {
      const sports = document.getElementById('idleSports');
      const game = document.querySelector('#idleSports .is-game');
      const sr = sports.getBoundingClientRect();
      const gr = game.getBoundingClientRect();
      const vw = window.innerWidth;
      const mid = (gr.left + gr.right) / 2;
      return {
        games: document.querySelectorAll('#idleSports .is-game').length,
        sportsW: sr.width,
        gameW: gr.width,
        vw,
        centered: Math.abs(mid - vw / 2) < 24,
        title: ((game.querySelector('b') || {}).textContent || ''),
      };
    });
    assert.equal(geo.games, 1, 'only one game is shown');
    assert.ok(geo.gameW / geo.vw >= 0.28 && geo.gameW / geo.vw <= 0.42, `single card width ${geo.gameW}/${geo.vw} should be ~33-35%`);
    assert.ok(geo.gameW < geo.sportsW * 0.7, 'single card does not stretch to the full row 3 width');
    assert.equal(geo.centered, true, 'single card is centered in the row');
    assert.match(geo.title, /Ravens vs /);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
