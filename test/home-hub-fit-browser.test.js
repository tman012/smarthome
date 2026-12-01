'use strict';
// v2.9.134: the 3x2 Home hub sits at a happy-medium size under < HOME without clipping,
// and the idle clock/weather/date is large enough to read across the room.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { openHomeMenu } = require('./helpers');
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

function measureHub() {
  const sheet = document.querySelector('.sheet.hub.homehub');
  const back = sheet.querySelector('.hub-back');
  const tiles = [...sheet.querySelectorAll('.hub-tile')];
  const sr = sheet.getBoundingClientRect();
  const headerBottom = back.getBoundingClientRect().bottom;
  const avail = { w: sr.width, h: sr.height - (headerBottom - sr.top) };
  const overlap = (a, z) => a.right > z.left + 0.5 && a.left < z.right - 0.5 && a.bottom > z.top + 0.5 && a.top < z.bottom - 0.5;
  const box = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity };
  const items = tiles.map((tile) => {
    const ic = tile.querySelector('.hub-ic');
    const tr = tile.getBoundingClientRect();
    const ir = ic.getBoundingClientRect();
    box.top = Math.min(box.top, tr.top);
    box.bottom = Math.max(box.bottom, tr.bottom);
    box.left = Math.min(box.left, tr.left);
    box.right = Math.max(box.right, tr.right);
    const kids = [];
    const walk = (el, clip) => {
      for (const n of el.children) {
        const r = n.getBoundingClientRect();
        const cs = getComputedStyle(n);
        if (r.width < 0.5 || r.height < 0.5 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) {
          walk(n, clip);
          continue;
        }
        kids.push({
          tag: n.tagName.toLowerCase(),
          cls: n.className && String(n.className).slice(0, 80),
          text: (n.textContent || '').trim().slice(0, 40),
          inside: r.top >= clip.top - 1 && r.left >= clip.left - 1 && r.bottom <= clip.bottom + 1 && r.right <= clip.right + 1,
          t: +r.top.toFixed(1), b: +r.bottom.toFixed(1),
        });
        walk(n, clip);
      }
    };
    walk(ic, ir);
    const label = tile.querySelector('b');
    const lb = label.getBoundingClientRect();
    const labelInside = lb.top >= ir.top - 1 && lb.bottom <= ir.bottom + 1 && lb.left >= ir.left - 1 && lb.right <= ir.right + 1;
    return {
      key: tile.dataset.hub,
      w: +tr.width.toFixed(1),
      h: +tr.height.toFixed(1),
      clipped: kids.filter((k) => !k.inside),
      labelInside,
      label: (label.textContent || '').trim(),
    };
  });
  const gridW = box.right - box.left;
  const gridH = box.bottom - box.top;
  return {
    vp: [innerWidth, innerHeight],
    tiles: items,
    tile: items[0] ? { w: items[0].w, h: items[0].h } : null,
    fillW: +(gridW / sr.width * 100).toFixed(1),
    fillH: +(gridH / avail.h * 100).toFixed(1),
    fillViewport: +((gridW * gridH) / (sr.width * sr.height) * 100).toFixed(1),
    above: +(box.top - headerBottom).toFixed(1),
    below: +(sr.bottom - box.bottom).toFixed(1),
    left: +(box.left - sr.left).toFixed(1),
    right: +(sr.right - box.right).toFixed(1),
  };
}

function measureIdle(cardSel) {
  const card = document.querySelector(cardSel);
  const clk = document.querySelector('.clk');
  const bell = document.getElementById('bellBtn');
  if (bell) bell.hidden = false;
  const c = card.getBoundingClientRect();
  const k = clk.getBoundingClientRect();
  const b = bell.getBoundingClientRect();
  const tm = document.querySelector('.clk .tm');
  const date = document.querySelector('.clk .clk-date');
  const wx = document.querySelector('.clk .wx b');
  const wi = document.querySelector('.clk .wx .wi');
  const overlap = (a, z) => a.right > z.left + 0.5 && a.left < z.right - 0.5 && a.bottom > z.top + 0.5 && a.top < z.bottom - 0.5;
  const kids = [];
  const walk = (el) => {
    for (const n of el.children) {
      const r = n.getBoundingClientRect();
      const cs = getComputedStyle(n);
      if (r.width < 0.5 || r.height < 0.5 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) { walk(n); continue; }
      kids.push({
        cls: n.className && String(n.className).slice(0, 80),
        text: (n.textContent || '').trim().slice(0, 40),
        inside: r.top >= c.top - 1 && r.left >= c.left - 1 && r.bottom <= c.bottom + 1 && r.right <= c.right + 1,
      });
      walk(n);
    }
  };
  walk(card);
  const cs = (el) => el ? getComputedStyle(el) : null;
  return {
    vp: [innerWidth, innerHeight],
    card: { x: +c.x.toFixed(1), y: +c.y.toFixed(1), w: +c.width.toFixed(1), h: +c.height.toFixed(1), b: +c.bottom.toFixed(1) },
    scroll: { sh: card.scrollHeight, ch: card.clientHeight },
    overflowY: card.scrollHeight <= card.clientHeight + 1,
    overflowX: card.scrollWidth <= card.clientWidth + 1,
    clipped: kids.filter((x) => !x.inside),
    clk: { t: +k.top.toFixed(1), l: +k.left.toFixed(1), b: +k.bottom.toFixed(1), r: +k.right.toFixed(1), w: +k.width.toFixed(1), h: +k.height.toFixed(1) },
    bell: { t: +b.top.toFixed(1), b: +b.bottom.toFixed(1) },
    gapClk: +(k.top - c.bottom).toFixed(1),
    gapBell: +(c.top - b.bottom).toFixed(1),
    overlapClk: overlap(c, k),
    overlapBell: overlap(c, b),
    fonts: {
      time: cs(tm) && parseFloat(cs(tm).fontSize),
      timeWeight: cs(tm) && cs(tm).fontWeight,
      date: cs(date) && parseFloat(cs(date).fontSize),
      dateWeight: cs(date) && cs(date).fontWeight,
      wx: wx ? parseFloat(cs(wx).fontSize) : null,
      wi: wi ? parseFloat(cs(wi).width) : null,
    },
  };
}

test('the 3x2 Home hub fills the Fire tablet and desktop viewports with no clipped artwork', { skip }, async () => {
  const s = await stack(null);
  try {
    for (const view of VIEWS) {
      const ctx = await browser.newContext({ viewport: view, timezoneId: 'America/New_York', locale: 'en-US' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(s.url + '/');
      await page.waitForSelector('#hv:not([hidden])');
      await openHomeMenu(page);
      await page.click('.sheet.menu [data-pill="home"]');
      await page.waitForSelector('.scrim.in .sheet.hub.homehub .hub-tiles.six .hub-tile');
      await page.evaluate(() => document.fonts && document.fonts.ready);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await page.evaluate(measureHub);
      const tag = view.name;
      console.log('HUB', tag, JSON.stringify(m));
      assert.equal(m.tiles.length, 6, `${tag}: expected 6 tiles`);
      assert.deepEqual(m.tiles.map((t) => t.key), ['climate', 'cameras', 'tvs', 'printer', 'lights', 'rooms']);
      assert.ok(m.fillW >= 80 && m.fillW <= 90, `${tag}: grid width fill ${m.fillW}% (want ~82-86)`);
      assert.ok(m.fillH >= 66 && m.fillH <= 82, `${tag}: grid height fill under header ${m.fillH}% (want ~70-78)`);
      assert.ok(m.above >= 8 && m.below >= 8 && m.left >= 24 && m.right >= 24, `${tag}: padding ${JSON.stringify({ a: m.above, b: m.below, l: m.left, r: m.right })}`);
      assert.ok(Math.abs(m.above - m.below) <= 6, `${tag}: vertical padding ${m.above} vs ${m.below}`);
      assert.ok(Math.abs(m.left - m.right) <= 3, `${tag}: horizontal padding ${m.left} vs ${m.right}`);
      const band = view.width === 1280
        ? { wMin: 340, wMax: 360, hMin: 230, hMax: 245 }
        : { wMin: 228, wMax: 240, hMin: 154, hMax: 164 };
      for (const t of m.tiles) {
        assert.equal(t.clipped.length, 0, `${tag} ${t.key} clipped ${JSON.stringify(t.clipped)}`);
        assert.equal(t.labelInside, true, `${tag} ${t.key} label "${t.label}" is clipped`);
        assert.ok(t.w >= band.wMin - 1 && t.w <= band.wMax + 1, `${tag} ${t.key} width ${t.w} not in ${band.wMin}-${band.wMax}`);
        assert.ok(t.h >= band.hMin - 1 && t.h <= band.hMax + 1, `${tag} ${t.key} height ${t.h} not in ${band.hMin}-${band.hMax}`);
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally { await s.close(); }
});

test('the enlarged idle clock stays clear of sports and weather cards at both viewports', { skip }, async () => {
  const cases = [
    ['pre', preFar, 'game1', '#wxGame1.on.idle-fit .gc'],
    ['live', liveGame, 'game1', '#wxGame1.on.idle-fit .gc'],
    ['final', finalGame, 'game1', '#wxGame1.on.idle-fit .gc'],
    ['hourly', null, 'hourly', '#wxHourly.on'],
    ['daily', null, 'daily', '#wxDaily.on'],
  ];
  for (const view of VIEWS) {
    for (const [name, payload, show, sel] of cases) {
      const s = await stack(payload);
      try {
        const ctx = await browser.newContext({ viewport: view, timezoneId: 'America/New_York', locale: 'en-US' });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(s.url + '/');
        await page.waitForFunction(() => document.querySelector('#clkTime') && window.__shForecast && window.__shGames);
        if (!payload) await page.waitForFunction(() => window.__shForecast.data() && window.__shForecast.data().daily && window.__shForecast.data().daily.length >= 3);
        await page.evaluate((k) => window.__shForecast.show(k), show);
        await page.waitForFunction((s) => document.querySelector(s), sel);
        await page.evaluate(() => document.fonts && document.fonts.ready);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const m = await page.evaluate(measureIdle, sel);
        const tag = `${view.name} ${name}`;
        console.log('IDLE', tag, JSON.stringify(m));
        const minTime = view.width === 1280 ? 140 : 90;
        const minDate = view.width === 1280 ? 40 : 26;
        assert.ok(m.fonts.time >= minTime, `${tag}: time ${m.fonts.time}px`);
        assert.ok(m.fonts.date >= minDate, `${tag}: date ${m.fonts.date}px`);
        assert.ok(Number(m.fonts.timeWeight) >= 400, `${tag}: time weight ${m.fonts.timeWeight}`);
        assert.ok(Number(m.fonts.dateWeight) >= 700, `${tag}: date weight ${m.fonts.dateWeight}`);
        if (m.fonts.wx) assert.ok(m.fonts.wx >= minDate, `${tag}: weather ${m.fonts.wx}px`);
        assert.ok(m.overflowY, `${tag}: card overflow Y ${m.scroll.sh} > ${m.scroll.ch}`);
        assert.equal(m.clipped.length, 0, `${tag}: clipped ${JSON.stringify(m.clipped)}`);
        assert.equal(m.overlapClk, false, `${tag}: overlaps clock`);
        assert.equal(m.overlapBell, false, `${tag}: overlaps bell`);
        assert.ok(m.gapClk >= 8, `${tag}: only ${m.gapClk}px above the clock`);
        assert.ok(m.gapBell >= 8, `${tag}: only ${m.gapBell}px below the bell`);
        assert.deepEqual(errors, []);
        await ctx.close();
      } finally { await s.close(); }
    }
  }
});
