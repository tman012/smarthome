'use strict';
// The movie Now Playing screen in a real browser, against a mock Plex: it comes up for the owner's movie, shows the logo, year and runtime,
// room and progress with no transport buttons, goes down on a tap and stays down, has its Video Home entry, never shows for an episode,
// another account or a paused movie, and waits behind an open popup. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openHomeMenu } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, movieSession, episodeSession } = require('./mock-plex');

const TABLET = { width: 1280, height: 800 };
let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(sessions, { images } = {}) {
  const plex = await startMockPlex({ sessions, images });
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, lumaUrl: 'http://127.0.0.1:9', lumaKey: 'test-key', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mnowb-')) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { plex, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await plex.close(); } };
}

async function open(s, viewport = TABLET) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors };
}

const up = (page) => page.waitForFunction(() => { const n = document.getElementById('mpo'); return !!n && !n.hidden && n.classList.contains('in'); }, null, { timeout: 15000 });
const gone = (page) => page.waitForFunction(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }, null, { timeout: 15000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (t) => String(t).replace(/\s+/g, ' ').replace(/\s*·\s*/g, ' · ').trim();

test('a movie on Plezy: logo, year and runtime, room, progress, no buttons, upright text', { skip }, async () => {
  const s = await stack([movieSession()]);
  try {
    const { ctx, page, errors } = await open(s);
    await up(page);
    await sleep(900);
    const g = await page.evaluate(() => {
      const root = document.getElementById('mpo');
      const r = (q) => root.querySelector(q).getBoundingClientRect().toJSON();
      const logo = root.querySelector('.mpo-logo');
      const bg = root.querySelector('.mpo-bg img.show');
      return {
        panel: r('.npo-panel'), logoShown: !logo.hidden && logo.naturalWidth > 0, titleHidden: root.querySelector('.mpo-title').hidden,
        sub: root.querySelector('.mpo-sub').textContent, room: root.querySelector('[data-mroom]').textContent, el: root.querySelector('[data-mel]').textContent, left: root.querySelector('[data-mleft]').textContent,
        buttons: root.querySelectorAll('button').length, stateHidden: root.querySelector('[data-mstate]').hidden, bgSrc: bg && bg.getAttribute('src'), bgW: bg && bg.naturalWidth,
        italics: [...root.querySelectorAll('*')].filter((e) => getComputedStyle(e).fontStyle === 'italic').length,
        bar: r('.mpo-bar'), fillTransform: root.querySelector('[data-mfill]').style.transform,
      };
    });
    assert.ok(g.panel.width >= 1270 && g.panel.height >= 790, `full screen ${g.panel.width}x${g.panel.height}`);
    assert.equal(g.logoShown, true);
    assert.equal(g.titleHidden, true);
    assert.equal(norm(g.sub), '2015 · 1h 33m');
    assert.equal(norm(g.room), 'Family Room');
    assert.match(g.el, /^0:57:(1[89]|2\d)$/);
    assert.match(g.left, /^-0:35:(\d\d)$/);
    assert.equal(g.buttons, 0, 'status only: no transport buttons');
    assert.equal(g.stateHidden, true);
    assert.match(g.bgSrc, /^\/api\/luma\/img\/plex\?url=/);
    assert.ok(g.bgW > 0);
    assert.equal(g.italics, 0);
    assert.match(g.fillTransform, /scaleX\(0\.61\d+\)/);
    assert.ok(g.bar.width > 900);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap anywhere goes down and stays down; the Video Home entry brings it back; the clock keeps counting', { skip }, async () => {
  const s = await stack([movieSession()]);
  try {
    const { ctx, page } = await open(s);
    await up(page);
    const t0 = await page.$eval('[data-mel]', (e) => e.textContent);
    await page.mouse.click(640, 400);
    await gone(page);
    await sleep(5600);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }), true, 'it stays down across polls');
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video .hub-now:not([hidden])');
    assert.equal(norm(await page.$eval('.hub-now', (e) => e.textContent)), 'Rob Lowe: The Outsider · Family Room');
    await page.click('.hub-now');
    await up(page);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.sheet').length), 0, 'the popup closed');
    const t1 = await page.$eval('[data-mel]', (e) => e.textContent);
    assert.notEqual(t0, t1);
    await page.keyboard.press('Escape');
    await gone(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('an episode, another account and a paused movie never raise the screen; a paused movie still has its Video Home entry', { skip }, async () => {
  const s = await stack([episodeSession(), movieSession({ ratingKey: '7', title: 'Other', User: { title: 'corbin93' } })]);
  try {
    const { ctx, page } = await open(s);
    await sleep(2500);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }), true);
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video');
    await sleep(500);
    assert.equal(await page.$eval('.hub-now', (e) => e.hidden), true, 'no entry for an episode or another account');
    s.plex.set([movieSession({ Player: { title: 'SHIELD', device: 'SHIELD Android TV', state: 'paused' } })]);
    await page.waitForSelector('.hub-now:not([hidden])', { timeout: 15000 });
    assert.equal(await page.evaluate(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }), true, 'paused does not raise it');
    await page.click('.hub-now');
    await up(page);
    await sleep(800);
    assert.equal(await page.$eval('[data-mstate]', (e) => e.hidden), false, 'a paused movie opened by hand shows the pause mark');
    assert.equal(norm(await page.$eval('[data-mroom]', (e) => e.textContent)), 'Family Room');
    await ctx.close();
  } finally { await s.close(); }
});

test('a movie that starts while a popup is open waits, and comes up when the popup closes', { skip }, async () => {
  const s = await stack([]);
  try {
    const { ctx, page } = await open(s);
    await openPill(page, 'media');
    await page.waitForSelector('.sheet');
    s.plex.set([movieSession()]);
    await sleep(7500);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }), true, 'not over a popup');
    for (let i = 0; i < 5 && await page.$('.sheet'); i++) { await page.keyboard.press('Escape'); await sleep(500); }
    await up(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('by touch: after a pull that goes back, one tap closes it; a quick flick closes it too', { skip }, async () => {
  const s = await stack([movieSession()]);
  try {
    for (const flick of [false, true]) {
      const ctx = await browser.newContext({ viewport: TABLET, hasTouch: true, timezoneId: 'America/New_York', locale: 'en-US' });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 640, y }] });
      await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
      await up(page);
      await sleep(400);
      await touch('touchStart', 300);
      const sent = [];
      for (let i = 1; i <= 5; i++) { sent.push(touch('touchMove', 300 + i * 12)); await sleep(flick ? 14 : 40); }
      if (!flick) { await Promise.all(sent); await sleep(200); }
      await touch('touchEnd');
      if (!flick) {
        await sleep(400);
        assert.equal(await page.evaluate(() => document.getElementById('mpo').classList.contains('in')), true, 'a short slow pull goes back');
        await page.touchscreen.tap(640, 400);
      }
      await page.waitForFunction(() => { const n = document.getElementById('mpo'); return !n || n.hidden; }, null, { timeout: 2500 });
      await ctx.close();
    }
  } finally { await s.close(); }
});
