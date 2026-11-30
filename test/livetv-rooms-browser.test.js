'use strict';
// v2.9.124: Live TV's Watch on TV opens the shared room picker (roompick.js): the channel's logo, "Watch on TV" and the
// channel, then one button per room (cream icon square, name, arrow). Centered; a tap outside closes it and sends nothing.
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

test('Watch on TV: the shared room picker with the channel, one button per room, closed by a tap outside', { skip }, async () => {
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
    await page.waitForSelector('.sheet.livetv .tv-lay .fx-pick .fx-room');
    await page.waitForTimeout(200);
    const info = await page.$eval('.sheet.livetv .tv-lay .fx-pick', (el) => {
      const r = el.getBoundingClientRect(); const lay = el.closest('.tv-lay').getBoundingClientRect();
      const row = el.querySelector('.fx-room'); const chip = row.querySelector('.fx-chip');
      return {
        action: el.querySelector('.fx-h').textContent, sub: el.querySelector('.fx-sub').textContent,
        logo: !!el.querySelector('.fx-poster.wide img'),
        rooms: [...el.querySelectorAll('.fx-room')].map((b) => [b.dataset.room, b.dataset.c, b.querySelector('b').textContent, !!b.querySelector('.fx-chip svg'), !!b.querySelector('.fx-chev')]),
        rowH: row.getBoundingClientRect().height, chipBg: getComputedStyle(chip).backgroundColor, rowText: row.textContent.trim(),
        dx: Math.abs(r.left + r.width / 2 - (lay.left + lay.width / 2)), dy: Math.abs(r.top + r.height / 2 - (lay.top + lay.height / 2)),
      };
    });
    assert.equal(info.action, 'Watch on TV');
    assert.equal(info.sub, 'ESPN');
    assert.ok(info.logo, 'the channel logo sits where the poster goes');
    assert.deepEqual(info.rooms, [['fam', CH.id, 'Family Room', true, true], ['mbr', CH.id, 'Master Bedroom', true, true]]);
    assert.equal(info.rowText, 'Family Room', 'no device or player subtext');
    assert.equal(info.rowH, 76);
    assert.match(info.chipBg, /rgba\(255, 248, 238/);
    assert.ok(info.dx <= 2 && info.dy <= 2, `centered ${JSON.stringify(info)}`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'livetv-rooms.png') });
    const before_ = posts.filter((p) => !p.startsWith('/prewarm')).length;
    await page.mouse.click(40, 780);
    await page.waitForFunction(() => !document.querySelector('.sheet.livetv .tv-lay'));
    assert.equal(posts.filter((p) => !p.startsWith('/prewarm')).length, before_, 'closing sends nothing');
    assert.deepEqual(errors.filter((m) => m !== 'luma'), [], 'no errors (Video Home without Luma rejects its own fetch)');
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
