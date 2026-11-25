'use strict';
// v2.9.70: on the Game Day card the centered date/time/location/broadcast block sits 32px lower, still between the teams and clear of the LIVE badge.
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
  game2: null,
};

const liveCards = {
  ttl: 8000,
  game1: {
    slot: 'game1', state: 'in', prep: 'at', clock: 'Q3 6:12', downDistance: '1st & 10 at HOU 42',
    possession: '33', network: 'CBS', venue: 'NRG Stadium, Houston',
    us: { id: '33', name: 'Ravens', color: '#29126f', logo: dataUrl(`${logoDir}/bal.png`, 'image/png'), score: '21', timeouts: 2, record: '4-7' },
    opp: { id: '34', name: 'Texans', color: '#03202f', logo: dataUrl(`${logoDir}/hou.png`, 'image/png'), score: '17', timeouts: 3, record: '6-5' },
  },
  game2: null,
};

async function stack(payload) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const games = { async cards() { return payload; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function openGame(page, url, slot) {
  await page.goto(url + '/');
  await page.waitForFunction(() => document.querySelector('.tp-deg') && window.__shForecast && window.__shGames);
  await page.evaluate((n) => window.__shForecast.show(n), slot);
  await page.waitForFunction((n) => {
    const e = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1));
    return e && e.classList.contains('on') && document.body.classList.contains('game-spot') && e.querySelector('.gc-mid') && e.querySelector('.gc-match');
  }, slot);
}

test('a pregame Game Day card drops the centered info 32px and keeps it between the teams', { skip }, async () => {
  const s = await stack(cards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game1');
    const layout = await page.evaluate(() => {
      const root = document.querySelector('#wxGame1 .gc');
      const mid = root.querySelector('.gc-mid');
      const teams = [...root.querySelectorAll('.gc-team')];
      const mb = mid.getBoundingClientRect();
      const left = teams[0].getBoundingClientRect();
      const right = teams[1].getBoundingClientRect();
      const cs = getComputedStyle(mid);
      return {
        marginTop: cs.marginTop,
        midBetween: mb.left >= left.right - 2 && mb.right <= right.left + 2,
        midCenter: Math.abs((mb.left + mb.right) / 2 - 640) <= 24,
        midTop: mb.top,
        leftTop: left.top,
        leftBottom: left.bottom,
        day: (root.querySelector('.gc-day') || {}).textContent || '',
        kick: (root.querySelector('.gc-kick') || {}).textContent || '',
        where: (root.querySelector('.gc-where') || {}).textContent || '',
        tv: (root.querySelector('.gc-tv') || {}).textContent || '',
        prep: !!root.querySelector('.gc-prep'),
        leftName: teams[0].querySelector('.gc-name').textContent.trim(),
        rightName: teams[1].querySelector('.gc-name').textContent.trim(),
      };
    });
    assert.equal(layout.marginTop, '32px', JSON.stringify(layout));
    assert.equal(layout.midBetween, true, JSON.stringify(layout));
    assert.equal(layout.midCenter, true, JSON.stringify(layout));
    assert.equal(layout.prep, false);
    assert.equal(layout.day, 'Sunday');
    assert.equal(layout.kick, '1:00 PM ET');
    assert.equal(layout.where, 'NRG Stadium, Houston');
    assert.equal(layout.tv, 'CBS');
    assert.equal(layout.leftName, 'Ravens');
    assert.equal(layout.rightName, 'Texans');
    assert.ok(layout.midTop >= layout.leftTop, 'info should not sit above the teams');
    assert.ok(layout.midTop + 8 < layout.leftBottom, 'info should still overlap the matchup vertically');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a live Game Day card keeps LIVE inset at the top and the lowered info clear of it', { skip }, async () => {
  const s = await stack(liveCards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game1');
    const layout = await page.evaluate(() => {
      const root = document.querySelector('#wxGame1 .gc');
      const mid = root.querySelector('.gc-mid');
      const live = root.querySelector(':scope > .gc-live');
      const match = root.querySelector('.gc-match');
      const mb = mid.getBoundingClientRect();
      const lb = live.getBoundingClientRect();
      return {
        marginTop: getComputedStyle(mid).marginTop,
        liveText: live.textContent.trim(),
        liveTop: lb.top,
        liveBottom: lb.bottom,
        midTop: mb.top,
        liveAbove: lb.bottom <= match.getBoundingClientRect().top + 1,
        gap: mb.top - lb.bottom,
        clock: (root.querySelector('.gc-clock') || {}).textContent || '',
        where: (root.querySelector('.gc-where') || {}).textContent || '',
      };
    });
    assert.equal(layout.marginTop, '32px', JSON.stringify(layout));
    assert.equal(layout.liveText, 'LIVE');
    assert.ok(layout.liveTop >= 28 && layout.liveTop <= 90, `LIVE should sit near the top with a little inset (${layout.liveTop})`);
    assert.equal(layout.liveAbove, true, JSON.stringify(layout));
    assert.ok(layout.gap >= 40, `date block should stay clear of the LIVE badge (${JSON.stringify(layout)})`);
    assert.equal(layout.clock, 'Q3 6:12');
    assert.equal(layout.where, 'NRG Stadium, Houston');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
