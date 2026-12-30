'use strict';
// Swiping a sheet away on the phone, with real touches (CDP), so the browser's own scrolling takes part as it does under a finger.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };

let ha; let app; let base; let browser; let c; let p; let cdp; const errors = [];
before(async () => {
  if (skip) return;
  ha = await startMockHa({ simulate: false });
  app = createApp({ haUrl: ha.url, haToken: ha.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  p = await c.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${base}/mobile`);
  await p.waitForFunction(() => window.__shMobile && document.querySelector('.m-stage').children.length);
  cdp = await c.newCDPSession(p);
});
after(async () => { if (browser) await browser.close(); if (app) await app.close(); if (ha) await ha.close(); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
// by: how far down (or [right, down]); ms: how long the finger moves; hold: a rest before it lifts; mid: run halfway
async function swipe(x, y, by, { ms = 120, hold = 0, mid = null, end = 'touchEnd' } = {}) {
  const [dx, dy] = Array.isArray(by) ? by : [0, by];
  const n = Math.max(5, Math.round(ms / 14));
  await touch('touchStart', x, y);
  const t0 = Date.now(); const sent = []; // by the clock, not one after another: each send takes longer than a frame here
  for (let i = 1; i <= n; i++) {
    sent.push(touch('touchMove', x + (dx * i) / n, y + (dy * i) / n));
    if (mid && i === Math.ceil(n / 2)) await mid();
    await wait(Math.max(0, t0 + (ms * i) / n - Date.now()));
  }
  if (hold) { await Promise.all(sent); await wait(hold); }
  await touch(end);
}
const LONG = Array.from({ length: 40 }, (_, i) => `<button type="button" class="m-row" style="display:block;width:100%;height:56px">Row ${i}</button>`).join('');
const KINDS = { plain: {}, full: { full: true }, title: { luma: true }, room: { lumaPlay: true } };
const SEL = { plain: '.m-sheet', full: '.m-sheet', title: '.ld-card', room: '.lpb-sheet', page: '.m-page' };
async function open(kind) {
  await p.evaluate(() => { window.__shMobile.ctx.closeSheet(true); window.__shMobile.go('home'); });
  await p.evaluate(([k, o, html]) => {
    if (k === 'page') { window.__shMobile.go('smarthome', 'rooms'); return; }
    const s = window.__shMobile.ctx.openSheet({ title: 'Test', html, ...o });
    requestAnimationFrame(() => s.bg.classList.add('in'));
  }, [kind, KINDS[kind], LONG]);
  await p.waitForSelector(SEL[kind]);
  await wait(560);
  return p.evaluate((s) => document.querySelector(s).getBoundingClientRect().top, SEL[kind]);
}
const gone = (kind) => p.waitForSelector(SEL[kind], { state: 'detached', timeout: 1200 });
const top = (kind) => p.evaluate((s) => document.querySelector(s).getBoundingClientRect().top, SEL[kind]);

for (const kind of Object.keys(SEL)) {
  test(`${kind}: a quick flick closes it, from the notch and from its rows`, { skip }, async () => {
    for (const from of [12, 150]) {
      const y = await open(kind);
      await swipe(195, y + from, 65, { ms: 70 });
      await gone(kind);
    }
  });
  test(`${kind}: a slow pull past the mark closes it; a short one goes back`, { skip }, async () => {
    const y = await open(kind);
    await swipe(195, y + 150, 50, { ms: 300, hold: 150 });
    await wait(420);
    assert.ok(Math.abs(await top(kind) - y) < 1, 'back in place');
    await swipe(195, y + 150, 170, { ms: 400, hold: 150 });
    await gone(kind);
  });
  test(`${kind}: what is under the finger being redrawn does not lose the swipe`, { skip }, async () => {
    const y = await open(kind);
    await swipe(195, y + 150, 200, { ms: 250, mid: () => p.evaluate(([s, x, yy]) => { const t = document.elementFromPoint(x, yy); const box = document.querySelector(s); const row = t.closest('button') || t; if (row !== box) row.outerHTML = row.outerHTML; }, [SEL[kind], 195, y + 170]) });
    await gone(kind);
  });
  test(`${kind}: pulled while it is still coming in`, { skip }, async () => {
    const rest = await open(kind);
    await p.evaluate((s) => { const el = document.querySelector(s); el.animate([{ transform: 'translate3d(0,100%,0)' }, { transform: 'none' }], 900); }, SEL[kind]);
    await wait(500);
    const y = await top(kind);
    let at = 0;
    await swipe(195, y + 100, 200, { ms: 200, hold: 60, mid: async () => { await wait(400); at = await top(kind); } });
    assert.ok(at > rest + 60, `caught and held where it was (${rest}, ${at})`);
    await gone(kind);
  });
}

test('the sheet stays under the finger all the way, without a jump', { skip }, async () => {
  const y = await open('plain');
  const seen = [];
  await touch('touchStart', 195, y + 100);
  for (let i = 1; i <= 20; i++) { await touch('touchMove', 195, y + 100 + i * 10); await wait(20); seen.push(await top('plain') - y); }
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] - seen[i - 1] > 4 && seen[i] - seen[i - 1] < 16 || i < 3, `step ${i}: ${seen}`);
  assert.ok(seen[19] > 175, String(seen));
  await touch('touchEnd');
  await gone('plain');
});

test('a list scrolls first: its sheet moves only from the top; a sideways swipe never moves it', { skip }, async () => {
  const y = await open('plain');
  await swipe(195, y + 500, -300, { ms: 250, hold: 80 });
  await wait(300);
  assert.ok(await p.evaluate(() => document.querySelector('.m-sheet-body').scrollTop) > 100, 'scrolled');
  await swipe(195, y + 200, 90, { ms: 150, hold: 80 });
  await wait(300);
  assert.ok(Math.abs(await top('plain') - y) < 1);
  await p.evaluate(() => { document.querySelector('.m-sheet-body').scrollTop = 0; });
  await swipe(220, y + 200, [-60, 25], { ms: 90 }); // short: a long one is this browser's own Back or Forward
  await wait(300);
  assert.ok(Math.abs(await top('plain') - y) < 1);
});

test('one flick closes one sheet, and the next tap works at once', { skip }, async () => {
  await open('plain');
  await p.evaluate((html) => { window.__shMobile.ctx.openSheet({ title: 'Over', html, stack: true }); }, LONG);
  await wait(400);
  const y = await p.evaluate(() => [...document.querySelectorAll('.m-sheet')].pop().getBoundingClientRect().top);
  await swipe(195, y + 100, 80, { ms: 70 });
  await wait(500);
  assert.equal(await p.locator('.m-sheet').count(), 1);
  await p.touchscreen.tap(195, y + 12);
  await gone('plain');
});

test('nothing broke on the page', { skip }, () => { assert.deepEqual(errors, []); });
