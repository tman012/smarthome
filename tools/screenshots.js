'use strict';
// Renders the fixture-mode UI (HA_MOCK) to shots/: tablet 1280x800 default, sidebar open, the light and thermostat
// sheets and a camera large view, and a 390x844 phone.
// Night mode (sun.sun below the horizon) writes night-* shots at 1280x800, and fade-strip.png holds frames of the
// one second crossfade from day to night.
// With FRAMES=<dir holding F-applehome-tablet.png and F-applehome-tablet-sidebar.png> it also writes side-by-side
// comparisons (design frame left, this app right).   node tools/screenshots.js
const fs = require('fs');
const path = require('path');
const { loadPlaywright, startFixtureServer, launch } = require('./lib');

const OUT = process.env.OUT || path.join(__dirname, '..', 'shots');
const FRAMES = process.env.FRAMES || '';
const WHEN = new Date('2026-11-20T18:54:00-05:00');

async function open(browser, url, viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US', deviceScaleFactor: 1, ...extra });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(WHEN);
  await page.goto(url);
  await page.waitForSelector('.t[data-id]');
  await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok').length === 4, null, { timeout: 10000 });
  await page.waitForTimeout(800);
  return { ctx, page };
}

// Puts the Now Playing overlay away so the Home grid or a popup can be shot on its own.
async function calm(page) {
  if (await page.$('#npo:not([hidden])')) {
    await page.waitForFunction(() => document.getElementById('npo').classList.contains('in'));
    await page.waitForTimeout(500);
    await page.click('[data-npo-close]');
    await page.waitForSelector('#npo', { state: 'hidden' });
  }
}

// The Now Playing overlay, and Home once it is dismissed, at one size and one mode.
async function nowPlayingShots(browser, viewport, size, mode, sun) {
  const srv = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY: 'playing', HA_MOCK_SPOTIFY_SEARCH: '1' });
  const { ctx, page } = await open(browser, srv.url, viewport, viewport.width < 700 ? { hasTouch: true } : {});
  const shot = async (name) => { await page.mouse.move(2, 2); await page.waitForTimeout(900); await page.screenshot({ path: path.join(OUT, `${size}-${mode}${name}.png`) }); };
  await page.waitForFunction(() => document.getElementById('npo').classList.contains('in'));
  await page.waitForFunction(() => [...document.querySelectorAll('.npo-art img.show')].every((i) => i.naturalWidth > 0) && document.querySelectorAll('.npo-art img.show').length === 1);
  await shot('now-playing');
  await page.click('[data-npo-close]');
  await page.waitForFunction(() => !document.getElementById('npo').classList.contains('in'));
  await shot('home-playing');
  await ctx.close();
  srv.stop();
}

// The Music popup at one size and one mode: idle with his playlists, a typed query with its Top Result, Play To open,
// the placeholder tile where art is missing, and the signed-out Connect control.
async function audioShots(browser, viewport, size, mode, sun) {
  const touch = viewport.width < 700 ? { hasTouch: true } : {};
  const seed = async (ctx) => ctx.addInitScript(() => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('sh.audio.last', 'living_room'); sessionStorage.setItem('seeded', '1'); } } catch { /* shot only */ } });
  const settle = async (page, name) => { await page.mouse.move(2, 2); await page.waitForTimeout(900); await page.screenshot({ path: path.join(OUT, `${size}-${mode}${name}.png`) }); };
  const imgs = (page) => page.waitForFunction(() => [...document.querySelectorAll('.sheet.audio img[src]')].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 8000 });
  const openAudio = async (page) => { await page.click('[data-pill="audio"]'); await page.waitForSelector('.sheet.audio .sr [data-item], .sheet.audio .sr-connect, .sheet.audio .au-sbox'); await page.waitForTimeout(450); };

  const web = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY_WEB: 'connected', HA_MOCK_SPOTIFY_SEARCH: '1' });
  const a = await open(browser, web.url, viewport, touch);
  await seed(a.ctx);
  await a.page.reload();
  await a.page.waitForSelector('.t[data-id]');
  await calm(a.page);
  await openAudio(a.page);
  await a.page.waitForSelector('.sheet.audio .sr [data-item]');
  await imgs(a.page);
  await settle(a.page, 'audio-idle');
  await a.page.fill('[data-search]', 'midnight');
  await a.page.waitForSelector('.au-res:not([hidden]) .top', { timeout: 8000 });
  await imgs(a.page);
  await a.page.$eval('[data-search]', (e) => e.blur());
  await settle(a.page, 'audio-search');
  await a.page.click('.au-res [data-more]');
  await a.page.waitForSelector('[data-pt-list] [data-pt-room]');
  await settle(a.page, 'audio-play-to');
  await a.ctx.close();
  web.stop();

  const gone = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY: 'paused', HA_MOCK_SPOTIFY_WEB: 'connected', HA_MOCK_SPOTIFY_SEARCH: '1' });
  const c = await open(browser, gone.url, viewport, touch);
  await c.page.route('**/api/spotify/thumb/**', (route) => route.fulfill({ status: 404, body: '' }));
  await calm(c.page);
  await openAudio(c.page);
  await c.page.fill('[data-search]', 'midnight');
  await c.page.waitForFunction(() => document.querySelectorAll('.au-res .ar.ph').length >= 3 && !document.querySelector('.au-res .ar img'), null, { timeout: 8000 });
  await c.page.$eval('[data-search]', (e) => e.blur());
  await settle(c.page, 'audio-placeholder');
  await c.ctx.close();
  gone.stop();

  const play = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY: 'playing' });
  const p = await open(browser, play.url, viewport, touch);
  await calm(p.page);
  await openAudio(p.page);
  await p.page.waitForFunction(() => document.querySelector('.mn-t') && document.querySelector('.mn-t').textContent === 'Midnight City' && document.querySelector('.au-mini .art img.show') && document.querySelector('.au-mini .art img.show').naturalWidth > 0, null, { timeout: 8000 });
  await imgs(p.page);
  await settle(p.page, 'audio-playing');
  await p.ctx.close();
  play.stop();

  const off = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY_WEB: 'disconnected' });
  const b = await open(browser, off.url, viewport, touch);
  await openAudio(b.page);
  await b.page.waitForSelector('.sheet.audio .sr-connect');
  await settle(b.page, 'audio-connect');
  await b.ctx.close();
  off.stop();

  const ns = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_SPOTIFY_WEB: 'noscope' });
  const n = await open(browser, ns.url, viewport, touch);
  await openAudio(n.page);
  await n.page.waitForSelector('.sheet.audio .sr-connect');
  await settle(n.page, 'audio-connect-scope');
  await n.ctx.close();
  ns.stop();
}

async function compare(browser, frame, mine, out) {
  const b64 = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
  const ctx = await browser.newContext({ viewport: { width: 2088, height: 720 } });
  const page = await ctx.newPage();
  await page.setContent(`<body style="margin:0;background:#111;font:600 14px sans-serif;color:#ddd">
    <div style="display:flex;gap:16px;padding:16px">
      <div><div style="margin-bottom:8px">Design frame</div><img src="${b64(frame)}" style="width:1024px;height:640px;display:block"></div>
      <div><div style="margin-bottom:8px">SmartHome v2 (HA_MOCK)</div><img src="${b64(mine)}" style="width:1024px;height:640px;display:block"></div>
    </div></body>`);
  await page.screenshot({ path: out });
  await ctx.close();
}

(async () => {
  const pw = loadPlaywright();
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await startFixtureServer(0, { HA_MOCK_SUN: 'day' });
  const nightSrv = await startFixtureServer(0, { HA_MOCK_SUN: 'night' });
  const fadeSrv = await startFixtureServer(0, { HA_MOCK_SUN: 'day' });
  const browser = await launch(pw);
  try {
    const tablet = await open(browser, srv.url, { width: 1280, height: 800 });
    const def = path.join(OUT, 'tablet-1280x800-default.png');
    await tablet.page.screenshot({ path: def });
    await tablet.page.click('#homeBtn');
    await tablet.page.waitForTimeout(700);
    const side = path.join(OUT, 'tablet-1280x800-sidebar.png');
    await tablet.page.screenshot({ path: side });
    await tablet.page.click('#side h2');
    await tablet.page.waitForTimeout(500);
    const pills = await tablet.page.$('.pills, #pills, .pillrow');
    if (pills) await pills.screenshot({ path: path.join(OUT, 'tablet-1280x800-kitchen-pill.png') });
    const sheets = [
      ['tablet-1280x800-light-sheet.png', '.t[data-id="light.kitchen_table_light"]', '.sheet.light'],
      ['tablet-1280x800-thermostat-sheet.png', '[data-pill="main"]', '.sheet.climate'],
      ['tablet-1280x800-thermostat-second-floor.png', '[data-pill="second"]', '.sheet.climate'],
      ['tablet-1280x800-lights-list.png', '[data-pill="lights"]', '.sheet.list'],
      ['tablet-1280x800-speakers-list.png', '[data-pill="media"]', '.sheet.list'],
      ['tablet-1280x800-fans-list.png', '[data-pill="fans"]', '.sheet.list'],
      ['tablet-1280x800-kitchen-popup.png', '[data-pill="kitchen"]', '.sheet.light'],
      ['tablet-1280x800-light-sheet-island.png', '.t[data-id="light.kitchen_island_lights"]', '.sheet.light'],
      ['tablet-1280x800-camera-large.png', '.strip .cm[data-id="camera.front_door_fluent"]', '.sheet.camview'],
    ];
    for (const [file, tap, sheet] of sheets) {
      await tablet.page.click(tap);
      await tablet.page.waitForSelector(sheet);
      await tablet.page.waitForTimeout(600);
      await tablet.page.screenshot({ path: path.join(OUT, file) });
      await tablet.page.keyboard.press('Escape');
      await tablet.page.waitForSelector('.sheet', { state: 'detached' });
    }
    await tablet.ctx.close();

    const phone = await open(browser, srv.url, { width: 390, height: 844 }, { deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    await phone.page.screenshot({ path: path.join(OUT, 'phone-390x844.png') });
    await phone.ctx.close();

    const night = await open(browser, nightSrv.url, { width: 1280, height: 800 });
    await night.page.screenshot({ path: path.join(OUT, 'tablet-1280x800-night-default.png') });
    const nightPills = await night.page.$('.pills, #pills, .pillrow');
    if (nightPills) await nightPills.screenshot({ path: path.join(OUT, 'tablet-1280x800-night-kitchen-pill.png') });
    const nightSheets = [
      ['tablet-1280x800-night-light-sheet.png', '.t[data-id="light.kitchen_table_light"]', '.sheet.light'],
      ['tablet-1280x800-night-kitchen-popup.png', '[data-pill="kitchen"]', '.sheet.light'],
      ['tablet-1280x800-night-thermostat-sheet.png', '[data-pill="main"]', '.sheet.climate'],
      ['tablet-1280x800-night-lights-list.png', '[data-pill="lights"]', '.sheet.list'],
      ['tablet-1280x800-night-speakers-list.png', '[data-pill="media"]', '.sheet.list'],
      ['tablet-1280x800-night-camera-large.png', '.strip .cm[data-id="camera.front_door_fluent"]', '.sheet.camview'],
    ];
    for (const [file, tap, sheet] of nightSheets) {
      await night.page.click(tap);
      await night.page.waitForSelector(sheet);
      await night.page.waitForTimeout(600);
      await night.page.screenshot({ path: path.join(OUT, file) });
      await night.page.keyboard.press('Escape');
      await night.page.waitForSelector('.sheet', { state: 'detached' });
    }
    await night.page.click('#homeBtn');
    await night.page.waitForTimeout(700);
    await night.page.screenshot({ path: path.join(OUT, 'tablet-1280x800-night-sidebar.png') });
    await night.ctx.close();

    for (const [mode, sun] of [['', 'day'], ['night-', 'night']]) {
      for (const kind of ['live', 'full', 'minimal']) {
        const fs2 = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_FAN: kind });
        const fp = await open(browser, fs2.url, { width: 1280, height: 800 });
        await fp.page.click('.t[data-id="fan.kitchen_table"]');
        await fp.page.waitForSelector('.sheet.fan');
        await fp.page.click('.sheet .tgl');
        if (kind !== 'minimal') {
          const r = await fp.page.$eval('.sheet [data-bar]', (e) => e.getBoundingClientRect().toJSON());
          await fp.page.mouse.click(r.x + r.width / 2, r.y + r.height * 0.25);
          await fp.page.waitForTimeout(400);
          if (kind === 'full') await fp.page.click('.sheet [data-osc]');
        }
        await fp.page.mouse.move(2, 2);
        await fp.page.waitForTimeout(900);
        await fp.page.screenshot({ path: path.join(OUT, `tablet-1280x800-${mode}fan-${kind}.png`) });
        await fp.ctx.close();
        fs2.stop();
      }
    }

    for (const [mode, sun] of [['', 'day'], ['night-', 'night']]) {
      const cs = await startFixtureServer(0, { HA_MOCK_SUN: sun, HA_MOCK_COLOR_LIGHT: '1' });
      const cp = await open(browser, cs.url, { width: 1280, height: 800 });
      for (const [id, name] of [['light.kitchen_table_light', 'color-temp-light'], ['light.kitchen_island_lights', 'color-light']]) {
        await cp.page.click(`.t[data-id="${id}"]`);
        await cp.page.waitForSelector('.sheet.light');
        await cp.page.mouse.move(2, 2);
        await cp.page.waitForTimeout(700);
        await cp.page.screenshot({ path: path.join(OUT, `tablet-1280x800-${mode}${name}.png`) });
        await cp.page.keyboard.press('Escape');
        await cp.page.waitForSelector('.sheet', { state: 'detached' });
      }
      await cp.ctx.close();
      cs.stop();
    }

    for (const [mode, sun] of [['', 'day'], ['night-', 'night']]) {
      await nowPlayingShots(browser, { width: 1280, height: 800 }, 'tablet-1280x800', mode, sun);
      await nowPlayingShots(browser, { width: 390, height: 844 }, 'phone-390x844', mode, sun);
      await audioShots(browser, { width: 1280, height: 800 }, 'tablet-1280x800', mode, sun);
      await audioShots(browser, { width: 390, height: 844 }, 'phone-390x844', mode, sun);
    }

    const fade = await open(browser, fadeSrv.url, { width: 1280, height: 800 });
    fadeSrv.toggleSun();
    await fade.page.waitForFunction(() => document.documentElement.dataset.mode === 'night');
    await fade.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await fade.page.evaluate(() => document.getAnimations().forEach((a) => a.pause()));
    const stops = [0, 200, 400, 600, 800, 1000];
    const frames = [];
    for (const t of stops) {
      await fade.page.evaluate((ms) => document.getAnimations().forEach((a) => { a.currentTime = ms; }), t);
      await fade.page.waitForTimeout(120);
      const f = path.join(OUT, `fade-${t}.png`);
      await fade.page.screenshot({ path: f });
      frames.push([t, f]);
    }
    await fade.ctx.close();
    const sctx = await browser.newContext({ viewport: { width: 1968, height: 840 } });
    const spage = await sctx.newPage();
    const b64 = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
    await spage.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(3,640px);gap:24px;padding:24px;font:600 15px sans-serif;color:#bbb">${frames.map(([t, f]) => `<div><img src="${b64(f)}" style="width:640px;height:400px;display:block"><div style="margin-top:6px">${t / 1000}s</div></div>`).join('')}</body>`);
    await spage.screenshot({ path: path.join(OUT, 'fade-strip.png') });
    await sctx.close();
    for (const [, f] of frames) fs.unlinkSync(f);

    if (FRAMES) {
      await compare(browser, path.join(FRAMES, 'F-applehome-tablet.png'), def, path.join(OUT, 'compare-default.png'));
      await compare(browser, path.join(FRAMES, 'F-applehome-tablet-sidebar.png'), side, path.join(OUT, 'compare-sidebar.png'));
    }
    console.log('wrote', fs.readdirSync(OUT).join(', '));
  } finally { await browser.close(); srv.stop(); nightSrv.stop(); fadeSrv.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
