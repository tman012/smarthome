'use strict';
// v2.9.164 on the Fire tablet (853×533 @1.5x): Music artwork and layout.
//  - Artwork comes from Spotify's CDN through /api/spotify/thumb/<key> and must load even while the Home Assistant Spotify
//    entity is "unavailable" (the live cause of note-only cards). Real <img>s: complete && naturalWidth > 0.
//  - Music inside the control-panel shell: zero page horizontal overflow, sidebar pinned at left:0, rails still scroll sideways.
//  - No test ever reaches api.spotify.com or Spotify's CDN: the Web API is the local mock and CDN fetches are stubbed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices } = require('./helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');
const { SCOPES } = require('../lib/spotify-web');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SPOT = 'media_player.family_room_bosley_spotify';
const JPEG = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'media', 'music.jpg'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ unavailable = true } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES }) });
  const sp = await startMockSpotify();
  sp.behave.cdnArt = true;
  sp.behave.scope = SCOPES.join(' ');
  webDevices(sp, mock, {});
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v29164-'));
  const tokenFile = path.join(dir, 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope: SCOPES.join(' ') }), { mode: 0o600 });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir: dir, log: { log() {}, warn() {}, error() {} },
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  if (unavailable) {
    for (let i = 0; i < 150 && !app.ha.states.get(SPOT); i++) await sleep(30);
    mock.setState(SPOT, { state: 'unavailable' });
    for (let i = 0; i < 150 && app.ha.states.get(SPOT).state !== 'unavailable'; i++) await sleep(30);
  }
  // Spotify's CDN is never reached: its hosts are answered here, and every request is counted.
  const real = globalThis.fetch;
  const cdn = [];
  globalThis.fetch = async (url, opts) => {
    let u; try { u = new URL(String(url)); } catch { return real(url, opts); }
    if (!/(^|\.)scdn\.co$|spotifycdn\.com$/.test(u.hostname)) return real(url, opts);
    cdn.push(String(url));
    return new Response(JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
  };
  return { mock, sp, app, cdn, dir, url: `http://127.0.0.1:${port}`, async close() { globalThis.fetch = real; await app.close(); await mock.close(); await sp.close(); } };
}

async function openMusic(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  await sleep(200);
  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mcard[data-hub="music"]');
  await page.click('.cp-mcard[data-hub="music"]');
  await page.waitForSelector('.sheet.audio [data-item]');
  await sleep(900);
  return { ctx, page, errors };
}

const geometry = () => {
  const side = document.querySelector('.cp-side');
  const sr = side ? side.getBoundingClientRect() : null;
  const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > window.innerWidth + 1 && !e.closest('.ly-rail .rows, [data-rail], .rows'); }).slice(0, 6).map((e) => `${e.tagName}.${String(e.className).slice(0, 30)}@${Math.round(e.getBoundingClientRect().right)}`);
  return {
    innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
    scrollLeft: document.documentElement.scrollLeft || document.body.scrollLeft || 0,
    side: sr ? { left: sr.left, right: sr.right, width: sr.width, top: sr.top, bottom: sr.bottom } : null, innerHeight: window.innerHeight, wide,
  };
};

test('Music artwork renders real images from the thumb proxy while the HA Spotify entity is unavailable', { skip }, async () => {
  const s = await stack();
  try {
    assert.equal(s.app.ha.states.get(SPOT).state, 'unavailable');
    const { ctx, page, errors } = await openMusic(s);
    const imgs = await page.evaluate(() => [...document.querySelectorAll('.sheet.audio [data-item] img')].map((i) => ({ src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0, vis: i.getClientRects().length > 0 })));
    assert.ok(imgs.length >= 6, `artwork <img> count ${imgs.length}`);
    assert.ok(imgs.every((i) => i.src.startsWith('/api/spotify/thumb/')), 'artwork is served same-origin through the proxy');
    assert.deepEqual(imgs.filter((i) => !i.ok), [], 'every artwork image decoded');
    const notes = await page.evaluate(() => document.querySelectorAll('.sheet.audio .ar.ph').length);
    assert.equal(notes, 0, 'no card is left on the note placeholder');
    // the endpoint itself: CDN art, image bytes, same origin, long private cache
    const r = await page.evaluate(async (src) => { const x = await fetch(src); const b = await x.arrayBuffer(); return { status: x.status, type: x.headers.get('content-type'), len: b.byteLength, cc: x.headers.get('cache-control') }; }, imgs[0].src);
    assert.equal(r.status, 200);
    assert.match(r.type, /^image\/jpeg/);
    assert.ok(r.len > 1000);
    assert.match(r.cc, /^private/);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the thumb proxy keeps CDN art on disk: repeat loads never refetch', { skip }, async () => {
  const s = await stack();
  try {
    const get = async (p) => { const r = await fetch(s.url + p); const b = Buffer.from(await r.arrayBuffer()); return { status: r.status, type: r.headers.get('content-type'), len: b.length }; };
    const lib = await (await fetch(s.url + '/api/spotify/library/playlists')).json();
    assert.ok(lib.items.length >= 3);
    for (const it of lib.items) assert.equal((await get(it.thumb)).status, 200, it.title);
    const first = s.cdn.length;
    assert.ok(first >= 1 && first <= lib.items.length);
    for (const it of lib.items) assert.equal((await get(it.thumb)).status, 200);
    assert.equal(s.cdn.length, first, 'second round came from the disk cache');
    assert.ok(fs.readdirSync(path.join(s.dir, 'spotify-art')).length >= 1, 'art cached on disk');
    assert.equal((await get('/api/spotify/thumb/000000000000')).status, 404);
    assert.equal(fs.existsSync(path.join(s.dir, 'spotify-art')) && fs.readdirSync(path.join(s.dir, 'spotify-art')).some((f) => f.includes('..')), false);
  } finally { await s.close(); }
});

test('Music at 853×533 inside the shell: zero horizontal page overflow, sidebar pinned, rails still scroll sideways', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openMusic(s);
    const g = await page.evaluate(geometry);
    assert.ok(g.scrollWidth <= g.innerWidth, `page overflows: scrollWidth ${g.scrollWidth} > ${g.innerWidth}; wide: ${g.wide.join(' | ')}`);
    assert.ok(g.side && g.side.left === 0 && g.side.width > 120 && g.side.right <= g.innerWidth, `sidebar ${JSON.stringify(g.side)}`);
    assert.equal(g.scrollLeft, 0);
    assert.ok(g.side.top <= 1 && g.side.bottom >= g.innerHeight - 2, 'sidebar spans the full height');
    // nothing in the shell can be panned sideways, by script, focus or drag: the sidebar stays put
    const pan = await page.evaluate(() => {
      window.scrollTo(300, 0); document.documentElement.scrollLeft = 300; document.body.scrollLeft = 300;
      for (const q of ['.cp-root', '.scrim.page', '.sheet.audio', '.au-main']) { const e = document.querySelector(q); if (e) e.scrollLeft = 80; }
      const inp = document.querySelector('.sheet.audio input'); if (inp) inp.focus();
      const cards = [...document.querySelectorAll('.sheet.audio [data-item]')]; const last = cards[cards.length - 1];
      if (last) last.scrollIntoView({ inline: 'end', block: 'nearest' });
      return { x: window.scrollX, root: document.querySelector('.cp-root').scrollLeft, scrim: document.querySelector('.scrim.page').scrollLeft, sheet: document.querySelector('.sheet.audio').scrollLeft, main: document.querySelector('.au-main').scrollLeft, side: document.querySelector('.cp-side').getBoundingClientRect().left };
    });
    assert.deepEqual(pan, { x: 0, root: 0, scrim: 0, sheet: 0, main: 0, side: 0 }, 'the shell cannot be panned');
    // horizontal carousel scrolling still works
    const rail = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.sheet.audio .rows')].filter((r) => r.scrollWidth > r.clientWidth + 8 && r.querySelectorAll('[data-item]').length > 3);
      if (!rows.length) return null;
      const r = rows[0]; r.scrollLeft = 0; r.scrollLeft = 200;
      return { sw: r.scrollWidth, cw: r.clientWidth, sl: r.scrollLeft, over: getComputedStyle(r).overflowX };
    });
    assert.ok(rail, 'a rail scrolls sideways');
    assert.ok(rail.sl > 0, `rail scrollLeft ${rail.sl}`);
    const g2 = await page.evaluate(geometry);
    assert.ok(g2.scrollWidth <= g2.innerWidth && g2.scrollLeft === 0 && g2.side.left === 0, 'scrolling a rail does not pan the page');
    console.log('MUSIC853', JSON.stringify({ g, rail }));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
