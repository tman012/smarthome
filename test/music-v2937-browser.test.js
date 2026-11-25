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


test('v2.9.37: Music is full screen; bare song bar opens Now Playing; room volume/Stop live there; song taps open centered menus without dots', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const g = await page.evaluate(() => {
      const sh = document.querySelector('.sheet.audio'), p = document.querySelector('[data-np]');
      const r = sh.getBoundingClientRect();
      return { full: r.x === 0 && r.y === 0 && r.width === 1280 && r.height === 800 && getComputedStyle(sh).borderRadius === '0px', slim: p.getBoundingClientRect().height >= 100 && p.getBoundingClientRect().height <= 116, bare: ['.mn-room', '.mn-vol'].every(q => document.querySelector(q).getClientRects().length === 0) };
    });
    assert.deepEqual(g, { full: true, slim: true, bare: true });
    await page.click('[data-np-art]');
    await page.waitForSelector('#npo.in');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.equal(await page.$('[data-npo-close]'), null);
    await page.click('[data-npo-rooms]');
    await page.waitForSelector('.npo-panel [data-pt]');
    assert.ok(await page.$('[data-pt] [data-npo-stop]'));
    assert.ok(await page.$('[data-pt] [data-vol]'));
    await page.locator('[data-pt]').click({ position: { x: 5, y: 5 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.ok(await page.$('#npo.in'), 'closing the picker does not minimize Now Playing');
    await page.mouse.click(30, 30);
    await page.waitForSelector('#npo', { state: 'hidden' });
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio');
    await page.fill('[data-search]', 'Midnight');
    await page.waitForSelector('.au-res .sr:has([data-kind="track"]) [data-item]');
    await sleep(500);
    assert.equal(await page.$('.au-res .sr:has([data-kind="track"]) [data-more]'), null);
    await page.click('.au-res .sr:has([data-kind="track"]) [data-item]');
    await page.waitForSelector('[data-am] [data-act="playto"]');
    await sleep(400);
    const acts = await page.$$eval('[data-am] [data-act]', bs => bs.map(b=>b.dataset.act));
    assert.deepEqual(acts.slice(0, 2), ['playto', 'album'], 'v2.9.39: one Play (the room popup), then Go to Album');
    assert.ok(acts.includes('add'));
    const c = await page.$eval('[data-am] .pt-card', e => e.getBoundingClientRect().toJSON());
    assert.ok(Math.abs(c.x + c.width / 2 - 640) <= 2 && Math.abs(c.y + c.height / 2 - 400) <= 2, 'centered');
    await page.locator('[data-am]').click({ position: { x: 5, y: 5 } });
    await page.waitForFunction(() => !document.querySelector('[data-am]'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
