'use strict';
// v2.9.163 on the Fire tablet (853×533 @1.5x): a compact weather + Main Floor
// temperature row sits under the sidebar clock, above Lights, stays on one line
// inside the sidebar, and opens the Climate tab.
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
  await page.waitForSelector('#cpWx:not([hidden])');
  await sleep(150);
  return { ctx, page, errors };
}

function geometry() {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const wx = document.getElementById('cpWx');
  const out = wx && wx.querySelector('[data-wx-out]');
  const inn = wx && wx.querySelector('[data-wx-in]');
  const div = wx && wx.querySelector('.cp-wx-div');
  const outB = out && out.querySelector('b');
  const inB = inn && inn.querySelector('b');
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    side: box(document.querySelector('.cp-side')),
    clock: box(document.getElementById('cpClock')),
    wx: wx ? { ...box(wx), hidden: wx.hidden, label: wx.getAttribute('aria-label') || '', text: (wx.textContent || '').replace(/\s+/g, ' ').trim() } : null,
    out: out ? { ...box(out), text: (outB && outB.textContent) || '', hasIcon: !!out.querySelector('svg') } : null,
    indoor: inn ? { ...box(inn), text: (inB && inB.textContent) || '', hasIcon: !!inn.querySelector('svg') } : null,
    div: div ? box(div) : null,
    lights: box(document.querySelector('.cp-nav button[data-tab="lights"]')),
    gear: box(document.querySelector('.cp-leave')),
    wrap: wx ? getComputedStyle(wx).whiteSpace : '',
  };
}

test('the weather strip sits under the clock, stays on one line in the sidebar, and leaves the Leaving button on screen', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const g = await page.evaluate(geometry);
    console.log('v29163 geometry', JSON.stringify(g, null, 2));
    assert.ok(g.wx && !g.wx.hidden, 'weather strip is visible');
    assert.ok(g.clock && g.lights, 'clock and Lights nav are present');
    assert.ok(g.wx.top >= g.clock.bottom - 0.5, `strip top ${g.wx.top} is not below the clock (${g.clock.bottom})`);
    assert.ok(g.wx.bottom <= g.lights.top + 0.5, `strip bottom ${g.wx.bottom} overlaps Lights (${g.lights.top})`);
    assert.ok(g.lights.top - g.clock.bottom >= 20, 'there is room between the clock and Lights for the strip');
    assert.ok(g.wx.left >= g.side.left - 0.5, 'strip is left of the sidebar');
    assert.ok(g.wx.right <= g.side.right + 0.5, `strip right ${g.wx.right} overflows the sidebar (${g.side.right})`);
    assert.equal(g.wrap, 'nowrap');
    assert.ok(g.wx.height < 50, `strip should be a single compact row, height ${g.wx.height}`);
    assert.ok(g.scrollWidth <= g.innerWidth + 1, `page overflows horizontally (${g.scrollWidth} > ${g.innerWidth})`);
    assert.ok(g.gear, 'Leaving button is present');
    assert.ok(g.gear.bottom <= VH + 1, `Leaving button bottom ${g.gear.bottom} is past the ${VH}px viewport`);
    assert.ok(g.gear.top >= g.lights.bottom - 0.5, 'Leaving button should stay under the nav');
    assert.ok(g.out && g.out.hasIcon && g.out.text === '60°', `outdoor should be icon + 60°, got ${JSON.stringify(g.out)}`);
    assert.ok(g.indoor && g.indoor.hasIcon && g.indoor.text === '74°', `Main Floor should be house icon + 74°, got ${JSON.stringify(g.indoor)}`);
    assert.ok(g.div && g.div.width <= 2 && g.div.height > 6, 'a thin vertical divider sits between the halves');
    assert.ok(g.out.right <= (g.div.left + 1) && g.div.right <= (g.indoor.left + 1), 'halves are icon+temp | house+temp on one row');
    assert.match(g.wx.label, /60°/);
    assert.match(g.wx.label, /74°/);
    assert.doesNotMatch(g.wx.text, /NaN|null|undefined/i);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the weather strip follows Home Assistant weather and Main Floor climate updates', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const first = await page.evaluate(geometry);
    assert.equal(first.out && first.out.text, '60°');
    assert.equal(first.indoor && first.indoor.text, '74°');

    s.mock.setState('weather.forecast_home', { state: 'rainy', attributes: { temperature: 41.4 } });
    s.mock.setState('climate.main_floor', { attributes: { current_temperature: 69.6 } });
    await page.waitForFunction(() => {
      const out = document.querySelector('#cpWx [data-wx-out] b');
      const inn = document.querySelector('#cpWx [data-wx-in] b');
      return out && inn && out.textContent === '41°' && inn.textContent === '70°';
    });
    const mid = await page.evaluate(geometry);
    assert.equal(mid.out.text, '41°');
    assert.equal(mid.indoor.text, '70°');
    assert.ok(mid.out.hasIcon && mid.indoor.hasIcon && mid.div);
    assert.match(mid.wx.label, /41°/);
    assert.match(mid.wx.label, /70°/);

    // Outdoor gone: hide that half and the divider, keep Main Floor.
    s.mock.setState('weather.forecast_home', { state: 'unavailable' });
    await page.waitForFunction(() => !document.querySelector('#cpWx [data-wx-out]') && document.querySelector('#cpWx [data-wx-in] b')?.textContent === '70°');
    const onlyIn = await page.evaluate(geometry);
    assert.equal(onlyIn.out, null);
    assert.equal(onlyIn.div, null);
    assert.equal(onlyIn.indoor.text, '70°');
    assert.equal(onlyIn.wx.hidden, false);
    assert.doesNotMatch(onlyIn.wx.text, /NaN|null|undefined/i);

    // Indoor gone too: hide the whole strip.
    s.mock.setState('climate.main_floor', { state: 'unavailable', attributes: { current_temperature: null } });
    await page.waitForFunction(() => {
      const el = document.getElementById('cpWx');
      return el && el.hidden;
    });
    const gone = await page.evaluate(geometry);
    assert.equal(gone.wx.hidden, true);

    // Outdoor returns alone: only the weather half, no divider, no NaN.
    s.mock.setState('weather.forecast_home', { state: 'cloudy', attributes: { temperature: 38 } });
    await page.waitForFunction(() => {
      const el = document.getElementById('cpWx');
      const out = el && el.querySelector('[data-wx-out] b');
      return el && !el.hidden && out && out.textContent === '38°' && !el.querySelector('[data-wx-in]');
    });
    const onlyOut = await page.evaluate(geometry);
    assert.equal(onlyOut.wx.hidden, false);
    assert.equal(onlyOut.out.text, '38°');
    assert.equal(onlyOut.indoor, null);
    assert.equal(onlyOut.div, null);
    assert.doesNotMatch(onlyOut.wx.text, /NaN|null|undefined/i);

    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('tapping the weather strip opens the Climate tab', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const before = await page.evaluate(() => (document.querySelector('.cp-nav button.on') || {}).dataset.tab);
    assert.equal(before, 'lights');
    await page.click('#cpWx');
    await page.waitForFunction(() => (document.querySelector('.cp-nav button.on') || {}).dataset.tab === 'climate');
    await page.waitForSelector('.sheet.climate, .scrim.page .sheet.climate, .nz, [data-nest], .sheet.page.climate', { timeout: 4000 });
    const after = await page.evaluate(() => ({
      tab: (document.querySelector('.cp-nav button.on') || {}).dataset.tab,
      wxOn: document.getElementById('cpWx').classList.contains('on'),
      climate: !!document.querySelector('.sheet.climate, .scrim.page .sheet.climate, .nz, .sheet.page.climate'),
    }));
    assert.equal(after.tab, 'climate');
    assert.equal(after.wxOn, false, 'the strip itself is not a selected nav pill');
    assert.equal(after.climate, true, 'the Climate view opened');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
