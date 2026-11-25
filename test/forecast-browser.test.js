'use strict';
// v2.9.16: on Home, the large indoor temperature, a 5-column hourly forecast (3-hour steps),
// a five-day forecast and a Now Available card fade into one another. Weather tests stub Luma
// so the movie card stays out of the rotation. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { leaveRoom } = require('./helpers');

const TABLET = { width: 1280, height: 800 };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(mockOptions) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras, ...(mockOptions || {}) });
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

async function open(s, { path = '/', clock = true } = {}) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  if (clock) await page.clock.install();
  await page.goto(s.url + path);
  await page.waitForSelector(path.includes('room=') ? '.gang[data-id]' : '#hv:not([hidden])');
  return { ctx, page, errors };
}

const vis = (page) => page.evaluate(() => {
  const op = (el) => { if (!el || el.hidden || !el.getClientRects().length) return false; return el.classList.contains('on') && !el.classList.contains('off'); };
  const tp = document.querySelector('.tp');
  const hourly = document.getElementById('wxHourly');
  const daily = document.getElementById('wxDaily');
  return {
    view: document.body.dataset.view,
    temp: op(tp),
    hourly: op(hourly),
    daily: op(daily),
    tpText: document.querySelector('.tp-deg') ? document.querySelector('.tp-deg').textContent.trim() : '',
    hours: [...(hourly ? hourly.querySelectorAll('.col') : [])].map((c) => ({
      when: c.querySelector('.when')?.textContent.trim() || '',
      temp: c.querySelector('b')?.textContent.trim() || '',
      precip: c.querySelector('.pc')?.textContent.trim() || '',
      icon: !!c.querySelector('svg.wi'),
      at: c.getAttribute('data-at') || '',
    })),
    days: [...(daily ? daily.querySelectorAll('.col') : [])].map((c) => ({
      when: c.querySelector('.when')?.textContent.trim() || '',
      hi: c.querySelector('b')?.textContent.trim() || '',
      lo: c.querySelector('.lo')?.textContent.trim() || '',
      precip: c.querySelector('.pc')?.textContent.trim() || '',
      icon: !!c.querySelector('svg.wi'),
    })),
  };
});

async function ready(page) {
  await page.waitForFunction(() => document.querySelector('.tp-deg') && document.querySelector('.tp-deg').textContent === '74°');
  await page.waitForFunction(() => window.__shForecast && window.__shForecast.data() && window.__shForecast.data().daily && window.__shForecast.data().daily.length >= 3);
}

test('Home starts on the indoor temperature; hourly and five-day forecasts fade in after it, then back', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    let v = await vis(page);
    assert.equal(v.view, 'home');
    assert.equal(v.temp, true);
    assert.equal(v.hourly, false);
    assert.equal(v.daily, false);
    assert.equal(v.tpText, '74°');
    assert.equal(v.hours.length, 5);
    const gaps = v.hours.map((c) => new Date(c.at).getTime());
    assert.ok(gaps.every(Number.isFinite));
    for (let i = 1; i < gaps.length; i++) assert.equal(gaps[i] - gaps[i - 1], 3 * 60 * 60 * 1000, 'hourly entries are three hours apart');
    assert.ok(v.hours[0].when === 'Now' || /\d+\s?(AM|PM)/i.test(v.hours[0].when));
    assert.ok(v.hours.every((c) => c.icon && /^\d+°$/.test(c.temp)));
    assert.equal(v.days.length, 5);
    assert.equal(v.days[0].when, 'Today');
    assert.ok(v.days.every((c) => c.icon && /^\d+°$/.test(c.hi) && /^\d+°$/.test(c.lo)));
    assert.ok(v.days.slice(1).every((c) => /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(c.when)));

    await page.evaluate(() => window.__shForecast.setMs(80));
    await page.clock.fastForward(80);
    await page.waitForFunction(() => document.getElementById('wxHourly').classList.contains('on'));
    v = await vis(page);
    assert.equal(v.hourly, true);
    assert.equal(v.temp, false);
    assert.equal(v.daily, false);

    await page.clock.fastForward(80);
    await page.waitForFunction(() => document.getElementById('wxDaily').classList.contains('on'));
    v = await vis(page);
    assert.equal(v.daily, true);
    assert.equal(v.hourly, false);
    assert.equal(v.temp, false);

    await page.clock.fastForward(80);
    await page.waitForFunction(() => document.querySelector('.tp').classList.contains('on') && !document.querySelector('.tp').classList.contains('off'));
    v = await vis(page);
    assert.equal(v.temp, true);
    assert.equal(v.hourly, false);
    assert.equal(v.daily, false);

    const place = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); const b = e.getBoundingClientRect(); return { y: b.y, b: b.bottom, cx: b.x + b.width / 2, t: e.textContent }; };
      return { clk: r('#clkTime'), date: r('#clkDate'), menu: r('#homeBtn'), hourly: r('#wxHourly') };
    });
    assert.ok(place.hourly.y > place.clk.b + 8, 'the forecast sits below the clock');
    assert.ok(place.hourly.b < place.date.y - 8, 'and above the date');
    assert.ok(Math.abs(place.hourly.cx - 640) <= 8, 'centered');
    assert.equal(place.date.t.includes('forecast') || /hourly|chance|high|low/i.test(place.hourly.t), false, 'no helper text');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a room plate does not show the forecast, and coming back Home starts on the indoor temperature', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, { path: '/?room=kitchen' });
    await page.waitForSelector('.gang[data-id]');
    const onRoom = await page.evaluate(() => ({
      view: document.body.dataset.view,
      hourly: !document.getElementById('wxHourly').getClientRects().length,
      daily: !document.getElementById('wxDaily').getClientRects().length,
      tp: !document.querySelector('.tp') || !document.querySelector('.tp').getClientRects().length,
    }));
    assert.equal(onRoom.view, 'room');
    assert.equal(onRoom.hourly, true);
    assert.equal(onRoom.daily, true);
    assert.equal(onRoom.tp, true);
    await leaveRoom(page);
    await page.waitForFunction(() => document.body.dataset.view === 'home' && document.querySelector('.tp-deg') && document.querySelector('.tp-deg').textContent === '74°');
    await page.waitForFunction(() => window.__shForecast && window.__shForecast.data());
    const v = await vis(page);
    assert.equal(v.temp, true);
    assert.equal(v.hourly, false);
    assert.equal(v.daily, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('when hourly is missing, Home only rotates the indoor temperature and the five-day forecast', { skip }, async () => {
  const s = await stack({ failForecasts: ['hourly'] });
  try {
    const { ctx, page, errors } = await open(s);
    await ready(page);
    await page.waitForFunction(() => window.__shForecast.data().hourly.length === 0 && window.__shForecast.data().daily.length >= 3);
    await page.evaluate(() => window.__shForecast.setMs(80));
    await page.clock.fastForward(80);
    await page.waitForFunction(() => document.getElementById('wxDaily').classList.contains('on'));
    const v = await vis(page);
    assert.equal(v.daily, true);
    assert.equal(v.hourly, false);
    assert.equal(v.temp, false);
    assert.equal(v.hours.length, 0);
    assert.equal(v.days.length, 5);
    await page.clock.fastForward(80);
    await page.waitForFunction(() => document.querySelector('.tp').classList.contains('on'));
    assert.equal((await vis(page)).temp, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('forecast rotation is not treated as input: a minute idle still goes Home from a room', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { path: '/?room=kitchen' });
    await page.waitForSelector('.gang[data-id]');
    await page.waitForFunction(() => window.__shIdle && window.__shForecast);
    await page.evaluate(() => window.__shForecast.setMs(80));
    await page.clock.fastForward(61000);
    await page.waitForFunction(() => document.body.dataset.view === 'home' && !document.querySelector('.scrim') && (!document.getElementById('npo') || document.getElementById('npo').hidden));
    const v = await vis(page);
    assert.equal(v.view, 'home');
    assert.equal(v.temp, true, 'idle-to-Home starts on the indoor temperature');
    await ctx.close();
  } finally { await s.close(); }
});
