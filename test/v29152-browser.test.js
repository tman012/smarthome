'use strict';
// v2.9.152 on the Fire tablet (853x533 @1.5x):
// - The playing title under the TV remote is ~24% smaller (26u, was 34u).
// - The YouTube / Plex (and other) app icon sits in the top-left of the TV screen,
//   not next to the Playing pill above it.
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
const TITLE_U = 26;
const OLD_TITLE_U = 34;
const SUB_U = 14;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29152-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

function playingPayload({ app, ab, title, sub }) {
  return {
    ok: true, room: 'family_room', name: 'Family Room', kind: 'android',
    caps: {
      on: true, vol: '50', muted: false, dpad: true, power: true,
      ok: ['power', 'up', 'down', 'left', 'right', 'ok', 'vol_up', 'vol_down', 'mute', 'back', 'home', 'menu'],
      apps: [{ k: 'youtube', name: 'YouTube', ab: 'yt' }, { k: 'plex', name: 'Plex', ab: 'px' }],
    },
    card: { state: 'playing', title, sub, app, ab, art: '', pos: 120, dur: 3600 },
  };
}

async function stubControl(page, card) {
  await page.unroute('**/api/tvs/control**').catch(() => {});
  await page.route('**/api/tvs/control**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(playingPayload(card)) });
  });
}

async function openRemote(s, card) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await stubControl(page, card);
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-mcard[data-hub="tvs"]');
  await page.click('.cp-mcard[data-hub="tvs"]');
  await page.waitForSelector('.sheet.hub.tvs .tvc-grid .tvc, .sheet.hub.tvs [data-room]');
  const sel = await page.evaluate(() => {
    const fam = document.querySelector('.tvc[data-room="family_room"]');
    return fam ? '.tvc[data-room="family_room"]' : '.tvc, [data-room]';
  });
  await page.click(sel);
  await page.waitForSelector('.sheet.hub.tvr .tvr-np h1, .sheet.hub.tvr .tvc-screen');
  await page.waitForFunction((t) => (document.querySelector('.tvr-np h1') || {}).textContent === t, card.title);
  await sleep(200);
  return { ctx, page, errors };
}

function measure(page) {
  return page.evaluate(() => {
    const bx = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const title = document.querySelector('.tvr-np h1');
    const sub = document.querySelector('.tvr-np .sub');
    const screen = document.querySelector('.tvr-tv .tvc-screen');
    const frame = document.querySelector('.tvr-tv .tvc-frame');
    const chip = document.querySelector('.tvr-chip');
    const inTv = document.querySelector('.tvr-tv .tvr-src.in-tv, .tvc-screen .tvr-src');
    const inChip = document.querySelector('.tvr-chip .tvr-src, .tvr-chip .tvc-ab');
    const icon = inTv && inTv.querySelector('.tvc-ab');
    return {
      title: title ? title.textContent : '',
      titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
      subSize: sub ? parseFloat(getComputedStyle(sub).fontSize) : 0,
      screen: bx(screen),
      frame: bx(frame),
      chip: bx(chip),
      chipHasIcon: !!inChip,
      chipText: chip ? (chip.textContent || '').trim() : '',
      icon: bx(inTv),
      iconClass: icon ? icon.className : '',
      iconLabel: inTv ? inTv.getAttribute('aria-label') : '',
    };
  });
}

test('playing title is ~24% smaller, and the YouTube icon sits in the top-left of the TV — not next to Playing', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openRemote(s, {
      app: 'YouTube', ab: 'yt',
      title: 'Joe Rogan Experience #2590 - Helen...',
      sub: 'The Joe Rogan Experience',
    });
    const m = await measure(page);
    assert.equal(m.title, 'Joe Rogan Experience #2590 - Helen...');
    assert.ok(Math.abs(m.titleSize - TITLE_U * u) <= 1, `title ${m.titleSize.toFixed(2)}px should be ${ (TITLE_U * u).toFixed(2)}px (26u)`);
    assert.ok(m.titleSize < OLD_TITLE_U * u - 2, `title ${m.titleSize.toFixed(2)}px is smaller than the old 34u (${(OLD_TITLE_U * u).toFixed(2)}px)`);
    assert.ok(Math.abs(m.subSize - SUB_U * u) <= 1, `subtitle ${m.subSize.toFixed(2)}px should be ${(SUB_U * u).toFixed(2)}px (14u)`);
    assert.match(m.chipText, /^Playing$/);
    assert.equal(m.chipHasIcon, false, 'Playing pill has no app icon beside it');
    assert.ok(m.icon, 'app icon is present');
    assert.match(m.iconClass, /\byt\b/, 'YouTube badge class');
    assert.equal(m.iconLabel, 'YouTube');
    assert.ok(m.icon.l >= m.screen.l - 0.5 && m.icon.r <= m.screen.r + 0.5 && m.icon.t >= m.screen.t - 0.5 && m.icon.b <= m.screen.b + 0.5, `icon ${JSON.stringify(m.icon)} is inside the TV screen ${JSON.stringify(m.screen)}`);
    assert.ok(m.icon.t - m.screen.t >= 6 && m.icon.t - m.screen.t <= 18, `icon top inset ${ (m.icon.t - m.screen.t).toFixed(1)}px is ~10–12px`);
    assert.ok(m.icon.l - m.screen.l >= 6 && m.icon.l - m.screen.l <= 18, `icon left inset ${ (m.icon.l - m.screen.l).toFixed(1)}px is ~10–12px`);
    assert.ok(m.icon.t < m.screen.t + m.screen.h * 0.35, 'icon is in the upper portion of the TV');
    assert.ok(m.icon.l < m.screen.l + m.screen.w * 0.35, 'icon is in the left portion of the TV');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the Plex icon also sits in the top-left of the TV screen, not in the Playing bar', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openRemote(s, {
      app: 'Plex', ab: 'px',
      title: 'The Dark Knight',
      sub: 'Christopher Nolan',
    });
    const m = await measure(page);
    assert.equal(m.title, 'The Dark Knight');
    assert.ok(Math.abs(m.titleSize - TITLE_U * u) <= 1, `title ${m.titleSize.toFixed(2)}px should be 26u`);
    assert.equal(m.chipHasIcon, false, 'Playing pill has no Plex icon beside it');
    assert.match(m.chipText, /^Playing$/);
    assert.match(m.iconClass, /\bpx\b/, 'Plex badge class');
    assert.equal(m.iconLabel, 'Plex');
    assert.ok(m.icon.l >= m.screen.l - 0.5 && m.icon.r <= m.screen.r + 0.5 && m.icon.t >= m.screen.t - 0.5 && m.icon.b <= m.screen.b + 0.5, 'Plex icon is inside the TV screen');
    assert.ok(m.icon.t - m.screen.t >= 6 && m.icon.t - m.screen.t <= 18);
    assert.ok(m.icon.l - m.screen.l >= 6 && m.icon.l - m.screen.l <= 18);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
