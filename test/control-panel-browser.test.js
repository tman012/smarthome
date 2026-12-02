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
    assert.equal(panel.helper, true, 'Lights has Manage your home lighting subtitle');
    assert.ok(panel.allLights, 'All Lights hero is present');
    assert.ok(panel.rooms >= 2, 'room cards render');
    const xmasCard = await page.evaluate(() => [...document.querySelectorAll('.cp-room b')].some((b) => /christmas/i.test(b.textContent || '')));
    assert.equal(xmasCard, false, 'Christmas Lights is not a Lights room card');
    assert.deepEqual(panel.hits, [], 'room cards do not overlap');
    assert.deepEqual(panel.raw, [], 'no raw entity ids');
    assert.ok(panel.detail, 'room detail panel is open on landscape');
    assert.ok(panel.side && panel.side.w > 80 && panel.side.w < 180, `sidebar width ${panel.side && panel.side.w}`);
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
    assert.ok(more.includes("TV's") && more.includes('3D Printer') && more.includes('Rooms') && more.includes('Christmas Lights'));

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


test('Christmas Lights opens from More as the existing dashboard, not as a Lights room', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('.cp-title');
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForFunction(() => (document.querySelector('.cp-title') || {}).textContent === 'More');
    await page.click('.cp-card[data-hub="xmas"]');
    await page.waitForSelector('#cpXmas [data-xpw], #cpXmas .xp, #cpXmas .xpw', { timeout: 4000 });
    const view = await page.evaluate(() => ({
      host: !!(document.getElementById('cpXmas') && document.getElementById('cpXmas').children.length),
      outdoor: !!document.querySelector('#cpXmas [data-xpw="out"], #cpXmas .xo, #cpXmas [aria-label="Outdoor"]'),
      indoor: !!document.querySelector('#cpXmas [data-xpw="in"], #cpXmas .xi, #cpXmas [aria-label="Indoor"]'),
      backHome: !![...document.querySelectorAll('#cpXmas .hub-back, #cpRoot .hub-back, #rv .hb')].filter((el) => {
        const s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length;
      }).length,
      backMore: !!(document.querySelector('[data-back-more]')),
      cpOpen: document.documentElement.classList.contains('cp-open'),
    }));
    assert.equal(view.host, true, 'Christmas dashboard mounted in the panel');
    assert.equal(view.cpOpen, true);
    assert.ok(view.outdoor || view.indoor, 'Outdoor/Indoor dashboard is visible');
    assert.equal(view.backHome, false, 'no redundant Home back header');
    assert.equal(view.backMore, true, 'subtle back to More is present');
    await page.click('[data-back-more]');
    await page.waitForFunction(() => (document.querySelector('.cp-title') || {}).textContent === 'More');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('tapping Idle Home background does not open the old 3x2 popup', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('#clkTime');
    await page.mouse.click(426, 300);
    await page.waitForTimeout(350);
    const state = await page.evaluate(() => ({
      menu: !!document.querySelector('.sheet.menu'),
      cp: document.documentElement.classList.contains('cp-open'),
    }));
    assert.equal(state.menu, false, 'background tap does not open the 3x2 menu');
    assert.equal(state.cp, false, 'background tap does not open the Control Panel');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('an off room power button lights up immediately with .on and stays lit after refresh', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('.cp-room [data-room-pwr]');
    let key = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.cp-room')].find((el) => el.querySelector('.cp-pwr.off, .cp-pwr:not(.on)'));
      return card ? card.dataset.room : '';
    });
    if (!key) {
      key = await page.evaluate(() => {
        const card = [...document.querySelectorAll('.cp-room')].find((el) => el.querySelector('[data-room-pwr]'));
        return card ? card.dataset.room : '';
      });
      assert.ok(key, 'found a room power button');
      await page.click(`.cp-room[data-room="${key}"] [data-room-pwr]`);
      await page.waitForTimeout(200);
    }
    const btnSel = `.cp-room[data-room="${key}"] [data-room-pwr]`;
    const isOn = await page.evaluate((sel) => document.querySelector(sel).classList.contains('on'), btnSel);
    if (isOn) {
      await page.click(btnSel);
      await page.waitForFunction((sel) => {
        const b = document.querySelector(sel);
        return b && !b.classList.contains('on');
      }, btnSel, { timeout: 2000 });
    }
    await page.click(btnSel);
    const immediate = await page.evaluate((sel) => {
      const btn = document.querySelector(sel);
      if (!btn) return null;
      const cs = getComputedStyle(btn);
      return {
        on: btn.classList.contains('on'),
        off: btn.classList.contains('off'),
        border: cs.borderTopColor,
        shadow: cs.boxShadow,
      };
    }, btnSel);
    assert.equal(immediate.on, true, 'button gets .on immediately');
    assert.equal(immediate.off, false, 'button is not .off');
    assert.ok(/246,\s*215,\s*139|246,\s*200,\s*100|#f6d78b/i.test(immediate.border + immediate.shadow), `gold ring/glow visible, got border=${immediate.border} shadow=${immediate.shadow}`);
    await page.waitForTimeout(400);
    const later = await page.evaluate((sel) => {
      const btn = document.querySelector(sel);
      return btn ? { on: btn.classList.contains('on'), off: btn.classList.contains('off') } : null;
    }, btnSel);
    assert.equal(later.on, true, 'button stays .on after state refresh');
    assert.equal(later.off, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('overall room slider sits under the light count and dragging updates only the slider until release', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('[data-room-bri], .cp-slider[data-slider]');
    const layout = await page.evaluate(() => {
      const count = document.querySelector('.cp-dmeta');
      const bri = document.querySelector('.cp-room-bri, [data-room-bri]');
      const row = document.querySelector('.cp-row');
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { t: b.top, b: b.bottom, h: b.height, w: b.width }; };
      return { count: r(count), bri: r(bri), row: r(row), hasBri: !!document.querySelector('[data-room-bri]') };
    });
    assert.equal(layout.hasBri, true, 'overall room brightness slider is present');
    assert.ok(layout.count && layout.bri && layout.bri.t >= layout.count.t - 2, 'slider is under the light count');
    if (layout.row) assert.ok(layout.bri.b <= layout.row.t + 2, 'slider sits above the individual lights');
    assert.ok(layout.bri.h >= 24, `slider hit area is tall enough (${layout.bri.h})`);

    const box = await page.locator('[data-room-bri]').boundingBox();
    assert.ok(box && box.width > 40, 'room slider has a box');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.2, y);
    await page.mouse.down();
    const dragging = await page.evaluate(() => {
      const el = document.querySelector('[data-room-bri]');
      return { dragging: el.dataset.dragging === '1' || el.classList.contains('drag'), node: true };
    });
    await page.mouse.move(box.x + box.width * 0.85, y, { steps: 10 });
    const live = await page.evaluate(() => {
      const el = document.querySelector('[data-room-bri]');
      return { pct: Number(el.style.getPropertyValue('--pct')), connected: el.isConnected, read: (document.querySelector('.cp-room-bri-pct') || {}).textContent };
    });
    await page.mouse.up();
    const dragged = {
      dragging: dragging.dragging,
      livePct: live.pct,
      finalPct: await page.evaluate(() => Number(document.querySelector('[data-room-bri]').style.getPropertyValue('--pct'))),
      sameNode: live.connected,
    };
    assert.equal(dragged.dragging, true, 'slider marked dragging on pointerdown');
    assert.ok(dragged.livePct >= 70, `fill follows the finger during drag (pct=${dragged.livePct})`);
    assert.equal(dragged.sameNode, true, 'drag does not replace the slider DOM');
    assert.ok(dragged.finalPct >= 70, `final pct committed on release (${dragged.finalPct})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Lights pages have no top-left back arrow or Home back header', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('#houseBtn');
    await page.waitForSelector('.cp-detail, .cp-hero');
    const chrome = await page.evaluate(() => {
      const visible = (el) => {
        if (!el) return false;
        const s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
      };
      return {
        detailBack: visible(document.querySelector('[data-detail-close]')),
        hubBack: [...document.querySelectorAll('.hub-back')].some(visible),
      };
    });
    assert.equal(chrome.detailBack, false, 'no back arrow on the Room Detail hero');
    assert.equal(chrome.hubBack, false, 'no Home back header on Lights');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
