'use strict';
// v2.9.317: sound and PTZ in a camera's large view. The server half runs against a stand-in Home Assistant; the browser half drives the
// tablet and the phone with a made-up WebRTC stream that has a picture and sound. Nothing here can reach a real camera.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createPtz, parsePtz } = require('../lib/ptz');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(40); } assert.fail(what); };
const FRONT = 'camera.front_door_fluent'; const TELE = 'camera.front_door_telephoto_fluent'; const E1 = 'camera.driveway_fluent';

// Two Reolinks as Home Assistant lists them: a TrackMix (speed, zoom, two lenses) and an E1 whose buttons go by another name.
function reolinks({ audio = 'on' } = {}) {
  const entities = []; const states = [];
  const add = (device, id, key, state = 'unknown', attributes = {}) => { entities.push({ entity_id: id, platform: 'reolink', device_id: device, translation_key: key, disabled_by: null, hidden_by: null, area_id: null }); states.push({ entity_id: id, state, attributes }); };
  for (const [dev, n] of [['d1', 'front_door'], ['d2', 'mikey']]) {
    for (const d of ['left', 'right', 'up', 'down']) add(dev, `button.${n}_ptz_${d}`, `ptz_${d}`, 'unknown', dev === 'd1' ? { supported_features: 2 } : {});
    add(dev, `button.${n}_ptz_stop`, 'ptz_stop'); add(dev, `button.${n}_guard_go_to`, 'guard_go_to');
    add(dev, `switch.${n}_record_audio`, 'record_audio', dev === 'd1' ? audio : 'on');
  }
  add('d1', 'number.front_door_zoom', 'zoom', '1100', { min: 1000, max: 6000, step: 1 });
  add('d1', FRONT, 'sub', 'idle'); add('d1', TELE, 'telephoto_sub', 'idle'); add('d2', E1, 'sub', 'idle');
  return { entities, states };
}
function unit(o = {}) {
  const r = reolinks(o); const calls = [];
  const ha = { registries: { entities: r.entities }, states: new Map(r.states.map((s) => [s.entity_id, s])),
    async callService(d, s, b) { calls.push(`${d}.${s} ${b.entity_id}${b.speed ? ` @${b.speed}` : ''}${b.value ? ` =${b.value}` : ''}`); if (o.slow) await sleep(o.slow); if (o.fail && o.fail(calls)) throw new Error('no'); return true; } };
  return { ha, calls, ptz: createPtz({ ha, log: { warn() {} }, holdMs: 120 }) };
}

test('parsePtz takes only the four shapes', () => {
  assert.deepEqual(parsePtz({ action: 'move', dir: 'left' }), { action: 'move', dir: 'left' });
  assert.deepEqual(parsePtz({ action: 'zoom', value: 2 }), { action: 'zoom', value: 2 });
  for (const bad of [null, [], {}, { action: 'move' }, { action: 'move', dir: 'calibrate' }, { action: 'stop', entity: 'lock.x' }, { action: 'zoom', value: '2' }, { action: 'zoom', value: NaN }, { action: 'calibrate' }]) assert.equal(parsePtz(bad), null);
});

test('what a camera can do comes from its own device', () => {
  const { ptz } = unit({ audio: 'off' });
  assert.deepEqual(ptz.info(FRONT), { soundOff: true, ptz: { home: true, zoom: { value: 1.1, max: 6, cam: TELE } } });
  assert.deepEqual(ptz.info(E1), { ptz: { home: true } });
  assert.deepEqual(ptz.info('camera.nest'), {});
});

test('a move is sent once however long it is held, slowly where the camera has a speed, and the right buttons are pressed', async () => {
  const { ptz, calls } = unit();
  for (let i = 0; i < 4; i++) { assert.equal((await ptz.handle(FRONT, { action: 'move', dir: 'left' })).ok, true); await sleep(60); }
  await ptz.handle(FRONT, { action: 'stop' });
  await sleep(200);
  assert.deepEqual(calls, ['reolink.ptz_move button.front_door_ptz_left @20', 'button.press button.front_door_ptz_stop']);
  calls.length = 0;
  await ptz.handle(E1, { action: 'move', dir: 'up' }); await ptz.handle(E1, { action: 'stop' });
  assert.deepEqual(calls, ['button.press button.mikey_ptz_up', 'button.press button.mikey_ptz_stop']);
});

test('a camera nobody is holding is stopped; a stop waits for its move and is asked again if it fails; shutting down stops it', async () => {
  const a = unit();
  await a.ptz.handle(E1, { action: 'move', dir: 'up' });
  await sleep(250);
  assert.equal(a.calls.at(-1), 'button.press button.mikey_ptz_stop');
  const b = unit({ slow: 40 });
  await Promise.all([b.ptz.handle(E1, { action: 'move', dir: 'up' }), b.ptz.handle(E1, { action: 'stop' })]);
  assert.deepEqual(b.calls.map((c) => c.split('_').pop()), ['up', 'stop']);
  const c = unit({ fail: (all) => all.length === 2 });
  await c.ptz.handle(E1, { action: 'move', dir: 'up' });
  assert.equal((await c.ptz.handle(E1, { action: 'stop' })).ok, true);
  assert.equal(c.calls.length, 3);
  const d = unit();
  await d.ptz.handle(FRONT, { action: 'move', dir: 'down' });
  await d.ptz.stopAll();
  assert.equal(d.calls.at(-1), 'button.press button.front_door_ptz_stop');
});

test('zoom stays inside the lens; a camera without one says no', async () => {
  const { ptz, calls } = unit();
  for (const v of [2.5, 99, -4]) await ptz.handle(FRONT, { action: 'zoom', value: v });
  assert.deepEqual(calls.map((c) => c.split('=')[1]), ['2500', '6000', '1000']);
  assert.equal((await ptz.handle(E1, { action: 'zoom', value: 2 })).status, 404);
  assert.equal((await ptz.handle('camera.nest', { action: 'stop' })).status, 404);
});

// ---------- in a browser ----------
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
let mockHa; let app; let base; let browser; let home;
before(async () => {
  if (skip) return;
  home = reolinks({ audio: 'on' });
  const made = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  const fx = withLiveShape(made.fx);
  const ids = new Set(home.entities.map((e) => e.entity_id));
  const had = new Map(fx.states.map((s) => [s.entity_id, s]));
  const now = new Date().toISOString();
  fx.states = [...fx.states.filter((s) => !ids.has(s.entity_id)), ...home.states.map((s) => ({ last_changed: now, last_updated: now, context: {}, ...s, attributes: { ...((had.get(s.entity_id) || {}).attributes || {}), ...s.attributes } }))];
  fx.entities = [...fx.entities.filter((e) => !ids.has(e.entity_id)), ...home.entities];
  mockHa = await startMockHa({ simulate: false, fixtures: fx, cameras: { ...made.cameraTypes, [FRONT]: { types: ['web_rtc'], still: 'real' }, [TELE]: { types: ['web_rtc'], still: 'real' }, [E1]: { types: [], still: 'real' } } });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, log: { log() {}, warn() {}, error() {} } });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { if (browser) await browser.close(); if (app) await app.close(); if (mockHa) await mockHa.close(); });

async function open(opts, path) {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(() => { // a peer connection whose far end is a moving canvas and a tone
    window.RTCPeerConnection = class {
      constructor() { this.connectionState = 'new'; this.iceGatheringState = 'complete'; }
      createDataChannel() {} addTransceiver() {} async addIceCandidate() {}
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription() {
        const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); let n = 0;
        this.t = setInterval(() => { g.fillStyle = `hsl(${n += 5} 60% 40%)`; g.fillRect(0, 0, 320, 180); g.fillStyle = '#fff'; g.fillRect(n % 320, 60, 40, 40); }, 50);
        const a = new AudioContext(); const o = a.createOscillator(); const to = a.createMediaStreamDestination(); o.connect(to); o.start();
        for (const track of [...to.stream.getTracks(), ...c.captureStream(20).getTracks()]) this.ontrack({ track, streams: [] });
        this.connectionState = 'connected'; this.onconnectionstatechange();
      }
      close() { clearInterval(this.t); this.connectionState = 'closed'; }
    };
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return { ctx, page, errors };
}
const sent = () => mockHa.calls.filter((c) => /^(button|reolink|number)$/.test(c.domain)).map((c) => `${c.service} ${c.data.entity_id}${c.data.value ? ` =${c.data.value}` : ''}`);

async function drive(page, big, closeIt) {
  await page.waitForSelector('.cc-pad');
  await page.waitForFunction((q) => { const v = document.querySelector(`${q} video`); return v && v.readyState >= 2 && !document.querySelector('.cc-snd').hidden; }, big);
  const muted = () => page.evaluate((q) => document.querySelector(`${q} video`).muted, big);
  assert.equal(await muted(), true, 'silent until asked');
  await page.click('.cc-snd');
  assert.equal(await muted(), false);
  assert.equal(await page.evaluate((q) => document.querySelector(`${q} video`).srcObject.getAudioTracks().length, big), 1);
  // every control is on the screen and none lies over another
  const clash = await page.evaluate(() => { const r = [...document.querySelectorAll('.cc-b, .cm.big .sx, .px-full-x i')].filter((b) => !b.hidden).map((b) => b.getBoundingClientRect()); const bad = [];
    r.forEach((a, i) => { if (a.left < 0 || a.top < 0 || a.right > innerWidth || a.bottom > innerHeight) bad.push('off'); r.slice(i + 1).forEach((b) => { if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push('over'); }); }); return bad; });
  assert.deepEqual(clash, []);
  mockHa.calls.length = 0;
  const b = await page.locator('.cc-left').boundingBox();
  await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down(); await sleep(1300); await page.mouse.up();
  await until(() => sent().length === 2, 'moved and stopped');
  assert.deepEqual(sent(), ['ptz_move button.front_door_ptz_left', 'press button.front_door_ptz_stop']);
  await page.click('.cc-home');
  await until(() => sent().at(-1) === 'press button.front_door_guard_go_to', 'home');
  const before0 = await page.evaluate((q) => document.querySelector(`${q} video`).srcObject.id, big);
  await page.click('[data-z="1"]');
  await until(() => sent().at(-1) === 'set_value number.front_door_zoom =1500', 'zoomed');
  await page.waitForFunction(([q, was]) => { const v = document.querySelector(`${q} video`); return v.srcObject && v.srcObject.id !== was && v.readyState >= 2; }, [big, before0]);
  assert.equal(await muted(), false, 'the second lens keeps the sound on');
  await page.click('[data-z="-1"]');
  await until(() => sent().at(-1) === 'set_value number.front_door_zoom =1000', 'zoomed out');
  // closing while an arrow is down lets go of the camera
  await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down();
  await until(() => sent().at(-1) === 'ptz_move button.front_door_ptz_left', 'held');
  await closeIt();
  await until(() => sent().at(-1) === 'press button.front_door_ptz_stop', 'stopped by closing');
  await page.mouse.up();
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('video')].every((v) => v.muted)), true, 'the tiles are silent');
  assert.equal(await page.locator('.cc').count(), 0);
}

test('tablet: sound, arrows, home and zoom in the large view', { skip, timeout: 60000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 853, height: 533 } }, '/?tablet');
  await page.waitForFunction(() => document.querySelector('.strip, .page'));
  const show = () => page.evaluate(async (id) => { const u = performance.getEntriesByType('resource').map((r) => r.name).find((n) => /\/js\/cameras\.js$/.test(n)); const m = await import(u); m.openCameras(); document.querySelector(`.strip .cm[data-id="${id}"]`).click(); }, FRONT);
  await until(() => page.evaluate((id) => performance.getEntriesByType('resource').some((r) => /\/js\/cameras\.js$/.test(r.name)) && !!id, FRONT), 'the camera code loaded');
  await sleep(800);
  await show();
  await drive(page, '.cm.big', () => page.keyboard.press('Escape'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the same, upright and turned; the sound choice is kept; a microphone that is off says so', { skip, timeout: 90000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, '/mobile#smarthome/security');
  const tile = page.locator(`[data-sec] [data-cam="${FRONT}"]`);
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await drive(page, '.px-full', () => page.keyboard.press('Escape'));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => localStorage.setItem('sh.cam.sound', '0'));
  await tile.click();
  await drive(page, '.px-full', () => page.keyboard.press('Escape'));
  await page.setViewportSize({ width: 390, height: 844 });
  app.ha.states.get('switch.front_door_record_audio').state = 'off';
  await tile.click();
  await page.waitForSelector('.cc-pad');
  assert.equal(await page.evaluate(() => document.querySelector('.px-full video').muted), false, 'on, as it was left');
  await page.waitForFunction(() => !document.querySelector('.cc-snd').hidden);
  await page.click('.cc-snd');
  assert.match(await page.locator('.cc-say').innerText(), /microphone is turned off/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
