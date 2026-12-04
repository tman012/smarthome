'use strict';
// v2.9.148 on the Fire tablet (1280x800 layout, 853x533 @1.5x):
// More hub is a 2x2 of large artwork cards (no "More" heading, no icons, centered text).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const VW = 853;
const VH = 533;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WANT = [
  { key: 'tvs', label: "TV's", img: '/img/more/tvs.jpg' },
  { key: 'printer', label: '3D Printer', img: '/img/more/printer.jpg' },
  { key: 'rooms', label: 'Rooms', img: '/img/more/rooms.jpg' },
  { key: 'xmas', label: 'Christmas Lights', img: '/img/more/christmas.jpg' },
];

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29148-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}
async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await sleep(200);
  return { ctx, page, errors };
}

test('More hub: no heading, large artwork cards (2 + 2 + a wide Weather banner) with centered text and no icons, fit the Fire pane', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const lights = await page.evaluate(() => {
      const el = document.querySelector('.cp-grid .cp-room');
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, t: r.top };
    });
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-morehub .cp-mcard');
    await sleep(200);

    const hub = await page.evaluate(() => {
      const main = document.querySelector('.cp-main');
      const grid = document.querySelector('.cp-morehub');
      const cards = [...document.querySelectorAll('.cp-morehub .cp-mcard')].map((el) => {
        const r = el.getBoundingClientRect();
        const im = el.querySelector('.cp-mcard-img');
        const lbl = el.querySelector('.cp-mcard-lbl');
        const b = el.querySelector('b');
        const lb = lbl ? lbl.getBoundingClientRect() : null;
        const bb = b ? b.getBoundingClientRect() : null;
        const cs = getComputedStyle(lbl || el);
        return {
          key: el.dataset.hub,
          label: (b && b.textContent) || '',
          img: im ? getComputedStyle(im).backgroundImage : '',
          svg: el.querySelectorAll('svg').length,
          l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height,
          cx: r.left + r.width / 2, cy: r.top + r.height / 2,
          textCx: bb ? bb.left + bb.width / 2 : null,
          textCy: bb ? bb.top + bb.height / 2 : null,
          alignItems: cs.alignItems,
          justifyContent: cs.justifyContent,
        };
      });
      const g = grid.getBoundingClientRect();
      const m = main.getBoundingClientRect();
      return {
        cards,
        heading: !!document.querySelector('.cp-main h1, .cp-main .cp-title'),
        text: (main.innerText || '').trim(),
        navSvg: document.querySelectorAll('.cp-nav svg').length,
        grid: { l: g.left, t: g.top, r: g.right, b: g.bottom, w: g.width, h: g.height, scroll: grid.scrollHeight, client: grid.clientHeight },
        main: { l: m.left, t: m.top, r: m.right, b: m.bottom },
        vh: innerHeight,
        vw: innerWidth,
      };
    });

    assert.equal(hub.heading, false, 'no More heading');
    assert.ok(!/\bMore\b/.test(hub.text.split('\n')[0] || ''), 'the first line is not a More title');
    // v2.9.167: a fifth card, Weather, is the wide banner under the 2x2 (its own checks are in v29167-browser.test.js).
    assert.equal(hub.cards.length, 5, 'five More cards');
    assert.deepEqual(hub.cards.map((c) => c.key), [...WANT.map((c) => c.key), 'weather']);
    assert.deepEqual(hub.cards.map((c) => c.label), [...WANT.map((c) => c.label), 'Weather']);
    assert.ok(hub.navSvg >= 5, 'sidebar nav icons are unchanged');
    assert.ok(hub.grid.scroll <= hub.grid.client + 1, 'More grid does not scroll');

    for (const want of WANT) {
      const c = hub.cards.find((x) => x.key === want.key);
      assert.ok(c, `${want.label} is present`);
      assert.match(c.img, new RegExp(want.img.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${want.label} has its own artwork`);
      assert.equal(c.svg, 0, `${want.label} has no icon, only text`);
      assert.ok(Math.abs(c.w - lights.w) <= 1 && Math.abs(c.h - lights.h) <= 1, `${want.label} ${c.w.toFixed(1)}x${c.h.toFixed(1)} != Lights ${lights.w.toFixed(1)}x${lights.h.toFixed(1)}`);
      assert.ok(c.l >= hub.main.l - 1 && c.r <= hub.main.r + 1 && c.t >= -1 && c.b <= VH + 1, `${want.label} stays inside the pane`);
      assert.equal(c.alignItems, 'center', `${want.label} label is vertically centered`);
      assert.equal(c.justifyContent, 'center', `${want.label} label is horizontally centered`);
      assert.ok(Math.abs(c.textCx - c.cx) <= 4, `${want.label} text is centered horizontally`);
      assert.ok(Math.abs(c.textCy - c.cy) <= 6, `${want.label} text is centered vertically`);
    }

    // The 2x2 is balanced: two columns, two rows, similar sizes, no overlaps.
    const [a, b, c, d, wx] = hub.cards;
    assert.ok(wx.t > c.b + 4 && wx.b <= VH + 1 && wx.l <= a.l + 2 && wx.r >= b.r - 2, 'the Weather banner spans both columns under the grid');
    assert.ok(Math.abs(a.t - b.t) <= 2 && Math.abs(c.t - d.t) <= 2, 'two even rows');
    assert.ok(Math.abs(a.t - lights.t) <= 2, `More first row top ${a.t} vs Lights ${lights.t}`);
    assert.ok(Math.abs(a.l - c.l) <= 2 && Math.abs(b.l - d.l) <= 2, 'two even columns');
    assert.ok(a.b < c.t - 4 && b.b < d.t - 4, 'rows do not overlap');
    assert.ok(a.r < b.l - 4 && c.r < d.l - 4, 'columns do not overlap');

    for (const want of [...WANT, { img: '/img/more/weather.jpg' }]) {
      const r = await page.request.get(`${s.url}${want.img}`);
      assert.equal(r.status(), 200, `${want.img} is served`);
      assert.match(r.headers()['content-type'] || '', /image\/jpeg/i);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
