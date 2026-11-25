'use strict';
// Album, playlist and artist views inside the audio popup, a plain failed state when a start never plays, and the on-screen
// keyboard (dismissed by the right triggers, never covering the results). Real browser, mocked Home Assistant, mocked Spotify.
// Skipped without playwright-core or Chrome.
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.SHOT_DIR || '';
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ web = 'connected', spotifyPlays = true, verifyMs = 4000 } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, spotifyPlays, fixtures: withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  webDevices(sp, mock, { plays: spotifyPlays });
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dt-')), 'spotify.json');
  if (web === 'connected') fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), info: (m) => logs.push(m) };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log, audioOptions: { verifyMs, webVerifyMs: verifyMs, identityMs: 300, deviceWaitMs: 300 },
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, sp, app, logs, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

// A visual viewport the test can shrink, the way an on-screen keyboard does on iPad and phones.
const FAKE_VV = () => {
  const vv = new EventTarget();
  Object.assign(vv, { height: window.innerHeight, width: window.innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 });
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  window.__vv = (height, top = 0) => { vv.height = height; vv.offsetTop = top; vv.dispatchEvent(new Event('resize')); };
};

async function open(s, { viewport = TABLET, night = false, storage = {}, vv = false, openAudio = true } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  await ctx.addInitScript((st) => { for (const [k, v] of Object.entries(st)) if (localStorage.getItem(k) === null && !sessionStorage.getItem('seeded')) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }, storage);
  if (vv) await ctx.addInitScript(FAKE_VV);
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  if (night) await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
  if (openAudio) {
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio [data-item]');
    await sleep(350);
  }
  return { ctx, page, errors, posts };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const search = async (page, q) => { await page.fill('[data-search]', q); await page.waitForSelector('.au-res:not([hidden]) .sr-main, .au-res:not([hidden]) .top-main', { timeout: 5000 }); await sleep(250); };
const view = (page) => page.waitForSelector('[data-dt-head]:not([hidden])');
const shown = (page, sel) => page.$eval(sel, (e) => !e.hidden && e.getClientRects().length > 0).catch(() => false);
const rowsOf = (page) => page.$$eval('.dt-row', (r) => r.map((x) => ({ title: x.querySelector('b').textContent, sub: (x.querySelector('em') || {}).textContent || '', kind: x.querySelector('[data-item]').dataset.kind, off: x.querySelector('[data-item]').disabled })));
const head = (page) => page.evaluate(() => ({ title: document.querySelector('[data-dt-title]').textContent, sub: document.querySelector('[data-dt-sub]').hidden ? '' : document.querySelector('[data-dt-sub]').textContent, all: document.querySelector('[data-play-all]').textContent, back: !document.querySelector('[data-back]').hidden }));
const tile = (page, kind) => page.click(`.au-res [data-item][data-kind="${kind}"]`);
const tileEval = (page, kind) => page.$eval(`.au-res [data-item][data-kind="${kind}"]`, (b) => b.click());
const stateShots = async (page, prefix, viewport) => {
  const tag = viewport.width > 700 ? 'tablet-1280x800' : 'phone-390x844';
  await shot(page, `${tag}-${prefix}.png`);
  await page.evaluate(() => document.documentElement.setAttribute('data-mode', 'night'));
  await sleep(200);
  await shot(page, `${tag}-night-${prefix}.png`);
  await page.evaluate(() => document.documentElement.removeAttribute('data-mode'));
};

for (const viewport of [TABLET, PHONE]) {
  const tag = viewport.width > 700 ? '1280x800' : '390x844';

  test(`${tag}: an album opens its track list inside the popup with Back and Play All; nothing plays and Play To stays closed`, { skip }, async () => {
    const s = await stack();
    try {
      const { ctx, page, errors, posts } = await open(s, { viewport });
      await search(page, 'midnight');
      s.mock.calls.length = 0;
      await tile(page, 'album');
      await view(page);
      await sleep(300);
      assert.equal(await page.$('[data-pt]'), null, 'Play To did not open');
      assert.deepEqual(await head(page), { title: 'Midnight Atlas', sub: 'Album · Neon Harbor', all: 'Play', back: true });
      const rows = await rowsOf(page);
      assert.equal(rows.length, 7);
      assert.ok(rows.every((r) => r.title && r.sub && r.kind === 'track' && !r.off));
      // v2.9.13: an album's tracks are a clean numbered list: no art, a number and a length on every row
      assert.equal(await page.$$eval('.dt-row .ar', (a) => a.length), 0, 'no art in an album');
      assert.equal(await page.$$eval('.dt-row.trk', (rs) => rs.filter((r) => /^\d+$/.test(r.querySelector('.trn').textContent) && /^\d+:\d\d$/.test(r.querySelector('.trd').textContent)).length), 7, 'number and length on every row');
      assert.equal(await shown(page, '[data-search]'), true, 'the search field stays');
      assert.equal(await shown(page, '[data-tabs]'), false);
      assert.equal(await shown(page, '[data-res]'), false);
      const g = await page.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect();
        const h = r('[data-dt-head]'); const sc = r('.au-scroll'); const all = r('[data-play-all]'); const back = r('[data-back]'); const sheet = r('.sheet');
        return { headAboveList: h.bottom <= sc.top + 1, inside: sheet.bottom <= window.innerHeight && sheet.top >= 0, allH: all.height, backH: back.height, allTop: all.top >= h.top - 1, rowH: document.querySelector('.dt-row').getBoundingClientRect().height };
      });
      assert.equal(g.headAboveList, true, 'the Back and Play All header sits above the scrolling list');
      assert.equal(g.inside, true);
      assert.ok(g.allH >= 56 && g.backH >= 56 && g.rowH >= 64, JSON.stringify(g));
      assert.deepEqual(posts, []);
      assert.deepEqual(s.mock.calls, []);
      assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => /tap a|choose|select a|helper/i.test(e.textContent) && e.children.length === 0 && e.getClientRects().length > 0).length), 0, 'no helper text');
      await stateShots(page, 'audio-album', viewport);
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });

  test(`${tag}: a playlist opens its tracks; the null, local and episode entries the API sends are skipped`, { skip }, async () => {
    const s = await stack();
    try {
      const { ctx, page, errors } = await open(s, { viewport });
      await search(page, 'midnight road');
      await tile(page, 'playlist');
      await view(page);
      await page.waitForSelector('.dt-row');
      assert.equal((await head(page)).title, 'Midnight Road Trip');
      assert.equal((await rowsOf(page)).length, 9);
      await stateShots(page, 'audio-playlist', viewport);
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });

  test(`${tag}: an artist opens its albums (Spotify no longer serves top songs); an album inside it opens its own view and Back climbs out one level at a time`, { skip }, async () => {
    const s = await stack();
    try {
      const { ctx, page, errors } = await open(s, { viewport });
      await search(page, 'neon harbor');
      await tile(page, 'artist');
      await view(page);
      await page.waitForSelector('.dt-row');
      assert.equal((await head(page)).title, 'Neon Harbor');
      assert.deepEqual(await page.$$eval('[data-dt-body] h3', (h) => h.map((x) => x.textContent)), [], 'one group, no heading');
      assert.ok((await rowsOf(page)).length >= 1 && (await rowsOf(page)).every((r) => r.kind === 'album'), 'albums only, no track rows');
      assert.ok((await page.$$eval('[data-dt-body] [data-item][data-kind="album"]', (t) => t.length)) >= 1);
      assert.equal(await page.$eval('[data-dt-head]', (h) => h.classList.contains('artist')), true, 'round art for an artist');
      await stateShots(page, 'audio-artist', viewport);

      await page.click('[data-dt-body] [data-item][data-kind="album"]');
      await page.waitForFunction(() => document.querySelector('[data-dt-title]').textContent !== 'Neon Harbor');
      await page.waitForSelector('.dt-row');
      assert.equal((await rowsOf(page)).length, 7, 'the album');
      await page.click('[data-back]');
      await page.waitForFunction(() => document.querySelector('[data-dt-title]').textContent === 'Neon Harbor');
      assert.deepEqual(await page.$$eval('[data-dt-body] h3', (h) => h.map((x) => x.textContent)), []);
      await page.click('[data-back]');
      await page.waitForSelector('[data-dt-head]', { state: 'hidden' });
      assert.equal(await shown(page, '[data-res]'), true, 'back on the results');
      assert.equal(await page.$eval('[data-search]', (i) => i.value), 'neon harbor', 'the query is still there');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });
}

test('Back returns to the results exactly where they were scrolled', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { viewport: PHONE });
    await page.waitForFunction(() => document.querySelectorAll('.au-res .sr').length > 10);
    await page.evaluate(() => { document.querySelector('.au-scroll').scrollTop = 160; });
    await sleep(150);
    const before = await page.$eval('.au-scroll', (e) => e.scrollTop);
    assert.ok(before > 100);
    await page.$eval('.au-res [data-item][data-kind="playlist"]', (b) => b.click());
    await view(page);
    assert.equal(await page.$eval('.au-scroll', (e) => e.scrollTop), 0, 'the view starts at the top');
    await page.click('[data-back]');
    await page.waitForSelector('[data-dt-head]', { state: 'hidden' });
    await sleep(100);
    assert.equal(await page.$eval('.au-scroll', (e) => e.scrollTop), before);
    await ctx.close();
  } finally { await s.close(); }
});

test('a track tap opens Play To with the last-used speaker checked; nothing plays until a speaker is tapped, then that track plays in its album', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts, errors } = await open(s, { storage: { 'sh.audio.last': 'kitchen' } });
    await search(page, 'midnight');
    await tile(page, 'album');
    await view(page);
    await page.waitForSelector('.dt-row');
    s.mock.calls.length = 0;
    await page.click('.dt-row:nth-child(4) [data-item]');
    await page.click('[data-am] [data-act="playto"]');
    await page.waitForSelector('[data-pt]');
    assert.deepEqual(await page.$$eval('[data-pt-room].on', (b) => b.map((x) => x.dataset.ptRoom)), ['kitchen'], 'last-used speaker preselected');
    await sleep(300);
    assert.deepEqual(posts, [], 'nothing plays until a speaker is tapped');
    assert.deepEqual(s.mock.calls, []);
    await page.click('[data-pt-room="living_room"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.equal(posts.length, 1);
    assert.deepEqual([posts[0].action, posts[0].room], ['spotify_play', 'living_room']);
    const put = s.sp.calls.find((c) => c.kind === 'play').body;
    assert.match(put.context_uri, /^spotify:album:/);
    assert.match(put.offset.uri, /^spotify:track:/);
    assert.equal(s.mock.calls.some((c) => c.domain === 'alexa_devices'), false, 'no Alexa text kick');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Play All goes through the same picker and plays the album itself once a speaker is tapped', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts } = await open(s, { storage: { 'sh.audio.last': 'office' } });
    await search(page, 'midnight');
    await tile(page, 'album');
    await view(page);
    s.mock.calls.length = 0;
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    assert.deepEqual(await page.$$eval('[data-pt-room].on', (b) => b.map((x) => x.dataset.ptRoom)), ['office']);
    await sleep(250);
    assert.deepEqual(posts, []);
    await page.click('[data-pt-room="office"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    const put = s.sp.calls.find((c) => c.kind === 'play').body;
    assert.match(put.context_uri, /^spotify:album:/);
    assert.equal(put.offset, undefined);
    await ctx.close();
  } finally { await s.close(); }
});

test('without a Web API sign-in a library album opens from the integration browse tree, and Play All still goes through Play To', { skip }, async () => {
  const s = await stack({ web: 'off' });
  try {
    const { ctx, page, posts } = await open(s);
    await page.click('[data-tab="album"]');
    await page.waitForFunction(() => document.querySelectorAll('.au-res .sr-main').length > 2);
    await page.click('.au-res .sr:nth-child(3) .sr-main');
    await view(page);
    await page.waitForSelector('.dt-row');
    assert.equal((await rowsOf(page)).length, 6);
    assert.equal(s.sp.calls.length, 0, 'no Spotify call');
    assert.ok(s.mock.browseCalls.some((c) => c.media_content_id === 'spotify:album:album2'));
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    assert.deepEqual(posts, []);
    await ctx.close();
  } finally { await s.close(); }
});

for (const viewport of [TABLET, PHONE]) test(`${viewport.width}: a start that never plays shows a plain Failed state, never Playing, and recovers`, { skip }, async () => {
  const s = await stack({ spotifyPlays: false, verifyMs: 250 });
  try {
    const { ctx, page, posts, errors } = await open(s, { viewport });
    await search(page, 'midnight');
    await tile(page, 'album');
    await view(page);
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    await page.click('[data-pt-room="living_room"]');
    await page.waitForFunction(() => document.querySelector('[data-pt-room="living_room"] .st') && document.querySelector('[data-pt-room="living_room"] .st').textContent === 'Failed', null, { timeout: 8000 });
    assert.equal(await page.$eval('[data-pt-room="living_room"]', (b) => b.classList.contains('bad')), true);
    await shot(page, `${viewport.width > 700 ? 'tablet-1280x800' : 'phone-390x844'}-play-to-failed.png`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    const failed = await page.evaluate(() => ({ t: document.querySelector('.mn-t').textContent, bad: document.querySelector('[data-np]').classList.contains('bad') }));
    assert.deepEqual(failed, { t: 'Failed', bad: true }, 'the mini player says so too, never Playing');
    assert.equal(s.mock.states.get(SPOT).state, 'paused');
    assert.deepEqual(s.mock.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.data.text_command), ['stop'], 'the failed start stops the Echo and says nothing else');
    assert.equal(posts.length, 1);
    await shot(page, `${viewport.width > 700 ? 'tablet-1280x800' : 'phone-390x844'}-audio-start-failed.png`);
    await page.waitForFunction(() => !document.querySelector('[data-np]').classList.contains('bad') && document.querySelector('.mn-t').textContent !== 'Failed', null, { timeout: 6000 });
    assert.equal(await page.$eval('[data-np-pp]', (b) => b.dataset.m), 'play', 'back to what the player reports: paused');
    assert.ok(s.logs.some((l) => /\[audio\] spotify_play room=living_room target=media_player\.family_room_echo failed: not playing/.test(l)), s.logs.join('\n'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

// ---- the on-screen keyboard ----

const focused = (page) => page.evaluate(() => document.activeElement && document.activeElement.matches('[data-search]'));
const focusSearch = async (page) => { await page.click('[data-search]'); assert.equal(await focused(page), true); };

test('opening the popup does not steal focus; the search field has the search key', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    assert.equal(await focused(page), false);
    assert.equal(await page.$eval('[data-search]', (i) => i.getAttribute('enterkeyhint')), 'search');
    assert.equal(await page.$eval('[data-search]', (i) => i.type), 'search');
    await ctx.close();
  } finally { await s.close(); }
});

test('keyboard trigger 1: Enter (the Search key) blurs the field', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await focusSearch(page);
    await page.keyboard.type('midnight');
    await page.keyboard.press('Enter');
    assert.equal(await focused(page), false);
    await page.waitForSelector('[data-res]:not([hidden]) [data-item]');
    await ctx.close();
  } finally { await s.close(); }
});

test('keyboard trigger 2: a result opening its detail view blurs the field, even when nothing else was pressed', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await search(page, 'midnight');
    await focusSearch(page);
    await tileEval(page, 'album');
    await view(page);
    assert.equal(await focused(page), false);
    await ctx.close();
  } finally { await s.close(); }
});

test('keyboard trigger 3: Play To opening blurs the field, and closing it does not bring the keyboard back', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await search(page, 'midnight');
    await focusSearch(page);
    await page.$eval('.au-res .sr:has([data-item][data-kind="track"]) [data-item]', (b) => b.click()); await page.click('[data-am] [data-act="playto"]'); // v2.9.12: a song's three dots open Play To (the song itself opens its album)
    await page.waitForSelector('[data-pt]');
    assert.equal(await focused(page), false);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.equal(await focused(page), false, 'focus did not return to the field');
    await focusSearch(page);
    await tileEval(page, 'album');
    await view(page);
    await focusSearch(page);
    await page.$eval('.dt-row [data-item]', (b) => b.click());
    await page.waitForSelector('[data-am]');
    assert.equal(await focused(page), false, 'from a track row too');
    await ctx.close();
  } finally { await s.close(); }
});

test('keyboard trigger 4: touching the results area or anything but the field blurs it; touching the field or its clear button does not', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { viewport: PHONE });
    await search(page, 'midnight');
    await focusSearch(page);
    await page.click('[data-search]');
    assert.equal(await focused(page), true, 'a tap on the field keeps it');
    await page.click('[data-clear]');
    assert.equal(await focused(page), true, 'clear keeps the keyboard for the next query');
    await page.fill('[data-search]', 'midnight');
    await page.waitForSelector('[data-res]:not([hidden]) [data-item]');
    const hd = await page.$eval('.au-res h3', (h) => { const r = h.getBoundingClientRect(); return [r.x + 40, r.y + r.height / 2]; });
    await page.mouse.move(hd[0], hd[1]);
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(await focused(page), false, 'a press in the results');
    await focusSearch(page);
    await page.click('[data-tab="album"]');
    assert.equal(await focused(page), false, 'a press on a chip');
    await focusSearch(page);
    await page.dispatchEvent('.au-scroll', 'touchstart', { touches: [] });
    assert.equal(await focused(page), false, 'touchstart');
    await ctx.close();
  } finally { await s.close(); }
});

test('keyboard trigger 5: scrolling the results blurs the field; results replacing each other while typing do not', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { viewport: PHONE });
    await focusSearch(page);
    await page.keyboard.type('midnight atlas', { delay: 40 });
    await page.waitForSelector('[data-res]:not([hidden]) [data-item]');
    await sleep(800);
    assert.equal(await focused(page), true, 'typing and results coming in keep the keyboard');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('s');
    await sleep(900);
    assert.equal(await focused(page), true);
    await page.mouse.move(200, 600);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => !document.activeElement || !document.activeElement.matches('[data-search]'), null, { timeout: 2000 });
    await page.fill('[data-search]', '');
    await page.waitForFunction(() => document.querySelectorAll('.au-res .sr').length > 10);
    await sleep(900);
    await focusSearch(page);
    assert.ok(await page.$eval('.au-scroll', (e) => e.scrollHeight > e.clientHeight + 100), 'there is something to scroll');
    await page.evaluate(() => { document.querySelector('.au-scroll').scrollTop = 60; });
    await page.waitForFunction(() => !document.activeElement || !document.activeElement.matches('[data-search]'), null, { timeout: 2000 });
    await ctx.close();
  } finally { await s.close(); }
});

for (const [name, viewport, keyboard] of [['phone', PHONE, 336], ['iPad', TABLET, 360]]) {
  test(`${name}: with the keyboard up the popup is fitted above it, the search field and results stay visible while typing, and it grows back after`, { skip }, async () => {
    const s = await stack();
    try {
      const { ctx, page, errors } = await open(s, { viewport, vv: true });
      const visible = viewport.height - keyboard;
      await focusSearch(page);
      await page.evaluate((h) => window.__vv(h), visible);
      await page.waitForSelector('.scrim.kb');
      await page.keyboard.type('midnight');
      await page.waitForSelector('[data-res]:not([hidden]) [data-item]');
      await sleep(400);
      assert.equal(await focused(page), true);
      const g = await page.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect();
        const sheet = r('.sheet'); const input = r('[data-search]'); const sc = r('.au-scroll'); const first = r('.au-res [data-item]');
        return { sheetTop: sheet.top, sheetBottom: sheet.bottom, inputTop: input.top, inputBottom: input.bottom, scBottom: sc.bottom, scH: sc.height, firstTop: first.top, mini: getComputedStyle(document.querySelector('[data-np]')).display };
      });
      assert.ok(g.sheetBottom <= visible + 0.5, `the popup ends above the keyboard: ${g.sheetBottom} <= ${visible}`);
      assert.ok(g.sheetTop >= -0.5);
      assert.ok(g.inputTop >= 0 && g.inputBottom <= visible, 'the search field is on screen');
      assert.ok(g.scBottom <= visible + 0.5 && g.scH >= 120, `the results area is above the keyboard and usable: ${JSON.stringify(g)}`);
      assert.ok(g.firstTop < visible - 40, 'the first result is visible');
      assert.equal(g.mini, 'none', 'the mini player makes room while the keyboard is up');
      await shot(page, `${viewport.width > 700 ? 'tablet-1280x800' : 'phone-390x844'}-audio-keyboard-up.png`);

      await page.evaluate((h) => window.__vv(h), viewport.height);
      await sleep(120);
      assert.equal(await page.$('.scrim.kb') !== null, true, 'the growth is applied after a moment, so a tap that dismissed the keyboard still lands');
      await page.waitForFunction(() => !document.querySelector('.scrim.kb'), null, { timeout: 2000 });
      assert.equal(await page.$eval('.scrim', (e) => e.style.getPropertyValue('--kb')), '');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });
}

test('iOS scrolls the visual viewport when the keyboard opens: the popup follows it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { viewport: PHONE, vv: true });
    await focusSearch(page);
    await page.evaluate(() => window.__vv(500, 110));
    await page.waitForSelector('.scrim.kb');
    const g = await page.evaluate(() => { const r = document.querySelector('.sheet').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    assert.ok(g.top >= 110 - 0.5 && g.bottom <= 610 + 0.5, JSON.stringify(g));
    await ctx.close();
  } finally { await s.close(); }
});

test('a playlist whose contents Spotify will not give still opens its detail page: header and Play, no rows, no helper text, never the room picker', { skip }, async () => {
  const s = await stack();
  s.sp.behave.itemsMetadataOnly = true;
  try {
    const { ctx, page, errors, posts } = await open(s);
    await search(page, 'midnight road');
    s.mock.calls.length = 0;
    await tile(page, 'playlist');
    await view(page);
    assert.equal((await head(page)).title, 'Midnight Road Trip');
    assert.equal((await head(page)).all, 'Play');
    await sleep(300);
    assert.equal(await page.$('[data-pt]'), null, 'the room picker did not open');
    assert.equal((await rowsOf(page)).length, 0);
    assert.equal(await page.$eval('[data-dt-body]', (b) => b.textContent.trim()), '', 'no helper text');
    assert.deepEqual(s.mock.calls, []);
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    assert.equal(posts.length, 0, 'nothing started before a speaker is picked');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test(`a show opens its episodes; the detail Play button reaches Play To; a song row opens its album and its three dots open Play To`, { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    await search(page, 'morning briefing');
    s.mock.calls.length = 0;
    await tile(page, 'podcast');
    await view(page);
    await page.waitForSelector('.dt-row');
    assert.equal((await head(page)).title, 'Morning Briefing');
    assert.equal(await page.$('[data-pt]'), null, 'Play To did not open from the show tile');
    assert.ok((await rowsOf(page)).length >= 3, 'episodes');
    assert.deepEqual(s.mock.calls, [], 'nothing played');
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt]');
    assert.equal(posts.length, 0, 'nothing started before a speaker is picked');
    await page.keyboard.press('Escape');
    await page.click('[data-back]');
    await page.waitForSelector('[data-dt-head]', { state: 'hidden' });
    await page.fill('[data-search]', 'midnight');
    await page.waitForSelector('.au-res [data-item][data-kind="track"]', { timeout: 5000 });
    await sleep(250);
    await tile(page, 'track');
    await sleep(400);
    assert.equal(await page.$('[data-pt]'), null, 'a song opens its menu, never Play To directly');
    assert.equal(await page.$eval('[data-am] [data-act]', (b) => b.dataset.act + ':' + b.textContent.trim()), 'playto:Play', 'the song menu leads with Play');
    await page.locator('[data-am]').click({ position: { x: 8, y: 8 } });
    await page.waitForFunction(() => !document.querySelector('[data-am]'));
    if (await page.$('[data-dt-head]:not([hidden])')) { await page.click('[data-back]'); await page.waitForSelector('[data-dt-head]', { state: 'hidden' }); }
    await page.$eval('.au-res .sr:has([data-item][data-kind="track"]) [data-item]', (b) => b.click()); await page.click('[data-am] [data-act="playto"]');
    await page.waitForSelector('[data-pt]');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
