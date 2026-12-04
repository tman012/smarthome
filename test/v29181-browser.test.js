'use strict';
// v2.9.181: the TVs page back header matches the other hub pages (Movies, Music) in size, weight and
// position, and is labeled "TVs" (no apostrophe). SHOT_DIR=<dir> writes the TVs page render.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = process.env.SHOT_DIR || '';
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, name) }) : null);
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  return startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-181-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
}
async function page0(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${s.port}/`);
  await page.waitForSelector('.cp-nav [data-tab="more"]');
  return { ctx, page, errors };
}
const headerOf = (sel) => {
  const el = document.querySelector(`${sel} > .hub-back`) || document.querySelector(`${sel} .hub-back`);
  if (!el) return null;
  const cs = getComputedStyle(el);
  const span = el.querySelector('span');
  const scs = span ? getComputedStyle(span) : cs;
  const r = el.getBoundingClientRect();
  return {
    text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
    label: ((span && (span.textContent || '')) || '').trim(),
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    letterSpacing: cs.letterSpacing,
    textTransform: cs.textTransform,
    spanTransform: scs.textTransform,
    fontFamily: cs.fontFamily,
    top: r.top,
    left: r.left,
    height: r.height,
  };
};

test('TVs header is "TVs" and matches Movies in size, weight and position; card room names are not oversized', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    // A reference header from another hub page.
    await page.click('.cp-nav [data-tab="media"]');
    await page.waitForSelector('.cp-mcard[data-hub="movies"]');
    await page.click('.cp-mcard[data-hub="movies"]');
    await page.waitForSelector('.sheet.hub.media .hub-back, .sheet.media .hub-back');
    await sleep(250);
    const movies = await page.evaluate(headerOf, '.sheet.media');
    assert.ok(movies, 'Movies has a back header');
    await shot(page, 'movies-header-v29181.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sheet.media, .sheet.hub.media'));

    await page.click('.cp-nav [data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="tvs"]');
    assert.equal(await page.textContent('.cp-mcard[data-hub="tvs"] b'), 'TVs');
    await page.click('.cp-mcard[data-hub="tvs"]');
    await page.waitForSelector('.sheet.hub.tvs .hub-back');
    await sleep(300);
    const tvs = await page.evaluate(headerOf, '.sheet.hub.tvs');
    console.log('v29181 headers', JSON.stringify({ tvs, movies }));
    assert.equal(tvs.label, 'TVs', 'label is TVs (no apostrophe)');
    assert.ok(!/TV['’]s/.test(tvs.label + tvs.text), 'no apostrophe in the header');
    assert.equal(tvs.spanTransform, 'none', 'TVs stays mixed case, not TVS');
    assert.equal(tvs.fontSize, movies.fontSize, `font-size ${tvs.fontSize} vs Movies ${movies.fontSize}`);
    assert.equal(tvs.fontWeight, movies.fontWeight, `font-weight ${tvs.fontWeight} vs Movies ${movies.fontWeight}`);
    assert.ok(Math.abs(tvs.top - movies.top) < 2, `top ${tvs.top} vs Movies ${movies.top}`);
    assert.ok(Math.abs(tvs.left - movies.left) < 2, `left ${tvs.left} vs Movies ${movies.left}`);
    // Room names on the TV cards should not exceed the Rooms-tile names.
    const names = await page.evaluate(() => {
      const r = (el) => ({ text: el && el.textContent.trim(), size: el ? parseFloat(getComputedStyle(el).fontSize) : 0, weight: el ? getComputedStyle(el).fontWeight : '' });
      const card = document.querySelector('.tvc-meta .r1 b');
      return { card: r(card) };
    });
    // Back to Rooms to compare a tile name. Close TVs first.
    await shot(page, 'tvs-page-v29181.png');
    assert.ok(names.card.size > 0, 'a TV card has a room name');
    // 21u vs the 26u room-tile name: card titles must stay at or under the tile size.
    const tilePx = await page.evaluate(() => {
      const probe = document.querySelector('.cp-room-name');
      return probe ? parseFloat(getComputedStyle(probe).fontSize) : 0;
    });
    if (tilePx) assert.ok(names.card.size <= tilePx + 0.5, `TV card name ${names.card.size}px vs room tile ${tilePx}px`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
