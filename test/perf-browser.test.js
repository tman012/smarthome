'use strict';
// The low-end pass (v2.7.6): the CSS stays flat, a press shows on the first frame, popup code is not on the way to the first
// paint, state events are coalesced per frame, and cameras stop behind a popup. Browser parts are skipped without
// playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openHomeMenu } = require('./helpers');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const PUBLIC = path.join(__dirname, '..', 'public');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const css = fs.readFileSync(path.join(PUBLIC, 'css', 'app.css'), 'utf8') + fs.readFileSync(path.join(PUBLIC, 'css', 'pin.css'), 'utf8');

test('the stylesheets have no CSS filter, no will-change and no backdrop-filter: the glass is a pre-blurred picture', () => {
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /(^|[;{\s])filter\s*:/);
  assert.doesNotMatch(css, /will-change/);
});

test('shadows are small: no blur past 24px, no text-shadow blur past 8px', () => {
  for (const m of css.matchAll(/(?<![-\w])box-shadow\s*:\s*([^;}]+)/g)) {
    for (const layer of m[1].split(/,(?![^(]*\))/)) {
      const nums = [...layer.replace(/rgba?\([^)]*\)/g, '').matchAll(/-?\d+(?:\.\d+)?px/g)].map((x) => parseFloat(x[0]));
      if (nums.length >= 3 && !/inset/.test(layer)) assert.ok(nums[2] <= 24, `box-shadow blur in ${layer.trim()}`);
    }
  }
  for (const m of css.matchAll(/text-shadow\s*:\s*([^;}]+)/g)) {
    const nums = [...m[1].replace(/rgba?\([^)]*\)/g, '').matchAll(/-?\d+(?:\.\d+)?px/g)].map((x) => parseFloat(x[0]));
    if (nums.length >= 3) assert.ok(nums[2] <= 8, `text-shadow blur in ${m[1]}`);
  }
});

test('only transform and opacity animate (visibility is allowed for the sidebar slide)', () => {
  for (const m of css.matchAll(/(?<![-\w])transition\s*:\s*([^;}]+)/g)) {
    for (const part of m[1].split(/,(?![^(]*\))/)) {
      const prop = part.trim().split(/\s+/)[0];
      // One exception: the details plot opens smoothly on a tap (a single short text block, never during a scroll).
      const sel = css.slice(css.lastIndexOf('}', m.index) + 1, css.indexOf('{', css.lastIndexOf('}', m.index) + 1)).trim();
      if (prop === 'max-height' && /^\.md-plot\b/.test(sel)) continue;
      assert.match(prop, /^(transform|translate|opacity|visibility|none|0s)$/, `transition on ${prop}`);
    }
  }
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^}]*\})*)\}/g)) {
    assert.doesNotMatch(m[2].replace(/(transform|opacity)\s*:/g, ''), /[a-z-]+\s*:/, `keyframes ${m[1]} animate more than transform and opacity`);
  }
});

test('every pressed style written for :active is also written for the data-pr mark', () => {
  const active = fs.readFileSync(path.join(PUBLIC, 'css', 'app.css'), 'utf8').split('\n').filter((l) => /:active/.test(l));
  assert.ok(active.length >= 15);
  for (const l of active) assert.match(l, /\[data-pr\]/, l.slice(0, 80));
});

test('the Home page loads no popup code: Music, lists and details come in after the first paint', () => {
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    const src = fs.readFileSync(path.join(PUBLIC, 'js', f), 'utf8');
    for (const m of src.matchAll(/^import[^;]*?from '\.\/([\w-]+\.js)'/gm)) walk(m[1]);
  };
  walk('app.js');
  for (const f of ['audio.js', 'sheets.js', 'lists.js', 'nowplaying.js', 'nowkit.js', 'library.js', 'playto.js', 'playing.js', 'controls.js']) assert.ok(!seen.has(f), `${f} is on the first-paint path`);
  const sw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
  for (const f of ['press.js', 'lazy.js']) assert.ok(sw.includes(`/js/${f}`), `${f} is precached`);
});

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(url, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, serviceWorkers: 'block', timezoneId: 'America/New_York', locale: 'en-US', ...opts });
  const page = await ctx.newPage();
  const errors = []; const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname + new URL(r.url()).search));
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, requests };
}

const touch = async (cdp, type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
const centerOf = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
const nextFrame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));

test('a touch marks the control pressed on the first frame, and a drag or a release takes the mark off', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors } = await open(s.url);
  const cdp = await ctx.newCDPSession(page);
  const sel = '.gang[data-id="light.kitchen_table_light"] .tz';
  const { x, y } = await centerOf(page, sel);
  await touch(cdp, 'touchStart', x, y);
  await nextFrame(page);
  assert.equal(await page.$eval(sel, (e) => e.hasAttribute('data-pr')), true);
  assert.equal(await page.$eval(`${sel} ~ .pd`, (e) => getComputedStyle(e).transform), 'matrix(0.992, 0, 0, 0.992, 0, 0)', 'the paddle is pressed at once, no transition');
  await touch(cdp, 'touchEnd');
  await nextFrame(page);
  assert.equal(await page.$eval(sel, (e) => e.hasAttribute('data-pr')), false);

  await openHomeMenu(page);
  await page.waitForSelector('.scrim.in .sheet.menu');
  await sleep(450);
  const pillSel = '.sheet.menu [data-pill="audio"]';
  const p = await centerOf(page, pillSel);
  await touch(cdp, 'touchStart', p.x, p.y);
  await nextFrame(page);
  assert.equal(await page.$eval(pillSel, (e) => e.hasAttribute('data-pr')), true, 'menu buttons show a pressed state too');
  for (let i = 1; i <= 6; i += 1) { await touch(cdp, 'touchMove', p.x, p.y + i * 12); await sleep(16); }
  await nextFrame(page);
  assert.equal(await page.$eval(pillSel, (e) => e.hasAttribute('data-pr')), false, 'a drag past the slop drops the mark');
  await touch(cdp, 'touchEnd');
  await sleep(400);
  assert.equal(await page.$('.sheet.audio'), null, 'a drag is not a tap');

  const t = await centerOf(page, pillSel);
  await touch(cdp, 'touchStart', t.x, t.y);
  await sleep(40);
  await touch(cdp, 'touchEnd');
  await page.waitForSelector('.sheet.audio');
  assert.deepEqual(errors, []);
  await ctx.close(); await s.close();
});

test('popup code is fetched after the first paint, and a tap on a pill opens the popup', { skip }, async () => {
  const s = await stack();
  const { ctx, page, errors, requests } = await open(s.url);
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/js\/nowplaying\.js/.test(e.name)), null, { timeout: 20000 });
  for (const f of ['lists', 'sheets', 'audio', 'nowplaying']) assert.ok(requests.includes(`/js/${f}.js`), `${f}.js was prefetched`);
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  await page.waitForSelector('.gang[data-id="light.kitchen_island_lights"]');
  assert.deepEqual(errors, []);
  await ctx.close(); await s.close();
});

test('a burst of state events repaints a paddle once per frame, not once per event', { skip }, async () => {
  const s = await stack();
  const { ctx, page } = await open(s.url);
  const id = 'light.kitchen_island_lights';
  await page.evaluate((i) => {
    window.__muts = 0;
    new MutationObserver((l) => { window.__muts += l.length; }).observe(document.querySelector(`.gang[data-id="${i}"]`), { childList: true, characterData: true, attributes: true, subtree: true });
  }, id);
  for (let n = 1; n <= 40; n += 1) s.mock.setState(id, { state: 'on', attributes: { brightness: 10 + n * 5 } });
  await sleep(1200);
  const muts = await page.evaluate(() => window.__muts);
  const lvl = await page.$eval(`.gang[data-id="${id}"] .sl`, (e) => e.getAttribute('aria-valuenow'));
  assert.equal(lvl, String(Math.round(((10 + 40 * 5) / 255) * 100)), 'the last value wins');
  assert.ok(muts >= 1 && muts <= 12, `${muts} paints for 40 events`);
  await ctx.close(); await s.close();
});

test('cameras load only while the Cameras popup is open: none on Home, none after it closes', { skip }, async () => {
  const s = await stack();
  const { ctx, page, requests } = await open(s.url);
  const stills = () => requests.filter((r) => /^\/api\/camera\/[^/?]+\?t=/.test(r)).length;
  await sleep(3000);
  assert.equal(stills(), 0, 'Home fetches no camera picture');
  await openPill(page, 'cameras');
  await page.waitForSelector('.sheet.cams');
  await page.waitForFunction(() => document.querySelectorAll('.sheet.cams .cm.ok').length >= 2, null, { timeout: 15000 });
  assert.ok(stills() > 0, 'the pictures load in the popup');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  await sleep(1500);
  const after = stills();
  await sleep(9000);
  assert.equal(stills(), after, 'no picture is fetched once the popup is closed');
  await ctx.close(); await s.close();
});
