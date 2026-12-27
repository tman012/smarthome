'use strict';
// v2.9.229: Live TV's Watch on TV opens the Where do you want to watch? picker shared with Movies and Sports (room photos, the
// channel and its number); X closes it and sends nothing. v2.9.267: This Device comes first and plays the channel here.
// A fake Live TV backend and mock Home Assistant only. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const SHOTS = process.env.SHOT_DIR || '';

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { openHomeMenu } = require('./helpers');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8Dwn4EIwDiqkL4KAZvJAv+0Zg8XAAAAAElFTkSuQmCC', 'base64');
const CH = { id: 'abcdef0123', name: 'US: ESPN', num: 206, logo: '/logo/espn.png', group: 'Sports' };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('Watch on TV: the shared Where do you want to watch? picker with the channel, one photo card per room, closed by X', { skip }, async () => {
  const posts = [];
  const livetv = {
    async handle(req, res, p) {
      const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); return true; };
      if (req.method !== 'GET') { posts.push(p); return json({ ok: true }); }
      if (p.startsWith('/logo/')) { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return true; }
      if (p === '/groups') return json({ groups: [{ name: 'Sports', count: 1 }] });
      if (p === '/home') return json({});
      if (p === '/now') return json({ channels: [CH] });
      if (p === '/rooms') return json({ rooms: [{ id: 'fam', name: 'Family Room', device: 'SHIELD', player: 'TiviMate' }, { id: 'mbr', name: 'Master Bedroom', device: 'Fire TV' }] });
      if (p.startsWith('/play/')) return json({ channel: CH, now: null, next: null });
      return json({});
    },
  };
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', livetv, log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await page.waitForSelector('#homeBtn', { state: 'attached' });
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.click('.sheet.hub.video [data-hub="livetv"]');
    await page.waitForSelector(`.sheet.livetv .tv-row[data-c="${CH.id}"]`);
    await page.click(`.sheet.livetv .tv-row[data-c="${CH.id}"]`);
    await page.waitForSelector(`.sheet.livetv [data-act="tv"][data-c="${CH.id}"]`);
    await page.click(`.sheet.livetv [data-act="tv"][data-c="${CH.id}"]`);
    // v2.9.229: the same Where do you want to watch? picker as Movies and Sports, on the page above the sidebar; v2.9.267: This Device first
    await page.waitForSelector('body > .ltv-where .mv-room');
    await page.waitForTimeout(200);
    const info = await page.$eval('body > .ltv-where', (el) => ({
      h: el.querySelector('.mv-wh2').textContent, cap: el.querySelector('.mv-caps').textContent,
      rooms: [...el.querySelectorAll('.mv-room')].map((b) => [b.dataset.room || (b.hasAttribute('data-tablet') ? 'tablet' : ''), b.querySelector('b').textContent, !!b.querySelector('.mv-room-img')]), full: (() => { const r = el.getBoundingClientRect(); return r.left === 0 && r.top === 0 && r.width === innerWidth; })(),
    }));
    assert.equal(info.h, 'Where do you want to watch?');
    assert.equal(info.cap, 'ESPN · Ch 206');
    assert.deepEqual(info.rooms, [['tablet', 'This Device', true], ['fam', 'Family Room', true], ['mbr', 'Master Bedroom', true]]);
    assert.ok(info.full, 'covers the whole screen, sidebar included');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'livetv-rooms.png') });
    const before_ = posts.filter((p) => !p.startsWith('/prewarm')).length;
    await page.click('body > .ltv-where [data-close]');
    await page.waitForFunction(() => !document.querySelector('.ltv-where'));
    assert.equal(posts.filter((p) => !p.startsWith('/prewarm')).length, before_, 'closing sends nothing');
    // This Device: the picker closes and the channel plays here (the in-app player), no room is tuned
    await page.click(`.sheet.livetv [data-act="tv"][data-c="${CH.id}"]`);
    await page.click('body > .ltv-where [data-tablet]');
    await page.waitForFunction(() => !document.querySelector('.ltv-where') && document.querySelector('.sheet.livetv').classList.contains('tv-playing'));
    assert.ok(!posts.some((p) => p.includes('/watch')), 'This Device tunes no room');
    assert.deepEqual(errors.filter((m) => m !== 'luma'), [], 'no errors (Video Home without Luma rejects its own fetch)');
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
