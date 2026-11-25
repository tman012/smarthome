'use strict';
// The shared popup layout in a real browser: centered name, then the main slider, then the secondary row (color balls or
// presets), then the on/off toggle centered below it all. On/off-only devices: name, toggle. The thermostat keeps its Off
// mode button and has no toggle. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startFixtureServer } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';
const ECHO = 'media_player.kitchen_kitchen_echo_show_10';
const { openPill, openPopup } = require('./helpers');
const tile = (id) => ({ id });
const OPEN = { light: 'openLight', fan: 'openFan', media_player: 'openGeneric' };

let browser; const servers = {};
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const defs = { live: {}, full: { HA_MOCK_FAN: 'full' }, minimal: { HA_MOCK_FAN: 'minimal' }, onoff: { HA_MOCK_ONOFF_LIGHT: '1' }, color: { HA_MOCK_COLOR_LIGHT: '1' }, virtual: { HA_MOCK_KITCHEN_GROUP: 'none' }, house: { HA_MOCK_LIGHTS_GROUP: 'house' } };
  await Promise.all(Object.entries(defs).map(async ([k, env]) => { servers[k] = await startFixtureServer(0, env); }));
});
after(async () => {
  if (browser) await browser.close();
  for (const s of Object.values(servers)) s.stop();
});

async function open(url, { width = 1280, height = 800 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page };
}

async function geometry(page) {
  return page.evaluate(() => {
    const box = (s) => { const e = document.querySelector(`.sheet ${s}`); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, cx: r.left + r.width / 2 }; };
    const sh = document.querySelector('.sheet').getBoundingClientRect();
    return {
      sheet: { top: sh.top, bottom: sh.bottom, cx: sh.left + sh.width / 2 },
      head: box('.sh-head b'), bar: box('[data-bar]'), balls: box('[data-ks]'), colors: box('[data-colors]'), presets: box('.seg:has([data-preset])'), fn: box('.fn-row'), toggle: box('.tgl'),
      toggleCount: document.querySelectorAll('.sheet .tgl').length,
    };
  });
}

// name -> slider -> secondary rows -> toggle, the toggle centered on the popup and below everything else
function assertOrder(g, label, { bar = false, rows = [], side = false } = {}) {
  assert.equal(g.toggleCount, 1, `${label}: one toggle`);
  assert.ok(Math.abs(g.toggle.cx - g.sheet.cx) <= 3, `${label}: toggle centered (${g.toggle.cx} vs ${g.sheet.cx})`);
  assert.ok(g.head.bottom <= (bar ? g.bar.top : g.toggle.top), `${label}: name first`);
  if (bar) {
    assert.ok(Math.abs(g.toggle.cx - g.bar.cx) <= 3, `${label}: toggle centered under the slider`);
    assert.ok(g.toggle.top >= g.bar.bottom, `${label}: toggle top (${g.toggle.top}) below the slider bottom (${g.bar.bottom})`);
  }
  let prev = g.head.bottom;
  if (bar && side) {
    // the color rows stand beside the slider, one on each side, so the slider and the toggle share one center line
    const sides = rows.map((r) => g[r]);
    for (const [i, r] of rows.entries()) {
      assert.ok(sides[i], `${label}: ${r} row exists`);
      assert.ok(sides[i].top >= g.head.bottom - 1 && sides[i].bottom <= g.bar.bottom + 2, `${label}: ${r} stays within the slider's height`);
      assert.ok(sides[i].right <= g.bar.left + 1 || sides[i].left >= g.bar.right - 1, `${label}: ${r} beside the slider`);
    }
    prev = g.bar.bottom;
  } else {
    prev = bar ? g.bar.bottom : prev;
    for (const r of rows) {
      assert.ok(g[r], `${label}: ${r} row exists`);
      assert.ok(g[r].top >= prev - 1, `${label}: ${r} below the previous control`);
      assert.ok(Math.abs(g[r].cx - g.sheet.cx) <= 4, `${label}: ${r} centered`);
      prev = g[r].bottom;
    }
  }
  assert.ok(g.toggle.top >= prev - 1, `${label}: toggle below the secondary rows`);
  assert.ok(g.toggle.bottom <= g.sheet.bottom, `${label}: toggle inside the popup`);
}

async function popup(url, opener, cls, size) {
  const o = await open(url, size);
  if (typeof opener === 'string') {
    const key = /data-pill="(\w+)"/.exec(opener)[1];
    await (key === 'main' ? openPill(o.page, 'climate') : openPill(o.page, key));
  } else await openPopup(o.page, OPEN[opener.id.split('.')[0]], opener.id);
  await o.page.waitForSelector(`.sheet.${cls}`);
  await sleep(350);
  return o;
}

test('light with color temperature: name, slider, balls, toggle', { skip }, async () => {
  const o = await popup(servers.live.url, tile(TABLE), 'light');
  assertOrder(await geometry(o.page), 'table light', { bar: true, rows: ['balls'], side: true });
  await o.ctx.close();
});

test('light with color modes: name, slider, temperature balls, hue balls, toggle', { skip }, async () => {
  const o = await popup(servers.color.url, tile(ISLAND), 'light');
  assertOrder(await geometry(o.page), 'color light', { bar: true, rows: ['balls', 'colors'], side: true });
  await o.ctx.close();
});

test('brightness-only light: name, slider, toggle', { skip }, async () => {
  const o = await popup(servers.live.url, tile(ISLAND), 'light');
  assertOrder(await geometry(o.page), 'island light', { bar: true });
  await o.ctx.close();
});

test('on/off-only light: name, toggle, centered, no slider', { skip }, async () => {
  const o = await popup(servers.onoff.url, tile(ISLAND), 'light');
  const g = await geometry(o.page);
  assert.equal(g.bar, null);
  assertOrder(g, 'on/off light');
  await o.ctx.close();
});

test('fans: name, speed slider, presets and function row, toggle; a fan with no slider keeps name then toggle', { skip }, async () => {
  const a = await popup(servers.full.url, tile(FAN), 'fan');
  assertOrder(await geometry(a.page), 'full fan', { bar: true, rows: ['presets'] });
  const fn = (await geometry(a.page)).fn;
  assert.ok(fn, 'oscillate and direction row');
  await a.ctx.close();
  const b = await popup(servers.minimal.url, tile(FAN), 'fan');
  const g = await geometry(b.page);
  assert.equal(g.bar, null);
  assertOrder(g, 'minimal fan');
  await b.ctx.close();
});

test('generic popup with nothing to toggle shows the name alone', { skip }, async () => {
  const o = await popup(servers.live.url, tile(ECHO), 'generic');
  const g = await geometry(o.page);
  assert.equal(g.toggleCount, 0);
  assert.ok(g.head);
  await o.ctx.close();
});

test('the thermostat is two round dials: no toggle, centered in the screen, Off one tap into the mode menu', { skip }, async () => {
  const o = await popup(servers.live.url, '[data-pill="main"]', 'climate');
  await o.page.click('.sheet .nf-c .chip');
  const g = await o.page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll('.nest')].map((e) => e.getBoundingClientRect());
    return { tgl: document.querySelectorAll('.sheet .tgl').length, modes: [...document.querySelectorAll('.sheet .nm [data-mode]')].map((x) => x.dataset.mode), dx: Math.abs((a.x + b.right) / 2 - innerWidth / 2), square: Math.abs(a.width - a.height), gap: b.x - a.right, same: Math.abs(a.width - b.width) };
  });
  assert.equal(g.tgl, 0);
  assert.ok(g.modes.includes('off'), `modes: ${g.modes}`);
  assert.ok(g.dx <= 2, `centered (${g.dx}px)`);
  assert.ok(g.square <= 1 && g.same <= 1 && g.gap > 0, 'two round dials of one size, side by side');
  await o.ctx.close();
});

test('Lights popup (Kitchen virtual group, Kitchen group and a house group): name, slider, balls, toggle', { skip }, async () => {
  for (const key of ['virtual', 'live', 'house']) {
    // v2.9.7 dropped the Lights button from the menu; the popup itself is unchanged, so it is opened directly.
    const o = await open(servers[key].url);
    await o.page.evaluate(() => import('/js/sheets.js').then((m) => m.openLights()));
    await o.page.waitForSelector('.sheet.light');
    await sleep(350);
    const g = await geometry(o.page);
    assert.equal(await o.page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Lights');
    assertOrder(g, `lights ${key}`, { bar: true, rows: ['balls'], side: true });
    await o.ctx.close();
  }
});

test('phone width: the toggle still sits centered below the slider and the rows, inside the popup', { skip }, async () => {
  const o = await popup(servers.live.url, tile(TABLE), 'light', { width: 390, height: 844 });
  const g = await geometry(o.page);
  assert.ok(Math.abs(g.toggle.cx - g.sheet.cx) <= 3);
  assert.ok(g.toggle.top >= g.bar.bottom && g.toggle.top >= g.balls.bottom - 1);
  await o.ctx.close();
});
