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
  assert.equal(bare.title, 'Special Delivery', 'no library title: the file name, made readable (v2.9.193)');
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
      // A text shadow is a glow when it is blurred by more than 4px or spread; the tile text may carry one tight 3px shadow for legibility.
      const shadows = [...document.querySelectorAll('.cp-side *, .cp-room *')].map((e) => getComputedStyle(e).textShadow).filter((t) => t && t !== 'none');
      const glow = shadows.filter((t) => { const px = [...t.matchAll(/(-?[\d.]+)px/g)].map((m) => Math.abs(parseFloat(m[1]))); return px.length >= 3 && px[2] > 4; }).length;
      const sideGlow = [...document.querySelectorAll('.cp-side, .cp-side *')].filter((e) => { const t = getComputedStyle(e).textShadow; return t && t !== 'none'; }).length;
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
        bgDisplay: cs('.cp-bg').display,
        rootBg: cs('.cp-root').backgroundImage,
        glow, sideGlow,
        hl: cs('.sd-hl').fontSize, outSep: cs('.sd-out .sd-vr').display, icon: rb(document.querySelector('.sd-out .sd-art')).width, bulb: (() => { const e = document.querySelector('.cp-room-st.lit svg'); return e ? getComputedStyle(e).color : ''; })(), off: (() => { const e = document.querySelector('.cp-room-st:not(.lit) svg'); return e ? getComputedStyle(e).color : ''; })(),
        status: Object.fromEntries(rooms.map((r) => [r.dataset.room, (r.querySelector('.cp-room-st') || {}).textContent || ''])),
        foyer: { title: (() => { const r = document.querySelector('.cp-room[data-room="foyer"] .tile-strip .pl-run'); return r ? r.childNodes[0].textContent : undefined; })(), line: (() => { const a = document.querySelector('.cp-room[data-room="foyer"] .tile-strip .pl-app'); return a ? a.textContent : ''; })() },
        sideVisible: rb(document.querySelector('.cp-side')).width > 100,
        corner: [...document.querySelectorAll('.clk, .dte')].filter((e) => getComputedStyle(e).display !== 'none').length,
      };
    });
    const px = (n) => n * v.u;
    assert.ok(Math.abs(parseFloat(v.clock.size) - px(62)) < 0.6, `clock 62u (${v.clock.size})`);
    assert.equal(v.clock.weight, '700');
    assert.equal(v.date, new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
    assert.equal(v.out.border, '0px'); assert.equal(v.floor.bgc, 'rgba(0, 0, 0, 0)'); assert.equal(v.floor.bgi, 'none'); assert.equal(v.out.bgc, 'rgba(0, 0, 0, 0)');
    assert.ok(Math.abs(parseFloat(v.nav.size) - px(22)) < 0.6, `nav 22u (${v.nav.size})`);
    assert.equal(v.nav.weight, '500');
    assert.equal(v.nav.onBorder, '1px', 'a hairline outline');
    assert.equal(v.nav.onShadow, 'none', 'no glow on the selected item');
    assert.match(v.nav.onBg, /^rgba\(/, 'a translucent fill');
    assert.ok(Math.abs(parseFloat(v.name.size) - px(30)) < 0.6, `room name 30u (${v.name.size})`);
    assert.equal(v.name.weight, '700');
    assert.ok(Math.abs(parseFloat(v.radius) - px(18)) < 0.6, `radius 18u (${v.radius})`);
    assert.equal(v.gapC, v.gapR, 'one card gap');
    assert.ok(Math.abs(v.gapPx.h - v.gapPx.v) < 1.5, `gaps match ${JSON.stringify(v.gapPx)}`);
    assert.ok(parseFloat(v.hl) >= px(20) - 0.6, `H/L is readable (${v.hl})`);
    assert.equal(v.outSep, 'none', 'no divider between the temperature and H/L');
    assert.ok(v.icon >= px(80), `large weather icon (${v.icon})`);
    assert.equal(v.bulb, 'rgb(247, 201, 72)', 'lit bulbs are amber');
    assert.notEqual(v.off, v.bulb, 'other status icons stay muted');
    assert.equal(v.bgDisplay, 'none', 'no blurred photo behind the cards');
    assert.match(v.rootBg, /linear-gradient/);
    assert.equal(v.glow, 0, 'no blurred text glow on the cards');
    assert.equal(v.sideGlow, 0, 'no text shadow in the sidebar');
    // v2.9.194: a status line only when a light is on.
    assert.match(v.status.kitchen, /^\d+ lights? on$|^$/);
    assert.ok(!Object.values(v.status).some((t) => /All off/i.test(t)), 'no "All off" on the tiles');
    // v2.9.192c: Mikey's Room has its light hidden in Settings, so Main is empty; the status still comes from the lights Settings lists for it.
    assert.match(v.status.mikeys_room, /^\d+ lights? on$|^$/, 'a room whose only light is hidden in Settings: status only when that light is on');
    assert.equal(v.status.master_bedroom, '', 'a room with no lights gets none');
    assert.equal(v.foyer.title, 'Christmas Special Delivery');
    assert.equal(v.foyer.line, 'Plex', 'v2.9.195: the app name is in front of the title; no "Playing · device" line');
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

test('Settings > Room Photos: every room shows its photo; a picked image is shrunk, uploaded and used by the Home tile; Reset returns the default', { skip, timeout: 120000 }, async () => {
  const { jpegSize } = require('../lib/room-images');
  const s = await stack();
  const ctx = await browser.newContext({ ...FIRE, acceptDownloads: false });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(s.url + '/settings#photos', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-photo-row="foyer"]');
    const rows = await page.$$eval('[data-photo-row]', (els) => els.map((e) => ({ key: e.dataset.photoRow, name: e.querySelector('.lab').textContent, bg: e.querySelector('.rp-img').style.backgroundImage, reset: !!e.querySelector('[data-rp-reset]') })));
    assert.ok(rows.length >= 6);
    const foyer = rows.find((r) => r.key === 'foyer');
    assert.equal(foyer.name, 'Foyer');
    assert.match(foyer.bg, /\/img\/rooms\/foyer\.jpg/, 'the default photo is shown');
    assert.equal(foyer.reset, false, 'no reset while it is the default');
    assert.equal(await page.textContent('#title'), 'Room Photos');

    // Tap the thumbnail, pick a large image.
    const chooser = page.waitForEvent('filechooser');
    await page.click('[data-rp-pick="foyer"]');
    await (await chooser).setFiles(path.join(__dirname, 'fixtures', 'room-photo-2400x1500.jpg'));
    await page.waitForSelector('[data-photo-row="foyer"] [data-rp-reset]', { timeout: 15000 });
    const bg = await page.$eval('[data-photo-row="foyer"] .rp-img', (e) => e.style.backgroundImage);
    assert.match(bg, /\/api\/room-images\/foyer\.jpg\?v=[0-9a-z]+/, 'the thumbnail now shows the upload, cache-busted');
    const stored = fs.readFileSync(path.join(s.dataDir, 'room-images', 'foyer.jpg'));
    const dim = jpegSize(stored);
    assert.deepEqual(dim, { w: 1600, h: 1000 }, 'shrunk to a tablet-sized JPEG');
    assert.ok(stored.length < 600 * 1024, `compressed (${stored.length} bytes)`);
    assert.equal(fs.existsSync(path.join(s.dataDir, 'settings.json')) && /room-images/.test(fs.readFileSync(path.join(s.dataDir, 'settings.json'), 'utf8')), false);

    // The Home tile uses it.
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.cp-room[data-room="foyer"] .cp-room-img'));
    await page.waitForFunction(() => /\/api\/room-images\/foyer\.jpg\?v=/.test(document.querySelector('.cp-room[data-room="foyer"] .cp-room-img').style.backgroundImage), null, { timeout: 8000 });
    const tile = await page.$eval('.cp-room[data-room="foyer"] .cp-room-img', (e) => e.style.backgroundImage);
    const img = await page.request.get(s.url + tile.match(/url\("?'?([^"')]+)/)[1]);
    assert.equal(img.status(), 200);
    assert.equal((await page.$eval('.cp-room[data-room="kitchen"] .cp-room-img', (e) => e.style.backgroundImage)).includes('/img/rooms/kitchen.jpg'), true, 'other rooms keep theirs');

    // Back to the default.
    await page.goto(s.url + '/settings#photos', { waitUntil: 'domcontentloaded' });
    await page.click('[data-rp-reset="foyer"]');
    await page.waitForFunction(() => !document.querySelector('[data-photo-row="foyer"] [data-rp-reset]'));
    assert.match(await page.$eval('[data-photo-row="foyer"] .rp-img', (e) => e.style.backgroundImage), /\/img\/rooms\/foyer\.jpg/);
    assert.equal(fs.existsSync(path.join(s.dataDir, 'room-images', 'foyer.jpg')), false);

    if (process.env.SHOT_DIR) { fs.mkdirSync(process.env.SHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'settings-room-photos-test.png') }); }
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await s.close();
  }
});
