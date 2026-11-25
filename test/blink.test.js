'use strict';
// The live build blinked: camera tiles refreshed and the whole app flashed. These tests drive a real browser at 1280x800
// against an in-process server whose Home Assistant is the mock, under the conditions of a busy home: bursts of
// state_changed events, camera attribute churn, registry events, new entities, and the 4 minute WebRTC renewal.
// Skipped without playwright-core or Chrome.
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
const { makeStateFixtures, withHomeCameras } = require('../lib/state-fixture');
const { FAKE_RTC } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAMS = ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent', 'camera.driveway_fluent'];
const ISLAND = 'light.kitchen_island_lights';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx, cameraTypes } = withHomeCameras(base, { clear: 'both' });
  const cameras = {
    ...Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: ['web_rtc'], still: 'real' }])),
    ...Object.fromEntries(Object.keys(cameraTypes).map((id) => [id, { types: ['hls', 'web_rtc'], still: 'real' }])),
  };
  const mock = await startMockHa({ simulate: false, fixtures: fx, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

// Counts element nodes added to or removed from the page, by where, and keeps identities of the nodes that must persist.
const WATCH = () => {
  window.__muts = [];
  const start = () => {
    new MutationObserver((list) => {
      for (const m of list) {
        for (const n of m.removedNodes) if (n.nodeType === 1) window.__muts.push({ op: '-', node: `${n.tagName}.${n.className}`, in: (m.target.closest && m.target.closest('.strip, .plate, .head, .side, .rn')?.className) || 'other', id: n.dataset && n.dataset.id });
        for (const n of m.addedNodes) if (n.nodeType === 1) window.__muts.push({ op: '+', node: `${n.tagName}.${n.className}`, in: (m.target.closest && m.target.closest('.strip, .plate, .head, .side, .rn')?.className) || 'other', id: n.dataset && n.dataset.id });
      }
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
};

const SAMPLER = () => {
  window.__holdAdds = [];
  const watchHold = () => new MutationObserver((list) => {
    for (const m of list) if (m.target.classList.contains('holding') && !(m.oldValue || '').includes('holding')) window.__holdAdds.push(m.target.dataset.id);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true });
  if (document.body) watchHold(); else document.addEventListener('DOMContentLoaded', watchHold);
  window.__blank = [];
  window.__holdSeen = 0;
  window.__samples = 0;
  const tick = () => {
    for (const cm of document.querySelectorAll('.strip .cm.ok')) {
      window.__samples += 1;
      const v = cm.querySelector('video');
      const hold = cm.querySelector('canvas.hold');
      const holdOn = hold && Number(getComputedStyle(hold).opacity) > 0.5;
      if (holdOn) window.__holdSeen += 1;
      if (cm.classList.contains('vid') && !holdOn && !(v.readyState >= 2 && v.videoWidth > 0 && v.srcObject)) window.__blank.push([cm.dataset.id, v.readyState, !!v.srcObject, Math.round(performance.now())]);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

async function open(s, { clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(FAKE_RTC);
  await ctx.addInitScript(WATCH);
  await ctx.addInitScript(SAMPLER);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (clock) await page.clock.install();
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'cameras');
  await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok.vid').length === 4, null, { timeout: 20000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.strip .cm.vid video')].every((v) => v.readyState >= 2 && !v.paused), null, { timeout: 8000 });
  await sleep(800);
  await page.evaluate((ids) => {
    window.__muts.length = 0;
    window.__nodes = { tiles: [...document.querySelectorAll('.plate .gang[data-id]')], videos: ids.map((id) => document.querySelector(`.strip .cm[data-id="${id}"] video`)), cams: ids.map((id) => document.querySelector(`.strip .cm[data-id="${id}"]`)), strip: document.querySelector('.strip'), sections: [...document.querySelectorAll('.rn, .plate')], pills: [...document.querySelectorAll('.nr')] };
    window.__pc0 = window.__pcs.length;
    window.__blank.length = 0;
  }, CAMS);
  return { ctx, page, errors };
}

const same = (page) => page.evaluate((ids) => {
  const n = window.__nodes;
  return {
    videos: ids.every((id, i) => document.querySelector(`.strip .cm[data-id="${id}"] video`) === n.videos[i]),
    cams: ids.every((id, i) => document.querySelector(`.strip .cm[data-id="${id}"]`) === n.cams[i]),
    strip: document.querySelector('.strip') === n.strip,
    sections: [...document.querySelectorAll('.rn, .plate')].every((e, i) => e === n.sections[i]) && document.querySelectorAll('.rn, .plate').length === n.sections.length,
    tiles: n.tiles.every((t) => document.querySelector(`.plate .gang[data-id="${t.dataset.id}"]`) === t),
    pills: [...document.querySelectorAll('.nr')].every((e, i) => e === n.pills[i]),
    pcs: window.__pcs.length - window.__pc0,
    playing: n.videos.every((v) => !v.paused && v.readyState >= 2),
    closed: window.__pcs.slice(0, window.__pc0).filter((p) => p.closed).length,
  };
}, CAMS);

test('a burst of unrelated state_changed events (50/s for 10 s) touches no camera, paddle, panel row or room name', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const ids = [...s.mock.states.keys()].filter((i) => /^(sensor|switch|binary_sensor)\./.test(i) && i !== 'switch.kitchen_table_panel_sound' && i !== 'switch.kitchen_show_do_not_disturb').slice(0, 300);
    let n = 0; let sent = 0; const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
      for (let i = 0; i < 5; i++) { const id = ids[(n++) % ids.length]; s.mock.setState(id, { state: id.startsWith('sensor') ? String(n) : (s.mock.states.get(id).state === 'on' ? 'off' : 'on') }); sent += 1; }
      await sleep(100);
    }
    await sleep(400);
    assert.ok(sent >= 450, `sent ${sent}`);
    const r = await same(page);
    assert.deepEqual(r, { videos: true, cams: true, strip: true, sections: true, tiles: true, pills: true, pcs: 0, playing: true, closed: 0 });
    const muts = await page.evaluate(() => window.__muts);
    assert.deepEqual(muts, [], 'no element was added or removed anywhere');
    assert.deepEqual(await page.evaluate(() => window.__blank), []);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('camera attribute churn (token rotation) and registry or new-entity events restart nothing and re-render nothing', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    const clear = ['camera.front_door_fluent', 'camera.driveway_fluent'];
    for (let i = 0; i < 40; i++) {
      for (const c of clear) s.mock.setState(c, { attributes: { access_token: `rot${i}${c}`, entity_picture: `/api/camera_proxy/${c}?token=rot${i}` } });
      if (i % 4 === 0) s.mock.emitRegistry('entity_registry_updated', { action: 'update', entity_id: ISLAND });
      if (i % 8 === 0) s.mock.addEntity({ entity_id: `sensor.churn_${i}`, state: '1', attributes: { friendly_name: `Churn ${i}` } });
      await sleep(80);
    }
    for (let i = 0; i < 6; i++) { for (const c of clear) s.mock.setState(c, { state: i % 2 ? 'idle' : 'streaming' }); await sleep(150); }
    await sleep(600);
    assert.deepEqual(await same(page), { videos: true, cams: true, strip: true, sections: true, tiles: true, pills: true, pcs: 0, playing: true, closed: 0 });
    assert.deepEqual(await page.evaluate(() => window.__muts), []);
    assert.deepEqual(await page.evaluate(() => window.__blank), []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a forced 4 minute renewal swaps every stream with the last frame layered, never an empty tile', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { clock: true });
    await page.evaluate(() => { window.__rtcDelay = 700; window.__holdSeen = 0; window.__holdAdds.length = 0; });
    await page.clock.fastForward('04:05');
    await page.waitForFunction(() => window.__pcs.length - window.__pc0 >= 4, null, { timeout: 15000 });
    await page.waitForFunction(() => window.__pcs.slice(0, window.__pc0).every((p) => p.closed), null, { timeout: 15000 });
    await sleep(1200);
    const r = await same(page);
    assert.equal(r.videos, true, 'the same <video> elements');
    assert.equal(r.cams, true);
    assert.equal(r.pcs, 4, 'one new connection per camera');
    assert.equal(r.closed, 4, 'the old ones are closed');
    assert.equal(r.playing, true);
    const blank = await page.evaluate(() => window.__blank);
    assert.deepEqual(blank, [], 'no frame with an empty tile');
    assert.deepEqual((await page.evaluate(() => window.__holdAdds)).sort(), [...CAMS].sort(), 'the last-frame layer went up once per tile during the swap');
    assert.equal(await page.$$eval('.strip .cm.holding', (e) => e.length), 0, 'and it is gone once the new stream shows');
    assert.deepEqual(await page.evaluate(() => window.__muts.filter((m) => m.in !== 'other' || m.node.startsWith('VIDEO'))), []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a reconnect keeps the last frame under the tile and crossfades to the new stream', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await page.evaluate(() => { window.__rtcDelay = 800; window.__holdAdds.length = 0; window.__pcs.slice(0, window.__pc0).forEach((p) => { p.connectionState = 'failed'; p.onconnectionstatechange(); }); });
    await page.waitForFunction(() => window.__pcs.length - window.__pc0 >= 4, null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok.vid:not(.holding)').length === 4, null, { timeout: 15000 });
    await sleep(500);
    assert.deepEqual(await page.evaluate(() => window.__blank), []);
    assert.deepEqual((await page.evaluate(() => window.__holdAdds)).sort(), [...CAMS].sort());
    assert.equal((await same(page)).videos, true);
    await ctx.close();
  } finally { await s.close(); }
});

test('toggling one light patches only that paddle', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await page.evaluate(() => {
      window.__chars = [];
      new MutationObserver((list) => { for (const m of list) window.__chars.push((m.target.closest ? m.target : m.target.parentElement).closest('.gang, .nr, .strip, .head')?.dataset?.id || ((m.target.closest ? m.target : m.target.parentElement).closest('.nr') && 'pill') || 'other'); }).observe(document.body, { subtree: true, characterData: true, attributes: true, childList: true });
    });
    s.mock.setState(ISLAND, { state: 'off' });
    await sleep(600);
    const touched = [...new Set(await page.evaluate(() => window.__chars))].sort();
    assert.deepEqual(touched, [ISLAND]);
    assert.deepEqual(await page.evaluate(() => window.__muts), [], 'no node was replaced');
    const r = await same(page);
    assert.equal(r.tiles && r.videos && r.pills, true);
    assert.equal(await page.$eval(`.gang[data-id="${ISLAND}"]`, (e) => e.classList.contains('on')), false);
    await ctx.close();
  } finally { await s.close(); }
});

test('the plate never replaces a node through a mixed storm of events', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    const ids = [...s.mock.states.keys()].filter((i) => /^sensor\./.test(i)).slice(0, 100);
    for (let i = 0; i < 60; i++) {
      s.mock.setState(ids[i % ids.length], { state: String(i) });
      s.mock.setState('camera.front_door_fluent', { attributes: { access_token: `t${i}` } });
      if (i % 10 === 0) s.mock.emitRegistry('device_registry_updated', { action: 'update', device_id: 'x' });
      if (i % 15 === 0) s.mock.setState(ISLAND, { state: i % 30 ? 'on' : 'off' });
      await sleep(40);
    }
    await sleep(500);
    const muts = await page.evaluate(() => window.__muts.filter((m) => m.in.includes('plate') || m.in.includes('strip')));
    assert.deepEqual(muts, []);
    await ctx.close();
  } finally { await s.close(); }
});
