'use strict';
// v2.9.147 on the Fire tablet (1280x800 layout, 853x533 @1.5x):
// - Media hub cards are text only (no icons).
// - Main Lights room cards are ~12–13% bigger and grow downward; the first row's
//   top edge stays put; Foyer is still reached by scrolling; compact room-open
//   column is unchanged.
// - The Family Room TV remote (power, full D-pad, Back, app buttons) stays fully
//   inside the pane to the right of the glass sidebar, with no right-edge clipping.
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
const VW = 853;
const VH = 533;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29147-'));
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
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await sleep(300);
  return { ctx, page, errors };
}
const uOf = (w = VW, h = VH) => Math.min(w / 1280, h / 800);
const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height });
const inside = (b, vw = VW, vh = VH, slop = 1) => b.l >= -slop && b.t >= -slop && b.r <= vw + slop && b.b <= vh + slop;

test('main Lights room cards are bigger and grow down; the first row stays put; compact layout is unchanged', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const u = uOf();
    const info = await page.evaluate(() => {
      const rooms = [...document.querySelectorAll('.cp-room')].map((el) => {
        const r = el.getBoundingClientRect();
        return { key: el.dataset.room, name: (el.querySelector('.cp-room-name') || {}).textContent, l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
      });
      const grid = document.querySelector('.cp-grid').getBoundingClientRect();
      const col = document.querySelector('.cp-col').getBoundingClientRect();
      return { rooms, grid: { l: grid.left, t: grid.top, r: grid.right, b: grid.bottom, h: grid.height }, colT: col.top, detail: document.querySelector('#cpRoot.detail') };
    });
    assert.equal(!!info.detail, false, 'main Lights screen, no room open');
    assert.ok(info.rooms.length >= 6, `enough rooms to fill 3 rows (${info.rooms.length})`);
    const first = info.rooms[0];
    // The 56u column padding is the first row's top edge — do not move it up.
    assert.ok(Math.abs(first.t - 56 * u) <= 1.5, `first row top stays at 56u (${first.t.toFixed(1)}px, want ${(56 * u).toFixed(1)}px)`);
    assert.ok(Math.abs(info.grid.t - 56 * u) <= 1.5, 'grid top matches the same padding');
    const oldH = 205 * u;
    const oldW = 387 * u; // (820u column - 30u pad - 16u gap) / 2
    for (const c of info.rooms.slice(0, 6)) {
      assert.ok(c.h >= oldH * 1.10 - 1 && c.h <= oldH * 1.16 + 1, `${c.name} height ${c.h.toFixed(1)} is ~10–15% taller than ${oldH.toFixed(1)}`);
      assert.ok(c.w >= oldW * 1.08 - 1 && c.w <= oldW * 1.20 + 1, `${c.name} width ${c.w.toFixed(1)} is a little wider than ${oldW.toFixed(1)}`);
      assert.ok(c.b <= VH + 1, `${c.name} in the first three rows is not clipped at the bottom`);
    }
    // The 3rd row uses the extra space below, and still sits on screen.
    const row3 = info.rooms.filter((c) => Math.abs(c.t - info.rooms[4].t) < 2);
    assert.ok(row3.length >= 1);
    assert.ok(row3[0].b > (56 * u) + 3 * oldH + 2 * (14 * u) - 4, 'the 3rd row sits lower than it used to');
    const foyer = info.rooms.find((c) => c.key === 'foyer');
    assert.ok(foyer, 'Foyer is in the grid');
    assert.ok(foyer.t >= info.grid.b - 1, 'Foyer starts below the 2x3 fold');
    await page.$eval('.cp-grid', (g) => { g.scrollTop = g.scrollHeight; });
    const after = await page.evaluate(() => {
      const g = document.querySelector('.cp-grid').getBoundingClientRect();
      const f = document.querySelector('.cp-room[data-room="foyer"]').getBoundingClientRect();
      return { full: f.top >= g.top - 1 && f.bottom <= g.bottom + 1, t: f.top, b: f.bottom };
    });
    assert.equal(after.full, true, 'Foyer can still be scrolled fully into view');

    // Compact room-open column keeps the shorter 128u cards.
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForFunction(() => document.querySelector('#cpRoot.detail'));
    await sleep(200);
    const compact = await page.evaluate(() => {
      const rooms = [...document.querySelectorAll('.cp-room')].map((el) => {
        const r = el.getBoundingClientRect();
        return { key: el.dataset.room, h: r.height, t: r.top, b: r.bottom, r: r.right };
      });
      const detail = document.querySelector('.cp-detail').getBoundingClientRect();
      return { rooms, detailL: detail.left, foyer: rooms.find((x) => x.key === 'foyer') };
    });
    for (const c of compact.rooms) {
      assert.ok(Math.abs(c.h - 128 * u) <= 2, `${c.key} compact height is still 128u (${c.h.toFixed(1)}, want ${(128 * u).toFixed(1)})`);
    }
    assert.ok(compact.foyer, 'Foyer is still listed when a room is open');
    assert.ok(compact.foyer.r <= compact.detailL + 1, 'Foyer is not under the detail card');
    assert.ok(compact.foyer.b <= VH + 1, 'Foyer stays on screen in the compact column');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Media hub cards are text only — no icons — over the artwork', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('.cp-mhub .cp-mcard');
    const hub = await page.evaluate(() => ({
      labels: [...document.querySelectorAll('.cp-mcard b')].map((b) => b.textContent),
      svgs: document.querySelectorAll('.cp-mcard svg').length,
      navSvg: document.querySelectorAll('.cp-nav svg').length,
    }));
    assert.deepEqual(hub.labels, ['Music', 'Movies', 'TV Shows', 'Live TV', 'Sports']);
    assert.equal(hub.svgs, 0, 'Media hub cards have no icons');
    assert.ok(hub.navSvg >= 5, 'sidebar nav icons are unchanged');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Family Room TV remote, D-pad and app buttons stay fully on the 853x533 Fire pane', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="tvs"]');
    await page.click('.cp-mcard[data-hub="tvs"]');
    await page.waitForSelector('.sheet.hub.tvs .tvc-grid .tvc');
    const list = await page.evaluate(() => {
      const sheet = document.querySelector('.sheet.hub.tvs').getBoundingClientRect();
      const cards = [...document.querySelectorAll('.tvc')].map((el) => {
        const r = el.getBoundingClientRect();
        return { room: el.dataset.room, name: el.dataset.name, l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      const side = document.querySelector('.cp-side').getBoundingClientRect();
      return { sheet: { l: sheet.left, r: sheet.right, t: sheet.top, b: sheet.bottom }, sideR: side.right, cards, cp: document.documentElement.classList.contains('cp-open') };
    });
    assert.equal(list.cp, true);
    assert.ok(list.sheet.l >= list.sideR - 1, 'TVs list starts at the sidebar, not under it');
    assert.ok(list.sheet.r <= VW + 1, 'TVs list does not run past the right edge');
    for (const c of list.cards) {
      assert.ok(c.l >= list.sheet.l - 1 && c.r <= VW + 1, `${c.name || c.room} card is fully on screen`);
    }
    const fam = list.cards.find((c) => c.room === 'family_room') || list.cards[0];
    assert.ok(fam, 'a TV card is on the list');
    await page.click(`.tvc[data-room="${fam.room}"]`);
    await page.waitForSelector('.sheet.hub.tvr .tvr-remote');
    await page.waitForFunction(() => document.querySelector('.tvr-dpad') && document.querySelector('.tvr-pw'));
    // Caps (apps) arrive from /api/tvs/control; give the Family Room remote a moment to paint them.
    await page.waitForFunction(() => {
      const apps = document.querySelectorAll('.tvr-app');
      return apps.length >= 2 || document.querySelector('.tvr-remote');
    });
    await sleep(400);
    const remote = await page.evaluate(() => {
      const bx = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, text: (el.textContent || '').trim() }; };
      const inside = (b) => b && b.l >= -1 && b.t >= -1 && b.r <= 853 + 1 && b.b <= 533 + 1;
      const side = document.querySelector('.cp-side').getBoundingClientRect();
      const sheet = document.querySelector('.sheet.hub.tvr').getBoundingClientRect();
      const panel = bx(document.querySelector('.tvr-remote'));
      const dpad = bx(document.querySelector('.tvr-dpad'));
      const right = bx(document.querySelector('.tvr-ar.right'));
      const power = bx(document.querySelector('.tvr-pw'));
      const back = bx(document.querySelector('.tvr-nv [data-a="back"], .tvr-nav [data-a="back"], button[data-a="back"]'));
      const apps = [...document.querySelectorAll('.tvr-app')].map((el) => bx(el));
      const left = bx(document.querySelector('.tvr-left'));
      return {
        cp: document.documentElement.classList.contains('cp-open'),
        sideR: side.right,
        sheet: { l: sheet.left, r: sheet.right },
        panel, dpad, right, power, back, apps, left,
        ok: {
          panel: inside(panel),
          dpad: inside(dpad),
          right: inside(right),
          power: inside(power),
          back: back ? inside(back) : true,
          apps: apps.every(inside),
        },
      };
    });
    assert.equal(remote.cp, true);
    assert.ok(remote.sheet.l >= remote.sideR - 1, 'remote sheet starts after the sidebar');
    assert.ok(remote.sheet.r <= VW + 1, 'remote sheet does not pass the right edge');
    assert.ok(remote.panel, 'the remote panel is on screen');
    assert.equal(remote.ok.panel, true, `remote panel box ${JSON.stringify(remote.panel)} is inside 853x533`);
    assert.ok(remote.panel.r <= VW, `remote right edge ${remote.panel.r.toFixed(1)} is <= 853`);
    assert.ok(remote.panel.r <= VW - 8, `comfortable right margin (right=${remote.panel.r.toFixed(1)})`);
    assert.equal(remote.ok.dpad, true, 'D-pad is fully on screen');
    assert.equal(remote.ok.right, true, 'D-pad right arrow is fully on screen');
    assert.equal(remote.ok.power, true, 'power button is fully on screen');
    assert.equal(remote.ok.back, true, 'Back is fully on screen');
    assert.ok(remote.apps.length >= 2, `app buttons are shown (${remote.apps.map((a) => a.text).join(', ')})`);
    assert.equal(remote.ok.apps, true, `app buttons are fully on screen: ${JSON.stringify(remote.apps)}`);
    const nostalgia = remote.apps.find((a) => /nostalgia/i.test(a.text));
    if (nostalgia) assert.ok(nostalgia.r <= VW - 1, 'NostalgiaTV is not clipped on the right');
    if (remote.left) {
      assert.ok(remote.left.r <= remote.panel.l + 2, 'the left preview does not overlap the remote');
      assert.ok(remote.left.r <= VW, 'the left preview stays on screen');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
