'use strict';
// v2.9.47: fading a Game Day card back to Home keeps the card full-bleed; it does not shrink to the compact .wxp.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || (fs.existsSync('/usr/local/bin/google-chrome')
  ? '/usr/local/bin/google-chrome'
  : '/usr/bin/google-chrome');
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const TABLET = { width: 1280, height: 800 };
const logoDir = fs.existsSync('/tmp/v2923-logos/bal.png') ? '/tmp/v2923-logos' : '/workspace/design/smarthome/2026-11-24/assets';
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

const cards = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'pre', prep: 'at', day: 'Sunday', far: false,
    time: '1:00 PM ET', date: 'Sunday, November 29',
    venue: 'NRG Stadium, Houston', network: 'CBS', odds: 'BAL -3.5', overunder: '44.5',
    us: { id: '33', name: 'Ravens', color: '#29126f', logo: dataUrl(`${logoDir}/bal.png`, 'image/png'), record: '4-7', subrecord: '0-2 North' },
    opp: { id: '34', name: 'Texans', color: '#03202f', logo: dataUrl(`${logoDir}/hou.png`, 'image/png'), record: '6-5', subrecord: '3-1 Div' },
  },
};

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const games = { async cards() { return cards; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

function measure() {
  const wrap = document.getElementById('wxGame1');
  const card = wrap && wrap.querySelector('.gc');
  const wr = wrap.getBoundingClientRect();
  const cr = card ? card.getBoundingClientRect() : { width: 0, height: 0 };
  const cs = wrap ? getComputedStyle(wrap) : {};
  const cc = card ? getComputedStyle(card) : {};
  const tp = document.querySelector('.tp');
  return {
    wrapW: +wr.width.toFixed(1),
    wrapH: +wr.height.toFixed(1),
    wrapY: +wr.y.toFixed(1),
    cardW: +cr.width.toFixed(1),
    cardH: +cr.height.toFixed(1),
    opacity: wrap ? parseFloat(cs.opacity) : 0,
    radius: cc.borderRadius || '',
    g: (cc.getPropertyValue && cc.getPropertyValue('--g').trim()) || '',
    on: !!(wrap && wrap.classList.contains('on')),
    spot: document.body.classList.contains('game-spot'),
    tempOn: !!(tp && tp.classList.contains('on')),
  };
}

test('a Game Day card stays full-bleed while it fades back to Home', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(s.url + '/');
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.evaluate(() => window.__shForecast.show('game1'));
    await page.waitForFunction(() => document.body.classList.contains('game-spot') && document.querySelector('#wxGame1.on .gc'));
    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxGame1');
      return wrap && parseFloat(getComputedStyle(wrap).opacity) > 0.99;
    });
    const open = await page.evaluate(measure);
    assert.ok(open.wrapW >= 1279 && open.wrapH >= 799, `open wrap ${JSON.stringify(open)}`);
    assert.ok(open.cardW >= 1279 && open.cardH >= 799, `open card ${JSON.stringify(open)}`);
    assert.equal(open.radius, '0px');

    await page.evaluate(() => window.__shForecast.show('temp'));
    await page.waitForFunction(() => !document.body.classList.contains('game-spot') && document.querySelector('.tp').classList.contains('on'));
    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxGame1');
      const op = wrap ? parseFloat(getComputedStyle(wrap).opacity) : 0;
      return op > 0.2 && op < 0.9;
    });
    // Mid-fade: game-spot is already off, but the card must still fill the panel.
    const mid = await page.evaluate(measure);
    assert.equal(mid.spot, false);
    assert.equal(mid.tempOn, true);
    assert.ok(mid.opacity > 0.2 && mid.opacity < 0.9, `expected a mid-fade opacity, got ${mid.opacity}`);
    assert.ok(mid.wrapW >= 1279 && mid.wrapH >= 799, `mid wrap shrank ${JSON.stringify(mid)}`);
    assert.ok(mid.cardW >= 1279 && mid.cardH >= 799, `mid card shrank ${JSON.stringify(mid)}`);
    assert.ok(mid.wrapY <= 0.5, `mid wrap y ${mid.wrapY}`);
    assert.equal(mid.radius, '0px', `mid radius ${mid.radius}`);
    assert.ok(Math.abs(parseFloat(mid.g) - 1.23) < 0.01, `mid --g ${mid.g}`);

    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxGame1');
      return wrap && wrap.classList.contains('off') && parseFloat(getComputedStyle(wrap).opacity) === 0;
    });
    const done = await page.evaluate(measure);
    assert.ok(done.opacity < 0.02, `done opacity ${done.opacity}`);
    const home = await page.evaluate(() => {
      const op = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).opacity);
      return { clk: op('.clk'), date: op('.dte'), temp: op('.tp'), spot: document.body.classList.contains('game-spot') };
    });
    assert.equal(home.spot, false);
    assert.ok(home.clk > 0.9 && home.date > 0.9 && home.temp > 0.9);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
