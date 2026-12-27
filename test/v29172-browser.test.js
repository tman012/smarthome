'use strict';
// v2.9.172 (mock Home Assistant only): the floor temperature centered on an open room's photo, one slider width in every row with its read-out
// centered beneath and no row icons, the Leaving button where the gear was (and Settings under More), the Leaving and Floor settings, and the
// shared backdrop behind the glass sidebar.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_CARDS } = require('./cards-open');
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
  const ctx = await browser.newContext(FIRE); await ctx.addInitScript(OPEN_CARDS);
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

test('Room panel: the name bottom middle, the temperature alone top right; the room\'s controls', { skip }, async () => {
  const s = await stack();
  try {
    // v2.9.175: nothing playing, so the photo is exactly as before (a playing room adds the Now Playing strip and lifts the temperature above it).
    for (const id of ['media_player.android_tv_192_0_2_1220', 'media_player.android_tv_192_0_2_1126', 'media_player.shield_2', 'media_player.shield']) s.mock.setState(id, { state: 'standby' });
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="family_room"]');
    await waitUntil(s, (st) => st.rooms.v3 === true);
    await saveSettings(s, (st) => { st.rooms.config.family_room.floor = 'main'; st.rooms.config.kitchen.floor = 'basement'; });
    await sleep(400);
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dtemp-sm');
    const v = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      return { text: document.querySelector('.cp-dtemp-sm').innerText.trim(), hero: r(document.querySelector('.cp-dhero')), t: r(document.querySelector('.cp-dtemp-sm')), name: r(document.querySelector('.cp-dshow span')), fs: parseFloat(getComputedStyle(document.querySelector('.cp-dtemp-sm')).fontSize), nfs: parseFloat(getComputedStyle(document.querySelector('.cp-dshow span')).fontSize) };
    });
    assert.match(v.text, /^\d+°$/, 'the number alone, no floor label');
    // v2.9.236: small, to the right of the room name, its middle above the name's middle
    // v2.9.244: the temperature sits alone in the top right corner (no icon, no pill), in line with the name
    assert.ok(v.hero.right - v.t.right < v.hero.width * 0.06, `top right (${v.t.right} vs ${v.hero.right})`);

    assert.equal(await page.locator('.cp-dtemp-sm svg').count(), 0, 'no thermometer icon');
    // v2.9.245: the room's name is at the bottom, in the middle, a little off the edge (a tap shows the controls)
    assert.ok(Math.abs((v.name.left + v.name.right) / 2 - (v.hero.left + v.hero.right) / 2) < 6 && v.name.top > v.hero.top + v.hero.height / 2 && v.hero.bottom - v.name.bottom > 10, `room name in the middle of the lower half (above the controls when they show): ${JSON.stringify([v.name, v.hero])}`)

    // The Kitchen is on the Basement, whose sensor reads unknown in the mock home: no temperature. Its rows: Main and the fan.
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForFunction(() => document.querySelector('.cp-dshow span') && document.querySelector('.cp-dshow span').textContent === 'Kitchen');
    await page.waitForSelector('.cp-fan-row .cp-slider');
    assert.equal(await page.locator('.cp-dtemp-sm').count(), 0, 'no reading, no temperature');
    const k = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      const sl = [...document.querySelectorAll('.cp-rows .cp-slider')].map(r);
      const vals = [...document.querySelectorAll('.cp-sl-col')].map((c) => { const a = r(c.querySelector('.cp-val')); const b = r(c.querySelector('.cp-slider')); return { dx: Math.abs((a.left + a.width / 2) - (b.left + b.width / 2)), below: a.top >= b.bottom - 6, text: c.querySelector('.cp-val').textContent }; });
      return { sl, vals, icons: document.querySelectorAll('.cp-rows .cp-row-ico').length, cards: document.querySelectorAll('.cp-dcards .cp-rows > .cp-row, .cp-dcards .cp-mainwrap > .cp-row').length, under: document.querySelectorAll('.cp-main-row .cp-row-meta span, .cp-fan-row .cp-row-meta span').length, ovf: document.documentElement.scrollWidth > 853 };
    });
    assert.ok(k.sl.length >= 2);
    // v2.9.237: one card each along the bottom: the sliders are the same width and at the same height
    assert.ok(k.sl.every((x) => Math.abs(x.top - k.sl[0].top) < 0.6 && Math.abs(x.width - k.sl[0].width) < 0.6), `sliders line up: ${JSON.stringify(k.sl.map((x) => [x.left, x.top, x.width]))}`);
    assert.ok(k.vals.every((x) => x.dx < 1.5 && x.below), JSON.stringify(k.vals));
    assert.ok(k.vals.every((x) => x.text === 'Off' || /%$/.test(x.text) || x.text === 'On'));
    assert.equal(k.icons, k.cards, 'v2.9.237: every card has its icon');
    assert.equal(k.under, 0, 'no read-out under the names of slider rows');
    assert.equal(k.ovf, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Leaving: a larger sidebar button opens a 4-digit keypad; only the correct server-checked code runs the list', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-side [data-leaving]');
    assert.equal(await page.locator('.cp-gear, [data-settings]').count(), 0);
    assert.equal(await page.locator('.cp-side [data-leaving] svg').count(), 1);
    assert.equal((await page.$eval('.cp-side [data-leaving]', (b) => b.textContent.trim())), '', 'icon only');
    const leaveSize = await page.$eval('.cp-side [data-leaving]', (b) => { const r = b.getBoundingClientRect(); const s = b.querySelector('svg').getBoundingClientRect(); return { w: r.width, h: r.height, iw: s.width, ih: s.height }; });
    assert.ok(leaveSize.w >= 48 && leaveSize.h >= 48 && leaveSize.iw >= 30, `leave button should be noticeably larger: ${JSON.stringify(leaveSize)}`);
    s.mock.calls.length = 0;
    await page.click('.cp-side [data-leaving]');
    await page.waitForSelector('[data-leave-pad]:not([hidden])');
    assert.equal(await page.locator('[data-leave-pad] [data-leave-key]').count(), 11);
    assert.equal((await page.$eval('[data-leave-pad] .cp-pad-card', (el) => el.textContent.replace(/\d/g, '').trim())), '');
    await page.click('[data-leave-key="1"]');
    await page.click('[data-leave-key="2"]');
    await page.click('[data-leave-key="3"]');
    await page.click('[data-leave-key="4"]');
    await page.waitForSelector('.cp-pad-card.nope');
    await sleep(500);
    assert.equal(s.mock.calls.length, 0, 'no code set: the keypad cannot succeed');
    assert.ok(await page.$eval('.cp-side [data-leaving]', (b) => !b.classList.contains('done')));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-leave-pad]').hidden);

    await saveSettings(s, (st) => { st.leaving = { entities: ['light.kitchen_island_lights', 'fan.kitchen_table', 'sensor.dining_room_temperature', 'climate.main_floor'], code: '2580' }; });
    const st = await waitUntil(s, (x) => x.leaving.entities.length === 2 && x.leaving.codeSet === true);
    assert.deepEqual(st.leaving.entities, ['light.kitchen_island_lights', 'fan.kitchen_table'], 'sensors and thermostats cannot be on the list');
    assert.ok(!('code' in st.leaving) && !('salt' in st.leaving) && !('hash' in st.leaving), 'the code never comes back from the API');
    const snap = (await s.req({ path: '/api/state' })).json;
    const lv = snap.settings && snap.settings.leaving;
    assert.ok(lv && lv.codeSet && !('code' in lv) && !('salt' in lv) && !('hash' in lv), 'state snapshot must not expose the code');
    s.mock.setState('light.kitchen_island_lights', { state: 'on' });
    s.mock.setState('fan.kitchen_table', { state: 'on' });
    await sleep(300);
    s.mock.calls.length = 0;
    await page.click('.cp-side [data-leaving]');
    await page.waitForSelector('[data-leave-pad]:not([hidden])');
    await page.keyboard.type('1111');
    await page.waitForSelector('.cp-pad-card.nope');
    await sleep(400);
    assert.equal(s.mock.calls.length, 0, 'wrong code: nothing is sent');
    await page.keyboard.type('2580');
    await page.waitForSelector('.cp-side [data-leaving].done');
    assert.ok(await page.$eval('[data-leave-pad]', (el) => el.hidden), 'keypad closes on success');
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
    const codeInp = page.locator('[data-leaving-code]');
    assert.equal(await codeInp.getAttribute('type'), 'password');
    assert.equal(await codeInp.getAttribute('maxlength'), '4');
    await codeInp.fill('2580');
    const afterCode = await waitUntil(s, (x) => x.leaving && x.leaving.codeSet === true);
    assert.ok(!('code' in afterCode.leaving) && !('hash' in afterCode.leaving) && !('salt' in afterCode.leaving));
    assert.equal(await codeInp.inputValue(), '');
    assert.equal(await codeInp.getAttribute('placeholder'), '••••');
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

test('v2.9.196: one shared navy backdrop runs edge to edge under the lighter navy sidebar panel on every tab; no photo, no separate sidebar picture', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room');
    await page.waitForFunction(() => document.querySelector('.cp-root'));
    for (const tab of ['lights', 'climate', 'media', 'security', 'more']) {
      await page.click(`.cp-nav [data-tab="${tab}"]`);
      await sleep(900);
      const v = await page.evaluate(() => {
        const bg = document.querySelector('.cp-root');
        const side = document.querySelector('.cp-side');
        const main = document.querySelector('.cp-main');
        const br = bg.getBoundingClientRect();
        const sr = side.getBoundingClientRect();
        const mr = main.getBoundingClientRect();
        const cs = getComputedStyle(side);
        const bs = getComputedStyle(bg);
        const blur = `${cs.backdropFilter} ${cs.webkitBackdropFilter}`;
        return {
          sidebg: !!document.querySelector('.cp-sidebg'),
          bgLeft: br.left, bgRight: br.right, bgTop: br.top, bgBottom: br.bottom,
          sideLeft: sr.left, sideRight: sr.right, mainLeft: mr.left,
          tint: cs.backgroundColor, blur, vis: side.getClientRects().length > 0, w: sr.width,
          hasPhoto: /url\(/.test(bs.backgroundImage), gradient: /gradient/.test(bs.backgroundImage), ambient: getComputedStyle(document.querySelector('.cp-bg')).display,
        };
      });
      assert.equal(v.sidebg, false, `${tab}: no separate sidebar picture`);
      assert.ok(v.bgLeft <= 0 && v.bgRight >= 853 && v.bgTop <= 0 && v.bgBottom >= 533, `${tab}: page background is not full viewport ${JSON.stringify(v)}`);
      assert.ok(v.bgLeft <= v.sideLeft && v.bgRight >= v.sideRight, `${tab}: background does not run under the sidebar`);
      assert.ok(v.mainLeft >= v.sideRight - 1, `${tab}: content starts right of the sidebar`);
      assert.ok(v.gradient && !v.hasPhoto, `${tab}: the shared navy gradient, no photo`);
      assert.equal(v.ambient, 'none', `${tab}: no blurred ambient photo layer`);
      assert.equal(v.tint, 'rgba(34, 62, 96, 0.3)');
      assert.ok(!/blur/.test(v.blur));
      assert.ok(v.vis && v.w > 100);
    }
    await page.goto(`http://127.0.0.1:${s.port}/settings`);
    await page.waitForSelector('.nav');
    const set = await page.evaluate(() => {
      const nav = document.querySelector('.nav');
      const app = document.querySelector('.app');
      const cs = getComputedStyle(nav);
      const before = getComputedStyle(app, '::before');
      const body = getComputedStyle(document.body);
      const main = getComputedStyle(document.querySelector('.main'));
      return {
        tint: cs.backgroundColor, blur: `${cs.backdropFilter} ${cs.webkitBackdropFilter}`,
        beforeImg: before.backgroundImage, beforeW: before.width, bodyBg: body.backgroundColor, mainBg: main.backgroundColor,
        navLeft: nav.getBoundingClientRect().left,
      };
    });
    assert.ok(set.beforeImg === 'none' || set.beforeW === '0px' || set.beforeW === 'auto', `settings nav must not have its own picture: ${JSON.stringify(set)}`);
    assert.equal(set.tint, 'rgba(34, 62, 96, 0.3)', 'Settings sidebar: the same lighter navy panel');
    assert.ok(!/blur/.test(set.blur));
    assert.equal(set.navLeft, 0);
    assert.deepEqual(errors.filter((e) => !/luma/i.test(e)), []);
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
    assert.ok(Math.abs(v.a.top - v.m.top) < 0.6 && Math.abs(v.a.width - v.m.width) < 0.6, `v2.9.237: same slider as Main (its own card beside it): ${JSON.stringify([v.a.left, v.a.width, v.m.left, v.m.width])}`);
    assert.ok(v.dx < 1.5 && v.below && v.tog && v.ico === 1 && v.meta === 0, JSON.stringify(v));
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
