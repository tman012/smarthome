'use strict';
// Music library editing and the batch artwork fade, in a real browser with a mocked Spotify that has the write scopes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices, openPill } = require('./helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');
const { SCOPES } = require('../lib/spotify-web');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TABLET = { width: 1280, height: 800 };
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ scope = SCOPES.join(' ') } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  sp.behave.scope = scope;
  webDevices(sp, mock, {});
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meb-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope }), { mode: 0o600 });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, sp, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio [data-item]', { timeout: 8000 });
  await page.waitForSelector('.sheet.audio .au-res.au-in', { timeout: 4000 }).catch(() => {});
  await sleep(350);
  return { ctx, page, errors };
}

test('music home fades in as a set: no skeletons, rows visible together, and a reopen is instant', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const first = await page.evaluate(() => {
      const res = document.querySelector('.au-res');
      const imgs = [...res.querySelectorAll('img')];
      return {
        opacity: getComputedStyle(res).opacity,
        inn: res.classList.contains('au-in'),
        wait: res.classList.contains('au-wait'),
        rows: document.querySelectorAll('.au-res [data-item]').length,
        skeleton: !!document.querySelector('.skel, .skeleton, [data-skel]'),
        readyImgs: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
        imgs: imgs.length,
      };
    });
    assert.equal(first.skeleton, false, 'no skeletons');
    assert.equal(first.inn, true);
    assert.equal(first.wait, false);
    assert.equal(first.opacity, '1');
    assert.ok(first.rows >= 2, 'playlists and recents are together');

    await page.click('[data-close]');
    await page.waitForSelector('.sheet.audio', { state: 'detached' });
    const t0 = Date.now();
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio [data-item]');
    const ms = Date.now() - t0;
    const reopen = await page.evaluate(() => {
      const res = document.querySelector('.au-res');
      return { opacity: getComputedStyle(res).opacity, inn: res.classList.contains('au-in'), rows: document.querySelectorAll('.au-res [data-item]').length };
    });
    assert.equal(reopen.inn, true);
    assert.equal(reopen.opacity, '1');
    assert.ok(reopen.rows >= 2);
    assert.ok(ms < 1500, `reopen showed rows promptly (${ms}ms)`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a track ⋯ offers Add to Playlist and Liked Songs; a user playlist offers rename and delete; confirms are centered', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.ok(await page.$('[data-lib-act="new-playlist"]'), 'New Playlist sits on the Playlists heading');

    await page.fill('[data-search]', 'Midnight');
    await page.waitForSelector('.au-res .sr:has([data-kind="track"]) [data-item]', { timeout: 6000 });
    await sleep(300);
    await page.click('.au-res .sr:has([data-kind="track"]) [data-item]');
    await page.waitForSelector('[data-am] [data-act]');
    const trackActs = await page.$$eval('[data-am] [data-act]', (b) => b.map((x) => [x.dataset.act, x.textContent.trim()]));
    assert.ok(trackActs.some((a) => a[0] === 'playto' && a[1] === 'Play'));
    assert.ok(trackActs.some((a) => a[0] === 'add' && a[1] === 'Add to Playlist'));
    assert.ok(trackActs.some((a) => a[1] === 'Save to Liked Songs' || a[1] === 'Remove from Liked Songs'));

    await page.click('[data-am] [data-act="add"]');
    await page.waitForSelector('[data-am] [data-act="new"]');
    assert.equal(await page.$eval('[data-am] .ph', (e) => e.textContent), 'Add to Playlist');
    const addCentered = await page.evaluate(() => {
      const layer = document.querySelector('[data-am]');
      const card = layer.querySelector('.am-card');
      const s = document.querySelector('.sheet.audio').getBoundingClientRect();
      const c = card.getBoundingClientRect();
      return { mid: Math.abs((c.left + c.right) / 2 - (s.left + s.right) / 2) < 8, center: layer.classList.contains('center') };
    });
    assert.equal(addCentered.center, true);
    assert.equal(addCentered.mid, true);
    await page.evaluate(() => document.querySelector('[data-am]').click());
    await page.waitForSelector('[data-am]', { state: 'detached' });

    await page.click('[data-clear]');
    await page.waitForSelector('.au-res [data-item][data-kind="playlist"]', { timeout: 6000 });
    await sleep(200);
    const owned = await page.$('.au-res [data-item][data-kind="playlist"][data-owned]');
    if (owned) await owned.click();
    else await page.click('.au-res [data-item][data-kind="playlist"][aria-label="Morning Run"], .au-res [data-item][data-kind="playlist"][aria-label="Night Focus"]');
    await page.waitForSelector('.dt-head:not([hidden]) [data-dt-more]', { timeout: 6000 });
    await page.click('[data-dt-more]');
    await page.waitForSelector('[data-am] [data-act="delete"]');
    const plActs = await page.$$eval('[data-am] [data-act]', (b) => b.map((x) => [x.dataset.act, x.textContent.trim()]));
    assert.ok(plActs.some((a) => a[0] === 'rename' && a[1] === 'Rename Playlist'));
    assert.ok(plActs.some((a) => a[0] === 'delete' && a[1] === 'Delete Playlist'));
    await page.click('[data-am] [data-act="delete"]');
    await page.waitForSelector('[data-am] [data-am-ok]');
    assert.equal(await page.$eval('[data-am] .ph', (e) => e.textContent), 'Delete Playlist?');
    const confirm = await page.evaluate(() => {
      const layer = document.querySelector('[data-am]');
      const card = layer.querySelector('.am-card');
      const s = document.querySelector('.sheet.audio').getBoundingClientRect();
      const c = card.getBoundingClientRect();
      return { midX: Math.abs((c.left + c.right) / 2 - (s.left + s.right) / 2) < 8, midY: Math.abs((c.top + c.bottom) / 2 - (s.top + s.bottom) / 2) < 40, helper: [...layer.querySelectorAll('*')].some((e) => e.children.length === 0 && /tap|select|choose|swipe|try/i.test(e.textContent)) };
    });
    assert.equal(confirm.midX, true);
    assert.equal(confirm.helper, false);
    await page.evaluate(() => document.querySelector('[data-am]').click());
    await page.waitForSelector('[data-am] [data-am-ok]', { state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Music shows Reconnect Spotify only when the token is missing edit scopes', { skip }, async () => {
  const old = 'playlist-read-private playlist-read-collaborative user-read-currently-playing user-read-playback-state user-modify-playback-state';
  const s = await stack({ scope: old });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('.sheet.audio [data-connect]:not([hidden])');
    assert.equal(await page.$eval('[data-connect]', (b) => b.textContent.trim()), 'Reconnect Spotify');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }

  const s2 = await stack();
  try {
    const { ctx, page, errors } = await open(s2);
    assert.equal(await page.$eval('[data-connect]', (b) => b.hidden), true, 'hidden when every edit scope is already granted');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s2.close(); }
});

test('Settings has a Reconnect Spotify row that starts the consent flow and returns to Media', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${s.url}/settings#media`);
    await page.waitForSelector('[data-spotify-reconnect]');
    assert.equal(await page.$eval('[data-spotify-reconnect]', (b) => b.textContent.trim()), 'Reconnect Spotify');
    assert.equal(await page.locator('h1').innerText(), 'Media');
    await Promise.all([
      page.waitForURL((u) => /spotify=connected/.test(u.href), { timeout: 8000 }),
      page.click('[data-spotify-reconnect]'),
    ]);
    assert.match(page.url(), /\/settings\?spotify=connected#media$/);
    assert.equal(await page.$eval('[data-spotify-reconnect]', (b) => b.textContent.trim()), 'Reconnect Spotify');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
