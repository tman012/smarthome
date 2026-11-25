'use strict';
// The Now Playing overlay in a real browser: it comes up when audio plays, is full screen with large artwork over a tinted copy,
// dismisses four ways to a Home with nothing docked on it, returns after 60 seconds without input while music still plays, after
// a minute idle closes a popup to come up, stays off when music is paused, patches in place without replacing a node, and never carries a token.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openPopup, openHomeMenu } = require('./helpers');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_ACTIVE_BITS } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const LIVING = 'media_player.family_room_echo';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const ECHOS = [LIVING, 'media_player.family_room_echo_dot', KITCHEN, 'media_player.office_show_2', 'media_player.study'];
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(mode, { night = false, features, devices } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  let fixtures = withLiveShape(fx);
  if (mode) fixtures = withSpotify(fixtures, mode, { search: true, ...(features ? { features } : {}), ...(devices ? { devices } : {}) });
  if (night) fixtures = { ...fixtures, states: fixtures.states.map((s) => (s.entity_id === 'sun.sun' ? { ...s, state: 'below_horizon' } : s)) };
  const mock = await startMockHa({ simulate: false, fixtures, cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, { viewport = TABLET, clock = false } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  const errors = []; const posts = []; const bodies = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409/.test(m.text()) && !(/status of 404/.test(m.text()) && /\/api\/media\//.test(m.location().url || ''))) errors.push(m.text()); });
  page.on('response', async (r) => { if (/\/api\/(state|spotify)\//.test(r.url()) && /json/.test(r.headers()['content-type'] || '')) bodies.push(await r.text().catch(() => '')); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts, bodies };
}

const overlayUp = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
const overlayGone = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !n || n.hidden; });
const noMini = (page) => page.evaluate(() => !document.getElementById('mini') && !document.querySelector('.mini') && !document.body.classList.contains('has-mini'));
const text = (page, sel) => page.$eval(sel, (e) => e.textContent);
const box = (page, sel) => page.$eval(sel, (e) => e.getBoundingClientRect().toJSON());
const homeWorks = async (page) => { await openPill(page, 'audio'); await page.waitForSelector('.sheet.audio'); await page.keyboard.press('Escape'); await page.waitForSelector('.sheet', { state: 'detached' }); };

test('nothing playing: no overlay, and the Home layout is untouched', { skip }, async () => {
  const s = await stack(null);
  try {
    const { ctx, page } = await open(s);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true);
    assert.equal(await noMini(page), true);
    const plate = await box(page, '.plate');
    assert.deepEqual([Math.round(plate.x), Math.round(plate.y), Math.round(plate.width), Math.round(plate.height)], [143, 164, 994, 421]);
    await ctx.close();
  } finally { await s.close(); }
});

test('playing at 1280x800: the Echo Show layout: square art at the left, title, artist and the Spotify mark beside it, a full-width bar with the time above its right end, one row of round buttons, the room name at the top center with equalizer bars; no volume slider, no clock; no token in the client', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors, bodies } = await open(s);
    await overlayUp(page);
    await sleep(600);
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect().toJSON();
      const art = document.querySelector('.npo-art img.show');
      const bg = document.querySelector('.npo-bg canvas.show');
      const btn = (q) => { const b = document.querySelector(q); const c = getComputedStyle(b); return { ...b.getBoundingClientRect().toJSON(), radius: c.borderRadius, bg: c.backgroundColor, hidden: b.hidden }; };
      const all = [...document.querySelectorAll('#npo, #npo *')];
      return {
        panel: r('.npo-panel'), art: r('.npo-art'), artSrc: art && art.getAttribute('src'), artW: art && art.naturalWidth,
        title: r('.npo-t'), artist: r('.npo-a'), spotify: r('[data-sp]'), spotifyShown: !document.querySelector('[data-sp]').hidden, spotifyText: document.querySelector('[data-sp]').textContent.trim(),
        bar: r('[data-bar]'), time: r('.npo-time'), timeText: document.querySelector('.npo-time').textContent, knob: r('.npo-knob'), knobRadius: getComputedStyle(document.querySelector('.npo-knob')).borderRadius,
        rail: r('.npo-rail'),
        shuffle: btn('[data-npo-shuffle]'), prev: btn('[data-npo-prev]'), pp: btn('[data-npo-pp]'), next: btn('[data-npo-next]'), repeat: btn('[data-npo-repeat]'), room: r('[data-npo-rooms]'),
        bg: !!bg, filters: all.filter((e) => { const c = getComputedStyle(e); return (c.filter && c.filter !== 'none') || (c.backdropFilter && c.backdropFilter !== 'none'); }).map((e) => e.className || e.tagName),
        vol: document.querySelectorAll('[data-npo-vol], #npo [data-vol], #npo input[type=range]').length, clock: document.querySelectorAll('#npo .clock, #npo [data-clock]').length, text: document.getElementById('npo').textContent,
      };
    });
    const mid = (b) => (b.left + b.right) / 2;
    assert.ok(g.panel.width >= 1280 * 0.94 && g.panel.height >= 800 * 0.94, `full screen: ${g.panel.width}x${g.panel.height}`);
    assert.ok(g.art.width >= 280 && Math.abs(g.art.width - g.art.height) < 2, `square art: ${g.art.width}x${g.art.height}`);
    assert.ok(g.art.right < g.panel.left + g.panel.width / 2, 'the art is at the left');
    assert.ok(g.artW > 0);
    assert.match(g.artSrc, /^\/api\/media\/media_player\.family_room_bosley_spotify\?v=/);
    assert.ok(g.title.left >= g.art.right + 16, 'the title is to the right of the art');
    assert.ok(g.title.top >= g.art.top - 2 && g.title.bottom <= g.art.bottom + 2, 'the text block sits beside the art');
    assert.ok(g.title.height > 0 && g.artist.top >= g.title.bottom - 2, 'the artist line is below the title');
    assert.ok(g.spotifyShown && g.spotify.top >= g.artist.bottom - 2 && g.spotify.left >= g.art.right, 'the Spotify mark is below the artist');
    assert.equal(g.spotifyText, 'Spotify');
    assert.ok(g.spotify.height <= 32, 'a small mark');
    assert.equal(await text(page, '.npo-t'), 'Midnight City');
    assert.equal(await text(page, '.npo-a'), 'M83');
    assert.ok(parseFloat(await page.$eval('.npo-t', (e) => getComputedStyle(e).fontSize)) >= 40, 'a large title');

    assert.ok(g.bar.width >= 1000 && Math.abs(g.bar.left - g.art.left) <= 2 && Math.abs(g.bar.right - (g.panel.right - (g.art.left - g.panel.left))) <= 2, 'the bar runs the full width between the margins');
    assert.ok(g.rail.height <= 4, 'a thin bar');
    assert.equal(g.knobRadius, '50%');
    assert.ok(g.knob.width >= 14 && Math.abs(g.knob.width - g.knob.height) < 1, 'a round scrubber');
    assert.ok(g.knob.left > g.bar.left && g.knob.right < g.bar.right, 'the scrubber is part way along');
    assert.match(g.timeText, /^01:0[2-9] \/ 03:03$/);
    assert.ok(Math.abs(g.time.right - g.bar.right) <= 2, 'the time is right-aligned over the end of the bar');
    assert.ok(g.time.bottom <= g.bar.top + 8 && g.time.top < g.bar.top, 'the time is above the bar');

    const row = ['shuffle', 'prev', 'pp', 'next', 'repeat'].map((k) => g[k]);
    assert.ok(row.every((b) => !b.hidden && Math.abs(b.width - b.height) < 1 && b.radius === '50%'), 'round buttons');
    assert.ok(row.every((b, i) => i === 0 || b.left > row[i - 1].left), 'shuffle, previous, play and pause, next, repeat in a row');
    assert.ok(row.every((b) => Math.abs(mid({ left: b.top, right: b.bottom }) - mid({ left: g.pp.top, right: g.pp.bottom })) <= 2), 'on one line');
    assert.ok(g.pp.width > g.next.width + 10, 'play and pause is the larger button');
    assert.ok(Math.abs(mid({ left: g.shuffle.left, right: g.repeat.right }) - mid(g.panel)) <= 2, 'the row is centered');
    assert.ok(row.every((b) => { const a = Number((b.bg.match(/rgba\([^)]*,\s*([\d.]+)\)$/) || [0, 1])[1]); return a > 0 && a < 0.5; }), `translucent: ${row.map((b) => b.bg).join(' | ')}`);
    assert.ok(Math.abs((g.room.left + g.room.right) / 2 - (g.panel.left + g.panel.right) / 2) <= 4 && g.room.top < g.art.top && g.room.top - g.panel.top < 40, 'the room name is at the top center');
    assert.match(await text(page, '[data-npo-rooms]'), /Living Room/);
    assert.equal(await page.$eval('[data-npo-rooms] .eq', (e) => e.querySelectorAll('i').length === 4 && e.getBoundingClientRect().width > 0), true, 'with the equalizer bars');
    assert.equal(await page.$eval('[data-npo-rooms]', (e) => e.classList.contains('live')), true, 'the bars animate while it plays');
    assert.equal(await page.$('[data-npo-rooms] svg'), null, 'no speaker icon');
    assert.equal(g.bg, true, 'the tint is the art shrunk onto a small canvas');
    assert.deepEqual(g.filters, [], 'no live filter or backdrop blur anywhere on the view');
    assert.equal(g.vol, 0, 'no volume slider on the full-screen view');
    assert.equal(g.clock, 0);
    assert.doesNotMatch(g.text, /Music & More|\d:\d\d [AP]M/);
    assert.equal(await noMini(page), true, 'there is no mini player');
    assert.equal(await page.$eval('#npo [data-npo-pp]', (b) => b.dataset.m), 'pause');

    const html = await page.content();
    for (const bad of [s.mock.token, 'fixturetoken', 'entity_picture', 'Bearer']) {
      assert.equal(html.includes(bad), false, `${bad} in the page`);
      assert.equal(bodies.some((b) => b.includes(bad)), false, `${bad} in an API payload`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('it dismisses with the close control, a tap outside, a swipe down and Escape, each time to a Home with nothing docked', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors } = await open(s);
    await overlayUp(page);
    await sleep(450);
    const reopen = async () => { await page.evaluate(() => document.dispatchEvent(new Event('sh:now-playing'))); };
    const strip0 = await box(page, '.plate');

    await page.mouse.click(30, 30);
    await overlayGone(page);
    assert.equal(await noMini(page), true);
    assert.deepEqual(await box(page, '.plate'), strip0, 'the plate keeps its size and place: nothing reserved for a mini player');
    await homeWorks(page);

    await openFromMusic(page);
    await page.mouse.click(7, 400);
    await overlayGone(page);

    await openFromMusic(page);
    await page.keyboard.press('Escape');
    await overlayGone(page);

    await openFromMusic(page);
    const p = await box(page, '.npo-meta');
    await page.mouse.move(p.x + 100, p.y - 120);
    await page.mouse.down();
    await page.mouse.move(p.x + 100, p.y - 60, { steps: 4 });
    const mid = await page.$eval('.npo-panel', (e) => ({ dy: e.style.getPropertyValue('--dy'), drag: e.classList.contains('drag') }));
    assert.match(mid.dy, /^\d+px$/, 'the panel follows the finger');
    assert.equal(mid.drag, true);
    await page.mouse.move(p.x + 100, p.y + 220, { steps: 8 });
    await page.mouse.up();
    await overlayGone(page);

    await openFromMusic(page);
    await page.mouse.move(p.x + 100, p.y - 120);
    await page.mouse.down();
    await page.mouse.move(p.x + 100, p.y - 90, { steps: 4 });
    await page.mouse.up();
    await sleep(500);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), false, 'a short swipe springs back');
    assert.equal(await page.$eval('.npo-panel', (e) => e.style.getPropertyValue('--dy')), '');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

// The Music popup's card opens Now Playing: the one way back to it besides the idle return.
async function openFromMusic(page) {
  if (!(await page.$('.sheet.audio'))) { await openPill(page, 'audio'); await page.waitForSelector('.sheet.audio'); await sleep(350); }
  await page.click('[data-np-open]');
  await overlayUp(page);
  await sleep(450);
}

test('after 60 seconds with no input and music still playing, it comes back; a pointer or key restarts the minute; a mouse move, a track change or a pause does not bring it back', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s, { clock: true });
    await overlayUp(page);
    await page.waitForTimeout(450);
    await page.mouse.click(30, 30);
    await overlayGone(page);

    await page.clock.fastForward(40000);
    await page.mouse.move(300, 300);
    await page.clock.fastForward(21000);
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Midnight City', 'a mouse move does not restart the minute');

    await page.mouse.click(30, 30);
    await overlayGone(page);
    await page.clock.fastForward(40000);
    await page.keyboard.press('Shift');
    await page.clock.fastForward(40000);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true, '80 seconds in, but only 40 since the last key');

    s.mock.setState(SPOT, { attributes: { media_title: 'Genesis', media_artist: 'Grimes' } });
    await page.waitForTimeout(300);
    await page.clock.fastForward(21000);
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Genesis', 'back, on the current track');

    await page.mouse.click(30, 30);
    await overlayGone(page);
    s.mock.setState(SPOT, { state: 'paused' });
    await page.waitForTimeout(300);
    await page.clock.fastForward(70000);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true, 'paused: Home only, nothing comes back');
    await page.keyboard.press('Shift');
    await ctx.close();
  } finally { await s.close(); }
});

test('after a minute idle with a popup open and music playing, the popup closes and Now Playing comes up', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s, { clock: true });
    await overlayUp(page);
    await page.waitForTimeout(450);
    await page.mouse.click(30, 30);
    await overlayGone(page);
    await openHomeMenu(page);
    await page.clock.runFor(300);
    await page.waitForSelector('.sheet.menu');
    await page.clock.fastForward(61000);
    await overlayUp(page);
    assert.equal(await page.$('.sheet.menu'), null, 'the menu is closed');
    await ctx.close();
  } finally { await s.close(); }
});

test('music started while a popup is open: Now Playing waits, then comes up when the popup closes', { skip }, async () => {
  const s = await stack('paused');
  try {
    const { ctx, page } = await open(s);
    await openHomeMenu(page);
    await page.waitForSelector('.sheet.menu');
    s.mock.setState(SPOT, { state: 'playing' });
    await sleep(600);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true);
    await page.mouse.click(4, 4);
    await page.waitForSelector('.sheet', { state: 'detached' });
    await overlayUp(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('the Now Playing script and the PIN gate: the gate page loads no Now Playing code', { skip }, async () => {
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing') });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '4821', secret: 'a-long-test-secret-value', log: quiet, });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    const ctx = await browser.newContext({ viewport: TABLET, extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.9' } });
    const page = await ctx.newPage();
    const loaded = [];
    page.on('request', (r) => loaded.push(r.url()));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForTimeout(1500);
    assert.equal(await page.$('#npo'), null);
    assert.equal(loaded.some((u) => /nowplaying/.test(u)), false);
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});

test('a dismissed overlay stays down through track changes and a short pause; a new start after 8 seconds of nothing raises it again', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s, { clock: true });
    await overlayUp(page);
    await page.waitForTimeout(450);
    await page.mouse.click(30, 30);
    await overlayGone(page);
    const down = async (why) => { await page.waitForTimeout(500); assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true, why); };

    s.mock.setState(SPOT, { attributes: { media_title: 'Genesis', media_artist: 'Grimes' } });
    await down('a track change');
    s.mock.setState(SPOT, { state: 'idle', attributes: { media_title: undefined } });
    await page.clock.fastForward(2500);
    s.mock.setState(SPOT, { state: 'playing', attributes: { media_title: 'Genesis', media_artist: 'Grimes' } });
    await down('a gap of a couple of seconds keeps the session');
    s.mock.setState(SPOT, { state: 'paused' });
    await page.clock.fastForward(3000);
    s.mock.setState(SPOT, { state: 'playing' });
    await down('a short pause by hand');

    for (const id of ECHOS) s.mock.setState(id, { state: 'idle' });
    s.mock.setState(SPOT, { state: 'idle', attributes: { media_title: undefined, media_artist: undefined, entity_picture: undefined } });
    await page.waitForTimeout(300);
    await page.clock.fastForward(9000);
    await page.waitForTimeout(300);
    s.mock.setState(SPOT, { state: 'playing', attributes: { media_title: 'Dreams', media_artist: 'Fleetwood Mac' } });
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Dreams', 'a new start comes up');
    await ctx.close();
  } finally { await s.close(); }
});

test('paused at load: Home only, nothing opens; the Music popup card still opens Now Playing, and starting playback raises it', { skip }, async () => {
  const s = await stack('paused');
  try {
    const { ctx, page } = await open(s);
    await sleep(800);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true);
    assert.equal(await noMini(page), true);
    await openFromMusic(page);
    assert.equal(await page.$eval('[data-npo-pp]', (b) => b.dataset.m), 'play');
    await page.mouse.click(30, 30);
    await overlayGone(page);
    s.mock.setState(SPOT, { state: 'playing' });
    await overlayUp(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('the overlay\'s controls act on the playing device, and the room pill follows the rooms that play, with no volume slider', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, posts } = await open(s);
    await overlayUp(page);
    await page.waitForTimeout(450);
    posts.length = 0;
    await page.click('[data-npo-next]');
    await page.waitForFunction(() => document.querySelector('.npo-t').textContent === 'Genesis');
    await page.click('[data-npo-prev]');
    await page.click('[data-npo-pp]');
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'play');
    assert.deepEqual(posts.map((p) => p.command), ['next', 'previous', 'pause']);
    assert.ok(posts.every((p) => p.action === 'transport' && p.entity === SPOT));
    await page.click('[data-npo-pp]');
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'pause');

    for (const id of ECHOS) s.mock.setState(id, { state: 'idle' });
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', volume_level: 0.3 } });
    await page.waitForFunction(() => document.querySelector('[data-npo-rooms]').textContent === 'Kitchen');
    assert.equal(await page.$('[data-npo-vol]'), null, 'no volume slider on the full-screen view, whichever room plays');
    s.mock.setState(LIVING, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83' } });
    await page.waitForFunction(() => /Living Room, Kitchen/.test(document.querySelector('[data-npo-rooms]').textContent));
    assert.match(await text(page, '[data-npo-rooms]'), /Living Room, Kitchen/);
    await ctx.close();
  } finally { await s.close(); }
});

test('an Echo playing without Spotify raises the overlay too, with that room named', { skip }, async () => {
  const s = await stack(null);
  try {
    const { ctx, page } = await open(s);
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Genesis', media_artist: 'Grimes', entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=1`, supported_features: 5644 | 16384 | 1 | 32, volume_level: 0.4 } });
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Genesis');
    assert.equal(await text(page, '[data-npo-rooms]'), 'Kitchen');
    assert.equal(await page.$eval('[data-npo-prev]', (b) => b.hidden), false, 'previous is always offered');
    for (const id of ECHOS) s.mock.setState(id, { state: 'idle' });
    await overlayGone(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('track changes patch in place: no node is added or removed in the overlay or Home, and an image is always showing', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      window.__keep = [...document.querySelectorAll('#npo, #npo *')];
      window.__muts = [];
      const obs = new MutationObserver((l) => { for (const m of l) if (m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1)) window.__muts.push(`${m.target.id || m.target.className}`); });
      for (const q of ['#npo', '#content']) obs.observe(document.querySelector(q), { childList: true, subtree: true });
      window.__min = 9;
      const tick = () => { window.__min = Math.min(window.__min, document.querySelectorAll('.npo-art img.show').length); window.__raf = requestAnimationFrame(tick); };
      tick();
    });
    for (const [i, [t, a]] of [['Genesis', 'Grimes'], ['Dreams', 'Fleetwood Mac'], ['Electric Feel', 'MGMT']].entries()) {
      s.mock.setState(SPOT, { attributes: { media_title: t, media_artist: a, entity_picture: `/api/media_player_proxy/${SPOT}?token=fixturetoken&cache=${900 + i}` } });
      await page.waitForFunction((x) => document.querySelector('.npo-t').textContent === x, t);
      await sleep(900);
    }
    s.mock.setState(SPOT, { state: 'paused' });
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'play');
    s.mock.setState(SPOT, { state: 'playing' });
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'pause');
    const r = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return { same: window.__keep.every((n) => n.isConnected), muts: window.__muts, min: window.__min, shown: document.querySelectorAll('.npo-art img.show').length, bg: document.querySelectorAll('.npo-bg canvas.show').length }; });
    assert.equal(r.same, true);
    assert.deepEqual(r.muts, []);
    assert.ok(r.min >= 1, `an image was always showing (${r.min})`);
    assert.deepEqual([r.shown, r.bg], [1, 1]);
    await ctx.close();
  } finally { await s.close(); }
});

test('starting something from Music raises the overlay for it once the popup closes', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await page.waitForTimeout(450);
    await page.mouse.click(30, 30);
    await overlayGone(page);
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio [data-item]');
    await page.click('.au-res .sr:nth-child(2) .sr-main');
    await page.waitForSelector('[data-dt-head]:not([hidden])');
    await page.click('[data-play-all]');
    await page.waitForSelector('[data-pt] [data-pt-room]');
    await page.click('[data-pt-room="living_room"]');
    await page.waitForTimeout(600);
    assert.equal(await noMini(page), true);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await overlayUp(page);
    await page.waitForFunction(() => document.querySelector('.npo-t').textContent !== 'Midnight City');
    assert.equal(await text(page, '.npo-t'), 'Genesis', 'the new playback');
    await ctx.close();
  } finally { await s.close(); }
});

test('at 390x844 the overlay fills the phone, art and controls fit, and it swipes away to a plain Home', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors } = await open(s, { viewport: PHONE });
    await overlayUp(page);
    await sleep(500);
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect().toJSON();
      return { panel: r('.npo-panel'), art: r('.npo-art'), pp: r('[data-npo-pp]'), t: r('.npo-t'), scroll: document.documentElement.scrollWidth };
    });
    assert.ok(g.panel.width >= 360 && g.panel.height >= 800, JSON.stringify(g.panel));
    assert.ok(g.art.width >= 280 && Math.abs(g.art.width - g.art.height) < 2, JSON.stringify(g.art));
    assert.ok(g.art.bottom <= g.t.top && g.t.bottom <= g.pp.top && g.pp.bottom <= 844, 'art, title and controls stack inside the screen');
    assert.ok(g.scroll <= 390, 'no sideways overflow');
    const sy = Math.round((g.t.top + g.t.bottom) / 2);
    await page.mouse.move(195, sy);
    await page.mouse.down();
    await page.mouse.move(195, sy + 100, { steps: 6 });
    await page.mouse.move(195, Math.min(840, sy + 180), { steps: 6 });
    await page.mouse.up();
    await overlayGone(page);
    assert.equal(await noMini(page), true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('night mode: the overlay uses the night palette', { skip }, async () => {
  const s = await stack('playing', { night: true });
  try {
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await page.waitForFunction(() => document.documentElement.dataset.mode === 'night');
    assert.equal(await page.$eval('.npo-panel', (e) => getComputedStyle(e).backgroundColor), 'rgb(23, 17, 10)');
    assert.equal(await page.$eval('.npo-bg', (e) => getComputedStyle(e, '::after').backgroundColor), 'rgba(0, 0, 0, 0.42)');
    await page.waitForTimeout(450);
    await ctx.close();
  } finally { await s.close(); }
});

const rowBar = (k) => `.po-row[data-pt-row="${k}"] [data-vol]`;
const rowNow = (page, k) => page.$eval(rowBar(k), (e) => e.getAttribute('aria-valuenow'));
async function rowSlide(page, k, f) {
  const r = await page.$eval(rowBar(k), (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(r.x + r.width * f, r.y + r.height / 2);
  await sleep(600);
}
const DENON = 'media_player.denon_avr_s760h';
const secs = (t) => { const [m, x] = t.split(' / ')[0].split(':').map(Number); return m * 60 + x; };
const shown = (page) => page.$eval('.npo-time', (e) => e.textContent);
const barBox = (page) => page.$eval('[data-bar]', (e) => e.getBoundingClientRect().toJSON());

test('the time counts forward once a second while playing, holds while paused, and follows the server after a resume', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors } = await open(s);
    await overlayUp(page);
    await sleep(500);
    const e0 = secs(await shown(page));
    const f0 = await page.$eval('.npo-fill', (e) => e.style.transform);
    await sleep(2300);
    const e1 = secs(await shown(page));
    assert.ok(e1 >= e0 + 2 && e1 <= e0 + 3, `counted forward (${e0} to ${e1})`);
    assert.notEqual(await page.$eval('.npo-fill', (e) => e.style.transform), f0, 'the bar moved');
    s.mock.setState(SPOT, { state: 'paused' });
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'play');
    await sleep(300);
    const e2 = secs(await shown(page));
    await sleep(1600);
    assert.equal(secs(await shown(page)), e2, 'paused: the time holds');
    assert.equal(await page.$eval('[data-npo-rooms]', (e) => e.classList.contains('live')), false, 'the equalizer holds still when paused');
    s.mock.setState(SPOT, { state: 'playing', attributes: { media_position: 150, media_position_updated_at: new Date().toISOString() } });
    await page.waitForFunction(() => /^02:(29|3\d)/.test(document.querySelector('.npo-time').textContent));
    assert.match(await page.$eval('.npo-time', (e) => e.textContent), / \/ 03:03$/);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the bar seeks: a tap, a drag and the arrow keys each send one seek to the playing device; without the seek bit it is display only', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, posts, errors } = await open(s);
    await overlayUp(page);
    await sleep(500);
    posts.length = 0;
    let b = await barBox(page);
    await page.mouse.click(b.left + 9 + (b.width - 18) * 0.5, b.top + b.height / 2);
    await page.waitForFunction(() => document.querySelector('.npo-time').textContent.startsWith('01:3'));
    await sleep(300);
    assert.equal(posts.length, 1);
    assert.deepEqual([posts[0].action, posts[0].entity], ['seek', SPOT]);
    assert.ok(Math.abs(posts[0].position - 91.5) <= 3, `tap at the middle seeks to about 1:31 (${posts[0].position})`);
    assert.ok(Math.abs(s.mock.states.get(SPOT).attributes.media_position - posts[0].position) < 1, 'the mock player moved');

    posts.length = 0;
    await page.mouse.move(b.left + 9 + (b.width - 18) * 0.25, b.top + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.left + 9 + (b.width - 18) * 0.75, b.top + b.height / 2, { steps: 8 });
    assert.match(await shown(page), /^02:1\d \/ 03:03$/, 'the time follows the finger while dragging');
    assert.equal(posts.length, 0, 'nothing is sent until the finger lifts');
    await page.mouse.up();
    await sleep(500);
    assert.equal(posts.length, 1);
    assert.ok(Math.abs(posts[0].position - 137.3) <= 3, `drag to three quarters (${posts[0].position})`);

    posts.length = 0;
    await page.focus('[data-bar]');
    await page.keyboard.press('ArrowLeft');
    await sleep(400);
    assert.equal(posts.length, 1);
    assert.ok(Math.abs(posts[0].position - 127.3) <= 3, `ArrowLeft goes back ten seconds (${posts[0].position})`);
    assert.deepEqual(errors, []);
    await ctx.close();

    const ro = await stack('playing', { features: SPOTIFY_ACTIVE_BITS & ~2 });
    try {
      const r = await open(ro);
      await overlayUp(r.page);
      await sleep(500);
      assert.equal(await r.page.$eval('[data-bar]', (e) => e.classList.contains('ro')), true);
      assert.match(await shown(r.page), /^01:\d\d \/ 03:03$/, 'still displayed');
      r.posts.length = 0;
      b = await barBox(r.page);
      await r.page.mouse.click(b.left + b.width * 0.5, b.top + b.height / 2);
      await r.page.focus('[data-bar]');
      await r.page.keyboard.press('ArrowRight');
      await sleep(500);
      assert.deepEqual(r.posts, []);
      await r.ctx.close();
    } finally { await ro.close(); }
  } finally { await s.close(); }
});

test('shuffle and repeat show their state and go to the playing device: shuffle toggles, repeat cycles off, all, one; still shown where not advertised', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, posts, errors } = await open(s);
    await overlayUp(page);
    await sleep(500);
    const state = () => page.evaluate(() => { const sh = document.querySelector('[data-npo-shuffle]'); const rp = document.querySelector('[data-npo-repeat]'); return { sh: [sh.getAttribute('aria-pressed'), sh.classList.contains('on')], rp: [rp.dataset.r, rp.getAttribute('aria-pressed'), rp.classList.contains('on')] }; });
    assert.deepEqual(await state(), { sh: ['false', false], rp: ['off', 'false', false] });
    posts.length = 0;
    await page.click('[data-npo-shuffle]');
    await page.waitForFunction(() => document.querySelector('[data-npo-shuffle]').classList.contains('on'));
    assert.deepEqual(posts, [{ action: 'shuffle', entity: SPOT, shuffle: true }]);
    assert.equal(s.mock.states.get(SPOT).attributes.shuffle, true);
    for (const [mode, on] of [['all', true], ['one', true], ['off', false]]) {
      posts.length = 0;
      await page.click('[data-npo-repeat]');
      await page.waitForFunction((m) => document.querySelector('[data-npo-repeat]').dataset.r === m, mode);
      assert.deepEqual(posts, [{ action: 'repeat', entity: SPOT, repeat: mode }]);
      assert.equal(await page.$eval('[data-npo-repeat]', (e) => e.classList.contains('on')), on);
    }
    assert.equal(await page.$eval('[data-npo-repeat] .rp1', (e) => getComputedStyle(e).display), 'none', 'the 1 badge only shows for repeat one');
    await page.click('[data-npo-repeat]'); await page.click('[data-npo-repeat]');
    await page.waitForFunction(() => document.querySelector('[data-npo-repeat]').dataset.r === 'one');
    assert.notEqual(await page.$eval('[data-npo-repeat] .rp1', (e) => getComputedStyle(e).display), 'none');
    s.mock.setState(SPOT, { attributes: { shuffle: false } });
    await page.waitForFunction(() => !document.querySelector('[data-npo-shuffle]').classList.contains('on'));
    assert.deepEqual(errors, []);
    await ctx.close();

    const plain = await stack('playing', { features: SPOTIFY_ACTIVE_BITS & ~(32768 | 262144) });
    try {
      const r = await open(plain);
      await overlayUp(r.page);
      assert.deepEqual(await r.page.evaluate(() => [document.querySelector('[data-npo-shuffle]').hidden, document.querySelector('[data-npo-repeat]').hidden]), [false, false]);
      await r.ctx.close();
    } finally { await plain.close(); }
  } finally { await s.close(); }
});

const ROW_KEYS = ['everywhere', 'living_room', 'kitchen', 'office', 'basement', 'family_room'];
test('the room picker: every room row has its own volume slider; Family Room drives the Denon; Everywhere moves the Echos that play; groups have none; a slider never picks the room', { skip }, async () => {
  const s = await stack('playing', { devices: ['Living Room Echo', 'Family room Echo Dot', 'Everywhere', 'Denon AVR-S760H', 'Upstairs group'] });
  try {
    s.mock.setState(LIVING, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', volume_level: 0.3 } });
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', volume_level: 0.5 } });
    const { ctx, page, posts, errors } = await open(s);
    await overlayUp(page);
    await sleep(500);
    await page.click('[data-npo-rooms]');
    await page.waitForSelector('.pt.vol.in');
    await sleep(300);
    const keys = await page.$$eval('.po-row', (rows) => rows.map((r) => r.dataset.ptRow));
    assert.deepEqual(keys.filter((k) => !k.startsWith('group:')), ROW_KEYS);
    const groups = keys.filter((k) => k.startsWith('group:'));
    assert.equal(groups.length, 1);
    for (const k of ROW_KEYS) {
      const vis = await page.$eval(`.po-row[data-pt-row="${k}"] [data-vol]`, (e) => !e.hidden && e.getBoundingClientRect().width > 80 && e.getBoundingClientRect().height >= 24);
      assert.equal(vis, true, `${k} has a slider`);
    }
    assert.equal(await page.$eval(`.po-row[data-pt-row="${groups[0].replace(/"/g, '\\"')}"] [data-vol]`, (e) => e.hidden), true, 'a group has no slider');
    assert.equal(await page.$('.pt [data-vol]:not([hidden]) >> nth=6'), null, 'six sliders for the six rooms');
    assert.equal(await rowNow(page, 'living_room'), '30');
    assert.equal(await rowNow(page, 'kitchen'), '50');
    assert.equal(await rowNow(page, 'everywhere'), '40', 'Everywhere shows the average of the Echos that play');
    assert.equal(await rowNow(page, 'family_room'), '36', 'Family Room shows the Denon');

    posts.length = 0; s.mock.calls.length = 0;
    const on0 = await page.$$eval('.po.on', (l) => l.map((e) => e.dataset.ptRoom));
    await rowSlide(page, 'kitchen', 0.8);
    assert.deepEqual([...new Set(posts.map((x) => `${x.action}:${x.entity}`))], [`volume:${KITCHEN}`]);
    assert.ok(Math.abs(s.mock.states.get(KITCHEN).attributes.volume_level - 0.8) < 0.05);
    assert.equal(s.mock.states.get(LIVING).attributes.volume_level, 0.3, 'only that room moved');
    assert.ok(await page.$('.pt'), 'the picker stays open');
    assert.deepEqual(await page.$$eval('.po.on', (l) => l.map((e) => e.dataset.ptRoom)), on0, 'the selection did not change');
    assert.equal(posts.some((x) => x.action === 'spotify_play'), false, 'moving a slider never picks the room');

    posts.length = 0;
    await rowSlide(page, 'everywhere', 0.6);
    assert.deepEqual([...new Set(posts.filter((x) => x.action === 'volume').map((x) => x.entity))].sort(), [LIVING, KITCHEN].sort());
    assert.ok([LIVING, KITCHEN].every((id) => Math.abs(s.mock.states.get(id).attributes.volume_level - 0.6) < 0.05));
    assert.equal(s.mock.states.get(DENON).attributes.volume_level, 0.36, 'the Denon is not touched by Everywhere');

    posts.length = 0;
    await rowSlide(page, 'family_room', 0.2);
    assert.deepEqual([...new Set(posts.filter((x) => x.action === 'volume').map((x) => x.entity))], [DENON]);
    assert.equal(s.mock.states.get(DENON).state, 'on');

    s.mock.setState(DENON, { state: 'off' });
    await page.waitForFunction(() => document.querySelector('.po-row[data-pt-row="family_room"] [data-vol]').getAttribute('aria-disabled') === 'true');
    posts.length = 0;
    await rowSlide(page, 'family_room', 0.9);
    assert.deepEqual(posts, [], 'a Denon that is off is never turned on from the picker');
    assert.equal(s.mock.states.get(DENON).state, 'off');
    assert.notEqual(await page.$eval('.po-row[data-pt-row="kitchen"] [data-vol]', (e) => e.getAttribute('aria-disabled')), 'true', 'the other rows stay usable');

    await page.click('.po[data-pt-room="office"]');
    await sleep(800);
    assert.deepEqual(posts.filter((x) => x.action === 'spotify_play'), [{ action: 'spotify_play', item: 'current', room: 'office' }], 'single-select: tapping the row still picks the room');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the album art opens the album view; closing it returns to Now Playing', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page, errors } = await open(s);
    await overlayUp(page);
    await sleep(500);
    await page.click('[data-npo-art]');
    await page.waitForSelector('.sheet.audio');
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !!n && !n.hidden; }), true, 'Now Playing stays under the popup');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await overlayUp(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the blurred tint is made once per album: going back to an album reuses it', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s);
    await page.evaluate(() => {
      window.__bakes = 0;
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (a.length === 5 && a[3] === 6 && a[4] === 6) window.__bakes += 1; return draw.apply(this, a); };
    });
    await overlayUp(page);
    await sleep(800);
    const base = await page.evaluate(() => window.__bakes);
    const art = (n) => `/api/media_player_proxy/${SPOT}?token=fixturetoken&cache=${n}`;
    const go = async (n, t) => { s.mock.setState(SPOT, { attributes: { media_title: t, entity_picture: art(n) } }); await page.waitForFunction((x) => document.querySelector('.npo-t').textContent === x, t); await sleep(900); };
    await go(1, 'Two');
    const afterB = await page.evaluate(() => window.__bakes);
    assert.equal(afterB, base + 1, 'a new album is made once');
    await go(0, 'Midnight City');
    await go(1, 'Two again');
    assert.equal(await page.evaluate(() => window.__bakes), afterB, 'albums seen before are reused');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.npo-bg canvas.show').length), 1);
    await ctx.close();
  } finally { await s.close(); }
});

const AUDIO_SPOT_VIEWS = [['800x1280', { width: 800, height: 1280 }], ['390x844', PHONE]];
for (const [name, viewport] of AUDIO_SPOT_VIEWS) {
  test(`at ${name} the same pieces fit: art, text, bar, one row of buttons, the room pill; no volume slider; nothing overflows`, { skip }, async () => {
    const s = await stack('playing');
    try {
      const { ctx, page, errors } = await open(s, { viewport });
      await overlayUp(page);
      await sleep(600);
      const g = await page.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect().toJSON();
        return { panel: r('.npo-panel'), art: r('.npo-art'), t: r('.npo-t'), a: r('.npo-a'), sp: r('[data-sp]'), bar: r('[data-bar]'), time: r('.npo-time'), shuffle: r('[data-npo-shuffle]'), repeat: r('[data-npo-repeat]'), pp: r('[data-npo-pp]'), room: r('[data-npo-rooms]'), vol: document.querySelectorAll('[data-npo-vol], #npo [data-vol]').length, scroll: document.documentElement.scrollWidth, vh: innerHeight };
      });
      assert.ok(g.art.width >= 200 && Math.abs(g.art.width - g.art.height) < 2, JSON.stringify(g.art));
      assert.ok(g.art.bottom <= g.t.top && g.t.bottom <= g.a.top + 2 && g.a.bottom <= g.sp.top + 2, 'art, title, artist and the mark stack');
      assert.ok(g.sp.bottom <= g.time.top && g.time.bottom <= g.bar.bottom, 'then the time and the bar');
      assert.ok(Math.abs(g.time.right - g.bar.right) <= 2, 'the time is right-aligned over the bar');
      assert.ok(g.bar.bottom <= g.pp.top + 4 && g.pp.bottom <= g.room.top + 4, 'the buttons, then the room pill');
      assert.ok(g.shuffle.left >= g.panel.left && g.repeat.right <= g.panel.right && g.room.right <= g.panel.right, 'everything is inside the panel');
      assert.ok(Math.abs(g.room.left - g.bar.left) <= 12, 'the room pill is at the left');
      assert.equal(g.vol, 0);
      assert.ok(g.scroll <= viewport.width && g.panel.bottom <= g.vh);
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });
}

const ECHO_DOT = 'media_player.family_room_echo_dot';
const gone = (page) => page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; });

test('the pop-up shows only while something plays: a pause by hand holds it for 60 seconds, then it goes; stopped closes it at once', { skip }, async () => {
  const s = await stack('playing');
  try {
    const { ctx, page } = await open(s, { clock: true });
    await overlayUp(page);
    await page.waitForTimeout(450);
    s.mock.setState(SPOT, { state: 'paused' });
    await page.waitForTimeout(300);
    assert.equal(await gone(page), false, 'a pause by hand keeps it up');
    await page.clock.fastForward(30000);
    await page.waitForTimeout(150);
    assert.equal(await gone(page), false, '30 seconds into the pause');
    await page.clock.fastForward(35000);
    await overlayGone(page);
    s.mock.setState(SPOT, { state: 'playing' });
    await overlayUp(page);
    s.mock.setState(SPOT, { state: 'idle' });
    await overlayGone(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('a stale paused Spotify entity (an old album) never opens or keeps the pop-up: the Echo that played something else stops and the pop-up goes', { skip }, async () => {
  const s = await stack('paused');
  try {
    s.mock.setState(SPOT, { state: 'paused', attributes: { media_title: 'Winter Wonderland', media_artist: 'Dolly Parton' } });
    const { ctx, page } = await open(s);
    await sleep(600);
    assert.equal(await gone(page), true, 'paused at load: nothing opens');
    s.mock.setState(ECHO_DOT, { state: 'playing', attributes: { media_title: 'Teri Meri yaari', media_artist: 'Kishore Kumar', supported_features: 5644 | 16384 | 1 | 32 } });
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Teri Meri yaari', 'the live Echo title, not the old album');
    assert.equal(await text(page, '.npo-a'), 'Kishore Kumar');
    s.mock.setState(ECHO_DOT, { state: 'idle', attributes: { media_title: undefined, media_artist: undefined } });
    await overlayGone(page);
    await sleep(500);
    assert.equal(await gone(page), true, 'the stale paused entity does not take its place');
    await ctx.close();
  } finally { await s.close(); }
});

test('an Echo that says playing with an old title and a position written hours ago (the Kitchen) never opens the pop-up; a live Echo does, and goes again once its position stops moving for a minute', { skip }, async () => {
  const s = await stack('idle');
  try {
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Winter Wonderland / Sleigh Ride', media_artist: 'Dolly Parton', supported_features: 5644 | 16384 | 1 | 32, media_position_updated_at: new Date(Date.now() - 7200000).toISOString(), media_position: 40, media_duration: 180 } });
    const { ctx, page } = await open(s, { clock: true });
    await page.waitForTimeout(600);
    assert.equal(await gone(page), true, 'playing, but nothing has moved for two hours');
    s.mock.setState(KITCHEN, { attributes: { media_title: 'Winter Wonderland / Sleigh Ride', media_position_updated_at: new Date(Date.now() - 7100000).toISOString() } });
    await page.waitForTimeout(400);
    assert.equal(await gone(page), true, 'a title rewrite with a hours-old position is still not proof');
    s.mock.setState(ECHO_DOT, { state: 'playing', attributes: { media_title: 'Teri Meri yaari', media_artist: 'Kishore Kumar', supported_features: 5644 | 16384 | 1 | 32 } });
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Teri Meri yaari', 'the live Echo, not the Kitchen');
    await page.clock.fastForward(70000);
    await overlayGone(page);
    await page.clock.fastForward(9000);
    await page.waitForTimeout(200);
    s.mock.setState(ECHO_DOT, { attributes: { media_position: 75, media_position_updated_at: new Date().toISOString() } });
    await overlayUp(page);
    assert.equal(await text(page, '.npo-t'), 'Teri Meri yaari');
    await ctx.close();
  } finally { await s.close(); }
});
