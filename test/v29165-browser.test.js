'use strict';
// v2.9.165 on the Fire tablet (853×533 @1.5x): Music works with no help from Home Assistant's Spotify entity.
//  - With the entity "unavailable" or not in Home Assistant at all, and SmartHome's own Spotify sign-in ready, the Play buttons
//    (detail Play, track ⋯, row ⋯) are enabled, Play opens Play To, and a room starts through the Web API (devices, play) with the
//    room's Echo as the proof of playing: no Home Assistant Spotify service is called.
//  - The five transport buttons of the bottom bar sit inside the bar with a clear right margin; no page overflow.
// Nothing here reaches api.spotify.com or Spotify's CDN: the Web API is the local mock and CDN fetches are stubbed.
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
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const JPEG = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'media', 'music.jpg'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

// entity: 'unavailable' | 'missing' | 'alive'. nowPlaying: the kitchen Echo plays a song, so the bottom bar is up.
async function stack({ entity = 'unavailable', nowPlaying = false } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  let fixtures = withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES });
  if (entity === 'missing') fixtures = { ...fixtures, states: fixtures.states.filter((s) => s.entity_id !== SPOT), entities: (fixtures.entities || []).filter((x) => x.entity_id !== SPOT) };
  const mock = await startMockHa({ simulate: false, fixtures });
  const sp = await startMockSpotify();
  sp.behave.cdnArt = true;
  sp.behave.scope = SCOPES.join(' ');
  webDevices(sp, mock, { echo: true, entity: null });
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v29165-'));
  const tokenFile = path.join(dir, 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope: SCOPES.join(' ') }), { mode: 0o600 });
  const logs = [];
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir: dir,
    log: { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) },
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  for (let i = 0; i < 150 && !app.ha.states.get(KITCHEN); i++) await sleep(30);
  if (entity === 'unavailable') {
    for (let i = 0; i < 150 && !app.ha.states.get(SPOT); i++) await sleep(30);
    mock.setState(SPOT, { state: 'unavailable' });
    for (let i = 0; i < 150 && app.ha.states.get(SPOT).state !== 'unavailable'; i++) await sleep(30);
  }
  if (entity === 'missing') assert.equal(app.ha.states.get(SPOT), undefined, 'the Spotify entity is not in Home Assistant at all');
  if (nowPlaying) {
    mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Morning Run', media_artist: 'Copper Fields', media_duration: 200, media_position: 30, media_position_updated_at: new Date().toISOString(), volume_level: 0.4, supported_features: 5644 } });
    for (let i = 0; i < 150 && app.ha.states.get(KITCHEN).state !== 'playing'; i++) await sleep(30);
  }
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    let u; try { u = new URL(String(url)); } catch { return real(url, opts); }
    if (!/(^|\.)scdn\.co$|spotifycdn\.com$/.test(u.hostname)) return real(url, opts);
    return new Response(JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
  };
  return { mock, sp, app, logs, dir, url: `http://127.0.0.1:${port}`, async close() { globalThis.fetch = real; await app.close(); await mock.close(); await sp.close(); } };
}

async function openMusic(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  const audioPosts = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (40[49]|50[23])/.test(m.text())) errors.push(m.text()); });
  page.on('response', async (r) => { if (/\/api\/audio$/.test(r.url()) && r.request().method() === 'POST') audioPosts.push({ body: JSON.parse(r.request().postData() || '{}'), status: r.status(), json: await r.json().catch(() => null) }); });
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  await sleep(200);
  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mcard[data-hub="music"]');
  await page.click('.cp-mcard[data-hub="music"]');
  await page.waitForSelector('.sheet.audio [data-item]');
  await sleep(900);
  return { ctx, page, errors, audioPosts };
}

const openPlaylist = async (page) => {
  await page.locator('.sheet.audio .ly-rail [data-item]', { hasText: 'Morning Run' }).first().click();
  await page.waitForSelector('.sheet.audio [data-play-all]:not([hidden])');
  await page.waitForSelector('.sheet.audio [data-dt-body] .sr-main');
  await sleep(500);
};

const geometry = () => {
  const rect = (q) => { const e = document.querySelector(q); if (!e || e.hidden || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1) }; };
  const btns = ['[data-np-shuffle]', '[data-np-prev]', '[data-np-pp]', '[data-np-next]', '[data-np-repeat]'].map((q) => [q, rect(q)]);
  const sheet = document.querySelector('.sheet.audio');
  return {
    innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, scrollLeft: document.documentElement.scrollLeft || 0,
    bar: rect('.au-np'), in: rect('.np-in'), ctl: rect('.mn-ctl'), btns: Object.fromEntries(btns), sheet: rect('.sheet.audio'),
    barOverflow: (() => { const b = document.querySelector('.au-np'); return b ? b.scrollWidth - b.clientWidth : null; })(),
    cls: sheet ? sheet.className : '',
  };
};

for (const entity of ['unavailable', 'missing']) {
  test(`Play buttons are enabled and a room starts through the Web API while HA's Spotify entity is ${entity}`, { skip }, async () => {
    const s = await stack({ entity });
    try {
      const { ctx, page, errors, audioPosts } = await openMusic(s);
      assert.ok(await page.evaluate(() => fetch('/api/spotify/status').then((r) => r.json()).then((j) => j.connected === true && j.player === true)), 'status: connected and playback-ready');
      await openPlaylist(page);
      const st = await page.evaluate(() => ({
        playAll: document.querySelector('[data-play-all]').disabled,
        ptb: [...document.querySelectorAll('.sheet.audio .ptb')].map((b) => b.disabled),
        mb: [...document.querySelectorAll('.sheet.audio .mb')].filter((b) => b.getClientRects().length).map((b) => b.disabled),
        rows: [...document.querySelectorAll('.sheet.audio .sr-main')].filter((b) => b.getClientRects().length).map((b) => b.disabled),
      }));
      assert.equal(st.playAll, false, 'detail Play is enabled');
      assert.ok(st.ptb.length + st.mb.length + st.rows.length > 0, 'track rows are there');
      assert.ok(st.ptb.every((d) => d === false) && st.mb.every((d) => d === false) && st.rows.every((d) => d === false), `row buttons enabled: ${JSON.stringify(st)}`);
      s.sp.calls.length = 0;
      await page.click('[data-play-all]');
      await page.waitForSelector('[data-pt] [data-pt-room="kitchen"]');
      await page.click('[data-pt-room="kitchen"]');
      await page.waitForFunction(() => !document.querySelector('[data-pt]'), null, { timeout: 15000 });
      const post = audioPosts.find((p) => p.body.action === 'spotify_play');
      assert.ok(post, 'spotify_play was posted');
      assert.equal(post.body.room, 'kitchen');
      assert.equal(post.status, 200, JSON.stringify(post.json));
      assert.equal(post.json && post.json.ok, true);
      const put = s.sp.calls.find((c) => c.kind === 'play');
      assert.ok(put, `the Web API play PUT happened: ${JSON.stringify(s.sp.calls.map((c) => c.kind))}`);
      assert.equal(JSON.stringify(s.mock.calls).includes(SPOT), false, 'no Home Assistant call touched the Spotify entity');
      assert.equal(s.mock.calls.some((c) => c.service === 'update_entity'), false, 'no update_entity (it would make HA poll Spotify)');
      assert.equal(s.app.ha.states.get(KITCHEN).state, 'playing');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await s.close(); }
  });
}

test('bottom bar at 853×533: shuffle, previous, play/pause, next and repeat sit inside the bar with a clear right margin', { skip }, async () => {
  const s = await stack({ entity: 'unavailable' });
  try {
    const { ctx, page, errors } = await openMusic(s);
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Morning Run', media_artist: 'Copper Fields', media_duration: 200, media_position: 30, media_position_updated_at: new Date().toISOString(), volume_level: 0.4, supported_features: 5644 } });
    await sleep(600);
    await openPlaylist(page);
    await page.waitForFunction(() => { const r = document.querySelector('[data-np-repeat]'); return r && !r.hidden && r.getClientRects().length > 0; });
    await sleep(400);
    const g = await page.evaluate(geometry);
    console.log('BAR853', JSON.stringify(g));
    const names = ['[data-np-shuffle]', '[data-np-prev]', '[data-np-pp]', '[data-np-next]', '[data-np-repeat]'];
    for (const n of names) assert.ok(g.btns[n], `${n} is visible`);
    for (const n of names) {
      const b = g.btns[n];
      assert.ok(b.l >= g.bar.l + 8, `${n} left ${b.l} inside the bar (${g.bar.l})`);
      assert.ok(b.r <= g.bar.r - 24, `${n} right ${b.r} leaves 24px+ before the bar's right edge ${g.bar.r}`);
    }
    for (let i = 1; i < names.length; i++) assert.ok(g.btns[names[i]].l >= g.btns[names[i - 1]].r - 0.5, 'buttons do not overlap');
    assert.ok(g.bar.r <= g.innerWidth && g.bar.l >= 143, 'the bar sits in the pane');
    assert.ok(g.scrollWidth <= g.innerWidth && g.scrollLeft === 0, `page overflow ${g.scrollWidth} > ${g.innerWidth}`);
    assert.ok(g.barOverflow <= 0, `bar content overflows its box by ${g.barOverflow}px`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
