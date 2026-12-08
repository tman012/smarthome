'use strict';
// v2.9.189 (mock Home Assistant only): the Weather screen background is a deep, muted navy for every condition, day and night. The sky
// photos (bright daytime blue, the sun glare, the moon and stars) are not painted on the Weather screen; the sidebar Outside card keeps
// its own sky. SHOT_DIR=<dir> also writes Fire-tablet renders (853x533 @1.5x = 1280x800) to weather-bg-v29189-<name>.png.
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

// Mean and max luma plus the share of bright pixels inside a clip of a PNG screenshot, decoded in the page.
async function clipStats(page, png, clip) {
  const b64 = png.toString('base64');
  return page.evaluate(async ({ b64, clip }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = clip.w; c.height = clip.h;
    const g = c.getContext('2d'); g.drawImage(img, clip.x, clip.y, clip.w, clip.h, 0, 0, clip.w, clip.h);
    const d = g.getImageData(0, 0, clip.w, clip.h).data;
    let sum = 0; let max = 0; let bright = 0; const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += l; if (l > max) max = l; if (l > 110) bright++;
    }
    return { mean: +(sum / n).toFixed(1), max: +max.toFixed(1), brightShare: +(bright / n).toFixed(4) };
  }, { b64, clip });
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
const RENDER = new Set(['clear-day', 'clear-night', 'rain-day']);

test('Weather screen background is a deep navy for every condition, day and night; no sky photo, no sun glare', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    const dpr = 1.5;
    const report = [];
    for (const [name, cond, sun] of CASES) {
      s.mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
      s.mock.setState('weather.forecast_home', { state: cond, attributes: metnoState({}).attributes });
      await page.waitForFunction((k) => document.querySelector('[data-wx-sky]').dataset.sky === k, name, { timeout: 5000 });
      await sleep(250);
      const st = await page.evaluate(() => {
        const sky = document.querySelector('[data-wx-sky]');
        const cs = getComputedStyle(sky);
        const layers = [...sky.querySelectorAll('.sky-l')];
        const side = document.querySelector('.cp-side').getBoundingClientRect();
        const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom }; };
        return {
          bg: cs.backgroundImage, color: cs.backgroundColor,
          layerOpacity: layers.map((l) => Number(getComputedStyle(l).opacity)),
          side: side.right,
          temp: r('.wx-temp'), hours: r('.wx-hours'), week: r('.wx-week'),
          w: document.documentElement.scrollWidth,
        };
      });
      assert.ok(st.layerOpacity.length >= 1 && st.layerOpacity.every((o) => o === 0), `${name}: sky photo layers are not painted (${st.layerOpacity})`);
      assert.match(st.bg, /linear-gradient/, `${name}: navy gradient backdrop`);
      assert.doesNotMatch(st.bg, /url\(/, `${name}: no photo in the backdrop`);
      assert.equal(st.w, 853);
      assert.ok(st.side > 100, 'sidebar stays visible');
      const png = await page.screenshot();
      // Background patches (CSS px -> device px): a strip just above the 5-day card on the left of the pane, and the gap between
      // the hero and the hourly card. Both are plain backdrop, clear of text and icons.
      const side = st.side;
      const patches = [];
      if (st.week) patches.push({ x: side + 20, y: st.week.y - 16, w: 160, h: 10 });
      if (st.hours && st.temp) patches.push({ x: st.temp.r + 8, y: st.hours.y + 20, w: Math.max(6, st.hours.x - st.temp.r - 16), h: 60 });
      // Top center of the content pane, where the sun glare used to sit (above the temperature).
      patches.push({ x: side + (853 - side) * 0.42, y: 4, w: 60, h: 18 });
      const stats = [];
      for (const p of patches) {
        const clip = { x: Math.round(p.x * dpr), y: Math.round(p.y * dpr), w: Math.round(p.w * dpr), h: Math.round(p.h * dpr) };
        if (clip.w < 4 || clip.h < 4) continue;
        stats.push(await clipStats(page, png, clip));
      }
      for (const q of stats) {
        assert.ok(q.mean < 45, `${name}: backdrop is dark (mean luma ${q.mean})`);
        assert.ok(q.max < 80, `${name}: no bright glare in the backdrop (max luma ${q.max})`);
      }
      report.push(`${name}: ${stats.map((q) => `mean ${q.mean} max ${q.max}`).join(' | ')}`);
      if (SHOT && RENDER.has(name)) await page.screenshot({ path: path.join(SHOT, `weather-bg-v29189-${name}.png`) });
    }
    console.log(report.join('\n'));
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
