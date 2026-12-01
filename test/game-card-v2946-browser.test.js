'use strict';
// v2.9.46: info sits in the center column, home is always on the right, there is no at/vs, and LIVE is inset from the top.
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
  game2: {
    slot: 'game2', state: 'pre', prep: 'vs', day: 'Saturday', far: false,
    time: '3:30 PM ET', date: 'Saturday, November 28',
    venue: 'SECU Stadium, College Park', network: 'FS1', odds: 'PSU -17.5', overunder: '51.5',
    us: { id: '120', name: 'Terps', color: '#ce1126', logo: dataUrl(`${logoDir}/md.png`, 'image/png'), record: '4-7', subrecord: '2-6 Big Ten', rank: 24 },
    opp: { id: '213', name: 'Penn State', color: '#002d62', logo: dataUrl(`${logoDir}/psu.png`, 'image/png'), record: '6-5', subrecord: '3-5 Big Ten', rank: 4 },
  },
};

const liveCards = {
  ttl: 8000,
  game1: {
    slot: 'game1', state: 'in', prep: 'at', clock: 'Q3 6:12', downDistance: '1st & 10 at HOU 42',
    possession: '33', network: 'CBS', venue: 'NRG Stadium, Houston',
    us: { id: '33', name: 'Ravens', color: '#29126f', logo: dataUrl(`${logoDir}/bal.png`, 'image/png'), score: '21', timeouts: 2, record: '4-7' },
    opp: { id: '34', name: 'Texans', color: '#03202f', logo: dataUrl(`${logoDir}/hou.png`, 'image/png'), score: '17', timeouts: 3, record: '6-5' },
  },
  game2: {
    slot: 'game2', state: 'in', prep: 'vs', clock: 'Q2 3:41', downDistance: '2nd & 7 at MD 28',
    possession: '213', network: 'FS1', venue: 'SECU Stadium, College Park',
    us: { id: '120', name: 'Terps', color: '#ce1126', logo: dataUrl(`${logoDir}/md.png`, 'image/png'), score: '14', timeouts: 2, record: '4-7', rank: 24 },
    opp: { id: '213', name: 'Penn State', color: '#002d62', logo: dataUrl(`${logoDir}/psu.png`, 'image/png'), score: '21', timeouts: 3, record: '6-5', rank: 4 },
  },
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
  await page.waitForFunction(() => document.querySelector('#clkTime') && window.__shForecast && window.__shGames);
  await page.evaluate((n) => window.__shForecast.show(n), slot);
  await page.waitForFunction((n) => {
    const e = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1));
    return e && e.classList.contains('on') && e.querySelector('.gc-mid') && e.querySelector('.gc-match');
  }, slot);
}

function layoutOf(slot) {
    const root = document.querySelector('#wx' + slot[0].toUpperCase() + slot.slice(1) + ' .gc');
    const mid = root.querySelector('.gc-mid');
    const match = root.querySelector('.gc-match');
    const teams = [...root.querySelectorAll('.gc-team')];
    const live = root.querySelector(':scope > .gc-live');
    const mb = mid.getBoundingClientRect();
    const left = teams[0].getBoundingClientRect();
    const right = teams[1].getBoundingClientRect();
    const overflow = (el) => {
      const name = el.querySelector('.gc-name');
      return !!(name && name.scrollWidth > name.clientWidth + 1);
    };
    return {
      leftName: (teams[0].querySelector('.gc-name') || {}).textContent.trim(),
      rightName: (teams[1].querySelector('.gc-name') || {}).textContent.trim(),
      leftClass: teams[0].className,
      rightClass: teams[1].className,
      midText: mid.textContent.replace(/\s+/g, ' ').trim(),
      prep: !!root.querySelector('.gc-prep'),
      prepText: (root.querySelector('.gc-prep') || {}).textContent || '',
      midBetween: mb.left >= left.right - 2 && mb.right <= right.left + 2,
      midCenter: Math.abs((mb.left + mb.right) / 2 - 640) <= 24,
      day: (root.querySelector('.gc-day') || {}).textContent || '',
      kick: (root.querySelector('.gc-kick') || {}).textContent || '',
      where: (root.querySelector('.gc-where') || {}).textContent || '',
      tv: (root.querySelector('.gc-tv') || {}).textContent || '',
      down: (root.querySelector('.gc-down') || {}).textContent || '',
      clock: (root.querySelector('.gc-clock') || {}).textContent || '',
      liveText: live ? live.textContent.trim() : '',
      liveTop: live ? live.getBoundingClientRect().top : null,
      liveInset: live ? live.getBoundingClientRect().top - root.getBoundingClientRect().top : null,
      liveBottom: live ? live.getBoundingClientRect().bottom : null,
      matchTop: match.getBoundingClientRect().top,
      liveAbove: live ? live.getBoundingClientRect().bottom <= match.getBoundingClientRect().top + 1 : null,
      namesOverflow: overflow(teams[0]) || overflow(teams[1]),
    };
}

test('an away pregame card puts the info between the teams, with the home team on the right and no at/vs', { skip }, async () => {
  const s = await stack(cards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game1');
    const layout = await page.evaluate(layoutOf, 'game1');
    assert.equal(layout.leftName, 'Ravens');
    assert.equal(layout.rightName, 'Texans');
    assert.match(layout.leftClass, /\baway\b/);
    assert.match(layout.rightClass, /\bhome\b/);
    assert.equal(layout.prep, false);
    assert.ok(!/(\bat\b|\bvs\b)/i.test(layout.midText), layout.midText);
    assert.equal(layout.day, 'Sunday');
    assert.equal(layout.kick, '1:00 PM ET');
    assert.equal(layout.where, 'NRG Stadium, Houston');
    assert.equal(layout.tv, 'CBS');
    assert.equal(layout.midBetween, true, JSON.stringify(layout));
    assert.equal(layout.midCenter, true, JSON.stringify(layout));
    assert.equal(layout.namesOverflow, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a home pregame card still puts the home team on the right and drops vs', { skip }, async () => {
  const s = await stack(cards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game2');
    const layout = await page.evaluate(layoutOf, 'game2');
    assert.equal(layout.leftName, '4 Penn State');
    assert.equal(layout.rightName, '24 Terps');
    assert.match(layout.leftClass, /\baway\b/);
    assert.match(layout.rightClass, /\bhome\b/);
    assert.equal(layout.prep, false);
    assert.ok(!/(\bat\b|\bvs\b)/i.test(layout.midText), layout.midText);
    assert.equal(layout.day, 'Saturday');
    assert.equal(layout.kick, '3:30 PM ET');
    assert.equal(layout.where, 'SECU Stadium, College Park');
    assert.equal(layout.tv, 'FS1');
    assert.equal(layout.midBetween, true, JSON.stringify(layout));
    assert.equal(layout.namesOverflow, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a live away card keeps home on the right, info in the middle, and LIVE inset from the top', { skip }, async () => {
  const s = await stack(liveCards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game1');
    const layout = await page.evaluate(layoutOf, 'game1');
    assert.equal(layout.leftName, 'Ravens');
    assert.equal(layout.rightName, 'Texans');
    assert.equal(layout.prep, false);
    assert.equal(layout.down, '1st & 10 at HOU 42');
    assert.equal(layout.clock, 'Q3 6:12');
    assert.equal(layout.liveText, 'LIVE');
    assert.equal(layout.liveAbove, true, JSON.stringify(layout));
    assert.ok(layout.liveInset >= 8 && layout.liveInset <= 80, `LIVE should sit near the top of the card with a little inset (${layout.liveInset})`);
    assert.equal(layout.midBetween, true, JSON.stringify(layout));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a live home card keeps the home team on the right and LIVE inset from the top', { skip }, async () => {
  const s = await stack(liveCards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game2');
    const layout = await page.evaluate(layoutOf, 'game2');
    assert.equal(layout.leftName, '4 Penn State');
    assert.equal(layout.rightName, '24 Terps');
    assert.equal(layout.prep, false);
    assert.equal(layout.liveText, 'LIVE');
    assert.equal(layout.liveAbove, true, JSON.stringify(layout));
    assert.ok(layout.liveInset >= 8 && layout.liveInset <= 80, `LIVE should sit near the top of the card with a little inset (${layout.liveInset})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
