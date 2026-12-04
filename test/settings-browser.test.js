'use strict';
// v2.9.17: the desktop Settings page at /settings auto-saves and the tablet applies the change.
// v2.9.171: Rooms is a per-room list: Main (the lights it controls) and any Home Assistant entity, added from a searchable picker,
// renamed, reordered and removed. Home Screen is gone.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');

const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));

const DESK = { width: 1440, height: 900 };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function open(url, viewport = DESK) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return { ctx, page, errors };
}

async function waitUntil(s, pred) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < 4000) {
    last = await s.req({ path: '/api/settings' });
    if (last.json && last.json.settings && pred(last.json.settings)) return last;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('settings were not saved in time');
}

test('Settings: no Home Screen; idle and media still auto-save', { skip }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-setb-'));
  const s = await startStack({ dataDir, pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
  try {
    const { ctx, page, errors } = await open(`http://127.0.0.1:${s.port}/settings`);
    await page.waitForSelector('#page .room-card[data-room="kitchen"]');
    assert.equal(await page.locator('h1').innerText(), 'Rooms');
    assert.equal(await page.locator('[data-nav="home"]').count(), 0, 'no Home Screen section');
    assert.equal(await page.getByText('Home Screen').count(), 0);
    await page.click('[data-nav="idle"]');
    await page.waitForSelector('[data-idle-timeout]');
    await page.fill('[data-idle-timeout]', '25');
    const get = await waitUntil(s, (st) => st.idle.timeout === 25);
    assert.equal(get.json.settings.idle.timeout, 25);
    await page.click('[data-nav="media"]');
    await page.waitForSelector('[data-row-on="released"]');
    assert.equal(await page.locator('h1').innerText(), 'Media');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Settings Rooms: seeded Main and devices; add any entity from the picker, rename, reorder, remove; the tablet follows', { skip }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-setr-'));
  const s = await startStack({ dataDir, pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
  try {
    const { ctx, page, errors } = await open(`http://127.0.0.1:${s.port}/settings`, { width: 853, height: 533 });
    const card = '.room-card[data-room="family_room"]';
    await page.waitForSelector(`${card} [data-item="vacuum.family_room_roborock_s8"]`);
    const seeded = await s.req({ path: '/api/settings' });
    const fr = seeded.json.settings.rooms.config.family_room;
    assert.equal(seeded.json.settings.rooms.v3, true);
    assert.deepEqual(fr.items.map((x) => x.id), ['vacuum.family_room_roborock_s8'], 'the vacuum, never the dock switch');
    assert.ok(fr.main.lights.length >= 1 && fr.main.lights.every((id) => /^(light|switch)\./.test(id)));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 853, 'no sideways overflow on the tablet');

    // Add the ceiling fan from the picker: search, filter to Fans, pick.
    await page.click(`${card} [data-pick-open][data-list="items"]`);
    await page.waitForSelector('.picker .pick-row');
    await page.fill('[data-pick-q]', 'ceiling');
    await page.click('[data-pick-filter="fan"]');
    await page.waitForSelector('.pick-row[data-pick-add="fan.family_room_ceiling_fan"]');
    assert.equal(await page.locator('.pick-row[data-pick-add^="light."]').count(), 0, 'Fans filter shows fans only');
    await page.click('.pick-row[data-pick-add="fan.family_room_ceiling_fan"]');
    await page.waitForSelector('.picker', { state: 'detached' });
    let get = await waitUntil(s, (st) => st.rooms.config.family_room.items.some((x) => x.id === 'fan.family_room_ceiling_fan'));
    assert.deepEqual(get.json.settings.rooms.config.family_room.items.map((x) => x.id), ['vacuum.family_room_roborock_s8', 'fan.family_room_ceiling_fan']);

    // Any domain can be added: a sensor.
    await page.click(`${card} [data-pick-open][data-list="items"]`);
    await page.fill('[data-pick-q]', 'roborock s8 battery');
    await page.click('.pick-row[data-pick-add="sensor.family_room_roborock_s8_battery"]');
    get = await waitUntil(s, (st) => st.rooms.config.family_room.items.some((x) => x.id === 'sensor.family_room_roborock_s8_battery'));

    // Rename the vacuum, move the fan up, remove the sensor.
    await page.fill(`${card} [data-item-name][data-eid="vacuum.family_room_roborock_s8"]`, 'Robot');
    get = await waitUntil(s, (st) => (st.rooms.config.family_room.items.find((x) => x.id === 'vacuum.family_room_roborock_s8') || {}).name === 'Robot');
    await page.click(`${card} [data-move="item"][data-id="family_room:fan.family_room_ceiling_fan"][data-dir="-1"]`);
    get = await waitUntil(s, (st) => st.rooms.config.family_room.items[0].id === 'fan.family_room_ceiling_fan');
    await page.click(`${card} [data-remove][data-list="items"][data-eid="sensor.family_room_roborock_s8_battery"]`);
    get = await waitUntil(s, (st) => !st.rooms.config.family_room.items.some((x) => x.id === 'sensor.family_room_roborock_s8_battery'));
    assert.deepEqual(get.json.settings.rooms.config.family_room.items, [{ id: 'fan.family_room_ceiling_fan' }, { id: 'vacuum.family_room_roborock_s8', name: 'Robot' }]);

    // Main: the picker offers lights and switches only; removing a light drops it from Main.
    const firstLight = fr.main.lights[0];
    await page.click(`${card} [data-pick-open][data-list="main"]`);
    await page.waitForSelector('.picker .pick-row');
    const domains = await page.$$eval('.pick-row[data-pick-add]', (els) => [...new Set(els.map((e) => e.dataset.pickAdd.split('.')[0]))]);
    assert.ok(domains.every((d) => d === 'light' || d === 'switch'), domains.join());
    await page.keyboard.press('Escape');
    await page.waitForSelector('.picker', { state: 'detached' });
    await page.click(`${card} [data-remove][data-list="main"][data-eid="${firstLight}"]`);
    get = await waitUntil(s, (st) => !st.rooms.config.family_room.main.lights.includes(firstLight));
    await page.fill(`${card} [data-main-label]`, 'All Lights');
    get = await waitUntil(s, (st) => st.rooms.config.family_room.main.label === 'All Lights');
    assert.deepEqual(errors, []);
    await ctx.close();

    // The tablet shows the room as configured.
    const tab = await open(`http://127.0.0.1:${s.port}/`, { width: 853, height: 533 });
    await tab.page.waitForSelector('.cp-room[data-room="family_room"]');
    await tab.page.click('.cp-room[data-room="family_room"]');
    await tab.page.waitForSelector('.cp-rows .cp-vac-row');
    const rows = await tab.page.$$eval('.cp-rows .cp-row', (els) => els.map((e) => (e.querySelector('.cp-row-name, b') || e).textContent.trim()));
    assert.deepEqual(rows, ['All Lights', 'Ceiling Fan', 'Robot']);
    assert.deepEqual(tab.errors, []);
    await tab.ctx.close();
  } finally { await s.close(); }
});
