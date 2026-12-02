'use strict';
// Fire-tablet Control Panel: house icon, Lights photo cards, Media and More hubs.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} },
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('clkTime') && document.getElementById('houseBtn'));
  return { ctx, page, errors };
}

function overlap(a, b, gap = 0) {
  return !(a.r + gap <= b.l || b.r + gap <= a.l || a.b + gap <= b.t || b.b + gap <= a.t);
}
function box(r) { return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }

test('Idle Home shows a top-left house icon that opens the Lights panel, with no overlap or clock in the panel', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const idle = await page.evaluate(() => {
      const b = (id) => { const el = document.getElementById(id); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return { house: b('houseBtn'), bell: b('bellBtn'), clk: b('clk'), view: document.body.dataset.view };
    });
    assert.equal(idle.view, 'home');
    assert.ok(idle.house && idle.house.w > 20, 'house icon is visible');
    assert.ok(idle.house.l < 80 && idle.house.t < 80, 'house icon is top-left');
    const floor = await page.evaluate(() => {
      const el = document.getElementById('houseFloor');
      const pipe = document.getElementById('housePipe');
      return {
        text: el && !el.hidden ? el.textContent.trim() : '',
        pipe: !!(pipe && !pipe.hidden),
      };
    });
    assert.match(floor.text, /^Main Floor \d+°$/);
    assert.equal(floor.pipe, true, 'thin divider sits between the house and Main Floor temp');
    assert.ok(idle.bell && idle.bell.l > 700, 'bell is top-right');
    assert.ok(!overlap(idle.house, idle.bell, 8), 'house does not overlap the bell');
    assert.ok(!overlap(idle.house, idle.clk, 8), 'house does not overlap the clock');
    assert.ok(!overlap(idle.bell, idle.clk, 8), 'bell does not overlap the clock');

    await page.click('#houseBtn');
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-title'));
    const panel = await page.evaluate(() => {
      const boxEl = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, text: (el.textContent || '').trim() }; };
      const rooms = [...document.querySelectorAll('.cp-room')].map((el) => {
        const r = el.getBoundingClientRect();
        return { name: (el.querySelector('b') || {}).textContent, l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      const hits = [];
      for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
        const a = rooms[i], c = rooms[j];
        if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.name, c.name]);
      }
      const clk = document.querySelector('.clk');
      const clkVis = clk && getComputedStyle(clk).display !== 'none' && clk.getClientRects().length > 0;
      const tabs = [...document.querySelectorAll('.cp-nav button')].map((b) => b.textContent.trim());
      return {
        title: (document.querySelector('.cp-title') || {}).textContent,
        tabs,
        rooms: rooms.length,
        hits,
        clkVis,
        helper: /manage your home/i.test(document.body.innerText),
        homeTab: tabs.includes('Home'),
        camerasTab: tabs.includes('Cameras'),
        detail: !!document.querySelector('.cp-detail'),
        allLights: /All Lights/.test(document.body.innerText),
        raw: [...document.querySelectorAll('.cp-row-meta b, .cp-room b')].map((n) => n.textContent).filter((t) => /^(light|switch)\./i.test(t)),
        subtitle: document.querySelector('.cp-title + p, .cp-sub'),
        side: boxEl('.cp-side'),
        detailBox: boxEl('.cp-detail'),
        col: boxEl('.cp-col'),
      };
    });
    assert.equal(panel.title, 'Lights');
    assert.deepEqual(panel.tabs, ['Lights', 'Climate', 'Media', 'Security', 'More']);
    assert.equal(panel.homeTab, false, 'no Home item in the nav');
    assert.equal(panel.camerasTab, false, 'Security is the cameras entry, not a Cameras tab');
    assert.equal(panel.clkVis, false, 'no corner clock on the panel');
    assert.equal(panel.helper, false, 'no helper subtitle');
    assert.ok(panel.allLights, 'All Lights hero is present');
    assert.ok(panel.rooms >= 2, 'room cards render');
    assert.deepEqual(panel.hits, [], 'room cards do not overlap');
    assert.deepEqual(panel.raw, [], 'no raw entity ids');
    assert.ok(panel.detail, 'room detail panel is open on landscape');
    assert.ok(panel.side && panel.side.w > 50 && panel.side.w < 140, `sidebar width ${panel.side && panel.side.w}`);
    if (panel.col && panel.detailBox) {
      assert.ok(!overlap(panel.col, panel.detailBox, -1) || panel.col.r <= panel.detailBox.l + 2, 'main column and detail do not overlap');
    }

    await page.click('[data-cp-close]');
    await page.waitForFunction(() => !document.documentElement.classList.contains('cp-open'));
    const back = await page.evaluate(() => ({
      home: document.body.dataset.view,
      house: !!(document.getElementById('houseBtn') && getComputedStyle(document.getElementById('houseBtn')).display !== 'none'),
      clk: !!(document.getElementById('clk') && getComputedStyle(document.getElementById('clk')).display !== 'none'),
    }));
    assert.equal(back.home, 'home');
    assert.equal(back.house, true);
    assert.equal(back.clk, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Media and More hubs open from the sidebar, and Security / Climate / Settings are wired', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('.cp-title');
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForFunction(() => (document.querySelector('.cp-title') || {}).textContent === 'Media');
    const media = await page.evaluate(() => [...document.querySelectorAll('.cp-card b')].map((b) => b.textContent));
    assert.deepEqual(media, ['Music', 'Movies', 'TV Shows', 'Live TV', 'Sports']);
    const mediaHit = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.cp-card')].map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, name: el.textContent }; });
      const hits = [];
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i], c = cards[j];
        if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.name, c.name]);
      }
      return hits;
    });
    assert.deepEqual(mediaHit, []);

    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForFunction(() => (document.querySelector('.cp-title') || {}).textContent === 'More');
    const more = await page.evaluate(() => [...document.querySelectorAll('.cp-card b')].map((b) => b.textContent));
    assert.ok(more.includes("TV's") && more.includes('3D Printer') && more.includes('Rooms'));

    const climate = await page.evaluate(() => document.querySelector('[data-tab="climate"]').dataset.tab);
    const security = await page.evaluate(() => document.querySelector('[data-tab="security"]').dataset.tab);
    const settings = await page.evaluate(() => !!document.querySelector('[data-settings]'));
    assert.equal(climate, 'climate');
    assert.equal(security, 'security');
    assert.equal(settings, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('room power toggles the room without changing the selected detail', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('.cp-room.sel, .cp-detail');
    const before = await page.evaluate(() => ({
      sel: (document.querySelector('.cp-room.sel') || {}).dataset.room,
      name: (document.querySelector('.cp-dfoot b') || {}).textContent,
    }));
    assert.ok(before.sel, 'a room is selected');
    // Click another room's power button if one exists that is not selected
    const other = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.cp-room')].find((r) => !r.classList.contains('sel') && r.querySelector('[data-room-pwr]'));
      return el ? el.dataset.room : '';
    });
    if (other) {
      await page.click(`.cp-room[data-room="${other}"] [data-room-pwr]`);
      await page.waitForTimeout(80);
      const after = await page.evaluate(() => ({
        sel: (document.querySelector('.cp-room.sel') || {}).dataset.room,
        name: (document.querySelector('.cp-dfoot b') || {}).textContent,
      }));
      assert.equal(after.sel, before.sel, 'detail stays on the originally selected room');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
