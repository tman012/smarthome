'use strict';
// v2.9.171: the Rooms tab (was Lights). An open room has no power or menu button, its name sits lower left on the photo, the
// first row is Main (slider and toggle for all of the room's lights), then fans and the room's Roborock with Start / Pause and
// Return to dock. Mock Home Assistant only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_CARDS } = require('./cards-open');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const F = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(vac) {
  const mock = await startMockHa({ simulate: false, fixtures: F.withVacuums(F.withLiveShape(F.makeStateFixtures()), vac) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); } };
}

async function openRoom(s, key) {
  const ctx = await browser.newContext(FIRE); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/');
  await page.waitForSelector(`.cp-room[data-room="${key}"]`);
  await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click(`.cp-room[data-room="${key}"]`);
  await page.waitForSelector('#cpRoot.detail .cp-rows .cp-row');
  return { ctx, page, errors };
}

test('Rooms: the sidebar says Rooms; an open room has no power or menu button, its name bottom middle, Main first, then the Roborock', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openRoom(s, 'family_room');
    const v = await page.evaluate(() => {
      const r = (el) => el && el.getBoundingClientRect().toJSON();
      const hero = document.querySelector('.cp-dhero');
      const name = document.querySelector('.cp-dshow span');
      return {
        nav: [...document.querySelectorAll('.cp-nav button')].map((b) => b.textContent.trim()),
        pwr: document.querySelectorAll('.cp-pwr, .cp-dnav, [data-room-full]').length,
        hero: r(hero), name: r(name), nameText: name && name.textContent,
        rows: [...document.querySelectorAll('.cp-rows .cp-row')].map((e) => ({ id: e.dataset.id || e.dataset.main || '', name: (e.querySelector('.cp-row-name, b') || e).textContent.trim(), status: (e.querySelector('.cp-val') || e.querySelector('.cp-row-meta > span')).textContent.trim() })),
        main: { slider: !!document.querySelector('.cp-main-row [data-room-bri]'), tog: !!document.querySelector('.cp-main-row [data-room-pwr]') },
        overflow: document.documentElement.scrollWidth > 853 || document.documentElement.scrollHeight > 533,
      };
    });
    assert.equal(v.nav[0], 'Rooms');
    assert.ok(!v.nav.includes('Lights'));
    assert.equal(v.pwr, 0, 'no power button, no menu button');
    assert.equal(v.nameText, 'Family Room');
    assert.ok(Math.abs((v.name.left + v.name.right) / 2 - (v.hero.left + v.hero.right) / 2) < 6 && v.name.top > v.hero.top + v.hero.height / 2, 'v2.9.245: the name at the bottom, in the middle');
    assert.equal(v.rows[0].name, 'Main');
    assert.deepEqual(v.main, { slider: true, tog: true });
    assert.equal(v.rows.filter((r) => r.id.startsWith('light.')).length, 0, 'no individual lights');
    const vac = v.rows.find((r) => r.id === 'vacuum.family_room_roborock_s8');
    assert.deepEqual(vac, { id: 'vacuum.family_room_roborock_s8', name: 'Roborock S8', status: 'Docked' });
    assert.equal(await page.textContent('.cp-vac-row .cp-vac-bat em'), '100%', 'v2.9.237: the battery is its own meter');
    assert.ok(!v.rows.some((r) => /dock/i.test(r.id)), 'not the dock');
    assert.equal(v.overflow, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Rooms: the Kitchen lists Main, its fan and the S6; Start calls vacuum.start, then Pause and Return to dock; Main toggles only the room lights', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openRoom(s, 'kitchen');
    const ids = await page.$$eval('.cp-rows .cp-row', (els) => els.map((e) => e.dataset.id || 'main'));
    assert.deepEqual(ids, ['main', 'fan.kitchen_table', 'vacuum.roborock_s6_pure']);
    const vac = '.cp-vac-row[data-id="vacuum.roborock_s6_pure"]';
    assert.equal(await page.$eval(vac, (r) => r.querySelector('.cp-row-meta > span').textContent + ' · ' + r.querySelector('.cp-vac-bat em').textContent), 'Docked · 83%');
    assert.equal(await page.locator(`${vac} [data-svc="vacuum.return_to_base"]`).isDisabled(), true, 'already docked');
    s.mock.calls.length = 0;
    await page.click(`${vac} [data-svc="vacuum.start"]`);
    for (let i = 0; i < 30 && !s.mock.calls.length; i++) await sleep(100);
    assert.deepEqual(s.mock.calls.map((c) => [c.domain, c.service, [].concat(c.data.entity_id)[0]]), [['vacuum', 'start', 'vacuum.roborock_s6_pure']]);
    s.mock.setState('vacuum.roborock_s6_pure', { state: 'cleaning' });
    await page.waitForSelector(`${vac} [data-svc="vacuum.pause"]`);
    assert.match(await page.$eval(vac, (r) => r.querySelector('.cp-row-meta > span').textContent + ' · ' + r.querySelector('.cp-vac-bat em').textContent), /^Cleaning · \d+%$/);
    s.mock.calls.length = 0;
    await page.click(`${vac} [data-svc="vacuum.return_to_base"]`);
    for (let i = 0; i < 30 && !s.mock.calls.length; i++) await sleep(100);
    assert.deepEqual(s.mock.calls.map((c) => [c.domain, c.service]), [['vacuum', 'return_to_base']]);
    s.mock.calls.length = 0;
    await page.click('.cp-main-row [data-room-pwr]');
    for (let i = 0; i < 30 && !s.mock.calls.length; i++) await sleep(100);
    await sleep(300);
    assert.ok(s.mock.calls.length > 0 && s.mock.calls.every((c) => c.domain === 'light'), JSON.stringify(s.mock.calls.map((c) => c.domain)));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Rooms: a vacuum in error shows Error and can still be sent home', { skip }, async () => {
  const s = await stack({ s8: 'error' });
  try {
    const { ctx, page, errors } = await openRoom(s, 'family_room');
    const row = '.cp-vac-row[data-id="vacuum.family_room_roborock_s8"]';
    assert.equal(await page.$eval(row, (r) => r.classList.contains('err')), true);
    assert.equal(await page.$eval(row, (r) => r.querySelector('.cp-row-meta > span').textContent + ' · ' + r.querySelector('.cp-vac-bat em').textContent), 'Error · 100%');
    assert.equal(await page.locator(`${row} [data-svc="vacuum.return_to_base"]`).isDisabled(), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
