'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices, openPill } = require('../test/helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-23/v2923';
const VIEW = { width: 1280, height: 800 };
const SPOT = 'media_player.family_room_bosley_spotify';

const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
const logos = {
  bal: dataUrl('/tmp/v2923-logos/bal.png', 'image/png'),
  hou: dataUrl('/tmp/v2923-logos/hou.png', 'image/png'),
  md: dataUrl('/tmp/v2923-logos/md.png', 'image/png'),
  psu: dataUrl('/tmp/v2923-logos/psu.png', 'image/png'),
};
const posters = {
  long: dataUrl('/tmp/v2923-logos/poster-long.jpg', 'image/jpeg'),
  short: dataUrl('/tmp/v2923-logos/poster-short.jpg', 'image/jpeg'),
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
    slot: 'game1', state: 'in', clock: 'Q3 6:12', downDistance: '1st & 10 at HOU 42',
    possession: '33', network: 'CBS', venue: 'NRG Stadium, Houston', lastPlay: 'Lamar Jackson pass complete to Zay Flowers for 18 yards',
    us: team('33', 'Ravens', '#29126f', logos.bal, { score: '21', timeouts: 2, record: '4-7', winProb: 0.62 }),
    opp: team('34', 'Texans', '#03202f', logos.hou, { score: '17', timeouts: 3, record: '6-5', winProb: 0.38 }),
  },
};
const fin = {
  ttl: 60000,
  game1: {
    slot: 'game1', state: 'post', clock: 'Final', network: 'CBS', venue: 'NRG Stadium, Houston',
    us: team('33', 'Ravens', '#29126f', logos.bal, { score: '28', record: '5-7', winner: true }),
    opp: team('34', 'Texans', '#03202f', logos.hou, { score: '24', record: '6-6', winner: false }),
  },
  game2: pre.game2,
};

const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stack({ mode = null, web = false, cards = pre } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  let fixtures = withLiveShape(fx);
  if (mode) fixtures = withSpotify(fixtures, mode, { search: true, devices: SPOTIFY_DEVICES });
  const mock = await startMockHa({
    simulate: false, fixtures, cameras: {
      ...cameras,
      'camera.front_door_clear': { types: [], still: 'real' },
      'camera.driveway_clear': { types: [], still: 'real' },
      'camera.front_door_fluent': { types: [], still: 'real' },
      'camera.driveway_fluent': { types: [], still: 'real' },
    },
  });
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const port = await freePort();
  const gamesHold = { current: cards };
  const games = {
    async cards() { return gamesHold.current; },
    async teams() { return { nfl: [], cfb: [] }; },
  };
  const opts = {
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games,
  };
  let sp = null;
  if (web) {
    sp = await startMockSpotify();
    webDevices(sp, mock, { plays: true });
    const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shot-')), 'spotify.json');
    fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
    opts.spotifyWeb = { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl };
  }
  const app = createApp(opts);
  app.start();
  await app.listen(port, '127.0.0.1');
  return {
    mock, app, sp, gamesHold, url: `http://127.0.0.1:${port}`,
    async close() { await app.close(); await mock.close(); if (sp) await sp.close(); },
  };
}

async function openPage(browser, url, { path: p = '/' } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(url.replace(/\/?$/, p));
  await page.waitForFunction(() => document.fonts && document.fonts.status === 'loaded').catch(() => {});
  await sleep(200);
  return { ctx, page };
}

async function shot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'png' });
  console.log('wrote', file, fs.statSync(file).size);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

  // Home + game cards + now available + live overlay
  const homeStack = await stack({ cards: pre });
  try {
    const { ctx, page } = await openPage(browser, homeStack.url);
    await page.waitForFunction(() => document.querySelector('.tp-deg') && document.querySelector('.tp-deg').textContent === '74°' && document.querySelector('.tp-name') && document.querySelector('.tp-name').textContent === 'Main Floor');
    await sleep(300);
    await shot(page, 'home.png');

    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc { transition: none !important; }' });
    await page.waitForFunction(() => window.__shForecast && window.__shGames);

    const showCard = async (name, file) => {
      await page.evaluate((n) => window.__shForecast.show(n), name);
      await page.waitForFunction((n) => {
        const e = document.querySelector(n === 'avail' ? '#wxAvail' : '#wx' + n[0].toUpperCase() + n.slice(1));
        const tp = document.querySelector('.tp');
        return e && e.classList.contains('on') && (!tp || tp.classList.contains('off') || getComputedStyle(tp).opacity === '0');
      }, name);
      await sleep(200);
      await shot(page, file);
    };

    await showCard('game1', 'pregame-ravens.png');
    await showCard('game2', 'pregame-terps.png');

    await page.evaluate((g) => window.__shGames.showOverlay(g), live.game1);
    await page.waitForFunction(() => { const n = document.getElementById('glo'); return n && !n.hidden; });
    await sleep(200);
    await shot(page, 'live-takeover.png');
    await page.evaluate(() => window.__shGames.hide());
    await page.waitForFunction(() => { const n = document.getElementById('glo'); return !n || n.hidden; });

    await page.evaluate((m) => window.__shAvail.show(m), {
      title: 'Everything Everywhere All at Once',
      year: 2022,
      art: posters.long,
      runtime: 139,
      genres: ['Action', 'Comedy'],
    });
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => document.body.classList.contains('avail-full') && getComputedStyle(document.querySelector('.clk')).opacity === '0');
    await sleep(200);
    await shot(page, 'now-available.png');

    await page.evaluate((m) => window.__shAvail.show(m), {
      title: 'Dune',
      year: 2021,
      art: posters.short,
      runtime: 155,
      genres: ['Sci-Fi'],
    });
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => document.body.classList.contains('avail-full'));
    await sleep(200);
    await shot(page, 'now-available-short.png');
    await ctx.close();
  } finally { await homeStack.close(); }

  const finalStack = await stack({ cards: fin });
  try {
    const { ctx, page } = await openPage(browser, finalStack.url);
    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc { transition: none !important; }' });
    await page.waitForFunction(() => window.__shForecast && window.__shGames);
    await page.evaluate(() => window.__shForecast.show('game1'));
    await page.waitForFunction(() => {
      const e = document.querySelector('#wxGame1');
      const tp = document.querySelector('.tp');
      return e && e.classList.contains('on') && e.textContent.includes('Final') && (!tp || tp.classList.contains('off'));
    });
    await sleep(200);
    await shot(page, 'final.png');
    await ctx.close();
  } finally { await finalStack.close(); }

  // Settings
  const setStack = await stack({ cards: pre });
  try {
    const { ctx, page } = await openPage(browser, setStack.url, { path: '/settings' });
    await page.waitForSelector('[data-nav="idle"]');
    await page.click('[data-nav="idle"]');
    await page.waitForSelector('[data-idle-live]');
    await sleep(250);
    await shot(page, 'settings.png');
    await ctx.close();
  } finally { await setStack.close(); }

  // Music playing / paused
  const playStack = await stack({ mode: 'playing', web: true, cards: pre });
  try {
    const { ctx, page } = await openPage(browser, playStack.url);
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return n && !n.hidden && n.classList.contains('in'); }, null, { timeout: 8000 });
    await page.waitForFunction(() => { const r = document.querySelector('[data-npo-rooms]'); return r && r.classList.contains('live') && r.textContent.trim().length > 0; });
    await sleep(400);
    await shot(page, 'music-playing.png');

    playStack.mock.setState(SPOT, { state: 'paused' });
    await page.waitForFunction(() => { const r = document.querySelector('[data-npo-rooms]'); return r && !r.classList.contains('live'); });
    await sleep(300);
    await shot(page, 'music-paused.png');

    // Close overlay, open Music, search, open album
    await page.click('[data-npo-close]');
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return !n || n.hidden; });
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio');
    await page.waitForSelector('[data-search]');
    // let web connect settle
    await sleep(600);
    await page.fill('[data-search]', 'midnight');
    await page.waitForSelector('.au-res:not([hidden]) [data-item][data-kind="album"], .au-res:not([hidden]) .top-main, .au-res:not([hidden]) [data-item]', { timeout: 8000 });
    await sleep(400);
    const album = await page.$('.au-res [data-item][data-kind="album"]');
    if (album) {
      await album.click();
      await page.waitForSelector('[data-dt-head]:not([hidden])');
      await page.waitForSelector('[data-back]:not([hidden])');
      await sleep(500);
    } else {
      console.warn('no album tile; capturing search results');
    }
    await shot(page, 'music-search.png');
    await ctx.close();
  } finally { await playStack.close(); }

  await browser.close();
  console.log('done', fs.readdirSync(OUT));
})().catch((err) => { console.error(err); process.exit(1); });
