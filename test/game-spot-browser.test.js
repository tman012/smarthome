'use strict';
// v2.9.26: when a Game Day card is showing, Home clock, date and outdoor weather
// fade out with the existing crossfade; the card keeps its current size.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const TABLET = { width: 1280, height: 800 };
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

const pre = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'pre', prep: 'at', day: 'Sunday', far: false,
    time: '1:00 PM ET', date: 'Sunday, November 29',
    venue: 'NRG Stadium, Houston', network: 'CBS', odds: 'BAL -3.5', overunder: '44.5',
    us: { id: '33', name: 'Ravens', color: '#29126f', logo: dataUrl('/tmp/v2923-logos/bal.png', 'image/png'), record: '4-7', subrecord: '0-2 North' },
    opp: { id: '34', name: 'Texans', color: '#03202f', logo: dataUrl('/tmp/v2923-logos/hou.png', 'image/png'), record: '6-5', subrecord: '3-1 Div' },
  },
};

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const games = { async cards() { return pre; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

test('a Game Day card fades out Home text and keeps its size; a non-game card brings the text back', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(s.url + '/');
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    const home = await page.evaluate(() => {
      const op = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).opacity);
      return { clk: op('.clk'), date: op('.dte'), menu: op('.hc'), tp: op('.tp'), spot: document.body.classList.contains('game-spot'), full: document.body.classList.contains('game-full') };
    });
    assert.ok(home.clk > 0.9 && home.date > 0.9, 'clock and date start visible');
    assert.ok(home.menu > 0.9, 'the menu stays');
    assert.equal(home.spot, false);
    assert.equal(home.full, false);

    await page.evaluate(() => window.__shForecast.show('game1'));
    await page.waitForFunction(() => {
      const e = document.querySelector('#wxGame1');
      const clk = document.querySelector('.clk');
      return e && e.classList.contains('on') && document.body.classList.contains('game-spot') && clk && getComputedStyle(clk).opacity === '0';
    });
    const game = await page.evaluate(() => {
      const op = (sel) => { const e = document.querySelector(sel); return { opacity: parseFloat(getComputedStyle(e).opacity), pe: getComputedStyle(e).pointerEvents }; };
      const card = document.querySelector('#wxGame1 .gc').getBoundingClientRect();
      const wrap = document.querySelector('#wxGame1').getBoundingClientRect();
      return {
        clk: op('.clk'), date: op('.dte'), menu: op('.hc'), tp: op('.tp'),
        spot: document.body.classList.contains('game-spot'),
        full: document.body.classList.contains('game-full'),
        avail: document.body.classList.contains('avail-full'),
        card: { w: card.width, h: card.height, cx: card.x + card.width / 2, cy: card.y + card.height / 2, y: card.y, b: card.bottom },
        wrap: { w: wrap.width, h: wrap.height, y: wrap.y },
      };
    });
    assert.equal(game.spot, true);
    assert.equal(game.full, false, 'the live takeover class is not used');
    assert.equal(game.clk.opacity, 0);
    assert.equal(game.date.opacity, 0);
    assert.equal(game.clk.pe, 'none');
    assert.equal(game.date.pe, 'none');
    assert.equal(game.tp.opacity, 0, 'the indoor temperature has faded');
    assert.ok(game.wrap.w >= 1279 && game.wrap.h >= 799 && game.wrap.y <= 0.5, `the card is full screen (${JSON.stringify(game.wrap)})`);
    assert.ok(game.card.w >= 1279 && game.card.h >= 799, `the game card fills the panel (${JSON.stringify(game.card)})`);
    assert.ok(Math.abs(game.card.cx - 640) <= 2, `the card stays horizontally centered (${game.card.cx})`);
    const type = await page.evaluate(() => {
      const cs = (s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize);
      return { name: cs('.gc-name'), day: cs('.gc-day'), kick: cs('.gc-kick'), rec: cs('.gc-rec') };
    });
    assert.ok(Math.abs(type.name - 49.2) <= 1, `names scale with the card (${type.name})`);
    assert.ok(Math.abs(type.day - 54.12) <= 1, `the weekday scales (${type.day})`);
    assert.ok(Math.abs(type.kick - 36.9) <= 1, `kickoff scales (${type.kick})`);
    assert.ok(Math.abs(type.rec - 44.28) <= 1, `records scale (${type.rec})`);

    await page.mouse.click(640, 400);
    await page.waitForSelector('.sheet.menu');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });

    await page.evaluate(() => window.__shForecast.show('temp'));
    await page.waitForFunction(() => !document.body.classList.contains('game-spot') && document.querySelector('.tp').classList.contains('on') && parseFloat(getComputedStyle(document.querySelector('.clk')).opacity) > 0.9);
    const back = await page.evaluate(() => {
      const op = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).opacity);
      return { clk: op('.clk'), date: op('.dte'), menu: op('.hc'), spot: document.body.classList.contains('game-spot') };
    });
    assert.equal(back.spot, false);
    assert.ok(back.clk > 0.9 && back.date > 0.9, 'clock and date return with a non-game card');
    const btn = await page.evaluate(() => getComputedStyle(document.getElementById('homeBtn')).display);
    assert.equal(btn, 'none', 'the menu button stays off Home');
    await page.mouse.click(80, 400);
    await page.waitForSelector('.sheet.menu');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
