'use strict';
const fs = require('fs');
const path = require('path');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const OUT = process.env.SHOT || '/workspace/design/smarthome/2026-11-24/ravens-logo.png';
const VIEW = { width: 1280, height: 800 };
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
const logos = {
  bal: dataUrl('/workspace/design/smarthome/2026-11-24/assets/bal.png', 'image/png'),
  hou: dataUrl('/workspace/design/smarthome/2026-11-24/assets/hou.png', 'image/png'),
};

const pre = {
  ttl: 600000,
  game1: {
    slot: 'game1', league: 'nfl', state: 'pre', prep: 'at', day: 'Sunday', far: false,
    time: '1:00 PM ET', date: 'Sunday, November 29',
    venue: 'NRG Stadium, Houston', network: 'CBS', odds: 'BAL -3.5', overunder: '44.5',
    us: { id: '33', name: 'Ravens', abbr: 'BAL', color: '#29126f', logo: logos.bal, record: '4-7', subrecord: '0-2 North' },
    opp: { id: '34', name: 'Texans', abbr: 'HOU', color: '#03202f', logo: logos.hou, record: '6-5', subrecord: '3-1 Div' },
  },
  game2: null,
};

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const games = { async cards() { return pre; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

(async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    await page.goto(s.url + '/');
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc, .na-art, .na-logo, .na, .scrim, .sheet { transition: none !important; }' });
    await page.evaluate(() => window.__shForecast.show('game1'));
    await page.waitForFunction(() => {
      const e = document.querySelector('#wxGame1');
      const logos = [...document.querySelectorAll('#wxGame1 img.gc-logo, #wxGame1 img.gc-bg')];
      return e && e.classList.contains('on') && document.body.classList.contains('game-spot')
        && logos.length >= 4 && logos.every((img) => img.complete && img.naturalWidth > 0);
    });
    const info = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('#wxGame1 img.gc-logo, #wxGame1 img.gc-bg')].map((img) => ({
        cls: img.className, w: img.naturalWidth, h: img.naturalHeight, ok: img.complete && img.naturalWidth > 0,
      }));
      const card = document.querySelector('#wxGame1 .gc').getBoundingClientRect();
      return { imgs, card: { w: +card.width.toFixed(1), h: +card.height.toFixed(1) } };
    });
    console.log(JSON.stringify(info));
    await page.screenshot({ path: OUT, type: 'png' });
    console.log('wrote', OUT, fs.statSync(OUT).size);
    await ctx.close();
  } finally {
    await s.close();
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
