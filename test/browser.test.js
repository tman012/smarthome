'use strict';
// Real-browser tests at 1280x800 against the fixture server: no-scroll Home, camera slots, the light and thermostat
// sheets, and the camera large view. Skipped when playwright-core or a Chrome binary is missing
// (npm i --no-save playwright-core, CHROME_PATH=...).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openPopup } = require('./helpers');
const { startFixtureServer, FAKE_RTC } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const THERMO = 'climate.main_floor';
const gang = (id) => `.gang[data-id="${id}"]`;
const strip = (id) => `.sheet.cams .strip .cm[data-id="${id}"]`;

let browser; let srv;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  srv = await startFixtureServer();
});
after(async () => {
  if (browser) await browser.close();
  if (srv) srv.stop();
});

async function open(url, { init, viewport = VIEW } = {}) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/service', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector(gang(ISLAND));
  return { ctx, page, errors, posts };
}

const level = (page, id) => page.$eval(`${gang(id)} .sl`, (el) => Number(el.getAttribute('aria-valuenow')));
const isOn = (page, id) => page.$eval(gang(id), (el) => el.classList.contains('on'));
const openCams = async (page) => { await openPill(page, 'cameras'); await page.waitForSelector('.sheet.cams .strip .cm'); };
const sheetBox = async (page) => (await page.$('.sheet')) ? page.$eval('.sheet', (e) => e.getBoundingClientRect().toJSON()) : null;

test('Home at 1280x800 fits the viewport exactly and does not scroll; the cameras are one popup of four 16:9 tiles in a 2x2 grid', { skip }, async () => {
  const { ctx, page, errors } = await open(srv.url);
  await sleep(500);
  const m = await page.evaluate(() => {
    const pg = document.querySelector('.page');
    return {
      doc: [document.documentElement.scrollHeight, document.documentElement.clientHeight],
      page: [pg.scrollHeight, pg.clientHeight], overflow: getComputedStyle(pg).overflowY,
      head: Math.round(document.querySelector('.head').getBoundingClientRect().top),
      strips: document.querySelectorAll('.strip').length,
      gangs: document.querySelectorAll('.gang').length,
    };
  });
  assert.deepEqual(m.doc, [800, 800]);
  assert.deepEqual(m.page, [800, 800], 'page height equals the viewport');
  assert.equal(m.overflow, 'hidden');
  assert.equal(m.head, 0);
  assert.equal(m.strips, 0, 'no camera strip on Home');
  assert.equal(m.gangs, 4);

  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 900);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('End');
  await sleep(200);
  assert.equal(await page.$eval('.page', (e) => e.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.scrollY), 0);

  await openCams(page);
  await sleep(300);
  const tiles = await page.$$eval('.sheet.cams .cm', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.id, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }));
  assert.deepEqual(tiles.map((t) => t[0]), ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent', 'camera.driveway_fluent']);
  assert.ok(tiles.every((t) => Math.abs(t[3] / t[4] - 16 / 9) < 0.03), `16:9: ${JSON.stringify(tiles)}`);
  assert.ok(tiles[0][1] === tiles[2][1] && tiles[1][1] === tiles[3][1] && tiles[1][1] > tiles[0][1] && tiles[2][2] > tiles[0][2], '2x2');
  const sh = await page.$eval('.sheet.cams', (e) => e.getBoundingClientRect().toJSON());
  assert.ok(sh.top >= 0 && sh.bottom <= 800 && sh.left >= 0 && sh.right <= 1280, 'the popup fits the screen');
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.page').scrollHeight, document.querySelector('.page').clientHeight]), [800, 800]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('camera slots in the browser: the Cameras popup shows the _fluent cameras whether or not _clear cameras exist, labels without Clear or Fluent', { skip }, async () => {
  const want = ['camera.front_door_fluent', 'camera.driveway_fluent'];
  const cases = ['both', 'front', 'driveway', 'none'];
  for (const clear of cases) {
    const s = await startFixtureServer(0, { HA_MOCK_CLEAR: clear });
    try {
      const { ctx, page } = await open(s.url);
      await openCams(page);
      const got = await page.$$eval('.sheet.cams .cm', (c) => c.map((e) => [e.dataset.id, e.querySelector('.cn').textContent]));
      assert.deepEqual(got, [['camera.emmas_room_camera', 'Emmy Cam'], ['camera.mikey_cam', 'Mikey Cam'], [want[0], 'Front Door'], [want[1], 'Driveway']], clear);
      assert.equal(await page.evaluate(() => document.querySelector('.page').scrollHeight), 800);
      await ctx.close();
    } finally { s.stop(); }
  }
});

test('the light sheet (opened by a press and hold) does not toggle; the slider changes brightness, throttled, with live state', { skip }, async () => {
  const { ctx, page, posts, errors } = await open(srv.url);
  assert.equal(await isOn(page, ISLAND), true);
  const slot = await page.$eval(`${gang(ISLAND)} .slot`, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.mouse.move(slot[0], slot[1]);
  await page.mouse.down();
  await page.waitForSelector('.sheet.light', { timeout: 3000 });
  await page.mouse.up();
  await sleep(350);
  assert.equal(posts.length, 0, 'a hold sends nothing');
  assert.equal(await isOn(page, ISLAND), true, 'a hold does not toggle power');
  assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Island Lights');
  assert.equal(await page.$eval('.sheet .bar .fill [data-pct]', (e) => e.textContent), '100%');
  assert.equal(await page.$('.sheet [data-k]'), null, 'brightness-only light has no color temperature row');
  assert.equal(await page.$('.sheet [data-color]'), null);
  const box = await page.$eval('.sheet .bar', (e) => e.getBoundingClientRect().toJSON());
  assert.ok(box.height > 300 && box.width < box.height / 2, 'a tall vertical slider');

  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 20);
  await page.mouse.down();
  const t0 = Date.now();
  for (let i = 0; i <= 20; i++) { await page.mouse.move(x, box.y + 20 + ((box.height - 40) * 0.55 * i) / 20); await sleep(15); }
  const wantPct = Math.round(((box.y + box.height - (box.y + 20 + (box.height - 40) * 0.55)) / box.height) * 100);
  assert.ok(Math.abs((await level(page, ISLAND)) - wantPct) <= 2, 'the paddle slider follows the drag at once');
  const dragMs = Date.now() - t0;
  await page.mouse.up();
  await sleep(600);
  assert.ok(posts.length >= 1 && posts.length <= Math.ceil(dragMs / 150) + 2 && posts.length < 21, `throttled: ${posts.length} calls for 21 moves in ${dragMs} ms`);
  assert.ok(posts.every((p) => p.domain === 'light' && p.service === 'turn_on' && p.entity_id === ISLAND && Object.keys(p.data).join() === 'brightness_pct'));
  assert.ok(Math.abs(posts.at(-1).data.brightness_pct - wantPct) <= 2);
  assert.ok(Math.abs(parseInt(await page.$eval('.sheet .bar [data-pct]', (e) => e.textContent), 10) - wantPct) <= 2);
  assert.ok(Math.abs((await level(page, ISLAND)) - wantPct) <= 2);

  const before = posts.length;
  await page.evaluate((id) => fetch('/api/service', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain: 'light', service: 'turn_on', entity_id: id, data: { brightness_pct: 21 } }) }), ISLAND);
  await page.waitForFunction(() => document.querySelector('.sheet .bar [data-pct]').textContent === '21%', null, { timeout: 4000 });
  assert.equal(posts.length, before + 1, 'the sheet reflects state pushed over the websocket without sending anything of its own');

  await page.click('.sheet [data-power]');
  await sleep(500);
  assert.deepEqual(posts.at(-1), { domain: 'light', service: 'turn_off', entity_id: ISLAND });
  assert.equal(await isOn(page, ISLAND), false);
  await page.click('.sheet [data-power]');
  await sleep(500);
  assert.equal(posts.at(-1).service, 'turn_on');
  assert.equal(await isOn(page, ISLAND), true);

  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the light sheet shows color temperature swatches when the light supports them, and sends the chosen one', { skip }, async () => {
  const { ctx, page, posts } = await open(srv.url);
  await openPopup(page, 'openLight', TABLE);
  await page.waitForSelector('.sheet.light [data-k]');
  assert.equal(await page.$$eval('.sheet [data-k]', (s) => s.length), 5);
  assert.equal(await page.$('.sheet [data-colors]'), null);
  await page.click('.sheet [data-k]:nth-child(5)');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'light', service: 'turn_on', entity_id: TABLE, data: { color_temp_kelvin: 6500 } });
  await page.waitForFunction(() => document.querySelector('.sheet [data-k]:nth-child(5)').classList.contains('on'));
  await page.mouse.click(5, 5);
  await page.waitForSelector('.sheet', { state: 'detached' });
  await ctx.close();
});

test('tapping the thermostat opens the dial; turning the ring debounces into one set_temperature and the heat stays on', { skip }, async () => {
  const { ctx, page, posts, errors } = await open(srv.url);
  const pill = () => page.$eval('.tp', (e) => e.textContent);
  const big = () => page.$eval('.sheet .nf-c .big', (e) => e.textContent.replace(/\s/g, ''));
  const turn = async (deg) => {
    const g = await page.$eval('.nest', (e) => { const r = e.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width }; });
    const at = (a) => [g.cx + (g.w / 540) * 244 * Math.sin((a * Math.PI) / 180), g.cy - (g.w / 540) * 244 * Math.cos((a * Math.PI) / 180)];
    await page.mouse.move(...at(45)); await page.mouse.down();
    const n = Math.ceil(Math.abs(deg) / 4);
    for (let i = 1; i <= n; i++) { await page.mouse.move(...at(45 + (deg * i) / n)); await sleep(12); }
    await page.mouse.up();
  };
  assert.equal(await pill(), '74\u00B0');
  await openPill(page, 'climate');
  await page.waitForSelector('.sheet.climate .nest');
  await sleep(350);
  assert.equal(posts.length, 0, 'a tap sends nothing, so heat is not turned off');
  assert.equal(await page.$eval('.sheet .sh-head b', (e) => e.textContent), 'Main Floor');
  assert.equal(await big(), '67\u00B0');
  assert.equal(await page.$eval('.sheet .nf-svg .cn', (e) => e.textContent), '74');
  assert.equal(await page.$eval('.sheet .nf-c .chip', (e) => e.lastElementChild.textContent), 'Heat');

  await turn(36);
  assert.equal(await big(), '70\u00B0', 'the setpoint moves with the ring');
  assert.equal(await pill(), '74\u00B0');
  assert.equal(posts.length, 0, 'nothing is sent until the pause');
  await sleep(1200);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], { domain: 'climate', service: 'set_temperature', entity_id: THERMO, data: { temperature: 70 } });

  await turn(-12);
  await sleep(1200);
  assert.deepEqual(posts.at(-1).data, { temperature: 69 });
  assert.equal(posts.length, 2);
  assert.ok(!posts.some((p) => p.service === 'set_hvac_mode'));

  await page.click('.sheet .nf-c .chip');
  await page.click('.sheet [data-mode="cool"]');
  await sleep(500);
  assert.deepEqual(posts.at(-1), { domain: 'climate', service: 'set_hvac_mode', entity_id: THERMO, data: { hvac_mode: 'cool' } });
  assert.equal(await page.$eval('.sheet .nf-c .chip', (e) => e.lastElementChild.textContent), 'Cool');

  await page.click('.sheet .nf-c .chip');
  await page.click('.sheet [data-mode="heat_cool"]');
  await page.waitForSelector('.sheet .nf-c .big.two');
  const before = await page.$$eval('.sheet .big.two b', (e) => e.map((x) => Number(x.textContent)));
  await turn(36);
  await sleep(1200);
  const rng = posts.at(-1);
  assert.equal(rng.service, 'set_temperature');
  assert.deepEqual(Object.keys(rng.data).sort(), ['target_temp_high', 'target_temp_low']);
  assert.ok(rng.data.target_temp_low < rng.data.target_temp_high);
  assert.notDeepEqual(await page.$$eval('.sheet .big.two b', (e) => e.map((x) => Number(x.textContent))), before);

  await page.click('.sheet .nf-c .chip');
  await page.click('.sheet [data-mode="off"]');
  await page.waitForSelector('.sheet .nest.off');
  assert.equal(await big(), 'Off');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the fan and Echo popups open without sending anything and leave the paddle as it was', { skip }, async () => {
  const { ctx, page, posts } = await open(srv.url);
  const before = await isOn(page, 'fan.kitchen_table');
  for (const [fn, id] of [['openFan', 'fan.kitchen_table'], ['openGeneric', 'media_player.kitchen_kitchen_echo_show_10']]) {
    await openPopup(page, fn, id);
    await page.waitForSelector('.sheet');
    await sleep(150);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet', { state: 'detached' });
  }
  assert.equal(await isOn(page, 'fan.kitchen_table'), before);
  assert.deepEqual(posts, []);
  await ctx.close();
});

test('a camera tile in the Cameras popup opens a large view that reuses the tile stream; closing it returns to the popup, and the popup is the only place streams run', { skip }, async () => {
  const s = await startFixtureServer(0, { HA_MOCK_CAMERAS: 'nest' });
  const streams = async () => (await (await fetch(`${s.url}/api/health`)).json()).streams;
  const until = async (fn, ms = 6000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return true; await sleep(100); } return false; };
  const closed = (page) => page.waitForSelector('.sheet', { state: 'detached' });
  try {
    const { ctx, page, errors } = await open(s.url, { init: FAKE_RTC });
    const EMMY = 'camera.emmas_room_camera';
    await sleep(1500);
    assert.equal(await streams(), 0, 'nothing streams while the cameras are not on screen');
    assert.equal(await page.evaluate(() => (window.__pcs || []).length), 0);
    await openCams(page);
    await page.waitForFunction(() => [...document.querySelectorAll('.sheet.cams .cm.ok.vid')].length === 2, null, { timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.sheet.cams .cm.vid video')].every((v) => v.readyState >= 2 && !v.paused), null, { timeout: 8000 });
    assert.equal(await streams(), 2);
    const pcs = await page.evaluate(() => window.__pcs.length);

    await page.click(strip(EMMY));
    await page.waitForSelector('.sheet.camview');
    await sleep(500);
    const view = await page.evaluate((id) => {
      const sh = document.querySelector('.sheet.camview'); const v = sh.querySelector('video');
      const r = sh.getBoundingClientRect(); const vr = v.getBoundingClientRect();
      return {
        sheet: [Math.round(r.width), Math.round(r.height)], label: sh.querySelector('.cn').textContent, cls: sh.querySelector('.cm').className,
        playing: !v.paused && v.readyState >= 2 && !!v.srcObject, fit: getComputedStyle(v).objectFit, vw: Math.round(vr.width),
        tileHasVideo: !!document.querySelector(`.strip .cm[data-id="${id}"] video`), live: getComputedStyle(sh.querySelector('.tm')).visibility,
      };
    }, EMMY);
    assert.ok(view.sheet[0] >= 1200 && view.sheet[1] >= 740, `near full screen: ${view.sheet}`);
    assert.equal(view.label, 'Emmy Cam');
    assert.match(view.cls, /\bbig\b.*\bok\b.*\bvid\b|\bbig\b.*\bvid\b/);
    assert.deepEqual([view.playing, view.fit, view.tileHasVideo, view.live], [true, 'contain', false, 'visible']);
    assert.ok(await until(async () => (await streams()) === 1), 'only the large camera keeps streaming');
    assert.equal(await page.evaluate(() => window.__pcs.length), pcs, 'no extra peer connection for the large view');

    await page.mouse.click(640, 400);
    await sleep(300);
    assert.ok(await page.$('.sheet.camview'), 'a tap on the picture keeps it open');
    await page.click('.sheet [data-close]');
    await page.waitForSelector('.sheet.cams .cm');
    assert.equal(await page.$('.sheet.camview'), null);
    const back = await page.evaluate((id) => { const v = document.querySelector(`.sheet.cams .cm[data-id="${id}"] video`); return v && [!v.paused, !!v.srcObject, v.readyState >= 2]; }, EMMY);
    assert.deepEqual(back, [true, true, true], 'the tile keeps playing after the large view closes');
    assert.ok(await until(async () => (await streams()) === 2), 'the other camera is back');
    assert.equal(await page.evaluate(() => window.__pcs.filter((p) => p.closed).length), 1, 'only the other camera reconnected; the large camera was never closed');
    assert.equal(await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.sheet.cams')), true, 'focus is inside the popup again');

    await page.click(strip(EMMY));
    await page.waitForSelector('.sheet.camview');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet.cams .cm');

    await page.click(strip(EMMY));
    await page.waitForSelector('.sheet.camview');
    await page.mouse.click(6, 6);
    await page.waitForSelector('.sheet.cams .cm');

    await page.focus(strip('camera.mikey_cam'));
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sheet.camview');
    assert.equal(await page.$eval('.sheet .cn', (e) => e.textContent), 'Mikey Cam');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet.cams .cm');

    await page.click(strip('camera.front_door_fluent'));
    await page.waitForSelector('.sheet.camview');
    await page.waitForFunction(() => document.querySelector('.sheet .cm.big').classList.contains('ok'), null, { timeout: 8000 });
    const still = await page.$eval('.sheet .cm.big img', (i) => [i.src.startsWith('blob:'), getComputedStyle(i).opacity, getComputedStyle(i).objectFit]);
    assert.deepEqual(still, [true, '1', 'contain']);
    assert.equal(await page.$eval('.sheet .cn', (e) => e.textContent), 'Front Door');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sheet.cams .cm');
    assert.equal(await page.$(`.sheet.cams .cm[data-id="camera.front_door_fluent"] img`) !== null, true);

    await page.keyboard.press('Escape');
    await closed(page);
    assert.ok(await until(async () => (await streams()) === 0), 'closing the popup stops every stream');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { s.stop(); }
});
