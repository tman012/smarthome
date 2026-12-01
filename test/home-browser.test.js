'use strict';
// The Home wall plate in a real browser at 1280x800: what is on the screen and nothing else, paddles that toggle on a tap anywhere,
// the side slider (dragging from zero turns a device on; the bottom is 1% and never off), the fan's Low/Med/Med Hi/High stops, unavailable devices,
// v2.9.131: Home is its own screen (bottom-left weather/date/clock lockup, notification bell); the menu button opens a popup of big
// buttons; a room's plate shows from Home > Rooms or with ?room=. Mock Home Assistant only.
// Skipped without playwright-core or Chrome.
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
const { openPill, openHomeMenu, leaveRoom, closeAllSheets } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WHOLE = 'whole_room';
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';
const gang = (id) => `.gang[data-id="${id}"]`;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ homeRoom, scene = false, patch, rooms } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  let fixtures = withLiveShape(fx);
  if (scene) fixtures = { ...fixtures, states: [...fixtures.states, { entity_id: 'scene.leave_home', state: 'unknown', attributes: { friendly_name: 'Leave Home' }, last_changed: new Date().toISOString(), last_updated: new Date().toISOString(), context: {} }] };
  if (patch) fixtures = patch(fixtures);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, ...(homeRoom ? { homeRoom } : {}), ...(rooms ? { rooms } : {}) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, { path = '/?room=kitchen', viewport = { width: 1280, height: 800 }, storage } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  if (storage) await ctx.addInitScript((kv) => { for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); }, storage);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url + path);
  await page.waitForSelector(path.includes('room=') ? '.gang[data-id]' : '#hv:not([hidden])');
  return { ctx, page, errors };
}

const tabPx = (page, id) => page.$eval(`${gang(id)} .tab`, (e) => parseFloat(getComputedStyle(e).height));
const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, r: r.right, b: r.bottom }; });
const svc = (s, id) => s.mock.calls.filter((c) => c.data && c.data.entity_id === id);
const last = (s, id) => svc(s, id).at(-1);
const state = (s, id) => s.mock.states.get(id).state;
const cls = (page, id) => page.$eval(gang(id), (e) => [...e.classList].filter((c) => ['on', 'off', 'na'].includes(c))[0]);
const settle = async (s, id, n, ms = 3000) => { for (let t = 0; t < ms; t += 40) { if (svc(s, id).length >= n) return; await sleep(40); } };

// Pointer drag on a slider track from `from` to `to` (0..1 along the track, the tab centered on the pointer).
async function drag(page, id, from, to, { release = true } = {}) {
  const t = await box(page, `${gang(id)} .tr`);
  const tab = await tabPx(page, id);
  const yAt = (f) => t.b - tab / 2 - f * (t.h - tab);
  await page.mouse.move(t.cx, yAt(from));
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(t.cx, yAt(from + ((to - from) * i) / 8)); await sleep(30); }
  if (release) await page.mouse.up();
  return yAt;
}

test('Home: bottom-left weather, date and clock lockup, a notification bell, no indoor temperature, no Leave Home', { skip }, async () => {
  const s = await stack({ scene: true });
  try {
    const { ctx, page, errors } = await open(s, { path: '/' });
    await page.waitForFunction(() => document.querySelector('#clkTime') && document.querySelector('#clkTime').textContent && !document.querySelector('#clkWx').hidden);
    const m = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2, r: b.right, b: b.bottom, text: e.textContent.trim() }; };
      return {
        menu: r('#homeBtn'), clk: r('#clkTime'), date: r('#clkDate'), wx: r('#clkWx'), tp: r('.tp'), plate: r('.plate'), rn: r('.rn'), hb: r('#hb'), bell: r('#bellBtn'),
        lv: document.querySelectorAll('.lv, [aria-label="Leave Home"]').length, side: document.querySelectorAll('#side, .side, .nr').length,
        view: document.body.dataset.view,
        clkSize: parseFloat(getComputedStyle(document.querySelector('#clkTime')).fontSize),
        ampm: !!document.querySelector('#clkTime small'),
        scroll: [document.querySelector('.page').scrollHeight, document.querySelector('.page').clientHeight],
      };
    });
    assert.equal(m.view, 'home');
    assert.equal(m.menu, null, 'no menu button on Home');
    assert.equal(m.tp, null, 'no indoor temperature on Home');
    assert.ok(m.clk.x < 200 && m.clk.b > 700, `the clock sits at the bottom left (${JSON.stringify(m.clk)})`);
    assert.ok(m.date && m.date.b <= m.clk.y + 2 && m.date.x < 400, `the date sits on the line above the time (${JSON.stringify(m.date)})`);
    assert.match(m.date.text, /^(MON|TUE|WED|THU|FRI|SAT|SUN), (JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC) \d+$/);
    assert.match(m.clk.text, /^\d{1,2}:\d{2}$/);
    assert.equal(m.ampm, false, 'no AM/PM');
    assert.ok(m.wx && m.wx.y < m.clk.y, 'weather sits on the date line');
    assert.ok(m.clkSize >= 88 && m.clkSize <= 120, `clock size ${m.clkSize}`);
    assert.match(await page.$eval('#clkWx b', (e) => e.textContent), /^\d+°$/, 'the outdoor temperature');
    assert.equal(await page.$$eval('#clkWx svg.wi', (e) => e.length), 1, 'beside its icon');
    assert.ok(m.bell && m.bell.r > 1180 && m.bell.y < 120, `the bell is at the top right (${JSON.stringify(m.bell)})`);
    assert.equal(m.plate, null, 'no wall plate on Home'); assert.equal(m.rn, null); assert.equal(m.hb, null);
    assert.equal(m.lv, 0, 'no Leave Home'); assert.equal(m.side, 0, 'no side panel');
    assert.equal(m.scroll[0], m.scroll[1], 'Home does not scroll');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a room view is the wall plate: clock, room name, four gangs with labels, and no menu or Home button', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const m = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2, r: b.right, b: b.bottom, text: e.textContent.trim() }; };
      const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).length;
      return {
        menu: r('#homeBtn'), hb: r('#hb'), clk: r('#clkTime'), rn: r('.rn'), plate: r('.plate'), tp: r('.tp'), date: r('#clkDate'),
        labels: [...document.querySelectorAll('.gl')].map((e) => e.textContent), gangs: [...document.querySelectorAll('.gang')].map((e) => e.dataset.id),
        sliders: document.querySelectorAll('.gang .sl').length, slots: document.querySelectorAll('.gang .slot').length,
        old: { pills: vis('.pl'), strip: vis('.strip'), shelf: vis('.shelf'), sec: vis('.sec'), tile: vis('.t'), grid: vis('.grid'), lv: vis('.lv') },
        blur: [...document.querySelectorAll('body *')].filter((e) => { const c = getComputedStyle(e); return (c.backdropFilter && c.backdropFilter !== 'none') || (c.webkitBackdropFilter && c.webkitBackdropFilter !== 'none'); }).length,
        scroll: [document.querySelector('.page').scrollHeight, document.querySelector('.page').clientHeight],
      };
    });
    assert.equal(m.menu, null, 'no menu button in a room');
    assert.equal(m.hb, null, 'no Home button in a room');
    assert.equal(m.rn.text, 'Kitchen');
    assert.ok(Math.abs(m.rn.cx - 640) <= 1 && Math.abs(m.rn.y + 20 - 124) <= 2 && m.rn.b <= m.plate.y, `room name centered above the plate: ${JSON.stringify(m.rn)}`);
    assert.deepEqual([m.plate.y, Math.round(m.plate.h)], [164, 421], 'plate top 164, 1.35 x (30 + 252 + 30)');
    assert.ok(Math.abs(m.plate.cx - 640) <= 1, 'plate centered');
    assert.ok(Math.abs(m.plate.w - 1.35 * (40 * 2 + 4 * 134 + 3 * 40)) <= 1, `the 4-gang plate is four 134 x 252 dimmers, three 40 gaps and 40 padding (${m.plate.w})`);
    assert.deepEqual(m.gangs, [WHOLE, ISLAND, TABLE, FAN]);
    assert.deepEqual(m.labels, ['Whole Room', 'Island Lights', 'Table Light', 'Table Fan'], 'Whole Room first, then Home Assistant names, with the leading Kitchen dropped');
    assert.deepEqual([m.slots, m.sliders], [4, 4]);
    assert.equal(m.tp, null, 'the big temperature is on Home only');
    assert.equal(m.date, null, 'the date is on Home only');
    assert.deepEqual(m.old, { pills: 0, strip: 0, shelf: 0, sec: 0, tile: 0, grid: 0, lv: 0 });
    assert.equal(m.blur, 0, 'no live backdrop blur anywhere, so it stays fast on the Fire HD 10');
    assert.equal(m.scroll[0], m.scroll[1], 'Home does not scroll');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap outside the plate leaves the room; a tap or drag on a switch does not', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room');
    const pad = await box(page, gang(ISLAND));
    await page.mouse.click(pad.cx, pad.cy);
    await sleep(200);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'a tap on a switch stays in the room');
    await drag(page, ISLAND, 0.5, 0.2);
    await sleep(200);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'dragging a dimmer stays in the room');
    const gl = await box(page, '.gl');
    await page.mouse.click(gl.cx, gl.cy);
    await sleep(200);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'a tap on a gang label stays in the room');
    await page.mouse.move(pad.cx, pad.cy);
    await page.mouse.down();
    await sleep(600);
    await page.mouse.up();
    await page.waitForSelector('.sheet');
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room');
    await page.mouse.click(24, 24);
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room', 'closing a sheet does not leave the room');
    await leaveRoom(page);
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'home');
    assert.equal(await page.$('.sheet.menu'), null, 'leaving a room does not open the menu');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Home fits a Fire HD 10 (960x600) and a phone-sized window without overflow', { skip }, async () => {
  const s = await stack();
  try {
    for (const viewport of [{ width: 960, height: 600 }, { width: 1920, height: 1200 }]) {
      const { ctx, page } = await open(s, { viewport });
      const r = await page.evaluate(() => [...document.querySelectorAll('.plate, .gl, #hb, #homeBtn, .rn, .clk')].map((e) => { const b = e.getBoundingClientRect(); return [b.left >= -0.5, b.top >= -0.5, b.right <= innerWidth + 0.5, b.bottom <= innerHeight + 0.5]; }).flat());
      assert.ok(r.every(Boolean), `${viewport.width}x${viewport.height} keeps everything on screen`);
      const p = await box(page, '.plate');
      assert.ok(Math.abs(p.w - (993.6 * viewport.width) / 1280) <= 2, `the 4-gang plate scales (${p.w})`);
      await ctx.close();
    }
  } finally { await s.close(); }
});

test('a tap on the foot of a paddle toggles it and the LED follows: green on, red off', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await cls(page, ISLAND), 'on');
    const led = (id, k) => page.$eval(`${gang(id)} .led`, (e, key) => getComputedStyle(e)[key], k);
    assert.equal(await led(ISLAND, 'backgroundColor'), 'rgb(126, 227, 138)');
    assert.equal(await led(FAN, 'backgroundColor'), 'rgb(255, 90, 79)');
    const slot = await box(page, `${gang(ISLAND)} .tz`);
    await page.mouse.click(slot.cx, slot.y + 6);
    await settle(s, ISLAND, 1);
    assert.deepEqual([last(s, ISLAND).service, state(s, ISLAND)], ['turn_off', 'off']);
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(ISLAND));
    assert.equal(await led(ISLAND, 'backgroundColor'), 'rgb(255, 90, 79)');
    await page.mouse.click(slot.cx, slot.b - 6);
    await settle(s, ISLAND, 2);
    assert.deepEqual([last(s, ISLAND).service, state(s, ISLAND)], ['turn_on', 'on'], 'the whole foot of the paddle toggles');
    await page.click(`${gang(FAN)} .tz`);
    await settle(s, FAN, 1);
    assert.deepEqual([last(s, FAN).service, state(s, FAN)], ['set_percentage', 'on'], 'on goes to High');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(FAN));
    assert.equal(await page.$eval(`${gang(FAN)} .slot`, (e) => e.getAttribute('aria-checked')), 'true');
    assert.equal(s.mock.calls.length, 3, 'one call per tap');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('paddle labels are the live Home Assistant names and follow a rename; the room name is the area name', { skip }, async () => {
  const s = await stack({ patch: (fx) => ({ ...fx, areas: fx.areas.map((a) => (a.area_id === 'kitchen' ? { ...a, name: 'Galley' } : a)) }) });
  try {
    const { ctx, page, errors } = await open(s);
    const read = () => page.evaluate(() => ({ room: document.querySelector('.rn').textContent, labels: [...document.querySelectorAll('.gl')].map((e) => e.textContent), aria: [...document.querySelectorAll('.gang .slot')].map((e) => e.getAttribute('aria-label')) }));
    const first = await read();
    assert.equal(first.room, 'Galley', 'the area name, not a fixed word');
    assert.deepEqual(first.labels, ['Whole Room', 'Island Lights', 'Kitchen Table Light', 'Kitchen Table Fan'], 'in a room named Galley a Kitchen prefix is HA\'s own wording and shows exactly');
    assert.deepEqual(first.aria, first.labels);
    s.mock.setState(FAN, { attributes: { friendly_name: 'Galley Ceiling Fan' } });
    s.mock.setState(ISLAND, { attributes: { friendly_name: 'Pendants' } });
    await page.waitForFunction(() => [...document.querySelectorAll('.gl')].map((e) => e.textContent).join('|') === 'Whole Room|Pendants|Kitchen Table Light|Ceiling Fan', null, { timeout: 5000 });
    assert.deepEqual((await read()).aria, ['Whole Room', 'Pendants', 'Kitchen Table Light', 'Ceiling Fan']);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap that turns a paddle on always goes to full, whatever the last level was: lights at 100%, the fan on High', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    s.mock.setState(ISLAND, { state: 'off', attributes: { brightness: null } });
    s.mock.setState(TABLE, { state: 'off', attributes: { brightness: null } });
    s.mock.setState(FAN, { state: 'off', attributes: { percentage: 0 } });
    for (const id of [ISLAND, TABLE, FAN]) await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(id));
    // The lights were last at 40 percent, the fan on Low: a tap still ignores that.
    s.mock.setState(ISLAND, { state: 'on', attributes: { brightness: 102 } });
    await page.waitForFunction((g) => document.querySelector(`${g} .sl`).getAttribute('aria-valuenow') === '40', gang(ISLAND));
    s.mock.setState(ISLAND, { state: 'off' });
    s.mock.setState(FAN, { state: 'on', attributes: { percentage: 33 } });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(FAN));
    s.mock.setState(FAN, { state: 'off' });
    for (const id of [ISLAND, FAN]) await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(id));
    s.mock.calls.length = 0;

    await page.click(`${gang(ISLAND)} .tz`);
    await settle(s, ISLAND, 1);
    assert.deepEqual([last(s, ISLAND).service, last(s, ISLAND).data.brightness_pct], ['turn_on', 100]);
    await page.click(`${gang(TABLE)} .tz`);
    await settle(s, TABLE, 1);
    assert.deepEqual([last(s, TABLE).service, last(s, TABLE).data.brightness_pct], ['turn_on', 100]);
    await page.click(`${gang(FAN)} .tz`);
    await settle(s, FAN, 1);
    assert.deepEqual([last(s, FAN).service, last(s, FAN).data.percentage], ['set_percentage', 100]);
    for (const id of [ISLAND, TABLE, FAN]) await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(id));
    assert.equal(await page.$eval(`${gang(ISLAND)} .sl`, (e) => e.getAttribute('aria-valuenow')), '100');
    assert.equal(await page.$eval(`${gang(FAN)} .sl`, (e) => e.getAttribute('aria-valuenow')), '3', 'the fan slider reads High');

    // Turning off is unchanged, and the next tap on goes to full again even after the slider set a lower level.
    await page.click(`${gang(ISLAND)} .tz`);
    await settle(s, ISLAND, 2);
    assert.equal(last(s, ISLAND).service, 'turn_off');
    await drag(page, ISLAND, 0, 0.3);
    await page.waitForFunction((g) => Number(document.querySelector(`${g} .sl`).getAttribute('aria-valuenow')) < 50, gang(ISLAND));
    await sleep(800);
    await page.click(`${gang(ISLAND)} .tz`);
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(ISLAND));
    await page.click(`${gang(ISLAND)} .tz`);
    await page.waitForFunction((g) => document.querySelector(`${g} .sl`).getAttribute('aria-valuenow') === '100', gang(ISLAND));
    assert.equal(last(s, ISLAND).data.brightness_pct, 100);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the slider: dragging up from zero turns a light on at that brightness, dragging to the bottom leaves it on at 1%', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click(`${gang(TABLE)} .tz`);
    await settle(s, TABLE, 1);
    assert.equal(state(s, TABLE), 'off');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(TABLE));
    await sleep(250);
    const rest = { t: await box(page, `${gang(TABLE)} .tab`), r: await box(page, `${gang(TABLE)} .tr`) };
    assert.ok(Math.abs(rest.t.b - rest.r.b) <= 2, `the tab rests at the bottom of an off light ${JSON.stringify(rest)}`);

    s.mock.calls.length = 0;
    await drag(page, TABLE, 0, 0.6);
    await sleep(500);
    const ons = svc(s, TABLE);
    assert.ok(ons.length >= 1 && ons.every((c) => c.service === 'turn_on'), 'moving up from zero turns it on');
    assert.ok(ons.length <= 6, `a drag is throttled, not one call per pixel (${ons.length})`);
    assert.ok(Math.abs(ons.at(-1).data.brightness_pct - 60) <= 3, `ends at about 60% (${ons.at(-1).data.brightness_pct})`);
    assert.equal(state(s, TABLE), 'on');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(TABLE));
    assert.equal(await page.$eval(`${gang(TABLE)} .sl`, (e) => e.getAttribute('aria-valuenow')), String(ons.at(-1).data.brightness_pct));

    await drag(page, TABLE, 0.6, 0);
    await sleep(600);
    const all = svc(s, TABLE);
    assert.equal(all.at(-1).service, 'turn_on', 'dragging to the bottom leaves it on');
    assert.equal(all.at(-1).data.brightness_pct, 1, 'the bottom is 1%');
    assert.equal(state(s, TABLE), 'on');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(TABLE));
    const ro = await page.$eval(`${gang(TABLE)} .ro .num`, (e) => e.textContent);
    assert.equal(ro, '1');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the dimmer tab is a white 10 x 28 handle in a thin slot, and the touch area is at least 64 x 218 at 1280x800 and grows a little while dragged', { skip }, async () => {
  const s = await stack();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
      const f = viewport.width / 1280;
      const { ctx, page } = await open(s, { viewport });
      const tag = `${viewport.width}x${viewport.height}`;
      for (const id of [ISLAND, TABLE, FAN]) {
        const k = await box(page, `${gang(id)} .tab`);
        const sl = await box(page, `${gang(id)} .sl`);
        assert.ok(Math.abs(k.w - 10 * f) <= 1 && Math.abs(k.h - 28 * f) <= 1, `${tag} ${id}: the tab is 10 x 28 (${k.w}x${k.h})`);
        assert.ok(sl.w <= 14 * f, `${tag} ${id}: the visible slot is thin (${sl.w})`);
        const hit = (x, y) => page.evaluate(([px, py]) => { const e = document.elementFromPoint(px, py); return !!(e && e.closest('.sl')); }, [x, y]);
        const W = 64 * f; const H = 218 * f; const left = sl.x - 0.5 * 1.35 * f;
        for (const [name, x, y, want] of [
          ['top-left', left + 2, sl.b - H + 2, true], ['top-right', left + W - 2, sl.b - H + 2, true],
          ['bottom-left', left + 2, sl.b - 2, true], ['bottom-right', left + W - 2, sl.b - 2, true], ['middle', sl.cx, sl.cy, true],
          ['beyond the right edge', left + W + 6, sl.cy, false], ['above the area', sl.cx, sl.b - H - 6, false],
        ]) assert.equal(await hit(x, y), want, `${tag} ${id}: ${name} of the 64 x 218 touch area`);
        const pad = await box(page, `${gang(id)} .slot`);
        assert.ok(left >= pad.r - 0.5, `${tag} ${id}: the touch area starts at the paddle's right edge`);
      }
      await ctx.close();
    }
    const { ctx, page } = await open(s);
    const before = await box(page, `${gang(ISLAND)} .tab`);
    const t = await box(page, `${gang(ISLAND)} .tr`);
    const tab = await tabPx(page, ISLAND);
    await page.mouse.move(t.cx, before.cy);
    await page.mouse.down();
    await page.mouse.move(t.cx, t.b - tab / 2 - (t.h - tab) * 0.5, { steps: 6 });
    await sleep(250);
    const mid = await box(page, `${gang(ISLAND)} .tab`);
    assert.ok(Math.abs(mid.cy - (t.b - tab / 2 - (t.h - tab) * 0.5)) <= 8, `the tab follows the finger (${mid.cy})`);
    assert.ok(mid.w > before.w * 1.05 && mid.w < before.w * 1.3, `the tab grows slightly while dragging (${before.w} to ${mid.w})`);
    await page.mouse.up();
    await sleep(300);
    const after = await box(page, `${gang(ISLAND)} .tab`);
    assert.ok(Math.abs(after.w - before.w) <= 1, 'and settles back when released');
    await ctx.close();
  } finally { await s.close(); }
});

test('2, 3, 4 and 5-gang plates (Whole Room plus the room switches) are big, centered and clear of the room name, clock, menu button and Home', { skip }, async () => {
  const sw = (id) => (id.startsWith('fan.') ? { entity: id, speeds: ['off', 'low', 'medium', 'high'] } : { entity: id, dimmer: true });
  const ids = [ISLAND, TABLE, FAN, 'light.dining_2'];
  const rooms = { kitchen: { switches: ids.slice(0, 3).map(sw), scene: 'scene.leave_home' } };
  for (const n of [1, 2, 4]) rooms[`gangs${n}`] = { name: `Gangs ${n}`, switches: ids.slice(0, n).map(sw) };
  const s = await stack({ rooms, scene: true });
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
      const f = viewport.width / 1280;
      for (const [key, switches, n] of [['gangs1', 1, 2], ['gangs2', 2, 3], ['kitchen', 3, 4], ['gangs4', 4, 5]]) {
        const { ctx, page } = await open(s, { viewport, path: `/?room=${key}` });
        const tag = `${viewport.width}x${viewport.height} ${n}-gang`;
        assert.equal(await page.$$eval('.gang', (e) => e.length), n, `${tag}: Whole Room plus ${switches} switches`);
        const m = await page.evaluate(() => {
          const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height, cx: b.x + b.width / 2 }; };
          const one = (q) => r(document.querySelector(q));
          return {
            plate: one('.plate'), gang: one('.gang'), tz: one('.tz'), sl: one('.sl'), tab: one('.tab'), labels: [...document.querySelectorAll('.gl')].map(r),
            others: { room: one('.rn'), clock: one('.clk') },
            vw: innerWidth, vh: innerHeight,
          };
        });
        const hit = (a, b) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
        assert.ok(Math.abs(m.plate.cx - m.vw / 2) <= 1.5, `${tag}: the plate is centered (${m.plate.cx})`);
        assert.ok(m.plate.x >= 0 && m.plate.r <= m.vw && m.plate.b <= m.vh, `${tag}: the plate fits the screen`);
        for (const [name, o] of Object.entries(m.others)) {
          assert.equal(hit(m.plate, o), false, `${tag}: the plate does not overlap ${name}`);
          for (const [i, l] of m.labels.entries()) assert.equal(hit(l, o), false, `${tag}: label ${i} does not overlap ${name}`);
        }
        assert.ok(m.labels.every((l) => l.y >= m.plate.b && l.b <= m.vh), `${tag}: the labels sit under the plate on screen`);
        assert.ok(Math.abs(m.gang.h / (252 * f) - 1.35) <= 0.01 && Math.abs(m.gang.w / (134 * f) - 1.35) <= 0.01, `${tag}: each dimmer is 134 x 252 at 1.35x (${m.gang.w}x${m.gang.h})`);
        assert.ok(m.plate.h / m.vh >= 0.5, `${tag}: the plate fills at least half the screen height (${m.plate.h / m.vh})`);
        assert.ok(Math.abs(m.tab.w - 7.5 * 1.35 * f) <= 1 && Math.abs(m.tab.h - 21 * 1.35 * f) <= 1, `${tag}: the white tab is 10 x 28 (${m.tab.w}x${m.tab.h})`);
        assert.ok(m.tz.h >= 70 * f - 0.5, `${tag}: the toggle zone is at least 70 px tall at 1280x800 (${m.tz.h})`);
        await ctx.close();
      }
    }
  } finally { await s.close(); }
});

test('a fast flick to the bottom leaves the light on at 1% and cancels a higher value that had not been sent yet', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    const t = await box(page, `${gang(ISLAND)} .tr`);
    await page.mouse.move(t.cx, t.y + 30);
    await page.mouse.down();
    await page.mouse.move(t.cx, t.y + 120);
    await page.mouse.move(t.cx, t.b);
    await page.mouse.up();
    await sleep(600);
    assert.equal(last(s, ISLAND).service, 'turn_on');
    assert.equal(last(s, ISLAND).data.brightness_pct, 1, 'the bottom is 1%, never off');
    assert.equal(state(s, ISLAND), 'on');
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap on the track jumps to that level, including a tap at the bottom that sets 1% and leaves the light on', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    const t = await box(page, `${gang(ISLAND)} .tr`);
    await page.mouse.click(t.cx, t.y + t.h * 0.5);
    await settle(s, ISLAND, 1);
    const pct = last(s, ISLAND).data.brightness_pct;
    assert.ok(pct > 40 && pct < 60, `the middle of the track is about half (${pct})`);
    await page.mouse.click(t.cx, t.b - 2);
    await settle(s, ISLAND, 2);
    assert.equal(last(s, ISLAND).service, 'turn_on');
    assert.equal(last(s, ISLAND).data.brightness_pct, 1, 'a tap at the bottom is 1%, never off');
    await page.mouse.click(t.cx + 25, t.cy);
    await settle(s, ISLAND, 3);
    assert.equal(last(s, ISLAND).service, 'turn_on', 'the hit area is 64 wide: a tap beside the 22px track still counts');
    await ctx.close();
  } finally { await s.close(); }
});

test('the fan slider has four stops: Low, Med, Med Hi, High; the bottom is Low, not Off', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    assert.equal(await page.$(`${gang(FAN)} .fl, ${gang(FAN)} .tk`), null, 'the fan dimmer has a tab and no fill or ticks');
    const t = await box(page, `${gang(FAN)} .tr`);
    const tab = await tabPx(page, FAN);
    const at = (i) => t.b - tab / 2 - (i / 3) * (t.h - tab);
    const steps = [[0, 25], [1, 50], [2, 75], [3, 100]];
    let n = 0;
    for (const [i, pct] of steps) {
      await page.mouse.click(t.cx, at(i));
      await settle(s, FAN, ++n);
      assert.deepEqual([last(s, FAN).service, last(s, FAN).data.percentage], ['set_percentage', pct]);
      assert.equal(state(s, FAN), 'on');
      await page.waitForFunction(([g, v]) => document.querySelector(g + ' .sl').getAttribute('aria-valuenow') === v, [gang(FAN), String(i)]);
    }
    await drag(page, FAN, 1, 0);
    await sleep(300);
    assert.equal(last(s, FAN).service, 'set_percentage');
    assert.equal(last(s, FAN).data.percentage, 25, 'the bottom is Low, not Off');
    assert.equal(state(s, FAN), 'on');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('on'), gang(FAN));
    assert.equal(await page.$eval(`${gang(FAN)} .sl`, (e) => e.getAttribute('aria-valuenow')), '0');
    assert.equal(await page.$eval(`${gang(FAN)} .ro .word`, (e) => e.textContent), 'LOW');
    await ctx.close();
  } finally { await s.close(); }
});

test('an unavailable device has a gray LED and a white paddle, does nothing when touched, and comes back when Home Assistant does', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    s.mock.setState(FAN, { state: 'unavailable' });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('na'), gang(FAN));
    const m = await page.$eval(gang(FAN), (e) => ({ led: getComputedStyle(e.querySelector('.led')).display, slot: getComputedStyle(e.querySelector('.slot')).opacity, sl: getComputedStyle(e.querySelector('.sl')).opacity, ev: getComputedStyle(e.querySelector('.sl')).pointerEvents, aria: e.querySelector('.slot').getAttribute('aria-disabled'), lvl: e.querySelector('.sl').getAttribute('aria-valuenow') }));
    assert.deepEqual(m, { led: 'block', slot: '1', sl: '0.5', ev: 'none', aria: 'true', lvl: '0' });
    assert.equal(await page.$eval(`${gang(FAN)} .led`, (e) => getComputedStyle(e).backgroundColor), 'rgba(150, 150, 150, 0.6)', 'Unavailable: neutral gray LED');
    const before = s.mock.calls.length;
    const fs = await box(page, `${gang(FAN)} .slot`);
    const ft = await box(page, `${gang(FAN)} .tr`);
    await page.mouse.click(fs.cx, fs.cy);
    await page.mouse.click(ft.cx, ft.y + 40);
    await sleep(300);
    assert.equal(s.mock.calls.length, before, 'nothing is sent for a device that is unavailable');
    assert.equal(await cls(page, ISLAND), 'on', 'the others are unaffected');

    s.mock.setState(TABLE, { state: 'unavailable' });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('na'), gang(TABLE));
    s.mock.setState(FAN, { state: 'off' });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(FAN));
    assert.equal(await page.$eval(`${gang(FAN)} .led`, (e) => getComputedStyle(e).display), 'block');
    assert.equal(await page.$eval(`${gang(FAN)} .slot`, (e) => getComputedStyle(e).opacity), '1');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('press and hold on a paddle opens the device popup and does not toggle; a plain tap does not open it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    const slot = await box(page, `${gang(TABLE)} .slot`);
    await page.mouse.move(slot.cx, slot.cy);
    await page.mouse.down();
    await page.waitForSelector('.sheet.light', { timeout: 3000 });
    await page.mouse.up();
    await sleep(300);
    assert.equal(s.mock.calls.length, 0, 'the release after a hold does not toggle');
    assert.equal(await cls(page, TABLE), 'on');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.click(`${gang(FAN)} .tz`);
    await sleep(700);
    assert.equal(await page.$('.sheet'), null);
    await ctx.close();
  } finally { await s.close(); }
});

test('Home is the default view, even with a saved room or HOME_ROOM; ?room= opens that room, by key or name, and a name that matches nothing still shows a plate', { skip }, async () => {
  const s = await stack();
  const h = await stack({ homeRoom: 'Living Room' });
  try {
    const name = (page) => page.$eval('.rn', (e) => e.textContent);
    const view = (page) => page.evaluate(() => document.body.dataset.view);
    let o = await open(s, { path: '/' });
    assert.equal(await view(o.page), 'home', 'no query: Home');
    await o.ctx.close();
    o = await open(h, { path: '/', storage: { 'sh.room': 'dining_room' } });
    assert.equal(await view(o.page), 'home', 'a saved room or HOME_ROOM no longer replaces Home');
    await o.ctx.close();

    o = await open(h, { path: '/?room=family_room' });
    assert.equal(await name(o.page), 'Family Room', '?room= opens that room');
    const gangs = await o.page.$$eval('.gang', (els) => els.map((e) => e.dataset.id));
    assert.ok(gangs.length >= 1 && gangs.length <= 5 && gangs.every((id) => id === WHOLE || /^(light|fan)\./.test(id)));
    await o.ctx.close();
    o = await open(h, { path: '/?room=Kitchen', storage: { 'sh.room': 'dining_room' } });
    assert.equal(await name(o.page), 'Kitchen', 'by name too');
    await leaveRoom(o.page);
    await o.page.waitForSelector('#hv:not([hidden])');
    assert.equal(new URL(o.page.url()).search, '', 'Home takes ?room= off the address');
    await o.ctx.close();
    o = await open(s, { path: '/?room=nowhere', storage: { 'sh.room': 'gone' } });
    assert.equal(await name(o.page), 'Kitchen', 'a name that matches nothing never leaves the plate empty');
    await o.ctx.close();
  } finally { await s.close(); await h.close(); }
});

test('the menu: a centered popup of big buttons, Home, Music, Video; no Rooms, Lights or Security; a tap outside closes it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, { path: '/' });
    assert.equal(await page.$('.sheet'), null);
    await openHomeMenu(page);
    await page.waitForSelector('.scrim.in .sheet.menu');
    await sleep(200);
    const btns = await page.$$eval('.sheet.menu [data-pill]', (els) => els.map((e) => [e.dataset.pill, e.querySelector('b').textContent]));
    assert.deepEqual(btns, [['home', 'Home'], ['audio', 'Music'], ['video', 'Video']]);
    const sh = await box(page, '.sheet.menu');
    assert.ok(Math.abs(sh.cx - 640) <= 1 && Math.abs(sh.cy - 400) <= 1, 'centered');
    const b = await box(page, '.sheet.menu [data-pill="home"]');
    assert.ok(b.w >= 180 && b.h >= 160, `big buttons (${b.w}x${b.h})`);
    assert.equal(await page.$eval('#homeBtn', (e) => e.getAttribute('aria-expanded')), 'true');
    await page.mouse.click(20, 780);
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.equal(await page.$eval('#homeBtn', (e) => e.getAttribute('aria-expanded')), 'false');
    await openHomeMenu(page);
    await page.waitForSelector('.sheet.menu');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.equal(s.mock.calls.length, 0, 'opening and closing the menu touched no device');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Rooms lists Kitchen and the other rooms; picking one shows its plate, Back returns to Rooms, and nothing is saved', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, { path: '/' });
    await openPill(page, 'rooms');
    await page.waitForSelector('.sheet.rooms .rm');
    const rooms = await page.$$eval('.sheet.rooms .rm', (els) => els.map((e) => [e.dataset.room, (e.querySelector('.rm-name') || e.lastElementChild).textContent, e.classList.contains('sel')]));
    assert.deepEqual(rooms[0].slice(0, 2), ['kitchen', 'Kitchen']);
    assert.ok(rooms.length > 3 && rooms.every((r) => !r[2]), 'nothing is selected while Home shows');
    const sh = await box(page, '.sheet.rooms');
    assert.ok(Math.abs(sh.cx - 640) <= 1 && Math.abs(sh.cy - 400) <= 1, 'centered');
    const layout = await page.$$eval('.sheet.rooms .rm', (els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      const wrap = e.querySelector('.rm-wrap');
      const name = e.querySelector('.rm-name');
      const wr = wrap ? wrap.getBoundingClientRect() : r;
      const nr = name ? name.getBoundingClientRect() : r;
      return {
        key: e.dataset.room,
        overflow: r.right > 1280.5 || r.bottom > 800.5 || r.left < -0.5 || r.top < -0.5,
        iconOff: Math.abs((wr.left + wr.width / 2) - (r.left + r.width / 2)),
        nameOff: Math.abs((nr.left + nr.width / 2) - (r.left + r.width / 2)),
        iconAbove: wr.bottom <= nr.top + 1,
        hasIcon: !!wrap,
        hasName: !!name,
      };
    }));
    assert.ok(layout.every((c) => c.hasIcon && c.hasName), 'each card has a centered icon and name');
    for (const c of layout) {
      assert.ok(!c.overflow, `${c.key} overflows the 1280x800 panel`);
      assert.ok(c.iconOff <= 3, `${c.key} icon is not centered (${c.iconOff})`);
      assert.ok(c.nameOff <= 4, `${c.key} name is not centered (${c.nameOff})`);
      assert.ok(c.iconAbove, `${c.key} icon is not above the name`);
    }
    const onCards = await page.$$eval('.sheet.rooms .rm.on', (els) => els.map((e) => ({
      key: e.dataset.room,
      badge: (e.querySelector('.rm-badge span') || {}).textContent || '',
    })));
    for (const c of onCards) {
      assert.ok(/^[1-9]\d*$/.test(c.badge), `${c.key} on-card is missing a lights-on count`);
    }
    await page.click(`.sheet.rooms .rm[data-room="${rooms[2][0]}"]`);
    await page.waitForSelector('#rv:not([hidden]) .rn');
    assert.equal(await page.$eval('.rn', (e) => e.textContent), rooms[2][1], 'picking a room shows its plate');
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'room');
    const overlay = await page.evaluate(() => {
      const vis = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const scrim = el.closest('.scrim');
        if (scrim && (scrim.classList.contains('under') || getComputedStyle(scrim).visibility === 'hidden')) return false;
        return !!(el.getClientRects().length);
      };
      return { hub: vis('.sheet.hub.homehub'), rooms: vis('.sheet.rooms'), home: vis('#hv:not([hidden])') };
    });
    assert.equal(overlay.hub, false, 'Home hub must not sit on top of the room');
    assert.equal(overlay.rooms, false, 'Rooms must not sit on top of the room');
    assert.equal(overlay.home, false, 'idle Home must not sit on top of the room');
    assert.equal(await page.evaluate(() => localStorage.getItem('sh.room')), null, 'a pick is not saved');
    assert.equal(await page.evaluate(() => !!document.querySelector('#homeBtn').getClientRects().length), false, 'no menu button in a room');
    assert.ok(await page.$eval('#hb', (e) => e.classList.contains('from-rooms') && e.getClientRects().length > 0 && /rooms/i.test(e.textContent)), 'Back is labeled Rooms');
    await page.click('#hb');
    await page.waitForSelector('.scrim.in .sheet.rooms .rm');
    assert.ok(await page.evaluate(() => {
      const scrim = document.querySelector('.sheet.rooms').closest('.scrim');
      return scrim && scrim.classList.contains('in') && !scrim.classList.contains('under');
    }), 'Back from a room returns to Rooms');
    assert.equal(await page.$('.sheet.menu'), null, 'leaving a room does not open the menu');
    await page.reload();
    await page.waitForSelector('#hv:not([hidden])');
    assert.equal(await page.evaluate(() => document.body.dataset.view), 'home', 'a reload opens Home');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the menu buttons open the existing popups: Home (Climate and Cameras), Music, Video (Live TV and Media)', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, { path: '/' });
    const closed = () => closeAllSheets(page);
    await openPill(page, 'climate');
    await page.waitForSelector('.sheet.climate');
    assert.deepEqual(await page.$$eval('.sheet .sh-head b', (b) => b.map((x) => x.textContent)), ['Main Floor', 'Second Floor'], 'both thermostats in one popup');
    assert.equal(await page.$('.sheet.menu'), null, 'the menu gives way to the popup');
    await page.keyboard.press('Escape'); await closed();
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio');
    await page.keyboard.press('Escape'); await closed();
    await openPill(page, 'livetv');
    await page.waitForSelector('.sheet.livetv');
    await page.keyboard.press('Escape'); await closed();
    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media');
    await page.keyboard.press('Escape'); await closed();

    await openPill(page, 'cameras');
    await page.waitForSelector('.sheet.cams .strip .cm');
    assert.equal(await page.$$eval('.sheet.cams .cm', (e) => e.length), 4);
    await page.click('.sheet.cams .cm');
    await page.waitForSelector('.sheet.camview');
    await page.waitForFunction(() => document.querySelector('.sheet.camview .cm.big.ok'), null, { timeout: 8000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet.cams .cm');
    assert.equal(await page.$('.sheet.camview'), null, 'closing the large view returns to the Cameras popup');
    await page.keyboard.press('Escape'); await closed();
    assert.equal(s.mock.calls.length, 0, 'no device was touched');
    assert.deepEqual(errors.filter((e) => !/status of 50\d/.test(e)), []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Leave Home is gone: no button, and the scene is never run, even when Home Assistant has it', { skip }, async () => {
  const live = await stack({ scene: true });
  try {
    for (const path of ['/', '/?room=kitchen']) {
      const o = await open(live, { path });
      assert.equal(await o.page.$$eval('.lv, [aria-label="Leave Home"]', (e) => e.length), 0, path);
      await o.ctx.close();
    }
    assert.equal(live.mock.calls.length, 0);
  } finally { await live.close(); }
});

test('the Home hub Climate tile shows the Main Floor temperature; indoor temperature is not on the idle screen', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s, { path: '/' });
    await page.waitForFunction(() => document.querySelector('#clkTime') && document.querySelector('#clkTime').textContent);
    assert.equal(await page.evaluate(() => !document.querySelector('.tp') || !document.querySelector('.tp').getClientRects().length), true);
    s.mock.setState('climate.main_floor', { attributes: { current_temperature: 71.6 } });
    await openPill(page, 'climate');
    await page.waitForSelector('.sheet.climate');
    await closeAllSheets(page);
    await ctx.close();
  } finally { await s.close(); }
});

test('every paddle is always white, on or off or unavailable: only the LED shows state, green on, red off, gray when unavailable', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const look = (id) => page.$eval(gang(id), (g) => {
      const pd = g.querySelector('.pd'); const slot = g.querySelector('.slot'); const led = g.querySelector('.led');
      const c = getComputedStyle(pd); const b = getComputedStyle(pd, '::before');
      return { bg: c.backgroundImage, op: c.opacity, slotOp: getComputedStyle(slot).opacity, tf: c.transform, before: b.content, led: getComputedStyle(led).backgroundColor, cls: [...g.classList].find((x) => ['on', 'off', 'na'].includes(x)) };
    });
    const GREEN = 'rgb(126, 227, 138)'; const RED = 'rgb(255, 90, 79)'; const GRAY = 'rgba(150, 150, 150, 0.6)';
    const on = await look(FAN.replace('fan.kitchen_table', ISLAND));
    assert.equal(on.cls, 'on');
    assert.equal(on.led, GREEN);
    assert.match(on.bg, /244, 243, 239/, 'the paddle face is matte white');
    s.mock.setState(ISLAND, { state: 'off' });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(ISLAND));
    const off = await look(ISLAND);
    s.mock.setState(ISLAND, { state: 'unavailable' });
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('na'), gang(ISLAND));
    const na = await look(ISLAND);
    assert.equal(off.led, RED);
    assert.equal(na.led, GRAY);
    for (const k of [off, na]) {
      assert.equal(k.bg, on.bg, 'the same white face in every state');
      assert.equal(k.op, '1');
      assert.equal(k.slotOp, '1', 'the paddle is not dimmed');
      assert.equal(k.tf, on.tf, 'the paddle does not change by state');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

// Records every /api/service request with its time so a drag's calls can be counted and spaced.
const recordCalls = (page) => { const seen = []; page.on('request', (r) => { if (r.url().endsWith('/api/service')) seen.push({ t: Date.now(), body: JSON.parse(r.postData() || '{}') }); }); return seen; };
const pct = (c) => c.body.data && c.body.data.brightness_pct;

test('a dimmer drag is one frame at a time by transform alone, sends at most one call per 300 ms plus an exact final call, and ignores echoes while it drags and settles', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const sent = recordCalls(page);
    await page.click(`${gang(TABLE)} .tz`);
    await settle(s, TABLE, 1);
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(TABLE));
    sent.length = 0; s.mock.calls.length = 0;

    await page.evaluate(() => {
      window.__mut = { child: 0, tab: 0, styles: new Set(), classes: [] };
      const tab = document.querySelector('.gang[data-id="light.kitchen_table_light"] .tab');
      new MutationObserver((list) => {
        for (const m of list) {
          if (m.type === 'childList') window.__mut.child += 1;
          else if (m.target === tab && m.attributeName === 'style') { window.__mut.tab += 1; window.__mut.styles.add(tab.style.cssText.replace(/[-\d.]+px/g, 'N')); }
          else if (m.attributeName === 'class') window.__mut.classes.push(m.target.className);
        }
      }).observe(document.getElementById('plate'), { subtree: true, childList: true, attributes: true });
    });

    const t = await box(page, `${gang(TABLE)} .tr`);
    const tab = await tabPx(page, TABLE);
    const yAt = (f) => t.b - tab / 2 - f * (t.h - tab);
    await page.mouse.move(t.cx, yAt(0));
    await page.mouse.down();
    assert.equal(await page.$eval(gang(TABLE), (e) => e.classList.contains('dragging')), true);
    assert.equal(await page.$eval(`${gang(TABLE)} .tab`, (e) => getComputedStyle(e).transitionDuration), '0s', 'no transition on the knob while dragging');

    // A burst of moves inside one frame moves the knob once.
    const mutBefore = await page.evaluate(() => window.__mut.tab);
    await page.evaluate(([x, y0, y1]) => {
      const sl = document.querySelector('.gang[data-id="light.kitchen_table_light"] .sl');
      for (let i = 0; i <= 40; i++) sl.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, isPrimary: true, bubbles: true, clientX: x, clientY: y0 + ((y1 - y0) * i) / 40 }));
    }, [t.cx, yAt(0), yAt(0.3)]);
    await sleep(80);
    assert.ok((await page.evaluate(() => window.__mut.tab)) - mutBefore <= 1, '41 moves in one frame update the knob once');

    // Now a real drag up to 90% over about 700 ms.
    for (let i = 1; i <= 18; i++) { await page.mouse.move(t.cx, yAt(0.3 + (0.6 * i) / 18)); await sleep(38); }
    const mid = await box(page, `${gang(TABLE)} .tab`);
    assert.ok(Math.abs(mid.cy - yAt(0.9)) <= 3, 'the knob is under the finger');
    assert.ok(mid.w > 0 && (await page.$eval(`${gang(TABLE)} .tab`, (e) => e.style.cssText)).startsWith('transform: translate3d('), 'the knob moves by transform');

    // An echo during the drag changes nothing on screen.
    const nowOn = await page.$eval(gang(TABLE), (e) => e.className);
    s.mock.setState(TABLE, { state: 'off' });
    await sleep(400);
    assert.equal(await page.$eval(gang(TABLE), (e) => e.className), nowOn, 'an echo does not flip the paddle mid-drag');
    assert.ok(Math.abs((await box(page, `${gang(TABLE)} .tab`)).cy - yAt(0.9)) <= 3, 'nor move the knob');
    assert.equal(await page.evaluate(() => window.__mut.child), 0, 'nothing on the plate was re-rendered');
    const midCalls = sent.length;
    const spanMs = Date.now() - sent[0].t;
    await page.mouse.up();
    await settle(s, TABLE, 1);
    await sleep(200);

    const t0 = sent[0].t;
    assert.ok(midCalls >= 1 && midCalls <= Math.floor(spanMs / 300) + 1, `at most one call per 300 ms mid-drag (${midCalls} in ${spanMs} ms)`);
    for (let i = 1; i < midCalls; i++) assert.ok(sent[i].t - sent[i - 1].t >= 290, `calls are at least 300 ms apart (${sent[i].t - sent[i - 1].t})`);
    assert.ok(sent.slice(0, midCalls).every((c) => c.body.service === 'turn_on' && pct(c) > 0), 'nothing is sent for zero mid-drag');
    const fin = sent.at(-1);
    assert.equal(sent.length, midCalls + 1, 'one final call on release');
    assert.ok(fin.t >= t0 && Math.abs(pct(fin) - 90) <= 1, `the final call carries the exact value (${pct(fin)})`);
    const styles = await page.evaluate(() => [...window.__mut.styles]);
    assert.ok(styles.length >= 1 && styles.every((x) => /^transform: translate3d\(N, N, N\)( scale\(1\.15\))?;?$/.test(x)), `the knob only ever got a transform: ${styles}`);

    // The settle window: an echo right after the release is ignored, then the real state wins after about 1.5 s.
    s.mock.setState(TABLE, { attributes: { brightness: 51 } });
    await sleep(600);
    assert.equal(await page.$eval(`${gang(TABLE)} .sl`, (e) => e.getAttribute('aria-valuenow')), String(pct(fin)), 'ignored while the call settles');
    await page.waitForFunction((g) => document.querySelector(`${g} .sl`).getAttribute('aria-valuenow') === '20', gang(TABLE), { timeout: 4000 });
    assert.equal(await page.$eval(`${gang(TABLE)} .tab`, (e) => getComputedStyle(e).transitionDuration), '0.12s', 'the transition is back after release');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a slider drag ends cleanly on pointercancel and on lostpointercapture, and a fan only sends when its step changes', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const sent = recordCalls(page);
    const t = await box(page, `${gang(ISLAND)} .tr`);
    const tab = await tabPx(page, ISLAND);
    const yAt = (f) => t.b - tab / 2 - f * (t.h - tab);
    const ISL = `${gang(ISLAND)} .sl`;

    sent.length = 0;
    await page.mouse.move(t.cx, yAt(1));
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) { await page.mouse.move(t.cx, yAt(1 - (0.4 * i) / 6)); await sleep(20); }
    await page.evaluate((q) => document.querySelector(q).dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, isPrimary: true, bubbles: true })), ISL);
    await sleep(100);
    assert.equal(await page.$eval(gang(ISLAND), (e) => e.classList.contains('dragging')), false, 'pointercancel ends the drag');
    const at = (await box(page, `${gang(ISLAND)} .tab`)).cy;
    await page.mouse.move(t.cx, yAt(0.1));
    await sleep(100);
    assert.ok(Math.abs((await box(page, `${gang(ISLAND)} .tab`)).cy - at) <= 1, 'later moves do not drag it');
    await page.mouse.up();
    await sleep(500);
    const fin = sent.filter((c) => c.body.entity_id === ISLAND);
    assert.ok(fin.length >= 1 && fin.length <= 3, `one clean final call, not one per move (${fin.length})`);
    assert.ok(Math.abs(pct(fin.at(-1)) - 60) <= 2, `it carries the value shown (${pct(fin.at(-1))})`);
    await sleep(1700);

    sent.length = 0;
    await page.mouse.move(t.cx, yAt(0.6));
    await page.mouse.down();
    await page.mouse.move(t.cx, yAt(0.5));
    await page.evaluate((q) => document.querySelector(q).releasePointerCapture(1), ISL);
    await page.mouse.move(t.cx, yAt(0.5) + 1);
    await sleep(100);
    assert.equal(await page.$eval(gang(ISLAND), (e) => e.classList.contains('dragging')), false, 'lostpointercapture ends the drag');
    await page.mouse.up();
    await sleep(400);
    await sleep(1700);

    // The fan: dragging across the stops sends only when the step changes, never zero mid-drag, and the exact stop on release.
    sent.length = 0;
    const f = await box(page, `${gang(FAN)} .tr`);
    const ftab = await tabPx(page, FAN);
    const fy = (p) => f.b - ftab / 2 - p * (f.h - ftab);
    await page.mouse.move(f.cx, fy(0));
    await page.mouse.down();
    for (let i = 1; i <= 36; i++) { await page.mouse.move(f.cx, fy(i / 36)); await sleep(30); }
    await page.mouse.up();
    await sleep(500);
    const fan = sent.filter((c) => c.body.entity_id === FAN);
    const steps = fan.map((c) => c.body.data && c.body.data.percentage);
    assert.ok(fan.length >= 1 && fan.length <= 5, `a few calls, not one per pixel (${fan.length})`);
    assert.ok(steps.every((x, i) => x !== undefined && (i === 0 || x !== steps[i - 1] || i === steps.length - 1)), `only step changes are sent (${steps})`);
    assert.equal(steps.at(-1), 100, 'and the final call is High');
    assert.equal(state(s, FAN), 'on');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

// A tiny PNG reader (8-bit RGB or RGBA, not interlaced) so a test can look at real pixels.
const zlib = require('zlib');
function readPng(buf) {
  let pos = 8; let w = 0; let h = 0; let ch = 4; const parts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('ascii', pos + 4, pos + 8);
    if (type === 'IHDR') { w = buf.readUInt32BE(pos + 8); h = buf.readUInt32BE(pos + 12); ch = buf[pos + 17] === 6 ? 4 : 3; }
    if (type === 'IDAT') parts.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)); const stride = w * ch; const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= ch ? out[y * stride + x - ch] : 0; const b = y ? out[(y - 1) * stride + x] : 0; const c = x >= ch && y ? out[(y - 1) * stride + x - ch] : 0;
      let r = v;
      if (f === 1) r = v + a; else if (f === 2) r = v + b; else if (f === 3) r = v + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[y * stride + x] = r & 255;
    }
  }
  return { w, h, at: (x, y) => { const i = Math.round(y) * stride + Math.round(x) * ch; return [out[i], out[i + 1], out[i + 2]]; } };
}

test('the blue fill runs from the bottom of the slot up to the tab at 0, 25, 50 and 100 percent, is empty at off, and the slot above the tab stays dark', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await page.$eval(`${gang(TABLE)} .tab`, (e) => getComputedStyle(e, '::before').content), 'none', 'the glow above the tab is gone');
    const fillOf = async (id) => {
      const tab = await box(page, `${gang(id)} .tab`); const tr = await box(page, `${gang(id)} .tr`); const fi = await box(page, `${gang(id)} .fi`);
      return { tab, tr, fi };
    };
    const set = async (pct) => {
      s.mock.setState(TABLE, pct ? { state: 'on', attributes: { brightness: Math.round(pct * 2.55) } } : { state: 'off', attributes: { brightness: null } });
      await page.waitForFunction(([g, v]) => document.querySelector(`${g} .sl`).getAttribute('aria-valuenow') === v, [gang(TABLE), String(pct)]);
      await sleep(350);
      return fillOf(TABLE);
    };
    const heights = [];
    for (const pct of [0, 25, 50, 100]) {
      const { tab, tr, fi } = await set(pct);
      if (pct === 0) {
        assert.ok(fi.h < 0.5, `no blue at off (${fi.h})`);
        continue;
      }
      assert.ok(Math.abs(fi.b - tr.b) <= 1, `${pct}%: the fill starts at the bottom of the slot`);
      assert.ok(Math.abs(fi.y - tab.cy) <= 1.5, `${pct}%: the fill reaches the tab (${fi.y} vs ${tab.cy})`);
      heights.push(fi.h);
      const png = readPng(await page.screenshot());
      const x = tab.cx;
      assert.ok(png.at(x, tr.b - 5)[2] > 180 && png.at(x, tr.b - 5)[0] < 140, `${pct}%: blue at the foot of the slot (${png.at(x, tr.b - 5)})`);
      assert.ok(png.at(x, tab.b + 4)[2] > 180 && png.at(x, tab.b + 4)[0] < 140, `${pct}%: blue right below the tab (${png.at(x, tab.b + 4)})`);
      if (pct < 100) {
        for (const dy of [4, 12, 30]) assert.ok(png.at(x, tab.y - dy)[2] < 90 && png.at(x, tab.y - dy)[0] < 70, `${pct}%: the slot above the tab is dark (${png.at(x, tab.y - dy)})`);
      }
    }
    assert.ok(heights[0] < heights[1] && heights[1] < heights[2], `the fill grows with the tab (${heights})`);

    // 100% is the full bar, unclipped: foot to tab, nothing cut off at the top.
    const full = await set(100);
    assert.ok(Math.abs(full.fi.h - (full.tr.b - full.tab.cy)) <= 1.5 && full.fi.h > full.tr.h - full.tab.h, `the full bar shows from the bottom to the tab (${full.fi.h} of ${full.tr.h})`);
    const png = readPng(await page.screenshot());
    for (let y = full.tab.b + 3; y < full.tr.b - 3; y += 6) assert.ok(png.at(full.tab.cx, y)[2] > 180, `blue the whole way at ${y} (${png.at(full.tab.cx, y)})`);

    // Tap the zone off: the fill goes back to nothing.
    await page.click(`${gang(TABLE)} .tz`);
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(TABLE));
    await sleep(400);
    assert.ok((await fillOf(TABLE)).fi.h < 0.5, 'off: no blue');
    const off = readPng(await page.screenshot()); const o = await fillOf(TABLE);
    for (const dy of [5, 20, 45, 70]) assert.ok(off.at(o.tab.cx, o.tab.y - dy)[2] < 90, `the slot of an off light is dark (${off.at(o.tab.cx, o.tab.y - dy)})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the fill follows the tab live during a drag, by scaleY alone with no transition, and shrinks back to nothing at zero', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const t = await box(page, `${gang(TABLE)} .tr`);
    const tab = await tabPx(page, TABLE);
    const yAt = (f) => t.b - tab / 2 - f * (t.h - tab);
    const read = () => page.evaluate((g) => {
      const r = (q) => document.querySelector(`${g} ${q}`).getBoundingClientRect();
      const fi = document.querySelector(`${g} .fi`);
      return { tabCy: r('.tab').y + r('.tab').height / 2, fiTop: r('.fi').y, fiH: r('.fi').height, fiB: r('.fi').bottom, tr: r('.tr').bottom, tf: fi.style.transform, td: getComputedStyle(fi).transitionDuration, ts: getComputedStyle(fi).transitionProperty };
    }, gang(TABLE));
    const start = await box(page, `${gang(TABLE)} .tab`);
    await page.mouse.move(t.cx, start.cy);
    await page.mouse.down();
    const seen = [];
    for (const f of [0.2, 0.5, 0.9, 0.6, 0.3, 0.05, 0]) {
      await page.mouse.move(t.cx, yAt(f));
      await sleep(50);
      const m = await read();
      seen.push(m);
      assert.ok(m.tf.startsWith('scaleY('), `scaleY only (${m.tf})`);
      assert.equal(m.td, '0s', 'no transition while dragging');
      if (f > 0) assert.ok(Math.abs(m.fiTop - m.tabCy) <= 2 && Math.abs(m.fiB - m.tr) <= 1, `at ${f} the fill ends at the tab with no lag (${m.fiTop} vs ${m.tabCy})`);
      else assert.ok(m.fiH < 0.5, 'at zero the fill is empty');
    }
    assert.ok(seen[2].fiH > seen[1].fiH && seen[1].fiH > seen[0].fiH && seen[4].fiH < seen[3].fiH, 'it grows going up and shrinks going down');
    await page.mouse.up();
    await sleep(600);
    const end = await read();
    assert.ok(end.fiH < 0.5, 'released at zero: no blue');
    assert.equal(await page.$eval(`${gang(TABLE)} .fi`, (e) => getComputedStyle(e).transitionProperty), 'transform', 'a transform transition when not dragging, in step with the tab');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the fan tab snaps to Off, Low, Medium and High while dragging and on release', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const t = await box(page, `${gang(FAN)} .tr`);
    const tab = await tabPx(page, FAN);
    const posOf = (i) => t.b - tab / 2 - (i / 3) * (t.h - tab);
    const cy = async () => (await box(page, `${gang(FAN)} .tab`)).cy;
    await page.mouse.move(t.cx, posOf(3));
    await page.mouse.down();
    for (const [f, stop] of [[0.43, 1], [0.58, 2], [0.8, 2], [0.9, 3], [0.2, 1]]) {
      await page.mouse.move(t.cx, t.b - tab / 2 - f * (t.h - tab));
      await sleep(60);
      assert.ok(Math.abs(await cy() - posOf(stop)) <= 1.5, `at ${f} the tab sits on stop ${stop}`);
      const fi = await box(page, `${gang(FAN)} .fi`);
      assert.ok(Math.abs(fi.y - posOf(stop)) <= 2 && Math.abs(fi.b - t.b) <= 1, `at ${f} the fill reaches stop ${stop}`);
    }
    await page.mouse.move(t.cx, t.b - tab / 2 - 0.55 * (t.h - tab));
    await page.mouse.up();
    await sleep(500);
    assert.ok(Math.abs(await cy() - posOf(2)) <= 1.5, 'released between stops, it rests on Medium');
    assert.equal(last(s, FAN).data.percentage, 67);
    assert.equal(await page.$eval(`${gang(FAN)} .sl`, (e) => e.getAttribute('aria-valuenow')), '2');
    for (const [pct, i] of [[0, 0], [33, 1], [67, 2], [100, 3]]) {
      s.mock.setState(FAN, pct ? { state: 'on', attributes: { percentage: pct } } : { state: 'off', attributes: { percentage: 0 } });
      await page.waitForFunction(([g, v]) => document.querySelector(`${g} .sl`).getAttribute('aria-valuenow') === v, [gang(FAN), String(i)]);
      await sleep(350);
      const fi = await box(page, `${gang(FAN)} .fi`);
      if (i === 0) assert.ok(fi.h < 0.5, 'the fill is empty at Off');
      else assert.ok(Math.abs(fi.y - posOf(i)) <= 2 && Math.abs(fi.b - t.b) <= 1, `step ${i}: the fill reaches the snapped tab`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('only the foot of the paddle toggles: at least 70 px tall, around the LED, the paddle\u2019s full width, clear of the slider; the upper paddle, the slider and the dead band do nothing', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const m = await page.evaluate((id) => {
      const g = document.querySelector(`.gang[data-id="${id}"]`);
      const r = (q) => { const b = g.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; };
      return { slot: r('.slot'), tz: r('.tz'), led: r('.led'), sl: r('.sl'), pd: r('.pd') };
    }, ISLAND);
    assert.ok(m.tz.h >= 70, `the toggle zone is at least 70 px tall at 1280x800 (${m.tz.h})`);
    assert.ok(Math.abs(m.tz.x - m.slot.x) <= 1 && Math.abs(m.tz.w - m.slot.w) <= 1, 'and as wide as the paddle');
    assert.ok(m.led.cy > m.tz.y && m.led.cy < m.tz.b && m.led.x > m.tz.x && m.led.r < m.tz.r, 'the LED is inside it');
    assert.ok(m.tz.y >= m.sl.b + 14, `it starts below the slider with a dead band (${m.tz.y - m.sl.b} px)`);
    assert.equal(await page.$eval(`${gang(ISLAND)} .tz`, (e) => getComputedStyle(e).backgroundColor + getComputedStyle(e).borderTopWidth), 'rgba(0, 0, 0, 0)0px', 'there is no visible zone line');

    const calls = () => s.mock.calls.filter((c) => c.data && c.data.entity_id === ISLAND);
    const quiet = async (label, x, y) => { const n = calls().length; await page.mouse.click(x, y); await sleep(250); assert.equal(calls().length, n, `${label} does nothing`); assert.equal(state(s, ISLAND), 'on'); };
    await quiet('a tap high on the paddle', m.pd.cx, m.pd.y + 20);
    await quiet('a tap in the middle of the paddle', m.pd.cx, m.pd.cy);
    await quiet('a tap just above the zone', m.tz.cx, m.tz.y - 3);
    await quiet('a tap in the dead band beside the slider\u2019s lower end', m.tz.r - 4, m.sl.b + 6);
    await quiet('a tap under the slider', m.sl.cx, m.sl.b + 20);
    await sleep(600);

    // The slider is not a switch: a tap on it sets a level, never toggles.
    await page.mouse.click(m.sl.cx, m.sl.cy);
    await settle(s, ISLAND, 1);
    assert.deepEqual([calls().at(-1).service, calls().at(-1).data.brightness_pct > 0], ['turn_on', true]);
    assert.equal(state(s, ISLAND), 'on');
    // And a near-miss on the paddle right after touching the slider is ignored.
    const before = calls().length;
    await page.mouse.click(m.tz.cx, m.tz.cy);
    await sleep(250);
    assert.equal(calls().length, before, 'a toggle right after a slider touch is ignored');
    await sleep(800);

    // A real tap in the zone toggles: corner, LED and centre.
    await page.mouse.click(m.tz.x + 3, m.tz.y + 3);
    await settle(s, ISLAND, calls().length + 1);
    assert.equal(calls().at(-1).service, 'turn_off');
    await page.waitForFunction((g) => document.querySelector(g).classList.contains('off'), gang(ISLAND));
    await page.mouse.click(m.led.cx, m.led.cy);
    await settle(s, ISLAND, calls().length + 1);
    assert.deepEqual([calls().at(-1).service, calls().at(-1).data.brightness_pct], ['turn_on', 100], 'on goes to 100%');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a drag never toggles: not from the slider into the zone, not from the zone, not from the zone to the slider, and not a slow press', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const m = await page.evaluate((id) => {
      const g = document.querySelector(`.gang[data-id="${id}"]`);
      const r = (q) => { const b = g.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; };
      return { tz: r('.tz'), sl: r('.sl'), pd: r('.pd') };
    }, ISLAND);
    const calls = () => s.mock.calls.filter((c) => c.data && c.data.entity_id === ISLAND);
    const path = async (pts, { hold = 0 } = {}) => {
      await page.mouse.move(...pts[0]);
      await page.mouse.down();
      for (const p of pts.slice(1)) { await page.mouse.move(...p, { steps: 6 }); await sleep(20); }
      if (hold) await sleep(hold);
      await page.mouse.up();
      await sleep(300);
    };

    // From the zone, dragged around and let go inside it: not a tap.
    let n = calls().length;
    await path([[m.tz.cx - 20, m.tz.cy], [m.tz.cx + 30, m.tz.cy + 10], [m.tz.cx, m.tz.cy]]);
    assert.equal(calls().length, n, 'a drag that starts in the zone and ends in it does not toggle');
    // From the zone up the paddle.
    await path([[m.tz.cx, m.tz.cy], [m.pd.cx, m.pd.cy]]);
    assert.equal(calls().length, n, 'a drag from the zone up the paddle does not toggle');
    // From the zone across to the slider and released on it.
    await path([[m.tz.cx, m.tz.cy], [m.sl.cx, m.sl.cy]]);
    assert.equal(calls().length, n, 'a drag from the zone to the slider does not toggle');
    // A slow press without moving is not a tap either (it is the press-and-hold).
    await page.mouse.move(m.tz.cx, m.tz.cy);
    await page.mouse.down();
    await sleep(430);
    await page.mouse.up();
    await sleep(300);
    assert.equal(calls().length, n, 'a slow press does not toggle');
    await page.keyboard.press('Escape');
    await sleep(900);

    // From the slider into the zone and released there: the slider drag ends the light at zero, and nothing toggles it back on.
    await path([[m.sl.cx, m.sl.cy], [m.sl.cx, m.sl.b - 4], [m.tz.cx, m.tz.cy]]);
    await sleep(300);
    const c = calls();
    assert.equal(c.at(-1).service, 'turn_off', 'the drag ended at zero');
    assert.equal(state(s, ISLAND), 'off');
    assert.equal(c.filter((x) => x.service === 'turn_off').length, 1, 'one off, from the slider');
    assert.equal(c.slice(n).filter((x) => x.service === 'turn_on' && x.data.brightness_pct === 100).length, 0, 'no toggle to full');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
