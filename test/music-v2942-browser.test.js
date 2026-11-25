'use strict';
// Music library editing and the batch artwork fade, in a real browser with a mocked Spotify that has the write scopes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices, openPill } = require('./helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');
const { SCOPES } = require('../lib/spotify-web');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TABLET = { width: 1280, height: 800 };
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ scope = SCOPES.join(' '), mode = 'paused' } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), mode, { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  sp.behave.scope = scope;
  webDevices(sp, mock, {});
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meb-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope }), { mode: 0o600 });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, sp, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio [data-item]', { timeout: 8000 });
  await page.waitForSelector('.sheet.audio .au-res.au-in', { timeout: 4000 }).catch(() => {});
  await sleep(350);
  return { ctx, page, errors };
}




test('v2.9.42: the player bar carries the full-screen player\'s round Shuffle, Previous, Play/Pause, Next and Repeat; they act without opening Now Playing; the song area still opens it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('[data-np] [data-np-pp]:not([hidden])');
    const g = await page.evaluate(() => {
      const r = (q) => { const e = document.querySelector(q); const b = e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), vis: e.getClientRects().length > 0 }; };
      const look = (q) => { const e = document.querySelector(q); const c = getComputedStyle(e); return [e.classList.contains('nb'), c.borderRadius, c.backgroundColor]; };
      return { sh: r('[data-np-shuffle]'), prev: r('[data-np-prev]'), pp: r('[data-np-pp]'), next: r('[data-np-next]'), rep: r('[data-np-repeat]'), open: r('[data-np-open]'), art: r('[data-np-art]'), bar: r('[data-np]'), look: ['[data-np-prev]', '[data-np-next]'].map(look), lead: look('[data-np-pp]') };
    });
    for (const k of ['sh', 'prev', 'pp', 'next', 'rep']) assert.ok(g[k].vis && g[k].w === g[k].h && g[k].h >= 48, `${k} ${JSON.stringify(g[k])}`);
    assert.ok(g.pp.w > g.prev.w && g.prev.w > g.sh.w && g.prev.w >= 56 && g.pp.w <= 80, JSON.stringify(g));
    assert.ok(g.sh.x < g.prev.x && g.prev.x < g.pp.x && g.pp.x < g.next.x && g.next.x < g.rep.x, 'Shuffle, Previous, Play/Pause, Next, Repeat');
    assert.ok(g.rep.x + g.rep.w <= 1280 - 20, 'inside the bar on the right');
    for (const l of [...g.look, g.lead]) assert.ok(l[0] && l[1] === '50%', JSON.stringify(l));
    assert.ok(g.open.x + g.open.w <= g.sh.x, 'the song area stays left of the buttons');
    assert.ok(g.bar.h >= 100 && g.bar.h <= 116, `bar ${g.bar.h}`);
    const before = s.mock.calls.length;
    const tapCenter = async (q) => { const b = await page.$eval(q, (e) => e.getBoundingClientRect().toJSON()); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
    await tapCenter('[data-np-pp]');
    await sleep(800);
    assert.equal(await page.$('#npo.in'), null, 'Play/Pause does not open Now Playing');
    await tapCenter('[data-np-prev]');
    await sleep(800);
    assert.equal(await page.$('#npo.in'), null, 'Previous does not open Now Playing');
    await tapCenter('[data-np-next]');
    await sleep(800);
    assert.equal(await page.$('#npo.in'), null, 'Next does not open Now Playing');
    const svc = s.mock.calls.slice(before).map((c) => c.service);
    assert.ok(svc.some((x) => /^media_(play|pause|play_pause)$/.test(x)), JSON.stringify(svc));
    assert.ok(svc.includes('media_previous_track') || svc.includes('media_seek'), JSON.stringify(svc));
    assert.ok(svc.includes('media_next_track'), JSON.stringify(svc));
    assert.equal(s.sp.behave.plays.length, 0, 'no Web API playback');
    const gap = await page.$eval('[data-np-prev]', (e) => { const b = e.getBoundingClientRect(); return { x: b.right + 5, y: b.y + b.height / 2 }; });
    await page.mouse.click(gap.x, gap.y);
    await sleep(500);
    assert.equal(await page.$('#npo.in'), null, 'a tap between the circles does nothing');
    await tapCenter('[data-np-open]');
    await page.waitForSelector('#npo.in', { timeout: 4000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
