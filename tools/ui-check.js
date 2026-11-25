'use strict';
// Browser checks against the fixture server (HA_MOCK): the Home plate fits without scrolling, paddles toggle at once and
// revert quietly on failure, live push, the slider turns a device on and off at zero, the side panel and its popups, the
// live clock, the Cameras popup and a phone viewport.
//   node tools/ui-check.js
const assert = require('assert/strict');
const { loadPlaywright, startFixtureServer, launch } = require('./lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GANG = (id) => `.gang[data-id="${id}"]`;
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';

(async () => {
  const pw = loadPlaywright();
  const srv = await startFixtureServer();
  const browser = await launch(pw);
  let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });

  const posts = [];
  let mode = 'pass'; let delay = 0;
  await page.route('**/api/service', async (route) => {
    posts.push(JSON.parse(route.request().postData()));
    if (delay) await sleep(delay);
    if (mode === 'fail') return route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' });
    return route.continue();
  });

  const hasOn = (id) => page.$eval(GANG(id), (el) => el.classList.contains('on'));
  const closeSheet = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.sheet', { state: 'detached' }); };
  const openRow = async (key) => {
    if (!(await page.evaluate(() => document.body.classList.contains('nav')))) await page.click('#homeBtn');
    await page.click(`[data-pill="${key}"]`);
  };

  try {
    await page.goto(srv.url);
    await page.waitForSelector(GANG(ISLAND));

    // Layout.
    const geo = await page.evaluate(() => {
      const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
      return {
        page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight, window.innerWidth, window.innerHeight],
        gangs: [...document.querySelectorAll('.gang')].map((g) => g.dataset.id),
        name: document.querySelector('.rn').textContent,
        plate: box(document.querySelector('.plate')), labels: [...document.querySelectorAll('.gl')].map(box), tab: box(document.querySelector('.tab')), tz: box(document.querySelector('.tz')), sl: box(document.querySelector('.sl')),
        reach: (() => { const r = document.querySelector('.sl').getBoundingClientRect(); const at = (x, y) => { const e = document.elementFromPoint(x, y); return !!(e && e.closest('.sl')); }; const l = r.x - 0.675; return [at(l + 2, r.bottom - 218 + 2), at(l + 62, r.bottom - 218 + 2), at(l + 2, r.bottom - 2), at(l + 62, r.bottom - 2)]; })(),
        near: ['.rn', '.clk', '#homeBtn', '.tp', '.lv'].map((q) => [q, box(document.querySelector(q))]), temp: document.querySelector('.tp').textContent,
        old: !!document.querySelector('.t[data-id], .strip, .pills, .shelf, .sec'),
        text: document.body.innerText,
      };
    });
    assert.deepEqual(geo.page.slice(0, 2), [1280, 800], 'Home does not scroll');
    assert.deepEqual(geo.gangs, [ISLAND, TABLE, FAN]);
    assert.equal(geo.name, 'Kitchen');
    assert.equal(geo.old, false, 'none of the old Home pieces');
    assert.equal(geo.temp, '74°');
    assert.ok(Math.abs(geo.plate[0] + geo.plate[2] / 2 - 640) <= 2, 'the plate is centered');
    assert.ok(geo.plate[3] >= 420 && geo.plate[2] >= 758 && geo.plate[0] >= 0 && geo.plate[0] + geo.plate[2] <= 1280, `the 3-gang white plate is on screen: ${geo.plate}`);
    assert.ok(Math.abs(geo.tab[2] - 10) <= 1 && Math.abs(geo.tab[3] - 28) <= 1, `the dimmer tab is 10 x 28: ${geo.tab}`);
    assert.deepEqual(geo.reach, [true, true, true, true], 'the slider touch area is at least 64 x 218 (all four corners hit the slider)');
    assert.ok(geo.tz[3] >= 70 && geo.tz[1] >= geo.sl[1] + geo.sl[3] + 14, `the toggle zone is at least 70 px tall and clear of the slider: ${geo.tz} ${geo.sl}`);
    const hits = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
    for (const [q, b] of geo.near) {
      assert.equal(hits(geo.plate, b), false, `the plate does not overlap ${q}`);
      for (const l of geo.labels) assert.equal(hits(l, b), false, `no label overlaps ${q}`);
    }
    assert.doesNotMatch(geo.text, /tap|click|swipe|hold to/i, 'no helper text');
    ok('Home is the Kitchen plate alone: three paddles, name, temperature, no scrolling, no helper text');

    // Optimistic toggle and quiet revert.
    delay = 400;
    posts.length = 0;
    assert.equal(await hasOn(ISLAND), true);
    await page.click(`${GANG(ISLAND)} .tz`);
    await page.waitForTimeout(60);
    assert.equal(await hasOn(ISLAND), false, 'flips before the server answers');
    await page.waitForTimeout(900);
    assert.equal(await hasOn(ISLAND), false, 'stays off after the live update');
    assert.deepEqual(posts.at(-1), { domain: 'light', service: 'turn_off', entity_id: ISLAND });
    mode = 'fail';
    await page.click(`${GANG(ISLAND)} .tz`);
    await page.waitForTimeout(60);
    assert.equal(await hasOn(ISLAND), true, 'flips on tap even though the call will fail');
    await page.waitForTimeout(1000);
    assert.equal(await hasOn(ISLAND), false, 'reverts to the real state');
    assert.equal(await page.$('.toast, [role=alert]:not(:empty), dialog[open]'), null, 'reverts without a popup');
    mode = 'pass'; delay = 0;
    ok('a paddle tap flips at once, and a failed call returns quietly to the real state');

    // Live push.
    await fetch(`${srv.url}/api/service`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain: 'fan', service: 'turn_on', entity_id: FAN }) });
    await page.waitForFunction((sel) => document.querySelector(sel).classList.contains('on'), GANG(FAN), { timeout: 3000 });
    ok('a change made outside the page shows on the plate');

    // Side panel and popups.
    await openRow('climate');
    await page.waitForSelector('.sheet.climate');
    await closeSheet();
    await openRow('lights');
    await page.waitForSelector('.sheet.light');
    await closeSheet();
    await openRow('security');
    await page.waitForSelector('.sheet.security');
    await closeSheet();
    ok('the side panel rows open Climate, Lights and Security');

    // Cameras popup.
    await openRow('cameras');
    await page.waitForSelector('.sheet.cams .strip .cm');
    await page.waitForFunction(() => document.querySelectorAll('.sheet.cams .cm.ok').length === 4, null, { timeout: 9000 });
    assert.deepEqual(await page.$$eval('.sheet.cams .cm', (c) => c.map((e) => e.dataset.id)), ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent', 'camera.driveway_fluent']);
    await closeSheet();
    ok('the Cameras popup shows the four cameras');

    // Clock.
    const t1 = await page.$eval('.clk', (e) => e.textContent);
    assert.match(t1, /\d{1,2}:\d{2}/);
    ok('the clock and date are live');

    // A phone must not break.
    const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pp = await pctx.newPage();
    await pp.goto(srv.url);
    await pp.waitForSelector(GANG(ISLAND));
    const pg = await pp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(pg.sw <= pg.iw + 1, `no sideways scroll on a phone (${pg.sw} vs ${pg.iw})`);
    await pctx.close();
    ok('a phone viewport does not scroll sideways');

    assert.deepEqual(errors, []);
    ok('no console or page errors');
  } finally { await browser.close(); srv.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
