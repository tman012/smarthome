'use strict';
// v2.9.160 on the Fire tablet (853x533 @1.5x):
// When a room is open, compact left-column room tile titles are ~31% smaller
// than the main Lights grid (18u vs 26u) and fit on one line with clean padding.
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
const u = Math.min(VW / 1280, VH / 800);
const MAIN_TITLE_U = 26;
const COMPACT_TITLE_U = 18;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29160-'));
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
  await sleep(250);
  return { ctx, page, errors };
}

function measureNames() {
  return [...document.querySelectorAll('.cp-grid .cp-room')].map((tile) => {
    const name = tile.querySelector('.cp-room-name');
    const tr = tile.getBoundingClientRect();
    const cs = getComputedStyle(name);
    const range = document.createRange();
    range.selectNodeContents(name);
    const text = range.getBoundingClientRect();
    return {
      key: tile.dataset.room,
      label: (name.textContent || '').trim(),
      fontSize: parseFloat(cs.fontSize),
      whiteSpace: cs.whiteSpace,
      padL: parseFloat(cs.paddingLeft),
      padR: parseFloat(cs.paddingRight),
      tileW: tr.width,
      textW: text.width,
      insetL: text.left - tr.left,
      insetR: tr.right - text.right,
      overflow: name.scrollWidth > name.clientWidth + 1,
    };
  });
}

test('compact room-open tile titles are smaller than the main Lights grid and fit inside the tile', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const mainWant = MAIN_TITLE_U * u;
    const compactWant = COMPACT_TITLE_U * u;

    const main = await page.evaluate(measureNames);
    assert.ok(main.length >= 6, `main grid has rooms (${main.length})`);
    for (const c of main) {
      assert.ok(Math.abs(c.fontSize - mainWant) <= 1, `${c.label} main title stays ${MAIN_TITLE_U}u (${c.fontSize.toFixed(2)}px, want ${mainWant.toFixed(2)}px)`);
    }

    const openSel = await page.evaluate(() => {
      const prefer = ['basement', 'kitchen', 'family_room'];
      for (const k of prefer) {
        if (document.querySelector(`.cp-room[data-room="${k}"]`)) return `.cp-room[data-room="${k}"]`;
      }
      return '.cp-grid .cp-room';
    });
    await page.click(openSel);
    await page.waitForSelector('.cp-root.detail .cp-room.sel');
    await sleep(200);

    const compact = await page.evaluate(measureNames);
    assert.ok(compact.length >= 6, `compact column has rooms (${compact.length})`);
    const long = compact.filter((c) => /Master Bedroom|Family Room|Mikey|Emmie|Living Room/.test(c.label));
    assert.ok(long.length >= 1, `long room names are present (${compact.map((c) => c.label).join(', ')})`);

    for (const c of compact) {
      assert.ok(Math.abs(c.fontSize - compactWant) <= 1, `${c.label} compact title is ${COMPACT_TITLE_U}u (${c.fontSize.toFixed(2)}px, want ${compactWant.toFixed(2)}px)`);
      assert.ok(c.fontSize <= main[0].fontSize * 0.75, `${c.label} compact ${c.fontSize.toFixed(2)}px is noticeably smaller than main ${main[0].fontSize.toFixed(2)}px`);
      assert.equal(c.whiteSpace, 'nowrap', `${c.label} stays on a single line`);
      assert.equal(c.overflow, false, `${c.label} does not overflow its tile (text ${c.textW.toFixed(1)}px in ${c.tileW.toFixed(1)}px)`);
      assert.ok(c.insetL >= 8, `${c.label} has left breathing room (${c.insetL.toFixed(1)}px)`);
      assert.ok(c.insetR >= 8, `${c.label} has right breathing room (${c.insetR.toFixed(1)}px)`);
    }

    // Closing the detail panel (click the already-selected room again, or the
    // empty column) is not required; re-check that leaving detail restores 26u
    // by going back to the grid via the same root without .detail.
    await page.evaluate(() => {
      const root = document.querySelector('.cp-root.detail');
      if (root) root.classList.remove('detail');
    });
    await sleep(50);
    const restored = await page.evaluate(measureNames);
    for (const c of restored) {
      assert.ok(Math.abs(c.fontSize - mainWant) <= 1, `${c.label} main title is unchanged after leaving compact (${c.fontSize.toFixed(2)}px)`);
    }

    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
