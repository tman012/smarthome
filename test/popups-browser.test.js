'use strict';
// Device popups in a real browser at 1280x800 against the fixture server: one shared header on every popup, the light
// toggle, the fan popup for each fan fixture, no tile quick-toggles, and a tap outside any overlay closing it without
// reaching the tile underneath. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill, openPopup, openHomeMenu } = require('./helpers');
const { startFixtureServer, FAKE_RTC } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const ISLAND = 'light.kitchen_island_lights';
const TABLE = 'light.kitchen_table_light';
const FAN = 'fan.kitchen_table';
const THERMO = 'climate.main_floor';
const ECHO = 'media_player.kitchen_kitchen_echo_show_10';
const tile = (id) => ({ id });
const gang = (id) => `.gang[data-id="${id}"]`;
const OPEN = { light: 'openLight', fan: 'openFan', media_player: 'openGeneric' };
// A device popup comes up from the plate on a press and hold (covered in home-browser); here it is opened directly. The
// whole-home popups are opened from the menu, the way a person does; Lights and Security have no button since v2.9.7, so they
// are opened directly.
async function tap(page, opener) {
  if (typeof opener === 'string') {
    const key = /data-pill="(\w+)"/.exec(opener)[1];
    if (key === 'lights') return openPopup(page, 'openLights');
    if (key === 'security') return page.evaluate(() => import('/js/security.js').then((m) => m.openSecurity()));
    if (key === 'main') return openPill(page, 'climate');
    if (key === 'second') return openPill(page, 'climate', 'second');
    return openPill(page, key);
  }
  return openPopup(page, OPEN[opener.id.split('.')[0]], opener.id);
}

let browser; let full; let speed; let minimal; let onoff;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  [full, speed, minimal, onoff] = await Promise.all([
    startFixtureServer(0, { HA_MOCK_FAN: 'full' }),
    startFixtureServer(0, { HA_MOCK_FAN: 'speed' }),
    startFixtureServer(0, { HA_MOCK_FAN: 'minimal' }),
    startFixtureServer(0, { HA_MOCK_ONOFF_LIGHT: '1' }),
  ]);
});
after(async () => {
  if (browser) await browser.close();
  for (const s of [full, speed, minimal, onoff]) if (s) s.stop();
});

async function open(url, { init } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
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

const isOn = (page, id) => page.$eval(gang(id), (el) => el.classList.contains('on'));
const closed = (page) => page.waitForSelector('.sheet', { state: 'detached' });
const checked = (page) => page.$eval('.sheet .tgl', (e) => e.getAttribute('aria-checked'));
const fire = async (page, id, srv) => {
  const res = await fetch(`${srv.url}/api/service`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(id) });
  assert.equal(res.status, 200);
};

async function barClick(page, frac) {
  const r = await page.$eval('.sheet [data-bar]', (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(r.x + r.width / 2, r.y + r.height * (1 - frac));
}

async function assertSharedHeader(page, name) {
  const h = await page.$eval('.sheet', (sh, nm) => {
    const head = sh.querySelector('.sh-head');
    const b = head.querySelector('b');
    const sr = sh.getBoundingClientRect(); const br = b.getBoundingClientRect();
    return {
      count: sh.querySelectorAll('.sh-head').length, kids: [...head.children].map((c) => c.tagName), text: b.textContent, name: nm,
      close: !!sh.querySelector('[data-close]'), pw: !!sh.querySelector('.pw'), sub: !!head.querySelector('.s, small, [data-sub]'),
      headText: head.textContent.trim(), delta: Math.abs((br.left + br.width / 2) - (sr.left + sr.width / 2)), align: getComputedStyle(head).justifyContent,
      pct: !!head.querySelector('[data-pct]'),
    };
  }, name);
  assert.equal(h.count, 1, 'one header');
  assert.deepEqual(h.kids, ['B'], 'the header holds only the name');
  assert.equal(h.text, name);
  assert.equal(h.headText, name, 'no subtext of any kind');
  assert.equal(h.close, false, 'no X');
  assert.equal(h.pw, false, 'no power button');
  assert.equal(h.sub, false);
  assert.equal(h.pct, false);
  assert.ok(h.delta <= 2, `the name is centered (off by ${h.delta}px)`);
}

test('every device popup renders the shared header: centered name, no X, no power button, no subtext', { skip }, async () => {
  const { ctx, page, errors, posts } = await open(full.url);
  const cases = [
    [tile(ISLAND), 'light', 'Island Lights'], [tile(TABLE), 'light', null], [tile(FAN), 'fan', 'Kitchen Table Fan'],
    ['[data-pill="main"]', 'climate', 'Climate'], [tile(ECHO), 'generic', null],
    ['[data-pill="lights"]', 'light', 'Lights'], ['[data-pill="security"]', 'security', 'Security'],
  ];
  for (const [opener, cls, fixed] of cases) {
    await tap(page, opener);
    await page.waitForSelector(`.sheet.${cls}`);
    await sleep(250);
    const name = fixed || await page.$eval('.sheet', (e) => e.getAttribute('aria-label'));
    assert.ok(name.length > 3);
    if (cls === 'climate') {
      const heads = await page.$$eval('.sheet .sh-head', (hs) => hs.map((h) => [[...h.children].map((c) => c.tagName).join(), h.textContent.trim()]));
      assert.deepEqual(heads, [['B', 'Main Floor'], ['B', 'Second Floor']], 'one name above each dial, nothing else');
      assert.equal(await page.$('.sheet [data-close]'), null);
    } else await assertSharedHeader(page, name);
    await page.keyboard.press('Escape');
    await closed(page);
  }
  assert.equal(posts.length, 0, 'opening a popup sends nothing');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('light sheet: a centered name, an unlabeled toggle centered below the slider that follows live state and calls the on/off service', { skip }, async () => {
  const { ctx, page, posts } = await open(full.url);
  await tap(page, tile(ISLAND));
  await page.waitForSelector('.sheet.light');
  await sleep(300);
  const geo = await page.$eval('.sheet', (sh) => {
    const t = sh.querySelector('.tgl').getBoundingClientRect(); const bar = sh.querySelector('[data-bar]').getBoundingClientRect();
    return { w: t.width, h: t.height, below: t.top >= bar.bottom, dx: Math.abs((t.left + t.width / 2) - (bar.left + bar.width / 2)), label: sh.querySelector('.tgl').textContent.trim(), role: sh.querySelector('.tgl').getAttribute('role'), btns: sh.querySelectorAll('button').length };
  });
  assert.ok(geo.w >= 56 && geo.h >= 32, `a decent-sized switch (${geo.w}x${geo.h})`);
  assert.equal(geo.below, true, 'the toggle sits below the slider');
  assert.ok(geo.dx <= 3, `and centered under it (${geo.dx}px)`);
  assert.equal(geo.label, '');
  assert.equal(geo.role, 'switch');
  assert.equal(geo.btns, 1, 'the toggle is the only button');
  assert.equal(await checked(page), 'true');

  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'light', service: 'turn_off', entity_id: ISLAND });
  assert.equal(await checked(page), 'false');
  assert.equal(await isOn(page, ISLAND), false);
  await page.click('.sheet .tgl');
  await sleep(400);
  assert.equal(posts.at(-1).service, 'turn_on');
  assert.equal(await checked(page), 'true');

  const n = posts.length;
  await fire(page, { domain: 'light', service: 'turn_off', entity_id: ISLAND }, full);
  await page.waitForFunction(() => document.querySelector('.sheet .tgl').getAttribute('aria-checked') === 'false', null, { timeout: 4000 });
  assert.equal(posts.length, n, 'live state moves the switch without the sheet sending anything');

  await barClick(page, 0.5);
  await sleep(500);
  assert.equal(posts.at(-1).service, 'turn_on');
  assert.ok(posts.at(-1).data.brightness_pct >= 40 && posts.at(-1).data.brightness_pct <= 60, 'the slider still sets brightness');
  assert.equal(await checked(page), 'true', 'turning on through the slider is fine');
  await ctx.close();
});

test('an on/off-only light shows the toggle and no slider', { skip }, async () => {
  const { ctx, page, posts } = await open(onoff.url);
  await tap(page, tile(ISLAND));
  await page.waitForSelector('.sheet.light');
  await sleep(250);
  assert.ok(await page.$('.sheet .tgl'));
  assert.equal(await page.$('.sheet [data-bar]'), null);
  await assertSharedHeader(page, 'Island Lights');
  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'light', service: 'turn_off', entity_id: ISLAND });
  assert.equal(await checked(page), 'false');
  await ctx.close();
});

test('the thermostat popup is two dials, each under its name, with Off one tap into the mode menu', { skip }, async () => {
  const { ctx, page, posts } = await open(full.url);
  await openPill(page, 'climate');
  await page.waitForSelector('.sheet.climate .nest');
  await sleep(300);
  const h = await page.$eval('.sheet', (sh) => ({ heads: [...sh.querySelectorAll('.sh-head')].map((head) => [[...head.children].map((c) => c.tagName).join(), head.textContent.trim()]), close: !!sh.querySelector('[data-close]') }));
  assert.deepEqual(h, { heads: [['B', 'Main Floor'], ['B', 'Second Floor']], close: false });
  const c = await page.evaluate(() => {
    const sh = document.querySelector('.sheet');
    return {
      steps: sh.querySelectorAll('[data-step]').length, dial: !!sh.querySelector('.nf .nf-svg'), tg: sh.querySelector('.nf-c .big').textContent.replace(/\s/g, ''),
      now: sh.querySelector('.nf-svg .cn').textContent, tgl: !!sh.querySelector('.tgl'), open: !sh.querySelector('.nm').hidden,
    };
  });
  assert.equal(c.steps, 0, 'no plus and minus buttons');
  assert.equal(c.dial, true);
  assert.equal(c.tg, '67\u00B0');
  assert.equal(c.now, '74');
  assert.equal(c.tgl, false, 'the thermostat gets no light toggle');
  assert.equal(c.open, false, 'the menu starts closed');
  await page.click('.sheet .nf-c .chip');
  assert.equal(await page.$eval('.sheet [data-mode="off"]', (e) => e.textContent.trim().replace(/[\uE000-\uF8FF]/g, '')), 'Off', 'the Off button is still there');
  await page.click('.sheet [data-mode="off"]');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'climate', service: 'set_hvac_mode', entity_id: THERMO, data: { hvac_mode: 'off' } });
  await ctx.close();
});

test('the Echo popup is the shared header alone and sends nothing', { skip }, async () => {
  const { ctx, page, posts } = await open(full.url);
  await tap(page, tile(ECHO));
  await page.waitForSelector('.sheet.generic');
  await sleep(300);
  assert.deepEqual(posts, [], 'the tap only opens the popup');
  assert.equal(await page.$$eval('.sheet button', (b) => b.length), 0);
  await ctx.close();
});

test('fan popup, full-feature: toggle, speed in percentage_step snaps, preset, oscillate and direction call the right services', { skip }, async () => {
  const { ctx, page, posts, errors } = await open(full.url);
  assert.equal(await isOn(page, FAN), false);
  await tap(page, tile(FAN));
  await page.waitForSelector('.sheet.fan');
  await sleep(300);
  assert.deepEqual(posts, [], 'the tap opens the popup and calls nothing');
  await assertSharedHeader(page, 'Kitchen Table Fan');
  assert.ok(await page.$('.sheet .tgl'));
  assert.ok(await page.$('.sheet [data-bar]'));
  assert.ok(await page.$('.sheet [data-osc]'));
  assert.ok(await page.$('.sheet [data-dir]'));
  assert.deepEqual(await page.$$eval('.sheet [data-preset]', (b) => b.map((x) => x.dataset.preset)), ['auto', 'sleep', 'breeze']);
  assert.equal(await checked(page), 'false');

  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'turn_on', entity_id: FAN });
  assert.equal(await checked(page), 'true');

  await barClick(page, 0.62);
  await sleep(500);
  const sp = posts.at(-1);
  assert.equal(sp.service, 'set_percentage');
  assert.equal(sp.entity_id, FAN);
  assert.ok([50, 75].includes(sp.data.percentage), `snapped to the 25% step (${sp.data.percentage})`);
  assert.equal(await page.$eval('.sheet [data-pct]', (e) => e.textContent), `${sp.data.percentage}%`);

  await page.click('.sheet [data-preset="sleep"]');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'set_preset_mode', entity_id: FAN, data: { preset_mode: 'sleep' } });
  await page.waitForFunction(() => document.querySelector('.sheet [data-preset="sleep"]').classList.contains('on'));

  await page.click('.sheet [data-osc]');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'oscillate', entity_id: FAN, data: { oscillating: true } });
  await page.waitForFunction(() => document.querySelector('.sheet [data-osc]').classList.contains('on'));

  await page.click('.sheet [data-dir]');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'set_direction', entity_id: FAN, data: { direction: 'reverse' } });
  await page.waitForFunction(() => document.querySelector('.sheet [data-dir]').dataset.dir === 'reverse');

  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'turn_off', entity_id: FAN });
  assert.equal(await checked(page), 'false');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('fan popup, speed-only fan: toggle and slider, no preset, oscillate or direction', { skip }, async () => {
  const { ctx, page, posts } = await open(speed.url);
  await tap(page, tile(FAN));
  await page.waitForSelector('.sheet.fan');
  await sleep(250);
  assert.ok(await page.$('.sheet [data-bar]'));
  assert.equal(await page.$('.sheet [data-osc]'), null);
  assert.equal(await page.$('.sheet [data-dir]'), null);
  assert.equal(await page.$('.sheet [data-preset]'), null);
  await barClick(page, 0.5);
  await sleep(500);
  assert.equal(posts.at(-1).service, 'set_percentage');
  const step = 100 / 12;
  const p = posts.at(-1).data.percentage;
  assert.ok(Math.abs(p / step - Math.round(p / step)) < 0.1 || p === 100, `percentage ${p} is a multiple of the 8.33% step`);
  await ctx.close();
});

test('fan popup, minimal fan: the toggle alone', { skip }, async () => {
  const { ctx, page, posts } = await open(minimal.url);
  await tap(page, tile(FAN));
  await page.waitForSelector('.sheet.fan');
  await sleep(250);
  await assertSharedHeader(page, 'Kitchen Table Fan');
  assert.equal(await page.$('.sheet [data-bar]'), null);
  assert.equal(await page.$('.sheet [data-osc]'), null);
  assert.equal(await page.$('.sheet [data-dir]'), null);
  assert.equal(await page.$('.sheet [data-preset]'), null);
  assert.equal(await page.$$eval('.sheet button', (b) => b.length), 1);
  assert.deepEqual(posts, []);
  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'turn_on', entity_id: FAN });
  assert.equal(await checked(page), 'true');
  await page.click('.sheet .tgl');
  await sleep(400);
  assert.deepEqual(posts.at(-1), { domain: 'fan', service: 'turn_off', entity_id: FAN });
  await ctx.close();
});

test('a tap outside closes every overlay and never reaches the paddle underneath; a tap inside and Escape behave', { skip }, async () => {
  const { ctx, page, posts } = await open(full.url, { init: FAKE_RTC });
  const popups = [[tile(ISLAND), 'light', ISLAND], [tile(FAN), 'fan', FAN], ['[data-pill="main"]', 'climate', THERMO], [tile(ECHO), 'generic', ECHO], ['[data-pill="lights"]', 'light', 'x'], ['[data-pill="security"]', 'security', 'x']];
  for (const [opener, cls, id] of popups) {
    await tap(page, opener);
    await page.waitForSelector(`.sheet.${cls}`);
    await sleep(250);
    const sh = await page.$eval('.sheet', (e) => e.getBoundingClientRect().toJSON());
    // The thermostat has no card: it is the ring and the face, so its "header" tap is the ring's top and its "inside" tap the face.
    const ring = cls === 'climate' ? await page.$eval('.nest', (e) => e.getBoundingClientRect().toJSON()) : null;
    await page.mouse.click(ring ? ring.x + ring.width / 2 : sh.x + sh.width / 2, ring ? ring.y + ring.height * 0.04 : sh.y + 8);
    await sleep(300);
    assert.ok(await page.$('.sheet'), `${cls}: a tap on the sheet's header does not close it`);
    await page.mouse.click(ring ? ring.x + ring.width / 2 : sh.x + 24, ring ? ring.y + ring.height * 0.8 : sh.y + sh.height - 24);
    await sleep(300);
    assert.ok(await page.$('.sheet'), `${cls}: a tap inside does not close it`);

    // Aim the outside tap at a paddle that sits clear of the sheet, so a leak would toggle something.
    const spot = await page.evaluate(() => {
      // The thermostat popup has no card, so what blocks a paddle is each dial, not the sheet around them.
      const dials = [...document.querySelectorAll('.sheet .nest')].map((e) => e.getBoundingClientRect());
      const blocks = dials.length ? dials : [document.querySelector('.sheet').getBoundingClientRect()];
      for (const t of document.querySelectorAll('.tz')) {
        const r = t.getBoundingClientRect();
        for (const fx of [0.5, 0.15, 0.85]) for (const fy of [0.5, 0.15, 0.85]) {
          const x = r.x + r.width * fx; const y = r.y + r.height * fy;
          if (blocks.every((sh) => x < sh.left - 4 || x > sh.right + 4 || y < sh.top - 4 || y > sh.bottom + 4)) return { x, y, id: t.closest('.gang').dataset.id };
        }
      }
      if (dials.length === 2) {
        const x = (dials[0].right + dials[1].left) / 2; const y = (dials[0].top + dials[0].bottom) / 2;
        const g = [...document.querySelectorAll('.gang')].find((e) => { const r = e.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
        return { x, y, id: g ? g.dataset.id : null };
      }
      return null;
    });
    if (cls !== 'security') assert.ok(spot, `${cls}: a paddle is visible outside the sheet`);
    await page.mouse.click(spot ? spot.x : 6, spot ? spot.y : 6);
    await closed(page);
    await sleep(250);
    assert.equal(await page.$('.sheet'), null, `${cls}: the outside tap closed the sheet and opened no other`);
    assert.equal(posts.filter((p) => p.entity_id !== id).length, 0, `${cls}: no paddle underneath was toggled`);
  }
  assert.equal(posts.length, 0, 'closing by an outside tap sends nothing');

  await tap(page, tile(ISLAND));
  await page.waitForSelector('.sheet.light');
  await page.keyboard.press('Escape');
  await closed(page);

  const CAM = 'camera.emmas_room_camera';
  await openPill(page, 'cameras');
  await page.waitForSelector('.sheet.cams .cm');
  await page.click(`.sheet.cams .cm[data-id="${CAM}"]`);
  await page.waitForSelector('.sheet.camview');
  await sleep(400);
  const cv = await page.$eval('.sheet.camview', (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
  await sleep(300);
  assert.ok(await page.$('.sheet.camview'), 'a tap on the camera picture does not close it');
  await page.mouse.click(4, 4);
  await page.waitForSelector('.sheet.cams .cm');
  assert.equal(await page.$('.sheet.camview'), null, 'a tap outside the picture closes the large view and returns to the Cameras popup');
  await page.click(`.sheet.cams .cm[data-id="${CAM}"]`);
  await page.waitForSelector('.sheet.camview');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet.cams .cm');
  await page.keyboard.press('Escape');
  await closed(page);

  // v2.9.7: the menu is a popup like the rest: a tap inside keeps it, a tap outside closes it and never reaches the paddle under it.
  await openHomeMenu(page);
  await page.waitForSelector('.scrim.in .sheet.menu');
  await sleep(300);
  const mb = await page.$eval('.sheet.menu', (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.click(mb.x + mb.width / 2, mb.y + 8);
  await sleep(300);
  assert.ok(await page.$('.sheet.menu'), 'a tap inside the menu keeps it open');
  const tg = await page.$eval(`${gang(FAN)} .tz`, (e) => e.getBoundingClientRect().toJSON());
  const hit = (x, y) => x >= mb.x && x <= mb.x + mb.width && y >= mb.y && y <= mb.y + mb.height;
  const px = tg.x + tg.width / 2; const py = tg.y + tg.height / 2;
  const [cx, cy] = hit(px, py) ? [px, mb.y + mb.height + 20] : [px, py];
  await page.mouse.click(cx, cy);
  await closed(page);
  await sleep(250);
  assert.equal(await page.$('.sheet'), null, 'the outside tap closed the menu');
  assert.equal(posts.length, 0, 'and did not toggle the paddle under it');
  await openHomeMenu(page);
  await page.waitForSelector('.sheet.menu');
  await page.keyboard.press('Escape');
  await closed(page);
  await ctx.close();
});
