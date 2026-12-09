'use strict';
// v2.9.192: Home screen polish (mockup). Plain temperatures, a quiet selected nav item, room names at the bottom left with a status line,
// a navy backdrop, a clean now-playing line, and no text glow. Mock Home Assistant only. SHOT_DIR writes home-v29192-test.png.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const { stack, FIRE, CHROME } = require('../tools/home-mock-shot');
const skip = !pw || !fs.existsSync(CHROME) ? 'playwright-core or Chrome is not available' : false;
const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });

test('a file name never becomes a card title; the second line reads "Playing · <device>" and never names a person', async () => {
  const { nowPlayingFor, isFileTitle } = await load('room-media.js');
  assert.equal(isFileTitle('SV_SpecialDelivery_Win_Standard_H'), true);
  assert.equal(isFileTitle('movie.mkv'), true);
  assert.equal(isFileTitle('Christmas Special Delivery'), false);
  const ents = { 'media_player.shield': mp('media_player.shield', 'playing', { media_title: 'SV_SpecialDelivery_Win_Standard_H', app_name: 'VLC', device_class: 'tv' }, 'SHIELD') };
  const ids = ['media_player.shield'];
  const bare = nowPlayingFor({ ids, entities: ents, roomKey: 'foyer', roomName: 'Foyer' });
  assert.equal(bare.title, 'VLC', 'no library title: the app stands in, not the file name');
  assert.equal(bare.line, 'Playing \u00b7 Shield TV');
  // The owner's Plex title wins; another account's session is never an input here, so no one is named.
  const movie = { title: 'Christmas Special Delivery', year: 2024, state: 'playing', room: 'Foyer' };
  const named = nowPlayingFor({ ids, entities: ents, roomKey: 'foyer', roomName: 'Foyer', movie });
  assert.equal(named.title, 'Christmas Special Delivery');
  assert.equal(named.line, 'Playing \u00b7 Shield TV');
  assert.doesNotMatch(JSON.stringify(named), /SV_Special|tadam|kirgall/i);
});

test('Home: plain temperatures, quiet nav, bottom-left names with status lines, navy backdrop, no text glow', { skip, timeout: 90000 }, async () => {
  const s = await stack();
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-home') && document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(6000);
    await page.addStyleTag({ content: '#mpo, .mpo { display: none !important; }' });
    const v = await page.evaluate(() => {
      const u = Math.min(innerWidth * 0.00078125, innerHeight * 0.00125); // px per u
      const cs = (sel) => getComputedStyle(document.querySelector(sel));
      const grid = cs('.cp-grid');
      const rooms = [...document.querySelectorAll('.cp-grid .cp-room')];
      const glow = [...document.querySelectorAll('.cp-side *, .cp-room *')].filter((e) => { const t = getComputedStyle(e).textShadow; return t && t !== 'none'; }).length;
      const rb = (e) => e.getBoundingClientRect();
      return {
        u,
        clock: { size: cs('.cp-ck-t').fontSize, weight: cs('.cp-ck-t').fontWeight },
        date: document.getElementById('cpClockD').textContent,
        out: { border: cs('.sd-out').borderTopWidth, bg: cs('.sd-out').backgroundImage, bgc: cs('.sd-out').backgroundColor },
        floor: { border: cs('.sd-floor').borderTopWidth, bgc: cs('.sd-floor').backgroundColor, bgi: cs('.sd-floor').backgroundImage },
        nav: { size: cs('.cp-nav button').fontSize, weight: cs('.cp-nav button').fontWeight, color: cs('.cp-nav button:not(.on)').color, onShadow: cs('.cp-nav button.on').boxShadow, onBorder: cs('.cp-nav button.on').borderTopWidth, onBg: cs('.cp-nav button.on').backgroundColor },
        name: { size: cs('.cp-room-name').fontSize, weight: cs('.cp-room-name').fontWeight },
        radius: cs('.cp-room').borderTopLeftRadius,
        gapC: grid.columnGap, gapR: grid.rowGap,
        gapPx: rooms.length > 3 ? { h: rb(rooms[1]).left - rb(rooms[0]).right, v: rb(rooms[2]).top - rb(rooms[0]).bottom } : null,
        bgOpacity: cs('.cp-bg').opacity,
        rootBg: cs('.cp-root').backgroundImage,
        glow,
        status: Object.fromEntries(rooms.map((r) => [r.dataset.room, (r.querySelector('.cp-room-st') || {}).textContent || ''])),
        foyer: { title: (document.querySelector('.cp-room[data-room="foyer"] .tile-strip b') || {}).textContent, line: (document.querySelector('.cp-room[data-room="foyer"] .tile-strip .meta > span') || {}).textContent },
        sideVisible: rb(document.querySelector('.cp-side')).width > 100,
        corner: [...document.querySelectorAll('.clk, .dte')].filter((e) => getComputedStyle(e).display !== 'none').length,
      };
    });
    const px = (n) => n * v.u;
    assert.ok(Math.abs(parseFloat(v.clock.size) - px(48)) < 0.6, `clock 48u (${v.clock.size})`);
    assert.equal(v.clock.weight, '600');
    assert.equal(v.date, new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
    assert.equal(v.out.border, '0px'); assert.equal(v.floor.bgc, 'rgba(0, 0, 0, 0)'); assert.equal(v.floor.bgi, 'none'); assert.equal(v.out.bgc, 'rgba(0, 0, 0, 0)');
    assert.ok(Math.abs(parseFloat(v.nav.size) - px(17)) < 0.6, `nav 17u (${v.nav.size})`);
    assert.equal(v.nav.weight, '500');
    assert.equal(v.nav.onBorder, '1px', 'a hairline outline');
    assert.equal(v.nav.onShadow, 'none', 'no glow on the selected item');
    assert.match(v.nav.onBg, /^rgba\(/, 'a translucent fill');
    assert.ok(Math.abs(parseFloat(v.name.size) - px(22)) < 0.6, `room name 22u (${v.name.size})`);
    assert.equal(v.name.weight, '600');
    assert.ok(Math.abs(parseFloat(v.radius) - px(12)) < 0.6, `radius 12u (${v.radius})`);
    assert.equal(v.gapC, v.gapR, 'one card gap');
    assert.ok(Math.abs(v.gapPx.h - v.gapPx.v) < 1.5, `gaps match ${JSON.stringify(v.gapPx)}`);
    assert.equal(v.bgOpacity, '0', 'no blurred photo behind the cards');
    assert.match(v.rootBg, /linear-gradient/);
    assert.equal(v.glow, 0, 'no text glow in the sidebar or on the cards');
    assert.match(v.status.kitchen, /^\d+ lights? on$|^All off$/);
    assert.equal(v.foyer.title, 'Christmas Special Delivery');
    assert.equal(v.foyer.line, 'Playing \u00b7 Shield TV');
    assert.equal(v.status.foyer, '', 'a playing room shows the playing line instead');
    assert.ok(v.sideVisible);
    assert.equal(v.corner, 0, 'no corner clock');
    // Tapping the weather readout still opens Climate.
    await page.click('.sd-floor[data-floor="main"]');
    await page.waitForFunction(() => document.querySelector('.sheet.climate'), null, { timeout: 8000 });
    if (process.env.SHOT_DIR) { fs.mkdirSync(process.env.SHOT_DIR, { recursive: true }); }
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await s.close();
  }
});
