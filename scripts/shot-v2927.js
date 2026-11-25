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
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-23/v2927';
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
const movieLogo = dataUrl('/tmp/v2923-logos/eeaao-logo.png', 'image/png');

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
  const homeStack = await stack({ cards: pre });
  try {
    const { ctx, page } = await openPage(browser, homeStack.url);
    await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
    await page.addStyleTag({ content: '.tp, .wxp, .clk, .dte, .hc, .na-art, .na-logo, .na, .scrim, .sheet { transition: none !important; }' });

    await page.evaluate(({ art, logo }) => window.__shAvail.show({
      title: 'Everything Everywhere All at Once',
      year: 2022,
      art,
      logo,
      runtime: 139,
      genres: ['Action', 'Comedy'],
    }), { art: posters.long, logo: movieLogo });
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => document.body.classList.contains('avail-full') && document.querySelector('.na-art.in') && document.querySelector('.na-logo.in') && getComputedStyle(document.querySelector('.na-logo')).opacity === '1' && getComputedStyle(document.querySelector('.na-art')).opacity === '1');
    await new Promise((r) => setTimeout(r, 200));
    const naMetrics = await page.evaluate(() => {
      const ink = (s) => {
        const e = document.querySelector(s);
        if (!e || e.hidden) return null;
        const target = e.querySelector('span') || e;
        const node = target.childNodes[0];
        const r = document.createRange();
        if (node && node.nodeType === 3) r.selectNodeContents(node);
        else r.selectNodeContents(target);
        const b = r.getBoundingClientRect();
        const ls = parseFloat(getComputedStyle(target).letterSpacing) || 0;
        const cx = b.x + Math.max(0, b.width - ls) / 2;
        const box = e.getBoundingClientRect();
        return { inkCx: +cx.toFixed(2), boxCx: +((box.x + box.width / 2).toFixed(2)), w: +Math.max(0, b.width - ls).toFixed(1), text: (e.textContent || '').trim() };
      };
      const box = (s) => { const e = document.querySelector(s); if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); return { cx: +((b.x + b.width / 2).toFixed(2)), w: +b.width.toFixed(1) }; };
      return { lbl: ink('.na-lbl'), yr: ink('.na-yr'), logo: box('.na-logo'), title: ink('.na-tt') };
    });
    console.log('na metrics', JSON.stringify(naMetrics));
    await shot(page, 'now-available.png');

    const showGame = async (name, file) => {
      await page.evaluate((n) => window.__shForecast.show(n), name);
      await page.waitForFunction((n) => {
        const e = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1));
        return e && e.classList.contains('on') && document.body.classList.contains('game-spot') && getComputedStyle(document.querySelector('.clk')).opacity === '0';
      }, name);
      const m = await page.evaluate(() => {
        const b = document.querySelector('.wxp.on .gc').getBoundingClientRect();
        const cs = (s) => { const e = document.querySelector(s); return e ? { text: e.textContent.trim(), size: getComputedStyle(e).fontSize } : null; };
        return { card: { w: +b.width.toFixed(1), h: +b.height.toFixed(1), x: +b.x.toFixed(1), y: +b.y.toFixed(1) }, day: cs('.gc-day'), kick: cs('.gc-kick'), name: cs('.gc-name') };
      });
      console.log(file, JSON.stringify(m));
      await shot(page, file);
    };

    await showGame('game1', 'game-ravens.png');
    await showGame('game2', 'game-terps.png');

    await page.evaluate(() => window.__shForecast.show('temp'));
    await page.waitForFunction(() => document.querySelector('.tp') && document.querySelector('.tp').classList.contains('on') && parseFloat(getComputedStyle(document.querySelector('.clk')).opacity) > 0.9);
    await page.mouse.click(80, 400);
    await page.waitForSelector('.scrim.in .sheet.menu');
    await shot(page, 'home-tap-revealed.png');

    await ctx.close();
  } finally { await homeStack.close(); }

  await browser.close();
  console.log('done', fs.readdirSync(OUT));
})().catch((err) => { console.error(err); process.exit(1); });
