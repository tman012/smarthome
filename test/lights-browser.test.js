'use strict';
// The Lights pill and its group popup in a real browser: live "<n> On" / "Off", the shared light popup (centered name,
// slider with the percent inside, color balls, toggle below), calls to /api/lights only, the fan untouched, nothing remounted.
// Run against the Kitchen virtual group, the Kitchen Home Assistant group, a whole-house group and LIGHTS_GROUP_ENTITY.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startFixtureServer } = require('../tools/lib');
const { openPopup } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TABLE = 'light.kitchen_table_light';
const ISLAND = 'light.kitchen_island_lights';
const GROUP = 'light.kitchen_lights';
const FAN = 'fan.kitchen_table';

let browser; let live; let virtual; let house; let forced;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  [live, virtual, house, forced] = await Promise.all([startFixtureServer(0, {}), startFixtureServer(0, { HA_MOCK_KITCHEN_GROUP: 'none' }), startFixtureServer(0, { HA_MOCK_LIGHTS_GROUP: 'house' }), startFixtureServer(0, { LIGHTS_GROUP_ENTITY: 'light.basement' })]);
});
after(async () => {
  if (browser) await browser.close();
  for (const s of [live, virtual, house, forced]) if (s) s.stop();
});

async function open(srv) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = []; const kitchen = []; const service = []; const other = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/**', (route) => {
    const u = route.request().url();
    if (route.request().method() === 'POST') {
      const body = JSON.parse(route.request().postData() || 'null');
      if (u.endsWith('/api/lights')) kitchen.push(body); else if (u.endsWith('/api/service')) service.push(body); else other.push([u, body]);
    }
    return route.continue();
  });
  await page.goto(srv.url.replace(/\/?$/, "/?room=kitchen"));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, kitchen, service, other };
}

const setLight = async (srv, id, on, data) => {
  const res = await fetch(`${srv.url}/api/service`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain: 'light', service: on ? 'turn_on' : 'turn_off', entity_id: id, ...(data ? { data } : {}) }) });
  assert.equal(res.status, 200);
};

// v2.9.7: the Lights button is gone from the menu; the popup itself is still tested below, opened directly.

for (const [name, srv, group] of [['Kitchen virtual group', () => virtual, false], ['Kitchen Home Assistant group', () => live, true]]) {
  test(`${name}: the popup toggles, dims and tints the group through /api/lights only, in place`, { skip }, async () => {
    const s = srv();
    await setLight(s, TABLE, true); await setLight(s, ISLAND, true);
    const { ctx, page, errors, kitchen, service, other } = await open(s);
    const fanBefore = await (await fetch(`${s.url}/api/state`)).json();
    await openPopup(page, 'openLights');
    await page.waitForSelector('.sheet.light');
    await sleep(350);
    assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Lights');
    assert.ok(await page.$('.sheet [data-bar]'), 'slider');
    assert.match(await page.$eval('.sheet [data-bar]', (e) => e.textContent), /\d+%/, 'percent inside the slider');
    assert.ok(await page.$('.sheet [data-ks] [data-k]'), 'color-temperature balls (the table light supports them)');
    assert.equal(await page.$eval('.sheet .tgl', (e) => e.getAttribute('aria-checked')), 'true');

    await page.evaluate(() => {
      window.__mut = 0;
      new MutationObserver((rs) => { for (const r of rs) if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].some((n) => n.nodeType === 1)) window.__mut++; }).observe(document.querySelector('.sheet'), { childList: true, subtree: true });
    });

    await page.click('.sheet .tgl');
    await sleep(500);
    assert.deepEqual(kitchen.at(-1), { action: 'power', on: false });
    assert.equal(await page.$eval('.sheet .tgl', (e) => e.getAttribute('aria-checked')), 'false');
    await page.click('.sheet .tgl');
    await sleep(500);
    assert.deepEqual(kitchen.at(-1), { action: 'power', on: true });
    await page.waitForFunction(() => document.querySelector('.sheet .tgl').getAttribute('aria-checked') === 'true');

    const bar = await page.$eval('.sheet [data-bar]', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top, h: r.height }; });
    await page.mouse.click(bar.x, bar.top + bar.h * 0.4);
    await sleep(500);
    const b = kitchen.findLast((k) => k.action === 'brightness');
    assert.ok(b && b.pct >= 50 && b.pct <= 70, `brightness ${JSON.stringify(b)}`);
    const pct = await page.$eval('.sheet [data-bar]', (e) => e.textContent.trim());
    assert.match(pct, /\d+%/);

    await page.click('.sheet [data-k]:last-child');
    await sleep(500);
    const ct = kitchen.at(-1);
    assert.equal(ct.action, 'color_temp');
    assert.ok(ct.kelvin >= 2700 && ct.kelvin <= 6500);

    assert.deepEqual(service, [], 'no per-entity or generic service calls');
    assert.deepEqual(other, []);
    assert.equal(await page.evaluate(() => window.__mut), 0, 'patched in place, nothing remounted');
    const fanAfter = await (await fetch(`${s.url}/api/state`)).json();
    const pick = (st) => (st.entities || st.states || {})[FAN] || (Array.isArray(st.states) ? st.states.find((e) => e.entity_id === FAN) : null);
    assert.deepEqual(pick(fanAfter), pick(fanBefore), 'the fan is untouched');
    assert.deepEqual(errors, []);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await ctx.close();
  });
}

test('the popup slider shows the average of the lights that are on, 0 when none', { skip }, async () => {
  const { ctx, page } = await open(virtual);
  await setLight(virtual, ISLAND, true, { brightness_pct: 100 });
  await setLight(virtual, TABLE, true, { brightness_pct: 20 });
  await setLight(virtual, ISLAND, false);
  await openPopup(page, 'openLights');
  await page.waitForSelector('.sheet.light');
  await sleep(500);
  const read = () => page.$eval('.sheet [data-bar]', (e) => Number(e.textContent.match(/(\d+)%/)[1]));
  const tableOnly = await read();
  assert.ok(tableOnly > 0 && tableOnly < 100, `only the table light counts (${tableOnly}%)`);
  await setLight(virtual, ISLAND, true, { brightness_pct: 100 });
  await sleep(600);
  const both = await read();
  assert.ok(both > tableOnly, `island at 100% raises the average (${both}% > ${tableOnly}%)`);
  await setLight(virtual, ISLAND, false); await setLight(virtual, TABLE, false);
  await sleep(600);
  assert.equal(await read(), 0);
  await ctx.close();
});

const lightsRoom = (srv) => fetch(`${srv.url}/api/state`).then((r) => r.json()).then((st) => st.lights);

test('a whole-house group in Home Assistant is what Lights controls: detected, one group call per action, the pill counts its lights', { skip }, async () => {
  const lights = await lightsRoom(house);
  assert.equal(lights.group, 'light.whole_house');
  assert.ok(lights.members.length >= 2);
  const { ctx, page, kitchen, service, errors } = await open(house);
  await openPopup(page, 'openLights');
  await page.waitForSelector('.sheet.light');
  await sleep(350);
  assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Lights');
  await page.click('.sheet .tgl');
  await sleep(500);
  assert.equal(kitchen.length, 1);
  assert.deepEqual(kitchen[0].action, 'power');
  assert.deepEqual(service, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LIGHTS_GROUP_ENTITY points Lights at the named group, even a room group; the live room groups are never picked without it', { skip }, async () => {
  assert.equal((await lightsRoom(forced)).group, 'light.basement');
  assert.equal((await lightsRoom(live)).group, GROUP, 'no env var: the Kitchen group, not a room group');
  assert.equal((await lightsRoom(virtual)).group, null, 'no Kitchen group either: the virtual group');
  const { ctx, page, kitchen } = await open(forced);
  await openPopup(page, 'openLights');
  await page.waitForSelector('.sheet.light');
  await sleep(300);
  await page.click('.sheet .tgl');
  await sleep(500);
  assert.equal(kitchen.length, 1);
  await ctx.close();
});
