'use strict';
// v2.9.132: compact idle sports/weather cards must not clip their last
// line, and must not overlap the bottom-left clock or the top-right bell,
// at the Fire tablet's effective CSS viewport (853x533) and at 1280x800.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const VIEWS = [
  { name: 'fire-853x533', width: 853, height: 533 },
  { name: 'desktop-1280x800', width: 1280, height: 800 },
];
const logoDir = fs.existsSync('/tmp/v2923-logos/bal.png') ? '/tmp/v2923-logos' : '/workspace/design/smarthome/2026-11-24/assets';
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
const logo = (file) => dataUrl(`${logoDir}/${file}`, 'image/png');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

const preFar = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'pre', prep: 'at', day: 'Sunday', far: true,
    time: '1:00 PM ET', date: 'Sunday, December 13',
    venue: 'M&T Bank Stadium, Baltimore', network: 'Fox',
    us: { id: '33', name: 'Ravens', color: '#241773', logo: logo('bal.png'), record: '4-8', subrecord: '0-2 North' },
    opp: { id: '27', name: 'Buccaneers', color: '#d50a0a', logo: logo('hou.png'), record: '3-8', subrecord: '2-1 Div' },
  },
  game2: null,
};
const liveGame = {
  ttl: 8000,
  game1: {
    slot: 'game1', state: 'in', prep: 'at', clock: 'Q3 6:12', downDistance: '1st & 10 at BAL 42',
    possession: '33', network: 'Fox', venue: 'M&T Bank Stadium, Baltimore',
    us: { id: '33', name: 'Ravens', color: '#241773', logo: logo('bal.png'), score: '21', timeouts: 2, record: '4-8' },
    opp: { id: '27', name: 'Buccaneers', color: '#d50a0a', logo: logo('hou.png'), score: '17', timeouts: 3, record: '3-8' },
  },
  game2: null,
};
const finalGame = {
  ttl: 600000,
  game1: {
    slot: 'game1', state: 'post', prep: 'at', clock: 'Final',
    network: 'Fox', venue: 'M&T Bank Stadium, Baltimore',
    us: { id: '33', name: 'Ravens', color: '#241773', logo: logo('bal.png'), score: '24', record: '5-8', winner: true },
    opp: { id: '27', name: 'Buccaneers', color: '#d50a0a', logo: logo('hou.png'), score: '17', record: '3-9', winner: false },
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
  const games = { async cards() { return payload || { ttl: 600000, game1: null, game2: null }; }, async teams() { return { nfl: [], cfb: [] }; } };
  const luma = { async handle(req, res, rest) {
    if (rest === '/home') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ released: [], movies: [], shows: [] }));
      return true;
    }
    return false;
  } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games, luma });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

function measureFit(cardSel) {
  const card = document.querySelector(cardSel);
  const clk = document.querySelector('.clk');
  const bell = document.getElementById('bellBtn');
  if (bell) bell.hidden = false;
  const c = card.getBoundingClientRect();
  const k = clk.getBoundingClientRect();
  const b = bell.getBoundingClientRect();
  const overlap = (a, z) => a.right > z.left + 0.5 && a.left < z.right - 0.5 && a.bottom > z.top + 0.5 && a.top < z.bottom - 0.5;
  const kids = [];
  const walk = (el) => {
    for (const n of el.children) {
      const r = n.getBoundingClientRect();
      if (r.width < 0.5 || r.height < 0.5) { walk(n); continue; }
      const cs = getComputedStyle(n);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) { walk(n); continue; }
      kids.push({
        tag: n.tagName.toLowerCase(),
        cls: n.className && String(n.className).slice(0, 80),
        text: (n.textContent || '').trim().slice(0, 60),
        t: r.top, l: r.left, b: r.bottom, r: r.right,
        inside: r.top >= c.top - 1 && r.left >= c.left - 1 && r.bottom <= c.bottom + 1 && r.right <= c.right + 1,
      });
      walk(n);
    }
  };
  walk(card);
  const mid = card.querySelector('.gc-mid');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    card: { t: c.top, l: c.left, b: c.bottom, r: c.right, w: c.width, h: c.height },
    scroll: { sh: card.scrollHeight, ch: card.clientHeight, sw: card.scrollWidth, cw: card.clientWidth },
    overflowY: card.scrollHeight <= card.clientHeight + 1,
    overflowX: card.scrollWidth <= card.clientWidth + 1,
    clk: { t: k.top, l: k.left, b: k.bottom, r: k.right },
    bell: { t: b.top, l: b.left, b: b.bottom, r: b.right },
    overlapClk: overlap(c, k),
    overlapBell: overlap(c, b),
    midTransform: mid ? getComputedStyle(mid).transform : '',
    kids,
    clipped: kids.filter((x) => !x.inside),
    fox: (card.querySelector('.gc-tv') || {}).textContent || '',
    day: (card.querySelector('.gc-day') || {}).textContent || '',
  };
}

async function openAt(s, viewport) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(s.url + '/');
  await page.waitForFunction(() => document.querySelector('#clkTime') && window.__shForecast && window.__shGames);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  return { ctx, page, errors };
}

async function showAndMeasure(page, kind) {
  await page.evaluate((k) => window.__shForecast.show(k), kind);
  const sel = kind === 'game1' ? '#wxGame1.on.idle-fit .gc'
    : kind === 'hourly' ? '#wxHourly.on'
    : '#wxDaily.on';
  await page.waitForFunction((s) => document.querySelector(s), sel);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.evaluate(measureFit, sel);
}

function assertFit(tag, m, { expectFox, expectDay, expectNoShift } = {}) {
  assert.ok(m.overflowY, `${tag}: scrollHeight (${m.scroll.sh}) > clientHeight (${m.scroll.ch})`);
  assert.ok(m.overflowX, `${tag}: scrollWidth (${m.scroll.sw}) > clientWidth (${m.scroll.cw})`);
  assert.equal(m.overlapClk, false, `${tag}: overlaps .clk ${JSON.stringify({ card: m.card, clk: m.clk })}`);
  assert.equal(m.overlapBell, false, `${tag}: overlaps #bellBtn ${JSON.stringify({ card: m.card, bell: m.bell })}`);
  assert.equal(m.clipped.length, 0, `${tag}: clipped children ${JSON.stringify(m.clipped)}`);
  assert.ok(m.card.b + 8 <= m.clk.t, `${tag}: card bottom ${m.card.b} too close to clock top ${m.clk.t}`);
  if (expectFox) assert.equal(m.fox, expectFox, `${tag}: network line`);
  if (expectDay) assert.equal(m.day, expectDay, `${tag}: day line`);
  if (expectNoShift) {
    assert.ok(!m.midTransform || m.midTransform === 'none', `${tag}: mid was shifted (${m.midTransform})`);
  }
}

test('idle sports and weather cards fit with no clipping at Fire 853x533 and desktop 1280x800', { skip }, async () => {
  for (const view of VIEWS) {
    const tag = view.name;

    const pre = await stack(preFar);
    try {
      const { ctx, page, errors } = await openAt(pre, view);
      const m = await showAndMeasure(page, 'game1');
      assertFit(`${tag} pre`, m, { expectFox: 'Fox', expectDay: 'Sunday', expectNoShift: true });
      assert.ok(m.card.w >= 500 && m.card.w <= 1100, `${tag} pre: compact width ${m.card.w}`);
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await pre.close(); }

    const live = await stack(liveGame);
    try {
      const { ctx, page, errors } = await openAt(live, view);
      const m = await showAndMeasure(page, 'game1');
      assertFit(`${tag} live`, m, { expectNoShift: true });
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await live.close(); }

    const fin = await stack(finalGame);
    try {
      const { ctx, page, errors } = await openAt(fin, view);
      const m = await showAndMeasure(page, 'game1');
      assertFit(`${tag} final`, m, { expectNoShift: true });
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await fin.close(); }

    const wx = await stack(null);
    try {
      const { ctx, page, errors } = await openAt(wx, view);
      await page.waitForFunction(() => window.__shForecast && window.__shForecast.data() && window.__shForecast.data().daily && window.__shForecast.data().daily.length >= 3);
      const hourly = await showAndMeasure(page, 'hourly');
      assertFit(`${tag} hourly`, hourly);
      await page.evaluate(() => window.__shForecast.calm());
      await page.waitForFunction(() => document.getElementById('wxHourly').classList.contains('off'));
      const daily = await showAndMeasure(page, 'daily');
      assertFit(`${tag} daily`, daily);
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await wx.close(); }
  }
});
