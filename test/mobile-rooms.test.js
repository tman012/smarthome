'use strict';
// v2.9.301: the phone app's Rooms, one room, which lights its main switch has (there and in Settings), and Climate's own name.
// Mock Home Assistant only: no light here is real.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape, withColorLight } = require('../lib/state-fixture');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };
const LAMP = 'light.family_room_lamp';
let mock; let app; let base; let browser; let page; const errors = [];

before(async () => {
  if (skip) return;
  mock = await startMockHa({ simulate: false, fixtures: withColorLight(withLiveShape(makeStateFixtures()), LAMP) });
  app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, log: quiet });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/mobile#home`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__shMobile);
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mock) await mock.close();
});

const go = async (...a) => { await page.evaluate(() => window.__shMobile.go('home')); await page.evaluate((x) => window.__shMobile.go(...x), a); };
const config = async () => (await (await fetch(`${base}/api/settings`)).json()).settings.rooms.config.family_room;
const until = async (fn, what) => { for (let i = 0; i < 80; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(what); };
const lights = (from) => mock.calls.slice(from).filter((c) => c.domain === 'light' || c.domain === 'switch').map((c) => [c.service, [].concat(c.data.entity_id)[0], c.data.brightness_pct]);
const CARD = '.sh-room[data-open-room="family_room"]';
const drag = async (sel, to) => { // a finger along the slider, held a moment
  const b = await page.locator(sel).boundingBox(); const y = b.y + b.height / 2;
  await page.mouse.move(b.x + 20, y); await page.mouse.down();
  await page.mouse.move(b.x + 60, y); await page.mouse.move(b.x + 8 + (b.width - 16) * to, y); await page.waitForTimeout(150);
};

test('Rooms and Climate have their own names and no buttons at the top', { skip }, async () => {
  for (const [sub, name] of [['climate', 'Climate'], ['rooms', 'Rooms']]) {
    await go('smarthome', sub);
    await page.waitForSelector(sub === 'rooms' ? '.sh-room' : '.cl-card');
    assert.deepEqual(await page.evaluate(() => [document.querySelector('.m-page h1').textContent, document.querySelectorAll('.m-page .m-chip').length]), [name, 0]);
  }
  assert.equal(await page.evaluate(() => document.querySelector('.m-page-body').scrollWidth <= innerWidth), true);
});

test('a room card: the switch turns its main lights on and off, the slider dims them when let go, and the name opens it', { skip }, async () => {
  const main = (await config()).main.lights;
  assert.ok(main.length > 1 && main.includes(LAMP));
  if (await page.locator(`${CARD}.on`).count()) { await page.click(`${CARD} .hu-sw`); await page.waitForSelector(`${CARD}:not(.on)`); await page.waitForTimeout(300); }
  let n = mock.calls.length;
  await page.click(`${CARD} .hu-sw`);
  await page.waitForSelector(`${CARD}.on`);
  await until(() => lights(n).length >= main.length, 'the lights went on');
  assert.deepEqual(lights(n).map((c) => [c[0], c[1]]).sort(), main.map((id) => ['turn_on', id]).sort());
  await page.waitForTimeout(300);
  n = mock.calls.length;
  await drag(`${CARD} .hu-sl`, 0.4);
  assert.equal(lights(n).length, 0, 'nothing is sent while it is held');
  await page.mouse.up();
  await until(() => lights(n).length > 0, 'the brightness was sent');
  await page.waitForTimeout(400);
  assert.ok(lights(n).every((c) => c[0] === 'turn_on' && c[2] === 40 && main.includes(c[1])), JSON.stringify(lights(n)));
  assert.equal(await page.locator('.m-page').count(), 1, 'the slider does not open the room');
  await page.click(`${CARD} .sh-room-name`);
  await page.waitForSelector('[data-rd-root] .rm-head.on');
  assert.equal(await page.innerText('.rm-name h1'), 'Family Room');
});

test('a room, and what opens from it, is a full screen with a back arrow; its color goes behind the clock; Rooms stays a sheet', { skip }, async () => {
  const at = () => page.evaluate(() => ({ pages: document.querySelectorAll('.m-page').length, hash: location.hash, screens: document.querySelectorAll('.m-screen').length }));
  const box = (q) => page.$eval(q, (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width]; });
  await page.evaluate(() => document.documentElement.style.setProperty('--m-safe-t', '59px'));
  await page.waitForTimeout(450);
  assert.deepEqual(await box('.m-page.screen'), [0, 0, 390]);
  assert.deepEqual(await box('.rm-head'), [0, 0, 390]);
  assert.ok((await box('.rm-bar .rm-btn'))[1] >= 59, 'its buttons are under the clock');
  assert.equal(await page.locator('.m-page.screen .m-notch').count(), 0);
  // what iOS reads for the strip behind the clock: a full-width fixed element over 10px tall, on top at the middle, with a plain color
  const strip = () => page.evaluate(() => {
    const c = document.querySelectorAll('.m-cap'); const s = getComputedStyle(c[0]); const r = c[0].getBoundingClientRect();
    return { n: c.length, ok: s.position === 'fixed' && r.top === 0 && r.width === innerWidth && r.height > 10, color: s.backgroundColor, same: [document.body, document.documentElement].every((e) => getComputedStyle(e).backgroundColor === s.backgroundColor) && getComputedStyle(document.getElementById('mShell')).backgroundColor === 'rgb(7, 11, 21)' };
  });
  const lit = await page.$eval('.rm-head', (e) => e.dataset.cap);
  assert.deepEqual(await strip(), { n: 1, ok: true, color: lit, same: true });
  assert.ok(lit.match(/\d+/g).map(Number)[0] > 180, `the color of the lights: ${lit}`);
  // the main switch's list: an arrow back to the room
  await page.click('[data-rm-main]');
  await page.waitForTimeout(450);
  assert.deepEqual(await box('.m-screen'), [0, 0, 390]);
  assert.equal(await page.locator('.m-sheet, .m-screen .m-notch').count(), 0);
  assert.equal((await strip()).color, 'rgb(16, 20, 30)');
  await page.click('.m-screen .m-back');
  await page.waitForFunction(() => !document.querySelector('.m-screen'));
  // the phone's own Back closes what is over the room first, then the room, then Rooms
  await page.click('[data-rm-main]');
  await page.waitForTimeout(450);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !document.querySelector('.m-screen') && location.hash === '#smarthome/room');
  assert.deepEqual(await at(), { pages: 2, hash: '#smarthome/room', screens: 0 });
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => location.hash === '#smarthome/rooms' && document.querySelectorAll('.m-page').length === 1);
  assert.equal(await page.locator('.m-page:not(.screen) > .m-notch').count(), 1, 'Rooms is a sheet');
  assert.equal((await strip()).color, 'rgb(7, 11, 21)');
  // a page opened from a room is a screen too, and each arrow goes back one
  await page.click(`${CARD} .sh-room-name`);
  await page.waitForSelector('.rm-head');
  await page.evaluate(() => window.__shMobile.go('smarthome', 'climate'));
  await page.waitForTimeout(450);
  assert.equal(await page.locator('.m-page.screen').count(), 2);
  await page.locator('.m-page.screen > .m-back').last().click();
  await page.waitForFunction(() => location.hash === '#smarthome/room' && document.querySelectorAll('.m-page').length === 2);
  await page.click('.rm-bar [data-sheet-close]');
  await page.waitForFunction(() => location.hash === '#smarthome/rooms' && document.querySelectorAll('.m-page').length === 1);
  await page.click(`${CARD} .sh-room-name`);
  await page.waitForSelector('.rm-head');
  await page.waitForTimeout(450);
});

test('••• takes a light off the main switch: it stays in the room on its own, and the main switch leaves it alone', { skip }, async () => {
  const was = await config();
  await page.click('[data-rm-main]');
  await page.click(`[data-main-pick="${LAMP}"]`);
  await until(async () => !(await config()).main.lights.includes(LAMP), 'saved');
  const c = await config();
  assert.ok(c.items.some((x) => x.id === LAMP));
  assert.deepEqual(c.main.lights, was.main.lights.filter((x) => x !== LAMP), 'the other lights are as they were');
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
  await page.waitForFunction((id) => document.querySelector('.hu-light:last-child').dataset.light === id || [...document.querySelectorAll('.hu-light')].some((x) => x.dataset.light === id), LAMP);
  const heads = await page.$$eval('.hu-h', (h) => h.map((x) => x.textContent));
  assert.equal(heads[0], 'Lights');
  assert.ok(!heads.some((x, i) => i && /light|device/i.test(x)) && new Set(heads).size === heads.length, heads.join());
  assert.equal(await page.locator('.hu-lights').count(), 1, 'every light is in one list');
  const row = await page.$eval('.hu-lights', (r) => { const b = [...r.children].map((c) => c.getBoundingClientRect()); return { tops: new Set(b.map((c) => Math.round(c.top))).size, n: b.length, seen: (innerWidth - b[0].left) / (b[1].left - b[0].left), page: document.querySelector('.m-page-body').scrollWidth <= innerWidth }; });
  assert.ok(row.tops === 1 && row.page && row.seen > 3.3 && row.seen < 3.7, `one row, three and a half in view: ${JSON.stringify(row)}`);
  assert.equal(await page.locator('.m-list [data-k^="light."]').count(), 0, 'no light is among the devices');
  await page.waitForTimeout(300);
  let n = mock.calls.length;
  await page.click('[data-rd-all]');
  await until(() => lights(n).length >= c.main.lights.length, 'the main lights went off');
  assert.ok(!lights(n).some((x) => x[1] === LAMP));
  n = mock.calls.length;
  await page.click(`[data-light="${LAMP}"] .hu-sw`);
  await until(() => lights(n).length === 1, 'its own switch');
  assert.equal(lights(n)[0][1], LAMP);
});

test('a tap on a light opens its brightness, and it works', { skip }, async () => {
  const id = (await config()).main.lights.find((x) => x.startsWith('light.'));
  await page.waitForTimeout(300);
  const tile = page.locator(`[data-light="${id}"]`);
  if (!(await tile.evaluate((e) => e.classList.contains('on')))) await tile.locator('.hu-sw').click();
  await page.waitForSelector(`[data-light="${id}"].on`);
  await tile.locator('.hu-light-tx').click();
  await page.waitForSelector('.m-screen:not(.fly) .cp');
  const n = mock.calls.length;
  await drag('.m-screen .hu-sl', 0.3);
  await page.mouse.up();
  await until(() => lights(n).some((c) => c[1] === id && c[2] === 30), 'dimmed');
  await page.waitForFunction(() => document.querySelector('.cp [data-pct]').textContent === '30%');
  const box = await page.$eval(`.hu-lights [data-light="${id}"]`, (e) => { const r = e.getBoundingClientRect(); return { shape: r.height / r.width, text: e.textContent }; });
  assert.ok(!/%/.test(box.text) && box.shape > 1.45 && box.shape < 1.65, JSON.stringify(box));
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
});

test('the color disc: a place on it is a color, white is warm at the top, and picked lights change together', { skip }, async () => {
  const c = await config();
  const modes = (id) => (mock.states.get ? mock.states.get(id) : mock.states[id]).attributes.supported_color_modes || [];
  const both = [...new Set([LAMP, ...c.main.lights])].filter((id) => id.startsWith('light.') && modes(id).includes('color_temp') && modes(id).some((m) => /^(hs|xy|rgb)/.test(m)));
  assert.ok(both.length > 1, `two color lights to try: ${both}`);
  await page.locator(`[data-light="${both[0]}"] .hu-light-tx`).click();
  await page.waitForSelector('.m-screen:not(.fly) .cp [data-stage]');
  await page.waitForTimeout(300);
  const sent = (n) => mock.calls.slice(n).filter((x) => x.service === 'turn_on');
  const tap = async (x, y) => { const b = await page.locator('.cp-disc').boundingBox(); await page.mouse.move(b.x + b.width * x, b.y + b.height * y); await page.mouse.down(); await page.mouse.up(); };
  const pick = (id) => page.locator(`.cp-row [data-light="${id}"] .hu-light-tx`).click();
  const picks = () => page.$$eval('.cp-row .picked', (x) => x.map((y) => y.dataset.light).sort());
  const [a, b] = both;
  const changed = (n) => [...new Set(sent(n).map((x) => [].concat(x.data.entity_id)[0]))].sort();
  const pin = (id) => page.evaluate((x) => { const p = [...document.querySelectorAll('.cp-pin')].find((q) => q.dataset.pin.split(' ').includes(x)); const r = p.querySelector('b').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, n: p.textContent.trim(), ids: p.dataset.pin.split(' ').sort() }; }, id);
  const pull = async (from, dx, dy) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + dx / 2, from.y + dy / 2); await page.mouse.move(from.x + dx, from.y + dy); await page.mouse.up(); };
  const tip = (id) => page.evaluate((x) => { const q = [...document.querySelectorAll('.cp-pin')].find((k) => k.dataset.pin.split(' ').includes(x)); const d = document.querySelector('.cp-disc').getBoundingClientRect(); return [d.width * parseFloat(q.style.left) / 100, d.height * parseFloat(q.style.top) / 100]; }, id);
  // it opens on its own, and a tap on another picks that one instead
  await page.click('[data-cp-mode="color"]');
  assert.deepEqual(await picks(), [a]);
  await tap(0.3, 0.75);
  await pick(b);
  assert.deepEqual(await picks(), [b]);
  await tap(0.7, 0.75);
  await page.waitForTimeout(300);
  // dropped on the other they are one; one of them picked alone has the other as a dot under its pin, and a tap there picks both
  const [pa, pb] = [await tip(a), await tip(b)];
  await pull(await pin(b), pa[0] - pb[0], pa[1] - pb[1]);
  assert.deepEqual(await picks(), [a, b].sort());
  await pick(b);
  assert.deepEqual([await picks(), (await pin(b)).ids, await page.locator(`[data-dot~="${a}"]`).count()], [[b], [b], 1]);
  const dot = await page.locator('.cp-dot').boundingBox();
  await page.mouse.click(dot.x + 8, dot.y + 8);
  assert.deepEqual([await picks(), await page.locator('.cp-dot').count()], [[a, b].sort(), 0]);
  await page.waitForTimeout(500);
  let n = mock.calls.length;
  await tap(0.15, 0.6);
  await until(() => changed(n).length === 2, 'both lights');
  const { data } = sent(n).pop();
  assert.ok(Math.abs(data.hs_color[0] - 284) < 5 && data.hs_color[1] > 65, JSON.stringify(data));
  let p = await pin(a);
  assert.deepEqual([p.n, p.ids], ['2', [a, b].sort()], 'one pin with their number');
  // dragging it moves both
  await page.waitForTimeout(500); n = mock.calls.length;
  await pull(p, 60, 40);
  await until(() => changed(n).length === 2, 'both follow the pin');
  // a tap opens it and sends nothing; then each moves alone
  await page.waitForTimeout(500); n = mock.calls.length;
  p = await pin(a);
  await page.mouse.click(p.x, p.y);
  const one = (id) => page.evaluate((x) => { const r = document.querySelector(`[data-one="${x}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, id);
  assert.deepEqual((await page.$$eval('[data-one]', (x) => x.map((q) => q.dataset.one))).sort(), [a, b].sort());
  assert.equal(await page.locator('.cp-pin').count(), 0, 'only the ring');
  await tap(0.5, 0.5); // the middle closes it
  assert.deepEqual([(await pin(a)).n, await page.locator('.cp-ring').count()], ['2', 0]);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  assert.deepEqual(sent(n), []);
  await pull(await one(b), 30, -30);
  await until(() => changed(n).length, 'the one light');
  await page.waitForTimeout(500);
  assert.deepEqual(changed(n), [b]);
  assert.deepEqual(await picks(), [b]);
  assert.ok(!(await pin(a)).ids.includes(b), 'it has its own pin now');
  // dropped on the other it joins it, and a tap on one in the ring picks that one
  const [ta, tb] = [await tip(a), await tip(b)];
  await pull(await pin(b), ta[0] - tb[0], ta[1] - tb[1]);
  const joined = await pin(b);
  assert.deepEqual(joined.ids, [a, b].sort());
  await page.mouse.click(joined.x, joined.y);
  const only = await one(b);
  await page.mouse.click(only.x, only.y);
  assert.deepEqual([await picks(), await page.locator('.cp-ring').count()], [[b], 0]);
  await page.waitForTimeout(700);
  // white: warm at the top
  await page.click('[data-cp-mode="white"]');
  await page.waitForTimeout(300); n = mock.calls.length;
  await tap(0.4, 0.97);
  await tap(0.7, 0.1);
  await until(() => sent(n).some((x) => x.data.color_temp_kelvin && x.data.color_temp_kelvin < 2800), 'warm white');
  assert.deepEqual(changed(n), [b]);
  assert.deepEqual(await page.$$eval('.cp-pin', (x) => x.filter((q) => { const r = q.getBoundingClientRect(); const s = document.querySelector('.m-screen').getBoundingClientRect(); return r.top < s.top || r.left < s.left || r.right > s.right; }).length), 0, 'no pin is cut off');
  // the bulb answers late, first with a color from on the way, then a little off: the pin stays; a change made elsewhere moves it
  const place = async (id) => (await tip(id)).map(Math.round);
  await page.waitForTimeout(900);
  const put = await place(b);
  const k = sent(n).pop().data.color_temp_kelvin;
  mock.setState(b, { attributes: { color_mode: 'color_temp', color_temp_kelvin: 5200 } });
  await page.waitForTimeout(300);
  assert.deepEqual(await place(b), put, 'an old answer does not move it');
  mock.setState(b, { attributes: { color_mode: 'color_temp', color_temp_kelvin: k + 130 } });
  await page.waitForTimeout(5200);
  mock.setState(b, { attributes: { color_mode: 'color_temp', color_temp_kelvin: k + 135 } });
  await page.waitForTimeout(300);
  assert.deepEqual(await place(b), put, 'nor one that is a little off');
  mock.setState(b, { attributes: { color_mode: 'color_temp', color_temp_kelvin: 5200 } });
  await page.waitForTimeout(300);
  assert.ok((await place(b))[1] > put[1] + 60, 'a change from elsewhere does');
  await page.click('.cp-done');
  await page.waitForFunction(() => !document.querySelector('.cp'));
  // a Hue room is a light too: it is opened as its lights and never stands beside them
  const room = await page.$$eval('.hu-lights .hu-light', (x) => x.map((q) => q.dataset.light));
  const hue = room.find((id) => id !== a && id !== b && mock.states.get(id).state !== 'unavailable');
  mock.setState(hue, { state: 'on', attributes: { entity_id: [a, b], supported_color_modes: ['color_temp', 'xy'], color_mode: 'color_temp', color_temp_kelvin: 4000 } });
  await page.waitForTimeout(400);
  await page.locator(`.hu-lights [data-light="${hue}"] .hu-light-tx`).click();
  await page.waitForSelector('.cp-pin');
  assert.deepEqual(await picks(), [a, b].sort());
  assert.equal(await page.evaluate((id) => document.querySelectorAll(`.cp [data-light="${id}"], .cp-pin[data-pin~="${id}"]`).length, hue), 0);
  await page.waitForTimeout(400);
  await page.click('.cp-done');
  await page.waitForFunction(() => !document.querySelector('.cp'));
});

test('Settings, Rooms: a switch by each light puts it on the main switch or takes it off', { skip }, async () => {
  const p = await browser.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${base}/settings#rooms`);
  const card = '.room-card[data-room="family_room"]';
  await p.waitForSelector(card);
  if (await p.locator(`${card}.shut`).count()) await p.click(`${card} button[data-room-exp]`);
  await p.click(`${card} [data-off-main="${LAMP}"] input`);
  await p.waitForSelector(`${card} [data-main-light="${LAMP}"] input:checked`);
  await until(async () => { const c = await config(); return c.main.lights.includes(LAMP) && !c.items.some((x) => x.id === LAMP); }, 'back on');
  await p.click(`${card} [data-main-light="${LAMP}"] input`);
  await until(async () => { const c = await config(); return !c.main.lights.includes(LAMP) && c.items.some((x) => x.id === LAMP); }, 'off again');
  await p.close();
  assert.deepEqual(errors, []);
});
