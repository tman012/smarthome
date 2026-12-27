'use strict';
// v2.9.176 (mock home, 853x533 @1.5x): room tile names never move when media starts or stops, the TV remote shows the TV's screen capture
// with the Live TV label, every slider row has the same track, and the Weather screen has the hourly card top right and the days along the bottom.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_CARDS } = require('./cards-open');
const fs = require('fs');
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const L = require('./sidebar-audit-lib');

let browser; let s;
before(async () => { if (skip) return; browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); s = await L.startStack(); });
after(async () => { if (s) await s.close(); if (browser) await browser.close(); });

async function open(url = '/') {
  const ctx = await browser.newContext(L.FIRE); await ctx.addInitScript(OPEN_CARDS); const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(s.url + url); await page.waitForSelector('.cp-room'); await L.sleep(900);
  return { ctx, page };
}

test('Rooms grid: every tile name sits at the same raised position with or without the Now Playing strip', { skip, timeout: 60000 }, async () => {
  L.quiet(s);
  const { ctx, page } = await open();
  const names = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.cp-room')].slice(0, 8).map((t) => { const rg = document.createRange(); rg.selectNodeContents(t.querySelector('.cp-room-name')); const n = rg.getBoundingClientRect(); const r = t.getBoundingClientRect(); return [t.dataset.room, { fromTop: +(n.top - r.top).toFixed(1), h: +r.height.toFixed(1), strip: !!t.querySelector('.tile-strip')}]; })));
  const idle = await names();
  assert.ok(Object.values(idle).every((x) => !x.strip));
  s.mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { media_title: 'Blue', media_artist: 'Joni Mitchell', device_class: 'speaker' } });
  await page.waitForSelector('.cp-room.np', { timeout: 8000 });
  await L.sleep(500);
  const busy = await names();
  assert.ok(Object.values(busy).some((x) => x.strip), 'a tile shows the strip');
  for (const k of Object.keys(idle)) assert.ok(Math.abs(idle[k].fromTop - busy[k].fromTop) < 0.6, `${k}: name moved ${idle[k].fromTop} -> ${busy[k].fromTop}`);
  const tops = Object.values(idle).map((x) => x.fromTop);
  assert.ok(tops.every((t) => Math.abs(t - tops[0]) < 0.6), `all names share one position: ${tops}`);
  assert.ok(tops[0] > idle[Object.keys(idle)[0]].h * 0.5, 'v2.9.192: bottom left, in the lower half of the tile');
  await ctx.close();
});

test('TV remote in Live TV: the screen capture is in the frame, labeled Live TV, from the idle ADB entity', { skip, timeout: 60000 }, async () => {
  L.quiet(s); L.liveTv(s, 'idle');
  const { ctx, page } = await open();
  await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.cp-dhero');
  // v2.9.231: the open room's playing line (same style as the tile) under the room name
  await page.waitForSelector('.cp-dplay [data-np-kind="video"]');
  const strip = await page.$eval('.cp-dplay [data-np-kind="video"]', (e) => e.innerText.replace(/\s+/g, ' ').trim());
  assert.match(strip, /Live TV/); assert.ok(!/tivi/i.test(strip), strip);
  await page.click('.cp-dplay [data-np-kind="video"] .cp-npc-title'); // v2.9.237: the Now Playing card
  await page.waitForSelector('.tvr-dpad');
  await page.waitForFunction(() => { const i = document.querySelector('.tvc-screen img'); return !!i && i.complete && i.naturalWidth > 0; });
  const v = await page.evaluate(() => ({ title: document.querySelector('.tvr-np h1').textContent, noart: document.querySelector('.tvc-screen').classList.contains('noart'), src: document.querySelector('.tvc-screen img').getAttribute('src'), text: document.querySelector('.sheet.tvr').innerText }));
  assert.equal(v.title, 'Live TV'); assert.equal(v.noart, false); assert.match(v.src, /^\/api\/media\/media_player\.android_tv_192_168_1_126/);
  assert.ok(!/tiviglass|tivimate/i.test(v.text));
  await ctx.close();
});

test('v2.9.237: every slider card in an open room has the same track width and height, value centered beneath, the switch top right, an icon', { skip, timeout: 60000 }, async () => {
  L.quiet(s);
  const { ctx, page } = await open();
  let cur = null;
  for (let i = 0; i < 80; i++) { cur = (await (await fetch(`${s.url}/api/settings`)).json()).settings; if (cur && cur.rooms && cur.rooms.v3 === true) break; await L.sleep(100); }
  const cfg = cur.rooms.config.family_room;
  cfg.items = [...(cfg.items || []).filter((i) => !['light.family_room_lamp', 'fan.family_room_ceiling_fan'].includes(i.id)), { id: 'light.family_room_lamp' }, { id: 'fan.family_room_ceiling_fan' }];
  cfg.main.lights = (cfg.main.lights || []).filter((id) => id !== 'light.family_room_lamp');
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(cur) });
  s.mock.setState('fan.family_room_ceiling_fan', { state: 'on', attributes: { percentage: 41.6 } });
  await ctx.close();
  const t = await open();
  await t.page.click('.cp-room[data-room="family_room"]'); await t.page.waitForSelector('.cp-fan-row .cp-slider');
  const k = await t.page.evaluate(() => {
    const r = (e) => e.getBoundingClientRect();
    return [...document.querySelectorAll('.cp-dcards .cp-rows > .cp-row, .cp-dcards .cp-mainwrap > .cp-row')].filter((row) => row.querySelector('.cp-slider')).map((row) => {
      const tr = r(row.querySelector('.cp-track')); const v = r(row.querySelector('.cp-val')); const tg = r(row.querySelector('.cp-tog')); const c = r(row);
      return { id: row.dataset.main ? 'main' : row.dataset.id, left: tr.left, top: tr.top, width: tr.width, vx: v.left + v.width / 2, below: v.top >= tr.bottom - 8, togTopRight: tg.bottom <= tr.top && c.right - tg.right < 40, icons: row.querySelectorAll('.cp-row-ico').length };
    });
  });
  assert.ok(k.length >= 3, JSON.stringify(k));
  for (const x of k) {
    assert.ok(Math.abs(x.top - k[0].top) < 0.5 && Math.abs(x.width - k[0].width) < 0.5, `track ${x.id}: ${x.top}/${x.width} vs ${k[0].top}/${k[0].width}`);
    assert.ok(Math.abs(x.vx - (x.left + x.width / 2)) < 1.5 && x.below, `${x.id} value centered under the track`);
    assert.ok(x.togTopRight, `${x.id} switch top right`);
    assert.equal(x.icons, 1);
  }
  await t.ctx.close();
});

test('Weather (v2.9.267): open hero + quiet metrics + 6-point hourly on left, vertical week card on right, location top right', { skip, timeout: 60000 }, async () => {
  L.quiet(s);
  const { ctx, page } = await open();
  await page.route('**/api/weather**', async (route) => { const r = await route.fetch(); let j = {}; try { j = await r.json(); } catch { /* none */ } j.location = 'Manchester, MD'; await route.fulfill({ response: r, json: j }); });
  await L.PANEL.find((p) => p.key === 'weather').open(page, s);
  await page.waitForSelector('[data-wx-loc]:not([hidden])');
  const v = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const sheet = r('.sheet.hub.weather'); const hours = r('.wx-hours'); const week = r('.wx-week'); const hero = r('.wx-hero'); const loc = r('.wx-loc'); const metrics = r('.wx-metrics');
    return { sheet: { l: sheet.left, r: sheet.right }, hours, week, hero, loc, metrics, nh: document.querySelectorAll('[data-wx-hour]').length, nd: document.querySelectorAll('[data-wx-day]').length, nm: document.querySelectorAll('[data-wx-metric]').length };
  });
  assert.equal(v.nh, 6); assert.ok(v.nd >= 5 && v.nd <= 7); assert.ok(v.nm >= 1 && v.nm <= 4);
  assert.ok(v.hero.bottom <= v.metrics.top + 2 && v.metrics.bottom <= v.hours.top && v.hours.right <= v.week.left, 'hero, metrics and hourly stack on the left; week sits on the right');
  assert.ok(Math.abs(v.hours.bottom - v.week.bottom) < 2, 'hourly and week cards align along the bottom');
  assert.ok(v.loc.right > v.sheet.r - 70 && v.loc.top < 70, 'location top right');
  await ctx.close();
});

test('Music: no bottom bar and no Not Playing when nothing plays; the library fills the space; the bar returns when something plays', { skip, timeout: 60000 }, async () => {
  L.quiet(s);
  const { ctx, page } = await open();
  await L.PANEL.find((x) => x.key === 'music').open(page, s);
  await L.sleep(700);
  const idle = await page.evaluate(() => { const bar = document.querySelector('.mu-bar'); const sheet = document.querySelector('.sheet.mu').getBoundingClientRect(); const main = document.querySelector('.mu-v-home').getBoundingClientRect(); return { display: getComputedStyle(bar).display, text: document.querySelector('.sheet.mu').innerText, mainBottom: main.bottom, sheetBottom: sheet.bottom }; });
  assert.equal(idle.display, 'none'); assert.ok(!/not playing/i.test(idle.text.replace(/Nothing playing/, '')));
  assert.ok(idle.sheetBottom - idle.mainBottom < 6, `content reaches the bottom (${idle.mainBottom} vs ${idle.sheetBottom})`);
  s.mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { media_title: 'Blue', media_artist: 'Joni Mitchell', device_class: 'speaker' } });
  await page.waitForFunction(() => { const b = document.querySelector('.mu-bar'); return b && getComputedStyle(b).display !== 'none'; }, null, { timeout: 8000 });
  const on = await page.evaluate(() => ({ t: document.querySelector('.mu-bar [data-bar-title]').textContent, h: document.querySelector('.mu-bar').getBoundingClientRect().height }));
  assert.equal(on.t, 'Blue'); assert.ok(on.h > 40);
  await ctx.close();
});

test('v2.9.231 open room: "N lights" under Main opens out every light; the Main slider stops at 1%; the temperature opens Climate', { skip, timeout: 60000 }, async () => {
  L.quiet(s);
  const { ctx, page } = await open();
  await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.cp-main-row');
  const more = page.locator('[data-lights-more]');
  assert.equal(await more.count(), 1, 'Main with several lights offers the list');
  assert.equal(await page.locator('.cp-sub-lights').count(), 0, 'closed at first: just Main');
  await more.click(); await page.waitForSelector('.cp-sub-lights .cp-row [data-tog]');
  const n = await page.locator('.cp-sub-lights .cp-row').count();
  assert.ok(n >= 2, `one row per light (${n})`);
  assert.equal(await page.locator('[data-lights-more]').getAttribute('aria-expanded'), 'true');
  const sl = page.locator('[data-room-bri]');
  if (await sl.count()) {
    await page.locator('.cp-main-row [data-room-pwr]').click(); await L.sleep(400); // make sure Main is on
    if (!(await page.locator('.cp-main-row.on').count())) { await page.locator('.cp-main-row [data-room-pwr]').click(); await L.sleep(400); }
    const b = await sl.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x - 60, b.y + b.height / 2, { steps: 6 });
    assert.equal((await page.locator('.cp-main-row .cp-val').textContent()).trim(), '1%', 'all the way left is 1%, not Off');
    await page.mouse.up();
  }
  await page.locator('[data-lights-more]').click(); await L.sleep(300);
  assert.equal(await page.locator('.cp-sub-lights').count(), 0, 'closes again');
  if (await page.locator('[data-open-climate]').count()) {
    await page.locator('[data-open-climate]').click();
    await page.waitForSelector('.sheet.climate');
    assert.equal((await page.locator('.cp-nav button.on').textContent()).trim(), 'Climate');
  }
  await ctx.close();
});
