'use strict';
// The Music volume slider for the Family Room: the Echo Dot feeds the Denon, so with that room alone the slider drives the
// receiver (media_player.volume_set on media_player.denon_avr_s760h, position from its volume_level) and never the Echo's
// own volume. Other rooms and Everywhere keep their Echo volume. A Denon that is off or unavailable disables the slider and
// nothing is called. In the full-screen Now Playing the slider is on the Family Room row of the room picker. Also: the room name and its icon sit centered above the bar in the mini player.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');

const path = require('path');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENON = 'media_player.denon_avr_s760h';
const LIVING = 'media_player.family_room_echo';
const DOT = 'media_player.family_room_echo_dot';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const OFFICE = 'media_player.office_show_2';
const BASEMENT = 'media_player.study';
const ECHOS = [LIVING, DOT, KITCHEN, OFFICE, BASEMENT];
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.SHOT_DIR || '';
const PLAYING = (extra = {}) => ({ state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', supported_features: 5644 | 16384 | 1 | 32, ...extra } });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, viewport = TABLET) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US', ...(viewport.width < 700 ? { hasTouch: true } : {}) });
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts };
}

const openMusic = async (page) => { await openPill(page, 'audio'); await page.waitForSelector('.sheet.audio'); await sleep(350); };
const volCalls = (s) => s.mock.calls.filter((c) => c.service === 'volume_set').map((c) => [c.data.entity_id, c.data.volume_level]);
const overlayUp = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
const openPicker = async (page) => { await page.click('[data-npo-rooms]'); await page.waitForSelector('.pt.vol.in'); await sleep(250); };
const rowBar = (key) => `.po-row[data-pt-row="${key}"] [data-vol]`;
const rowNow = (page, key) => page.$eval(rowBar(key), (e) => e.getAttribute('aria-valuenow'));
async function slideRow(page, key, f) {
  const r = await page.$eval(rowBar(key), (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(r.x + r.width * f, r.y + r.height / 2);
  await sleep(600);
}
async function slide(page, host, f) {
  const r = await page.$eval(`${host} [data-vol]`, (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(r.x + r.width * f, r.y + r.height / 2);
  await sleep(600);
}

test('Family Room alone: the mini player slider reads the Denon and sets it through volume_set; the Echo Dot is never touched; the Denon is never switched', { skip: 'v2.9.37: the player bar has no volume; per-room volume lives in the room picker' }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts, errors } = await open(s);
    await openMusic(page);
    s.mock.setState(DOT, PLAYING());
    await page.waitForFunction(() => !document.querySelector('[data-np-vol]').hidden);
    await page.waitForFunction(() => document.querySelector('[data-np-vol] [data-vol]').getAttribute('aria-valuenow') === '36');
    assert.equal(await page.$eval('[data-np-vol] [data-vol]', (e) => e.getAttribute('aria-disabled') !== 'true'), true);
    const dotBefore = s.mock.states.get(DOT).attributes.volume_level;
    s.mock.calls.length = 0;
    await slide(page, '[data-np-vol]', 0.8);
    const v = posts.filter((x) => x.action === 'volume');
    assert.ok(v.length > 0);
    assert.deepEqual([...new Set(v.map((x) => x.entity))], [DENON]);
    const calls = volCalls(s);
    assert.deepEqual([...new Set(calls.map((c) => c[0]))], [DENON], 'volume_set on the Denon only');
    assert.ok(Math.abs(s.mock.states.get(DENON).attributes.volume_level - 0.8) < 0.05);
    assert.equal(s.mock.states.get(DOT).attributes.volume_level, dotBefore, 'the Echo keeps its own volume');
    assert.deepEqual(s.mock.calls.filter((c) => c.data.entity_id === DENON && c.service !== 'volume_set'), [], 'nothing else is sent to the Denon');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Family Room in the room picker of the full-screen Now Playing: the row steps the Denon in dB, and a Denon level changed elsewhere moves the number', { skip }, async () => {
  const s = await stack();
  try {
    s.mock.setState(DOT, PLAYING());
    const { ctx, page, posts } = await open(s);
    await overlayUp(page);
    assert.equal(await page.$('[data-npo-vol]'), null, 'no volume control on the full-screen view');
    await openPicker(page);
    const nowTxt = (k) => `document.querySelector('.po-row[data-pt-row="${k}"] .vs-n').textContent`;
    await page.waitForFunction(() => document.querySelector('.po-row[data-pt-row="family_room"] .vs-n').textContent === '-44 dB');
    s.mock.setState(DENON, { attributes: { volume_level: 0.5 } });
    await page.waitForFunction(() => document.querySelector('.po-row[data-pt-row="family_room"] .vs-n').textContent === '-30 dB');
    s.mock.calls.length = 0;
    await page.click('.po-row[data-pt-row="family_room"] [data-vs="-1"]');
    await sleep(900);
    assert.deepEqual([...new Set(posts.filter((x) => x.action === 'volume').map((x) => x.entity))], [DENON]);
    assert.deepEqual([...new Set(volCalls(s).map((c) => c[0]))], [DENON]);
    assert.ok(Math.abs(s.mock.states.get(DENON).attributes.volume_level - 0.49) < 1e-9);
    assert.equal(await page.evaluate(`${nowTxt('family_room')}`), '-31 dB');
    await ctx.close();
  } finally { await s.close(); }
});

test('other rooms keep their own Echo volume and never touch the Denon; Everywhere is unchanged: every playing Echo, Dot included, through its own volume_set', { skip: 'v2.9.37: the player bar has no volume; per-room volume lives in the room picker' }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts } = await open(s);
    await openMusic(page);
    s.mock.setState(KITCHEN, PLAYING());
    await page.waitForFunction(() => !document.querySelector('[data-np-vol]').hidden);
    s.mock.calls.length = 0;
    await slide(page, '[data-np-vol]', 0.3);
    assert.deepEqual([...new Set(volCalls(s).map((c) => c[0]))], [KITCHEN]);
    assert.deepEqual([...new Set(posts.filter((x) => x.action === 'volume').map((x) => x.entity))], [KITCHEN]);
    s.mock.setState(KITCHEN, { state: 'idle' });
    s.mock.setState(BASEMENT, PLAYING());
    await sleep(300);
    s.mock.calls.length = 0;
    await slide(page, '[data-np-vol]', 0.6);
    assert.deepEqual([...new Set(volCalls(s).map((c) => c[0]))], [BASEMENT]);

    for (const id of ECHOS) s.mock.setState(id, PLAYING());
    await sleep(400);
    s.mock.calls.length = 0;
    await slide(page, '[data-np-vol]', 0.7);
    assert.deepEqual([...new Set(volCalls(s).map((c) => c[0]))].sort(), [...ECHOS].sort(), 'Everywhere moves every Echo, the Dot on its own');
    for (const id of ECHOS) assert.ok(Math.abs(s.mock.states.get(id).attributes.volume_level - 0.7) < 0.05, id);
    assert.equal(s.mock.states.get(DENON).attributes.volume_level, 0.36, 'the Denon is not touched');
    await ctx.close();
  } finally { await s.close(); }
});

test('Denon off or unavailable: the Family Room slider is disabled and a tap or a key press calls nothing; it works again when the Denon is back', { skip }, async () => {
  const s = await stack();
  try {
    s.mock.setState(DENON, { state: 'off' });
    const { ctx, page, posts } = await open(s);
    await openMusic(page);
    s.mock.setState(DOT, PLAYING());
    await page.waitForFunction(() => !document.querySelector('[data-np-vol]').hidden);
    await page.waitForFunction(() => document.querySelector('[data-np-vol] [data-vol]').getAttribute('aria-disabled') === 'true');
    assert.equal(await page.$eval('[data-np-vol] [data-vol]', (e) => e.classList.contains('dis')), true);
    s.mock.calls.length = 0;
    posts.length = 0;
    const r = await page.$eval('[data-np-vol] [data-vol]', (e) => e.getBoundingClientRect().toJSON());
    await page.mouse.click(r.x + r.width * 0.5, r.y + r.height / 2).catch(() => {});
    await page.$eval('[data-np-vol] [data-vol]', (e) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    await sleep(600);
    assert.deepEqual(posts.filter((x) => x.action === 'volume'), []);
    assert.deepEqual(s.mock.calls.filter((c) => c.service === 'volume_set' || c.data.entity_id === DENON), [], 'no call at all');
    assert.equal(s.mock.states.get(DENON).state, 'off', 'never switched on from the slider');

    s.mock.setState(DENON, { state: 'unavailable' });
    await sleep(400);
    assert.equal(await page.$eval('[data-np-vol] [data-vol]', (e) => e.getAttribute('aria-disabled')), 'true');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.reload();
    await overlayUp(page);
    await openPicker(page);
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] [data-vol]`).getAttribute('aria-disabled') === 'true', 'family_room');
    s.mock.calls.length = 0;
    await slideRow(page, 'family_room', 0.5);
    assert.deepEqual(s.mock.calls.filter((c) => c.service === 'volume_set'), [], 'the picker row is disabled too');
    assert.equal(s.mock.states.get(DENON).state, 'unavailable', 'never switched on from the picker');

    s.mock.setState(DENON, { state: 'on', attributes: { volume_level: 0.4 } });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] [data-vol]`).getAttribute('aria-disabled') === 'false', 'family_room');
    await slideRow(page, 'family_room', 0.9);
    assert.deepEqual([...new Set(volCalls(s).map((c) => c[0]))], [DENON]);
    await ctx.close();
  } finally { await s.close(); }
});

async function centeredAbove(page, room, bar) {
  return page.evaluate(([a, b]) => {
    const ra = document.querySelector(a).getBoundingClientRect();
    const rb = document.querySelector(b).getBoundingClientRect();
    const icon = document.querySelector(a).querySelector('svg, .eq');
    const ri = icon.getBoundingClientRect();
    return { gap: rb.top - ra.bottom, dx: Math.abs((ra.left + ra.right) / 2 - (rb.left + rb.right) / 2), iconInside: ri.left >= ra.left - 1 && ri.right <= ra.right + 1 && ri.width > 0, roomBottom: ra.bottom, barTop: rb.top, shown: ra.width > 0 };
  }, [room, bar]);
}

for (const [name, view] of [['tablet-1280x800', TABLET], ['phone-390x844', PHONE]]) {
  test(`Family Room active at ${name}: the room name and its icon sit at the top of the Music panel and at the top center of Now Playing`, { skip }, async () => {
    const s = await stack();
    try {
      const { ctx, page, errors } = await open(s, view);
      await openMusic(page);
      s.mock.setState(DOT, PLAYING({ friendly_name: 'Family room Echo Dot' }));
      await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Midnight City' && !document.querySelector('[data-np-vol]').hidden);
      await sleep(400);
      assert.equal(await page.$eval('.mn-room span:last-child', (e) => e.textContent), 'Family Room');
      assert.equal(await page.$eval('.mn-room', (e) => e.getClientRects().length), 0, 'the player bar has no room chip; Now Playing holds it');
      assert.equal(await page.$eval('.mn-a', (e) => /Family Room/.test(e.textContent)), false, 'no longer beside the artist');
      assert.equal(await page.evaluate(() => { const m = document.querySelector('.au-np').getBoundingClientRect(); const sh = document.querySelector('.sheet.audio').getBoundingClientRect(); return m.bottom <= sh.bottom && m.left >= sh.left; }), true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-family-room-mini-player.png`) });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.sheet', { state: 'detached' });
      await page.reload();
      await overlayUp(page);
      await sleep(500);
      assert.match(await page.$eval('[data-npo-rooms]', (e) => e.textContent), /Family Room/);
      assert.equal(await page.$('[data-npo-vol]'), null, 'the volume lives in the room picker');
      const g2 = await page.evaluate(() => {
        const room = document.querySelector('[data-npo-rooms]').getBoundingClientRect();
        const panel = document.querySelector('.npo-panel').getBoundingClientRect();
        const art = document.querySelector('.npo-art').getBoundingClientRect();
        const icon = document.querySelector('[data-npo-rooms] .eq').getBoundingClientRect();
        return { mid: ((room.left + room.right) / 2) - ((panel.left + panel.right) / 2), top: room.top - panel.top, iconInside: icon.left >= room.left - 1 && icon.right <= room.right + 1 && icon.width > 0, inside: room.right <= panel.right && room.left >= panel.left, aboveArt: room.bottom < art.top };
      });
      assert.ok(Math.abs(g2.mid) <= 4, `the room name sits at the top center (${g2.mid}px)`);
      assert.ok(g2.top >= 8 && g2.top < 40, `near the top (${g2.top}px)`);
      assert.equal(g2.aboveArt, true);
      assert.equal(g2.iconInside, true);
      assert.equal(g2.inside, true);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-family-room-now-playing.png`) });
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });
}
