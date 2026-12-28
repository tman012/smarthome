'use strict';
// The phone's Home (v2.9.282) in a real browser over a mock Home Assistant: the windows follow the lights, the lamp button and the slide
// send what they say, Turn off needs a second tap and touches only the rooms' lights, and what is coming up is listed.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { PIN, SECRET, REMOTE_HOST } = require('./helpers');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
let mockHa; let app; let browser; let page; let base;
let sent = [];
const errors = [];
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });

before(async () => {
  if (skip) return;
  const fx = withLiveShape(withHomeCameras(makeStateFixtures(), { clear: 'both' }).fx);
  mockHa = await startMockHa({ simulate: true, fixtures: fx });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, pin: PIN, secret: SECRET, hosts: [REMOTE_HOST], log: { log() {}, warn() {}, error() {} } });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', timezoneId: 'America/New_York' })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // What Home sends is kept here and goes no further, so each test reads exactly its own.
  await page.route('**/api/service', (r) => { sent.push(r.request().postDataJSON()); return r.fulfill(json({ ok: true })); });
  await page.route('**/api/off', (r) => { sent.push('bulk'); return r.fulfill(json({ ok: true })); });
  await page.route('**/api/tvs', (r) => r.fulfill(json({ ok: true, rooms: [] })));
  await page.route('**/api/games', (r) => r.fulfill(json({ ok: true, game2: null, game1: { state: 'pre', prep: 'at', kickoff: new Date(Date.now() + 3 * 86400e3).toISOString(), network: 'Prime Video', us: { name: 'Ravens' }, opp: { name: 'Bengals' } } })));
  await page.route('**/api/calendar/events?*', (r) => r.fulfill(json({ ok: true, events: [{ title: 'Dentist <b>', allDay: false, start: new Date(Date.now() - 60e3).toISOString(), end: new Date(Date.now() + 3600e3).toISOString(), color: '#42d692' }] })));
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mockHa) await mockHa.close();
});

// Every light off but the first room's, which are at half.
let key; let ids;
beforeEach(async () => {
  if (skip) return;
  await page.goto(`${base}/mobile`);
  await page.waitForSelector('.hm-win');
  [key, ids] = await page.evaluate(async () => {
    const { roomCounts, dimmableIds } = await import(performance.getEntriesByType('resource').map((x) => x.name).find((n) => n.endsWith('/js/mobile/smarthome.js')));
    const { store, ctx } = window.__shMobile;
    const room = ctx.getRooms().find((r) => dimmableIds(r, store.entities).length > 1);
    const mine = roomCounts(room, store.entities).ids;
    for (const id in store.entities) if (/^(light|switch)\./.test(id)) store.entities[id] = { ...store.entities[id], state: mine.includes(id) ? 'on' : 'off', attrs: { ...store.entities[id].attrs, brightness: mine.includes(id) ? 128 : null } };
    ctx.go('home');
    return [room.key, mine];
  });
  sent = [];
});
const win = () => page.locator(`[data-win="${key}"]`);
const sentIds = () => sent.map((s) => JSON.stringify(s)).join();

test('a room with lights on is lit, by how bright they are; the others are dark', { skip }, async () => {
  const s = await page.evaluate((k) => [...document.querySelectorAll('.hm-win')].map((w) => [w.dataset.win === k, w.classList.contains('on'), Number(w.querySelector('.hm-on').style.opacity)]), key);
  for (const [mine, on, o] of s) { assert.equal(on, mine); assert.ok(mine ? o > 0.5 && o < 1 : o === 0, String(o)); }
  assert.match(await page.locator('.hm-say').innerText(), /Lights on in .+\.$/);
  const box = await page.evaluate(() => { const g = document.querySelector('.hm-rooms').getBoundingClientRect(); return [...document.querySelectorAll('.hm-win')].reduce((t, w) => { const b = w.getBoundingClientRect(); return t + (b.width > 200 ? 2 : 1); }, 0) % 2 + (g.right > innerWidth ? 1 : 0); });
  assert.equal(box, 0, 'the windows fill the facade, with no gap');
});

test('the lamp turns off that room, and says so at once', { skip }, async () => {
  await win().locator('.hm-lamp').tap();
  await page.waitForFunction((k) => !document.querySelector(`[data-win="${k}"]`).classList.contains('on'), key);
  await page.waitForTimeout(200);
  assert.equal(sent.length, ids.length);
  assert.ok(sent.every((s) => s.service === 'turn_off') && ids.every((id) => sentIds().includes(id)), sentIds());
  assert.equal(await page.evaluate(() => location.hash.replace(/^#home$/, '')), '', 'the room is not opened');
  assert.match(await page.locator('.hm-say').innerText(), /All lights are off\.$/);
  assert.equal(await page.locator('[data-lights-off]').count(), 0);
});

test('Turn off asks for a second tap, then turns off only the lights it counted', { skip }, async () => {
  const b = page.locator('[data-lights-off]');
  assert.equal(await b.innerText(), `Turn off ${ids.length} light${ids.length === 1 ? '' : 's'}`);
  await b.tap();
  assert.equal(await b.innerText(), 'Tap again to turn off');
  assert.equal(sent.length, 0);
  await b.tap();
  await page.waitForTimeout(200);
  assert.equal(sent.length, ids.length);
  assert.ok(!sent.includes('bulk') && ids.every((id) => sentIds().includes(id)), sentIds());
});

test('press and slide dims: one level per light when the finger lifts; a press alone, or a quick swipe, changes nothing', { skip }, async () => {
  await win().scrollIntoViewIfNeeded();
  const at = async () => { const b = await win().boundingBox(); return [b.x + 60, b.y + b.height / 2]; };
  let [x, y] = await at();
  await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(500);
  assert.equal(await page.locator('.hm-win.dimming').count(), 1);
  await page.mouse.up(); await page.waitForTimeout(150);
  assert.equal(sent.length, 0);
  assert.equal(await page.locator('.m-page').count(), 0, 'letting go does not open the room');
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y, { steps: 4 }); await page.waitForTimeout(450); await page.mouse.up();
  await page.evaluate(() => window.__shMobile.go('home'));
  assert.equal(sent.length, 0);
  [x, y] = await at();
  await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(500);
  await page.mouse.move(x + 50, y, { steps: 5 });
  const pct = parseInt(await win().locator('.hm-dim').innerText(), 10);
  assert.ok(pct > 55 && pct < 90, String(pct));
  assert.equal(sent.length, 0, 'nothing is sent while the finger moves');
  await page.mouse.up(); await page.waitForTimeout(250);
  assert.ok(sent.length > 1 && sent.every((s) => s.service === 'turn_on' && JSON.stringify(s).includes(`"brightness_pct":${pct}`)), sentIds());
  assert.equal(new Set(sent.map((s) => JSON.stringify(s))).size, sent.length);
});

test('Up next lists the event under way and the next game', { skip }, async () => {
  await page.waitForFunction(() => document.querySelectorAll('.hm-next').length === 2);
  const [a, b] = await page.locator('.hm-next').allInnerTexts();
  assert.match(a, /^Dentist <b>\s+Until /);
  assert.match(b, /^Ravens at Bengals\s+\w+, .+ on Prime Video/);
  assert.deepEqual(errors, []);
});
