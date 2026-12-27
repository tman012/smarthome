'use strict';
// v2.9.183: every open-room slider track (Main, a single light, a fan) shares one width and the same left and right
// edges, at the full slider-column size (the width an Off "Table Light" already appeared to have). Labels cannot
// change that geometry. SHOT_DIR=<dir> writes the Kitchen render.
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
const DESK = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = process.env.SHOT_DIR || '';
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const s = await startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-183-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
  s.url = `http://127.0.0.1:${s.port}`;
  return s;
}
async function ready(s) {
  for (let i = 0; i < 80; i++) {
    const j = await (await fetch(`${s.url}/api/settings`)).json();
    if (j.settings && j.settings.rooms && j.settings.rooms.v3 === true) return j.settings;
    await sleep(80);
  }
  throw new Error('settings were not ready');
}
async function save(s, mut) {
  const st = await ready(s);
  mut(st);
  const r = await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  assert.ok(r.ok, `settings ${r.status}`);
}
async function openPage(s, view = FIRE) {
  const ctx = await browser.newContext(view);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/');
  await page.waitForSelector('.cp-room');
  await sleep(200);
  return { ctx, page, errors };
}

function kitchenItems(st) {
  const cfg = st.rooms.config.kitchen;
  cfg.items = [
    ...(cfg.items || []).filter((i) => !['light.kitchen_table_light', 'fan.kitchen_table'].includes(i.id) && !/vacuum/.test(i.id)),
    { id: 'light.kitchen_table_light' },
    { id: 'fan.kitchen_table', name: 'Ceiling Fan' },
  ];
  if (cfg.main && cfg.main.lights) cfg.main.lights = cfg.main.lights.filter((id) => id !== 'light.kitchen_table_light');
  if (cfg.whole) cfg.whole.exclude = [...new Set([...(cfg.whole.exclude || []), 'light.kitchen_table_light'])];
}
function familyItems(st, extraName) {
  const cfg = st.rooms.config.family_room;
  const lamp = extraName ? { id: 'light.family_room_lamp', name: extraName } : { id: 'light.family_room_lamp' };
  cfg.items = [...(cfg.items || []).filter((i) => !['light.family_room_lamp', 'fan.family_room_ceiling_fan'].includes(i.id)), lamp, { id: 'fan.family_room_ceiling_fan' }];
  if (cfg.main && cfg.main.lights) cfg.main.lights = cfg.main.lights.filter((id) => id !== 'light.family_room_lamp');
  if (cfg.whole) cfg.whole.exclude = [...new Set([...(cfg.whole.exclude || []), 'light.family_room_lamp'])];
}
function setKitchenStates(s) {
  s.mock.setState('light.kitchen_island_lights', { state: 'on', attributes: { brightness: Math.round(0.59 * 255), color_mode: 'brightness', supported_color_modes: ['brightness'] } });
  s.mock.setState('light.kitchen_table_light', { state: 'off', attributes: { brightness: 0, supported_color_modes: ['brightness'] } });
  s.mock.setState('fan.kitchen_table', { state: 'on', attributes: { percentage: 8, percentage_step: 8.33, supported_features: 49 } });
}
function setFamilyStates(s) {
  s.mock.setState('light.family_room_lamp', { state: 'off', attributes: { brightness: 0, supported_color_modes: ['brightness'] } });
  s.mock.setState('fan.family_room_ceiling_fan', { state: 'on', attributes: { percentage: 41.6, percentage_step: 8.33, supported_features: 49 } });
}

// v2.9.237: each control is a card along the bottom of the full-screen room; tracks match in width and height, not left edge
const measure = () => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { left: +r.left.toFixed(2), right: +r.right.toFixed(2), width: +r.width.toFixed(2), top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), cx: +(r.left + r.width / 2).toFixed(2) }; };
  return [...document.querySelectorAll('.cp-rows .cp-row')].filter((row) => row.querySelector('.cp-slider')).map((row) => {
    const track = box(row.querySelector('.cp-track'));
    const thumb = box(row.querySelector('.cp-thumb'));
    const slider = box(row.querySelector('.cp-slider'));
    const val = box(row.querySelector('.cp-val'));
    const tog = box(row.querySelector('.cp-tog'));
    const visLeft = Math.min(track.left, thumb.left);
    const visRight = Math.max(track.right, thumb.right);
    return {
      id: row.dataset.main ? 'main' : (row.dataset.id || ''),
      kind: row.classList.contains('cp-main-row') ? 'main' : (row.dataset.kind || 'light'),
      label: (row.querySelector('.cp-row-meta b') || {}).textContent.trim(),
      value: (row.querySelector('.cp-val') || {}).textContent.trim(),
      track, thumb, slider, val, tog,
      visLeft: +visLeft.toFixed(2), visRight: +visRight.toFixed(2), visWidth: +(visRight - visLeft).toFixed(2),
    };
  });
};
const get = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const aligned = (rows, keyLeft, keyWidth, eps = 0.5) => {
  const a = rows[0];
  return rows.every((x) => Math.abs(get(x, keyLeft) - get(a, keyLeft)) < eps && Math.abs(get(x, keyWidth) - get(a, keyWidth)) < eps);
};

test('Kitchen: Main, Ceiling Fan and Table Light (Off) share one track left and width; values centered; toggles line up', { skip }, async () => {
  const s = await stack();
  try {
    await ready(s);
    await save(s, kitchenItems);
    setKitchenStates(s);
    const { ctx, page, errors } = await openPage(s, FIRE);
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-rows .cp-slider');
    await page.waitForSelector('.cp-fan-row .cp-slider');
    await sleep(300);
    const rows = await page.evaluate(measure);
    assert.ok(rows.length >= 3, JSON.stringify(rows.map((r) => r.label)));
    assert.ok(rows.some((r) => r.kind === 'main'), 'Main is a slider row');
    assert.ok(rows.some((r) => /table light/i.test(r.label) && r.value === 'Off'), 'Table Light is Off');
    assert.ok(rows.some((r) => /ceiling fan/i.test(r.label)), 'Ceiling Fan is present');
    assert.ok(aligned(rows, 'track.top', 'track.width'), `tracks: ${JSON.stringify(rows.map((r) => [r.label, r.track.left, r.track.width]))}`);
    // The visual bar (track plus the thumb at either end) must also match, so an Off row cannot look wider.
    assert.ok(aligned(rows, 'track.top', 'visWidth'), `visual: ${JSON.stringify(rows.map((r) => [r.label, r.visLeft, r.visWidth, r.value]))}`);
    // The track is the full slider column (Table Light's previous visual width).
    for (const r of rows) {
      assert.ok(Math.abs(r.track.left - r.slider.left) < 0.6 && Math.abs(r.track.right - r.slider.right) < 0.6, `${r.label} track fills the slider`);
      assert.ok(Math.abs(r.val.cx - r.slider.cx) < 1.5 && r.val.top >= r.slider.bottom - 8, `${r.label} value centered under the slider`);
    }
    const tog0 = rows[0].tog.top;
    assert.ok(rows.every((r) => Math.abs(r.tog.top - tog0) < 0.6), 'v2.9.237: switches sit at one height (top right of each card)');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Family Room mixed rows, and a long label, keep the same track as Kitchen would', { skip }, async () => {
  const s = await stack();
  try {
    await ready(s);
    await save(s, (st) => familyItems(st, 'Super Long Pendant Light Name That Should Ellipsize'));
    setFamilyStates(s);
    const { ctx, page, errors } = await openPage(s, FIRE);
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-rows .cp-slider');
    await page.waitForSelector('.cp-fan-row .cp-slider');
    await sleep(300);
    const rows = await page.evaluate(measure);
    assert.ok(rows.length >= 3, JSON.stringify(rows.map((r) => r.label)));
    assert.ok(rows.some((r) => /pendant|lamp/i.test(r.label)), 'the long-named light is a row');
    assert.ok(aligned(rows, 'track.top', 'track.width'), `family tracks: ${JSON.stringify(rows.map((r) => [r.label, r.track.left, r.track.width]))}`);
    assert.ok(aligned(rows, 'track.top', 'visWidth'), `family visual: ${JSON.stringify(rows.map((r) => [r.label, r.visLeft, r.visWidth]))}`);
    const long = rows.find((r) => /pendant/i.test(r.label));
    const main = rows.find((r) => r.kind === 'main');
    assert.ok(long && main);
    assert.ok(Math.abs(long.track.top - main.track.top) < 0.5 && Math.abs(long.track.width - main.track.width) < 0.5);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Kitchen render at 1280x800 and Fire 853x533@1.5x: tracks still match (SHOT_DIR)', { skip }, async () => {
  const s = await stack();
  try {
    await ready(s);
    await save(s, kitchenItems);
    setKitchenStates(s);
    for (const view of [DESK, FIRE]) {
      const { ctx, page, errors } = await openPage(s, view);
      await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="kitchen"]');
      await page.waitForSelector('.cp-rows .cp-slider');
      await sleep(400);
      const rows = await page.evaluate(measure);
      assert.ok(rows.length >= 3);
      assert.ok(aligned(rows, 'track.top', 'track.width'), `${view.viewport.width}: ${JSON.stringify(rows.map((r) => [r.label, r.track.left, r.track.width]))}`);
      assert.ok(aligned(rows, 'track.top', 'visWidth'));
      if (SHOT && view.viewport.width === 1280) {
        await page.screenshot({ path: path.join(SHOT, 'kitchen-room-v29183.png') });
        const report = { viewport: view.viewport, rows: rows.map((r) => ({ label: r.label, value: r.value, trackLeft: r.track.left, trackWidth: r.track.width, trackRight: r.track.right, visLeft: r.visLeft, visWidth: r.visWidth, togLeft: r.tog.left })) };
        fs.writeFileSync(path.join(SHOT, 'kitchen-room-v29183-metrics.json'), JSON.stringify(report, null, 2));
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally { await s.close(); }
});
