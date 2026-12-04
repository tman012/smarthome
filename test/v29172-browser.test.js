'use strict';
// v2.9.172 (mock Home Assistant only): the floor temperature centered on an open room's photo, one slider width in every row with its read-out
// centered beneath and no row icons, the Leaving button where the gear was (and Settings under More), the Leaving and Floor settings, and the
// shared backdrop behind the glass sidebar.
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

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  return startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-172-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
}
async function page0(s, url = '/') {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${s.port}${url}`);
  return { ctx, page, errors };
}
async function saveSettings(s, edit) {
  const cur = (await s.req({ path: '/api/settings' })).json.settings;
  edit(cur);
  const r = await s.req({ method: 'POST', path: '/api/settings', body: cur, headers: { origin: `http://127.0.0.1:${s.port}` } });
  return r;
}
async function waitUntil(s, pred) {
  for (let i = 0; i < 80; i++) {
    const g = (await s.req({ path: '/api/settings' })).json;
    if (g && g.settings && pred(g.settings)) return g.settings;
    await sleep(50);
  }
  throw new Error('settings were not saved in time');
}

test('Room panel: floor temperature centered on the photo, name lower left, equal sliders with centered read-outs, no row icons', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="family_room"]');
    await waitUntil(s, (st) => st.rooms.v3 === true);
    await saveSettings(s, (st) => { st.rooms.config.family_room.floor = 'main'; st.rooms.config.kitchen.floor = 'basement'; });
    await sleep(400);
    await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dtemp');
    const v = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      return {
        text: document.querySelector('.cp-dtemp').innerText.replace(/\s+/g, ' ').trim(),
        hero: r(document.querySelector('.cp-dhero')), t: r(document.querySelector('.cp-dtemp .t')), f: r(document.querySelector('.cp-dtemp .f')), name: r(document.querySelector('.cp-dfoot b')),
      };
    });
    assert.match(v.text, /^\d+° Main Floor$/i);
    const midX = v.hero.left + v.hero.width / 2; const midY = v.hero.top + v.hero.height / 2;
    const tl = Math.min(v.t.left, v.f.left); const tr = Math.max(v.t.right, v.f.right);
    assert.ok(Math.abs((tl + tr) / 2 - midX) < 14, `horizontal center ${(tl + tr) / 2} vs ${midX}`);
    assert.ok(Math.abs((v.t.top + v.f.bottom) / 2 - midY) < 22, `vertical center ${(v.t.top + v.f.bottom) / 2} vs ${midY}`);
    assert.ok(v.name.left - v.hero.left < v.hero.width * 0.15 && v.name.top - v.hero.top > v.hero.height * 0.55, 'room name stays lower left');

    // The Kitchen is on the Basement, whose sensor reads unknown in the mock home: no temperature. Its rows: Main and the fan.
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForFunction(() => document.querySelector('.cp-dfoot b') && document.querySelector('.cp-dfoot b').textContent === 'Kitchen');
    await page.waitForSelector('.cp-fan-row .cp-slider');
    assert.equal(await page.locator('.cp-dtemp').count(), 0, 'no reading, no temperature');
    const k = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      const sl = [...document.querySelectorAll('.cp-rows .cp-slider')].map(r);
      const vals = [...document.querySelectorAll('.cp-sl-col')].map((c) => { const a = r(c.querySelector('.cp-val')); const b = r(c.querySelector('.cp-slider')); return { dx: Math.abs((a.left + a.width / 2) - (b.left + b.width / 2)), below: a.top >= b.bottom - 6, text: c.querySelector('.cp-val').textContent }; });
      return { sl, vals, icons: document.querySelectorAll('.cp-rows .cp-row-ico').length, under: document.querySelectorAll('.cp-main-row .cp-row-meta span, .cp-fan-row .cp-row-meta span').length, ovf: document.documentElement.scrollWidth > 853 };
    });
    assert.ok(k.sl.length >= 2);
    assert.ok(k.sl.every((x) => Math.abs(x.left - k.sl[0].left) < 0.6 && Math.abs(x.width - k.sl[0].width) < 0.6), `sliders line up: ${JSON.stringify(k.sl.map((x) => [x.left, x.width]))}`);
    assert.ok(k.vals.every((x) => x.dx < 1.5 && x.below), JSON.stringify(k.vals));
    assert.ok(k.vals.every((x) => x.text === 'Off' || /%$/.test(x.text) || x.text === 'On'));
    assert.equal(k.icons, 0, 'no row icons');
    assert.equal(k.under, 0, 'no read-out under the names of slider rows');
    assert.equal(k.ovf, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Leaving: the sidebar has the Leaving button and no gear; Settings is under More; an empty list sends nothing; a saved list is turned off', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-side [data-leaving]');
    assert.equal(await page.locator('.cp-gear, [data-settings]').count(), 0);
    assert.equal(await page.locator('.cp-side [data-leaving] svg').count(), 1);
    assert.equal((await page.$eval('.cp-side [data-leaving]', (b) => b.textContent.trim())), '', 'icon only');
    s.mock.calls.length = 0;
    await page.click('.cp-side [data-leaving]');
    await sleep(900);
    assert.equal(s.mock.calls.length, 0, 'default list is empty: nothing is sent');
    assert.ok(await page.$eval('.cp-side [data-leaving]', (b) => !b.classList.contains('done')));
    await sleep(900);

    await saveSettings(s, (st) => { st.leaving = { entities: ['light.kitchen_island_lights', 'fan.kitchen_table', 'sensor.dining_room_temperature', 'climate.main_floor'] }; });
    const st = await waitUntil(s, (x) => x.leaving.entities.length === 2);
    assert.deepEqual(st.leaving.entities, ['light.kitchen_island_lights', 'fan.kitchen_table'], 'sensors and thermostats cannot be on the list');
    s.mock.setState('light.kitchen_island_lights', { state: 'on' });
    s.mock.setState('fan.kitchen_table', { state: 'on' });
    await sleep(300);
    s.mock.calls.length = 0;
    await page.click('.cp-side [data-leaving]');
    await page.waitForSelector('.cp-side [data-leaving].done');
    const sent = s.mock.calls.map((c) => `${c.domain}.${c.service} ${[].concat(c.data.entity_id)[0]}`).sort();
    assert.deepEqual(sent, ['fan.turn_off fan.kitchen_table', 'light.turn_off light.kitchen_island_lights']);

    await page.click('.cp-nav [data-tab="more"]');
    await page.waitForSelector('.cp-morehub [data-hub="settings"]');
    const labels = await page.$$eval('.cp-morehub .cp-mcard b', (els) => els.map((e) => e.textContent));
    assert.ok(labels.includes('Settings') && labels.includes('Weather'));
    const fits = await page.evaluate(() => { const m = document.querySelector('.cp-morehub').getBoundingClientRect(); const last = [...document.querySelectorAll('.cp-morehub .cp-mcard')].map((e) => e.getBoundingClientRect().bottom); return Math.max(...last) <= 533 && document.documentElement.scrollWidth <= 853 && m.width > 0; });
    assert.equal(fits, true, 'More fits at 853x533');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Settings: Leaving picker adds and removes (lights, fans, media only); a room gets a Floor', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s, '/settings#leaving');
    await page.waitForSelector('.leaving-card');
    assert.equal(await page.locator('[data-nav="leaving"]').count(), 1);
    assert.equal(await page.locator('.leaving-card [data-leaving-item]').count(), 0, 'empty by default');
    await page.click('[data-pick-open="__leaving"]');
    await page.waitForSelector('.picker .pick-row');
    const doms = await page.$$eval('.pick-row[data-pick-add]', (els) => [...new Set(els.map((e) => e.dataset.pickAdd.split('.')[0]))]);
    assert.ok(doms.every((d) => ['light', 'switch', 'input_boolean', 'fan', 'media_player', 'remote', 'cover', 'lock'].includes(d)), doms.join());
    assert.ok(!doms.includes('sensor') && !doms.includes('climate') && !doms.includes('vacuum'));
    await page.fill('[data-pick-q]', 'kitchen island');
    await page.click('.pick-row[data-pick-add="light.kitchen_island_lights"]');
    await page.click('[data-pick-open="__leaving"]');
    await page.fill('[data-pick-q]', 'kitchen table');
    await page.click('[data-pick-filter="fan"]');
    await page.click('.pick-row[data-pick-add="fan.kitchen_table"]');
    await waitUntil(s, (x) => x.leaving.entities.length === 2);
    await page.click('[data-move="leaving"][data-id="fan.kitchen_table"][data-dir="-1"]');
    let st = await waitUntil(s, (x) => x.leaving.entities[0] === 'fan.kitchen_table');
    await page.click('[data-remove="__leaving"][data-eid="light.kitchen_island_lights"]');
    st = await waitUntil(s, (x) => x.leaving.entities.length === 1);
    assert.deepEqual(st.leaving.entities, ['fan.kitchen_table']);

    await page.click('[data-nav="rooms"]');
    await page.waitForSelector('.room-card[data-room="kitchen"] [data-room-floor]');
    assert.deepEqual(await page.$$eval('.room-card[data-room="kitchen"] [data-room-floor] option', (o) => o.map((x) => x.textContent)), ['None', 'Main Floor', 'Upstairs', 'Basement']);
    await page.selectOption('.room-card[data-room="kitchen"] [data-room-floor]', 'upstairs');
    st = await waitUntil(s, (x) => x.rooms.config.kitchen && x.rooms.config.kitchen.floor === 'upstairs');
    assert.equal(st.leaving.entities.length, 1, 'saving rooms keeps the Leaving list');
    await page.selectOption('.room-card[data-room="kitchen"] [data-room-floor]', '');
    st = await waitUntil(s, (x) => !('floor' in x.rooms.config.kitchen));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Shared sidebar backdrop: a picture is behind the glass sidebar on Rooms, Climate, Media, Security and More', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room');
    for (const tab of ['lights', 'climate', 'media', 'security', 'more']) {
      await page.click(`.cp-nav [data-tab="${tab}"]`);
      await sleep(900);
      const v = await page.evaluate(() => {
        const bg = document.querySelector('.cp-sidebg'); const cs = getComputedStyle(bg); const side = getComputedStyle(document.querySelector('.cp-side'));
        const sr = document.querySelector('.cp-side').getBoundingClientRect();
        return { op: Number(cs.opacity), img: cs.backgroundImage.includes('url('), tint: side.backgroundColor, w: sr.width, vis: document.querySelector('.cp-side').getClientRects().length > 0 };
      });
      assert.ok(v.op > 0.9 && v.img, `${tab}: backdrop shown ${JSON.stringify(v)}`);
      assert.equal(v.tint, 'rgba(12, 14, 18, 0.14)');
      assert.ok(v.vis && v.w > 100);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('An individual light added in Settings is its own slider row and is no longer part of Main', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s, '/settings');
    const card = '.room-card[data-room="family_room"]';
    await page.waitForSelector(`${card} [data-main-light="light.family_room_lamp"]`);
    const before = await waitUntil(s, (x) => x.rooms.v3 === true);
    assert.ok(before.rooms.config.family_room.main.lights.includes('light.family_room_lamp'));
    // Devices accepts lights: search, Lights filter, add.
    await page.click(`${card} [data-pick-open][data-list="items"]`);
    await page.fill('[data-pick-q]', 'family room lamp');
    await page.click('[data-pick-filter="light"]');
    await page.click('.pick-row[data-pick-add="light.family_room_lamp"]');
    const st = await waitUntil(s, (x) => x.rooms.config.family_room.items.some((i) => i.id === 'light.family_room_lamp'));
    assert.ok(!st.rooms.config.family_room.main.lights.includes('light.family_room_lamp'), 'it left Main');
    assert.ok(st.rooms.config.family_room.main.lights.length >= 1, 'Main keeps the others');
    assert.equal(await page.locator(`${card} [data-main-light="light.family_room_lamp"]`).count(), 0);
    // Main's own picker marks it as having its own row and will not add it back.
    await page.click(`${card} [data-pick-open][data-list="main"]`);
    await page.fill('[data-pick-q]', 'family room lamp');
    const own = await page.$eval('.pick-row[data-pick-add="light.family_room_lamp"]', (b) => ({ dis: b.disabled, text: b.querySelector('.pick-state').textContent }));
    assert.deepEqual(own, { dis: true, text: 'Own row' });
    await page.keyboard.press('Escape');
    await ctx.close();

    const tab = await page0(s);
    await tab.page.waitForSelector('.cp-room[data-room="family_room"]');
    await tab.page.click('.cp-room[data-room="family_room"]');
    await tab.page.waitForSelector('.cp-row[data-id="light.family_room_lamp"] [data-slider]');
    const v = await tab.page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      const row = document.querySelector('.cp-row[data-id="light.family_room_lamp"]');
      const main = document.querySelector('.cp-main-row [data-room-bri]');
      const sl = row.querySelector('[data-slider]'); const val = row.querySelector('.cp-val');
      return { a: r(sl), m: r(main), dx: Math.abs((r(val).left + r(val).width / 2) - (r(sl).left + r(sl).width / 2)), below: r(val).top >= r(sl).bottom - 6, tog: !!row.querySelector('[data-tog]'), ico: row.querySelectorAll('.cp-row-ico').length, meta: row.querySelectorAll('.cp-row-meta span').length, name: row.querySelector('.cp-row-meta b').textContent };
    });
    assert.ok(Math.abs(v.a.left - v.m.left) < 0.6 && Math.abs(v.a.width - v.m.width) < 0.6, `same slider as Main: ${JSON.stringify([v.a.left, v.a.width, v.m.left, v.m.width])}`);
    assert.ok(v.dx < 1.5 && v.below && v.tog && v.ico === 0 && v.meta === 0, JSON.stringify(v));
    // Main turns off the other lights only; the lamp's own toggle turns off just the lamp.
    s.mock.calls.length = 0;
    await tab.page.click('.cp-main-row [data-room-pwr]');
    for (let i = 0; i < 30 && !s.mock.calls.length; i++) await sleep(100);
    await sleep(300);
    const ids = s.mock.calls.flatMap((c) => [].concat(c.data.entity_id));
    assert.ok(ids.length > 0 && !ids.includes('light.family_room_lamp'), `Main left the lamp alone: ${ids}`);
    s.mock.calls.length = 0;
    await tab.page.click('.cp-row[data-id="light.family_room_lamp"] [data-tog]');
    for (let i = 0; i < 30 && !s.mock.calls.length; i++) await sleep(100);
    assert.deepEqual(s.mock.calls.map((c) => [].concat(c.data.entity_id).join()), ['light.family_room_lamp']);
    assert.deepEqual(tab.errors, []);
    assert.deepEqual(errors, []);
    await tab.ctx.close();
  } finally { await s.close(); }
});
