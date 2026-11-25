'use strict';
// Night mode in a real browser at 1280x800 against the fixture server: correct before the first paint, an instant swap on a
// sun change (nothing fades or filters), and the sheets follow. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startFixtureServer } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const TABLE = 'light.kitchen_table_light';
const { openPill, openPopup, openHomeMenu, leaveRoom } = require('./helpers');
const THERMO = 'climate.main_floor';

let browser; let day; let night; let flip; let flipReduced;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  [day, night, flip, flipReduced] = await Promise.all([
    startFixtureServer(0, { HA_MOCK_SUN: 'day' }),
    startFixtureServer(0, { HA_MOCK_SUN: 'night' }),
    startFixtureServer(0, { HA_MOCK_SUN: 'day' }),
    startFixtureServer(0, { HA_MOCK_SUN: 'day' }),
  ]);
});
after(async () => {
  if (browser) await browser.close();
  for (const s of [day, night, flip, flipReduced]) if (s) s.stop();
});

const watcher = () => {
  window.__seen = { paint: null, changes: [], classes: [] };
  const attach = () => {
    new MutationObserver((list) => {
      for (const m of list) {
        window.__seen.changes.push(m.attributeName);
        if (document.documentElement.classList.contains('mode-fade')) window.__seen.classes.push('mode-fade');
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode', 'class'] });
  };
  if (document.documentElement) attach();
  else new MutationObserver((l, o) => { if (document.documentElement) { o.disconnect(); attach(); } }).observe(document, { childList: true });
  const record = () => {
    const wp = document.querySelector('.wp');
    if (!wp) { requestAnimationFrame(record); return; }
    window.__seen.paint = { mode: document.documentElement.dataset.mode || null, filter: getComputedStyle(wp).filter, veil: getComputedStyle(wp, '::before').content };
  };
  requestAnimationFrame(record);
};

async function open(srv, { reduced = false, init = watcher } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US', ...(reduced ? { reducedMotion: 'reduce' } : {}) });
  await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const html = new Promise((resolve) => page.on('response', async (r) => { if (new URL(r.url()).pathname === '/') resolve(await r.text()); }));
  await page.goto(srv.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, html };
}

const css = (page, sel, prop) => page.$eval(sel, (el, p) => getComputedStyle(el)[p], prop);
const alpha = (c) => { const m = c.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number); return m.length === 4 ? m[3] : 1; };
const lum = (c) => { const [r, g, b] = c.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number); return 0.299 * r + 0.587 * g + 0.114 * b; };

test('a night page is night on the first frame: no fade, no switch after load', { skip }, async () => {
  const { ctx, page, errors, html } = await open(night);
  await sleep(600);
  assert.match(await html, /<html lang="en" data-mode="night"/);
  const seen = await page.evaluate(() => window.__seen);
  assert.equal(seen.paint.mode, 'night');
  assert.equal(seen.paint.filter, 'none');
  assert.notEqual(seen.paint.veil, 'none', 'night darkens the wallpaper with a plain overlay');
  assert.deepEqual(seen.classes, []);
  assert.ok(!seen.changes.includes('data-mode'), 'the mode attribute is never rewritten after the server wrote it');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a day page is day on the first frame and its wallpaper has no filter', { skip }, async () => {
  const { ctx, page, html } = await open(day);
  await sleep(400);
  assert.match(await html, /<html lang="en" data-mode="day"/);
  const seen = await page.evaluate(() => window.__seen);
  assert.equal(seen.paint.mode, 'day');
  assert.equal(seen.paint.filter, 'none');
  assert.deepEqual(seen.classes, []);
  await ctx.close();
});

test('night keeps the Home layout and darkens the page and wallpaper', { skip }, async () => {
  const d = await open(day); const n = await open(night);
  await sleep(500);
  const geo = (page) => page.evaluate(() => [...document.querySelectorAll('.rn, .plate, .slot, .sl, .gl, #hb, .hc, .clk')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(','); }));
  assert.deepEqual(await geo(n.page), await geo(d.page));
  assert.ok(lum(await css(n.page, 'body', 'backgroundColor')) < lum(await css(d.page, 'body', 'backgroundColor')));
  assert.equal(await css(d.page, '.wp', 'filter'), 'none');
  assert.equal(await css(n.page, '.wp', 'filter'), 'none');
  assert.notEqual(await n.page.$eval('.wp', (e) => getComputedStyle(e, '::before').content), 'none');
  assert.equal(await d.page.$eval('.wp', (e) => getComputedStyle(e, '::before').content), 'none');
  assert.equal((await n.page.evaluate(() => document.body.scrollHeight)), 800);
  await d.ctx.close(); await n.ctx.close();
});

test('the menu, the light and thermostat sheets and the camera view follow night, and Home keeps its layout', { skip }, async () => {
  const d = await open(day); const n = await open(night);
  await sleep(500);
  const opens = [[(p) => openPopup(p, 'openLight', TABLE), '.sheet.light'], [(p) => openPill(p, 'climate'), '.sheet.climate']];
  for (const [open1, sheet] of opens) {
    for (const p of [d, n]) { await open1(p.page); await p.page.waitForSelector(sheet); await sleep(450); }
    if (sheet === '.sheet.climate') {
      // No card: the metal ring is dimmed at night, over the same dark scrim.
      const ring = (p) => p.page.evaluate(() => getComputedStyle(document.querySelector('.nr-ring'), '::after').backgroundImage);
      assert.notEqual(await ring(n), await ring(d), 'the ring is dimmer at night');
      assert.equal(await css(n.page, sheet, 'backdropFilter'), 'none');
      assert.ok(alpha(await css(n.page, '.scrim', 'backgroundColor')) >= alpha(await css(d.page, '.scrim', 'backgroundColor')));
    } else {
      const [bd, bn] = [await css(d.page, sheet, 'backgroundColor'), await css(n.page, sheet, 'backgroundColor')];
      assert.ok(lum(bn) < lum(bd), `${sheet} background ${bn} vs ${bd}`);
      assert.equal(await css(n.page, sheet, 'backdropFilter'), 'none');
      assert.ok(alpha(await css(n.page, '.scrim', 'backgroundColor')) > alpha(await css(d.page, '.scrim', 'backgroundColor')));
    }
    for (const p of [d, n]) { await p.page.keyboard.press('Escape'); await p.page.waitForSelector('.sheet', { state: 'detached' }); }
  }
  for (const p of [d, n]) {
    await openPill(p.page, 'cameras');
    await p.page.waitForSelector('.sheet.cams .cm[data-id="camera.front_door_fluent"]');
    await p.page.click('.sheet.cams .cm[data-id="camera.front_door_fluent"]');
    await p.page.waitForSelector('.sheet.camview');
    await sleep(450);
  }
  assert.ok(alpha(await css(n.page, '.cm.big .cn', 'color')) < alpha(await css(d.page, '.cm.big .cn', 'color')));
  assert.ok(await n.page.$eval('.sheet.camview .cm.big', (e) => e.classList.contains('ok')));
  for (const p of [d, n]) { await p.page.keyboard.press('Escape'); await p.page.waitForSelector('.sheet.cams'); await p.page.keyboard.press('Escape'); await p.page.waitForSelector('.sheet', { state: 'detached' }); }
  for (const p of [d, n]) { await openHomeMenu(p.page); await sleep(450); }
  assert.ok(lum(await css(n.page, '.sheet.menu', 'backgroundColor')) < lum(await css(d.page, '.sheet.menu', 'backgroundColor')), 'the menu darkens at night');
  for (const p of [d, n]) { await p.page.keyboard.press('Escape'); await p.page.waitForSelector('.sheet', { state: 'detached' }); await leaveRoom(p.page); await p.page.waitForSelector('#hv:not([hidden]) .tp'); }
  const home = (page) => page.evaluate(() => [...document.querySelectorAll('.tp, .clk, #clkDate, .hc')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(','); }));
  assert.deepEqual(await home(n.page), await home(d.page), 'night keeps the Home screen layout');
  await d.ctx.close(); await n.ctx.close();
});

test('a sun change swaps in one step: no class, no filter, no transition on the plate', { skip }, async () => {
  const { ctx, page } = await open(flip);
  await sleep(600);
  assert.equal(await css(page, '.wp', 'filter'), 'none');
  const before = await css(page, 'body', 'backgroundColor');
  flip.toggleSun();
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'night', null, { timeout: 3000 });
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(23, 17, 10)', null, { timeout: 3000 });
  const now = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('mode-fade'), tile: getComputedStyle(document.body).backgroundColor, tr: getComputedStyle(document.querySelector('.plate')).transitionProperty }));
  assert.equal(now.cls, false);
  assert.equal(now.tile, 'rgb(23, 17, 10)', 'the night color is there on the next frame');
  assert.notEqual(now.tile, before);
  assert.doesNotMatch(now.tr, /background|filter|shadow/);
  flip.toggleSun();
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'day', null, { timeout: 3000 });
  assert.equal(await css(page, '.wp', 'filter'), 'none');
  await ctx.close();
});

test('under reduced motion the swap is instant', { skip }, async () => {
  const { ctx, page } = await open(flipReduced, { reduced: true });
  await sleep(500);
  flipReduced.toggleSun();
  await page.waitForFunction(() => document.documentElement.dataset.mode === 'night', null, { timeout: 3000 });
  const now = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('mode-fade'), wp: getComputedStyle(document.querySelector('.wp')).filter, tile: getComputedStyle(document.body).backgroundColor }));
  assert.equal(now.cls, false);
  assert.equal(now.wp, 'none');
  assert.equal(now.tile, 'rgb(23, 17, 10)');
  const seen = await page.evaluate(() => window.__seen.classes);
  assert.deepEqual(seen, []);
  await ctx.close();
});
