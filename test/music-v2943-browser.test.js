'use strict';
// v2.9.43: the compact bar and the full-screen player keep Shuffle, Previous, Play/Pause, Next and Repeat
// when music is paused or stopped, not just Previous, Play and Next.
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

async function stack({ mode = 'paused' } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), mode, { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  const scope = SCOPES.join(' ');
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
  await page.waitForSelector('.sheet.audio', { timeout: 8000 });
  await page.waitForSelector('.sheet.audio .au-res.au-in', { timeout: 4000 }).catch(() => {});
  await sleep(350);
  return { ctx, page, errors };
}

async function barControls(page, prefix = 'np') {
  return page.evaluate((prefix) => {
    const r = (q) => { const e = document.querySelector(q); if (!e) return null; const b = e.getBoundingClientRect(); return { hidden: e.hidden, w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), vis: e.getClientRects().length > 0, m: e.dataset.m || null }; };
    return {
      bar: r('[data-np]'),
      idle: document.querySelector('[data-np]').classList.contains('idle'),
      title: document.querySelector('.mn-t').textContent,
      sh: r(`[data-${prefix}-shuffle]`),
      prev: r(`[data-${prefix}-prev]`),
      pp: r(`[data-${prefix}-pp]`),
      next: r(`[data-${prefix}-next]`),
      rep: r(`[data-${prefix}-repeat]`),
    };
  }, prefix);
}

function assertFull(g, label) {
  for (const k of ['sh', 'prev', 'pp', 'next', 'rep']) {
    assert.ok(g[k] && !g[k].hidden && g[k].vis && g[k].w === g[k].h && g[k].h >= 40, `${label} ${k} ${JSON.stringify(g[k])}`);
  }
  assert.ok(g.sh.x < g.prev.x && g.prev.x < g.pp.x && g.pp.x < g.next.x && g.next.x < g.rep.x, `${label} order`);
}

test('v2.9.43: the compact bar keeps the full set of round controls when paused and when stopped', { skip }, async () => {
  const paused = await stack({ mode: 'paused' });
  try {
    const { ctx, page, errors } = await open(paused);
    await page.waitForSelector('[data-np] [data-np-pp]:not([hidden])');
    const g = await barControls(page);
    assert.equal(g.idle, false);
    assert.equal(g.title, 'Midnight City');
    assert.equal(g.pp.m, 'play');
    assertFull(g, 'paused');
    assert.ok(g.bar.h >= 100 && g.bar.h <= 116, `paused bar ${g.bar.h}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await paused.close(); }

  const stopped = await stack({ mode: 'idle' });
  try {
    const { ctx, page, errors } = await open(stopped);
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Not Playing' && getComputedStyle(document.querySelector('[data-np]')).display !== 'none');
    const g = await barControls(page);
    assert.equal(g.idle, true);
    assert.equal(g.title, 'Not Playing');
    assert.equal(g.pp.m, 'play');
    assertFull(g, 'stopped');
    assert.ok(g.bar.vis, 'the stopped bar stays on screen');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await stopped.close(); }
});

test('v2.9.43: the full-screen player keeps the full set of round controls when paused', { skip }, async () => {
  const s = await stack({ mode: 'paused' });
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForSelector('[data-np-open]');
    const box = await page.$eval('[data-np-open]', (e) => e.getBoundingClientRect().toJSON());
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForSelector('#npo.in', { timeout: 4000 });
    const g = await page.evaluate(() => {
      const r = (q) => { const e = document.querySelector(q); const b = e.getBoundingClientRect(); return { hidden: e.hidden, w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), vis: e.getClientRects().length > 0, m: e.dataset.m || null }; };
      return { sh: r('[data-npo-shuffle]'), prev: r('[data-npo-prev]'), pp: r('[data-npo-pp]'), next: r('[data-npo-next]'), rep: r('[data-npo-repeat]') };
    });
    assert.equal(g.pp.m, 'play');
    for (const k of ['sh', 'prev', 'pp', 'next', 'rep']) {
      assert.ok(!g[k].hidden && g[k].vis && g[k].w === g[k].h && g[k].h >= 48, `large paused ${k} ${JSON.stringify(g[k])}`);
    }
    assert.ok(g.sh.x < g.prev.x && g.prev.x < g.pp.x && g.pp.x < g.next.x && g.next.x < g.rep.x, 'large paused order');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
