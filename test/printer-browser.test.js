'use strict';
// v2.9.127: the Home hub's 3D Printer tile and the 3D Printer page (Option 2), at the 1280x800 tablet viewport, against a fake P1S
// monitor. Every command goes to the fake; nothing here can reach a printer.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape, withHomeCameras } = require('../lib/state-fixture');
const { startFakeP1s } = require('./fake-p1s');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

const until = async (fn, ms = 6000, what = 'condition') => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
};

async function start(state = 'printing') {
  const fake = await startFakeP1s({ state, frameMs: 200 });
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, seedSettings: false, p1sUrl: fake.url });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { fake, page, errors, url: `http://127.0.0.1:${port}`, async close() { await ctx.close(); await app.close(); await mock.close(); await fake.close(); } };
}

async function openHub(s) {
  await s.page.goto(s.url);
  await s.page.waitForSelector('#homeBtn', { state: 'attached' });
  await openHomeMenu(s.page);
  await s.page.click('.sheet.menu [data-pill="home"]');
  await s.page.waitForSelector('.scrim.in .sheet.hub.homehub');
}

async function openPrinter(s) {
  await openHub(s);
  await s.page.click('.sheet.hub.homehub [data-hub="printer"]');
  await s.page.waitForSelector('.scrim.in .sheet.hub.printer [data-p3-conn]:not([hidden])');
}

const text = (page, q) => page.$eval(q, (e) => e.textContent.replace(/\s+/g, ' ').trim());

test('the Home hub is a 3x2 grid with a 3D Printer tile that shows the print progress', { skip }, async () => {
  const s = await start();
  try {
    await openHub(s);
    const tiles = await s.page.$$eval('.sheet.hub.homehub .hub-tile', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.hub, e.querySelector('b').textContent, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), getComputedStyle(e.querySelector('b')).fontStyle]; }));
    assert.deepEqual(tiles.map((t) => t.slice(0, 2)), [['climate', 'Climate'], ['cameras', 'Cameras'], ['tvs', "TV's"], ['printer', '3D Printer'], ['lights', 'Lights'], ['rooms', 'Rooms']]);
    assert.ok(tiles.every((t) => t[6] === 'normal'));
    assert.equal(tiles[0][3], tiles[1][3]); assert.equal(tiles[1][3], tiles[2][3]);
    assert.equal(tiles[3][3], tiles[4][3]); assert.equal(tiles[4][3], tiles[5][3]);
    assert.ok(tiles[3][3] > tiles[0][3]);
    assert.equal(tiles[0][2], tiles[3][2]); assert.equal(tiles[1][2], tiles[4][2]); assert.equal(tiles[2][2], tiles[5][2]);
    assert.ok(tiles[1][2] > tiles[0][2]);
    assert.ok(tiles.every((t) => t[4] === tiles[0][4] && t[5] === tiles[0][5]));
    assert.ok(await s.page.$('.sheet.hub.homehub [data-hub="printer"] .hpr svg'));
    assert.match(await s.page.$eval('.sheet.hub.homehub [data-hub="printer"] .hpr-svg', (e) => e.textContent), /P1S/);
    await s.page.waitForSelector('[data-hpr-chip]:not([hidden])');
    assert.equal(await text(s.page, '[data-hpr-chip]'), '42%');
    assert.ok(await s.page.$('[data-hpr-chip].green .hpr-bar'));
    s.fake.set('paused');
    await s.page.waitForSelector('[data-hpr-chip].amber .hpr-bar', { timeout: 8000 });
    s.fake.set('idle');
    await s.page.waitForFunction(() => document.querySelector('[data-hpr-chip]').textContent === 'Idle', null, { timeout: 8000 });
    assert.equal(await s.page.$('[data-hpr-chip] .hpr-bar'), null);
    s.fake.down = true;
    await s.page.waitForFunction(() => document.querySelector('[data-hpr-chip]').textContent === 'Offline', null, { timeout: 8000 });
    s.fake.down = false;
    // Polling stops once the hub is closed.
    await s.page.click('.sheet.hub.homehub [data-hub-back]');
    await s.page.waitForFunction(() => !document.querySelector('.sheet.hub.homehub'));
    const hits = s.fake.statusHits;
    await new Promise((r) => setTimeout(r, 6500));
    assert.equal(s.fake.statusHits, hits, 'status still polled after the Home hub closed');
    assert.deepEqual(s.fake.commands, []);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test('the 3D Printer page matches Option 2 and shows every P1S value', { skip }, async () => {
  const s = await start();
  try {
    await openPrinter(s);
    const p = s.page;
    await p.waitForFunction(() => document.querySelector('[data-p3-pct]').textContent === '42%');
    assert.equal(await text(p, '.sheet.hub.printer .hub-back span'), '3D Printer');
    assert.equal(await text(p, '[data-p3-conn]'), 'Connected');
    assert.equal(await text(p, '[data-p3-left]'), '1h 12m left');
    assert.equal(await text(p, '[data-p3-name]'), 'Blue_remote_chamfered');
    assert.equal(await text(p, '[data-p3-meta]'), 'Printing · Plate 25 · Smooth PEI · 0.16mm High Quality');
    assert.match(await text(p, '[data-p3-done]'), /^\d{1,2}:\d{2} (AM|PM)$/);
    assert.equal(await text(p, '[data-p3-layer]'), '33 / 78');
    assert.deepEqual(await p.$$eval('[data-p3-fil] .p3-fi > *', (els) => els.map((e) => e.textContent).filter(Boolean)), ['PLA · A1', '43 g', '72% left']);
    assert.equal(await text(p, '[data-p3-nozzle] b'), '220° / 220°');
    assert.equal(await text(p, '[data-p3-bed] b'), '55° / 55°');
    assert.equal(await text(p, '[data-p3-speed] b'), 'Standard');
    assert.equal(await text(p, '[data-p3-light] b'), 'On');
    assert.equal(await p.$eval('[data-p3-light]', (e) => e.getAttribute('aria-pressed')), 'true');
    assert.deepEqual(await p.$$eval('[data-p3-ams] .p3-slot', (els) => els.map((e) => [e.querySelector('b').textContent, e.querySelector('span').textContent, e.classList.contains('act'), getComputedStyle(e.querySelector('.p3-sw')).backgroundColor])), [
      ['A1', 'PLA', true, 'rgb(255, 255, 255)'], ['A2', 'PLA', false, 'rgb(40, 80, 224)'], ['A3', 'PLA', false, 'rgb(118, 217, 244)'], ['A4', 'PLA', false, 'rgb(212, 177, 221)'],
    ]);
    assert.equal(await text(p, '[data-p3-pause]'), 'Pause');
    assert.equal(await p.$eval('[data-p3-pause]', (e) => e.disabled), false);
    assert.equal(await p.$eval('[data-p3-stop]', (e) => e.disabled), false);
    await p.waitForSelector('[data-p3-prev]:not([hidden])');
    await p.waitForSelector('[data-p3-live]:not([hidden])', { timeout: 8000 });
    assert.ok(await p.$eval('[data-p3-stream]', (e) => e.naturalWidth > 0 && e.getAttribute('src').startsWith('/api/p1s/webcam/stream')));
    assert.equal(s.fake.streamsOpen, 1);
    // Layout: the progress card on the left, the camera with the 2x2 grid and the AMS strip on the right; no clock on this page.
    const L = await p.evaluate(() => {
      const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
      const clk = document.getElementById('clk');
      const cr = clk ? clk.getBoundingClientRect() : null;
      const top = cr && cr.width ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
      return {
        job: r('[data-p3-job]'), cam: r('[data-p3-cam]'), ring: r('[data-p3-ring]'), ams: r('[data-p3-ams]'),
        tiles: [...document.querySelectorAll('.p3-grid .p3-t')].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top)]; }),
        clockShown: !!(top && clk.contains(top)),
        italics: [...document.querySelectorAll('.sheet.hub.printer *')].filter((e) => e.textContent.trim() && getComputedStyle(e).fontStyle !== 'normal').length,
        pauseH: r('[data-p3-pause]').h, lightH: r('[data-p3-light]').h,
      };
    });
    assert.ok(L.job.r < L.cam.l, 'progress card is left of the camera');
    assert.ok(L.job.w >= 480 && L.job.h >= 640, JSON.stringify(L.job));
    assert.ok(L.ring.w >= 290);
    assert.ok(Math.abs(L.cam.w / L.cam.h - 16 / 9) < 0.03, 'camera is 16:9');
    assert.equal(L.tiles.length, 4);
    assert.equal(L.tiles[0][1], L.tiles[1][1]); assert.equal(L.tiles[2][1], L.tiles[3][1]); assert.equal(L.tiles[0][0], L.tiles[2][0]);
    assert.ok(L.ams.t > L.tiles[3][1] && L.ams.b <= 800);
    assert.equal(L.clockShown, false);
    assert.equal(L.italics, 0);
    assert.ok(L.pauseH >= 64 && L.lightH >= 64, 'large touch targets');
    assert.deepEqual(s.fake.commands, []);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test('Light, Pause and Resume send only their own command', { skip }, async () => {
  const s = await start();
  try {
    await openPrinter(s);
    const p = s.page;
    await p.waitForFunction(() => document.querySelector('[data-p3-light] b').textContent === 'On');
    await p.click('[data-p3-light]');
    await until(() => s.fake.commands.length === 1, 4000, 'light_off');
    assert.equal(s.fake.commands[0].action, 'light_off');
    await p.waitForFunction(() => document.querySelector('[data-p3-light] b').textContent === 'Off');
    await p.click('[data-p3-light]');
    await until(() => s.fake.commands.length === 2, 4000, 'light_on');
    assert.equal(s.fake.commands[1].action, 'light_on');
    await p.click('[data-p3-pause]');
    await until(() => s.fake.commands.length === 3, 4000, 'pause');
    assert.equal(s.fake.commands[2].action, 'pause');
    await p.waitForFunction(() => document.querySelector('[data-p3-pause]').textContent.trim() === 'Resume', null, { timeout: 6000 });
    assert.equal(await p.$eval('.sheet.hub.printer', (e) => e.dataset.tone), 'amber');
    await p.click('[data-p3-pause]');
    await until(() => s.fake.commands.length === 4, 4000, 'resume');
    assert.equal(s.fake.commands[3].action, 'resume');
    await p.waitForFunction(() => document.querySelector('[data-p3-pause]').textContent.trim() === 'Pause', null, { timeout: 6000 });
    assert.deepEqual(s.fake.commands.map((c) => c.action), ['light_off', 'light_on', 'pause', 'resume']);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test('Stop asks first in a centered popup; Cancel and an outside tap keep printing, Stop stops', { skip }, async () => {
  const s = await start();
  try {
    await openPrinter(s);
    const p = s.page;
    await p.waitForFunction(() => !document.querySelector('[data-p3-stop]').disabled);
    await p.click('[data-p3-stop]');
    await p.waitForSelector('[data-p3-cf]:not([hidden])');
    assert.equal(await text(p, '.p3-cbox h3'), 'Stop the current print?');
    assert.deepEqual(await p.$$eval('.p3-cbox button', (b) => b.map((x) => x.textContent.trim())), ['Cancel', 'Stop']);
    const box = await p.$eval('.p3-cbox', (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    assert.ok(Math.abs(box[0] - 640) <= 2 && Math.abs(box[1] - 400) <= 2, `centered ${box}`);
    await p.click('[data-p3-cancel]');
    await p.waitForSelector('[data-p3-cf]', { state: 'hidden' });
    await p.click('[data-p3-stop]');
    await p.waitForSelector('[data-p3-cf]:not([hidden])');
    await p.mouse.click(120, 420);
    await p.waitForSelector('[data-p3-cf]', { state: 'hidden' });
    await p.click('[data-p3-stop]');
    await p.waitForSelector('[data-p3-cf]:not([hidden])');
    await p.keyboard.press('Escape');
    await p.waitForSelector('[data-p3-cf]', { state: 'hidden' });
    assert.ok(await p.$('.scrim.in .sheet.hub.printer'), 'Escape closed only the popup');
    assert.deepEqual(s.fake.commands, []);
    await p.click('[data-p3-stop]');
    await p.waitForSelector('[data-p3-cf]:not([hidden])');
    await p.click('[data-p3-confirm]');
    await until(() => s.fake.commands.length === 1, 4000, 'stop');
    assert.equal(s.fake.commands[0].action, 'stop');
    await p.waitForFunction(() => document.querySelector('[data-p3-pct]').textContent === 'Idle', null, { timeout: 6000 });
    assert.equal(await p.$eval('[data-p3-stop]', (e) => e.disabled), true);
    assert.equal(await p.$eval('[data-p3-pause]', (e) => e.disabled), true);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test('idle, finished, failed and offline states are drawn cleanly with the controls disabled', { skip }, async () => {
  const s = await start('idle');
  try {
    await openPrinter(s);
    const p = s.page;
    const look = () => p.evaluate(() => ({
      pct: document.querySelector('[data-p3-pct]').textContent, left: document.querySelector('[data-p3-left]').textContent.trim(),
      meta: document.querySelector('[data-p3-meta]').textContent, conn: document.querySelector('[data-p3-conn]').textContent.trim(),
      pause: document.querySelector('[data-p3-pause]').disabled, stop: document.querySelector('[data-p3-stop]').disabled,
      light: document.querySelector('[data-p3-light]').disabled, done: document.querySelector('[data-p3-done]').textContent,
      tone: document.querySelector('.sheet.hub.printer').dataset.tone,
    }));
    await p.waitForFunction(() => document.querySelector('[data-p3-pct]').textContent === 'Idle');
    let v = await look();
    assert.deepEqual([v.meta, v.conn, v.pause, v.stop, v.light, v.done], ['', 'Connected', true, true, false, '—']);
    s.fake.set('finished');
    await p.waitForFunction(() => document.querySelector('[data-p3-pct]').textContent === '100%', null, { timeout: 6000 });
    v = await look();
    assert.deepEqual([v.left, v.pause, v.stop, v.done], ['Finished', true, true, '—']);
    s.fake.set('failed');
    await p.waitForFunction(() => document.querySelector('.sheet.hub.printer').dataset.tone === 'err', null, { timeout: 6000 });
    v = await look();
    assert.match(v.meta, /^Failed/);
    s.fake.set('offline');
    await p.waitForFunction(() => document.querySelector('[data-p3-conn]').textContent.trim() === 'Offline', null, { timeout: 6000 });
    v = await look();
    assert.deepEqual([v.pct, v.pause, v.stop, v.light], ['Offline', true, true, true]);
    assert.equal(await text(p, '[data-p3-nozzle] b'), '—');
    s.fake.down = true;
    await new Promise((r) => setTimeout(r, 3500));
    v = await look();
    assert.deepEqual([v.pct, v.conn, v.pause, v.stop, v.light], ['Offline', 'Offline', true, true, true]);
    assert.deepEqual(s.fake.commands, []);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test('full-screen camera reuses the one stream, and Back tears the stream down', { skip }, async () => {
  const s = await start();
  try {
    await openPrinter(s);
    const p = s.page;
    await p.waitForSelector('[data-p3-live]:not([hidden])', { timeout: 8000 });
    await p.click('[data-p3-fs]');
    await p.waitForSelector('[data-p3-fsv]:not([hidden])');
    const fsv = await p.$eval('[data-p3-fsv]', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, !!e.querySelector('[data-p3-stream]')]; });
    assert.deepEqual(fsv, [0, 0, 1280, 800, true]);
    assert.ok(await p.$('[data-p3-fs-close]'));
    assert.equal(await p.$eval('[data-p3-fs-light]', (e) => e.getAttribute('aria-pressed')), 'true');
    await p.click('[data-p3-fs-light]');
    await until(() => s.fake.commands.length === 1, 4000, 'light_off');
    assert.equal(s.fake.commands[0].action, 'light_off');
    await p.click('[data-p3-fs-close]');
    await p.waitForSelector('[data-p3-fsv]', { state: 'hidden' });
    assert.ok(await p.$('[data-p3-cam-box] [data-p3-stream]'));
    assert.equal(s.fake.streamsTotal, 1, 'full screen opened a second stream');
    assert.equal(s.fake.streamsOpen, 1);
    await p.click('.sheet.hub.printer [data-hub-back]');
    await p.waitForFunction(() => !document.querySelector('.sheet.hub.printer'));
    assert.ok(await p.$('.scrim.in .sheet.hub.homehub'), 'Back returns to the Home hub');
    await until(() => s.fake.streamsOpen === 0, 4000, 'the camera stream to close');
    assert.equal(s.fake.streamsOpen, 0);
    assert.deepEqual(s.fake.commands.map((c) => c.action), ['light_off']);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});
