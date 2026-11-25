'use strict';
// v2.9.7: the menu's buttons (what shows and what each opens), the Home temperature, the Lights and Security popups opened
// directly (their buttons are gone), the Kitchen plate, and the popup layout rules (color balls beside the slider, presets below it).
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openPopup, openHomeMenu, leaveRoom } = require('./helpers');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { startFixtureServer } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const WHOLE = 'whole_room';
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';
const tile = (id) => ({ id });
const OPEN = { light: 'openLight', fan: 'openFan', media_player: 'openGeneric' };
async function tap(page, opener) {
  if (typeof opener === 'string') {
    const key = /data-pill="(\w+)"/.exec(opener)[1];
    if (key === 'main') return openPill(page, 'climate');
    if (key === 'second') return openPill(page, 'climate', 'second');
    return openPill(page, key);
  }
  return openPopup(page, OPEN[opener.id.split('.')[0]], opener.id);
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(rename = {}) {
  const base = makeStateFixtures();
  for (const st of base.states) if (rename[st.entity_id]) st.attributes.friendly_name = rename[st.entity_id];
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(Object.keys(base.states.filter((s) => s.entity_id.startsWith('camera.')).reduce((o, s) => ({ ...o, [s.entity_id]: 1 }), {})).map((id) => [id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(url, { watch } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
  if (watch) await ctx.addInitScript(watch);
  const page = await ctx.newPage();
  const errors = []; const posts = []; const offs = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/service', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.route('**/api/off', (route) => { offs.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts, offs };
}

const menu = async (page) => { await openHomeMenu(page); const r = await page.$$eval('.sheet.menu [data-pill]', (e) => e.map((x) => x.dataset.pill)); await page.keyboard.press('Escape'); await page.waitForSelector('.sheet', { state: 'detached' }); return r; };
const closed = (page) => page.waitForSelector('.sheet', { state: 'detached' });

test('the Home temperature is the first floor, live, number only; Climate in the menu opens both floors with the mode menu', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s.url);
    await leaveRoom(page);
    await page.waitForSelector('#hv:not([hidden]) .tp');
    assert.equal(await page.$eval('.tp-deg', (e) => e.textContent), '74°');
    for (const [state, attributes] of [['off', {}], ['cool', { temperature: 70 }], ['heat_cool', { target_temp_low: 68, target_temp_high: 74, temperature: undefined }]]) {
      s.mock.setState('climate.main_floor', { state, attributes });
      await sleep(250);
      assert.equal(await page.$eval('.tp-deg', (e) => e.textContent), '74°', `${state}: no mode or setpoint text`);
    }
    s.mock.setState('climate.upstairs', { attributes: { current_temperature: 69 } });
    await sleep(250);
    assert.equal(await page.$eval('.tp-deg', (e) => e.textContent), '74°', 'the second floor never moves it');
    s.mock.setState('climate.main_floor', { attributes: { current_temperature: 71.4, temperature: 72 } });
    await page.waitForFunction(() => document.querySelector('.tp-deg') && document.querySelector('.tp-deg').textContent === '71°');

    await openPill(page, 'climate');
    await page.waitForSelector('.sheet.climate');
    assert.deepEqual(await page.$$eval('.sheet .sh-head b', (b) => b.map((x) => x.textContent)), ['Main Floor', 'Second Floor'], 'both floors in one popup');
    s.mock.setState('climate.upstairs', { state: 'heat_cool', attributes: { target_temp_low: 68, target_temp_high: 74 } });
    await sleep(250);
    await page.click('.sheet .nz:nth-child(2) .nf-c .chip');
    assert.deepEqual(await page.$$eval('.sheet .nz:nth-child(2) [data-mode]', (b) => b.map((x) => x.dataset.mode)), ['heat', 'cool', 'heat_cool', 'off']);
    assert.equal(await page.$eval('.sheet .nz:nth-child(2) [data-mode].on', (e) => e.dataset.mode), 'heat_cool');
    await page.keyboard.press('Escape');
    await closed(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

const WATCH = () => {
  window.__pm = [];
  const start = () => new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') { for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.nodeType === 1) window.__pm.push(`${m.addedNodes.length && [...m.addedNodes].includes(n) ? '+' : '-'}${n.tagName}.${n.className}`); }
    }
  }).observe(document.getElementById('hv'), { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', start);
};

test('Home patches in place: through a storm of unrelated events and temperature changes no Home node is added, removed or replaced', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url, { watch: WATCH });
    await leaveRoom(page);
    await page.waitForSelector('#hv:not([hidden]) .tp');
    await sleep(400);
    await page.evaluate(() => { window.__pm.length = 0; window.__tp = document.querySelector('.tp'); });
    const ids = [...s.mock.states.keys()].filter((i) => /^(sensor|number|select|button)\./.test(i)).slice(0, 100);
    let n = 0; const t0 = Date.now();
    while (Date.now() - t0 < 3000) { for (let i = 0; i < 5; i++) { const id = ids[(n++) % ids.length]; s.mock.setState(id, { state: String(n) }); } await sleep(100); }
    s.mock.setState('climate.main_floor', { attributes: { current_temperature: 70 } });
    await page.waitForFunction(() => document.querySelector('.tp-deg') && document.querySelector('.tp-deg').textContent === '70°');
    s.mock.setState('media_player.plex_plex_for_android_tv_4k_tv', { state: 'playing' });
    await sleep(300);
    const r = await page.evaluate(() => ({ pm: window.__pm, same: document.querySelector('.tp') === window.__tp }));
    assert.deepEqual(r.pm, [], 'no element was added to or removed from Home at any point');
    assert.equal(r.same, true, 'the same temperature node');
    await ctx.close();
  } finally { await s.close(); }
});

test('the Lights popup (no menu button now, opened directly; the Kitchen group here): its name, slider and toggle; a toggle sends one group call to /api/lights', { skip }, async () => {
  const s = await stack();
  try {
    const lightsCalls = [];
    const { ctx, page, posts, errors } = await open(s.url);
    await page.route('**/api/lights', (route) => { lightsCalls.push(JSON.parse(route.request().postData())); return route.continue(); });
    await openPopup(page, 'openLights');
    await page.waitForSelector('.sheet.light');
    await sleep(300);
    assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Lights');
    assert.equal(await page.$$eval('.sheet .tgl', (t) => t.length), 1);
    await page.click('.sheet [data-power]');
    await sleep(500);
    assert.equal(lightsCalls.length, 1);
    assert.equal(lightsCalls[0].action, 'power');
    assert.equal(posts.length, 0, 'the group goes through /api/lights, not a per-light service call');
    assert.equal(await page.$$eval('.sheet [data-list], .sheet .lr, .sheet [data-alloff]', (e) => e.length), 0, 'no list and no All Off');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a menu button with nothing real behind it is hidden: no cameras, no thermostats, no speakers; Video and Rooms always show', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url);
    assert.deepEqual(await menu(page), ['home', 'audio', 'video', 'rooms']);
    for (const id of [...s.mock.states.keys()].filter((i) => i.startsWith('camera.'))) s.mock.removeEntity(id);
    for (const id of [...s.mock.states.keys()].filter((i) => i.startsWith('climate.'))) s.mock.removeEntity(id);
    let afterClimate = null;
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      afterClimate = await menu(page);
      if (!afterClimate.includes('home')) break;
    }
    assert.deepEqual(afterClimate, ['audio', 'video', 'rooms']);
    for (const id of [...s.mock.states.keys()].filter((i) => i.startsWith('media_player.') && !i.startsWith('media_player.plex_'))) s.mock.removeEntity(id);
    let afterAudio = null;
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      afterAudio = await menu(page);
      if (!afterAudio.includes('audio')) break;
    }
    assert.deepEqual(afterAudio, ['video', 'rooms'], 'Video and Rooms always show');
    await ctx.close();
  } finally { await s.close(); }
});

test('the Security popup (no menu button now, opened directly) shows both cameras and nothing else when there are no locks or alarms', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url);
    await page.evaluate(() => import('/js/security.js').then((m) => m.openSecurity()));
    await page.waitForSelector('.sheet.security');
    await sleep(300);
    assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Security');
    assert.deepEqual(await page.$$eval('.sheet .sc-cam', (c) => c.map((x) => x.dataset.cam)), ['camera.front_door_clear', 'camera.driveway_clear']);
    assert.equal(await page.$$eval('.sheet .sc-row, .sheet .sc-btn', (e) => e.length), 0, 'no lock or alarm rows');
    await page.keyboard.press('Escape');
    await closed(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('Home is the Kitchen plate alone: Whole Room plus the room paddles in file order, none of the old tiles, strip, shelf or All Off', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, offs, posts } = await open(s.url);
    assert.deepEqual(await page.$$eval('.plate .gang', (g) => g.map((x) => x.dataset.id)), [WHOLE, ISLAND, TABLE, FAN]);
    assert.equal(await page.$('.t[data-id], .strip, .pills, .sh-btn, .shelf, [data-alloff], .pl'), null, 'none of the old Home pieces');
    assert.equal(await page.$('.gang[data-id="climate.main_floor"]'), null, 'no thermostat paddle');
    assert.equal(offs.length, 0);
    assert.equal(posts.length, 0);
    await ctx.close();
  } finally { await s.close(); }
});

// ---- popup layout rule: secondary controls sit centered below the main control, never in a side column ----

async function belowCentered(page, mainSel, rowSel) {
  const g = await page.evaluate(([m, r]) => {
    const a = document.querySelector(`.sheet ${m}`).getBoundingClientRect();
    const b = document.querySelector(`.sheet ${r}`).getBoundingClientRect();
    return { dx: Math.abs((a.left + a.width / 2) - (b.left + b.width / 2)), gap: b.top - a.bottom, overlap: b.left < a.right && b.right > a.left };
  }, [mainSel, rowSel]);
  assert.ok(g.dx <= 4, `${rowSel} is centered under ${mainSel} (off by ${g.dx}px)`);
  assert.ok(g.gap >= 0, `${rowSel} starts below ${mainSel} (gap ${g.gap}px)`);
  return g;
}

// A color row stands beside the slider: within its height, on one side, and the slider stays centered in the popup.
async function besideBar(page, rowSel, side) {
  const g = await page.evaluate(([r]) => {
    const bar = document.querySelector('.sheet [data-bar]').getBoundingClientRect();
    const row = document.querySelector(`.sheet ${r}`).getBoundingClientRect();
    const sh = document.querySelector('.sheet').getBoundingClientRect();
    return { top: row.top - bar.top, bottom: bar.bottom - row.bottom, left: bar.left - row.right, right: row.left - bar.right, bx: Math.abs(bar.left + bar.width / 2 - (sh.left + sh.width / 2)) };
  }, [rowSel]);
  assert.ok(g.top >= -2 && g.bottom >= -2, `${rowSel} stays within the slider's height`);
  assert.ok(side === 'left' ? g.left >= 0 : g.right >= 0, `${rowSel} is on the ${side} of the slider`);
  assert.ok(g.bx <= 3, `the slider stays centered in the popup (${g.bx})`);
}

async function popup(srv, opener, cls) {
  const o = await open(srv.url);
  await tap(o.page, opener);
  await o.page.waitForSelector(`.sheet.${cls}`);
  await sleep(350);
  return o;
}


const RING = (page, sel) => page.$eval(`.sheet ${sel}`, (e) => getComputedStyle(e).boxShadow);

test('color temperature is a column of round tinted balls beside the slider, no text, a ring on the nearest, and each sends turn_on with a kelvin in range', { skip }, async () => {
  const srv = await startFixtureServer(0, {});
  try {
    const { ctx, page, posts, errors } = await popup(srv, tile(TABLE), 'light');
    await besideBar(page, '[data-ks]', 'left');
    assert.equal(await page.$eval('.sheet [data-ks]', (e) => e.classList.contains('balls') && !e.classList.contains('seg')), true, 'balls, not the segmented row');
    const stops = await page.$$eval('.sheet [data-k]', (b) => b.map((x) => Number(x.dataset.k)));
    assert.equal(stops.length, 5);
    assert.ok(stops[0] >= 2700 - 25 && stops.at(-1) <= 6500 + 25 && stops.every((k, i) => i === 0 || k > stops[i - 1]), `warm to cool across the range: ${stops}`);
    assert.deepEqual(await page.$$eval('.sheet [data-k]', (b) => b.map((x) => x.textContent)), ['', '', '', '', ''], 'no kelvin text');
    assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => e.children.length === 0 && /\d\s?K\b|temperature/i.test(e.textContent)).length), 0);
    assert.deepEqual(await page.$$eval('.sheet [data-k]', (b) => b.map((x) => x.getAttribute('aria-label'))), stops.map((k) => `${k} kelvin`), 'named for assistive technology only');
    const look = await page.$$eval('.sheet [data-k]', (b) => b.map((x) => { const r = x.getBoundingClientRect(); const c = getComputedStyle(x); return { w: Math.round(r.width), h: Math.round(r.height), radius: c.borderTopLeftRadius, bg: c.backgroundColor }; }));
    assert.ok(look.every((l) => l.w === l.h && l.w >= 56 && l.radius === '50%'), 'round and at least 56px');
    const rgb = look.map((l) => l.bg.match(/\d+/g).map(Number));
    assert.ok(rgb[0][0] > rgb[0][2] + 60, `warmest is amber: ${rgb[0]}`);
    assert.ok(rgb.at(-1).every((c) => c >= 240) && rgb.at(-1)[2] / rgb.at(-1)[0] > rgb[0][2] / rgb[0][0] + 0.6, `coolest is cool white: ${rgb.at(-1)}`);
    assert.equal(new Set(look.map((l) => l.bg)).size, 5, 'five distinct tints');
    for (let i = 1; i < rgb.length; i++) assert.ok(rgb[i][2] - rgb[i][0] > rgb[i - 1][2] - rgb[i - 1][0], 'tint moves from warm to cool');
    const dx = await page.$$eval('.sheet [data-k]', (b) => { const r = b.map((x) => x.getBoundingClientRect()); const row = document.querySelector('.sheet [data-ks]').getBoundingClientRect(); return Math.abs((r[0].left + r[0].right) / 2 - (row.left + row.right) / 2); });
    assert.ok(dx <= 4, `balls centered in their column (${dx})`);

    assert.equal(await page.$eval('.sheet [data-k].on', (e) => Number(e.dataset.k)), 3650, 'nearest to the current 3270 K');
    assert.equal(await page.$$eval('.sheet [data-k].on', (b) => b.length), 1, 'one ring');
    await sleep(400);
    assert.match(await RING(page, '[data-k].on'), /rgba\((255, 255, 255, 0\.88|236, 232, 224, 0\.6)\) 0px 0px 0px [34](\.\d+)?px/, 'a ring on the active ball');
    assert.doesNotMatch(await RING(page, '[data-k]:not(.on)'), /0px 0px 0px [34](\.\d+)?px/, 'no ring on the others');

    await page.click('.sheet [data-k]:last-child');
    await sleep(400);
    const call = posts.at(-1);
    assert.deepEqual([call.domain, call.service, call.entity_id], ['light', 'turn_on', TABLE]);
    assert.ok(call.data.color_temp_kelvin >= 2700 && call.data.color_temp_kelvin <= 6500, `${call.data.color_temp_kelvin} within min..max`);
    await page.waitForFunction(() => document.querySelector('.sheet [data-k]:last-child').classList.contains('on'));
    assert.equal(await page.$eval('.sheet [data-k]:last-child', (e) => e.getAttribute('aria-pressed')), 'true');
    await page.click('.sheet [data-k]:first-child');
    await sleep(400);
    assert.equal(posts.at(-1).data.color_temp_kelvin, stops[0]);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { srv.stop(); }
});

test('a light with color modes adds a few hue balls in the same style on the other side of the slider, and a hue sends hs_color', { skip }, async () => {
  const srv = await startFixtureServer(0, { HA_MOCK_COLOR_LIGHT: '1' });
  try {
    const { ctx, page, posts } = await popup(srv, tile(ISLAND), 'light');
    await besideBar(page, '[data-ks]', 'left');
    await besideBar(page, '[data-colors]', 'right');
    assert.equal(await page.$eval('.sheet [data-colors]', (e) => e.classList.contains('balls')), true, 'same row style');
    const hues = await page.$$eval('.sheet [data-colors] [data-h]', (b) => b.map((x) => [x.textContent, x.getAttribute('aria-label'), getComputedStyle(x).borderTopLeftRadius]));
    assert.ok(hues.length >= 4 && hues.length <= 5, `a few hues: ${hues.length}`);
    assert.ok(hues.every(([t, l, r]) => t === '' && /^Hue \d+$/.test(l) && r === '50%'));
    await page.click('.sheet [data-colors] [data-h]:nth-child(4)');
    await sleep(400);
    const call = posts.at(-1);
    assert.deepEqual([call.service, call.entity_id], ['turn_on', ISLAND]);
    assert.deepEqual(call.data, { hs_color: [215, 90] });
    await page.waitForFunction(() => document.querySelector('.sheet [data-colors] [data-h]:nth-child(4)').classList.contains('on'));
    assert.equal(await page.$$eval('.sheet [data-k].on', (b) => b.length), 0, 'in hs mode no temperature ball is ringed');
    await ctx.close();
  } finally { srv.stop(); }
});

test('a brightness-only or on/off light shows no secondary row', { skip }, async () => {
  const srv = await startFixtureServer(0, { HA_MOCK_ONOFF_LIGHT: '1' });
  const plain = await startFixtureServer(0, {});
  try {
    const a = await popup(srv, tile(ISLAND), 'light');
    assert.equal(await a.page.$('.sheet .seg'), null);
    await a.ctx.close();
    const b = await popup(plain, tile(ISLAND), 'light');
    assert.equal(await b.page.$('.sheet .seg'), null, 'brightness only: slider and switch');
    assert.ok(await b.page.$('.sheet [data-bar]'));
    await b.ctx.close();
  } finally { srv.stop(); plain.stop(); }
});

test('fan: the preset row sits centered under the speed slider; oscillate and direction sit below too', { skip }, async () => {
  const live = await startFixtureServer(0, {});
  const full = await startFixtureServer(0, { HA_MOCK_FAN: 'full' });
  try {
    const a = await popup(live, tile(FAN), 'fan');
    await belowCentered(a.page, '[data-bar]', '[data-presets]');
    assert.deepEqual(await a.page.$$eval('.sheet [data-preset]', (b) => b.map((x) => x.textContent)), ['Normal', 'Natural', 'Sleep', 'Reverse']);
    assert.deepEqual(await a.page.$$eval('.sheet [data-preset]', (b) => b.map((x) => x.dataset.preset)), ['normal', 'natural', 'sleep', 'reverse']);
    assert.equal(await a.page.$('.sheet .lt-side'), null);
    assert.equal(await a.page.$('.sheet .bounds.chips'), null, 'the old chips are gone');
    assert.equal(await a.page.$eval('.sheet [data-presets]', (e) => e.classList.contains('seg')), true);
    await a.ctx.close();

    const b = await popup(full, tile(FAN), 'fan');
    await belowCentered(b.page, '[data-bar]', '.fn-row');
    await belowCentered(b.page, '.fn-row', '[data-presets]');
    await b.ctx.close();
  } finally { live.stop(); full.stop(); }
});

test('thermostat: the dial is centered under the header and the mode menu still works', { skip }, async () => {
  const srv = await startFixtureServer(0, {});
  try {
    const { ctx, page, posts } = await popup(srv, '[data-pill="main"]', 'climate');
    const g = await page.evaluate(() => { const d = document.querySelector('.sheet .nest').getBoundingClientRect(); const h = document.querySelector('.sheet .sh-head b').getBoundingClientRect(); return { dx: Math.abs((d.left + d.width / 2) - (h.left + h.width / 2)), above: d.top - h.bottom }; });
    assert.ok(g.dx <= 4, `the name is centered over the dial (${g.dx}px)`);
    assert.ok(g.above >= 0, 'the name sits above the dial');
    await page.click('.sheet .nf-c .chip');
    await page.click('.sheet [data-mode="off"]');
    await sleep(400);
    assert.deepEqual(posts.at(-1), { domain: 'climate', service: 'set_hvac_mode', entity_id: 'climate.main_floor', data: { hvac_mode: 'off' } });
    await page.click('.sheet .nf-c .chip');
    await page.click('.sheet [data-mode="cool"]');
    await sleep(400);
    assert.equal(posts.at(-1).data.hvac_mode, 'cool');
    await ctx.close();
  } finally { srv.stop(); }
});
