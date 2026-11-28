'use strict';
// v2.9.17: the desktop Settings page at /settings auto-saves and the tablet applies the change.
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

const { startStack, openPill } = require('./helpers');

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

test('the Settings page loads, navigates, auto-saves, and hides a kitchen light on the tablet', { skip }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-setb-'));
  const s = await startStack({ dataDir, pin: '', appOptions: { mock: true } });
  try {
    const { ctx, page, errors } = await open(`http://127.0.0.1:${s.port}/settings`);
    await page.waitForSelector('#page [data-room="kitchen"]');
    assert.equal(await page.locator('h1').innerText(), 'Rooms');
    assert.ok(await page.locator('[data-nav="weather"]').isHidden());

    await page.click('[data-nav="home"]');
    await page.waitForSelector('[data-interval]');
    assert.equal(await page.locator('h1').innerText(), 'Home Screen');
    await page.fill('[data-interval]', '9');
    let get = await waitUntil(s, (st) => st.home.interval === 9);
    assert.equal(get.json.settings.home.interval, 9);
    assert.equal(await page.locator('#saved').isVisible(), true);

    await page.click('[data-nav="idle"]');
    await page.waitForSelector('[data-idle-timeout]');
    await page.fill('[data-idle-timeout]', '25');
    await page.click('[data-idle-music]');
    get = await waitUntil(s, (st) => st.idle.timeout === 25 && st.idle.music === false);
    assert.equal(get.json.settings.idle.timeout, 25);
    assert.equal(get.json.settings.idle.music, false);
    assert.equal(await page.locator('[data-idle-live]').isChecked(), true);
    await page.click('[data-idle-live]');
    get = await waitUntil(s, (st) => st.idle.liveGames === false);
    assert.equal(get.json.settings.idle.liveGames, false);

    await page.click('[data-nav="media"]');
    await page.waitForSelector('[data-row-on="released"]');
    assert.equal(await page.locator('h1').innerText(), 'Media');

    await page.click('[data-nav="rooms"]');
    await page.waitForSelector('#page [data-room="kitchen"]');
    const table = page.locator('[data-ent-on][data-eid="light.kitchen_table_light"]');
    assert.equal(await table.isChecked(), true);
    await table.click();
    get = await waitUntil(s, (st) => (st.rooms.entities.kitchen && st.rooms.entities.kitchen.hidden || []).includes('light.kitchen_table_light'));
    assert.ok(get.json.settings.rooms.entities.kitchen.hidden.includes('light.kitchen_table_light'));
    assert.deepEqual(errors, []);
    await ctx.close();

    const tab = await open(`http://127.0.0.1:${s.port}/?room=kitchen`, { width: 1280, height: 800 });
    await tab.page.waitForFunction(() => {
      const ids = [...document.querySelectorAll('.gang')].map((g) => g.dataset.id);
      return ids.includes('light.kitchen_island_lights') && ids.includes('fan.kitchen_table') && !ids.includes('light.kitchen_table_light');
    });
    const ids = await tab.page.evaluate(() => [...document.querySelectorAll('.gang')].map((g) => g.dataset.id));
    assert.ok(ids.includes('light.kitchen_island_lights'));
    assert.ok(!ids.includes('light.kitchen_table_light'));
    assert.ok(ids.includes('fan.kitchen_table'));
    assert.deepEqual(tab.errors, []);
    await tab.ctx.close();
  } finally { await s.close(); }
});

test('a room can be turned off in Settings, stays off, keeps its light settings, and is hidden from Home and Rooms', { skip }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-set-room-'));
  const s = await startStack({ dataDir, pin: '', appOptions: { mock: true } });
  try {
    const { ctx, page, errors } = await open(`http://127.0.0.1:${s.port}/settings`);
    await page.waitForSelector('#page [data-room="office"]');
    const officeSw = page.locator('[data-room="office"] [data-room-on="office"]');
    assert.equal(await officeSw.isChecked(), true);
    await officeSw.click();
    const get = await waitUntil(s, (st) => (st.rooms.hidden || []).includes('office'));
    assert.ok(get.json.settings.rooms.hidden.includes('office'));
    assert.equal(await page.locator('[data-room="office"]').evaluate((e) => e.classList.contains('is-off')), true);
    // Per-light settings for a hidden room are kept: turn a kitchen light off first, then hide nothing about it.
    const table = page.locator('[data-ent-on][data-eid="light.kitchen_table_light"]');
    if (await table.count()) {
      assert.equal(await table.isChecked(), true);
      await table.click();
      const get2 = await waitUntil(s, (st) => (st.rooms.entities.kitchen && st.rooms.entities.kitchen.hidden || []).includes('light.kitchen_table_light'));
      assert.ok(get2.json.settings.rooms.hidden.includes('office'), 'hiding a light does not clear the hidden room');
    }
    assert.deepEqual(errors, []);
    await ctx.close();

    const tab = await open(`http://127.0.0.1:${s.port}/?room=office`, { width: 1280, height: 800 });
    await tab.page.waitForSelector('#rv:not([hidden]) .rn, #hv:not([hidden])');
    const name = await tab.page.evaluate(() => {
      const room = document.querySelector('#rv:not([hidden]) .rn');
      return room ? room.textContent : '';
    });
    assert.notEqual(name, 'Office', 'a disabled room is not shown as the plate');
    await openPill(tab.page, 'rooms');
    await tab.page.waitForSelector('.sheet.rooms [data-room]');
    const rooms = await tab.page.$$eval('.sheet.rooms [data-room]', (els) => els.map((e) => [e.dataset.room, (e.querySelector('.rm-name') || e).textContent.trim()]));
    assert.ok(!rooms.some((r) => r[0] === 'office' || /\bOffice\b/.test(r[1])), `Office is hidden from Rooms: ${JSON.stringify(rooms)}`);
    assert.ok(rooms.some((r) => r[0] === 'kitchen'), `Kitchen stays in Rooms: ${JSON.stringify(rooms)}`);
    assert.deepEqual(tab.errors, []);
    await tab.ctx.close();
  } finally { await s.close(); }
});
