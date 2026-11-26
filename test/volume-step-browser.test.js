'use strict';
// Music volume as steps (v2.9.79). The room picker rows carry a minus, the number and a plus instead of a slider: an Alexa room shows 0 to 10
// and moves one per tap through volume_set (n/10); the Family Room shows the Denon in dB and moves exactly 1 dB per tap, capped at 0 dB, and
// never touches the Echo Dot; Everywhere has no volume at all. A burst of taps sends one volume_set with the final value, and the number
// follows Home Assistant afterwards. A Denon that is off disables its stepper and sends nothing.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENON = 'media_player.denon_avr_s760h';
const DOT = 'media_player.family_room_echo_dot';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const TABLET = { width: 1280, height: 800 };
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
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts };
}

const volCalls = (s) => s.mock.calls.filter((c) => c.service === 'volume_set').map((c) => [c.data.entity_id, c.data.volume_level]);
const overlayUp = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
const openPicker = async (page) => { await page.click('[data-npo-rooms]'); await page.waitForSelector('.pt.vol.in'); await sleep(250); };
const row = (key) => `.po-row[data-pt-row="${key}"] [data-vol]`;
const num = (page, key) => page.$eval(`${row(key)} .vs-n`, (e) => e.textContent);
const tap = (page, key, dir) => page.click(`${row(key)} [data-vs="${dir}"]`);
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('Family Room: the Denon in dB, exactly 1 dB per tap, a burst sends one call, the Echo Dot is never touched, Everywhere has no volume', { skip }, async () => {
  const s = await stack();
  try {
    s.mock.setState(DOT, PLAYING());
    const { ctx, page, posts, errors } = await open(s);
    await overlayUp(page);
    await openPicker(page);
    assert.equal(await page.$(`${row('everywhere')}:not([hidden])`), null, 'no volume control for Everywhere');
    assert.equal(await page.$('.pt [data-vol]:not([hidden]) >> nth=5'), null, 'one stepper per room, five rooms');
    assert.equal(await page.$('.pt .hs'), null, 'no slider anywhere in the picker');
    assert.equal(await num(page, 'family_room'), '-44 dB');
    s.mock.setState(DENON, { attributes: { volume_level: 0.4 } });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '-40 dB', 'family_room');
    const dotBefore = s.mock.states.get(DOT).attributes.volume_level;
    s.mock.calls.length = 0;
    await tap(page, 'family_room', 1);
    assert.equal(await num(page, 'family_room'), '-39 dB', 'the number moves at once');
    await sleep(900);
    assert.deepEqual(volCalls(s), [[DENON, 0.41]], 'one call, exactly 1 dB up');
    assert.equal(await num(page, 'family_room'), '-39 dB');
    s.mock.calls.length = 0;
    for (let i = 0; i < 4; i++) await tap(page, 'family_room', -1);
    assert.equal(await num(page, 'family_room'), '-43 dB');
    await sleep(900);
    assert.equal(volCalls(s).length, 1, 'a burst of taps is one call');
    assert.ok(near(volCalls(s)[0][1], 0.37));
    assert.equal(await num(page, 'family_room'), '-43 dB', 'the number is what Home Assistant reports');
    assert.deepEqual([...new Set(posts.filter((x) => x.action === 'volume').map((x) => x.entity))], [DENON]);
    assert.equal(s.mock.states.get(DOT).attributes.volume_level, dotBefore, 'the Echo Dot keeps its own volume');
    assert.deepEqual(s.mock.calls.filter((c) => c.data.entity_id === DENON && c.service !== 'volume_set'), [], 'nothing else goes to the Denon');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the Denon keeps its half dB, stops at 0 dB, and is disabled while it is off', { skip }, async () => {
  const s = await stack();
  try {
    s.mock.setState(DOT, PLAYING());
    s.mock.setState(DENON, { attributes: { volume_level: 0.495 } });
    const { ctx, page } = await open(s);
    await overlayUp(page);
    await openPicker(page);
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '-30.5 dB', 'family_room');
    s.mock.calls.length = 0;
    await tap(page, 'family_room', 1);
    await sleep(900);
    assert.ok(near(volCalls(s)[0][1], 0.505), `-29.5 dB: ${JSON.stringify(volCalls(s))}`);
    s.mock.setState(DENON, { attributes: { volume_level: 0.8 } });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '0 dB', 'family_room');
    assert.equal(await page.$eval(`${row('family_room')} [data-vs="1"]`, (e) => e.disabled), true, 'no step above 0 dB');
    s.mock.setState(DENON, { state: 'off' });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] [data-vol]`).getAttribute('aria-disabled') === 'true', 'family_room');
    s.mock.calls.length = 0;
    await page.click(`${row('family_room')} [data-vs="-1"]`, { force: true, trial: false }).catch(() => {});
    await sleep(700);
    assert.deepEqual(volCalls(s), [], 'a Denon that is off is never called');
    await ctx.close();
  } finally { await s.close(); }
});

test('an Alexa room: 0 to 10, one per tap through volume_set, a burst sends the last value, 0 and 10 are the ends', { skip }, async () => {
  const s = await stack();
  try {
    s.mock.setState(DOT, PLAYING());
    s.mock.setState(KITCHEN, { attributes: { volume_level: 0.53 } });
    const { ctx, page, errors } = await open(s);
    await overlayUp(page);
    await openPicker(page);
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '5', 'kitchen');
    s.mock.calls.length = 0;
    await tap(page, 'kitchen', 1);
    assert.equal(await num(page, 'kitchen'), '6');
    await sleep(900);
    assert.deepEqual(volCalls(s), [[KITCHEN, 0.6]]);
    s.mock.calls.length = 0;
    for (let i = 0; i < 3; i++) await tap(page, 'kitchen', -1);
    assert.equal(await num(page, 'kitchen'), '3');
    await sleep(900);
    assert.equal(volCalls(s).length, 1);
    assert.ok(near(volCalls(s)[0][1], 0.3));
    assert.equal(await num(page, 'kitchen'), '3');
    s.mock.setState(KITCHEN, { attributes: { volume_level: 0 } });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '0', 'kitchen');
    assert.equal(await page.$eval(`${row('kitchen')} [data-vs="-1"]`, (e) => e.disabled), true);
    s.mock.setState(KITCHEN, { attributes: { volume_level: 1 } });
    await page.waitForFunction((k) => document.querySelector(`.po-row[data-pt-row="${k}"] .vs-n`).textContent === '10', 'kitchen');
    assert.equal(await page.$eval(`${row('kitchen')} [data-vs="1"]`, (e) => e.disabled), true);
    assert.equal(await page.$eval(`${row('kitchen')} .vs-n`, (e) => getComputedStyle(e).fontStyle), 'normal');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/volume-picker.png` });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
