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

async function stack({ scope = SCOPES.join(' '), mode = 'paused' } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), mode, { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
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



test('v2.9.39: with no Spotify session (shell entity), Recently Played, Albums and Artists show on the first Music open', { skip }, async () => {
  const s = await stack({ mode: 'shell' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => [...document.querySelectorAll('.au-res .lh')].length >= 4, null, { timeout: 8000 });
    const heads = await page.$$eval('.au-res .lh', (h) => h.map((x) => x.textContent));
    assert.deepEqual(heads.slice(0, 4), ['Your Playlists', 'Recently Played', 'Albums', 'Artists']);
    const counts = await page.$$eval('.au-res .au-grp', (g) => g.map((x) => x.querySelectorAll('[data-item]').length));
    assert.ok(counts.slice(0, 4).every((n) => n > 0), JSON.stringify(counts));
    assert.equal(s.mock.calls.filter((c) => /play|select_source/.test(c.service || '')).length, 0, 'nothing played');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('v2.9.39: a song menu is Play (the room popup), Go to Album always, Go to Playlist from a playlist; no Play To; the bar is thicker', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const h = await page.$eval('[data-np]', (e) => e.getBoundingClientRect().height);
    assert.ok(h >= 100 && h <= 116, `bar ${h}`);
    await page.fill('[data-search]', 'Midnight');
    await page.waitForSelector('.au-res .sr:has([data-kind="track"]) [data-item]');
    await sleep(500);
    await page.click('.au-res .sr:has([data-kind="track"]) [data-item]');
    await page.waitForSelector('[data-am] [data-act]');
    let acts = await page.$$eval('[data-am] [data-act]', (b) => b.map((x) => [x.dataset.act, x.textContent.trim()]));
    assert.deepEqual(acts.slice(0, 2), [['playto', 'Play'], ['album', 'Go to Album']]);
    assert.equal(acts.some((a) => a[1] === 'Play To'), false);
    assert.equal(acts.some((a) => a[0] === 'playlist'), false, 'no playlist outside one');
    await page.click('[data-am] [data-act="playto"]');
    await page.waitForSelector('[data-pt] [data-pt-room]');
    assert.equal(s.sp.behave.plays.length, 0, 'Play opens the rooms; nothing plays yet');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    await page.click('.au-res .sr:has([data-kind="track"]) [data-item]');
    await page.waitForSelector('[data-am] [data-act="album"]');
    await page.click('[data-am] [data-act="album"]');
    await page.waitForFunction(() => { const h = document.querySelector('[data-dt-head]'); return h && !h.hidden; }, null, { timeout: 6000 });
    await page.click('[data-back]');
    await page.waitForSelector('[data-dt-head]', { state: 'hidden' });
    await page.waitForSelector('[data-clear]:not([hidden])');
    await page.click('[data-clear]');
    await page.waitForSelector('.au-res [data-item][data-kind="playlist"]');
    await sleep(400);
    await page.click('.au-res [data-item][data-kind="playlist"]');
    await page.waitForSelector('.au-detail [data-item][data-kind="track"]', { timeout: 6000 });
    await sleep(300);
    await page.click('.au-detail [data-item][data-kind="track"]');
    await page.waitForSelector('[data-am] [data-act]');
    acts = await page.$$eval('[data-am] [data-act]', (b) => b.map((x) => x.dataset.act));
    assert.deepEqual(acts.slice(0, 3), ['playto', 'album', 'playlist']);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
