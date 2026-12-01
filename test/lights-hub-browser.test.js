'use strict';
// v2.9.135: Lights Option B accordion — collapsed rooms, no inline sliders, dimmer popup.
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

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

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

function layoutInfo() {
  const cards = [...document.querySelectorAll('.lh-card')].map((e) => {
    const r = e.getBoundingClientRect();
    const labels = [...e.querySelectorAll('.lh-label, .lh-name')].map((n) => n.textContent.trim());
    const rows = [...e.querySelectorAll('.lh-row')].map((row) => {
      const b = row.getBoundingClientRect();
      return {
        text: (row.querySelector('.lh-label') || {}).textContent.trim(),
        inside: b.top >= r.top - 1 && b.left >= r.left - 1 && b.bottom <= r.bottom + 1 && b.right <= r.right + 1,
      };
    });
    return {
      key: e.dataset.room,
      name: (e.querySelector('.lh-name') || {}).textContent,
      count: (e.querySelector('.lh-n') || { textContent: '' }).textContent.trim(),
      on: e.classList.contains('on'),
      open: e.classList.contains('open'),
      expanded: e.getAttribute('aria-expanded') === 'true',
      hasSwitch: !!e.querySelector('[data-master]'),
      rows: [...e.querySelectorAll('.lh-row')].map((row) => ({
        id: row.dataset.light,
        label: (row.querySelector('.lh-label') || {}).textContent.trim(),
        on: row.classList.contains('on'),
        pct: (row.querySelector('.lh-pct') || { textContent: '' }).textContent.trim(),
      })),
      lit: [...e.querySelectorAll('.lh-row.on')].length,
      t: r.top, b: r.bottom, l: r.left, r: r.right,
      labels,
      rowFit: rows,
    };
  });
  const hits = [];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i], c = cards[j];
      if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.key, c.key]);
    }
  }
  const vp = { w: 853, h: 533 };
  // Only a card that is partially in the viewport and also hangs past a side/top edge counts as clipped.
  // Cards below the fold are expected in a scrolling list.
  const clipped = cards.filter((c) => {
    const vis = c.b > 0 && c.t < vp.h && c.r > 0 && c.l < vp.w;
    if (!vis) return false;
    return c.l < -0.6 || c.r > vp.w + 0.6 || c.t < -0.6;
  }).map((c) => `${c.key}@${c.t.toFixed(1)}-${c.b.toFixed(1)}`);
  const rowClip = cards.flatMap((c) => c.rowFit.filter((p) => !p.inside).map((p) => `${c.key}:${p.text}`));
  const text = [...document.querySelectorAll('.sheet.lightshub .lh-name, .sheet.lightshub .lh-label, .sheet.lightshub .lh-n, .sheet.lightshub .lh-pct, [data-dim-name]')]
    .map((n) => n.textContent.trim());
  const raw = text.filter((t) => /^(light|switch|fan)\./i.test(t) || (/_/.test(t) && !/\s/.test(t)));
  const sliders = [...document.querySelectorAll('.sheet.lightshub .lh-grid input[type="range"], .sheet.lightshub .lh-grid .lh-dim-bri, .sheet.lightshub .lh-lights .lh-dim-bri, .sheet.lightshub .lh-row .lh-dim-fill')].length;
  const headerCount = document.querySelector('[data-lh-count]');
  return {
    cards,
    hits,
    clipped,
    rowClip,
    raw,
    sliders,
    header: (document.querySelector('.sheet.lightshub .hub-back span') || {}).textContent,
    allOff: (document.querySelector('[data-lh-off]') || {}).textContent,
    wallpaper: !!document.querySelector('.sheet.lightshub [data-hub-bg] img'),
    headerCount: headerCount ? { hidden: headerCount.hidden, text: headerCount.textContent.replace(/\s+/g, ' ').trim() } : null,
    dimmer: !!document.querySelector('[data-lh-dim]'),
    dimBri: !!document.querySelector('[data-lh-dim] [data-bri]'),
  };
}

test('Menu Home is a 3x2 grid; Lights opens Option B accordion; Rooms opens from Home, not the top menu', { skip }, async () => {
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
      name: (e.querySelector('.lh-name') || {}).textContent,
      count: (e.querySelector('.lh-n') || { textContent: '' }).textContent.trim(),
      on: e.classList.contains('on'),
      open: e.classList.contains('open'),
      hasSwitch: !!e.querySelector('[data-master]'),
      rows: e.querySelectorAll('.lh-row').length,
    })));
    assert.ok(rooms.length >= 2, 'rooms with lights are listed');
    assert.ok(rooms.every((r) => r.hasSwitch && !r.open && r.rows === 0), 'all rooms start collapsed with a master toggle');
    for (const r of rooms) {
      assert.match(r.count, /^\d+ of \d+ on$/);
      const m = r.count.match(/^(\d+) of (\d+) on$/);
      if (r.on) assert.ok(Number(m[1]) > 0);
      else assert.equal(Number(m[1]), 0);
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

test('Lights accordion starts collapsed with pretty names, no sliders, no raw ids, and zero overlap', { skip }, async () => {
  const s = await start((fx) => withChristmas(fx, { rawNames: true }));
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    await openLights(page, s.url);
    const info = await page.evaluate(layoutInfo);
    assert.ok(info.wallpaper, 'Lights should sit on the blurred wallpaper');
    assert.equal(info.header && info.header.trim(), 'Lights');
    assert.equal(info.allOff && info.allOff.trim(), 'All Off');
    assert.deepEqual(info.raw, [], `raw entity ids: ${info.raw.join(', ')}`);
    assert.equal(info.sliders, 0, 'no inline sliders on collapsed rooms');
    assert.ok(info.cards.every((c) => !c.open && c.rows.length === 0), 'all rooms start collapsed');
    assert.ok(info.cards.every((c) => c.hasSwitch));
    assert.deepEqual(info.hits, [], `overlapping cards: ${JSON.stringify(info.hits)}`);
    const xmas = info.cards.find((c) => /christmas/i.test(c.name) || c.key === 'christmas_lights');
    assert.ok(xmas, `Christmas Lights card missing, rooms=${info.cards.map((c) => c.name).join(',')}`);
    const headerLit = info.cards.reduce((n, c) => {
      const m = c.count.match(/^(\d+) of /);
      return n + (m ? Number(m[1]) : 0);
    }, 0);
    if (headerLit) {
      assert.equal(info.headerCount.hidden, false);
      assert.equal(info.headerCount.text, `${headerLit} On`);
    } else {
      assert.equal(info.headerCount.hidden, true);
    }
    const before = s.mock.calls.length;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sheet.lightshub'));
    assert.equal(s.mock.calls.length, before, 'opening Lights did not toggle any device');
    await ctx.close();
  } finally { await s.close(); }
});

test('Tapping a room expands light rows with pretty names and no inline sliders; Christmas lists every light', { skip }, async () => {
  const s = await start((fx) => withChristmas(fx, { rawNames: true }));
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    await openLights(page, s.url);
    const xmasSel = '.lh-card[data-room="christmas_lights"] .lh-hd, .lh-card .lh-name';
    const handle = await page.$('.lh-card[data-room="christmas_lights"] [data-hd]');
    if (handle) await handle.click();
    else {
      const key = await page.evaluate(() => {
        const c = [...document.querySelectorAll('.lh-card')].find((e) => /christmas/i.test((e.querySelector('.lh-name') || {}).textContent || ''));
        if (c) { c.querySelector('[data-hd]').click(); return c.dataset.room; }
        return null;
      });
      assert.ok(key, 'Christmas Lights room not found');
    }
    await page.waitForSelector('.lh-card.open .lh-row');
    const info = await page.evaluate(layoutInfo);
    const xmas = info.cards.find((c) => c.open && (/christmas/i.test(c.name) || c.key === 'christmas_lights'));
    assert.ok(xmas, 'Christmas Lights should be expanded');
    assert.ok(xmas.rows.length > 8, `Christmas only has ${xmas.rows.length} lights`);
    const labels = xmas.rows.map((r) => r.label);
    const want = ['Family Room Tree', 'TV Stand', 'Holiday Projector', 'Mikey Room'];
    for (const label of want) {
      assert.ok(labels.includes(label), `"${label}" missing, lights=${labels.join(' | ')}`);
    }
    assert.deepEqual(info.raw, [], `raw entity ids: ${info.raw.join(', ')}`);
    assert.equal(info.sliders, 0, 'expanded rows must not include inline sliders');
    assert.ok(!info.dimmer, 'expanding a room should not open the dimmer');
    assert.deepEqual(info.hits, [], `overlapping cards: ${JSON.stringify(info.hits)}`);
    assert.deepEqual(info.rowClip, [], `rows outside their card: ${info.rowClip.join(', ')}`);
    const lit = xmas.rows.filter((r) => r.on).length;
    assert.equal(xmas.count, `${lit} of ${xmas.rows.length} on`);
    await ctx.close();
  } finally { await s.close(); }
});

test('Light toggle does not open the dimmer; tapping a dimmable row opens a brightness popup that closes cleanly', { skip }, async () => {
  const s = await start();
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    await openLights(page, s.url);
    // Expand Kitchen (Island Lights is dimmable in the live-shaped fixtures).
    const opened = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.lh-card')].find((e) => /kitchen/i.test((e.querySelector('.lh-name') || {}).textContent || ''))
        || document.querySelector('.lh-card[data-room="kitchen"]');
      if (!card) return null;
      card.querySelector('[data-hd]').click();
      return card.dataset.room;
    });
    assert.ok(opened, 'Kitchen card missing');
    await page.waitForSelector('.lh-card.open .lh-row');
    const rowSel = '.lh-card.open .lh-row';
    const first = await page.$(rowSel);
    assert.ok(first, 'no light rows after expand');
    const before = s.mock.calls.length;
    await page.click('.lh-card.open .lh-row [data-light-tog]');
    await page.waitForTimeout(80);
    assert.equal(await page.$('[data-lh-dim]'), null, 'tapping a light toggle must not open the dimmer');
    assert.ok(s.mock.calls.length > before, 'light toggle should send a service call');
    // Re-open Kitchen if paint collapsed nothing — it should stay open.
    if (!await page.$('.lh-card.open .lh-row')) {
      await page.evaluate((key) => {
        const card = document.querySelector(`.lh-card[data-room="${key}"]`);
        if (card && !card.classList.contains('open')) card.querySelector('[data-hd]').click();
      }, opened);
      await page.waitForSelector('.lh-card.open .lh-row');
    }
    // Prefer a dimmable light (Island Lights / Table Light).
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.lh-card.open .lh-row')];
      const prefer = rows.find((r) => /island|table|lamp/i.test((r.querySelector('.lh-label') || {}).textContent || '')) || rows[0];
      prefer.click();
    });
    await page.waitForSelector('[data-lh-dim]');
    const popup = await page.evaluate(() => ({
      open: !!document.querySelector('[data-lh-dim]'),
      bri: !!document.querySelector('[data-lh-dim] [data-bri]'),
      name: (document.querySelector('[data-dim-name]') || {}).textContent,
      close: !!document.querySelector('[data-lh-dim-close]'),
      lights: !!document.querySelector('.sheet.lightshub'),
    }));
    assert.equal(popup.open, true);
    assert.equal(popup.bri, true, 'dimmable light should show a brightness slider in the popup');
    assert.ok(popup.name && !/^(light|switch)\./i.test(popup.name), `popup name should be humanized, got ${popup.name}`);
    assert.equal(popup.close, true);
    await page.click('[data-lh-dim-close]');
    await page.waitForFunction(() => !document.querySelector('[data-lh-dim]'));
    assert.ok(await page.$('.sheet.lightshub .lh-card'), 'closing the dimmer returns to Lights');
    await ctx.close();
  } finally { await s.close(); }
});
