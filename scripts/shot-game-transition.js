'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const CHROME = process.env.CHROME_PATH || (fs.existsSync('/usr/local/bin/google-chrome')
  ? '/usr/local/bin/google-chrome'
  : '/usr/bin/google-chrome');
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-24/game-card';
const TAG = process.env.SHOT_TAG || 'after';
const VIEW = { width: 1280, height: 800 };
const logoDir = fs.existsSync('/tmp/v2923-logos/bal.png') ? '/tmp/v2923-logos' : '/workspace/design/smarthome/2026-11-24/assets';
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;

const pre = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'pre', prep: 'at', day: 'Sunday', far: false,
    time: '1:00 PM ET', date: 'Sunday, November 29',
    venue: 'NRG Stadium, Houston', network: 'CBS', odds: 'BAL -3.5', overunder: '44.5',
    us: { id: '33', name: 'Ravens', color: '#29126f', logo: dataUrl(`${logoDir}/bal.png`, 'image/png'), record: '4-7', subrecord: '0-2 North' },
    opp: { id: '34', name: 'Texans', color: '#03202f', logo: dataUrl(`${logoDir}/hou.png`, 'image/png'), record: '6-5', subrecord: '3-1 Div' },
  },
};

const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const fixtures = withLiveShape(fx);
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const port = await freePort();
  const games = { async cards() { return pre; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

function measure() {
  const wrap = document.getElementById('wxGame1');
  const card = wrap && wrap.querySelector('.gc');
  const wr = wrap.getBoundingClientRect();
  const cr = card ? card.getBoundingClientRect() : { width: 0, height: 0 };
  const cs = wrap ? getComputedStyle(wrap) : {};
  const cc = card ? getComputedStyle(card) : {};
  return {
    wrapW: +wr.width.toFixed(1), wrapH: +wr.height.toFixed(1), wrapY: +wr.y.toFixed(1),
    cardW: +cr.width.toFixed(1), cardH: +cr.height.toFixed(1),
    opacity: wrap ? +parseFloat(cs.opacity).toFixed(3) : 0,
    radius: cc.borderRadius || '',
    spot: document.body.classList.contains('game-spot'),
  };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(s.url + '/');
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.evaluate(() => window.__shForecast.show('game1'));
    await page.waitForFunction(() => document.body.classList.contains('game-spot') && document.querySelector('#wxGame1.on .gc'));
    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxGame1');
      return wrap && parseFloat(getComputedStyle(wrap).opacity) > 0.99;
    });
    const open = await page.evaluate(measure);
    console.log(`${TAG} open`, JSON.stringify(open));
    await page.screenshot({ path: path.join(OUT, `v2948-${TAG}-0-game.png`), type: 'png' });

    await page.evaluate(() => window.__shForecast.show('temp'));
    await sleep(80);
    const mid1 = await page.evaluate(measure);
    console.log(`${TAG} mid80`, JSON.stringify(mid1));
    await page.screenshot({ path: path.join(OUT, `v2948-${TAG}-1-mid-80ms.png`), type: 'png' });

    await sleep(140);
    const mid2 = await page.evaluate(measure);
    console.log(`${TAG} mid220`, JSON.stringify(mid2));
    await page.screenshot({ path: path.join(OUT, `v2948-${TAG}-2-mid-220ms.png`), type: 'png' });

    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxGame1');
      return wrap && wrap.classList.contains('off') && parseFloat(getComputedStyle(wrap).opacity) < 0.02;
    });
    const done = await page.evaluate(measure);
    console.log(`${TAG} home`, JSON.stringify(done));
    await page.screenshot({ path: path.join(OUT, `v2948-${TAG}-3-home.png`), type: 'png' });
    await ctx.close();
  } finally { await s.close(); }
  await browser.close();
  console.log('wrote', fs.readdirSync(OUT).filter((n) => n.startsWith(`v2948-${TAG}-`)));
})().catch((err) => { console.error(err); process.exit(1); });
