'use strict';
// v2.9.189 was reverted in v2.9.190 (Taylor: the Weather screen must match the current weather). This test now expects the condition skies
// again: every condition, day and night, paints its own sky photo (never a flat navy), and the sidebar Outside card keeps its own sky.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { metnoState, metnoForecasts, sunAttrs } = require('./wx-fixtures');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ cond = 'sunny', sun = 'above_horizon' } = {}) {
  const { fx } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), forecasts: () => metnoForecasts() });
  mock.addEntity(metnoState({ temperature: 42 }));
  mock.setState('weather.forecast_home', { state: cond, attributes: metnoState({}).attributes });
  mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, location: { get: async () => 'Manchester, MD', peek: () => 'Manchester, MD' }, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(s.url + '/');
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  return { ctx, page, errors };
}
async function openWeather(page) {
  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-mcard[data-hub="weather"]');
  await page.click('.cp-mcard[data-hub="weather"]');
  await page.waitForSelector('.sheet.hub.weather .wx-hero');
  await page.waitForSelector('.sheet.weather .wx-day');
}

const CASES = [
  ['clear-day', 'sunny', 'above_horizon'], ['clear-night', 'clear-night', 'below_horizon'],
  ['partly-day', 'partlycloudy', 'above_horizon'], ['partly-night', 'partlycloudy', 'below_horizon'],
  ['cloudy-day', 'cloudy', 'above_horizon'], ['cloudy-night', 'cloudy', 'below_horizon'],
  ['rain-day', 'rainy', 'above_horizon'], ['rain-night', 'rainy', 'below_horizon'],
  ['snow-day', 'snowy', 'above_horizon'], ['snow-night', 'snowy', 'below_horizon'],
  ['storm-day', 'lightning', 'above_horizon'], ['storm-night', 'lightning', 'below_horizon'],
  ['fog-day', 'fog', 'above_horizon'], ['fog-night', 'fog', 'below_horizon'],
];

test('Weather screen paints the condition sky for every condition, day and night (no flat navy override)', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    for (const [name, cond, sun] of CASES) {
      s.mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
      s.mock.setState('weather.forecast_home', { state: cond, attributes: metnoState({}).attributes });
      await page.waitForFunction((k) => document.querySelector('[data-wx-sky]').dataset.sky === k, name, { timeout: 5000 });
      await page.waitForFunction((k) => [...document.querySelectorAll('[data-wx-sky] .sky-l')].some((l) => getComputedStyle(l).backgroundImage.includes(`/img/sky/${k}.jpg`) && Number(getComputedStyle(l).opacity) > 0.99), name, { timeout: 6000 });
      const st = await page.evaluate(() => {
        const sky = document.querySelector('[data-wx-sky]');
        const layers = [...sky.querySelectorAll('.sky-l')];
        return { bg: getComputedStyle(sky).backgroundImage, shown: layers.filter((l) => Number(getComputedStyle(l).opacity) > 0.99).length, side: document.querySelector('.cp-side').getBoundingClientRect().right };
      });
      assert.equal(st.bg, 'none', `${name}: no navy gradient override`);
      assert.ok(st.shown >= 1, `${name}: the sky photo is showing`);
      assert.ok(st.side > 100, 'sidebar stays visible');
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('the sidebar Outside card keeps its own condition sky', { skip }, async () => {
  const s = await stack({ cond: 'sunny', sun: 'above_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await page.waitForSelector('#cpWx .sd-sky .sky-l');
    const img = await page.evaluate(() => getComputedStyle(document.querySelector('#cpWx .sd-sky .sky-l:last-child')).backgroundImage);
    assert.match(img, /\/img\/sky\/clear-day-sm\.jpg/);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
