'use strict';
// v2.9.134: Lights Option A — pretty names, wide Christmas card, no 0 On, frosted layout.
// Mock HA only — never toggle real lights.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openHomeMenu, openPill } = require('./helpers');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const RAW_XMAS = [
  ['light.mikey_s_room', 'off'],
  ['light.spare_bedroom', 'off'],
  ['light.deck_2', 'off'],
  ['switch.family_room_tree', 'on'],
  ['switch.tv_stand', 'on'],
  ['switch.christmas_topper_mantel', 'off'],
  ['switch.living_room_christmas_lights', 'on'],
  ['switch.foyer_rail', 'off'],
  ['switch.deck_lights', 'off'],
  ['switch.holliday_projector', 'off'],
  ['switch.office_christmas_lights', 'off'],
  ['switch.living_room_windows', 'off'],
  ['switch.spare_bedroom_windows', 'off'],
  ['switch.mikey_room', 'off'],
  ['light.garage', 'off'],
  ['light.office', 'off'],
  ['light.right_roof', 'off'],
  ['light.foyer', 'off'],
  ['light.front_door', 'off'],
  ['light.family_room_tv_christmas_lights', 'off'],
  ['light.family_room_mantel', 'off'],
  ['switch.deck_1', 'off'],
  ['switch.deck_2', 'off'],
];

function withChristmas(fx, { rawNames = true } = {}) {
  const have = new Set(fx.states.map((s) => s.entity_id));
  const now = '2026-12-01T06:00:00+00:00';
  for (const [id, state] of RAW_XMAS) {
    const name = rawNames ? id : id.replace(/^[a-z]+\./, '').replace(/_/g, ' ');
    if (have.has(id)) {
      const s = fx.states.find((x) => x.entity_id === id);
      s.state = state;
      if (rawNames) s.attributes = { ...s.attributes, friendly_name: id };
      const ent = (fx.entities || []).find((e) => e.entity_id === id);
      if (ent && rawNames) { ent.name = id; ent.original_name = id; }
    } else {
      fx.states.push({
        entity_id: id, state, last_changed: now, last_updated: now, context: {},
        attributes: { friendly_name: name, supported_features: 0 },
      });
      fx.entities.push({
        entity_id: id, area_id: null, device_id: null, disabled_by: null,
        hidden_by: null, entity_category: null, name: rawNames ? id : null,
        original_name: name, platform: 'mock',
      });
    }
  }
  return fx;
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function start(decorate = (fx) => fx) {
  const mock = await startMockHa({ simulate: false, fixtures: decorate(withLiveShape(makeStateFixtures())) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} },
    seedSettings: false,
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function openLights(page, url) {
  await page.goto(`${url}/`);
  await page.waitForSelector('#clkTime');
  await openHomeMenu(page);
  await page.click('.sheet.menu [data-pill="home"]');
  await page.waitForSelector('.sheet.hub.homehub [data-hub="lights"]');
  await page.click('.sheet.hub.homehub [data-hub="lights"]');
  await page.waitForSelector('.sheet.lightshub .lh-card');
}

test('Menu Home is a 3x2 grid; Lights opens Option A room cards; Rooms opens from Home, not the top menu', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`${s.url}/`);
    await page.waitForSelector('#clkTime');
    await openHomeMenu(page);
    const menu = await page.$$eval('.sheet.menu [data-pill]', (els) => els.map((e) => e.dataset.pill));
    assert.deepEqual(menu, ['home', 'audio', 'video']);
    assert.equal(await page.$('.sheet.menu [data-pill="rooms"]'), null);
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.sheet.hub.homehub .hub-tiles.six');
    const tiles = await page.$$eval('.sheet.hub.homehub [data-hub]', (b) => b.map((x) => [x.dataset.hub, x.querySelector('b').textContent]));
    assert.deepEqual(tiles, [['climate', 'Climate'], ['cameras', 'Cameras'], ['tvs', "TV's"], ['printer', '3D Printer'], ['lights', 'Lights'], ['rooms', 'Rooms']]);
    await page.click('.sheet.hub.homehub [data-hub="lights"]');
    await page.waitForSelector('.sheet.lightshub .lh-card');
    assert.equal(await page.$eval('.sheet.lightshub .hub-back span', (e) => e.textContent.trim()), 'Lights');
    assert.equal(await page.$eval('[data-lh-off]', (e) => e.textContent.trim()), 'All Off');
    const rooms = await page.$$eval('.lh-card', (els) => els.map((e) => ({
      key: e.dataset.room,
      name: (e.querySelector('.lh-name, .lh-hd b') || {}).textContent,
      count: (e.querySelector('.lh-n') || { textContent: '' }).textContent,
      on: e.classList.contains('on'),
      pills: [...e.querySelectorAll('.lh-pill')].map((p) => p.textContent),
      lit: [...e.querySelectorAll('.lh-pill.on')].length,
      hasSwitch: !!e.querySelector('[data-master]'),
    })));
    assert.ok(rooms.length >= 2, 'rooms with lights are listed');
    assert.ok(rooms.every((r) => r.hasSwitch && r.pills.length >= 1));
    for (const r of rooms) {
      if (r.on) assert.equal(r.count, `${r.lit} On`, `${r.name} count should match ${r.lit} lit pills`);
      else {
        assert.equal(r.count, '', `${r.name} should omit 0 On`);
        assert.equal(r.lit, 0, `${r.name} off card has lit pills`);
      }
    }
    const ons = rooms.filter((r) => r.on).map((r) => r.key);
    const offs = rooms.filter((r) => !r.on).map((r) => r.key);
    if (ons.length && offs.length) {
      const order = rooms.map((r) => r.key);
      assert.ok(Math.max(...ons.map((k) => order.indexOf(k))) < Math.min(...offs.map((k) => order.indexOf(k))), 'rooms that are on sort first');
    }
    assert.equal(await page.$('#clkTime') && await page.evaluate(() => !!document.querySelector('#clkTime').getClientRects().length), false, 'no clock on Lights');
    const before = s.mock.calls.length;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sheet.lightshub'));
    assert.equal(s.mock.calls.length, before, 'opening Lights did not toggle any device');
    if (await page.$('.sheet.hub.homehub [data-hub="rooms"]')) {
      await page.click('.sheet.hub.homehub [data-hub="rooms"]');
    } else {
      await openPill(page, 'rooms');
    }
    await page.waitForSelector('.sheet.rooms .rm');
    assert.ok((await page.$$('.sheet.rooms .rm')).length > 1);
    await ctx.close();
  } finally { await s.close(); }
});

test('Lights never shows raw entity ids, spans rooms with more than 8 lights, and omits 0 On', { skip }, async () => {
  const s = await start((fx) => withChristmas(fx, { rawNames: true }));
  try {
    const ctx = await browser.newContext({ viewport: { width: 853, height: 533 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await openLights(page, s.url);
    const info = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.lh-card')].map((e) => {
        const r = e.getBoundingClientRect();
        const grid = e.parentElement.getBoundingClientRect();
        return {
          key: e.dataset.room,
          name: (e.querySelector('.lh-name, .lh-hd b') || {}).textContent,
          count: (e.querySelector('.lh-n') || { textContent: '' }).textContent,
          on: e.classList.contains('on'),
          wide: e.classList.contains('lh-wide'),
          pills: [...e.querySelectorAll('.lh-pill')].map((p) => p.textContent.trim()),
          lit: [...e.querySelectorAll('.lh-pill.on')].length,
          height: Math.round(r.height),
        };
      });
      const headerCount = document.querySelector('[data-lh-count]');
      const wallpaper = !!document.querySelector('.sheet.lightshub [data-hub-bg] img');
      const raw = cards.flatMap((c) => c.pills).filter((t) => /^(light|switch|fan)\./i.test(t) || (/_/.test(t) && !/\s/.test(t)));
      const xmas = cards.find((c) => /christmas/i.test(c.name) || c.key === 'christmas_lights');
      return {
        rooms: cards.map((c) => c.name),
        cards,
        raw,
        xmas,
        headerCount: headerCount ? { hidden: headerCount.hidden, text: headerCount.textContent.trim() } : null,
        wallpaper,
        allOff: (document.querySelector('[data-lh-off]') || {}).textContent,
      };
    });
    assert.ok(info.wallpaper, 'Lights should sit on the blurred wallpaper');
    assert.equal(info.allOff && info.allOff.trim(), 'All Off');
    assert.deepEqual(info.raw, [], `raw entity ids on pills: ${info.raw.join(', ')}`);
    assert.ok(info.xmas, `Christmas Lights card missing, rooms=${info.rooms.join(',')}`);
    assert.ok(info.xmas.pills.length > 8, `Christmas only has ${info.xmas.pills.length} pills`);
    assert.equal(info.xmas.wide, true, 'Christmas Lights should span the full grid width');
    const want = ['Family Room Tree', 'TV Stand', 'Holiday Projector', 'Mikey Room'];
    for (const label of want) {
      assert.ok(info.xmas.pills.includes(label), `"${label}" missing, pills=${info.xmas.pills.join(' | ')}`);
    }
    for (const c of info.cards) {
      if (c.on) assert.equal(c.count, `${c.lit} On`, `${c.name} count should match ${c.lit} lit pills, got "${c.count}"`);
      else {
        assert.equal(c.count, '', `${c.name} should omit 0 On`);
        assert.equal(c.lit, 0);
      }
    }
    const headerLit = info.cards.reduce((n, c) => n + c.lit, 0);
    if (headerLit) {
      assert.equal(info.headerCount.hidden, false);
      assert.equal(info.headerCount.text.replace(/\s+/g, ' ').trim(), `${headerLit} On`);
    } else {
      assert.equal(info.headerCount.hidden, true);
    }
    const layout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.lh-card')].map((e) => {
        const r = e.getBoundingClientRect();
        const pills = [...e.querySelectorAll('.lh-pill')].map((p) => {
          const b = p.getBoundingClientRect();
          return {
            text: p.textContent.trim(),
            inside: b.top >= r.top - 1 && b.left >= r.left - 1 && b.bottom <= r.bottom + 1 && b.right <= r.right + 1,
          };
        });
        return { key: e.dataset.room, t: r.top, b: r.bottom, l: r.left, r: r.right, pills };
      });
      const hits = [];
      for (let i = 0; i < cards.length; i++) {
        for (let j = i + 1; j < cards.length; j++) {
          const a = cards[i], c = cards[j];
          if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.key, c.key]);
        }
      }
      const clipped = cards.flatMap((c) => c.pills.filter((p) => !p.inside).map((p) => `${c.key}:${p.text}`));
      const grid = document.querySelector('.lh-grid');
      return { hits, clipped, scrollable: !!(grid && grid.scrollHeight > grid.clientHeight + 2), sh: grid && grid.scrollHeight, ch: grid && grid.clientHeight };
    });
    assert.deepEqual(layout.hits, [], `overlapping cards: ${JSON.stringify(layout.hits)}`);
    assert.deepEqual(layout.clipped, [], `pills outside their card: ${layout.clipped.join(', ')}`);
    const before = s.mock.calls.length;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sheet.lightshub'));
    assert.equal(s.mock.calls.length, before, 'opening Lights did not toggle any device');
    await ctx.close();
  } finally { await s.close(); }
});
