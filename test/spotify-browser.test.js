'use strict';
// Spotify in the Music popup, in a real browser at 1280x800: the idle shell shows nothing of it; the library shows
// only with BROWSE_MEDIA and plays on the speaker tapped through the Connect transfer; the mini player prefers Spotify with each
// control only when its bit is advertised. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { openPill } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const SPOT = 'media_player.family_room_bosley_spotify';
const LIVING = 'media_player.family_room_echo';
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const pill = '[data-pill="audio"]';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(mode) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), mode), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(url) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = []; const posts = []; const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409/.test(m.text()) && !(/status of 404/.test(m.text()) && /\/api\/media\//.test(m.location().url || ''))) errors.push(m.text()); });
  page.on('request', (r) => { if (/\/api\/spotify\//.test(r.url())) requests.push(new URL(r.url()).pathname); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts, requests };
}

async function openAudio(page) {
  // Now Playing comes up on its own when something is playing; let it, then close it.
  if (await page.evaluate(() => import('/js/store.js').then((m) => Object.values(m.store.entities).some((e) => e.domain === 'media_player' && e.state === 'playing')))) await page.waitForSelector('#npo.in', { timeout: 3000 }).catch(() => {});
  if (await page.$('#npo:not([hidden])')) {
    await page.mouse.click(30, 30);
    await page.waitForSelector('#npo', { state: 'hidden' });
  }
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  await sleep(350);
}
const visible = (page, sel) => page.$eval(sel, (e) => !e.hidden && e.getClientRects().length > 0).catch(() => false);
const calls = (mock) => mock.calls.map((c) => `${c.domain}.${c.service}${c.data.source ? `:${c.data.source}` : ''}${c.data.text_command ? `:${c.data.text_command}` : ''}`);
const tapMore = async (page, row) => {
  const sel = `${row} [data-more]`;
  if (await page.$(sel)) { await page.click(sel); return; }
  await page.click(`${row} [data-item]`);
  await page.click('[data-am] [data-act="playto"]');
};
const playTo = async (page, row, room) => {
  await tapMore(page, row);
  await page.waitForSelector('[data-pt] [data-pt-room]');
  await page.click(`[data-pt-room="${room}"]`);
  await page.waitForFunction(() => !document.querySelector('[data-pt]'));
};
const wait = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(40); } throw new Error('timed out'); };

test('an idle shell with no Web API configured keeps the search field and chips, shows no results and no mention of Spotify, and makes no Spotify request', { skip }, async () => {
  const s = await stack('shell');
  try {
    const { ctx, page, errors, posts, requests } = await open(s.url);
    await openAudio(page);
    assert.equal(await visible(page, '.au-sbox'), true);
    assert.equal(await visible(page, '[data-tabs]'), true);
    assert.equal(await visible(page, '[data-res]'), false);
    assert.equal(await page.$$eval('[data-item]', (b) => b.length), 0);
    assert.equal(await visible(page, '[data-np]'), false, 'the Now Playing panel stays out of the way while nothing plays');
    assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => /spotify/i.test(e.textContent) && e.children.length === 0 && e.getClientRects().length > 0).length), 0, 'no visible mention of Spotify');
    await sleep(300);
    assert.deepEqual(posts, []);
    assert.deepEqual(requests.filter((r) => r !== '/api/spotify/web' && r !== '/api/spotify/library'), [], 'no Spotify request from the browser beyond the sign-in status check and the library lookup');
    assert.deepEqual(s.mock.browseCalls, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the library shows only with BROWSE_MEDIA, lists the playlists first, and plays a row on the speaker tapped after the transfer to that room', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors, posts } = await open(s.url);
    await openAudio(page);
    await page.waitForSelector('[data-item]');
    assert.deepEqual(await page.$$eval('[data-item] b', (t) => t.slice(0, 3).map((x) => x.textContent)), ['Morning Run', 'Dinner Party', 'Rainy Day']);
    assert.equal(await page.$eval('[data-tab].on', (b) => b.textContent), 'All');
    await wait(() => page.$$eval('.sr-main img', (im) => im.length > 0 && im.every((i) => i.complete && i.naturalWidth > 0)));
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const sheet = r('.sheet'); const mini = r('[data-np]'); const search = r('.au-sbox'); const tabs = r('[data-tabs]'); const sc = r('.au-scroll');
      return { order: [search.bottom <= tabs.top, tabs.bottom <= sc.top, mini.top >= sc.bottom - 1], inside: sheet.bottom <= 800 && sheet.top >= 0, scroll: getComputedStyle(document.querySelector('.au-scroll')).overflowY };
    });
    assert.deepEqual(g.order, [true, true, true], 'search, chips and results above the player bar');
    assert.equal(g.inside, true);
    assert.equal(g.scroll, 'auto');
    assert.equal(await page.$$eval('[data-item]', (b) => b.every((x) => !x.disabled)), true);

    s.mock.calls.length = 0;
    await page.click('.au-res .sr:nth-child(2) .sr-main');
    await page.waitForSelector('[data-dt-head]:not([hidden])');
    await sleep(300);
    assert.deepEqual(calls(s.mock), [], 'a tap on a row only opens its view');
    assert.deepEqual(posts, []);
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    await page.click('[data-back]');
    await page.waitForSelector('[data-dt-head]', { state: 'hidden' });

    await playTo(page, '.au-res .sr:nth-child(3)', 'living_room');
    await wait(() => s.mock.calls.some((c) => c.service === 'play_media'));
    assert.deepEqual(calls(s.mock).filter((c) => !c.startsWith('alexa_devices')), ['media_player.select_source:Living Room Echo', 'media_player.play_media']);
    assert.deepEqual(calls(s.mock).filter((c) => c.startsWith('alexa_devices')), [], 'no Alexa kick when the transfer and play_media went through');
    assert.deepEqual(s.mock.calls.find((c) => c.service === 'play_media').data, { entity_id: SPOT, media_content_id: 'spotify:playlist:list2', media_content_type: 'spotify://playlist' });
    assert.equal(posts.at(-1).action, 'spotify_play');
    assert.match(posts.at(-1).item, /^[0-9a-f]{12}$/);
    assert.deepEqual(Object.keys(posts.at(-1)).sort(), ['action', 'item', 'room']);
    assert.equal(posts.at(-1).room, 'living_room');

    s.mock.setState(SPOT, { attributes: { supported_features: ALL & ~512 } });
    await sleep(400);
    assert.equal(await page.$$eval('.mb', (b) => b.length > 0 && b.every((x) => !x.disabled)), true, 'without PLAY_MEDIA a row still starts through the Echo by name');
    s.mock.setState(SPOT, { attributes: { supported_features: ALL & ~131072 } });
    await page.waitForFunction(() => document.querySelectorAll('[data-item]').length === 0);
    assert.equal(await visible(page, '[data-tabs]'), true, 'the shell stays');
    assert.equal(await visible(page, '[data-res]'), false, 'no row without the bit');
    s.mock.setState(SPOT, { attributes: { supported_features: ALL } });
    await page.waitForFunction(() => document.querySelectorAll('[data-item]').length > 10);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the mini player prefers Spotify when it is playing or paused, with each control only when its bit is advertised, and keeps its elements', { skip }, async () => {
  const s = await stack('playing');
  try {
    s.mock.setState(LIVING, { state: 'playing', attributes: { media_title: 'Genesis', media_artist: 'Grimes', supported_features: 5644 | 16384 | 1 | 32 } });
    const { ctx, page, errors, posts } = await open(s.url);
    await openAudio(page);
    assert.equal(await page.$eval('.mn-t', (e) => e.textContent), 'Midnight City', 'Spotify wins over the Echo');
    assert.equal(await page.$eval('.mn-by', (e) => e.textContent.startsWith('M83')), true);
    for (const sel of ['[data-np-prev]', '[data-np-pp]', '[data-np-next]']) assert.equal(await page.$eval(sel, (b) => b.hidden), false, sel);
    await wait(() => page.$$eval('.au-np .art img.show', (i) => i.length === 1));
    assert.match(await page.$eval('.au-np .art img.show', (i) => i.getAttribute('src')), /^\/api\/media\/media_player\.family_room_bosley_spotify\?v=/);
    assert.equal(await page.$('[data-vol][aria-label*="Spotify"]'), null, 'no Spotify volume slider in the popup');

    await page.evaluate(() => {
      window.__keep = [...document.querySelectorAll('[data-np], .au-np .art, .au-np .art img, .mn-t, [data-np-pp]')];
      window.__muts = 0;
      new MutationObserver((l) => { window.__muts += l.filter((m) => m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1)).length; }).observe(document.querySelector('[data-np]'), { childList: true, subtree: true });
    });
    s.mock.calls.length = 0;
    await page.$eval('[data-np-next]', (b) => b.click());
    await wait(() => s.mock.calls.some((c) => c.service === 'media_next_track'));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Genesis');
    await wait(() => page.$$eval('.au-np .art img.show', (i) => i.length === 1 && /v=/.test(i[0].getAttribute('src'))));
    await page.$eval('[data-np-prev]', (b) => b.click());
    await wait(() => s.mock.calls.some((c) => c.service === 'media_previous_track' || c.service === 'media_seek'));
    assert.deepEqual(s.mock.calls.map((c) => c.data.entity_id), [SPOT, SPOT]);
    assert.deepEqual(posts.filter((p) => p.action === 'transport'), [{ action: 'transport', entity: SPOT, command: 'next' }, { action: 'transport', entity: SPOT, command: 'previous' }]);
    assert.equal(await page.evaluate(() => window.__keep.every((n) => n.isConnected) && window.__muts === 0), true, 'no element replaced across track changes');

    await page.$eval('[data-np-pp]', (b) => b.click());
    await wait(() => s.mock.states.get(SPOT).state === 'paused');
    await page.waitForFunction(() => document.querySelector('[data-np-pp]').dataset.m === 'play');
    assert.equal(await page.$eval('[data-np]', (e) => e.classList.contains('idle')), false, 'paused still shows the track');
    assert.equal(posts.at(-1).command, 'pause');

    s.mock.setState(SPOT, { attributes: { supported_features: ALL & ~(32 | 16) } });
    await page.waitForFunction(() => document.querySelector('[data-np-next]').hidden && !document.querySelector('[data-np-prev]').hidden);
    s.mock.setState(SPOT, { attributes: { supported_features: ALL & ~(16384 | 1) } });
    await page.waitForFunction(() => document.querySelector('[data-np-pp]').hidden);
    s.mock.setState(SPOT, { attributes: { supported_features: ALL } });
    await page.waitForFunction(() => !document.querySelector('[data-np-pp]').hidden && !document.querySelector('[data-np-next]').hidden);

    s.mock.setState(LIVING, { state: 'playing', attributes: { media_title: 'Genesis', media_artist: 'Grimes', supported_features: 5644 | 16384 | 1 | 32 } });
    s.mock.setState(SPOT, { state: 'idle', attributes: { media_title: undefined, media_artist: undefined, media_album_name: undefined, entity_picture: undefined } });
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Genesis');
    assert.equal(await page.$eval('[data-np-prev]', (b) => b.hidden), false, 'previous is always offered');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
