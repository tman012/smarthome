'use strict';
// v2.9.149: the left sidebar auto-hides and comes back on presence (binary_sensor.fire_tablet_motion), a screensaver
// wake (switch.fire_tablet_screensaver on -> off), or a tap. The 3-minute hold is shortened to HOLD ms here through
// window.__SH_SIDEBAR_HOLD_MS so the suite does not wait three real minutes.
// v2.9.150: Fully isInScreensaver poll + bind() strings reveal instantly even while HA still says the saver is on.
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
const SCREEN = 'switch.fire_tablet_screensaver';
const MOTION = 'binary_sensor.fire_tablet_motion';
const HOLD = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

function addEntity(fx, entity_id, state, attributes = {}) {
  const now = new Date().toISOString();
  fx.states = [...(fx.states || []), { entity_id, state, attributes: { friendly_name: entity_id, ...attributes }, last_changed: now, last_updated: now }];
}

async function stack({ screensaver = 'off', motion = 'off' } = {}) {
  const fixtures = withLiveShape(makeStateFixtures());
  addEntity(fixtures, SCREEN, screensaver);
  addEntity(fixtures, MOTION, motion, { device_class: 'motion' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29149-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

async function open(s, hold = HOLD) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((ms) => { window.__SH_SIDEBAR_HOLD_MS = ms; }, hold);
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room') && window.__shSidebar);
  return { ctx, page, errors };
}


async function openWithFully(s, { hold = HOLD, wake = 2500, inScreensaver = true } = {}) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(({ hold, wake, inScreensaver }) => {
    window.__SH_SIDEBAR_HOLD_MS = hold;
    window.__SH_SIDEBAR_LOCAL_WAKE_MS = wake;
    let inS = !!inScreensaver;
    const binds = {};
    window.fully = {
      isInScreensaver() { return inS; },
      bind(ev, script) { binds[ev] = script; },
      __setInS(v) { inS = !!v; },
      __fire(ev) {
        const h = binds[ev];
        if (typeof h === 'function') h();
        else if (typeof h === 'string') (0, eval)(h);
      },
      __binds: binds,
    };
  }, { hold, wake, inScreensaver });
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room') && window.__shSidebar);
  return { ctx, page, errors };
}

const isHidden = (page) => page.evaluate(() => document.documentElement.classList.contains('cp-side-hidden'));
const sideBox = (page) => page.evaluate(() => {
  const r = document.querySelector('.cp-side').getBoundingClientRect();
  const cs = getComputedStyle(document.querySelector('.cp-side'));
  return { l: r.left, r: r.right, vis: cs.visibility, op: Number(cs.opacity), pe: cs.pointerEvents };
});
async function waitHidden(page, want, timeout = 6000) {
  await page.waitForFunction((w) => document.documentElement.classList.contains('cp-side-hidden') === w, want, { timeout });
}

test('presence turning on reveals the sidebar and keeps it open past the hold while presence stays on', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.equal(await isHidden(page), false, 'a fresh load starts revealed');
    await waitHidden(page, true); // nobody around: hides after the hold
    await sleep(600); // the 320ms slide finishes
    const b = await sideBox(page);
    assert.ok(b.r <= 1 && b.vis === 'hidden' && b.pe === 'none', `hidden sidebar is off screen and inert: ${JSON.stringify(b)}`);

    s.mock.setState(MOTION, { state: 'on' });
    await waitHidden(page, false);
    await sleep(900); // transition settles
    const shown = await sideBox(page);
    assert.ok(shown.l >= -1 && shown.r > 100 && shown.vis === 'visible' && shown.op > 0.95, `revealed: ${JSON.stringify(shown)}`);
    await sleep(HOLD + 700); // longer than a whole hold, presence still on
    assert.equal(await isHidden(page), false, 'stays open while presence is on');

    s.mock.setState(MOTION, { state: 'off' });
    await sleep(HOLD * 0.5);
    assert.equal(await isHidden(page), false, 'still open inside the hold after presence ends');
    await waitHidden(page, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a screensaver wake (on -> off) reveals the sidebar, it hides after the hold, and the saver coming on hides it at once', { skip }, async () => {
  const s = await stack({ screensaver: 'on' });
  try {
    const { ctx, page, errors } = await open(s);
    await waitHidden(page, true, 3000); // loaded with the saver on and nobody present: starts hidden
    const t0 = Date.now();
    s.mock.setState(SCREEN, { state: 'off' });
    await waitHidden(page, false);
    await sleep(HOLD * 0.5);
    assert.equal(await isHidden(page), false, 'open inside the hold');
    await waitHidden(page, true);
    assert.ok(Date.now() - t0 >= HOLD - 100, 'did not hide before the hold ran out');

    s.mock.setState(SCREEN, { state: 'off' }); // already off
    s.mock.setState(MOTION, { state: 'on' });
    await waitHidden(page, false);
    s.mock.setState(MOTION, { state: 'off' });
    await sleep(300);
    assert.equal(await isHidden(page), false, 'presence just ended, hold running');
    s.mock.setState(SCREEN, { state: 'on' });
    await waitHidden(page, true, 1500); // saver on and nobody present: hides immediately, long before the hold
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the saver coming on does not hide the sidebar while presence is on', { skip }, async () => {
  const s = await stack({ motion: 'on' });
  try {
    const { ctx, page, errors } = await open(s);
    s.mock.setState(SCREEN, { state: 'on' });
    await sleep(HOLD + 600);
    assert.equal(await isHidden(page), false, 'someone is standing there');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap while hidden reveals the sidebar, still reaches the room card, and restarts the countdown', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await waitHidden(page, true);
    await sleep(500);
    const card = await page.evaluate(() => {
      const el = document.querySelector('.cp-grid .cp-room');
      const r = el.getBoundingClientRect();
      return { key: el.dataset.room, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    assert.ok(card.key);
    await page.mouse.click(card.x, card.y);
    await waitHidden(page, false, 1500);
    await page.waitForFunction((k) => (document.querySelector(`.cp-room[data-room="${k}"]`) || {}).classList.contains('sel'), card.key);
    await sleep(500); // finger lifted, pane re-shrinks beside the sidebar
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('cp-pane-full')), false);

    await sleep(HOLD * 0.6);
    const tapAgain = await page.evaluate(() => { const r = document.querySelector('.cp-main').getBoundingClientRect(); return { x: r.right - 10, y: r.bottom - 10 }; });
    await page.mouse.click(tapAgain.x, tapAgain.y); // restarts the countdown
    await sleep(HOLD * 0.6); // 1.2 x HOLD since reveal but only 0.6 x since the last tap
    assert.equal(await isHidden(page), false, 'a later tap pushed the hide back');
    await waitHidden(page, true);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('hidden: the Lights grid grows to the full width, stays centered, and nothing overflows', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, 60000);
    const measure = () => page.evaluate(() => {
      const main = document.querySelector('.cp-main').getBoundingClientRect();
      const grid = document.querySelector('.cp-grid');
      const g = grid.getBoundingClientRect();
      const cards = [...document.querySelectorAll('.cp-grid .cp-room')].map((e) => e.getBoundingClientRect());
      return {
        mainL: main.left, mainW: main.width, gridL: g.left, gridR: g.right, gridCx: g.left + g.width / 2,
        cardMinL: Math.min(...cards.map((c) => c.left)), cardMaxR: Math.max(...cards.map((c) => c.right)),
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        mainOverflow: document.querySelector('.cp-main').scrollWidth - document.querySelector('.cp-main').clientWidth,
      };
    });
    await sleep(500);
    const withSide = await measure();
    assert.ok(withSide.mainL > 100, `pane sits beside the sidebar: ${withSide.mainL}`);

    await page.evaluate(() => window.__shSidebar.setHoldMs(400));
    await waitHidden(page, true);
    await sleep(700); // 320ms slide
    const full = await measure();
    assert.ok(Math.abs(full.mainL) < 1 && Math.abs(full.mainW - 853) < 1, `pane is full width: ${JSON.stringify(full)}`);
    assert.ok(Math.abs(full.gridCx - 853 / 2) < 3, `grid centered in the full width: ${full.gridCx}`);
    assert.ok(full.cardMinL >= 0 && full.cardMaxR <= 853, 'cards stay on screen');
    assert.ok(full.sw <= full.cw && full.gridL >= 0 && full.gridR <= 853, `no overflow: ${JSON.stringify({ full, withSide })}`);
    assert.ok(full.gridR - full.gridL >= withSide.gridR - withSide.gridL - 1, 'grid is not narrower than with the sidebar');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Fully isInScreensaver() going true→false reveals the sidebar in under 500ms even while HA still says the saver is on', { skip }, async () => {
  const s = await stack({ screensaver: 'on', motion: 'off' });
  try {
    const { ctx, page, errors } = await openWithFully(s, { wake: 2500 });
    await waitHidden(page, true, 4000);
    await sleep(200);
    const t0 = Date.now();
    await page.evaluate(() => window.fully.__setInS(false));
    await waitHidden(page, false, 500);
    const dt = Date.now() - t0;
    assert.ok(dt < 500, `revealed in ${dt}ms, expected <500ms`);
    // Stale HA "on" must not hide it again during the local-wake window.
    s.mock.setState(SCREEN, { state: 'on' });
    await sleep(900);
    assert.equal(await isHidden(page), false, 'stale HA screensaver:on did not re-hide the sidebar');
    s.mock.setState(SCREEN, { state: 'on' });
    await sleep(900);
    assert.equal(await isHidden(page), false, 'still open after another lagged HA on event');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('fully.bind onScreensaverStop and onMotion still reveal instantly after forecast.js hookFully runs', { skip }, async () => {
  const s = await stack({ screensaver: 'on', motion: 'off' });
  try {
    const { ctx, page, errors } = await openWithFully(s, { wake: 2500 });
    await waitHidden(page, true, 4000);
    const bound = await page.evaluate(() => {
      if (window.__shForecast && typeof window.__shForecast.hookFully === 'function') window.__shForecast.hookFully();
      if (window.__shSidebar && typeof window.__shSidebar.hookFully === 'function') window.__shSidebar.hookFully();
      const b = window.fully.__binds || {};
      return {
        stop: String(b.onScreensaverStop || ''),
        motion: String(b.onMotion || ''),
        forecast: !!(window.__shForecast && window.__shForecast.hookFully),
      };
    });
    assert.ok(bound.forecast, 'forecast.js hookFully is available');
    assert.match(bound.stop, /__shFullyEvent/, `onScreensaverStop bind is a live JS string: ${bound.stop}`);
    assert.match(bound.motion, /__shFullyEvent/, `onMotion bind is a live JS string: ${bound.motion}`);

    const t0 = Date.now();
    await page.evaluate(() => window.fully.__fire('onScreensaverStop'));
    await waitHidden(page, false, 500);
    assert.ok(Date.now() - t0 < 500, 'onScreensaverStop revealed instantly after forecast hookFully');

    // After the local-wake window ends, HA still saying "on" hides the sidebar again; onMotion must bring it back instantly.
    await waitHidden(page, true, 4000);
    await page.evaluate(() => {
      window.__shSidebar.setLocalWakeMs(2500);
      window.fully.__fire('onMotion');
    });
    await waitHidden(page, false, 500);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('More hub cards are the same size as the main Lights room cards, with or without the sidebar', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, 60000);
    await sleep(400);
    const measureLights = () => page.evaluate(() => {
      const el = document.querySelector('.cp-grid .cp-room');
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, t: r.top, l: r.left };
    });
    const measureMore = () => page.evaluate(() => {
      const cards = [...document.querySelectorAll('.cp-morehub .cp-mcard')].map((el) => {
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, t: r.top, l: r.left, r: r.right, b: r.bottom, key: el.dataset.hub };
      });
      return { cards, vw: innerWidth, vh: innerHeight, hidden: document.documentElement.classList.contains('cp-side-hidden') };
    });

    const lights = await measureLights();
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-morehub .cp-mcard');
    await sleep(300);
    const shown = await measureMore();
    assert.equal(shown.cards.length, 4);
    for (const c of shown.cards) {
      assert.ok(Math.abs(c.w - lights.w) <= 1, `${c.key} width ${c.w} != lights ${lights.w}`);
      assert.ok(Math.abs(c.h - lights.h) <= 1, `${c.key} height ${c.h} != lights ${lights.h}`);
      assert.ok(c.l >= -1 && c.r <= shown.vw + 1 && c.t >= -1 && c.b <= shown.vh + 1, `${c.key} stays on screen`);
    }
    // Two even columns, two rows, same as the Lights 2-col grid, first row lines up with Lights.
    assert.ok(Math.abs(shown.cards[0].t - shown.cards[1].t) <= 2);
    assert.ok(Math.abs(shown.cards[0].t - lights.t) <= 2, `More first row top ${shown.cards[0].t} vs Lights ${lights.t}`);

    // Hide the sidebar and confirm the cards keep the same height and stay centered without clipping.
    await page.evaluate(() => window.__shSidebar.setHoldMs(400));
    await waitHidden(page, true);
    await sleep(700);
    const hidden = await measureMore();
    assert.equal(hidden.hidden, true);
    for (const c of hidden.cards) {
      assert.ok(Math.abs(c.h - lights.h) <= 1, `${c.key} hidden-sidebar height ${c.h} != lights ${lights.h}`);
      assert.ok(c.l >= -1 && c.r <= hidden.vw + 1 && c.t >= -1 && c.b <= hidden.vh + 1, `${c.key} stays on screen with sidebar hidden`);
    }
    // Cards should grow only in width as the pane expands, and stay in two even columns.
    assert.ok(hidden.cards[0].w >= shown.cards[0].w - 1);
    assert.ok(Math.abs(hidden.cards[0].t - hidden.cards[1].t) <= 2);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
