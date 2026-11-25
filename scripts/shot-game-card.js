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
const VIEW = { width: 1280, height: 800 };
const logoDir = fs.existsSync('/tmp/v2923-logos/bal.png') ? '/tmp/v2923-logos' : '/workspace/design/smarthome/2026-11-24/assets';
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
const logos = {
  bal: dataUrl(`${logoDir}/bal.png`, 'image/png'),
  hou: dataUrl(`${logoDir}/hou.png`, 'image/png'),
  md: dataUrl(`${logoDir}/md.png`, 'image/png'),
  psu: dataUrl(`${logoDir}/psu.png`, 'image/png'),
};

const team = (id, name, color, logo, extra = {}) => ({ id, name, color, logo, ...extra });
const pre = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'pre', prep: 'at', day: 'Sunday', far: false,
    time: '1:00 PM ET', date: 'Sunday, November 29',
    venue: 'NRG Stadium, Houston', network: 'CBS', odds: 'BAL -3.5', overunder: '44.5',
    us: team('33', 'Ravens', '#29126f', logos.bal, { record: '4-7', subrecord: '0-2 North' }),
    opp: team('34', 'Texans', '#03202f', logos.hou, { record: '6-5', subrecord: '3-1 Div' }),
  },
  game2: {
    slot: 'game2', state: 'pre', prep: 'vs', day: 'Saturday', far: false,
    time: '3:30 PM ET', date: 'Saturday, November 28',
    venue: 'SECU Stadium, College Park', network: 'FS1', odds: 'PSU -17.5', overunder: '51.5',
    us: team('120', 'Terps', '#ce1126', logos.md, { record: '4-7', subrecord: '2-6 Big Ten', rank: 24 }),
    opp: team('213', 'Penn State', '#002d62', logos.psu, { record: '6-5', subrecord: '3-5 Big Ten', rank: 4 }),
  },
};
const live = {
  ttl: 8000,
  game1: {
    slot: 'game1', state: 'in', prep: 'at', clock: 'Q3 6:12', downDistance: '1st & 10 at HOU 42',
    possession: '33', network: 'CBS', venue: 'NRG Stadium, Houston', lastPlay: 'Lamar Jackson pass complete to Zay Flowers for 18 yards',
    us: team('33', 'Ravens', '#29126f', logos.bal, { score: '21', timeouts: 2, record: '4-7', winProb: 0.62 }),
    opp: team('34', 'Texans', '#03202f', logos.hou, { score: '17', timeouts: 3, record: '6-5', winProb: 0.38 }),
  },
  game2: {
    slot: 'game2', state: 'in', prep: 'vs', clock: 'Q2 3:41', downDistance: '2nd & 7 at MD 28',
    possession: '213', network: 'FS1', venue: 'SECU Stadium, College Park', lastPlay: 'Drew Allar pass complete for 12 yards',
    us: team('120', 'Terps', '#ce1126', logos.md, { score: '14', timeouts: 2, record: '4-7', rank: 24, winProb: 0.31 }),
    opp: team('213', 'Penn State', '#002d62', logos.psu, { score: '21', timeouts: 3, record: '6-5', rank: 4, winProb: 0.69 }),
  },
};

const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

async function stack({ cards = pre } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const fixtures = withLiveShape(fx);
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const port = await freePort();
  const games = { async cards() { return cards; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  await app.listen(port, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function openPage(browser, url) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(url.replace(/\/?$/, '/'));
  await page.waitForFunction(() => document.fonts && document.fonts.status === 'loaded').catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  return { ctx, page };
}

async function shot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'png' });
  console.log('wrote', file, fs.statSync(file).size);
}

async function showGame(page, name, file) {
  await page.evaluate((n) => window.__shForecast.show(n), name);
  await page.waitForFunction((n) => {
    const e = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1));
    return e && e.classList.contains('on') && document.body.classList.contains('game-spot') && getComputedStyle(document.querySelector('.clk')).opacity === '0';
  }, name);
  const m = await page.evaluate((n) => {
    const root = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1) + ' .gc');
    const mid = root.querySelector('.gc-mid');
    const teams = [...root.querySelectorAll('.gc-team')];
    const live = root.querySelector(':scope > .gc-live');
    const mb = mid.getBoundingClientRect();
    const left = teams[0].getBoundingClientRect();
    const right = teams[1].getBoundingClientRect();
    const cs = (s) => { const e = root.querySelector(s); return e ? { text: e.textContent.trim(), size: getComputedStyle(e).fontSize } : null; };
    return {
      left: (teams[0].querySelector('.gc-name') || {}).textContent.trim(),
      right: (teams[1].querySelector('.gc-name') || {}).textContent.trim(),
      midBetween: mb.left >= left.right - 2 && mb.right <= right.left + 2,
      midText: mid.textContent.replace(/\s+/g, ' ').trim(),
      prep: !!(root.querySelector('.gc-prep')),
      liveY: live && +live.getBoundingClientRect().y.toFixed(1),
      liveBottom: live && +live.getBoundingClientRect().bottom.toFixed(1),
      matchBottom: +root.querySelector('.gc-match').getBoundingClientRect().bottom.toFixed(1),
      day: cs('.gc-day'), kick: cs('.gc-kick'), where: cs('.gc-where'), tv: cs('.gc-tv'), down: cs('.gc-down'), clock: cs('.gc-clock'),
    };
  }, name);
  console.log(file, JSON.stringify(m));
  await shot(page, file);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

  const homeStack = await stack({ cards: pre });
  try {
    const { ctx, page } = await openPage(browser, homeStack.url);
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc, .na, .scrim, .sheet { transition: none !important; }' });
    await showGame(page, 'game1', 'v2946-pregame-ravens.png');
    await showGame(page, 'game2', 'v2946-pregame-terps.png');
    await ctx.close();
  } finally { await homeStack.close(); }

  const liveStack = await stack({ cards: live });
  try {
    const { ctx, page } = await openPage(browser, liveStack.url);
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc, .na, .scrim, .sheet, .glo { transition: none !important; }' });
    await showGame(page, 'game1', 'v2946-live-ravens.png');
    await showGame(page, 'game2', 'v2946-live-terps.png');
    await page.evaluate(() => window.__shGames.showLive('game1'));
    await page.waitForFunction(() => document.body.classList.contains('game-full') && document.querySelector('.glo') && !document.querySelector('.glo').hidden);
    const overlay = await page.evaluate(() => {
      const teams = [...document.querySelectorAll('.glo-team')];
      return {
        left: (teams[0] && teams[0].querySelector('.glo-name') || {}).textContent.trim(),
        right: (teams[1] && teams[1].querySelector('.glo-name') || {}).textContent.trim(),
        prep: !!document.querySelector('.gc-prep, .glo-prep'),
        clock: (document.querySelector('.glo-clock') || {}).textContent || '',
        tv: (document.querySelector('.glo-tv') || {}).textContent || '',
      };
    });
    console.log('v2946-live-takeover.png', JSON.stringify(overlay));
    await shot(page, 'v2946-live-takeover.png');
    await page.evaluate(() => window.__shGames.showLive('game2'));
    await page.waitForFunction(() => {
      const names = [...document.querySelectorAll('.glo-name')].map((e) => e.textContent.trim());
      return document.body.classList.contains('game-full') && names.includes('24 Terps') && names.includes('4 Penn State');
    });
    const overlay2 = await page.evaluate(() => {
      const teams = [...document.querySelectorAll('.glo-team')];
      return {
        left: (teams[0] && teams[0].querySelector('.glo-name') || {}).textContent.trim(),
        right: (teams[1] && teams[1].querySelector('.glo-name') || {}).textContent.trim(),
        prep: !!document.querySelector('.gc-prep, .glo-prep'),
      };
    });
    console.log('v2946-live-takeover-terps.png', JSON.stringify(overlay2));
    await shot(page, 'v2946-live-takeover-terps.png');
    await ctx.close();
  } finally { await liveStack.close(); }

  await browser.close();
  console.log('done', fs.readdirSync(OUT).filter((n) => n.startsWith('v2946-')));
})().catch((err) => { console.error(err); process.exit(1); });
