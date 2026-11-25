'use strict';
// v2.9.14: after a minute with no input, the panel shows the large Now Playing view if music is playing, or Home with
// nothing open if it is not. A later minute of continued idle re-evaluates (music stopping while the player is up goes
// to Home). Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify } = require('../lib/state-fixture');

const SPOT = 'media_player.family_room_bosley_spotify';
const TABLET = { width: 1280, height: 800 };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });


const liveCard = () => ({
  ttl: 8000,
  game1: {
    slot: 'game1', state: 'in', clock: 'Q2 8:42', downDistance: '1st & 10 at BAL 32',
    possession: '33', network: 'CBS', venue: 'M&T Bank Stadium, Baltimore',
    us: { id: '33', name: 'Ravens', score: '14', color: '#29126f', timeouts: 2, record: '5-6' },
    opp: { id: '34', name: 'Texans', score: '7', color: '#03202f', timeouts: 3, record: '6-5' },
  },
});
const liveGamesApi = { async cards() { return liveCard(); }, async teams() { return { nfl: [], cfb: [] }; } };

async function stack(mode, extra = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  let fixtures = withLiveShape(fx);
  if (mode) fixtures = withSpotify(fixtures, mode, { search: true });
  const mock = await startMockHa({ simulate: false, fixtures, cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, ...extra });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, { path = '/?room=kitchen', clock = true } = {}) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  await page.goto(s.url.replace(/\/?$/, path));
  await page.waitForSelector(path.includes('room=') ? '.gang[data-id]' : '#hv');
  return { ctx, page };
}

const overlayUp = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
const overlayGone = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !n || n.hidden; });
const onHome = (page) => page.waitForFunction(() => document.body.dataset.view === 'home' && !document.querySelector('.scrim') && (!document.getElementById('npo') || document.getElementById('npo').hidden));
async function openMenu(page) {
  const useBtn = await page.evaluate(() => {
    if (document.body.dataset.view !== 'home') return true;
    const b = document.getElementById('homeBtn');
    if (!b) return false;
    const s = getComputedStyle(b);
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0;
  });
  if (useBtn) await page.click('#homeBtn');
  else await page.mouse.click(80, 400);
  await page.clock.runFor(300);
  await page.waitForSelector('.sheet.menu');
}

test('no music: a minute idle on a room plate or a popup goes to Home with nothing open; already there, it stays', { skip }, async () => {
  const s = await stack(null);
  try {
    const { ctx, page } = await open(s);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room');
    await page.clock.fastForward(61000);
    await onHome(page);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'home');
    await page.clock.fastForward(61000);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.body.dataset.view === 'home' && !document.querySelector('.scrim')), true);
    await openMenu(page);
    await page.clock.fastForward(61000);
    await onHome(page);
    assert.equal(await page.$('.sheet.menu'), null);
    await ctx.close();
  } finally { await s.close(); }
});

test('music playing: a minute idle opens the large Now Playing view, even over a popup; already up, it stays', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await page.waitForTimeout(450);
    await page.mouse.click(30, 30);
    await overlayGone(page);
    await page.clock.fastForward(61000);
    await overlayUp(page);

    await page.mouse.click(30, 30);
    await overlayGone(page);
    await openMenu(page);
    await page.clock.fastForward(61000);
    await overlayUp(page);
    assert.equal(await page.$('.sheet.menu'), null);

    await page.clock.fastForward(61000);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !!n && !n.hidden; }), true, 'already up: another minute leaves it');
    await ctx.close();
  } finally { await s.close(); }
});

test('music stops while the player is up and idle continues: the next minute goes to Home', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await page.clock.fastForward(61000);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !!n && !n.hidden; }), true);
    s.mock.setState(SPOT, { state: 'idle', attributes: { media_title: undefined, media_artist: undefined } });
    await overlayGone(page);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'stopping closes the player but does not leave the room until the next idle');
    await page.clock.fastForward(61000);
    await onHome(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('a pointer or key during the minute keeps the current page; fire() on the test hook still follows the same branches', { skip }, async () => {
  const s = await stack(null);
  try {
    const { ctx, page } = await open(s);
    await page.clock.fastForward(40000);
    await page.keyboard.press('Shift');
    await page.clock.fastForward(40000);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'only 40 seconds since the last key');
    await page.evaluate(() => window.__shIdle && window.__shIdle.fire());
    await onHome(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('a live game when idle takes over before music; a tap goes to Home; the setting can turn it off', { skip }, async () => {
  const s = await stack('playing', { games: liveGamesApi });
  try {
    const { ctx, page } = await open(s, { path: '/?room=kitchen' });
    await page.waitForFunction(() => window.__shGames && window.__shGames.live && window.__shGames.live().length > 0);
    await page.evaluate(() => window.__shIdle && window.__shIdle.fire());
    await page.waitForFunction(() => { const n = document.getElementById('glo'); return !!n && !n.hidden; });
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true, 'the live game comes up instead of Now Playing');
    await page.click('#glo');
    await page.waitForFunction(() => { const n = document.getElementById('glo'); return !n || n.hidden; });
    await page.waitForFunction(() => document.body.dataset.view === 'home');
    await page.evaluate(() => { window.__shIdle.setLive(false); return window.__shIdle.fire(); });
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
    assert.equal(await page.evaluate(() => { const n = document.getElementById('glo'); return !n || n.hidden; }), true, 'with the toggle off, music comes up instead');
    await ctx.close();
  } finally { await s.close(); }
});
