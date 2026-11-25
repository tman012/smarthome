'use strict';
// The Nest-style thermostat in a real browser at 1280x800 and 960x600: opens from Home's temperature and the side panel, a ring
// drag moves the setpoint in detents and sends one call 800 ms after the finger lifts, the dial goes back when Home Assistant says
// no, the mode menu, Eco and Fan only when Home Assistant returns them, and the two-setpoint range in Heat/Cool. Mock Home
// Assistant only. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { openPill } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAIN = 'climate.main_floor';
const UP = 'climate.upstairs';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

// `climate(id, attrs)` can rewrite a thermostat's state or attributes before the stack starts; an attribute set to undefined is dropped.
async function stack(patch = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const live = withLiveShape(fx);
  const states = live.states.map((st) => {
    const p = patch[st.entity_id];
    if (!p) return st;
    const attributes = { ...st.attributes, ...(p.attributes || {}) };
    for (const k of Object.keys(attributes)) if (attributes[k] === undefined) delete attributes[k];
    return { ...st, state: p.state !== undefined ? p.state : st.state, attributes };
  });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: { ...live, states }, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, { viewport = { width: 1280, height: 800 }, route } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  if (route) await page.route('**/api/service', route);
  await page.goto(s.url);
  await page.waitForSelector('.tp[data-id]');
  return { ctx, page, errors };
}

const calls = (s, id, service) => s.mock.calls.filter((c) => c.domain === 'climate' && c.data && c.data.entity_id === id && (!service || c.service === service));
const attrs = (s, id) => s.mock.states.get(id).attributes;
const openMain = async (page) => { await page.click('.tp'); await page.waitForSelector('.nest .nf-c .big'); };
const big = (page) => page.$eval('.nf-c .big', (e) => e.textContent.replace(/\s/g, ''));
const geo = (page) => page.$eval('.nest', (e) => { const r = e.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width }; });

// Turns the ring by `deg` (clockwise positive) starting `from` degrees clockwise of straight up, in small moves.
async function turn(page, deg, { from = 45, release = true, stepDeg = 4 } = {}) {
  const g = await geo(page);
  const r = (g.w / 540) * 244;
  const at = (a) => [g.cx + r * Math.sin((a * Math.PI) / 180), g.cy - r * Math.cos((a * Math.PI) / 180)];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  const n = Math.max(1, Math.ceil(Math.abs(deg) / stepDeg));
  for (let i = 1; i <= n; i++) { await page.mouse.move(...at(from + (deg * i) / n)); await sleep(12); }
  if (release) await page.mouse.up();
}

const floor = (id) => `.nz[data-id="${id}"]`;
const bigOf = (page, id) => page.$eval(`${floor(id)} .nf-c .big`, (e) => e.textContent.replace(/\s/g, ''));
const geoOf = (page, id) => page.$eval(`${floor(id)} .nest`, (e) => { const r = e.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width }; });

// `id` picks which of the two dials the finger is on.
async function turnOn(page, id, deg, { from = 45, release = true, stepDeg = 4 } = {}) {
  const g = await geoOf(page, id);
  const r = (g.w / 540) * 244;
  const at = (a) => [g.cx + r * Math.sin((a * Math.PI) / 180), g.cy - r * Math.cos((a * Math.PI) / 180)];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  const n = Math.max(1, Math.ceil(Math.abs(deg) / stepDeg));
  for (let i = 1; i <= n; i++) { await page.mouse.move(...at(from + (deg * i) / n)); await sleep(12); }
  if (release) await page.mouse.up();
}

test('Climate opens one popup with both thermostats side by side, from the temperature on Home and from the side panel', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    const check = async () => {
      await page.waitForSelector('.nest .nf-c .big');
      assert.equal(await page.$$eval('.sheet', (e) => e.length), 1, 'one popup');
      assert.equal(await page.$$eval('.sheet .nz', (e) => e.length), 2);
      assert.deepEqual(await page.$$eval('.sheet .nz', (e) => e.map((x) => x.dataset.id)), [MAIN, UP], 'Main Floor left, Second Floor right');
      assert.deepEqual(await page.$$eval('.sheet .nz .sh-head b', (e) => e.map((x) => x.textContent)), ['Main Floor', 'Second Floor']);
      const m = await page.$$eval('.sheet .nz', (e) => e.map((x) => { const r = x.querySelector('.nest').getBoundingClientRect(); const h = x.querySelector('.sh-head b').getBoundingClientRect(); return { x: r.x, r: r.right, y: r.y, b: r.bottom, cx: r.x + r.width / 2, hcx: h.x + h.width / 2, hb: h.bottom }; }));
      assert.ok(m[0].r <= m[1].x, 'side by side, not overlapping');
      assert.ok(Math.abs(m[0].y - m[1].y) <= 1, 'on one row');
      assert.ok(Math.abs(m[0].cx - m[0].hcx) <= 2 && Math.abs(m[1].cx - m[1].hcx) <= 2, 'each name is centered above its dial');
      assert.ok(m[0].hb <= m[0].y + 2, 'the name is above the dial');
      assert.equal(await page.$('.sheet .dial'), null);
      assert.equal(await page.$('.sheet .seg'), null);
      assert.equal(await page.$$eval('.sheet .nr-ring', (e) => e.length), 2, 'each dial has its own ring');
      assert.equal(await page.$$eval('.sheet .nm', (e) => e.length), 2, 'and its own menu');
    };
    await page.click('.tp');
    await check();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await openPill(page, 'climate');
    await check();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await openPill(page, 'climate', 'second');
    await check();
    assert.equal(errors.length, 0, errors.join('; '));
    await ctx.close();
  } finally { await s.close(); }
});

test('the two dials work independently: rings, setpoints, timers, menus and modes', { skip }, async () => {
  const s = await stack({
    [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } },
    [UP]: { state: 'cool', attributes: { temperature: 74, current_temperature: 76, hvac_action: 'idle' } },
  });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.equal(await bigOf(page, MAIN), '70\u00B0');
    assert.equal(await bigOf(page, UP), '74\u00B0');

    await turnOn(page, UP, -24);
    assert.equal(await bigOf(page, UP), '72\u00B0', 'the right ring moved the right dial');
    assert.equal(await bigOf(page, MAIN), '70\u00B0', 'and left the left one alone');
    await sleep(300);
    await turnOn(page, MAIN, 36);
    assert.equal(await bigOf(page, MAIN), '73\u00B0');
    assert.equal(await bigOf(page, UP), '72\u00B0', 'the second dial still waits on its own timer');
    await sleep(1100);
    assert.deepEqual(calls(s, UP, 'set_temperature').map((c) => c.data.temperature), [72]);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [73]);
    assert.equal(attrs(s, MAIN).temperature, 73);
    assert.equal(attrs(s, UP).temperature, 72);
    assert.equal(calls(s, MAIN).length + calls(s, UP).length, 2, 'one call each');

    await page.click(`${floor(UP)} .nf-c .chip`);
    await page.waitForSelector(`${floor(UP)} .nm:not([hidden])`);
    assert.equal(await page.$eval(`${floor(MAIN)} .nm`, (e) => e.hidden), true, 'opening one menu leaves the other closed');
    await page.click(`${floor(MAIN)} .nf-c .chip`);
    await page.waitForSelector(`${floor(MAIN)} .nm:not([hidden])`);
    assert.equal(await page.$eval(`${floor(UP)} .nm`, (e) => e.hidden), false, 'both menus can be open');
    await page.click(`${floor(MAIN)} [data-mode="off"]`);
    await page.waitForSelector(`${floor(MAIN)} .nest.off`);
    assert.equal(s.mock.states.get(MAIN).state, 'off');
    assert.equal(s.mock.states.get(UP).state, 'cool', 'the other thermostat keeps its mode');
    assert.equal(await page.$eval(`${floor(UP)} .nest`, (e) => e.classList.contains('off')), false);
    assert.equal(await page.$eval(`${floor(UP)} .nm`, (e) => e.hidden), false, 'and its menu stays open');
    await page.click(`${floor(UP)} [data-mode="heat"]`);
    await page.waitForSelector(`${floor(UP)} .nm`, { state: 'hidden' });
    assert.equal(s.mock.states.get(UP).state, 'heat');
    assert.equal(s.mock.states.get(MAIN).state, 'off');
    assert.deepEqual(calls(s, UP, 'set_hvac_mode').map((c) => c.data.hvac_mode), ['heat']);
    assert.deepEqual(calls(s, MAIN, 'set_hvac_mode').map((c) => c.data.hvac_mode), ['off']);

    s.mock.setState(UP, { attributes: { temperature: 80 } });
    await page.waitForFunction((q) => document.querySelector(q).textContent.replace(/\s/g, '') === '80\u00B0', `${floor(UP)} .nf-c .big`);
    assert.equal(await page.$eval(`${floor(MAIN)} .nf-c .big`, (e) => e.textContent), 'Off', 'a live update moves only its own dial');
    await ctx.close();
  } finally { await s.close(); }
});

test('a refused setpoint reverts and shakes only the dial it came from', { skip }, async () => {
  const s = await stack({
    [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } },
    [UP]: { state: 'heat', attributes: { temperature: 68, current_temperature: 70 } },
  });
  try {
    const { ctx, page } = await open(s, {
      route: async (route) => {
        const body = JSON.parse(route.request().postData());
        if (body.entity_id === UP) return route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' });
        return route.continue();
      },
    });
    await openMain(page);
    await turnOn(page, UP, 36);
    await turnOn(page, MAIN, 12);
    assert.equal(await bigOf(page, UP), '71\u00B0');
    for (let i = 0; i < 60 && (await bigOf(page, UP)) !== '68\u00B0'; i++) await sleep(50);
    assert.equal(await bigOf(page, UP), '68\u00B0', 'the refused dial went back');
    assert.equal(await page.$eval(`${floor(UP)} .nest`, (e) => e.classList.contains('shake')), true);
    assert.equal(await page.$eval(`${floor(MAIN)} .nest`, (e) => e.classList.contains('shake')), false);
    assert.equal(await bigOf(page, MAIN), '71\u00B0', 'the accepted dial kept its value');
    for (let i = 0; i < 40 && !calls(s, MAIN, 'set_temperature').length; i++) await sleep(50);
    assert.equal(attrs(s, MAIN).temperature, 71);
    await ctx.close();
  } finally { await s.close(); }
});

test('it shows the setpoint, the current temperature and the heating arc, in American English and without helper text', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 78, current_temperature: 72, hvac_action: 'heating' } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.equal(await big(page), '78\u00B0');
    assert.equal(await page.$eval('.nf-c .st', (e) => e.textContent), 'Heating');
    assert.equal(await page.$eval('.nf-svg .cn', (e) => e.textContent), '72');
    assert.equal(await page.$eval('.nf-c .chip', (e) => e.lastElementChild.textContent), 'Heat');
    assert.ok(await page.$('.nf-svg .ng.sd'), 'the glow arc is drawn');
    const color = await page.$eval('.nf-svg .ng.sd', (e) => e.style.stroke);
    assert.match(color, /255, 122, 26|#ff7a1a/i);
    const css = await page.evaluate(() => [...document.querySelectorAll('.nest, .nest *')].map((e) => getComputedStyle(e)).filter((c) => c.backdropFilter !== 'none' || c.filter !== 'none').length);
    assert.equal(css, 0, 'no filter and no backdrop blur');
    assert.equal(await page.$eval(`${floor(MAIN)}`, (e) => e.textContent.replace(/[\uE000-\uF8FF]/g, '').replace(/\s+/g, ' ').trim()), 'Main Floor 72 Heating78\u00B0Heat');
    await ctx.close();
  } finally { await s.close(); }
});

test('cooling draws the blue arc', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'cool', attributes: { temperature: 68, current_temperature: 74, hvac_action: 'cooling' } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.equal(await page.$eval('.nf-c .st', (e) => e.textContent), 'Cooling');
    assert.match(await page.$eval('.nf-svg .ng.sd', (e) => e.style.stroke), /46, 155, 255|#2e9bff/i);
    await ctx.close();
  } finally { await s.close(); }
});

test('dragging the ring moves the setpoint one step per 12 degrees and sends nothing until 800 ms after the finger lifts', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72, hvac_action: 'idle' } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await turn(page, 12 * 4 + 3, { release: false });
    assert.equal(await big(page), '74\u00B0', 'four detents up');
    await sleep(1000);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0, 'nothing is sent while the finger is down');
    await page.mouse.up();
    await sleep(500);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0, 'still waiting 500 ms after the lift');
    await sleep(600);
    const sent = calls(s, MAIN, 'set_temperature');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.temperature, 74);
    assert.equal(attrs(s, MAIN).temperature, 74);
    assert.equal(await big(page), '74\u00B0');
    await turn(page, -36);
    assert.equal(await big(page), '71\u00B0', 'three detents down');
    await sleep(1200);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [74, 71]);
    await ctx.close();
  } finally { await s.close(); }
});

test('a new touch before the pause ends cancels the send, and the last value is the one sent', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await turn(page, 24);
    assert.equal(await big(page), '72\u00B0');
    await sleep(500);
    await turn(page, 12);
    assert.equal(await big(page), '73\u00B0');
    await sleep(500);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0, 'the first pause was cancelled by the second touch');
    await sleep(500);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [73]);
    await ctx.close();
  } finally { await s.close(); }
});

test('closing the popup sends a pending setpoint at once', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await turn(page, 24);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
    for (let i = 0; i < 40 && !calls(s, MAIN, 'set_temperature').length; i++) await sleep(25);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [72]);
    await ctx.close();
  } finally { await s.close(); }
});

test('the ring holds at the thermostat limits', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 89, current_temperature: 72, min_temp: 50, max_temp: 90 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await turn(page, 120, { stepDeg: 8 });
    assert.equal(await big(page), '90\u00B0');
    await sleep(1100);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [90]);
    await ctx.close();
  } finally { await s.close(); }
});

test('when Home Assistant rejects the setpoint the dial goes back and shakes', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    let refuse = true; let posted = 0;
    const { ctx, page } = await open(s, {
      route: async (route) => {
        posted += 1;
        if (refuse) return route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' });
        return route.continue();
      },
    });
    await openMain(page);
    await turn(page, 36);
    assert.equal(await big(page), '73\u00B0');
    for (let i = 0; i < 60 && !posted; i++) await sleep(50);
    assert.equal(posted, 1);
    for (let i = 0; i < 40 && (await big(page)) !== '70\u00B0'; i++) await sleep(50);
    assert.equal(await big(page), '70\u00B0', 'back to what Home Assistant has');
    assert.equal(await page.$eval('.nest', (e) => e.classList.contains('shake')), true);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0);
    refuse = false;
    await turn(page, 12);
    for (let i = 0; i < 50 && !calls(s, MAIN, 'set_temperature').length; i++) await sleep(50);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [71]);
    await ctx.close();
  } finally { await s.close(); }
});

test('the mode button opens the in-face menu with Heat, Cool, Heat\u00B7Cool and Off; a choice sets the mode and closes it', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.equal(await page.$eval('.nm', (e) => e.hidden), true);
    await page.click('.nf-c .chip');
    await page.waitForSelector('.nm:not([hidden])');
    const labels = await page.$$eval('.nm .mi', (b) => b.map((x) => x.lastElementChild.textContent));
    assert.deepEqual(labels, ['Heat', 'Cool', 'Heat\u00B7Cool', 'Off', 'Eco', 'Fan']);
    assert.deepEqual(await page.$$eval('.nm .mi[data-mode]', (b) => b.map((x) => x.dataset.mode)), ['heat', 'cool', 'heat_cool', 'off']);
    assert.equal(await page.$eval('.nm .mi[data-mode="heat"]', (e) => e.getAttribute('aria-pressed')), 'true');
    const b = await page.$eval('.nm .mi', (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; });
    assert.ok(b[0] >= 140 && b[1] >= 88, `big touch targets: ${b}`);
    await page.click('.nm [data-mode="cool"]');
    await page.waitForSelector('.nm', { state: 'hidden' });
    const sent = calls(s, MAIN, 'set_hvac_mode');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.hvac_mode, 'cool');
    assert.equal(s.mock.states.get(MAIN).state, 'cool');
    assert.equal(await page.$eval('.nf-c .chip', (e) => e.lastElementChild.textContent), 'Cool');
    await page.click('.nf-c .chip');
    await page.click('.nm [data-mode="off"]');
    await page.waitForSelector('.nest.off');
    assert.equal(await big(page), 'Off');
    assert.equal(s.mock.states.get(MAIN).state, 'off');
    await ctx.close();
  } finally { await s.close(); }
});

test('the menu closes on a tap in the face, after 6 seconds, and the face stays put', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await page.click('.nf-c .chip');
    await page.waitForSelector('.nm:not([hidden])');
    const g = await geo(page);
    await page.mouse.click(g.cx, g.cy - (g.w / 540) * 190);
    await page.waitForSelector('.nm', { state: 'hidden' });
    assert.equal(calls(s, MAIN, 'set_hvac_mode').length, 0);
    await page.click('.nf-c .chip');
    await page.waitForSelector('.nm:not([hidden])');
    await sleep(5000);
    assert.equal(await page.$eval('.nm', (e) => e.hidden), false, 'still open at 5 s');
    await sleep(1400);
    assert.equal(await page.$eval('.nm', (e) => e.hidden), true, 'closed after 6 s');
    assert.ok(await page.$('.nest'), 'the popup itself stays open');
    await ctx.close();
  } finally { await s.close(); }
});

test('Eco and Fan are in the menu only when Home Assistant returns preset_modes with eco and fan_modes', { skip }, async () => {
  const items = async (patch) => {
    const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72, ...patch } } });
    try {
      const { ctx, page } = await open(s);
      await openMain(page);
      await page.click('.nf-c .chip');
      await page.waitForSelector('.nm:not([hidden])');
      const keys = await page.$$eval('.nm .mi', (b) => b.map((x) => x.dataset.mode || (x.hasAttribute('data-preset') ? 'eco' : 'fan')));
      await ctx.close();
      return keys;
    } finally { await s.close(); }
  };
  assert.deepEqual(await items({}), ['heat', 'cool', 'heat_cool', 'off', 'eco', 'fan']);
  assert.deepEqual(await items({ fan_modes: undefined, fan_mode: undefined }), ['heat', 'cool', 'heat_cool', 'off', 'eco']);
  assert.deepEqual(await items({ preset_modes: undefined, preset_mode: undefined }), ['heat', 'cool', 'heat_cool', 'off', 'fan']);
  assert.deepEqual(await items({ preset_modes: undefined, preset_mode: undefined, fan_modes: undefined, fan_mode: undefined }), ['heat', 'cool', 'heat_cool', 'off']);
  assert.deepEqual(await items({ preset_modes: ['home', 'away'], preset_mode: 'home' }), ['heat', 'cool', 'heat_cool', 'off', 'fan']);
});

test('Eco and Fan call set_preset_mode and set_fan_mode and show as on', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await page.click('.nf-c .chip');
    await page.click('.nm [data-preset]');
    await page.waitForSelector('.nm', { state: 'hidden' });
    assert.equal(calls(s, MAIN, 'set_preset_mode')[0].data.preset_mode, 'eco');
    assert.equal(attrs(s, MAIN).preset_mode, 'eco');
    await page.click('.nf-c .chip');
    await page.waitForSelector('.nm:not([hidden])');
    assert.equal(await page.$eval('.nm [data-preset]', (e) => e.getAttribute('aria-pressed')), 'true');
    await page.click('.nm [data-fan]');
    await page.waitForSelector('.nm', { state: 'hidden' });
    assert.equal(calls(s, MAIN, 'set_fan_mode')[0].data.fan_mode, 'on');
    assert.equal(attrs(s, MAIN).fan_mode, 'on');
    await page.click('.nf-c .chip');
    await page.click('.nm [data-preset]');
    await page.waitForSelector('.nm', { state: 'hidden' });
    assert.equal(calls(s, MAIN, 'set_preset_mode').at(-1).data.preset_mode, 'none');
    await ctx.close();
  } finally { await s.close(); }
});

test('Heat\u00B7Cool shows a range dial with two setpoints and sends target_temp_low and target_temp_high', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat_cool', attributes: { temperature: undefined, target_temp_low: 66, target_temp_high: 74, current_temperature: 70 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.deepEqual(await page.$$eval('.nf-c .big.two b', (e) => e.map((x) => x.textContent)), ['66', '74']);
    assert.equal(await page.$$eval(`${floor(MAIN)} .nf-svg .nk.sp`, (e) => e.length), 2, 'two setpoint marks');
    assert.equal(await page.$eval('.nf-c .chip', (e) => e.lastElementChild.textContent), 'Heat\u00B7Cool');
    const lowDeg = -140 + (16 / 40) * 280;
    await turn(page, 36, { from: lowDeg - 4 });
    assert.deepEqual(await page.$$eval('.nf-c .big.two b', (e) => e.map((x) => x.textContent)), ['69', '74'], 'the nearer end moved, held 3 apart');
    await sleep(1100);
    const first = calls(s, MAIN, 'set_temperature');
    assert.equal(first.length, 1);
    assert.deepEqual({ lo: first[0].data.target_temp_low, hi: first[0].data.target_temp_high, t: first[0].data.temperature }, { lo: 69, hi: 74, t: undefined });
    await turn(page, 60, { from: -140 + (34 / 40) * 280 + 3 });
    const two = await page.$$eval('.nf-c .big.two b', (e) => e.map((x) => x.textContent));
    assert.deepEqual(two, ['69', '79'], 'the high end moved on its own');
    await sleep(1100);
    const sent = calls(s, MAIN, 'set_temperature').at(-1).data;
    assert.deepEqual([sent.target_temp_low, sent.target_temp_high], [69, 79]);
    assert.equal(attrs(s, MAIN).target_temp_high, 79);
    await turn(page, -300, { from: 40, stepDeg: 10 });
    const squeezed = await page.$$eval('.nf-c .big.two b', (e) => e.map((x) => Number(x.textContent)));
    assert.ok(squeezed[1] - squeezed[0] >= 3, `the ends stay 3 apart: ${squeezed}`);
    await ctx.close();
  } finally { await s.close(); }
});

test('Off shows Off with no setpoint and a still ring; an unavailable thermostat shows a dash and opens no menu', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'off', attributes: { temperature: undefined } }, [UP]: { state: 'unavailable', attributes: { current_temperature: undefined, temperature: undefined } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    assert.equal(await big(page), 'Off');
    await turn(page, 48);
    await sleep(1100);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0, 'the ring does nothing while Off');
    await page.click('.nf-c .chip');
    await page.waitForSelector('.nm:not([hidden])');
    assert.equal(await page.$eval('.nm .mi[data-mode="off"]', (e) => e.getAttribute('aria-pressed')), 'true');
    await page.click('.nm [data-mode="heat"]');
    await page.waitForSelector('.nest:not(.off)');
    assert.equal(calls(s, MAIN, 'set_hvac_mode')[0].data.hvac_mode, 'heat');
    assert.equal(await page.$eval(`${floor(UP)} .nest`, (e) => e.classList.contains('dead')), true);
    assert.equal(await bigOf(page, UP), '\u2014');
    const g = await geoOf(page, UP);
    await page.mouse.click(g.cx, g.cy);
    await sleep(200);
    assert.equal(await page.$eval(`${floor(UP)} .nm`, (e) => e.hidden), true);
    await ctx.close();
  } finally { await s.close(); }
});

const knob = (id, key) => `${floor(id)} .nkb[data-knob="${key}"]`;
const knobBox = (page, id, key) => page.$eval(knob(id, key), (e) => { const r = e.getBoundingClientRect(); const v = getComputedStyle(e, '::before'); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width, h: r.height, vis: parseFloat(v.width), tf: v.transform, hidden: e.hidden }; });
const trackPoint = async (page, id, value, min = 50, max = 90) => {
  const g = await geoOf(page, id);
  const a = ((-140 + ((value - min) / (max - min)) * 280) * Math.PI) / 180;
  const f = g.w / 540;
  return { x: g.cx + Math.sin(a) * 197 * f, y: g.cy - Math.cos(a) * 197 * f };
};

test('a round grab knob sits on the track at the setpoint, moves as the ring turns, grows while dragging and has a 56 px target', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } }, [UP]: { state: 'cool', attributes: { temperature: 74, current_temperature: 76 } } });
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
      const { ctx, page } = await open(s, { viewport });
      await openMain(page);
      await sleep(400);
      const tag = `${viewport.width}x${viewport.height}`;
      for (const [id, v] of [[MAIN, 70], [UP, 74]]) {
        const k = await knobBox(page, id, 'target');
        const want = await trackPoint(page, id, v);
        assert.equal(k.hidden, false);
        assert.ok(Math.hypot(k.cx - want.x, k.cy - want.y) <= 2, `${tag} ${id}: the knob is on the track at ${v} (off by ${Math.hypot(k.cx - want.x, k.cy - want.y).toFixed(1)}px)`);
        assert.ok(k.w >= 56 && k.h >= 56, `${tag} ${id}: touch target ${k.w}x${k.h}`);
        assert.ok(k.vis >= 24, `${tag} ${id}: a visible round knob (${k.vis}px)`);
        assert.equal(await page.$eval(knob(id, 'target'), (e) => getComputedStyle(e, '::before').borderTopLeftRadius), '50%');
        assert.equal(await page.$$eval(`${floor(id)} .nkb:not([hidden])`, (e) => e.length), 1, 'one knob outside Heat\u00B7Cool');
      }
      await ctx.close();
    }
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(400);
    const a = await knobBox(page, MAIN, 'target');
    await turnOn(page, MAIN, 36, { release: false });
    await sleep(250);
    const b = await knobBox(page, MAIN, 'target');
    const want = await trackPoint(page, MAIN, 73);
    assert.ok(Math.hypot(b.cx - want.x, b.cy - want.y) <= 2, 'the knob moved with the ring to 73');
    assert.ok(Math.hypot(b.cx - a.cx, b.cy - a.cy) > 20, 'and is not where it was');
    assert.equal(await page.$eval(knob(MAIN, 'target'), (e) => e.classList.contains('grab')), true);
    assert.ok(b.vis >= 24);
    const grown = await page.$eval(knob(MAIN, 'target'), (e) => new DOMMatrix(getComputedStyle(e, '::before').transform).a);
    assert.ok(grown > 1.05 && grown < 1.4, `grows slightly while dragging (${grown})`);
    assert.equal(await page.$eval(knob(UP, 'target'), (e) => e.classList.contains('grab')), false, 'the other dial\u2019s knob stays put');
    await page.mouse.up();
    await sleep(300);
    assert.equal(await page.$eval(knob(MAIN, 'target'), (e) => e.classList.contains('grab')), false);
    assert.equal(await page.$eval(knob(MAIN, 'target'), (e) => new DOMMatrix(getComputedStyle(e, '::before').transform).a), 1, 'back to size on release');
    await sleep(900);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [73]);
    await ctx.close();
  } finally { await s.close(); }
});

test('dragging the knob itself follows the finger along the track and sends one setpoint after the pause', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(400);
    const k = await knobBox(page, MAIN, 'target');
    const to = await trackPoint(page, MAIN, 76);
    await page.mouse.move(k.cx, k.cy);
    await page.mouse.down();
    const g = await geoOf(page, MAIN);
    const a0 = Math.atan2(k.cx - g.cx, -(k.cy - g.cy)); const a1 = Math.atan2(to.x - g.cx, -(to.y - g.cy));
    for (let i = 1; i <= 10; i++) { const a = a0 + ((a1 - a0) * i) / 10; await page.mouse.move(g.cx + Math.sin(a) * 197 * (g.w / 540), g.cy - Math.cos(a) * 197 * (g.w / 540)); await sleep(15); }
    assert.equal(await bigOf(page, MAIN), '76\u00B0', 'the setpoint follows the knob');
    const now = await knobBox(page, MAIN, 'target');
    await sleep(200);
    const settled = await knobBox(page, MAIN, 'target');
    assert.ok(Math.hypot(settled.cx - to.x, settled.cy - to.y) <= 3, `the knob is under the finger (${Math.hypot(settled.cx - to.x, settled.cy - to.y).toFixed(1)}px)`);
    assert.ok(now.w >= 56);
    assert.equal(calls(s, MAIN, 'set_temperature').length, 0, 'nothing is sent while the finger is down');
    await page.mouse.up();
    await sleep(1100);
    assert.deepEqual(calls(s, MAIN, 'set_temperature').map((c) => c.data.temperature), [76]);
    assert.equal(await page.$eval(`${floor(MAIN)} .nf`, () => document.querySelector('.nm').hidden), true, 'dragging the knob does not open the menu');
    await ctx.close();
  } finally { await s.close(); }
});

test('Heat\u00B7Cool has one knob per setpoint, each moves on its own, Off and unavailable have none', { skip }, async () => {
  const s = await stack({
    [MAIN]: { state: 'heat_cool', attributes: { temperature: undefined, target_temp_low: 66, target_temp_high: 74, current_temperature: 70 } },
    [UP]: { state: 'off', attributes: { temperature: undefined } },
  });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(400);
    assert.equal(await page.$$eval(`${floor(MAIN)} .nkb:not([hidden])`, (e) => e.length), 2);
    for (const [key, v] of [['low', 66], ['high', 74]]) {
      const k = await knobBox(page, MAIN, key);
      const want = await trackPoint(page, MAIN, v);
      assert.ok(Math.hypot(k.cx - want.x, k.cy - want.y) <= 2, `${key} knob at ${v}`);
      assert.ok(k.w >= 56 && k.h >= 56);
    }
    assert.equal(await knobBox(page, MAIN, 'target').then((k) => k.hidden), true);
    const hi0 = await knobBox(page, MAIN, 'high');
    const lo0 = await knobBox(page, MAIN, 'low');
    const toLow = await trackPoint(page, MAIN, 69);
    await page.mouse.move(lo0.cx, lo0.cy);
    await page.mouse.down();
    const g = await geoOf(page, MAIN);
    const a0 = Math.atan2(lo0.cx - g.cx, -(lo0.cy - g.cy)); const a1 = Math.atan2(toLow.x - g.cx, -(toLow.y - g.cy));
    for (let i = 1; i <= 8; i++) { const a = a0 + ((a1 - a0) * i) / 8; await page.mouse.move(g.cx + Math.sin(a) * 197 * (g.w / 540), g.cy - Math.cos(a) * 197 * (g.w / 540)); await sleep(15); }
    await sleep(150);
    assert.equal(await page.$eval(knob(MAIN, 'low'), (e) => e.classList.contains('grab')), true);
    assert.equal(await page.$eval(knob(MAIN, 'high'), (e) => e.classList.contains('grab')), false, 'only the knob in hand grows');
    await page.mouse.up();
    const hi1 = await knobBox(page, MAIN, 'high');
    assert.deepEqual([hi1.cx, hi1.cy], [hi0.cx, hi0.cy], 'the other knob did not move');
    assert.deepEqual(await page.$$eval(`${floor(MAIN)} .big.two b`, (e) => e.map((x) => x.textContent)), ['69', '74']);
    await sleep(1000);
    const sent = calls(s, MAIN, 'set_temperature').at(-1).data;
    assert.deepEqual([sent.target_temp_low, sent.target_temp_high], [69, 74]);
    assert.equal(await page.$$eval(`${floor(UP)} .nkb:not([hidden])`, (e) => e.length), 0, 'Off has no knob');
    await ctx.close();
  } finally { await s.close(); }
});

test('a tap outside the dial closes the popup', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await page.mouse.click(40, 700);
    await page.waitForSelector('.sheet', { state: 'detached' });
    await openMain(page);
    const g = await geo(page);
    await page.mouse.click(g.cx - g.w / 2 + 4, g.cy - g.w / 2 + 4);
    await page.waitForSelector('.sheet', { state: 'detached' });
    await openMain(page);
    await page.mouse.click(g.cx + (g.w / 540) * 250, g.cy);
    await sleep(250);
    assert.ok(await page.$('.nest'), 'a tap on the ring itself does not close it');
    const u = await geoOf(page, UP);
    await page.mouse.click(u.cx + (u.w / 540) * 250, u.cy);
    await sleep(250);
    assert.ok(await page.$('.nest'), 'nor does a tap on the second ring');
    await page.mouse.click((g.cx + g.w / 2 + u.cx - u.w / 2) / 2, g.cy);
    await page.waitForSelector('.sheet', { state: 'detached' });
    await ctx.close();
  } finally { await s.close(); }
});

test('a Home Assistant update moves the dial live', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'heat', attributes: { temperature: 70, current_temperature: 72, hvac_action: 'idle' } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    s.mock.setState(MAIN, { attributes: { temperature: 75, hvac_action: 'heating' } });
    await page.waitForFunction(() => document.querySelector('.nf-c .big').textContent.replace(/\s/g, '') === '75\u00B0');
    assert.equal(await page.$eval('.nf-c .st', (e) => e.textContent), 'Heating');
    await ctx.close();
  } finally { await s.close(); }
});

test('both dials fit the Fire HD 10 (1280x800 and 960x600) side by side with large targets', { skip }, async () => {
  const s = await stack();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
      const { ctx, page } = await open(s, { viewport });
      await openMain(page);
      await sleep(200);
      const m = await page.evaluate(() => {
        const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
        return {
          nests: [...document.querySelectorAll('.nest')].map(r), heads: [...document.querySelectorAll('.sh-head b')].map(r),
          chips: [...document.querySelectorAll('.nf-c .chip')].map(r), vw: innerWidth, vh: innerHeight,
        };
      });
      const tag = `${viewport.width}x${viewport.height}`;
      for (const n of m.nests) assert.ok(n.x >= 0 && n.r <= m.vw && n.b <= m.vh, `${tag}: dial inside the screen ${JSON.stringify(n)}`);
      for (const h of m.heads) assert.ok(h.y >= 0, `${tag}: names inside the screen`);
      assert.ok(m.nests[0].r <= m.nests[1].x, `${tag}: no overlap`);
      assert.ok(m.nests[0].w >= viewport.height * 0.67, `${tag}: big dials (${m.nests[0].w})`);
      for (const c of m.chips) assert.ok(c.h >= viewport.height * 0.06, `${tag}: the mode chip is a big target (${c.h})`);
      for (const id of [MAIN, UP]) {
        await page.click(`${floor(id)} .nf-c .chip`);
        await page.waitForSelector(`${floor(id)} .nm:not([hidden])`);
        const t = await page.$$eval(`${floor(id)} .mi`, (b) => b.map((x) => { const r = x.getBoundingClientRect(); return [r.width, r.height]; }));
        for (const [w, h] of t) assert.ok(w >= viewport.height * 0.18 && h >= viewport.height * 0.07, `${tag}: menu targets are large (${w}x${h})`);
        const worst = await page.$$eval(`${floor(id)} .nm .mi`, (b, q) => { const f = document.querySelector(`${q} .nf`).getBoundingClientRect(); const cx = f.x + f.width / 2; const cy = f.y + f.height / 2; return Math.max(...b.map((x) => { const r = x.getBoundingClientRect(); return Math.max(...[[r.x, r.y], [r.right, r.y], [r.x, r.bottom], [r.right, r.bottom]].map(([px, py]) => Math.hypot(px - cx, py - cy))); })) / (f.width / 2); }, floor(id));
        assert.ok(worst <= 1.0, `${tag}: the menu stays inside the round face (${worst.toFixed(3)})`);
        await page.click(`${floor(id)} .nm [data-mode="heat"]`);
        await page.waitForSelector(`${floor(id)} .nm`, { state: 'hidden' });
      }
      await ctx.close();
    }
  } finally { await s.close(); }
});

// What a dial wears: the mode tint classes plus the computed pieces that carry the color (ring rim, halo, arc, label).
const wear = (page, id) => page.$eval(`${floor(id)}`, (z) => {
  const n = z.querySelector('.nest'); const ring = z.querySelector('.nr-ring'); const st = z.querySelector('.nf-c .st');
  const rim = getComputedStyle(ring, '::before');
  const arcs = [...z.querySelectorAll('.nf-svg g')].map((g) => ({ dim: g.classList.contains('dm'), op: getComputedStyle(g).opacity, stroke: g.querySelector('.ng.sd').style.stroke }));
  return {
    cls: [...n.classList].filter((c) => /^(m-|lv-)/.test(c)).sort(),
    rim: rim.display === 'none' ? '' : rim.backgroundImage,
    halo: getComputedStyle(ring).boxShadow,
    arcs,
    label: st ? { text: st.textContent, op: getComputedStyle(st).opacity, color: getComputedStyle(st).color, bg: getComputedStyle(st).backgroundImage } : null,
  };
});

test('heat and cool always wear their mode color; idle is the same color dimmed to 45%, live is full, Off and unavailable stay gray', { skip }, async () => {
  const idleHeat = { state: 'heat', attributes: { temperature: 70, current_temperature: 72, hvac_action: 'idle' } };
  const idleCool = { state: 'cool', attributes: { temperature: 76, current_temperature: 74, hvac_action: 'idle' } };
  const s = await stack({ [MAIN]: idleHeat, [UP]: idleCool });
  try {
    const { ctx, page, errors } = await open(s);
    await openMain(page);
    await sleep(300);
    const h = await wear(page, MAIN);
    assert.deepEqual(h.cls, ['m-heat']);
    assert.equal(h.label.text, 'Heat', 'idle reads the mode');
    assert.equal(h.label.color, 'rgb(255, 122, 26)');
    assert.equal(h.label.op, '0.45');
    assert.match(h.rim, /rgba\(255, 122, 26, 0\.427\)/, 'rim light, dimmed');
    assert.match(h.halo, /rgba\(255, 122, 26, 0\.153\)/, 'halo, dimmed');
    assert.ok(h.arcs.length >= 1 && h.arcs.every((a) => a.dim && a.op === '0.45' && /255, 122, 26/.test(a.stroke)), 'the arc is orange at 45%');
    const c = await wear(page, UP);
    assert.deepEqual(c.cls, ['m-cool']);
    assert.equal(c.label.text, 'Cool');
    assert.equal(c.label.color, 'rgb(46, 155, 255)');
    assert.equal(c.label.op, '0.45');
    assert.match(c.rim, /rgba\(46, 155, 255, 0\.427\)/);
    assert.match(c.halo, /rgba\(46, 155, 255, 0\.153\)/);
    assert.ok(c.arcs.length >= 1 && c.arcs.every((a) => a.dim && a.op === '0.45' && /46, 155, 255/.test(a.stroke)));

    // A new setpoint that calls for heat (above the current 72) or cool (below the current 74) goes to full brightness at once.
    await turnOn(page, MAIN, 12 * 3, { release: false });
    await sleep(150);
    const hl = await wear(page, MAIN);
    assert.deepEqual(hl.cls, ['lv-1', 'lv-2', 'm-heat']);
    assert.equal(hl.label.text, 'Heating');
    assert.equal(hl.label.op, '1');
    assert.match(hl.rim, /rgba\(255, 122, 26, 0\.95\)/);
    assert.match(hl.halo, /rgba\(255, 122, 26, 0\.34\)/);
    assert.ok(hl.arcs.every((a) => !a.dim && a.op === '1'));
    await page.mouse.up();
    await turnOn(page, UP, -12 * 3, { from: 315, release: false });
    await sleep(150);
    const cl = await wear(page, UP);
    assert.deepEqual(cl.cls, ['lv-1', 'lv-2', 'm-cool']);
    assert.equal(cl.label.text, 'Cooling');
    assert.equal(cl.label.op, '1');
    await page.mouse.up();
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('hvac_action heating or cooling lights the dial at full color even when the setpoint has not moved', { skip }, async () => {
  const s = await stack({
    [MAIN]: { state: 'heat', attributes: { temperature: 74, current_temperature: 70, hvac_action: 'heating' } },
    [UP]: { state: 'cool', attributes: { temperature: 68, current_temperature: 72, hvac_action: 'cooling' } },
  });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(300);
    const h = await wear(page, MAIN);
    assert.deepEqual([h.label.text, h.label.op, h.label.color], ['Heating', '1', 'rgb(255, 122, 26)']);
    assert.ok(h.arcs.every((a) => !a.dim));
    const c = await wear(page, UP);
    assert.deepEqual([c.label.text, c.label.op, c.label.color], ['Cooling', '1', 'rgb(46, 155, 255)']);
    assert.match(c.rim, /rgba\(46, 155, 255, 0\.95\)/);
    await ctx.close();
  } finally { await s.close(); }
});

test('Heat\u00B7Cool is orange at the heat end and blue at the cool end, each end bright only when it is working', { skip }, async () => {
  const range = { state: 'heat_cool', attributes: { target_temp_low: 66, target_temp_high: 74, current_temperature: 70, hvac_action: 'idle' } };
  const s = await stack({ [MAIN]: range, [UP]: { ...range, attributes: { ...range.attributes, hvac_action: 'heating', current_temperature: 64 } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(300);
    const i = await wear(page, MAIN);
    assert.deepEqual(i.cls, ['m-hc']);
    assert.equal(i.label.text, 'Heat\u00B7Cool');
    assert.match(i.label.bg, /linear-gradient\(.*rgb\(255, 122, 26\).*rgb\(46, 155, 255\)/);
    assert.equal(i.label.op, '0.45');
    assert.match(i.rim, /rgba\(255, 122, 26, 0\.427\).*rgba\(46, 155, 255, 0\.427\)/, 'orange then blue on the rim');
    assert.match(i.halo, /rgba\(255, 122, 26, 0\.153\)/);
    assert.match(i.halo, /rgba\(46, 155, 255, 0\.153\)/);
    assert.deepEqual(i.arcs.map((a) => [/255, 122, 26/.test(a.stroke) ? 'heat' : 'cool', a.op]), [['heat', '0.45'], ['cool', '0.45']]);
    const w = await wear(page, UP);
    assert.deepEqual(w.cls, ['lv-1', 'm-hc'], 'only the heat end is lit');
    assert.equal(w.label.text, 'Heating');
    assert.match(w.rim, /rgba\(255, 122, 26, 0\.95\).*rgba\(46, 155, 255, 0\.427\)/);
    assert.ok(w.arcs.some((a) => !a.dim && /255, 122, 26/.test(a.stroke)));
    assert.ok(w.arcs.some((a) => a.dim && /46, 155, 255/.test(a.stroke)));
    await ctx.close();
  } finally { await s.close(); }
});

test('Off and unavailable dials stay gray with no tint', { skip }, async () => {
  const s = await stack({ [MAIN]: { state: 'off', attributes: { current_temperature: 70 } }, [UP]: { state: 'unavailable', attributes: { current_temperature: undefined } } });
  try {
    const { ctx, page } = await open(s);
    await openMain(page);
    await sleep(300);
    for (const id of [MAIN, UP]) {
      const g = await wear(page, id);
      assert.deepEqual(g.cls, [], `${id} has no tint class`);
      assert.equal(g.rim, '', 'no rim light');
      assert.doesNotMatch(g.halo, /255, 122, 26|46, 155, 255/);
      assert.deepEqual(g.arcs, []);
    }
    assert.equal(await page.$eval(`${floor(MAIN)} .nf-c .big`, (e) => e.textContent), 'Off');
    assert.equal(await page.$(`${floor(MAIN)} .nf-c .st`), null);
    await ctx.close();
  } finally { await s.close(); }
});
