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
    if (el.classList.contains('wx-sky') || el.closest('.wx-sky')) continue; // the sky photo is laid full width and clipped to the pane (it also shows under the sidebar)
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

test('minimal morning-brief layout (v2.9.267): open hero + briefing + 4 inline metrics + 6-point hourly curve on left, vertical week forecast card on right, pin + location top right, sky photo', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForFunction(() => { const l = document.querySelector('[data-wx-loc]'); return l && !l.hidden && l.textContent.trim(); });
    const d = await page.evaluate(() => {
      const q = (sel) => [...document.querySelectorAll(sel)];
      const box = (sel) => { const e = document.querySelector(sel); const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const glass = (sel) => { const c = getComputedStyle(document.querySelector(sel)); return { blur: c.backdropFilter || c.webkitBackdropFilter, radius: parseFloat(c.borderTopLeftRadius), border: parseFloat(c.borderTopWidth), bg: c.backgroundImage !== 'none' || c.backgroundColor !== 'rgba(0, 0, 0, 0)' }; };
      return {
        temp: document.querySelector('.wx-temp').textContent, cond: document.querySelector('.wx-cond').textContent, hl: document.querySelector('.wx-hl').textContent,
        tempWeight: Number(getComputedStyle(document.querySelector('.wx-temp')).fontWeight), tempFont: parseFloat(getComputedStyle(document.querySelector('.wx-temp')).fontSize),
        heroArt: document.querySelector('.wx-hero-art img.wi') ? new URL(document.querySelector('.wx-hero-art img.wi').src).pathname : '', heroArtW: box('.wx-hero-art').w,
        brief: document.querySelector('[data-wx-brief]') ? document.querySelector('[data-wx-brief]').textContent.trim() : '',
        metrics: q('[data-wx-metric]').map((m) => m.dataset.wxMetric),
        noTiles: q('[data-wx-tile]').length,
        hours: q('[data-wx-hour]').map((h) => h.innerText.replace(/\s+/g, ' ').trim()), hourIcons: q('.wx-hr img.wi').length,
        curve: !!document.querySelector('.wx-hours svg.wx-curve path'),
        days: q('[data-wx-day]').map((r) => r.innerText.replace(/\s+/g, ' ').trim()), dayIcons: q('.wx-di img.wi').length,
        todayDot: !!document.querySelector('.wx-day.today .wx-now-dot'),
        noHourDividers: q('.wx-hr + .wx-hr').every((e) => parseFloat(getComputedStyle(e).borderLeftWidth) === 0),
        dayRowRules: q('.wx-day + .wx-day').every((e) => parseFloat(getComputedStyle(e).borderTopWidth) > 0),
        weekGlass: glass('.wx-week'), hoursGlass: glass('.wx-hours'),
        loc: document.querySelector('[data-wx-loc-t]').textContent, pin: !!document.querySelector('[data-wx-loc] svg.wx-pin'),
        noUpd: !document.querySelector('[data-wx-upd], [data-wx-refresh], .wx-upd, .wx-refresh'),
        locBox: box('[data-wx-loc]'), back: box('.sheet.weather .hub-back'),
        pane: box('.sheet.weather'), hero: box('.wx-hero'), metricsBox: box('.wx-metrics'),
        week: box('.wx-week'), hoursBox: box('.wx-hours'),
        sky: document.querySelector('[data-wx-sky]').dataset.sky, skyImg: getComputedStyle(document.querySelector('[data-wx-sky] .sky-l')).backgroundImage,
        art: q('.sheet.weather img.wi').map((i) => new URL(i.src).pathname), text: document.querySelector('.sheet.weather').innerText,
      };
    });
    assert.equal(d.temp.replace(/\s/g, ''), '48°');
    assert.ok(d.tempWeight <= 300 && d.tempFont > 90, `huge light temp (${d.tempWeight}, ${d.tempFont}px)`);
    assert.equal(d.cond, 'Partly Cloudy');
    assert.match(d.hl, /H\s*\d+°/); assert.match(d.hl, /L\s*\d+°/);
    assert.match(d.heroArt, /^\/img\/weather\/[a-z-]+\.png$/); assert.ok(d.heroArtW > 60, 'balanced hero art');
    assert.ok(d.brief.length > 0, 'out-the-door briefing line shown');
    assert.equal(d.noTiles, 0, 'no 6-tile dashboard wall');
    assert.equal(d.metrics.length, 4, '4 quiet inline essentials');
    assert.equal(d.hours.length, 6); assert.match(d.hours[0], /^Now \d+°/); assert.ok(d.hours.slice(1).every((h) => /^\d{1,2} (AM|PM) \d+°/.test(h)), `Now + 5 spaced slots: ${d.hours}`);
    assert.equal(d.hourIcons, 6);
    assert.equal(d.curve, true, 'smooth temperature trend curve');
    assert.ok(d.days.length >= 5 && d.days.length <= 7); assert.match(d.days[0], /^Today \d+° \d+°/); assert.equal(d.dayIcons, d.days.length);
    assert.equal(d.todayDot, true, 'current temp dot on Today range bar');
    assert.ok(d.noHourDividers && d.dayRowRules, 'no vertical gridlines in hourly; subtle horizontal rules in vertical week');
    for (const g of [d.weekGlass, d.hoursGlass]) { assert.match(g.blur, /blur/); assert.ok(g.radius >= 12 && g.border >= 1 && g.bg, 'smoked glass card'); }
    assert.ok(d.art.every((u) => /^\/img\/weather\/[a-z-]+\.png$/.test(u)), 'the same art as the Home weather cards');
    assert.equal(d.loc, 'Manchester, MD'); assert.ok(d.pin); assert.ok(d.noUpd, 'Updated text and refresh control are gone');
    assert.ok(d.locBox.r >= d.pane.r - 56 && d.locBox.t <= d.back.b, `location top right (${d.locBox.r} vs ${d.pane.r})`);
    assert.ok(d.locBox.l >= d.back.r + 4, `location does not cover the back header (${d.locBox.l} vs ${d.back.r})`);
    assert.ok(d.hero.b <= d.metricsBox.t + 2 && d.metricsBox.b <= d.hoursBox.t && d.hoursBox.r <= d.week.l && d.week.b <= 533, 'hero, metrics and hourly stack on the left; week card sits on the right');
    assert.ok(Math.abs(d.week.b - d.hoursBox.b) < 2, 'hourly card and week card align along the bottom edge');
    assert.match(d.skyImg, /\/img\/sky\/partly-night\.jpg/); assert.equal(d.sky, 'partly-night', 'v2.9.182: the sky follows the condition and the sun');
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
      meta: !!document.querySelector('.wx-sub'), cls: document.querySelector('.wx-page').className,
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

test('Back returns to More; the sidebar Weather nav item opens Weather again', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await openWeather(page);
    await page.click('.sheet.weather .hub-back');
    await page.waitForFunction(() => !document.querySelector('.sheet.hub.weather'));
    assert.equal(await page.locator('.cp-mcard[data-hub="weather"]').isVisible(), true);
    assert.equal(await page.locator('.cp-nav button[data-tab="more"].on').count(), 1);
    assert.equal((await page.locator('.cp-mcard').count()), 6);
    // reopening works the same
    await openWeather(page);
    await page.click('.sheet.weather .hub-back');
    await page.waitForFunction(() => !document.querySelector('.sheet.hub.weather'));
    // v2.9.207: the sidebar's thermostat cards are gone; the sidebar's Weather nav item opens Weather again
    await page.click('.cp-nav button[data-tab="lights"]');
    await page.waitForSelector('.cp-side.home');
    await page.waitForTimeout(500);
    await page.click('.cp-nav button[data-tab="weather"]');
    await page.waitForSelector('.sheet.hub.weather');
    await page.waitForFunction(() => document.querySelector('.cp-nav button[data-tab="weather"].on'));
  } finally { await ctx.close(); await s.close(); }
});

test('the sidebar is light glass and the page art reaches under it (Weather sky), same width and position, no overflow', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await more(s);
  try {
    await page.waitForTimeout(500);
    const before = await page.evaluate(() => { const r = document.querySelector('.cp-side').getBoundingClientRect(); return { l: r.left, w: r.width }; });
    await openWeather(page);
    await page.waitForSelector('.sheet.weather .wx-day');
    await page.waitForTimeout(600);
    const d = await page.evaluate(() => {
      const r = document.querySelector('.cp-side').getBoundingClientRect(); const c = getComputedStyle(document.querySelector('.cp-side'));
      const m = c.backgroundColor.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
      const bl = document.querySelector('.sheet.hub.weather .wx-sky'); const br = bl.getBoundingClientRect();
      const shadow = (sel) => getComputedStyle(document.querySelector(sel)).textShadow;
      const drop = (sel) => getComputedStyle(document.querySelector(sel)).filter;
      return { l: r.left, w: r.width, alpha: m[3], blur: c.backdropFilter || c.webkitBackdropFilter, bleedImg: getComputedStyle(bl.querySelector('.sky-l')).backgroundImage, bleedL: br.left, bleedW: br.width, bleedOp: getComputedStyle(bl).opacity, docW: document.documentElement.scrollWidth, sideParent: document.querySelector('.cp-side').parentElement.tagName,
        shadows: { clock: shadow('.cp-side-clock'), date: shadow('.cp-ck-d'), nav: shadow('.cp-nav button'), gear: drop('.cp-leave') } };
    });
    assert.equal(d.l, before.l); assert.equal(d.w, before.w, 'sidebar width and position unchanged');
    assert.ok(d.alpha >= 0.12 && d.alpha <= 0.15, `lighter tint (${d.alpha})`);
    assert.match(d.blur, /blur\(8px/);
    for (const [k, v] of Object.entries(d.shadows)) assert.ok(v && v !== 'none' && /0,\s*0,\s*0/.test(v), `${k} stays readable (${v})`);
    assert.match(d.bleedImg, /\/img\/sky\/[a-z]+-(night|day)\.jpg/); assert.equal(d.bleedL, 0); assert.equal(d.bleedW, 853); assert.equal(d.sideParent, 'BODY', 'v2.9.176: the sidebar is a body layer above the page');
    assert.equal(d.docW, 853);
    await page.click('.sheet.weather .hub-back');
    await page.waitForFunction(() => !document.querySelector('.sheet.hub.weather'));
  } finally { await ctx.close(); await s.close(); }
});
