'use strict';
// v2.9.190 (mock Home Assistant only): the Weather screen shows the condition sky again, and the clear-day sky is new art: deep blue at the
// top easing to a soft pale horizon, a few thin high wisps and a small restrained sun in the upper left, never a big bloom behind the temperature.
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

test('the new clear-day sky: small sun top left, no bloom behind the temperature, deep blue easing to a soft horizon', { skip }, async () => {
  const s = await stack({ cond: 'sunny', sun: 'above_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await page.goto(s.url + '/');
    const u = '/img/sky/clear-day.jpg';
    const all = await imgStats(page, u, [0, 0, 1, 1]);
    const sunZone = await imgStats(page, u, [0.1, 0.1, 0.4, 0.45]);
    const behindTemp = await imgStats(page, u, [0.34, 0.2, 0.72, 0.55]);
    const rightTop = await imgStats(page, u, [0.55, 0, 1, 0.4]);
    const top = await imgStats(page, u, [0.3, 0, 1, 0.12]);
    const horizon = await imgStats(page, u, [0, 0.88, 1, 1]);
    assert.ok(sunZone.brightShare > 0 && sunZone.cx < 0.35 && sunZone.cy < 0.4, `the sun sits upper left (${JSON.stringify(sunZone)})`);
    assert.equal(behindTemp.brightShare, 0, 'no glare behind the temperature');
    assert.equal(rightTop.brightShare, 0, 'nothing bright near the hourly card');
    assert.ok(all.brightShare < 0.003, `only the small sun core is near white (${all.brightShare})`);
    assert.ok(behindTemp.mean < 150, `behind the temperature is a rich blue, not washed out (luma ${behindTemp.mean})`);
    assert.ok(top.mean < horizon.mean, `deeper at the top, softer at the horizon (${top.mean} < ${horizon.mean})`);
    // the sidebar card and idle card use the small copy of the same art
    const sm = await imgStats(page, '/img/sky/clear-day-sm.jpg', [0, 0, 1, 1]);
    assert.ok(sm.mean > 60 && sm.mean < 170, `small copy matches (${sm.mean})`);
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
      if (SHOT) fs.writeFileSync(path.join(SHOT, `weather-v29190-${file}-mock.png`), png);
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
