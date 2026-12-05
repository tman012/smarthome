'use strict';
// v2.9.184: the selected sidebar nav is light blue by default, and Settings > Theme can change
// its color, fill, outline and glow. SHOT_DIR=<dir> writes 1280x800 renders.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { metnoState, metnoForecasts, sunAttrs } = require('./wx-fixtures');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const DESK = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function weatherStack({ cond = 'rainy', sun = 'below_horizon' } = {}) {
  const { fx } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), forecasts: () => metnoForecasts() });
  mock.addEntity(metnoState({ temperature: 51 }));
  mock.setState('weather.forecast_home', { state: cond, attributes: metnoState({}).attributes });
  mock.setState('sun.sun', { state: sun, attributes: sunAttrs() });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-184-'));
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true,
    location: { get: async () => 'Manchester, MD', peek: () => 'Manchester, MD' },
    hosts: [], pin: '', secret: '', dataDir,
    log: { log() {}, warn() {}, error() {} },
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, dataDir, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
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

async function openWeatherFromHome(page) {
  await page.waitForSelector('.cp-side.home [data-open-weather]');
  await page.click('.cp-side.home [data-open-weather]');
  await page.waitForSelector('.sheet.hub.weather .wx-hero');
  await page.waitForSelector('.sheet.weather .wx-sky .sky-l.in');
}

function selOf(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    const btn = document.querySelector('.cp-nav button.on');
    const bcs = btn ? getComputedStyle(btn) : null;
    const border = bcs ? bcs.borderTopColor : '';
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(border || '');
    return {
      hex: (cs.getPropertyValue('--cp-sel-hex') || '').trim(),
      rgb: (cs.getPropertyValue('--cp-sel-rgb') || '').trim(),
      fill: (cs.getPropertyValue('--cp-sel-fill') || '').trim(),
      line: (cs.getPropertyValue('--cp-sel-line') || '').trim(),
      glow: (cs.getPropertyValue('--cp-sel-glow') || '').trim(),
      label: btn ? (btn.textContent || '').trim() : '',
      border,
      borderRgb: m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null,
    };
  });
}

test('default selected nav is light blue on the Weather rain-night sky and on the home screen', { skip }, async () => {
  const s = await weatherStack();
  const { ctx, page, errors } = await open(s, { ...DESK, deviceScaleFactor: 1 });
  try {
    await page.waitForSelector('.cp-side.home .cp-nav button.on');
    const home = await selOf(page);
    assert.equal(home.label, 'Rooms');
    assert.equal(home.hex, '#8EC4F0');
    assert.ok(home.borderRgb && home.borderRgb[2] > home.borderRgb[0], `home outline is blue, not gold (${home.border})`);
    if (SHOT) {
      fs.mkdirSync(SHOT, { recursive: true });
      await page.screenshot({ path: path.join(SHOT, 'home-v29184.png'), fullPage: false });
    }

    await openWeatherFromHome(page);
    await page.waitForFunction(() => document.querySelector('[data-wx-sky]') && document.querySelector('[data-wx-sky]').dataset.sky === 'rain-night');
    const wx = await selOf(page);
    assert.equal(wx.label, 'Rooms');
    assert.equal(wx.hex, '#8EC4F0');
    assert.equal(wx.fill, '0.28');
    assert.equal(wx.line, '0.85');
    assert.equal(wx.glow, '0');
    assert.ok(wx.borderRgb && wx.borderRgb[2] > wx.borderRgb[0], `weather outline is blue, not gold (${wx.border})`);
    if (SHOT) await page.screenshot({ path: path.join(SHOT, 'weather-rain-night-v29184.png'), fullPage: false });
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});

test('Settings Theme changes the selector live, and Reset to default restores light blue', { skip }, async () => {
  const s = await weatherStack();
  const tablet = await open(s, FIRE);
  const desk = await browser.newContext({ ...DESK });
  const settings = await desk.newPage();
  const errors = [];
  settings.on('pageerror', (e) => errors.push(e.message));
  try {
    await settings.goto(s.url + '/settings#theme');
    await settings.waitForSelector('[data-theme-color="#8EC4F0"].on, [data-theme-color="#8ec4f0"].on, [data-theme-color="#8EC4F0"]');
    await settings.waitForSelector('.theme-pill.on');
    const title = await settings.locator('#title').textContent();
    assert.equal(title, 'Theme');
    const helper = await settings.locator('.page p, .page .sub, .page .empty').count();
    assert.equal(helper, 0, 'Theme has no helper or explanatory text');
    const labels = await settings.locator('.theme-card .row .lab, .theme-card [data-theme-reset]').allTextContents();
    assert.deepEqual(labels.map((t) => t.trim()), ['Color', 'Fill', 'Outline', 'Glow', 'Reset to default']);

    if (SHOT) {
      fs.mkdirSync(SHOT, { recursive: true });
      await settings.screenshot({ path: path.join(SHOT, 'settings-theme-v29184.png'), fullPage: false });
    }

    await settings.click('[data-theme-color="#F6D78B"], [data-theme-color="#f6d78b"]');
    await tablet.page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--cp-sel-hex').trim() === '#F6D78B');

    await settings.locator('[data-theme-fill]').evaluate((el) => {
      el.value = '10';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tablet.page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--cp-sel-fill').trim() === '0.1');

    await settings.click('[data-theme-outline]');
    await tablet.page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--cp-sel-line').trim() === '0');

    await settings.click('[data-theme-glow]');
    await tablet.page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--cp-sel-glow').trim() === '0.32');

    await settings.click('[data-theme-reset]');
    await tablet.page.waitForFunction(() => {
      const cs = getComputedStyle(document.documentElement);
      return cs.getPropertyValue('--cp-sel-hex').trim() === '#8EC4F0'
        && cs.getPropertyValue('--cp-sel-fill').trim() === '0.28'
        && cs.getPropertyValue('--cp-sel-line').trim() === '0.85'
        && cs.getPropertyValue('--cp-sel-glow').trim() === '0';
    });

    const written = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'settings.json'), 'utf8'));
    assert.deepEqual(written.theme.selector, { color: '#8EC4F0', fill: 28, outline: true, glow: false });
    assert.equal(fs.existsSync(path.join(s.dataDir, 'settings.json.bak')), true, 'the first settings write keeps a backup');
    assert.deepEqual(errors, []);
    assert.deepEqual(tablet.errors, []);
  } finally {
    await desk.close();
    await tablet.ctx.close();
    await s.close();
  }
});

test('Climate, Media and More use the same selected highlight as Rooms', { skip }, async () => {
  const s = await weatherStack();
  const { ctx, page, errors } = await open(s, FIRE);
  try {
    for (const [tab, label] of [['climate', 'Climate'], ['media', 'Media'], ['more', 'More']]) {
      await page.click(`.cp-nav button[data-tab="${tab}"]`);
      await page.waitForFunction((want) => {
        const b = document.querySelector('.cp-nav button.on');
        return b && (b.textContent || '').trim() === want;
      }, label);
      const sel = await selOf(page);
      assert.equal(sel.hex, '#8EC4F0');
      assert.ok(sel.borderRgb && sel.borderRgb[2] > sel.borderRgb[0], `${label} outline is blue (${sel.border})`);
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
