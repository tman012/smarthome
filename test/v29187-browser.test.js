'use strict';
// v2.9.187 / v2.9.228 (mock Home Assistant and a fake Game Day only; no real device is ever called): the Media Sports
// card opens the Sports page on Game Day data (same-origin /gd/), not the Ravens schedule in games.js.
// SHOT_DIR=<dir> also writes the render.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');
const { createSports } = require('../lib/sports');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// v2.9.228: a fake Game Day API (no real device or stream is ever touched): two NFL games (one live), a college game, rankings,
// one game's channels and two TiviMate rooms. POSTs to a room are recorded, never forwarded.
const logo = (lg, f) => `https://a.espncdn.com/i/teamlogos/${lg}/500/${f}.png`;
const tm = (abbr, mascot, color, lg = 'nfl', extra = {}) => ({ id: abbr, abbr, name: mascot, location: abbr, mascot, color, record: '9-3', logo: logo(lg, abbr.toLowerCase()), score: 0, ...extra });
const soon = new Date(Date.now() + 26 * 3600e3).toISOString();
const CH = [{ name: 'NFL 01: Patriots vs Vikings (12.10 8:15PM ET)', number: '94', label: 'Game channel', why: 'Named for this game', confirmed: true }, { name: 'US: FOX 5 New York (WNYW)', number: '205', label: 'Network', why: 'FOX · New York' }];
const WEEK = { generatedAt: 'x', refreshSec: 60, nfl: { games: [
  { id: '1', league: 'nfl', date: soon, state: 'pre', tier: 'must', score: 70, wk: 14, st: 2, reasons: ['Primetime'], home: tm('NE', 'Patriots', '#002a5c'), away: tm('MIN', 'Vikings', '#4f2683'), broadcasts: [{ name: 'FOX' }], iptv: { channels: CH.slice(0, 1) } },
  { id: '2', league: 'nfl', date: new Date().toISOString(), state: 'in', period: 3, clock: '4:12', tier: 'worth', score: 40, wk: 14, st: 2, home: tm('BAL', 'Ravens', '#241773', 'nfl', { score: 17 }), away: tm('TB', 'Buccaneers', '#d50a0a', 'nfl', { score: 21 }), broadcasts: [{ name: 'CBS' }], iptv: { channels: [] } },
] }, cfb: { games: [{ id: '9', league: 'cfb', date: soon, state: 'pre', tier: 'background', score: 5, home: tm('ARMY', 'Black Knights', '#000000', 'ncaa'), away: tm('NAVY', 'Midshipmen', '#00225b', 'ncaa'), broadcasts: [{ name: 'CBS' }], iptv: { channels: [] } }] } };
const RANK = { cfb: { ap: { name: 'AP Top 25', ranks: [{ rank: 1, trend: '-', record: '12-1', team: { id: '61', abbr: 'UGA', name: 'Georgia', location: 'Georgia', logo: logo('ncaa', '61') } }] } }, nfl: { teams: [{ id: '25', abbr: 'SF', name: '49ers', record: '11-1', power: 1, streak: 'W5', logo: logo('nfl', 'sf') }] } };
const ROOMS = { rooms: [{ id: 'family-room', name: 'Family Room', device: 'NVIDIA Shield', type: 'adb-tivimate' }, { id: 'basement', name: 'Basement', device: 'Basement TV', type: 'adb-tivimate' }] };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const posts = [];
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/api/week') return json(WEEK);
    if (u.pathname === '/api/rankings') return json(RANK);
    if (u.pathname === '/api/rooms') return json(ROOMS);
    if (u.pathname === '/api/channels/nfl/1') return json({ channels: CH, total: 2 });
    const m = u.pathname.match(/^\/api\/rooms\/([\w-]+)\/watch$/);
    if (m && init.method === 'POST') { posts.push({ room: m[1], body: JSON.parse(Buffer.from(init.body).toString('utf8')) }); return json({ ok: true, room: 'Family Room' }); }
    return new Response('', { status: 404 });
  };
  const sports = createSports({ base: 'http://gd.test', fetchImpl, log: { warn() {} } });
  const s = await startStack({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-187-')),
    pin: '',
    appOptions: { mock: true, sports },
    mockOptions: { fixtures: F.withLiveShape(F.makeStateFixtures()) },
  });
  s.posts = posts;
  return s;
}

test('v2.9.228: the Media Sports card opens the native Sports page: hero, Live Now, Hot Games, Rankings; a game lists its channels and a room tunes by number', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${s.port}/`);
    await page.waitForSelector('.cp-nav [data-tab="media"]');
    await page.click('.cp-nav [data-tab="media"]');
    await page.waitForSelector('[data-hub="sports"]');
    await page.click('[data-hub="sports"]');
    await page.waitForSelector('.sp-root .sp-hero');
    assert.equal(await page.locator('iframe.gd-frame').count(), 0, 'no embedded Game Day');
    const land = await page.evaluate(() => ({
      hero: document.querySelector('.sp-hero').dataset.game,
      rails: [...document.querySelectorAll('.sp-landing .ml-row h3')].map((h) => h.textContent.trim()),
      live: document.querySelectorAll('.sp-row.live .sp-mc.live').length,
      rank: [...document.querySelectorAll('.sp-rpanel h4')].map((h) => h.textContent),
      side: getComputedStyle(document.querySelector('.cp-side')).display !== 'none',
    }));
    assert.equal(land.hero, 'nfl:2', 'the live game leads');
    assert.deepEqual(land.rails, ['Live Now', 'Hot Games', 'This Week']);
    assert.equal(land.live, 1);
    assert.deepEqual(land.rank, ['AP Top 25', 'NFL Power Rankings']);
    assert.ok(land.side, 'the sidebar stays beside the landing');
    await page.click('[data-lg="cfb"]');
    assert.equal(await page.locator('.sp-hero').getAttribute('data-game'), 'cfb:9');
    await page.click('[data-lg="nfl"]');
    await page.click('.sp-row:not(.live) .sp-mc[data-game="nfl:1"]');
    await page.waitForSelector('.sp-game .sp-ch[data-ch="205"]');
    assert.deepEqual(await page.$$eval('.sp-ch', (x) => x.map((b) => b.dataset.ch)), ['94', '205'], 'the full list replaces the first one, best first');
    assert.equal(await page.locator('.sp-ch').first().locator('.sp-ch-tx b').innerText(), 'NFL 01: Patriots vs Vikings');
    if (SHOT) await page.screenshot({ path: path.join(SHOT, 'sports-game-v29228.png') });
    await page.click('.sp-ch[data-ch="205"]');
    await page.waitForSelector('[data-modal] [data-tablet]');
    assert.deepEqual(await page.$$eval('[data-modal] .mv-room', (x) => x.map((b) => b.dataset.room || 'tablet')), ['tablet', 'family-room', 'basement'], 'This Tablet first, then the TiviMate rooms');
    await page.click('[data-modal] [data-room="family-room"]');
    await page.waitForFunction(() => /Playing in/.test((document.querySelector('.mv-room.ok em') || {}).textContent || ''));
    assert.deepEqual(s.posts, [{ room: 'family-room', body: { channelIndex: 205 } }], 'only the channel number goes to Game Day');
    await page.waitForSelector('[data-modal]', { state: 'detached' });
    await page.click('.sp-back');
    await page.waitForFunction(() => document.querySelector('.sp-root').classList.contains('on-land'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
