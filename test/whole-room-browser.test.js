'use strict';
// Whole Room on a room plate: the first Lutron-style dimmer turns the room's enabled lights on or off and dims them
// together. Fans stay out of it. Mock Home Assistant only; the real house is never touched.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_CARDS } = require('./cards-open');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WHOLE = 'whole_room';
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';
const gang = (id) => `.gang[data-id="${id}"]`;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, path = '/?room=kitchen') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage();
  const errors = [];
  const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/service', (route) => { posts.push(JSON.parse(route.request().postData() || 'null')); return route.continue(); });
  await page.goto(s.url + path);
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts };
}

const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, r: r.right, b: r.bottom }; });
const tabPx = (page, id) => page.$eval(`${gang(id)} .tab`, (e) => parseFloat(getComputedStyle(e).height));
const cls = (page, id) => page.$eval(gang(id), (e) => [...e.classList].filter((c) => ['on', 'off', 'na'].includes(c))[0]);
const level = (page, id) => page.$eval(`${gang(id)} .sl`, (e) => Number(e.getAttribute('aria-valuenow')));
const callsFor = (posts, id) => posts.filter((p) => p && p.entity_id === id);
const waitCalls = async (posts, pred, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred(posts)) return; await sleep(40); }
};

async function drag(page, id, from, to) {
  const t = await box(page, `${gang(id)} .tr`);
  const tab = await tabPx(page, id);
  const yAt = (f) => t.b - tab / 2 - f * (t.h - tab);
  await page.mouse.move(t.cx, yAt(from));
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(t.cx, yAt(from + ((to - from) * i) / 8)); await sleep(30); }
  await page.mouse.up();
}

test('Whole Room is the first Kitchen dimmer, turns both lights off and back on to full, and never touches the fan', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    const ids = await page.$$eval('.gang', (els) => els.map((e) => e.dataset.id));
    assert.deepEqual(ids, [WHOLE, ISLAND, TABLE, FAN]);
    assert.deepEqual(await page.$$eval('.gl', (els) => els.map((e) => e.textContent)), ['Whole Room', 'Island Lights', 'Table Light', 'Table Fan']);
    assert.equal(await cls(page, WHOLE), 'on');
    assert.equal(await page.$eval(`${gang(WHOLE)} .slot`, (e) => e.getAttribute('aria-label')), 'Whole Room');
    assert.ok(await page.$(`${gang(WHOLE)} .sl`), 'a dimmer slider');

    const fanBefore = callsFor(posts, FAN).length;
    await page.click(`${gang(WHOLE)} .tz`);
    await waitCalls(posts, (p) => callsFor(p, ISLAND).some((c) => c.service === 'turn_off') && callsFor(p, TABLE).some((c) => c.service === 'turn_off'));
    assert.equal(callsFor(posts, FAN).length, fanBefore, 'the fan is not in Whole Room');
    await page.waitForFunction((sel) => document.querySelector(sel).classList.contains('off'), gang(WHOLE));
    assert.equal(await cls(page, ISLAND), 'off');
    assert.equal(await cls(page, TABLE), 'off');
    assert.notEqual(await cls(page, FAN), 'na');

    await page.click(`${gang(WHOLE)} .tz`);
    await waitCalls(posts, (p) => {
      const on = (id) => callsFor(p, id).filter((c) => c.service === 'turn_on');
      return on(ISLAND).length && on(TABLE).length && on(ISLAND).at(-1).data && on(ISLAND).at(-1).data.brightness_pct === 100
        && on(TABLE).at(-1).data && on(TABLE).at(-1).data.brightness_pct === 100;
    });
    await page.waitForFunction((sel) => document.querySelector(sel).classList.contains('on'), gang(WHOLE));
    assert.equal(await cls(page, ISLAND), 'on');
    assert.equal(await cls(page, TABLE), 'on');
    assert.equal(callsFor(posts, FAN).length, fanBefore);
    assert.equal(await level(page, ISLAND), 100);
    assert.equal(await level(page, TABLE), 100);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('dragging Whole Room dims both lights together and leaves the fan alone', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    await page.click(`${gang(WHOLE)} .tz`);
    await waitCalls(posts, (p) => callsFor(p, ISLAND).some((c) => c.service === 'turn_off'));
    await page.waitForFunction((sel) => document.querySelector(sel).classList.contains('off'), gang(WHOLE));
    const fanBefore = callsFor(posts, FAN).length;
    const nBefore = posts.length;
    await drag(page, WHOLE, 0, 0.4);
    await waitCalls(posts, (p) => p.slice(nBefore).some((c) => c.entity_id === ISLAND && c.service === 'turn_on')
      && p.slice(nBefore).some((c) => c.entity_id === TABLE && c.service === 'turn_on'));
    const later = posts.slice(nBefore).filter((c) => c.entity_id === ISLAND || c.entity_id === TABLE);
    assert.ok(later.every((c) => c.domain === 'light' && (c.service === 'turn_on' || c.service === 'turn_off')));
    const ons = later.filter((c) => c.service === 'turn_on' && c.data && c.data.brightness_pct);
    assert.ok(ons.length >= 2, 'both lights received a brightness');
    const lastI = [...ons].reverse().find((c) => c.entity_id === ISLAND);
    const lastT = [...ons].reverse().find((c) => c.entity_id === TABLE);
    assert.ok(lastI && lastT && lastI.data.brightness_pct === lastT.data.brightness_pct);
    assert.ok(lastI.data.brightness_pct >= 30 && lastI.data.brightness_pct <= 50, `around 40 percent, got ${lastI.data.brightness_pct}`);
    assert.equal(callsFor(posts, FAN).length, fanBefore);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a press and hold on Whole Room does not open a device sheet', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    const before = posts.length;
    const slot = await box(page, `${gang(WHOLE)} .slot`);
    await page.mouse.move(slot.cx, slot.cy);
    await page.mouse.down();
    await sleep(700);
    await page.mouse.up();
    await sleep(200);
    assert.equal(await page.$('.sheet'), null);
    assert.equal(posts.length, before, 'a hold sends nothing');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
