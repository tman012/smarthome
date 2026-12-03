'use strict';
// v2.9.146 Lights main screen on the Fire tablet (1280x800 layout, 853x533 @1.5x) with the live house's Settings rooms:
// the room grid keeps its scroll through Home Assistant updates (Foyer can be scrolled to and stays), every selected room
// (Foyer included) is in the compact column while a room is open, the room power button is high contrast and a real
// finger target, and fans sit in the room card with an on/off pill and a speed slider (fan.turn_on/off, fan.set_percentage).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29146-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}
async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.cp-grid .cp-room'));
  await sleep(400);
  return { ctx, page, errors };
}
const inView = (page, sel) => page.evaluate((sel) => {
  const g = document.querySelector('.cp-grid'); const c = document.querySelector(sel);
  if (!g || !c) return null;
  const a = g.getBoundingClientRect(); const b = c.getBoundingClientRect();
  return { full: b.top >= a.top - 1 && b.bottom <= a.bottom + 1, top: g.scrollTop };
}, sel);
// Lots of Home Assistant traffic: unrelated sensors and a light in a shown room flipping.
async function churn(s, n = 6) {
  for (let i = 0; i < n; i++) {
    s.mock.setState('light.kitchen_island_lights', { state: i % 2 ? 'on' : 'off' });
    s.mock.setState('sun.sun', { attributes: { elevation: 10 + i } });
    await sleep(150);
  }
  await sleep(300);
}

test('the Lights grid keeps its scroll through Home Assistant updates: scrolled down to Office, it stays there', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const rooms = await page.$$eval('.cp-room', (els) => els.map((e) => e.dataset.room));
    assert.ok(rooms.includes('office'), `Office is in the grid: ${rooms}`);
    assert.equal((await inView(page, '.cp-room[data-room="office"]')).full, false, 'Office starts below the 2x3 fold once Lights follows Settings order');
    await page.$eval('.cp-grid', (g) => { g.scrollTop = g.scrollHeight; });
    await sleep(100);
    const before = await inView(page, '.cp-room[data-room="office"]');
    assert.equal(before.full, true, 'scrolled down, Office is fully on screen');
    const firstNode = await page.evaluateHandle(() => document.querySelector('.cp-room[data-room="living_room"]'));
    s.mock.setState('sun.sun', { attributes: { elevation: 33 } });
    await sleep(400);
    assert.equal(await page.evaluate((n) => n.isConnected, firstNode), true, 'an update that changes nothing on screen leaves the grid in place');
    await churn(s);
    const afterChurn = await inView(page, '.cp-room[data-room="office"]');
    assert.equal(afterChurn.top, before.top, 'scrollTop survives a light flipping on and off and other HA events');
    assert.equal(afterChurn.full, true, 'Office is still on screen');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Kitchen open: every selected room, Foyer included, is in the compact column, and its scroll survives updates', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const all = await page.$$eval('.cp-room', (els) => els.map((e) => e.dataset.room));
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForFunction(() => document.querySelector('.cp-root.detail .cp-detail .cp-dhero'));
    await sleep(500);
    const compact = await page.$$eval('.cp-room', (els) => els.map((e) => e.dataset.room));
    assert.deepEqual(compact, all, 'the compact column lists the same rooms as the full grid');
    const f = await inView(page, '.cp-room[data-room="foyer"]');
    assert.equal(f.full, true, 'Foyer is on screen next to the open Kitchen card');
    const detail = await page.$eval('.cp-detail', (d) => d.getBoundingClientRect().toJSON());
    const foyer = await page.$eval('.cp-room[data-room="foyer"]', (d) => d.getBoundingClientRect().toJSON());
    assert.ok(foyer.right <= detail.left, 'Foyer is not under the detail card');
    assert.ok(foyer.bottom <= 533, 'Foyer is above the bottom edge');
    await churn(s);
    assert.equal((await inView(page, '.cp-room[data-room="foyer"]')).full, true);
    await page.click('.cp-room[data-room="foyer"]');
    await page.waitForFunction(() => document.querySelector('.cp-dfoot b') && document.querySelector('.cp-dfoot b').textContent === 'Foyer');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the room power button: a 64 px disc with a solid dark backing, white ring and icon when off; gold ring and glow when on', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    s.mock.setState('light.kitchen_island_lights', { state: 'off' });
    s.mock.setState('light.kitchen_table_light', { state: 'off' });
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-dnav .cp-pwr.off');
    const look = () => page.$eval('.cp-dnav .cp-pwr', (b) => {
      const cs = getComputedStyle(b); const r = b.getBoundingClientRect();
      const ic = getComputedStyle(b.querySelector('svg'));
      return { w: r.width, h: r.height, bg: cs.backgroundColor, bgi: cs.backgroundImage, border: cs.borderTopColor, bw: parseFloat(cs.borderTopWidth), color: cs.color, shadow: cs.boxShadow, icon: parseFloat(ic.width) };
    });
    const off = await look();
    // 64 design units on the 853 px wide Fire layout.
    assert.ok(off.w >= 42 && off.h >= 42, `big enough to hit: ${off.w}x${off.h}`);
    const a = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); const p = m ? m[1].split(',').map(Number) : []; return p.length === 4 ? p[3] : 1; };
    assert.ok(a(off.bg) >= 0.7, `solid dark backing when off: ${off.bg}`);
    assert.ok(a(off.border) >= 0.9 && off.bw >= 2, `crisp white ring: ${off.border} ${off.bw}`);
    assert.equal(off.color, 'rgb(255, 255, 255)', 'white icon');
    assert.ok(off.icon >= 19, `icon size ${off.icon}`);
    await page.click('.cp-dnav .cp-pwr');
    await page.waitForSelector('.cp-dnav .cp-pwr.on');
    const on = await look();
    assert.match(on.border, /255, 211, 107/, 'gold ring');
    assert.match(on.shadow, /255, 200, 90/, 'gold glow');
    await ctx.close();
  } finally { await s.close(); }
});

test('fans: the Kitchen card lists its ceiling fan with an icon, toggle and speed slider; they call fan.turn_on/off and fan.set_percentage; room power leaves the fan alone', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    s.mock.setState('fan.kitchen_table', { state: 'off' });
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-row[data-id="fan.kitchen_table"]');
    const row = await page.$eval('.cp-row[data-id="fan.kitchen_table"]', (r) => ({
      kind: r.dataset.kind, ico: !!r.querySelector('.cp-row-ico svg'), slider: !!r.querySelector('[data-fan-slider]'), tog: !!r.querySelector('[data-tog]'),
      name: r.querySelector('.cp-row-name').textContent, status: r.querySelector('.cp-row-meta > span').textContent,
      last: r === r.parentElement.lastElementChild,
    }));
    assert.deepEqual({ ...row, name: !!row.name }, { kind: 'fan', ico: true, slider: true, tog: true, name: true, status: 'Off', last: true });
    s.mock.calls.length = 0;
    await page.click('.cp-row[data-id="fan.kitchen_table"] [data-tog]');
    await page.waitForFunction(() => document.querySelector('.cp-row[data-id="fan.kitchen_table"].on'));
    assert.ok(s.mock.calls.some((c) => c.domain === 'fan' && c.service === 'turn_on' && [].concat(c.data.entity_id).includes('fan.kitchen_table')), JSON.stringify(s.mock.calls));
    s.mock.calls.length = 0;
    const sl = await page.$eval('[data-fan-slider="fan.kitchen_table"]', (e) => e.getBoundingClientRect().toJSON());
    const y = sl.y + sl.height / 2;
    await page.mouse.move(sl.x + sl.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(sl.x + sl.width * 0.4, y, { steps: 4 });
    await page.mouse.move(sl.x + sl.width * 0.5, y, { steps: 4 });
    await page.mouse.up();
    const pctCalls = () => s.mock.calls.filter((c) => c.domain === 'fan' && c.service === 'set_percentage');
    for (let i = 0; i < 40 && !pctCalls().length; i++) await sleep(100);
    const pct = s.mock.calls.filter((c) => c.domain === 'fan' && c.service === 'set_percentage').map((c) => c.data.percentage);
    assert.ok(pct.length >= 1, 'a drag sends fan.set_percentage');
    const last = pct[pct.length - 1];
    assert.ok(last >= 35 && last <= 60, `about half speed: ${last}`);
    const step = 100 / 12;
    assert.ok(Math.abs(last / step - Math.round(last / step)) < 0.07, `snapped to the fan's 12 speeds: ${last}`);
    s.mock.calls.length = 0;
    await page.click('.cp-dnav .cp-pwr');
    for (let i = 0; i < 30 && !s.mock.calls.some((c) => c.domain === 'light'); i++) await sleep(100);
    await sleep(300);
    assert.equal(s.mock.calls.some((c) => c.domain === 'fan'), false, 'room power controls the lights only');
    assert.ok(s.mock.calls.some((c) => c.domain === 'light'), 'room power did control the lights');
    s.mock.calls.length = 0;
    await page.click('.cp-row[data-id="fan.kitchen_table"] [data-tog]');
    for (let i = 0; i < 30 && !s.mock.calls.some((c) => c.domain === 'fan'); i++) await sleep(100);
    assert.ok(s.mock.calls.some((c) => c.domain === 'fan' && c.service === 'turn_off'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
