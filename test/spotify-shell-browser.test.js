'use strict';
// The live idle shell: media_player.family_room_bosley_spotify is idle with supported_features 2048, no source and no title, and
// the Spotify Web API is configured but not signed in. Connect Spotify, the search field, the chips and the results area must
// all show (sign-in and catalog search are pure Web API), and nothing may need the entity. Skipped without playwright-core or Chrome.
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
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
const SHOTS = process.env.SHOT_DIR || '';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ web = 'configured', configured = true, noScope = false } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), 'shell'), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  sp.behave.noPlaylistScope = noScope;
  webDevices(sp, mock, { echo: true });
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shell-')), 'spotify.json');
  if (web === 'connected') fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    ...(configured ? { spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl } } : {}),
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, sp, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

async function open(s, { viewport = TABLET, night = false } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  if (night) await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  await sleep(700);
  return { ctx, page, errors };
}

const shown = (page, sel) => page.$eval(sel, (e) => !e.hidden && e.getClientRects().length > 0).catch(() => false);

test('the entity is exactly the live shell: idle, supported_features 2048, no source, no title', { skip }, async () => {
  const s = await stack();
  try {
    const st = s.mock.states.get(SPOT);
    assert.equal(st.state, 'idle');
    assert.equal(st.attributes.supported_features, 2048);
    assert.equal(st.attributes.source, undefined);
    assert.equal(st.attributes.media_title, undefined);
    assert.equal(st.attributes.source_list, undefined);
  } finally { await s.close(); }
});

test('configured but not signed in, entity idle with 2048: Connect Spotify, the search field and the chips show; the results area holds the Connect row', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await shown(page, '[data-connect]'), true, 'Connect Spotify is visible');
    assert.equal(await page.$eval('[data-connect]', (b) => b.textContent), 'Connect Spotify');
    assert.equal(await shown(page, '.au-sbox'), true);
    assert.equal(await shown(page, '[data-search]'), true, 'the search field shows next to Connect');
    assert.equal(await shown(page, '[data-tabs]'), true, 'the chips show');
    assert.deepEqual(await page.$$eval('[data-tab]', (b) => b.map((x) => x.textContent)), ['All', 'Songs', 'Playlists', 'Artists', 'Albums', 'Podcasts']);
    assert.equal(await page.$eval('[data-tab].on', (b) => b.textContent), 'All');
    assert.equal(await shown(page, '[data-res]'), true);
    assert.equal(await page.$$eval('[data-res] .sr', (r) => r.length), 1, 'the Connect row only');
    assert.equal(await shown(page, '[data-np]'), false, 'the Now Playing panel stays out of the way while nothing plays');
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const sb = r('[data-search]'); const c = r('[data-connect]');
      return { sameRow: Math.abs((sb.top + sb.bottom) / 2 - (c.top + c.bottom) / 2) <= 2, h: [sb.height, c.height], inside: r('.sheet').bottom <= 800 };
    });
    assert.equal(g.sameRow, true);
    assert.ok(g.h.every((h) => h >= 56), `touch targets ${g.h}`);
    assert.equal(g.inside, true);
    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, 'tablet-1280x800-audio-spotify-idle-connect.png') });
      await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
      await sleep(250);
      await page.screenshot({ path: path.join(SHOTS, 'tablet-1280x800-night-audio-spotify-idle-connect.png') });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('typing in that state renders the results area: the library filter says there is nothing, no entity needed', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.fill('[data-search]', 'midnight');
    await page.waitForFunction(() => { const e = document.querySelector('[data-empty]'); return e && !e.hidden; }, null, { timeout: 5000 });
    assert.equal(await page.$eval('[data-empty]', (e) => e.textContent), 'No results');
    assert.equal(await shown(page, '[data-connect]'), true, 'Connect stays');
    await page.fill('[data-search]', '');
    await page.waitForFunction(() => { const e = document.querySelector('[data-empty]'); return e && e.hidden; });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('signed in with the same idle entity: catalog search runs and its results render; Reconnect shows until edit scopes are granted', { skip }, async () => {
  const s = await stack({ web: 'connected' });
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await shown(page, '[data-connect]'), true, 'Reconnect shows while edit scopes are missing');
    assert.equal(await page.$eval('[data-connect]', (b) => b.textContent), 'Reconnect Spotify');
    assert.equal(await shown(page, '[data-search]'), true);
    assert.equal(await shown(page, '[data-tabs]'), true);
    await page.fill('[data-search]', 'midnight');
    await page.waitForSelector('.au-res:not([hidden]) [data-item]', { timeout: 5000 });
    assert.ok((await page.$$eval('.au-res [data-item]', (t) => t.length)) > 0, 'catalog results render');
    assert.equal(await page.$$eval('.top', (t) => t.length), 1, 'with a Top Result');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Connect shows the same way at 390x844, and with the Web API not configured the shell stays without Connect', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, { viewport: PHONE });
    assert.equal(await shown(page, '[data-connect]'), true);
    assert.equal(await shown(page, '[data-search]'), true);
    assert.equal(await shown(page, '[data-tabs]'), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll');
    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, 'phone-390x844-audio-spotify-idle-connect.png') });
      await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
      await sleep(250);
      await page.screenshot({ path: path.join(SHOTS, 'phone-390x844-night-audio-spotify-idle-connect.png') });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
  const off = await stack({ configured: false });
  try {
    const { ctx, page } = await open(off);
    assert.equal(await shown(page, '[data-connect]'), false);
    assert.equal(await shown(page, '.au-sbox'), true);
    assert.equal(await shown(page, '[data-tabs]'), true);
    assert.equal(await shown(page, '[data-res]'), false);
    await ctx.close();
  } finally { await off.close(); }
});

test('idle entity, signed in: the idle popup shows his playlists as an art rail; no volume bars; a tap on ⋯ then a speaker plays that playlist on that Echo by its exact URI', { skip }, async () => {
  const s = await stack({ web: 'connected' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('.au-res .sr-main[data-kind="playlist"]', { timeout: 5000 });
    assert.deepEqual(await page.$$eval('.au-res .sr-main b', (t) => t.slice(0, 3).map((x) => x.textContent)), ['Morning Run', 'Night Focus', 'Sam Midnight Followed']);
    assert.deepEqual(await page.$$eval('[data-tab]', (b) => b.map((x) => x.textContent)), ['All', 'Songs', 'Playlists', 'Artists', 'Albums', 'Podcasts']);
    assert.equal(await page.$('.sheet [data-vols], .sheet [data-room], .sheet [data-go], .sheet .lr, .sheet [data-tab="volume"]'), null, 'never the old volume view');
    assert.equal(await shown(page, '[data-np]'), false);
    assert.equal(await page.$$eval('.au-res .ly-rail .sr', (r) => r.length > 0 && r.every((x) => Math.round(x.getBoundingClientRect().width) === Math.round(r[0].getBoundingClientRect().width))), true, 'one rail of equal art tiles');
    assert.equal(await page.$$eval('.mb', (r) => r.length > 0 && r.every((b) => !b.disabled)), true, 'playable: Echos are live');
    await page.waitForFunction(() => [...document.querySelectorAll('.sr .ar img')].every((i) => i.complete && i.naturalWidth > 0));
    s.mock.calls.length = 0;
    await page.click('.au-res .sr:first-child .mb');
    await page.waitForSelector('[data-pt-list] [data-pt-room]');
    await page.click('[data-pt-room="living_room"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt-list]'));
    assert.deepEqual(s.mock.calls.filter((c) => c.domain === 'alexa_devices'), [], 'a listed Echo needs no Alexa');
    assert.match(s.sp.calls.find((c) => c.kind === 'play').body.context_uri, /^spotify:playlist:/);
    assert.equal(await page.$eval('.mn-room span:last-child', (e) => e.textContent), 'Living Room');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('signed in with a token that lacks the playlist scope and nothing browsable: a Connect row styled as a C row, and it starts the sign-in with the scope', { skip }, async () => {
  const s = await stack({ web: 'connected', noScope: true });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('.au-res .sr-connect', { timeout: 5000 });
    assert.equal(await page.$eval('.sr-connect b', (b) => b.textContent), 'Connect Spotify');
    assert.equal(await page.$eval('.sr-connect', (r) => Math.round(r.getBoundingClientRect().height)), 76);
    assert.equal(await page.$eval('.sr-connect .sr-main', (b) => b.getBoundingClientRect().width > 300), true);
    assert.equal(await shown(page, '[data-connect]'), true, 'Reconnect also shows while edit scopes are missing');
    assert.equal(await page.$eval('[data-connect]', (b) => b.textContent), 'Reconnect Spotify');
    assert.equal(await page.$('.sheet [data-vols], .sheet .lr'), null);
    await page.click('[data-tab="artist"]');
    await sleep(200);
    assert.equal(await page.$('.sr-connect'), null, 'only where playlists would be');
    await page.click('[data-tab="all"]');
    await page.waitForSelector('.sr-connect');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'tablet-1280x800-audio-connect-row.png') });
    let asked = '';
    await page.route((u) => u.href.startsWith(s.sp.accountsUrl), (r) => { asked = r.request().url(); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>ok</p>' }); });
    await page.click('.sr-connect .sr-main', { noWaitAfter: true });
    const t0 = Date.now();
    while (!asked && Date.now() - t0 < 8000) await sleep(40);
    const q = new URL(asked).searchParams;
    assert.equal(q.get('scope'), require('../lib/spotify-web').SCOPES.join(' '));
    assert.equal(q.get('show_dialog'), 'true');
    await ctx.close();
    assert.deepEqual(errors.filter((e) => !/Failed to load|net::|ERR_/.test(e)), []);
  } finally { await s.close(); }
});

test('not signed in, entity idle: the Connect row sits in the results and the header control shows too', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await page.waitForSelector('.au-res .sr-connect', { timeout: 5000 });
    assert.equal(await shown(page, '[data-connect]'), true);
    await ctx.close();
  } finally { await s.close(); }
});
