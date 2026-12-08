'use strict';
// v2.9.190 / v2.9.191 (mock Home Assistant only): the Weather screen shows the condition sky; the clear-day sky is the sunny art (vivid azure,
// warm golden rays from the upper-left corner, wispy cirrus and puffy cumulus on the right, no bloom behind the temperature).
// SHOT_DIR=<dir> also writes Fire-tablet renders (853x533 @1.5x = 1280x800) to weather-v29190-<name>.png.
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


// Pixel stats of a sky image over a rectangle given as fractions of the image (decoded in the page).
const imgStats = (page, url, r) => page.evaluate(async ({ url, r }) => {
  const img = new Image(); img.src = url; await img.decode();
  const W = 320; const H = 200;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, W, H);
  const x0 = Math.floor(r[0] * W); const y0 = Math.floor(r[1] * H); const w = Math.max(1, Math.floor((r[2] - r[0]) * W)); const h = Math.max(1, Math.floor((r[3] - r[1]) * H));
  const d = g.getImageData(x0, y0, w, h).data; let sum = 0; let bright = 0; let sx = 0; let sy = 0; const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += l;
    if (l > 215) { bright++; const p = i / 4; sx += (p % w); sy += Math.floor(p / w); }
  }
  return { mean: sum / n, brightShare: bright / n, cx: bright ? (x0 + sx / bright) / W : null, cy: bright ? (y0 + sy / bright) / H : null };
}, { url, r });

// Color stats of a sky image over a fractional rectangle: mean RGB, luma, saturation (0-1) and "blueness" (B - R).
const colorStats = (page, url, r) => page.evaluate(async ({ url, r }) => {
  const img = new Image(); img.src = url; await img.decode();
  const W = 320; const H = 200;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, W, H);
  const x0 = Math.floor(r[0] * W); const y0 = Math.floor(r[1] * H); const w = Math.max(1, Math.floor((r[2] - r[0]) * W)); const h = Math.max(1, Math.floor((r[3] - r[1]) * H));
  const d = g.getImageData(x0, y0, w, h).data; const n = d.length / 4;
  let R = 0; let G = 0; let B = 0; let sat = 0; let warm = 0;
  for (let i = 0; i < d.length; i += 4) {
    R += d[i]; G += d[i + 1]; B += d[i + 2];
    const mx = Math.max(d[i], d[i + 1], d[i + 2]); const mn = Math.min(d[i], d[i + 1], d[i + 2]);
    sat += mx ? (mx - mn) / mx : 0;
    if (d[i] > d[i + 2] + 25 && d[i] > 150) warm++;
  }
  R /= n; G /= n; B /= n;
  return { R, G, B, luma: 0.2126 * R + 0.7152 * G + 0.0722 * B, sat: sat / n, blueness: B - R, warmShare: warm / n };
}, { url, r });

test('the new sunny clear-day sky: warm golden light from the upper-left corner, vivid blue (not gray), no bloom behind the temperature', { skip }, async () => {
  const s = await stack({ cond: 'sunny', sun: 'above_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await page.goto(s.url + '/');
    const u = '/img/sky/clear-day.jpg';
    const corner = await colorStats(page, u, [0, 0, 0.16, 0.2]);
    const behindTemp = await colorStats(page, u, [0.36, 0.22, 0.62, 0.55]);
    const rightSky = await colorStats(page, u, [0.6, 0.05, 0.98, 0.4]);
    const lowerRight = await colorStats(page, u, [0.6, 0.7, 0.98, 0.98]);
    const topRight = await colorStats(page, u, [0.6, 0, 0.98, 0.12]);
    console.log(JSON.stringify({ corner, behindTemp, rightSky, lowerRight, topRight }));
    assert.ok(corner.warmShare > 0.05 && corner.R > corner.B, `warm golden light in the upper-left corner (${JSON.stringify(corner)})`);
    assert.ok(behindTemp.warmShare < 0.01, `no warm bloom behind the temperature (${behindTemp.warmShare})`);
    for (const [name, c] of [['right sky', rightSky], ['behind temperature', behindTemp], ['lower right', lowerRight]]) {
      assert.ok(c.sat > 0.6 && c.blueness > 90, `${name} is a vivid blue, not gray (sat ${c.sat.toFixed(2)}, B-R ${c.blueness.toFixed(0)})`);
    }
    assert.ok(topRight.luma < lowerRight.luma + 40, 'top stays a deep blue');
    const sm = await colorStats(page, '/img/sky/clear-day-sm.jpg', [0.6, 0.05, 0.98, 0.4]);
    assert.ok(sm.sat > 0.6 && sm.blueness > 90, 'the small copy is the same vivid blue');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('Weather screen on the tablet: condition skies, readable text on sunny, sidebar stays (renders with SHOT_DIR)', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    const dpr = 1.5;
    const set = async (name, cond, sun) => {
      s.mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
      s.mock.setState('weather.forecast_home', { state: cond, attributes: metnoState({}).attributes });
      await page.waitForFunction((k) => document.querySelector('[data-wx-sky]').dataset.sky === k, name, { timeout: 5000 });
      await page.waitForFunction((k) => [...document.querySelectorAll('[data-wx-sky] .sky-l')].some((l) => getComputedStyle(l).backgroundImage.includes(`/img/sky/${k}.jpg`) && Number(getComputedStyle(l).opacity) > 0.99), name, { timeout: 6000 });
      await sleep(1700);
    };
    const shots = [['clear-day', 'sunny', 'above_horizon', 'clear-day'], ['rain-day', 'rainy', 'above_horizon', 'rain'], ['clear-night', 'clear-night', 'below_horizon', 'clear-night'], ['partly-day', 'partlycloudy', 'above_horizon', 'partly']];
    for (const [key, cond, sun, file] of shots) {
      await set(key, cond, sun);
      const geo = await page.evaluate(() => {
        const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom }; };
        return { side: document.querySelector('.cp-side').getBoundingClientRect().right, temp: r('.wx-temp'), hours: r('.wx-hours'), week: r('.wx-week'), w: document.documentElement.scrollWidth };
      });
      assert.equal(geo.w, 853); assert.ok(geo.side > 100);
      const png = await page.screenshot();
      if (SHOT) fs.writeFileSync(path.join(SHOT, `weather-v29190-${file}-mock.png`), png); // shot-first
      if (key === 'clear-day') {
        // plain backdrop strips (clear of text and icons): above the 5-day card, and between the hero and the hourly card
        const strips = [{ x: geo.side + 20, y: geo.week.y - 16, w: 160, h: 10 }, { x: geo.temp.r + 8, y: geo.hours.y + 20, w: Math.max(6, geo.hours.x - geo.temp.r - 16), h: 60 }];
        for (const p of strips) {
          const clip = { x: Math.round(p.x * dpr), y: Math.round(p.y * dpr), w: Math.round(p.w * dpr), h: Math.round(p.h * dpr) };
          const b64 = png.toString('base64');
          const st = await page.evaluate(async ({ b64, clip }) => {
            const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
            const c = document.createElement('canvas'); c.width = clip.w; c.height = clip.h; const g = c.getContext('2d');
            g.drawImage(img, clip.x, clip.y, clip.w, clip.h, 0, 0, clip.w, clip.h);
            const d = g.getImageData(0, 0, clip.w, clip.h).data; let sum = 0; let max = 0; const n = d.length / 4;
            for (let i = 0; i < d.length; i += 4) { const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += l; if (l > max) max = l; }
            return { mean: sum / n, max };
          }, { b64, clip });
          // white text needs a dark enough field: WCAG-style contrast of white against this luma (0-255 sRGB, rough) stays above 4.5:1
          const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          const ratio = 1.05 / (lin(st.max) + 0.05);
          assert.ok(ratio > 4.5, `white text on the sunny backdrop keeps contrast (${ratio.toFixed(2)}:1, max luma ${st.max.toFixed(0)})`);
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
