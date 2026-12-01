'use strict';
// v2.9.71/v2.9.132: compact idle banners keep the mid stack unshifted so the network line is not clipped.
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
  await page.waitForFunction(() => document.querySelector('#clkTime') && window.__shForecast && window.__shGames);
  await page.evaluate((n) => window.__shForecast.show(n), slot);
  await page.waitForFunction((n) => {
    const e = document.querySelector('#wx' + n[0].toUpperCase() + n.slice(1));
    return e && e.classList.contains('on') && e.querySelector('.gc-mid') && e.querySelector('.gc-match');
  }, slot);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  if (page.evaluate(() => document.fonts && document.fonts.ready)) {
    await page.evaluate(() => document.fonts && document.fonts.ready);
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

function measurePregame() {
  const root = document.querySelector('#wxGame1 .gc');
  const mid = root.querySelector('.gc-mid');
  const day = root.querySelector('.gc-day');
  const kick = root.querySelector('.gc-kick');
  const where = root.querySelector('.gc-where');
  const tv = root.querySelector('.gc-tv');
  const odds = root.querySelector('.gc-odds');
  const teams = [...root.querySelectorAll('.gc-team')];
  const logos = [...root.querySelectorAll('.gc-team .gc-logo')];
  const names = [...root.querySelectorAll('.gc-team .gc-name')];
  const mb = mid.getBoundingClientRect();
  const db = day.getBoundingClientRect();
  const left = teams[0].getBoundingClientRect();
  const right = teams[1].getBoundingClientRect();
  const logoBottom = Math.max(...logos.map((el) => el.getBoundingClientRect().bottom));
  const nameTop = Math.min(...names.map((el) => el.getBoundingClientRect().top));
  const dayCenter = (db.top + db.bottom) / 2;
  const below = (a, b) => !a || !b || b.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 1;
  return {
    midBetween: mb.left >= left.right - 2 && mb.right <= right.left + 2,
    midCenter: Math.abs((mb.left + mb.right) / 2 - 640) <= 24,
    logoBottom,
    nameTop,
    dayTop: db.top,
    dayBottom: db.bottom,
    dayCenter,
    gap: nameTop - logoBottom,
    target: (logoBottom + nameTop) / 2,
    offset: dayCenter - (logoBottom + nameTop) / 2,
    inGap: dayCenter >= logoBottom - 0.5 && dayCenter <= nameTop + 0.5,
    stackBelow: below(day, kick) && below(kick, where) && below(where, tv) && below(tv, odds),
    kickTop: kick ? kick.getBoundingClientRect().top : null,
    whereTop: where ? where.getBoundingClientRect().top : null,
    tvTop: tv ? tv.getBoundingClientRect().top : null,
    day: day.textContent,
    kick: (kick || {}).textContent || '',
    where: (where || {}).textContent || '',
    tv: (tv || {}).textContent || '',
    leftName: names[0].textContent.trim(),
    rightName: names[1].textContent.trim(),
    transform: getComputedStyle(mid).transform,
  };
}

test('the compact idle banner keeps the mid stack unshifted and the network line inside the card', { skip }, async () => {
  const s = await stack(cards);
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openGame(page, s.url, 'game1');
    const layout = await page.evaluate(measurePregame);
    assert.equal(layout.day, 'Sunday');
    assert.equal(layout.kick, '1:00 PM ET');
    assert.equal(layout.where, 'NRG Stadium, Houston');
    assert.equal(layout.tv, 'CBS');
    assert.equal(layout.leftName, 'Ravens');
    assert.equal(layout.rightName, 'Texans');
    assert.equal(layout.midBetween, true, JSON.stringify(layout));
    assert.equal(layout.midCenter, true, JSON.stringify(layout));
    assert.ok(!layout.transform || layout.transform === 'none', `idle-fit must not shift mid (${JSON.stringify(layout)})`);
    const card = await page.evaluate(() => {
      const root = document.querySelector('#wxGame1 .gc');
      const c = root.getBoundingClientRect();
      const midKids = [...root.querySelectorAll('.gc-mid span, .gc-recs, .gc-rec, .gc-sub, .gc-name')].map((el) => {
        const r = el.getBoundingClientRect();
        return { t: (el.textContent || '').trim(), inside: r.top >= c.top - 1 && r.bottom <= c.bottom + 1 && r.left >= c.left - 1 && r.right <= c.right + 1, b: r.bottom, cb: c.bottom };
      });
      return { sh: root.scrollHeight, ch: root.clientHeight, midKids, clipped: midKids.filter((k) => !k.inside) };
    });
    assert.ok(card.sh <= card.ch + 1, `card overflow ${JSON.stringify(card)}`);
    assert.equal(card.clipped.length, 0, `clipped mid/team text ${JSON.stringify(card.clipped)}`);
    assert.equal(layout.stackBelow, true, JSON.stringify(layout));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a live Game Day card keeps LIVE inset at the top and does not shift mid without a day', { skip }, async () => {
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
      const lb = live.getBoundingClientRect();
      const cb = root.getBoundingClientRect();
      return {
        transform: getComputedStyle(mid).transform,
        liveText: live.textContent.trim(),
        liveTop: lb.top,
        liveInset: lb.top - cb.top,
        liveAbove: lb.bottom <= match.getBoundingClientRect().top + 1,
        day: !!root.querySelector('.gc-day'),
        clock: (root.querySelector('.gc-clock') || {}).textContent || '',
      };
    });
    assert.equal(layout.day, false);
    assert.ok(!layout.transform || layout.transform === 'none', JSON.stringify(layout));
    assert.equal(layout.liveText, 'LIVE');
    assert.ok(layout.liveInset >= 8 && layout.liveInset <= 80, `LIVE should sit near the top of the card with a little inset (${layout.liveInset})`);
    assert.equal(layout.liveAbove, true, JSON.stringify(layout));
    assert.equal(layout.clock, 'Q3 6:12');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
