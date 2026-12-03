'use strict';
// Idle goHome from a Rooms → room stack lands on the Lights main screen (the Home screen and its
// walk-up cards were removed; the old walk-up cadence tests went with them).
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
  await page.waitForSelector('#hv', { state: 'attached' });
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

test('Rooms → room → idle goHome leaves no .scrim.page blocking the Lights main screen', { skip }, async () => {
  const s = await stack({ screensaver: 'off' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => window.__shPanel && document.documentElement.classList.contains('cp-open'));
    await page.waitForSelector('.cp-nav button[data-tab="more"]');
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="rooms"]');
    await page.click('.cp-mcard[data-hub="rooms"]');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm[data-room="family_room"], .sheet.rooms .rm[data-room="family_room"]');
    await page.click('.sheet.rooms .rm[data-room="family_room"]');
    await page.waitForFunction(() => document.body.dataset.view === 'room' && (document.querySelector('#rv .rn') || {}).textContent === 'Family Room');
    assert.ok(await page.$('.scrim.page.under'), 'Rooms sheet is sleeping under the room');
    await page.waitForFunction(() => window.__shIdle);
    await page.evaluate(() => window.__shIdle.fire());
    await page.waitForFunction(() => document.body.dataset.view === 'home'
      && !document.querySelector('.scrim.page')
      && (!document.getElementById('npo') || document.getElementById('npo').hidden)
      && document.documentElement.classList.contains('cp-open')
      && document.querySelector('.cp-grid .cp-room'));
    const after = await page.evaluate(() => ({
      view: document.body.dataset.view,
      scrimPage: !!document.querySelector('.scrim.page'),
      tab: (document.querySelector('.cp-nav button.on') || {}).textContent.trim(),
      hv: getComputedStyle(document.getElementById('hv')).display,
      stack: getComputedStyle(document.getElementById('idleStack')).display,
      onTop: !!(document.elementFromPoint(640, 400) || document.body).closest('#cpRoot'),
    }));
    assert.deepEqual(after, { view: 'home', scrimPage: false, tab: 'Lights', hv: 'none', stack: 'none', onTop: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
