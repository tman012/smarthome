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
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('clkTime') && window.__shPanel);
  return { ctx, page, errors };
}

function overlap(a, b, gap = 0) {
  return !(a.r + gap <= b.l || b.r + gap <= a.l || a.b + gap <= b.t || b.b + gap <= a.t);
}
function box(r) { return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }

test('the app boots straight into the Lights main screen: live AM/PM clock in the sidebar, no Home icon, no Home screen', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid'));
    const boot = await page.evaluate(() => {
      const bx = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const vis = (sel) => { const el = document.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0; };
      const t = document.getElementById('cpClockT');
      const ap = document.getElementById('cpClockAp');
      const now = new Date();
      const h = now.getHours();
      const want = `${h % 12 || 12}:${String(now.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
      const prev = new Date(now.getTime() - 60000);
      const hp = prev.getHours();
      const wantPrev = `${hp % 12 || 12}:${String(prev.getMinutes()).padStart(2, '0')} ${hp < 12 ? 'AM' : 'PM'}`;
      const navBtns = [...document.querySelectorAll('.cp-nav button')];
      return {
        view: document.body.dataset.view,
        tab: (document.querySelector('.cp-nav button.on') || {}).textContent,
        shown: t && ap ? `${t.textContent} ${ap.textContent}` : '',
        want, wantPrev,
        clock: bx(document.getElementById('cpClock')),
        timeEl: bx(t),
        timeFont: t ? parseFloat(getComputedStyle(t).fontSize) : 0,
        side: bx(document.querySelector('.cp-side')),
        firstNav: bx(navBtns[0]),
        houseBtn: !!document.getElementById('houseBtn'),
        sideHome: !!document.querySelector('.cp-side-home'),
        homeLabel: !!document.querySelector('.cp-root [aria-label="Home"]'),
        houseSvg: !!document.querySelector('.cp-side svg path[d^="M12 3.1c.4"]'),
        homeScreenVisible: vis('.hv') || vis('.idle-stack') || vis('#clk') || vis('.house-lock'),
        hasDetail: !!document.querySelector('#cpRoot.detail'),
        clickableClock: document.getElementById('cpClock').dataset.tab,
      };
    });
    assert.equal(boot.view, 'home');
    assert.equal(boot.tab.trim(), 'Lights', 'Lights is the default tab on load');
    assert.equal(boot.houseBtn, false, 'no house button');
    assert.equal(boot.sideHome, false, 'no sidebar Home icon');
    assert.equal(boot.homeLabel, false, 'nothing in the panel is labelled Home');
    assert.equal(boot.houseSvg, false, 'the house glyph is gone from the sidebar');
    assert.equal(boot.homeScreenVisible, false, 'the old Home screen (clock lockup, walk-up cards) never shows');
    assert.ok(boot.shown === boot.want || boot.shown === boot.wantPrev, `clock reads "${boot.shown}" (want "${boot.want}")`);
    assert.match(boot.shown, /^(1[0-2]|[1-9]):[0-5]\d (AM|PM)$/, 'clock is h:mm AM/PM with no leading zero');
    assert.ok(boot.timeFont >= 36 * 853 / 1280 * 1.0, `clock digits are a good size (${boot.timeFont}px)`);
    assert.ok(boot.clock.l >= boot.side.l - 0.5 && boot.clock.r <= boot.side.r + 0.5, 'clock stays inside the sidebar');
    assert.ok(boot.timeEl.l >= boot.side.l && boot.timeEl.r <= boot.side.r, 'clock digits are not clipped by the sidebar');
    assert.ok(boot.clock.b <= boot.firstNav.t - 4, 'clock does not crowd the Lights pill');
    assert.ok(boot.clock.t >= 0, 'clock is on screen at the top of the sidebar');
    assert.equal(boot.clickableClock, 'lights', 'tapping the clock returns to Lights');
    assert.equal(boot.hasDetail, false);

    // The Lights screen itself is unchanged.
    const panel = await page.evaluate(() => {
      const boxEl = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, text: (el.textContent || '').trim() }; };
      const rooms = [...document.querySelectorAll('.cp-room')].map((el) => {
        const r = el.getBoundingClientRect();
        return { name: (el.querySelector('.cp-room-name') || {}).textContent, l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      const hits = [];
      for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
        const a = rooms[i], c = rooms[j];
        if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.name, c.name]);
      }
      const tabs = [...document.querySelectorAll('.cp-nav button')].map((b) => b.textContent.trim());
      return {
        hasTitle: !!document.querySelector('.cp-title'),
        tabs,
        rooms: rooms.length,
        hits,
        helper: /manage your home/i.test(document.body.innerText),
        homeTab: tabs.includes('Home'),
        camerasTab: tabs.includes('Cameras'),
        detailOpen: !!document.querySelector('#cpRoot.detail'),
        allLightsHero: !!document.querySelector('.cp-hero'),
        raw: [...document.querySelectorAll('.cp-row-meta b, .cp-room-name')].map((n) => n.textContent).filter((t) => /^(light|switch)\./i.test(t)),
        side: boxEl('.cp-side'),
        detailBox: boxEl('.cp-detail'),
        col: boxEl('.cp-col'),
      };
    });
    assert.equal(panel.hasTitle, false, 'the Lights/Rooms header was removed');
    assert.deepEqual(panel.tabs, ['Lights', 'Climate', 'Media', 'Security', 'More']);
    assert.equal(panel.homeTab, false, 'no Home item in the nav');
    assert.equal(panel.camerasTab, false, 'Security is the cameras entry, not a Cameras tab');
    assert.equal(panel.helper, false, 'the Lights header and its subtitle were removed');
    assert.equal(panel.allLightsHero, false, 'the All Lights hero card was removed');
    assert.ok(panel.rooms >= 2, 'room cards render');
    const xmasCard = await page.evaluate(() => [...document.querySelectorAll('.cp-room-name')].some((b) => /christmas/i.test(b.textContent || '')));
    assert.equal(xmasCard, false, 'Christmas Lights is not a Lights room card');
    assert.deepEqual(panel.hits, [], 'room cards do not overlap');
    assert.deepEqual(panel.raw, [], 'no raw entity ids');
    assert.equal(panel.detailOpen, false, 'no room is auto-selected; the grid fills the width until a room is tapped');
    assert.ok(panel.side && panel.side.w > 80 && panel.side.w < 180, `sidebar width ${panel.side && panel.side.w}`);
    if (panel.col && panel.detailBox) {
      assert.ok(!overlap(panel.col, panel.detailBox, -1) || panel.col.r <= panel.detailBox.l + 2, 'main column and detail do not overlap');
    }

    // Tapping a room slides the detail panel in alongside a narrower grid.
    await page.click('.cp-room');
    await page.waitForFunction(() => document.querySelector('#cpRoot.detail'));
    await page.waitForTimeout(500);
    const opened = await page.evaluate(() => ({
      name: (document.querySelector('.cp-dfoot b') || {}).textContent,
      detailBox: (() => { const el = document.querySelector('.cp-detail'); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })(),
      colBox: (() => { const el = document.querySelector('.cp-col'); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })(),
    }));
    assert.ok(opened.name, 'detail shows a room name once a room is tapped');
    assert.ok(opened.detailBox.l < 853 && opened.detailBox.r <= 853 + 1, 'the slid-in panel sits on screen, not off the right edge');
    assert.ok(opened.colBox.r <= opened.detailBox.l + 2, 'the grid has shrunk to make room for the panel');

    // Tapping the same room again slides the panel back out.
    await page.click('.cp-room.sel');
    await page.waitForFunction(() => !document.querySelector('#cpRoot.detail'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the sidebar clock follows local time and tapping it returns to Lights from another tab', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => document.querySelector('.cp-grid'));
    // The clock formatter: midnight, noon, single- and double-digit hours.
    const fmt = await page.evaluate(async () => {
      const m = await import('/js/control-panel.js');
      const f = (h, mi) => { const c = m.clockParts(new Date(2026, 11, 2, h, mi)); return `${c.t} ${c.ap}`; };
      return [f(0, 5), f(9, 7), f(11, 32), f(12, 0), f(13, 45), f(23, 59)];
    });
    assert.deepEqual(fmt, ['12:05 AM', '9:07 AM', '11:32 AM', '12:00 PM', '1:45 PM', '11:59 PM']);
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="rooms"]');
    await page.click('#cpClock');
    await page.waitForSelector('.cp-grid');
    const tab = await page.evaluate(() => (document.querySelector('.cp-nav button.on') || {}).textContent.trim());
    assert.equal(tab, 'Lights');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('cp-open')), true, 'the clock never closes the panel');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('idle "go home" returns to Lights (never a Home screen), and leaving a full room comes back to Lights', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => document.querySelector('.cp-grid'));
    // Wander to More, then idle fires.
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="rooms"]');
    await page.evaluate(() => window.__shIdle.fire());
    await page.waitForSelector('.cp-grid');
    let st = await page.evaluate(() => ({
      cp: document.documentElement.classList.contains('cp-open'),
      tab: (document.querySelector('.cp-nav button.on') || {}).textContent.trim(),
      view: document.body.dataset.view,
      hv: getComputedStyle(document.getElementById('hv')).display,
    }));
    assert.deepEqual(st, { cp: true, tab: 'Lights', view: 'home', hv: 'none' }, 'idle from More lands on Lights');
    // A selected room is cleared by idle too.
    await page.click('.cp-room');
    await page.waitForFunction(() => document.querySelector('#cpRoot.detail'));
    await page.evaluate(() => window.__shIdle.fire());
    await page.waitForFunction(() => !document.querySelector('#cpRoot.detail'));
    // Open a full room from the detail menu: the panel steps aside; leaving the room returns to Lights, not Home.
    await page.click('.cp-room');
    await page.waitForSelector('[data-room-full]');
    await page.click('[data-room-full]');
    await page.waitForFunction(() => document.body.dataset.view === 'room' && !document.documentElement.classList.contains('cp-open'));
    await page.evaluate(() => document.getElementById('hb').click());
    await page.waitForFunction(() => document.body.dataset.view === 'home' && document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid'));
    st = await page.evaluate(() => ({ tab: (document.querySelector('.cp-nav button.on') || {}).textContent.trim(), detail: !!document.querySelector('#cpRoot.detail') }));
    assert.deepEqual(st, { tab: 'Lights', detail: false });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('walk-up motion never puts Home cards over the Lights main screen', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => document.querySelector('.cp-grid'));
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(600);
    const st = await page.evaluate(() => {
      const s = document.getElementById('idleStack');
      return {
        cp: document.documentElement.classList.contains('cp-open'),
        stack: s ? getComputedStyle(s).display : 'none',
        top: (() => { const el = document.elementFromPoint(426, 300); return el ? !!el.closest('#cpRoot') : false; })(),
      };
    });
    assert.equal(st.cp, true);
    assert.equal(st.stack, 'none', 'the walk-up stack is never displayed');
    assert.equal(st.top, true, 'the Lights screen is what is on top');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});


test('Media and More hubs open from the sidebar, and Security / Climate / Settings are wired', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-grid');
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('.cp-mhub .cp-mcard');
    assert.equal(await page.locator('.cp-main .cp-title').count(), 0, 'no "Media" heading');
    const media = await page.evaluate(() => [...document.querySelectorAll('.cp-mcard b')].map((b) => b.textContent));
    assert.deepEqual(media, ['Music', 'Movies', 'TV Shows', 'Live TV', 'Sports']);
    const mediaIcons = await page.evaluate(() => ({
      cardSvg: document.querySelectorAll('.cp-mcard svg').length,
      navSvg: document.querySelectorAll('.cp-nav svg').length,
    }));
    assert.equal(mediaIcons.cardSvg, 0, 'Media hub cards are text only, no icons');
    assert.ok(mediaIcons.navSvg >= 5, 'sidebar nav icons are unchanged');
    const mediaHit = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.cp-mcard')].map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, name: el.textContent }; });
      const hits = [];
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i], c = cards[j];
        if (a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t) hits.push([a.name, c.name]);
      }
      return hits;
    });
    assert.deepEqual(mediaHit, []);

    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="rooms"]');
    assert.equal(await page.locator('.cp-main .cp-title').count(), 0, 'no "More" heading');
    const more = await page.evaluate(() => [...document.querySelectorAll('.cp-morehub .cp-mcard b')].map((b) => b.textContent));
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

test('tapping a different room card while one is open switches the detail to it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-room');
    const keys = await page.evaluate(() => [...document.querySelectorAll('.cp-room')].map((r) => r.dataset.room));
    assert.ok(keys.length >= 2, 'at least two rooms render');
    await page.click(`.cp-room[data-room="${keys[0]}"]`);
    await page.waitForFunction((k) => (document.querySelector('.cp-room.sel') || {}).dataset.room === k, keys[0]);
    await page.click(`.cp-room[data-room="${keys[1]}"]`);
    await page.waitForFunction((k) => (document.querySelector('.cp-room.sel') || {}).dataset.room === k, keys[1]);
    const stillOpen = await page.evaluate(() => !!document.querySelector('#cpRoot.detail'));
    assert.equal(stillOpen, true, 'the detail panel stays open while switching rooms');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the detail header power button toggles the room without closing the detail panel', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-room');
    await page.click('.cp-room');
    await page.waitForSelector('.cp-dnav [data-room-pwr]');
    const before = await page.evaluate(() => (document.querySelector('.cp-room.sel') || {}).dataset.room);
    assert.ok(before, 'a room is selected');
    await page.click('.cp-dnav [data-room-pwr]');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => ({
      sel: (document.querySelector('.cp-room.sel') || {}).dataset.room,
      detailOpen: !!document.querySelector('#cpRoot.detail'),
    }));
    assert.equal(after.sel, before, 'the same room stays selected after toggling its power');
    assert.equal(after.detailOpen, true, 'the detail panel stays open');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});


test('Christmas Lights opens from More as the existing dashboard, not as a Lights room', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-grid');
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="xmas"]');
    await page.click('.cp-mcard[data-hub="xmas"]');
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
    await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="xmas"]');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the detail header power button lights up immediately with .on and stays lit after refresh', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-room');
    await page.click('.cp-room');
    await page.waitForSelector('.cp-dnav [data-room-pwr]');
    const btnSel = '.cp-dnav [data-room-pwr]';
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
    assert.ok(/246,\s*215,\s*139|246,\s*200,\s*100|255,\s*211,\s*107|#f6d78b/i.test(immediate.border + immediate.shadow), `gold ring/glow visible, got border=${immediate.border} shadow=${immediate.shadow}`);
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

test('overall room slider sits in the room photo header, above the individual lights, and dragging updates only the slider until release', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-room');
    await page.click('.cp-room');
    await page.waitForSelector('[data-room-bri], .cp-slider[data-slider]');
    const layout = await page.evaluate(() => {
      const hero = document.querySelector('.cp-dhero');
      const bri = document.querySelector('.cp-room-bri, [data-room-bri]');
      const row = document.querySelector('.cp-row');
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { t: b.top, b: b.bottom, h: b.height, w: b.width }; };
      return { hero: r(hero), bri: r(bri), row: r(row), hasBri: !!document.querySelector('[data-room-bri]') };
    });
    assert.equal(layout.hasBri, true, 'overall room brightness slider is present');
    assert.ok(layout.hero && layout.bri && layout.bri.t >= layout.hero.t && layout.bri.b <= layout.hero.b + 2, 'slider sits inside the room photo header');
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
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.waitForSelector('.cp-detail, .cp-grid');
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

test('a vertical touch drag starting on a slider does not engage the slider (it scrolls the list instead)', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.click('.cp-room');
    await page.waitForSelector('.cp-rows [data-slider], .cp-rows [data-room-bri]');
    const result = await page.evaluate(() => {
      const el = document.querySelector('.cp-rows [data-slider], .cp-rows [data-room-bri]');
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y0 = rect.top + rect.height / 2;
      const fire = (type, y) => el.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true,
      }));
      fire('pointerdown', y0);
      fire('pointermove', y0 + 30);
      const draggingAfterVerticalMove = el.dataset.dragging === '1';
      fire('pointerup', y0 + 30);
      return { draggingAfterVerticalMove };
    });
    assert.equal(result.draggingAfterVerticalMove, false, 'a predominantly-vertical touch move never marks the slider dragging');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a horizontal touch drag on a slider still engages it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.click('.cp-room');
    await page.waitForSelector('.cp-rows [data-slider], .cp-rows [data-room-bri]');
    const result = await page.evaluate(() => {
      const el = document.querySelector('.cp-rows [data-slider], .cp-rows [data-room-bri]');
      const rect = el.getBoundingClientRect();
      const x0 = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const fire = (type, x) => el.dispatchEvent(new PointerEvent(type, {
        pointerId: 2, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true,
      }));
      fire('pointerdown', x0);
      fire('pointermove', x0 + 30);
      const draggingAfterHorizontalMove = el.dataset.dragging === '1';
      fire('pointerup', x0 + 30);
      return { draggingAfterHorizontalMove };
    });
    assert.equal(result.draggingAfterHorizontalMove, true, 'a predominantly-horizontal touch move still engages the slider');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('clicking empty space in the Rooms grid closes the open room detail', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.evaluate(() => window.__shPanel.open('lights'));
    await page.click('.cp-room');
    await page.waitForFunction(() => document.querySelector('#cpRoot.detail'));
    await page.click('.cp-col', { position: { x: 20, y: 8 } });
    await page.waitForFunction(() => !document.querySelector('#cpRoot.detail'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Climate dials are large and side by side, and the sidebar is a transparent glass rail', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="climate"]');
    await page.waitForSelector('.sheet.climate .nest .nf-c .big');
    const layout = await page.evaluate(() => {
      const side = document.querySelector('.cp-side');
      const cs = getComputedStyle(side);
      const parseA = (c) => {
        const m = String(c).match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)[,\s\/]+([\d.]+)/);
        return m ? Number(m[4]) : /rgb\(/.test(c) ? 1 : null;
      };
      const nests = [...document.querySelectorAll('.sheet.climate .nz')].map((x) => {
        const d = x.querySelector('.nest').getBoundingClientRect();
        const h = x.querySelector('.sh-head b').getBoundingClientRect();
        return {
          id: x.dataset.id, label: (x.querySelector('.sh-head b') || {}).textContent,
          l: d.left, t: d.top, r: d.right, b: d.bottom, w: d.width, h: d.height,
          hl: h.left, ht: h.top, hr: h.right, hb: h.bottom, hw: h.width,
          big: ((x.querySelector('.nf-c .big') || {}).textContent || '').trim(),
        };
      });
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        side: side.getBoundingClientRect(),
        sideBg: cs.backgroundColor,
        sideAlpha: parseA(cs.backgroundColor),
        blur: cs.backdropFilter || cs.webkitBackdropFilter,
        clock: (document.getElementById('cpClock') || {}).innerText,
        climateOn: document.querySelector('.cp-nav button[data-tab="climate"]').classList.contains('on'),
        nests,
      };
    });
    assert.equal(layout.nests.length, 2, 'both thermostats render');
    assert.deepEqual(layout.nests.map((n) => n.label), ['Main Floor', 'Second Floor']);
    const [a, b] = layout.nests;
    assert.ok(a.r <= b.l - 8, 'dials sit side by side with a gap, not overlapping');
    assert.ok(Math.abs(a.t - b.t) <= 2, 'dials share one row');
    for (const n of layout.nests) {
      assert.ok(n.w >= 290 && n.h >= 290, `${n.label} dial is large enough (${Math.round(n.w)}px), not the old ~181px`);
      assert.ok(n.l >= layout.side.width - 1, `${n.label} is to the right of the sidebar`);
      assert.ok(n.t >= 0 && n.b <= layout.vh + 0.5 && n.r <= layout.vw + 0.5, `${n.label} is fully on screen`);
      assert.ok(n.hb <= n.t + 2, `${n.label} name sits above its dial`);
      assert.ok(n.ht >= 0, `${n.label} name is not clipped at the top`);
      assert.ok(n.hw > 20 && n.hw <= n.w + 1, `${n.label} name fits the dial column`);
    }
    assert.ok(layout.sideAlpha !== null && layout.sideAlpha <= 0.32, `sidebar alpha is pretty transparent (got ${layout.sideAlpha})`);
    assert.match(layout.blur, /blur\(/, 'sidebar uses a backdrop blur');
    assert.equal(layout.climateOn, true, 'Climate pill stays active');
    assert.match(String(layout.clock), /\d{1,2}:\d{2}\s?(AM|PM)/i, 'clock stays visible on the glass sidebar');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
