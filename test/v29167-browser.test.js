'use strict';
// v2.9.167 / v2.9.168 (open layout, location line) on the Fire tablet (853×533 @1.5x): More has a Weather card (five cards, no scrolling, no overflow) that opens the
// Weather screen (Now, details, hourly strip, 7-day list) fed by Home Assistant data. Zero horizontal overflow, sidebar pinned.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { metnoState, metnoForecasts, sunAttrs } = require('./wx-fixtures');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const BAD = /NaN|undefined|null|unknown|\[object/;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ weather = metnoState(), forecasts = () => metnoForecasts(), mockExtra = {}, place = 'Manchester, MD' } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), forecasts, ...mockExtra });
  if (weather) mock.addEntity(weather);
  mock.setState('sun.sun', { state: 'below_horizon', attributes: sunAttrs() });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, location: { get: async () => place, peek: () => place }, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function more(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(s.url + '/');
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-mcard[data-hub="weather"]');
  return { ctx, page, errors };
}

const openWeather = async (page) => {
  await page.click('.cp-mcard[data-hub="weather"]');
  await page.waitForSelector('.sheet.hub.weather .wx-hero');
};

const geometry = (page) => page.evaluate(() => {
  const side = document.querySelector('.cp-side').getBoundingClientRect();
  const sheet = document.querySelector('.sheet.hub.weather').getBoundingClientRect();
  const over = [];
  for (const el of document.querySelectorAll('.sheet.hub.weather *')) {
        const r = el.getBoundingClientRect();
    if (r.width && (r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || r.left < side.right - 0.5)) over.push(`${el.className || el.tagName}:${Math.round(r.left)}-${Math.round(r.right)}x${Math.round(r.bottom)}`);
  }
  return {
    docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, docH: document.documentElement.scrollHeight, innerWidth, innerHeight,
    sideLeft: side.left, sideRight: side.right, sheetLeft: sheet.left, sheetRight: sheet.right, over, scrollX: window.scrollX,
  };
});

test('More shows five cards: 2 + 2 + a wide Weather banner, all inside the pane with no scrolling', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await more(s);
  try {
    const cards = await page.evaluate(() => [...document.querySelectorAll('.cp-mhub.cp-morehub .cp-mcard')].map((c) => {
      const r = c.getBoundingClientRect();
      return { key: c.dataset.hub, label: c.querySelector('b').textContent, l: r.left, t: r.top, w: r.width, h: r.height, b: r.bottom, art: getComputedStyle(c.querySelector('.cp-mcard-img')).backgroundImage };
    }));
    assert.deepEqual(cards.map((c) => c.key), ['tvs', 'printer', 'rooms', 'xmas', 'weather']);
    assert.equal(cards[4].label, 'Weather');
    assert.match(cards[4].art, /\/img\/more\/weather\.jpg/);
    const [a, b, c, d, w] = cards;
    assert.ok(Math.abs(a.w - b.w) < 1 && Math.abs(a.h - c.h) < 1 && Math.abs(a.h - b.h) < 1, 'the four original cards keep their size');
    assert.ok(Math.abs(w.l - a.l) < 1 && Math.abs((w.l + w.w) - (b.l + b.w)) < 1, 'the banner spans exactly both columns');
    assert.ok(w.h > 100 && w.h <= a.h, 'a banner, not taller than a card');
    assert.ok(w.t > c.b && w.b <= 533 - 8, `last row sits inside the pane (bottom ${w.b})`);
    assert.ok(cards.every((x) => x.t >= 0 && x.b <= 533));
    const g = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, side: document.querySelector('.cp-side').getBoundingClientRect().left }));
    assert.equal(g.w, 853); assert.equal(g.h, 533); assert.equal(g.side, 0);
    assert.equal((await page.evaluate(() => [...document.querySelectorAll('.cp-mcard-img')].every((i) => getComputedStyle(i).backgroundImage.includes('url(')))), true);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('the Weather card opens the Weather screen: fits the pane, sidebar pinned, no horizontal overflow', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await more(s);
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForTimeout(400);
    const g = await geometry(page);
    assert.equal(g.docW, 853); assert.equal(g.bodyW, 853); assert.equal(g.docH, 533);
    assert.equal(g.sideLeft, 0);
    assert.ok(g.sheetLeft >= g.sideRight - 1, 'the screen sits beside the sidebar, not under it');
    assert.ok(g.sheetRight <= 853.5);
    assert.deepEqual(g.over, [], 'nothing outside the pane');
    assert.equal(g.scrollX, 0);
    const head = await page.evaluate(() => ({ back: document.querySelector('.sheet.weather .hub-back').textContent.trim(), aria: document.querySelector('.sheet.weather').getAttribute('aria-label') }));
    assert.equal(head.back.toUpperCase(), 'WEATHER');
    assert.equal(head.aria, 'Weather');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('open layout: big temp, five day columns, details line, five hourly slots, location under the header, no boxes', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForFunction(() => { const l = document.querySelector('[data-wx-loc]'); return l && !l.hidden && l.textContent; });
    const d = await page.evaluate(() => {
      const q = (sel) => [...document.querySelectorAll(sel)];
      const box = (sel) => { const e = document.querySelector(sel); const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const boxed = q('.sheet.hub.weather .wx-page *').filter((e) => { const c = getComputedStyle(e); return (c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent') || (parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== 'none' && !e.classList.contains('wx-meta')) || c.boxShadow !== 'none' || c.backdropFilter !== 'none'; }).map((e) => e.className);
      return {
        eyebrow: document.querySelector('.wx-eyebrow').textContent, temp: document.querySelector('.wx-temp').textContent, cond: document.querySelector('.wx-cond').textContent,
        hl: document.querySelector('.wx-hl').textContent, tempFont: parseFloat(getComputedStyle(document.querySelector('.wx-temp')).fontSize), tempWeight: getComputedStyle(document.querySelector('.wx-temp')).fontWeight,
        details: q('[data-wx-detail]').map((e) => [e.dataset.wxDetail, e.textContent.trim(), !!e.querySelector('svg')]),
        hours: q('[data-wx-hour]').map((h) => h.innerText.replace(/\s+/g, ' ').trim()), hourIcons: q('.wx-hr img.wi').length,
        days: q('[data-wx-day]').map((r) => r.innerText.replace(/\s+/g, ' ').trim()), dayIcons: q('.wx-di img.wi').length,
        loc: document.querySelector('[data-wx-loc]').textContent, locBox: box('[data-wx-loc]'), back: box('.sheet.weather .hub-back'), backText: box('.sheet.weather .hub-back span'),
        hero: box('.wx-hero'), week: box('.wx-week'), meta: box('.wx-meta'), hoursBox: box('.wx-hours'), boxed,
        art: q('.sheet.weather img.wi').map((i) => new URL(i.src).pathname),
        text: document.querySelector('.sheet.weather').innerText,
      };
    });
    assert.equal(d.eyebrow.toUpperCase(), d.eyebrow.toUpperCase()); assert.match(d.eyebrow, /^(Today|Tonight)$/);
    assert.equal(d.temp.replace(/\s/g, ''), '48°');
    assert.equal(d.tempWeight, '300'); assert.ok(d.tempFont > 130, `huge ultra-thin temp (${d.tempFont}px)`);
    assert.equal(d.cond, 'Partly Cloudy');
    assert.match(d.hl, /H\s*\d+°/); assert.match(d.hl, /L\s*\d+°/);
    assert.deepEqual(d.details.map((x) => x[0]).slice(0, 2), ['feels', 'wind']);
    const k = Object.fromEntries(d.details.map((x) => [x[0], x[1]]));
    assert.match(k.feels, /^Feels like \d+°$/); assert.match(k.wind, /^\d+ mph [NESW]+$/); assert.match(k.humidity, /^84%$/);
    assert.match(k.sunrise, /^\d{1,2}:\d{2} (AM|PM)$/); assert.match(k.sunset, /^\d{1,2}:\d{2} (AM|PM)$/); assert.match(k.indoor, /^\d+°$/);
    assert.ok(d.details.every((x) => x[2]), 'every detail has a thin-line icon');
    assert.equal(d.hours.length, 5); assert.match(d.hours[0], /^Now 48°$/); assert.ok(d.hours.slice(1).every((h) => /^\d{1,2} (AM|PM) \d+°$/.test(h)));
    assert.equal(d.hourIcons, 5);
    assert.equal(d.days.length, 5); assert.match(d.days[0], /^Today \d+° \d+°$/); assert.equal(d.dayIcons, 5);
    assert.ok(d.art.every((u) => /^\/img\/weather\/[a-z-]+\.png$/.test(u)), 'the same art as the Home weather cards');
    assert.deepEqual(d.boxed, [], 'no boxes, panels, shadows or blurs behind the content');
    // the location sits directly under the WEATHER header text, left-aligned with it, muted and small
    assert.equal(d.loc, 'Manchester, MD');
    assert.ok(d.locBox.t >= d.back.b - 6 && d.locBox.t <= d.back.b + 14, `location just under the header (${d.locBox.t} vs ${d.back.b})`);
    assert.ok(Math.abs(d.locBox.l - d.backText.l) <= 2, `aligned with the header text (${d.locBox.l} vs ${d.backText.l})`);
    assert.ok(d.locBox.b < d.hero.t + d.hero.h * 0.5 && d.locBox.h < 30);
    // layout: hero left of the week, hairline details row under both, hourly row at the bottom
    assert.ok(d.hero.r <= d.week.l + 2 && d.week.b <= d.meta.t + 1 && d.meta.b <= d.hoursBox.t + 1 && d.hoursBox.b <= 533);
    assert.doesNotMatch(d.text, BAD);
    const g = await geometry(page);
    assert.equal(g.docW, 853); assert.equal(g.sideLeft, 0); assert.equal(g.scrollX, 0); assert.deepEqual(g.over, []);
  } finally { await ctx.close(); await s.close(); }
});

test('no location is fine: the line stays hidden', { skip }, async () => {
  const s = await stack({ place: '' });
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-wx-loc]')).display), 'none');
  } finally { await ctx.close(); await s.close(); }
});

test('live updates repaint Now; the forecast is fetched when the screen opens, not on a timer', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    const before = s.mock.forecastCalls.length;
    assert.ok(before >= 2 && before <= 4, `forecast fetched once per type (${before})`);
    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: { temperature: 41 } });
    await page.waitForFunction(() => document.querySelector('.wx-temp').textContent.replace(/\s/g, '') === '41°');
    assert.equal(await page.evaluate(() => document.querySelector('.wx-cond').textContent), 'Rain');
    await page.waitForTimeout(1500);
    assert.equal(s.mock.forecastCalls.length, before, 'no forecast polling');
  } finally { await ctx.close(); await s.close(); }
});

test('unavailable fields hide gracefully: bare weather entity, no forecast', { skip }, async () => {
  const s = await stack({ weather: { entity_id: 'weather.forecast_home', state: 'cloudy', attributes: { temperature: 51, temperature_unit: '°F', humidity: 'unknown', wind_speed: null } }, mockExtra: { failForecasts: true } });
  s.mock.removeEntity('climate.main_floor');
  s.mock.removeEntity('sun.sun');
  const { ctx, page, errors } = await more(s);
  try {
    await openWeather(page);
    await page.waitForTimeout(700);
    const d = await page.evaluate(() => ({
      text: document.querySelector('.sheet.weather').innerText, temp: document.querySelector('.wx-temp').textContent.replace(/\s/g, ''),
      details: document.querySelectorAll('[data-wx-detail]').length, hourly: !!document.querySelector('.wx-hours'), days: document.querySelectorAll('.wx-day').length,
      meta: !!document.querySelector('.wx-meta'), cls: document.querySelector('.wx-page').className,
    }));
    assert.equal(d.temp, '51°');
    assert.equal(d.details, 0); assert.equal(d.meta, false);
    assert.equal(d.hourly, false); assert.equal(d.days, 0);
    assert.doesNotMatch(d.text, BAD);
    assert.doesNotMatch(d.text, /Feels|Humidity|Wind|Sunrise/i);
    const g = await geometry(page);
    assert.equal(g.docW, 853); assert.equal(g.sideLeft, 0); assert.deepEqual(g.over, []);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('no weather entity at all: a clean empty state, no bad strings', { skip }, async () => {
  const s = await stack({ weather: null });
  for (const id of [...s.mock.states.keys()].filter((k) => k.startsWith('weather.'))) s.mock.removeEntity(id);
  const { ctx, page, errors } = await more(s);
  try {
    await openWeather(page);
    await page.waitForTimeout(500);
    const text = await page.evaluate(() => document.querySelector('.sheet.weather').innerText);
    assert.match(text, /Weather unavailable/);
    assert.doesNotMatch(text, BAD);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('Back returns to More; the sidebar weather readout still opens Climate', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.click('.sheet.weather .hub-back');
    await page.waitForFunction(() => !document.querySelector('.sheet.hub.weather'));
    assert.equal(await page.locator('.cp-mcard[data-hub="weather"]').isVisible(), true);
    assert.equal(await page.locator('.cp-nav button[data-tab="more"].on').count(), 1);
    assert.equal((await page.locator('.cp-mcard').count()), 5);
    // reopening works the same
    await openWeather(page);
    await page.click('.sheet.weather .hub-back');
    await page.waitForFunction(() => !document.querySelector('.sheet.hub.weather'));
    // the sidebar readout is unchanged: it still goes to Climate
    assert.equal(await page.locator('#cpWx').isVisible(), true);
    await page.click('#cpWx');
    await page.waitForFunction(() => document.querySelector('.cp-nav button[data-tab="climate"].on'));
  } finally { await ctx.close(); await s.close(); }
});
