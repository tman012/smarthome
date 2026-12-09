'use strict';
// v2.9.163, redesigned in v2.9.176, on the Fire tablet (853×533 @1.5x): the sidebar shows the clock with the date, and ON THE HOME PAGE ONLY
// (the Rooms grid) an Outside card plus Upstairs / Main Floor cards. The Outside card opens Weather, the floor cards open Climate. The rail
// is wider on the home page, narrower everywhere else, and the navigation never moves.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const VW = 853;
const VH = 533;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} },
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  await page.waitForSelector('.cp-side.home #cpWx [data-wx-out]');
  await sleep(500);
  return { ctx, page, errors };
}

function geometry() {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const txt = (q) => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; };
  const vis = (e) => !!e && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > 0.5;
  const wb = document.getElementById('cpWxBox');
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    home: document.querySelector('.cp-side').classList.contains('home'),
    side: box(document.querySelector('.cp-side')),
    clock: box(document.getElementById('cpClock')),
    date: txt('#cpClockD'),
    time: txt('#cpClockT'),
    boxVisible: vis(wb),
    boxTappable: wb ? getComputedStyle(wb).pointerEvents !== 'none' : false,
    out: txt('#cpWx [data-wx-out]'),
    outBox: box(document.getElementById('cpWx')),
    up: txt('.sd-floor[data-floor="upstairs"] [data-floor-t]'),
    main: txt('.sd-floor[data-floor="main"] [data-floor-t]'),
    floors: [...document.querySelectorAll('.sd-floor')].map(box),
    navTop: box(document.querySelector('.cp-nav')).top,
    navBottom: box(document.querySelector('.cp-nav')).bottom,
    on: (document.querySelector('.cp-nav button.on') || {}).dataset && document.querySelector('.cp-nav button.on').dataset.tab,
    leave: box(document.querySelector('.cp-leave')),
    pageMainLeft: box(document.querySelector('.cp-main')).left,
    boxH: wb ? document.getElementById('cpWxBox').getBoundingClientRect().height : 0,
  };
}

test('home page: the sidebar shows the clock with the date, the Outside card and the Upstairs / Main Floor cards, all inside a wide rail', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const g = await page.evaluate(geometry);
    console.log('sidebar home', JSON.stringify(g));
    assert.equal(g.home, true);
    assert.match(g.time, /^\d{1,2}:\d{2}$/);
    assert.match(g.date, /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d{1,2}$/); // v2.9.192: the full date on the wide rail
    assert.equal(g.boxVisible, true);
    assert.equal(g.boxTappable, true);
    assert.equal(g.out, '60°');
    assert.equal(g.up, '72°');
    assert.equal(g.main, '74°');
    assert.equal(g.floors.length, 2);
    assert.ok(g.side.width >= 190 && g.side.width <= 215, `the home rail is wide (${g.side.width}px)`);
    assert.ok(Math.abs(g.pageMainLeft - g.side.width) < 1.5, 'the room grid starts right at the rail edge');
    for (const f of [g.outBox, ...g.floors]) assert.ok(f.left >= g.side.left && f.right <= g.side.right, 'the cards stay inside the sidebar');
    assert.ok(g.outBox.bottom <= g.floors[0].top + 0.5 && g.floors[0].bottom <= g.floors[1].top + 0.5 && g.floors[1].bottom <= g.navTop, 'cards stack above the nav without overlap');
    assert.ok(g.leave.bottom <= 533 && g.leave.top >= g.navBottom, 'the Leaving button sits under the nav, on screen');
    assert.equal(g.on, 'lights');
    assert.ok(g.scrollWidth <= g.innerWidth + 1);
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.sd-card')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.className));
    assert.deepEqual(overflow, [], 'no card text is clipped');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the cards follow Home Assistant weather and the floor thermostats', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: { temperature: 41.4 } });
    s.mock.setState('climate.main_floor', { attributes: { current_temperature: 69.6 } });
    await page.waitForFunction(() => {
      const o = document.querySelector('#cpWx [data-wx-out]');
      const m = document.querySelector('.sd-floor[data-floor="main"] [data-floor-t]');
      return o && m && o.textContent === '41°' && m.textContent === '70°';
    });
    const g = await page.evaluate(geometry);
    assert.equal(g.out, '41°');
    assert.equal(g.main, '70°');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('tapping the Outside card opens Weather; tapping a floor card opens Climate', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#cpWx');
    await page.waitForSelector('.sheet.hub.weather');
    await sleep(500);
    const wx = await page.evaluate(() => ({ home: document.querySelector('.cp-side').classList.contains('home'), weather: !!document.querySelector('.sheet.hub.weather') }));
    assert.equal(wx.weather, true);
    assert.equal(wx.home, false, 'the cards leave the sidebar once Weather is open');
    await page.evaluate(() => document.querySelector('.cp-nav button[data-tab="lights"]').click());
    await page.waitForSelector('.cp-side.home .sd-floor');
    for (const floor of ['upstairs', 'main']) {
      await page.waitForSelector('.cp-side.home');
      await page.click(`.sd-floor[data-floor="${floor}"]`);
      await page.waitForFunction(() => (document.querySelector('.cp-nav button.on') || {}).dataset.tab === 'climate');
      await sleep(900);
      const g = await page.evaluate(() => ({ home: document.querySelector('.cp-side').classList.contains('home'), climate: !!document.querySelector('.sheet.climate, .scrim.page .sheet.climate, .nz, .sheet.page.climate') }));
      assert.equal(g.climate, true, `${floor} opens Climate`);
      assert.equal(g.home, false);
      await page.evaluate(() => document.querySelector('.cp-nav button[data-tab="lights"]').click());
      await page.waitForSelector('.cp-side.home .sd-floor');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('every other screen keeps the narrow rail with only the clock, the date, the nav and Leaving; the nav sits under the clock', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const home = await page.evaluate(geometry);
    const seen = [];
    const check = async (name) => {
      await sleep(550);
      const g = await page.evaluate(geometry);
      seen.push(`${name}: w=${g.side.width.toFixed(1)} nav=${g.navTop.toFixed(1)}`);
      assert.equal(g.home, false, `${name}: cards hidden`);
      assert.equal(g.boxVisible, false, `${name}: card box hidden`);
      assert.equal(g.boxTappable, false, `${name}: card box not tappable`);
      assert.ok(g.side.width < home.side.width - 20, `${name}: rail is narrower than on the home page (${g.side.width} vs ${home.side.width})`);
      assert.ok(Math.abs(g.side.width - 143) < 2, `${name}: narrow rail ${g.side.width}`);
      assert.ok(g.navTop < home.navTop - 80, `${name}: nav should rise under the clock (was ${home.navTop}, now ${g.navTop})`);
      assert.ok(g.navTop >= g.clock.bottom - 0.5 && g.navTop <= g.clock.bottom + 24, `${name}: nav should sit just under the clock (clock ${g.clock.bottom}, nav ${g.navTop})`);
      assert.ok(Math.abs(g.leave.top - home.leave.top) < 0.5, `${name}: Leaving should stay at the bottom`);
      assert.match(g.date, /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/);
      assert.ok(g.time, `${name}: clock present`);
      assert.equal(g.scrollWidth <= g.innerWidth + 1, true);
      return g;
    };
    await page.click('.cp-room');
    await page.waitForSelector('.cp-root.detail');
    const first = await check('open room');
    for (const tab of ['climate', 'media', 'security', 'more', 'lights']) {
      await page.evaluate((t) => document.querySelector(`.cp-nav button[data-tab="${t}"]`).click(), tab);
      if (tab === 'lights') { await page.waitForSelector('.cp-side.home'); await sleep(550); const g = await page.evaluate(geometry); assert.ok(Math.abs(g.side.width - home.side.width) < 1.5 && Math.abs(g.navTop - home.navTop) < 0.5, 'back on Rooms the rail and nav return exactly'); continue; }
      const g = await check(tab);
      assert.ok(Math.abs(g.navTop - first.navTop) < 0.5, `${tab}: nav y should match the other non-home screens`);
    }
    await page.click('#cpWx').catch(() => {});
    await page.waitForSelector('.sheet.hub.weather');
    await check('weather');
    console.log(seen.join('\n'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the rail width and the page edge ease together (no jump)', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const cs = await page.evaluate(() => ({ side: getComputedStyle(document.querySelector('.cp-side')).transitionProperty + ' ' + getComputedStyle(document.querySelector('.cp-side')).transitionDuration, main: getComputedStyle(document.querySelector('.cp-main')).transitionProperty + ' ' + getComputedStyle(document.querySelector('.cp-main')).transitionDuration }));
    assert.match(cs.side, /width/);
    assert.match(cs.main, /left/);
    const widths = await page.evaluate(async () => {
      const w = [];
      document.querySelector('.cp-room').click();
      for (let i = 0; i < 12; i++) { w.push(document.querySelector('.cp-side').getBoundingClientRect().width); await new Promise((r) => setTimeout(r, 30)); }
      return w;
    });
    assert.ok(widths[0] > widths[widths.length - 1], 'rail narrows');
    assert.ok(widths.some((x) => x < widths[0] - 1 && x > widths[widths.length - 1] + 1), `rail passes through intermediate widths: ${widths.map((x) => x.toFixed(0)).join(',')}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
