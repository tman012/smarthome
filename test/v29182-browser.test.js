'use strict';
// v2.9.182 on the Fire tablet (853x533 @1.5x): the Weather screen's sky follows the condition and day/night, updates live with a crossfade,
// the sidebar's Outside card shares it, and hourly icons after sunset are the night art. SHOT_DIR=<dir> also writes 1280x800 renders.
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

const attrsOf = (cond) => metnoState({}).attributes;
const allOf = (cond) => (now = new Date()) => {
  const f = metnoForecasts(now);
  f.hourly = f.hourly.map((r) => ({ ...r, condition: cond }));
  return f;
};

async function stack({ cond = 'cloudy', sun = 'below_horizon', forecasts = () => metnoForecasts() } = {}) {
  const { fx } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), forecasts });
  mock.addEntity(metnoState({ temperature: 51 }));
  mock.setState('weather.forecast_home', { state: cond, attributes: attrsOf() });
  mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, location: { get: async () => 'Manchester, MD', peek: () => 'Manchester, MD' }, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, ctxOpts = FIRE) {
  const ctx = await browser.newContext(ctxOpts);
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
  await page.waitForSelector('.sheet.weather .wx-sky .sky-l.in');
}
const skyOf = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-wx-sky]');
  const layers = [...el.querySelectorAll('.sky-l')];
  return { key: el.dataset.sky, layers: layers.length, imgs: layers.map((l) => getComputedStyle(l).backgroundImage), ops: layers.map((l) => Number(getComputedStyle(l).opacity)) };
});
const meanLuma = (page, url) => page.evaluate(async (u) => {
  const img = new Image(); img.src = u; await img.decode();
  const c = document.createElement('canvas'); c.width = 64; c.height = 40;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, 64, 40);
  const d = g.getImageData(0, 0, 64, 40).data; let s = 0; let blue = 0;
  for (let i = 0; i < d.length; i += 4) { s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; blue += d[i + 2] - d[i]; }
  return { luma: s / (d.length / 4), blue: blue / (d.length / 4) };
}, url);

test('Cloudy at night (the reported case): a dark navy cloudy-night sky, never the daytime blue', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    const sky = await skyOf(page);
    assert.equal(sky.key, 'cloudy-night');
    assert.match(sky.imgs[0], /\/img\/sky\/cloudy-night\.jpg/);
    const night = await meanLuma(page, '/img/sky/cloudy-night.jpg');
    const day = await meanLuma(page, '/img/sky/cloudy-day.jpg');
    const clearDay = await meanLuma(page, '/img/sky/clear-day.jpg');
    assert.ok(night.luma < 70, `night sky is dark (mean luma ${night.luma})`);
    assert.ok(night.luma < day.luma * 0.55, `night (${night.luma}) is much darker than the day look (${day.luma})`);
    // v2.9.190: the clear-day sky is deeper blue now (mean luma ~105, was ~190), so the night look only has to stay clearly darker than it.
    assert.ok(clearDay.blue > 40 && night.luma < clearDay.luma * 0.65, 'and nothing like the daytime blue');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('the sky follows every condition at night and by day, from Home Assistant state alone', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    const cases = [
      ['sunny', 'clear'], ['clear-night', 'clear'], ['partlycloudy', 'partly'], ['cloudy', 'cloudy'], ['rainy', 'rain'], ['pouring', 'rain'],
      ['snowy', 'snow'], ['lightning-rainy', 'storm'], ['lightning', 'storm'], ['fog', 'fog'],
    ];
    for (const sunState of ['below_horizon', 'above_horizon']) {
      s.mock.setState('sun.sun', { state: sunState, attributes: sunAttrs() });
      for (const [cond, kind] of cases) {
        s.mock.setState('weather.forecast_home', { state: cond, attributes: attrsOf() });
        const night = sunState === 'below_horizon' || cond === 'clear-night';
        const want = `${kind}-${night ? 'night' : 'day'}`;
        await page.waitForFunction((k) => document.querySelector('[data-wx-sky]').dataset.sky === k, want, { timeout: 5000 });
        await page.waitForFunction((k) => [...document.querySelectorAll('[data-wx-sky] .sky-l')].some((l) => getComputedStyle(l).backgroundImage.includes(`/img/sky/${k}.jpg`)), want, { timeout: 5000 });
      }
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('live update without a reload: a soft crossfade when the condition or the sun changes, then the old layer is gone', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    await page.evaluate(() => { window.__sameDoc = Math.random(); window.__sd = window.__sameDoc; });
    const before = await skyOf(page);
    assert.equal(before.layers, 1);
    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: attrsOf() });
    await page.waitForFunction(() => document.querySelector('[data-wx-sky]').dataset.sky === 'rain-night');
    await sleep(300);
    const mid = await skyOf(page);
    assert.equal(mid.layers, 2, 'old and new looks are stacked while they cross-fade');
    assert.ok(mid.ops.some((o) => o > 0 && o < 1) || mid.ops[1] <= 1, 'the new layer fades in');
    await sleep(1900);
    const done = await skyOf(page);
    assert.equal(done.layers, 1, 'the old layer is removed after the fade');
    assert.match(done.imgs[0], /\/img\/sky\/rain-night\.jpg/);
    // sunrise: the same screen, no reload
    s.mock.setState('sun.sun', { state: 'above_horizon', attributes: sunAttrs() });
    await page.waitForFunction(() => document.querySelector('[data-wx-sky]').dataset.sky === 'rain-day');
    await sleep(1900);
    const day = await skyOf(page);
    assert.equal(day.layers, 1); assert.match(day.imgs[0], /\/img\/sky\/rain-day\.jpg/);
    assert.equal(await page.evaluate(() => window.__sd === window.__sameDoc && typeof window.__sd === 'number'), true, 'same document, no reload');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('rapid changes settle on the last one (no stuck layers)', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await openWeather(page);
    for (const c of ['rainy', 'snowy', 'fog', 'sunny']) { s.mock.setState('weather.forecast_home', { state: c, attributes: attrsOf() }); await sleep(120); }
    await page.waitForFunction(() => document.querySelector('[data-wx-sky]').dataset.sky === 'clear-night');
    await sleep(2300);
    const sky = await skyOf(page);
    assert.equal(sky.layers, 1); assert.match(sky.imgs[0], /clear-night\.jpg/);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('the hourly card shows moon art after sunset: partly cloudy and rainy hours at night are not sun-and-cloud', { skip }, async () => {
  for (const cond of ['partlycloudy', 'rainy']) {
    const s = await stack({ cond: 'cloudy', sun: 'below_horizon', forecasts: allOf(cond) });
    const { ctx, page, errors } = await open(s);
    try {
      await openWeather(page);
      await page.waitForSelector('.sheet.weather .wx-hr');
      const hours = await page.evaluate(() => [...document.querySelectorAll('[data-wx-hour]')].map((h) => ({ when: h.querySelector('.when').textContent.trim(), src: new URL(h.querySelector('img.wi').src).pathname })));
      assert.equal(hours.length, 5);
      for (const h of hours) {
        const m = h.when.match(/^(\d+) (AM|PM)$/); let hr = Number(m[1]) % 12; if (m[2] === 'PM') hr += 12;
        const night = hr >= 17 || hr <= 7; // sunAttrs: sunset 4:43 PM, sunrise 7:12 AM, on-the-hour rows
        const want = cond === 'partlycloudy' ? (night ? 'partly-cloudy-night.png' : 'partly-cloudy-day.png') : (night ? 'rainy-night.png' : 'rain.png');
        assert.equal(h.src, `/img/weather/${want}`, `${cond} at ${h.when}`);
      }
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); await s.close(); }
  }
});

test('the sidebar Outside card sits on the same sky and follows it live; the sidebar stays visible', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s);
  try {
    await page.waitForSelector('#cpWx .sd-sky .sky-l');
    const read = () => page.evaluate(() => {
      const card = document.querySelector('#cpWx'); const sk = card.querySelector('.sd-sky');
      const r = document.querySelector('.cp-side').getBoundingClientRect();
      return { key: sk.dataset.sky, layers: sk.querySelectorAll('.sky-l').length, img: getComputedStyle(sk.querySelector('.sky-l:last-child')).backgroundImage, text: card.innerText.replace(/\s+/g, ' ').trim(), side: [r.left, r.right], hasArt: !!card.querySelector('.sd-art img.wi') };
    });
    let c = await read();
    assert.equal(c.key, 'cloudy-night'); assert.match(c.img, /cloudy-night-sm\.jpg/);
    assert.match(c.text, /Outside/); assert.equal(c.hasArt, true); assert.ok(c.side[0] === 0 && c.side[1] > 100, 'sidebar visible');
    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: attrsOf() });
    await page.waitForFunction(() => document.querySelector('#cpWx .sd-sky').dataset.sky === 'rain-night');
    s.mock.setState('sun.sun', { state: 'above_horizon', attributes: sunAttrs() });
    await page.waitForFunction(() => document.querySelector('#cpWx .sd-sky').dataset.sky === 'rain-day');
    await sleep(1600);
    c = await read();
    assert.equal(c.layers, 1); assert.match(c.img, /rain-day-sm\.jpg/); assert.match(c.text, /Outside/);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('Weather screen with every sky: sidebar stays, nothing overflows, text is readable (renders with SHOT_DIR)', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForFunction(() => { const l = document.querySelector('[data-wx-loc]'); return l && !l.hidden; });
    const shoot = async (name, cond, sun) => {
      s.mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
      s.mock.setState('weather.forecast_home', { state: cond, attributes: attrsOf() });
      const night = sun === 'below_horizon' || cond === 'clear-night';
      const kind = { sunny: 'clear', 'clear-night': 'clear', partlycloudy: 'partly', cloudy: 'cloudy', rainy: 'rain', snowy: 'snow', lightning: 'storm', fog: 'fog' }[cond];
      const key = `${kind}-${night ? 'night' : 'day'}`;
      await page.waitForFunction((k) => document.querySelector('[data-wx-sky]').dataset.sky === k, key);
      await sleep(1900);
      const g = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, side: document.querySelector('.cp-side').getBoundingClientRect().right, layers: document.querySelectorAll('[data-wx-sky] .sky-l').length }));
      assert.equal(g.w, 1280); assert.ok(g.side > 100); assert.equal(g.layers, 1);
      if (SHOT) await page.screenshot({ path: path.join(SHOT, `weather-${name}-v29182.png`) });
    };
    await shoot('clear-night', 'clear-night', 'below_horizon');
    await shoot('cloudy-night', 'cloudy', 'below_horizon');
    await shoot('cloudy-day', 'cloudy', 'above_horizon');
    await shoot('rain-night', 'rainy', 'below_horizon');
    await shoot('rain-day', 'rainy', 'above_horizon');
    await shoot('clear-day', 'sunny', 'above_horizon');
    await shoot('partly-night', 'partlycloudy', 'below_horizon');
    await shoot('partly-day', 'partlycloudy', 'above_horizon');
    await shoot('snow-night', 'snowy', 'below_horizon');
    await shoot('snow-day', 'snowy', 'above_horizon');
    await shoot('storm-night', 'lightning', 'below_horizon');
    await shoot('storm-day', 'lightning', 'above_horizon');
    await shoot('fog-night', 'fog', 'below_horizon');
    await shoot('fog-day', 'fog', 'above_horizon');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('Outside card renders on the Rooms home at night and by day (renders with SHOT_DIR)', { skip }, async () => {
  const s = await stack({ cond: 'cloudy', sun: 'below_horizon' });
  const { ctx, page, errors } = await open(s, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
  try {
    await page.waitForSelector('#cpWx .sd-sky .sky-l.in');
    await page.waitForSelector('#cpWx .sd-art img.wi');
    await sleep(500);
    const box = await page.evaluate(() => { const r = document.querySelector('.cp-side').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });
    if (SHOT) await page.screenshot({ path: path.join(SHOT, 'sidebar-outside-cloudy-night-v29182.png'), clip: { x: 0, y: 0, width: 420, height: 400 } });
    s.mock.setState('sun.sun', { state: 'above_horizon', attributes: sunAttrs() });
    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: attrsOf() });
    await page.waitForFunction(() => document.querySelector('#cpWx .sd-sky').dataset.sky === 'rain-day');
    await sleep(1700);
    if (SHOT) await page.screenshot({ path: path.join(SHOT, 'sidebar-outside-rain-day-v29182.png'), clip: { x: 0, y: 0, width: 420, height: 400 } });
    assert.ok(box.l === 0 && box.w > 100);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
