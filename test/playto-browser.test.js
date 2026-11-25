'use strict';
// Search and Play To: the speaker popover that opens beside a row's ⋯ or the Top Result's play button, and plays on the speaker
// tapped, in a real browser with a mocked Home Assistant and a mocked Spotify. Skipped without playwright-core or Chrome.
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
const { ROOMS } = require('../lib/audio');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices, openPill } = require('./helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENON = 'media_player.denon_avr_s760h';
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ web = 'connected', devices = SPOTIFY_DEVICES, mode = 'paused', webNames = null } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), mode, { devices }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  mock.setState('media_player.everywhere_2', { state: 'idle' });
  const sp = await startMockSpotify();
  webDevices(sp, mock, { names: webNames });
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pt-')), 'spotify.json');
  if (web === 'connected') fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, audioOptions: { webVerifyMs: 1500, identityMs: 300, deviceWaitMs: 300 },
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, sp, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

async function open(s, { viewport = TABLET, night = false, storage = {} } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  await ctx.addInitScript((st) => { for (const [k, v] of Object.entries(st)) if (localStorage.getItem(k) === null && !sessionStorage.getItem('seeded')) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }, storage);
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  if (night) await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio [data-item]');
  await sleep(350);
  return { ctx, page, errors, posts };
}

const search = async (page, q) => { await page.fill('[data-search]', q); await page.waitForSelector('.au-res:not([hidden]) .sr-main, .au-res:not([hidden]) .top-main', { timeout: 5000 }); await sleep(250); };
const picker = (page) => page.$('[data-pt]');
const rows = (page) => page.$$eval('[data-pt-room]', (b) => b.map((x) => ({ id: x.dataset.ptRoom, label: x.querySelector('.pn').textContent.trim(), on: x.classList.contains('on'), checked: x.getAttribute('aria-checked') })));
const calls = (mock) => mock.calls.map((c) => (c.domain === 'alexa_devices' ? `text:${c.data.text_command}` : `${c.domain}.${c.service}${c.data.source ? `:${c.data.source}` : ''}${c.data.media_content_type ? `:${c.data.media_content_type}` : ''}`)).filter((c) => !/volume_set/.test(c));
const wait = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(40); } throw new Error('timed out'); };
const more = async (page) => { if (await page.$('.au-res [data-more]')) { await page.click('.au-res [data-more]'); return; } await page.click('.au-res [data-item][data-kind="track"]'); await page.click('[data-am] [data-act="playto"]'); };
const openPicker = async (page) => { await more(page); await page.waitForSelector('[data-pt] .pt-card'); await sleep(250); };

async function pickerGeometry(page) {
  return page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const card = r('.pt-card'); const sheet = r('.sheet');
    return { inSheet: card.left >= sheet.left - 0.5 && card.right <= sheet.right + 0.5 && card.top >= sheet.top - 0.5 && card.bottom <= sheet.bottom + 0.5, w: card.width, opts: [...document.querySelectorAll('[data-pt-room]')].map((b) => b.getBoundingClientRect().height), win: card.right <= window.innerWidth && card.bottom <= window.innerHeight && card.left >= 0 && card.top >= 0 };
  });
}

test('a result\'s ⋯ opens a centered Play To card with the speaker list, nothing checked when nothing was used, and nothing playing', { skip }, async () => {
  const s = await stack();
  try {
    for (const viewport of [TABLET, PHONE]) {
      const { ctx, page, errors, posts } = await open(s, { viewport });
      await search(page, 'midnight');
      assert.equal(await picker(page), null, 'nothing opens by itself');
      await openPicker(page);
      const g = await pickerGeometry(page);
      assert.ok(g.inSheet && g.win, `inside the popup ${JSON.stringify(g)}`);
      assert.ok(g.w <= 390.5 && g.w >= 240, `a compact card, not a sheet: ${g.w}`);
      assert.ok(g.opts.length >= 5 && g.opts.every((h) => h === 56), `56px options: ${g.opts}`);
      const mid = await page.evaluate(() => { const c = document.querySelector('.pt-card').getBoundingClientRect(); const sh = document.querySelector('.sheet').getBoundingClientRect(); return [Math.abs((c.left + c.right) / 2 - (sh.left + sh.right) / 2), Math.abs((c.top + c.bottom) / 2 - (sh.top + sh.bottom) / 2)]; });
      assert.ok(mid[0] <= 2 && mid[1] <= 2, `centered in the popup: ${mid}`);
      assert.equal(await page.$eval('.pt-card .ph', (b) => b.textContent), 'PLAY');
      const r = await rows(page);
      assert.deepEqual(r.map((x) => x.label), ['Everywhere', 'Living Room', 'Kitchen', 'Office', 'Basement', 'Family Room'].filter((l) => r.some((x) => x.label === l)));
      assert.ok(r.length >= 5 && r[0].id === 'everywhere');
      assert.deepEqual(r.filter((x) => x.on), [], 'no last-used speaker: nothing is checked, and never Everywhere');
      assert.deepEqual(r.map((x) => x.checked), r.map(() => 'false'));
      assert.equal(await page.$('[data-pt-go]'), null, 'no Play button: a tap on a speaker is the action');
      assert.deepEqual(await page.$$eval('.pt-card *', (n) => n.filter((x) => x.children.length === 0 && x.textContent.trim()).map((x) => x.textContent.trim()).filter((t) => t.length > 40)), [], 'no helper text');
      assert.deepEqual(posts, [], 'opening the picker plays nothing');
      assert.deepEqual(calls(s.mock), []);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally { await s.close(); }
});

test('the Top Result\'s play button opens the same picker; the album and playlist rows\' ⋯ open it without opening the inside', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts } = await open(s);
    await search(page, 'midnight');
    assert.equal(await page.$eval('.top .ptb', (b) => b.getBoundingClientRect().width), 48, 'a 48px play button');
    await page.click('.top .ptb');
    await page.waitForSelector('[data-pt]');
    assert.equal(await page.$('[data-dt-head]:not([hidden])'), null);
    await page.keyboard.press('Escape');
    await wait(async () => !(await picker(page)));
    await page.click('.sr:has([data-kind="album"]) [data-more]');
    await page.waitForSelector('[data-pt]');
    assert.equal(await page.$('[data-dt-head]:not([hidden])'), null, 'the inside did not open');
    assert.deepEqual(posts, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('tap outside or Escape closes the picker, the popup stays, and nothing plays; a second Escape closes the popup', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s, { storage: { 'sh.audio.last': 'kitchen' } });
    await search(page, 'night');
    await openPicker(page);
    const at = await page.$eval('.sheet', (e) => { const r = e.getBoundingClientRect(); return [r.left + 30, r.top + 30]; });
    await page.mouse.click(at[0], at[1]);
    await wait(async () => !(await picker(page)));
    assert.ok(await page.$('.sheet.audio'), 'tapping outside the card closes only the picker');

    await openPicker(page);
    await page.keyboard.press('Escape');
    await wait(async () => !(await picker(page)));
    assert.ok(await page.$('.sheet.audio'), 'Escape closes only the picker');
    await page.keyboard.press('Escape');
    await wait(async () => !(await page.$('.sheet.audio')));

    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio');
    await search(page, 'night');
    await openPicker(page);
    await page.click('.pt-card .ph');
    assert.ok(await picker(page), 'a tap inside the card does not close it');
    assert.deepEqual(posts, []);
    assert.deepEqual(calls(s.mock), []);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the picker opens on the last-used speaker, persisted; opening and closing play nothing; a tap on a speaker plays there once and closes', { skip }, async () => {
  const s = await stack();
  try {
    const first = await open(s);
    await search(first.page, 'midnight');
    await openPicker(first.page);
    await first.page.keyboard.press('Escape');
    await first.page.waitForFunction(() => !document.querySelector('[data-pt]'));
    await openPicker(first.page);
    await sleep(300);
    assert.deepEqual(first.posts, [], 'opening is not playing');
    assert.deepEqual(calls(s.mock), []);
    assert.equal(await first.page.evaluate(() => localStorage.getItem('sh.audio.last')), null, 'nothing is persisted until a start');
    await first.page.click('[data-pt-room="kitchen"]');
    await first.page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.equal(first.posts.length, 1);
    assert.deepEqual(Object.keys(first.posts[0]).sort(), ['action', 'item', 'room']);
    assert.equal(first.posts[0].action, 'spotify_play');
    assert.equal(first.posts[0].room, 'kitchen');
    assert.match(first.posts[0].item, /^[0-9a-f]{12}$/);
    assert.equal(await first.page.evaluate(() => localStorage.getItem('sh.audio.last')), 'kitchen');
    assert.deepEqual(first.errors, []);
    await first.ctx.close();

    for (const id of ['media_player.family_room_bosley_spotify', ...ROOMS.map((r) => r.entity)]) s.mock.setState(id, { state: id.includes('spotify') ? 'paused' : 'idle' });
    await sleep(200);
    const again = await open(s, { storage: { 'sh.audio.last': 'kitchen' } });
    await search(again.page, 'harbor');
    await openPicker(again.page);
    assert.deepEqual((await rows(again.page)).filter((x) => x.on).map((x) => x.id), ['kitchen'], 'defaults to the last-used speaker');
    assert.equal(await again.page.$eval('[data-pt-room="kitchen"] .ck', (e) => getComputedStyle(e).opacity !== '0' && e.getClientRects().length > 0), true, 'the check mark shows');
    await sleep(300);
    assert.deepEqual(again.posts, [], 'a remembered speaker still needs an explicit tap');
    await again.ctx.close();
  } finally { await s.close(); }
});

test('Everywhere is never preselected unless it was the last-used speaker, and a speaker that is gone is not selected', { skip }, async () => {
  const s = await stack();
  try {
    const a = await open(s, { storage: { 'sh.audio.room': 'everywhere' } });
    await search(a.page, 'night');
    await openPicker(a.page);
    assert.deepEqual((await rows(a.page)).filter((x) => x.on), [], 'the popup pill choice is not the last-used speaker');
    await a.ctx.close();

    const b = await open(s, { storage: { 'sh.audio.last': 'garage' } });
    await search(b.page, 'night');
    await openPicker(b.page);
    assert.deepEqual((await rows(b.page)).filter((x) => x.on), []);
    await b.ctx.close();

    const c = await open(s, { storage: { 'sh.audio.last': 'everywhere' } });
    await search(c.page, 'night');
    await openPicker(c.page);
    assert.deepEqual((await rows(c.page)).filter((x) => x.on).map((x) => x.id), ['everywhere'], 'preselected only because it was last used');
    assert.deepEqual(c.posts, []);
    await c.ctx.close();
  } finally { await s.close(); }
});

test('library rows open the same picker instead of playing', { skip }, async () => {
  const s = await stack({ web: 'off' });
  try {
    const { ctx, page, posts, errors } = await open(s, { storage: { 'sh.audio.last': 'living_room' } });
    await page.click('.au-res .sr-main[data-kind="playlist"]');
    await page.waitForSelector('[data-dt-head]:not([hidden])');
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    assert.deepEqual((await rows(page)).filter((x) => x.on).map((x) => x.id), ['living_room']);
    await sleep(300);
    assert.deepEqual(posts, []);
    assert.deepEqual(calls(s.mock), []);
    await page.keyboard.press('Escape');
    await wait(async () => !(await picker(page)));
    assert.deepEqual(posts, []);
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    await page.click('[data-pt-room="living_room"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.equal(posts.length, 1);
    assert.deepEqual([posts[0].action, posts[0].room], ['spotify_play', 'living_room']);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

async function playFromPicker(s, room, query = 'midnight') {
  const { ctx, page, posts, errors } = await open(s);
  s.mock.setState(DENON, { attributes: { source: 'Game' } });
  await sleep(150);
  s.mock.calls.length = 0;
  await search(page, query);
  await more(page);
  await page.waitForSelector('[data-pt]');
  await page.click(`[data-pt-room="${room}"]`);
  await page.waitForFunction(() => !document.querySelector('[data-pt]') || !!document.querySelector('[data-pt-room].bad'));
  await wait(() => s.sp.calls.some((c) => c.kind === 'play' || c.kind === 'transfer') || s.mock.calls.some((c) => c.domain === 'alexa_devices' && /^stop$/.test(c.data.text_command)));
  await sleep(250);
  const out = { sequence: calls(s.mock), puts: s.sp.calls.filter((c) => c.kind === 'play'), posts, errors, denon: s.mock.states.get(DENON).attributes.source };
  await ctx.close();
  return out;
}

test('routing per target: a listed Connect speaker gets one exact PUT play and nothing through Home Assistant; the Denon is left alone', { skip }, async () => {
  const s = await stack();
  try {
    const r = await playFromPicker(s, 'living_room');
    assert.deepEqual(r.sequence, []);
    assert.equal(r.puts.length, 1);
    assert.match(r.puts[0].body.uris ? r.puts[0].body.uris[0] : r.puts[0].body.context_uri, /^spotify:(track|album):/);
    assert.equal(r.denon, 'Game');
    assert.equal(r.posts[0].room, 'living_room');
    assert.deepEqual(r.errors, []);
  } finally { await s.close(); }
});

test('routing per target: the Family Room Echo Dot has the receiver put on CBL/SAT first, then the exact PUT play', { skip }, async () => {
  const s = await stack();
  try {
    const r = await playFromPicker(s, 'family_room');
    assert.deepEqual(r.sequence, ['media_player.select_source:CBL/SAT']);
    assert.equal(r.puts.length, 1);
    assert.equal(r.denon, 'CBL/SAT');
    assert.equal(r.posts[0].room, 'family_room');
    assert.equal(s.mock.calls.some((c) => c.service === 'turn_off'), false);
    assert.deepEqual(r.errors, []);
  } finally { await s.close(); }
});

test('routing per target: Everywhere with a listed Everywhere device is the exact start with the receiver first; unlisted, only the fixed "play Spotify" wakes it and the start fails fast with a stop', { skip }, async () => {
  const s = await stack();
  const t = await stack({ devices: ['Living Room Echo', 'Family room Echo Dot'], webNames: ['Living Room Echo', 'Family room Echo Dot'] });
  try {
    const a = await playFromPicker(s, 'everywhere');
    assert.deepEqual(a.sequence.filter((c) => !c.startsWith('text:')), ['media_player.select_source:CBL/SAT']);
    assert.equal(a.puts.length, 1);
    assert.equal(a.posts[0].room, 'everywhere');
    const b = await playFromPicker(t, 'everywhere');
    assert.deepEqual(b.sequence.filter((c) => c.startsWith('text:')), ['text:play Spotify', 'text:stop']);
    assert.equal(b.puts.length, 0);
    assert.doesNotMatch(b.sequence.join('\n'), /midnight|harbor|neon/i, 'no title in any command');
    assert.deepEqual(a.errors, []);
  } finally { await s.close(); await t.close(); }
});

test('catalog search is a Top Result and mixed rows with artwork and a kind line; without a sign-in it is the library filter and a single Connect control shows', { skip }, async () => {
  const on = await stack();
  const off = await stack({ web: 'off' });
  try {
    const a = await open(on);
    assert.equal(await a.page.$eval('[data-connect]:not([hidden])', (b) => b.textContent), 'Reconnect Spotify');
    await search(a.page, 'night');
    assert.equal(await a.page.$$eval('.top', (t) => t.length), 1);
    assert.ok((await a.page.$$eval('.au-res img', (i) => i.length)) >= 5);
    assert.ok(await a.page.$$eval('.au-res img', (i) => i.every((x) => x.getAttribute('src').startsWith('/api/spotify/thumb/'))));
    const kinds = await a.page.$$eval('.top em, .sr em', (e) => e.map((x) => x.textContent.split(' · ')[0]));
    for (const k of ['Song', 'Album', 'Artist', 'Playlist']) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
    assert.ok((await a.page.$$eval('.sr em', (e) => e.filter((x) => /^Song · .+/.test(x.textContent)).length)) >= 1, 'songs show their artist');
    assert.equal(await a.page.$$eval('.sr .ar.round', (t) => t.length) > 0 || (await a.page.$('.top .ar.round')) !== null, true, 'artists are round');
    await a.page.click('[data-tab="artist"]');
    await sleep(200);
    assert.ok((await a.page.$$eval('.au-res [data-item]', (t) => t.length)) >= 1 && await a.page.$$eval('.au-res [data-item]', (t) => t.every((x) => x.dataset.kind === 'artist')), 'a chip filters the results');
    assert.deepEqual(a.errors, []);
    await a.ctx.close();

    const b = await open(off);
    assert.equal(await b.page.$$eval('[data-connect]:not([hidden])', (x) => x.length), 1);
    assert.equal(await b.page.$eval('[data-connect]', (x) => x.textContent), 'Connect Spotify');
    assert.equal(await b.page.$$eval('.au-bar *', (n) => n.filter((x) => x.children.length === 0 && x.textContent.trim().length > 15).length), 0, 'no helper text');
    await b.page.fill('[data-search]', 'daily');
    await sleep(500);
    assert.equal(await b.page.$eval('[data-res]', (g) => g.hidden), false);
    assert.ok((await b.page.$$eval('.au-res .sr, .au-res .top', (t) => t.length)) > 0);
    await b.ctx.close();
  } finally { await on.close(); await off.close(); }
});

test('Connect goes through Spotify and back: signed in on return, the control gone, catalog search on', { skip }, async () => {
  const s = await stack({ web: 'off' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('[data-connect]');
    const t0 = Date.now();
    while (!s.sp.calls.some((c) => c.kind === 'token') && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 40));
    await page.waitForURL((u) => u.pathname === '/' && !u.search, { timeout: 8000 });
    await page.waitForSelector('#hv:not([hidden]) .tp');
    assert.equal((await page.evaluate(() => location.search)), '', 'the result is taken off the address');
    const tok = s.sp.calls.find((c) => c.kind === 'token');
    assert.equal(tok.body.grant_type, 'authorization_code');
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio .au-sbox');
    await page.waitForFunction(() => document.querySelector('[data-connect]').hidden);
    await search(page, 'midnight');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
