'use strict';
// v2.9.232 (mock home, 853x533 @1.5x): Settings > Room Photos > Place lights puts a room's lights on its photo, and the open room on the panel
// shows a tap target there that turns that light on and off. Nothing here talks to a real home.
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
const settings = async () => (await (await fetch(`${s.url}/api/settings`)).json()).settings;

test('Place lights: pick a light, tap the photo; the open room shows it there and a tap toggles it', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const st = await settings(); if (st && st.rooms && st.rooms.v3 === true) break; await L.sleep(100); }
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  await page.waitForSelector('[data-spot-open="family_room"]');
  await page.click('[data-spot-open="family_room"]');
  await page.waitForSelector('[data-spot-pic="family_room"] img');
  await page.waitForFunction(() => { const i = document.querySelector('[data-spot-pic] img'); return i && i.complete && i.naturalWidth > 0; });
  const first = await page.getAttribute('.spot-chip.sel [data-spot-pick]', 'data-spot-pick');
  assert.match(first, /^(light|switch)\./);
  const pic = page.locator('[data-spot-pic="family_room"] img');
  await pic.scrollIntoViewIfNeeded();
  const img = await pic.boundingBox();
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await pic.click({ position: { x: img.width * 0.3, y: img.height * 0.6 } });
  await saved;
  const spot = ((await settings()).rooms.config.family_room.spots || []).find((x) => x.id === first);
  assert.ok(spot, 'saved with the room');
  assert.ok(Math.abs(spot.x - 0.3) < 0.02 && Math.abs(spot.y - 0.6) < 0.02, JSON.stringify(spot));
  assert.equal(await page.locator('.spot-mk').count(), 1, 'a marker on the photo');
  // v2.9.239: the light stays picked; a second tap adds a second place (a row of pendants is one light); its marker takes it away again
  assert.equal(await page.getAttribute('.spot-chip.sel [data-spot-pick]', 'data-spot-pick'), first, 'still the same light');
  const saved2 = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await pic.click({ position: { x: img.width * 0.5, y: img.height * 0.6 } });
  await saved2;
  assert.equal(((await settings()).rooms.config.family_room.spots || []).filter((x) => x.id === first).length, 2, 'two places for one light');
  assert.match(await page.textContent('.spot-chip.sel [data-spot-pick]'), /×2/);
  const saved3 = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await page.locator('[data-spot-del]').last().click();
  await saved3;
  assert.equal(((await settings()).rooms.config.family_room.spots || []).filter((x) => x.id === first).length, 1, 'the marker took that place away');
  await ctx.close();

  // The panel: the open room shows the light where it was placed; a tap turns it on or off.
  s.mock.setState(first, { state: 'off' });
  const c2 = await browser.newContext(L.FIRE); await c2.addInitScript(OPEN_CARDS); const p2 = await c2.newPage(); p2.setDefaultTimeout(8000);
  await p2.goto(s.url); await p2.waitForSelector('.cp-room'); await L.sleep(800);
  await p2.click('.cp-room[data-room="family_room"]');
  const btn = p2.locator(`.cp-spot[data-tog="${first}"]`);
  await btn.waitFor();
  await p2.waitForFunction((id) => { const b = document.querySelector(`.cp-spot[data-tog="${id}"]`); return b && parseFloat(b.style.left) > 0; }, first);
  const v = await p2.evaluate((id) => { const b = document.querySelector(`.cp-spot[data-tog="${id}"]`).getBoundingClientRect(); const h = document.querySelector('.cp-dhero').getBoundingClientRect(); return { inside: b.left >= h.left && b.right <= h.right && b.top >= h.top && b.bottom <= h.bottom, on: document.querySelector(`.cp-spot[data-tog="${id}"]`).classList.contains('on') }; }, first);
  assert.ok(v.inside, 'on the photo'); assert.equal(v.on, false);
  const before = s.mock.calls.length;
  await btn.click();
  await p2.waitForFunction((id) => document.querySelector(`.cp-spot[data-tog="${id}"]`).classList.contains('on'), first, { timeout: 5000 });
  const call = s.mock.calls.slice(before).find((c) => c.service === 'turn_on' || c.service === 'toggle');
  assert.ok(call, `a turn on went to Home Assistant: ${JSON.stringify(s.mock.calls.slice(before))}`);
  await c2.close();
});

test('v2.9.233 lights-off photo: the open room is drawn dark, no markers; a light that is on brings back its part of the lit photo; the lamp is the button', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const jpg = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'img', 'rooms', 'family-room.jpg'));
  const put = await (await fetch(`${s.url}/api/room-images/family_room__off`, { method: 'PUT', headers: { origin: s.url, 'content-type': 'image/jpeg' }, body: jpg })).json();
  assert.equal(put.ok, true);
  const st = await settings();
  const ids = st.rooms.config.family_room.main.lights.slice(0, 2);
  st.rooms.config.family_room.spots = [{ id: ids[0], x: 0.3, y: 0.5, r: 0.12 }, { id: ids[1], x: 0.7, y: 0.5 }];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  assert.equal((await settings()).rooms.config.family_room.spots[0].r, 0.12, 'glow size kept');
  for (const id of ids) s.mock.setState(id, { state: 'off' });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(8000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.click('.cp-room[data-room="family_room"]');
  await p.waitForSelector('.cp-dhero.lit-photo .cp-spots.ghost');
  assert.match(await p.$eval('.cp-dhero', (e) => e.style.backgroundImage), /family_room__off/, 'the dark photo is the base');
  assert.equal(await p.locator('.cp-glow.on').count(), 0, 'all off: nothing lit');
  assert.equal(await p.$eval('.cp-spots.ghost .cp-spot i', (e) => getComputedStyle(e).opacity), '0', 'no marker drawn');
  await p.waitForFunction((id) => { const b = document.querySelector(`.cp-spot[data-tog="${id}"]`); return b && parseFloat(b.style.width) >= 44; }, ids[0]);
  const before = s.mock.calls.length;
  await p.locator(`.cp-spot[data-tog="${ids[0]}"]`).click();
  await p.waitForFunction((id) => !!document.querySelector(`.cp-glow[data-glow="${id}"].on`), ids[0]);
  assert.ok(s.mock.calls.slice(before).some((x) => x.service === 'turn_on' || x.service === 'toggle'));
  assert.equal(await p.locator(`.cp-glow[data-glow="${ids[1]}"].on`).count(), 0, 'only that lamp lit');
  await c.close();
});

test('v2.9.235 lights-off photo: a lamp\'s glow follows its brightness, and follows the slider live while it is dragged', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const st = await settings();
  const spots = st.rooms.config.family_room.spots || [];
  assert.ok(spots.length >= 1, 'the spots from the test above');
  const id = spots[0].id;
  s.mock.setState(id, { state: 'on', attributes: { brightness: 255 } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(8000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.click('.cp-room[data-room="family_room"]');
  const op = () => p.$eval(`.cp-glow[data-glow="${id}"]`, (g) => Number(getComputedStyle(g).opacity));
  await p.waitForFunction((i) => { const g = document.querySelector(`.cp-glow[data-glow="${i}"].on`); return g && Number(getComputedStyle(g).opacity) > 0.95; }, id);
  s.mock.setState(id, { state: 'on', attributes: { brightness: 3 } }); // about 1%
  await p.waitForFunction((i) => { const g = document.querySelector(`.cp-glow[data-glow="${i}"].on`); return g && Number(getComputedStyle(g).opacity) < 0.35; }, id, { timeout: 6000 });
  const low = await op();
  assert.ok(low > 0.15 && low < 0.35, `dim but still showing (${low})`);
  // drag the light's own slider (open the lights list) to the far right: the glow comes up before anything repaints
  await p.click('[data-lights-more]');
  const sl = p.locator(`.cp-sub-lights [data-slider="${id}"]`);
  if (await sl.count()) {
    const b = await sl.boundingBox();
    await p.mouse.move(b.x + 4, b.y + b.height / 2); await p.mouse.down();
    await p.mouse.move(b.x + b.width + 20, b.y + b.height / 2, { steps: 6 });
    await p.waitForFunction((i) => Number(getComputedStyle(document.querySelector(`.cp-glow[data-glow="${i}"]`)).opacity) > 0.9, id, { timeout: 3000 });
    await p.mouse.up();
  }
  await c.close();
});

test('v2.9.238 Place lights & TV: every room has a Lights off row; tap the TV\'s four corners; what plays shows on the TV in the photo, and a tap opens the remote', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  await page.waitForSelector('[data-photo-row="family_room"]');
  const rooms = await page.$$eval('.photo-row:not(.off-row)', (els) => els.map((e) => e.dataset.photoRow));
  const offs = await page.$$eval('.off-row', (els) => els.map((e) => e.dataset.photoRow));
  assert.deepEqual(offs, rooms.map((k) => `${k}__off`), 'a Lights off row under every room');
  await page.click('[data-spot-open="family_room"]');
  await page.click('[data-spot-pick="__tv"]');
  assert.match(await page.textContent('.spot-help'), /top left corner \(1 of 4\)|starting top left/);
  const pic = page.locator('[data-spot-pic="family_room"] img');
  await pic.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => { const i = document.querySelector('[data-spot-pic] img'); return i && i.complete && i.naturalWidth > 0; });
  const corners = [[0.40, 0.30], [0.60, 0.28], [0.60, 0.46], [0.40, 0.45]];
  let saved = null;
  for (const [i, [x, y]] of corners.entries()) {
    const img = await pic.boundingBox();
    if (i === 3) saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
    await pic.click({ position: { x: img.width * x, y: img.height * y } });
  }
  await saved;
  const scr = (await settings()).rooms.config.family_room.screen;
  assert.equal(scr.length, 4);
  scr.forEach((p, i) => assert.ok(Math.abs(p[0] - corners[i][0]) < 0.02 && Math.abs(p[1] - corners[i][1]) < 0.02, JSON.stringify(scr)));
  assert.equal(await page.locator('.spot-tv .tv-q').count(), 1, 'the screen outlined on the photo');
  assert.match(await page.textContent('[data-photo-row="family_room"] .sub'), /TV placed/);
  await ctx.close();

  // the panel: nothing playing, no screen; a video playing in the room shows on the TV, bent to its corners
  const c2 = await browser.newContext(L.FIRE); await c2.addInitScript(OPEN_CARDS); const p2 = await c2.newPage(); p2.setDefaultTimeout(8000);
  await p2.goto(s.url); await p2.waitForSelector('.cp-room'); await L.sleep(800);
  await p2.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p2.click('.cp-room[data-room="family_room"]'); await p2.waitForSelector('.cp-dhero');
  assert.equal(await p2.locator('.cp-tvscr').count(), 0, 'nothing playing: the TV is dark');
  s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { media_title: 'The Bling Ring', app_name: 'Plezy', device_class: 'tv' } });
  await p2.waitForSelector('.cp-tvscr.placed');
  const g = await p2.evaluate(() => {
    const t = document.querySelector('.cp-tvscr').getBoundingClientRect(); const h = document.querySelector('.cp-dhero').getBoundingClientRect();
    return { l: (t.left - h.left) / h.width, r: (t.right - h.left) / h.width, t: (t.top - h.top) / h.height, b: (t.bottom - h.top) / h.height, tf: document.querySelector('.cp-tvscr').style.transform };
  });
  assert.match(g.tf, /^matrix3d\(/);
  assert.ok(g.l > 0.3 && g.r < 0.7 && g.t > 0.15 && g.b < 0.6, `on the TV's place in the photo: ${JSON.stringify(g)}`);
  await p2.click('.cp-tvscr');
  await p2.waitForSelector('.tvr-b', { timeout: 8000 });
  await c2.close();
});

test('v2.9.239 one light in several places: every place glows when it is on, and every place is a button', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const st = await settings();
  const id = st.rooms.config.family_room.main.lights[0];
  st.rooms.config.family_room.spots = [0.2, 0.35, 0.5, 0.65].map((x) => ({ id, x, y: 0.3, r: 0.05 }));
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  assert.equal((await settings()).rooms.config.family_room.spots.length, 4, 'all four kept');
  s.mock.setState(id, { state: 'off' });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(8000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  await p.waitForSelector('.cp-dhero.lit-photo');
  assert.equal(await p.locator(`.cp-glow[data-glow="${id}"]`).count(), 4);
  assert.equal(await p.locator(`.cp-spot[data-tog="${id}"]`).count(), 4);
  await p.waitForFunction((i) => [...document.querySelectorAll(`.cp-spot[data-tog="${i}"]`)].every((b) => parseFloat(b.style.width) >= 44), id);
  await p.locator(`.cp-spot[data-tog="${id}"]`).nth(2).click();
  await p.waitForFunction((i) => document.querySelectorAll(`.cp-glow[data-glow="${i}"].on`).length === 4, id);
  await c.close();
});

test('v2.9.240 room light: a light that is on lights the whole photo by its share; lights that are off just stay off (no dark patch); Room light is saved per light', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const st = await settings();
  const [a, b] = st.rooms.config.family_room.main.lights;
  st.rooms.config.family_room.spots = [{ id: a, x: 0.3, y: 0.4, r: 0.06, f: 0.6 }, { id: b, x: 0.7, y: 0.4, r: 0.06 }];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  assert.equal((await settings()).rooms.config.family_room.spots[0].f, 0.6, 'Room light kept');
  s.mock.setState(a, { state: 'on', attributes: { brightness: 255 } }); s.mock.setState(b, { state: 'off' });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(8000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  await p.waitForFunction(() => { const m = document.querySelector('[data-amb]'); return m && parseFloat(m.style.getPropertyValue('--amb')) > 0; });
  const v = await p.$eval('[data-amb]', (m) => ({ amb: parseFloat(m.style.getPropertyValue('--amb')), mask: m.style.webkitMaskImage || m.style.maskImage }));
  assert.ok(Math.abs(v.amb - 0.6) < 0.01, `the lamp at full lights 60% of the room (${v.amb})`);
  // v2.9.245: no dark patch around the light that is off: the room light is the lights-off photo brightened (no lamp glows in it)
  assert.ok(!/radial-gradient/.test(v.mask || ''), `no dark orb: ${v.mask}`);
  assert.match(await p.$eval('[data-amb]', (m) => m.style.backgroundImage), /family_room__off/, 'the room light is the lights-off photo');
  assert.match(await p.$eval('[data-amb]', (m) => getComputedStyle(m).filter), /brightness/);
  s.mock.setState(b, { state: 'on', attributes: { brightness: 255 } });
  await p.waitForFunction(() => parseFloat(document.querySelector('[data-amb]').style.getPropertyValue('--amb')) > 0.7);
  assert.equal(await p.$eval('[data-amb]', (m) => m.style.webkitMaskImage || m.style.maskImage), 'none', 'all on: no dark patches');
  await c.close();
});

test('v2.9.241 a lamp tap fades the photo (its layers are kept, not rebuilt), the room stays open, and with the TV placed what plays is on the TV, not a card', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const st = await settings();
  const [a, b] = st.rooms.config.family_room.main.lights;
  st.rooms.config.family_room.spots = [{ id: a, x: 0.3, y: 0.4, r: 0.06 }, { id: b, x: 0.7, y: 0.4, r: 0.06 }];
  st.rooms.config.family_room.screen = [[0.4, 0.3], [0.6, 0.28], [0.6, 0.46], [0.4, 0.45]];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  s.mock.setState(a, { state: 'on', attributes: { brightness: 255 } }); s.mock.setState(b, { state: 'off' });
  s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { media_title: 'The Bling Ring', app_name: 'Plezy', device_class: 'tv' } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(8000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  await p.waitForSelector('.cp-tvscr.placed');
  assert.equal(await p.locator('.cp-npc').count(), 0, 'no Now Playing card');
  assert.match(await p.textContent('.cp-tvcap'), /The Bling Ring/); // v2.9.243: the row under the TV
  await p.waitForSelector('.cp-tvcap.placed');
  const g = await p.evaluate(() => { const t = document.querySelector('.cp-tvscr').getBoundingClientRect(); const c = document.querySelector('.cp-tvcap').getBoundingClientRect(); return { below: c.top >= t.bottom - 2, mid: Math.abs((c.left + c.right) / 2 - (t.left + t.right) / 2), inScreen: !!document.querySelector('.cp-tvscr .cp-tvcap') }; });
  assert.ok(g.below && g.mid < 6 && !g.inScreen, `caption below the TV, centered: ${JSON.stringify(g)}`);
  await p.waitForFunction((i) => { const x = document.querySelector(`.cp-spot[data-tog="${i}"]`); return x && parseFloat(x.style.width) >= 44; }, b);
  await p.evaluate(() => { window.__k = [document.querySelector('[data-amb]'), document.querySelector('.cp-tvscr')]; });
  await p.locator(`.cp-spot[data-tog="${b}"]`).click();
  await p.waitForFunction((i) => document.querySelector(`.cp-glow[data-glow="${i}"].on`), b);
  const v = await p.evaluate(() => ({ open: document.querySelector('.cp-root').classList.contains('detail'), same: document.querySelector('[data-amb]') === window.__k[0] && document.querySelector('.cp-tvscr') === window.__k[1] }));
  assert.deepEqual(v, { open: true, same: true });
  await c.close();
});

test('v2.9.243 Home screen: Settings > Idle picks a room; the panel opens on it full screen, and the clock returns to it', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  const st = await settings();
  st.idle.homeRoom = 'kitchen';
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url);
  await p.waitForFunction(() => document.querySelector('.cp-root.detail .cp-dshow span') && /Kitchen/.test(document.querySelector('.cp-dshow span').textContent));
  await p.click('[data-detail-close]'); await p.waitForSelector('.cp-room[data-room="kitchen"]');
  assert.equal(await p.evaluate(() => document.querySelector('.cp-root').classList.contains('detail')), false, 'Back shows the Rooms list');
  await p.click('#cpClock');
  await p.waitForFunction(() => document.querySelector('.cp-root.detail') && /Kitchen/.test(document.querySelector('.cp-dshow span').textContent));
  const sp = await c.newPage(); await sp.goto(`${s.url}/settings#idle`);
  await sp.waitForSelector('[data-idle-home]');
  assert.equal(await sp.inputValue('[data-idle-home]'), 'kitchen');
  const saved = sp.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await sp.selectOption('[data-idle-home]', '');
  await saved;
  assert.equal((await settings()).idle.homeRoom, '');
  await c.close();
});

test('v2.9.244 the open room: temperature alone top right; a vacuum placed on the photo shows its status and battery and a tap starts it; a long press on a lamp opens its dimmer (no toggle); the controls hide and come back', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.kitchen) break; await L.sleep(100); }
  const st = await settings();
  st.idle.homeRoom = '';
  const cfg = st.rooms.config.kitchen;
  const lamp = (cfg.main.lights || [])[0];
  cfg.spots = [{ id: lamp, x: 0.3, y: 0.4, r: 0.06 }, { id: 'vacuum.roborock_s6_pure', x: 0.6, y: 0.7 }];
  const saved = await (await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) })).json();
  assert.ok(saved.settings.rooms.config.kitchen.spots.some((x) => x.id === 'vacuum.roborock_s6_pure'), 'a device may be placed');
  s.mock.setState(lamp, { state: 'on', attributes: { brightness: 128, supported_color_modes: ['brightness'], color_mode: 'brightness' } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="kitchen"]');
  await p.waitForSelector('.cp-dev.placed[data-dev="vacuum.roborock_s6_pure"]');
  // the temperature: top right, no icon
  const t = await p.evaluate(() => { const b = document.querySelector('.cp-dtemp-tr'); if (!b) return null; const r = b.getBoundingClientRect(); const d = document.querySelector('.cp-detail').getBoundingClientRect(); return { right: d.right - r.right, top: r.top - d.top, svg: !!b.querySelector('svg') }; });
  if (t) assert.ok(t.right < 40 && t.top < 40 && !t.svg, JSON.stringify(t));
  // the vacuum chip: status and battery, a tap runs it
  assert.match(await p.textContent('.cp-dev[data-dev="vacuum.roborock_s6_pure"]'), /Docked/);
  let before = s.mock.calls.length;
  await p.click('.cp-dev[data-dev="vacuum.roborock_s6_pure"]');
  await p.waitForFunction((n) => true, before);
  await L.sleep(400);
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.domain, x.service]), [['vacuum', 'start']]);
  // a long press on the lamp: its dimmer, and no toggle
  await p.waitForFunction((id) => { const b = document.querySelector(`.cp-spot[data-tog="${id}"]`); return b && parseFloat(b.style.left) > 0; }, lamp);
  const bb = await p.locator(`.cp-spot[data-tog="${lamp}"]`).boundingBox();
  before = s.mock.calls.length;
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await L.sleep(700); await p.mouse.up();
  await p.waitForSelector('.cp-lpop');
  assert.equal(s.mock.calls.length, before, 'the long press did not toggle the lamp');
  assert.match(await p.textContent('.cp-lpop'), /50%|49%|51%/);
  const sl = await p.locator('.cp-lpop .cp-slider').boundingBox();
  await p.mouse.click(sl.x + sl.width * 0.9, sl.y + sl.height / 2);
  await L.sleep(500);
  const bri = s.mock.calls.slice(before).find((x) => x.service === 'turn_on' && x.data && (x.data.brightness_pct != null || x.data.brightness != null));
  assert.ok(bri, `the dimmer set the brightness: ${JSON.stringify(s.mock.calls.slice(before))}`);
  await p.mouse.click(5, 5); // outside closes it
  await p.waitForFunction(() => !document.querySelector('.cp-lpop'));
  // the controls hide by themselves, a tap on Controls brings them back
  await p.waitForFunction(() => document.querySelector('.cp-root').classList.contains('cards-off'), null, { timeout: 15000 });
  assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.cp-dcards')).pointerEvents), 'none');
  await p.click('[data-cards-show]');
  await p.waitForFunction(() => !document.querySelector('.cp-root').classList.contains('cards-off'));
  await c.close();
});

test('v2.9.244 Settings: drag a box over a device; on the panel a tap anywhere in that box runs it (not only on its text); controls come back only from the Controls button', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.kitchen) break; await L.sleep(100); }
  const st0 = await settings(); st0.idle.homeRoom = ''; st0.rooms.config.kitchen.spots = [];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st0) });
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  await page.click('[data-spot-open="kitchen"]');
  await page.click('[data-spot-pick="vacuum.roborock_s6_pure"]');
  await page.waitForFunction(() => { const i = document.querySelector('[data-spot-pic] img'); return i && i.complete && i.naturalWidth > 0; });
  const pic = page.locator('[data-spot-pic="kitchen"] img'); await pic.scrollIntoViewIfNeeded();
  const b = await pic.boundingBox();
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.6); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.7, { steps: 5 }); await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.8, { steps: 5 }); await page.mouse.up();
  await saved;
  const sp = (await settings()).rooms.config.kitchen.spots.find((x) => x.id === 'vacuum.roborock_s6_pure');
  assert.ok(sp && Math.abs(sp.x - 0.6) < 0.02 && Math.abs(sp.y - 0.7) < 0.02 && Math.abs(sp.w - 0.2) < 0.02 && Math.abs(sp.h - 0.2) < 0.02, JSON.stringify(sp));
  assert.equal(await page.locator('.spot-area.sel').count(), 1, 'the box shows in Settings');
  await ctx.close();

  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="kitchen"]');
  await p.waitForFunction(() => { const h = document.querySelector('.cp-devhit'); return h && parseFloat(h.style.width) > 20; });
  const hb = await p.locator('.cp-devhit').boundingBox();
  const before = s.mock.calls.length;
  await p.mouse.click(hb.x + 6, hb.y + 6); // a corner of the box, away from the text
  await L.sleep(500);
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.domain, x.service]), [['vacuum', 'start']]);
  // a tap on the photo no longer brings the controls back; the Controls button does
  await p.evaluate(() => document.querySelector('.cp-root').classList.add('cards-off'));
  await p.mouse.click(hb.x - 120 > 0 ? hb.x - 120 : 300, 200);
  await L.sleep(300);
  assert.equal(await p.evaluate(() => document.querySelector('.cp-root').classList.contains('cards-off')), true, 'a photo tap leaves them hidden');
  await p.click('[data-cards-show]');
  assert.equal(await p.evaluate(() => document.querySelector('.cp-root').classList.contains('cards-off')), false);
  await c.close();
});

// a small see-through PNG (RGBA), one colour
function rgbaPng(w, h, [r, g, b, a]) {
  const zlib = require('zlib');
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4, 'latin1'); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('v2.9.245 room assets: add one in Settings (off and on PNGs, an entity found by search, moved and sized by dragging); the room shows the picture that matches the entity, a tap toggles it, Show off hides it', { skip, timeout: 150000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.family_room) break; await L.sleep(100); }
  const st0 = await settings(); st0.idle.homeRoom = '';
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st0) });
  const tmp = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'sh-asset-'));
  const offF = require('path').join(tmp, 'tree-off.png'); const onF = require('path').join(tmp, 'tree-on.png');
  fs.writeFileSync(offF, rgbaPng(60, 100, [20, 90, 30, 255])); fs.writeFileSync(onF, rgbaPng(60, 100, [250, 210, 60, 200]));
  // the server takes only real PNG or WebP bytes
  const bad = await fetch(`${s.url}/api/room-assets/abcdef12-on`, { method: 'PUT', headers: { origin: s.url, 'content-type': 'image/png' }, body: Buffer.from('not a png') });
  assert.equal(bad.status, 415);
  const cross = await fetch(`${s.url}/api/room-assets/abcdef12-on`, { method: 'PUT', headers: { origin: 'http://evil.example', 'content-type': 'image/png' }, body: fs.readFileSync(offF) });
  assert.equal(cross.status, 403);

  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  const saved = () => page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  let sv = saved(); await page.click('[data-as-add="family_room"]'); await sv;
  const id = (await settings()).rooms.config.family_room.assets[0].id;
  // the two pictures
  for (const [side, f] of [['off', offF], ['on', onF]]) {
    const chooser = page.waitForEvent('filechooser');
    await page.click(`[data-as-up="family_room|${id}|${side}"]`);
    sv = saved(); await (await chooser).setFiles(f); await sv;
  }
  // the entity, found by search
  await page.click(`[data-as-ent="family_room|${id}"]`);
  await page.fill('[data-pick-q]', 'switch');
  const pick = page.locator('.pick-row[data-pick-add^="switch."]').first();
  const ent = await pick.getAttribute('data-pick-add');
  sv = saved(); await pick.click(); await sv;
  await page.fill(`[data-as-name="family_room|${id}"]`, 'Christmas tree');
  // placed: it appears in the middle of the photo with the picture's shape; drag it to move it, drag a corner to size it
  await page.click(`[data-as-place="family_room|${id}"]`);
  await page.waitForFunction(() => { const i = document.querySelector('[data-spot-pic] img'); return i && i.complete && i.naturalWidth > 0; });
  await page.waitForSelector('.spot-art.sel .art-h.br');
  await L.sleep(800);
  const pic = page.locator('[data-spot-pic="family_room"] > img'); await pic.scrollIntoViewIfNeeded();
  const b = await pic.boundingBox();
  let a0 = (await settings()).rooms.config.family_room.assets[0];
  assert.ok(Math.abs(a0.x - 0.5) < 0.01 && Math.abs(a0.w - 0.25) < 0.01, JSON.stringify(a0));
  assert.ok(Math.abs(a0.h - 0.25 * (b.width / b.height) / 0.6) < 0.02, `the box has the picture's shape: ${JSON.stringify(a0)}`);
  const art = await page.locator('.spot-art.sel').boundingBox();
  sv = saved();
  await page.mouse.move(art.x + art.width / 2, art.y + art.height / 2); await page.mouse.down();
  await page.mouse.move(art.x + art.width / 2 - b.width * 0.1, art.y + art.height / 2 - b.height * 0.05, { steps: 8 }); await page.mouse.up();
  await sv; await L.sleep(300);
  const a1 = (await settings()).rooms.config.family_room.assets[0];
  assert.ok(Math.abs(a1.x - (a0.x - 0.1)) < 0.01 && Math.abs(a1.y - (a0.y - 0.05)) < 0.01 && a1.w === a0.w, `moved: ${JSON.stringify(a1)}`);
  const hb = await page.locator('.spot-art.sel .art-h.br').boundingBox();
  sv = saved();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - b.width * 0.1, hb.y + hb.height / 2, { steps: 8 }); await page.mouse.up();
  await sv; await L.sleep(300);
  const a = (await settings()).rooms.config.family_room.assets[0];
  assert.ok(Math.abs(a.w - 0.15) < 0.01, `smaller: ${JSON.stringify(a)}`);
  assert.ok(Math.abs(a.h / a.w - a1.h / a1.w) < 0.02, 'it kept its shape');
  assert.ok(Math.abs((a.x - a.w / 2) - (a1.x - a1.w / 2)) < 0.005 && Math.abs((a.y - a.h / 2) - (a1.y - a1.h / 2)) < 0.005, 'the top left corner stayed put');
  // the Size slider
  sv = saved(); await page.locator('[data-art-size]').fill('30'); await sv;
  assert.ok(Math.abs((await settings()).rooms.config.family_room.assets[0].w - 0.3) < 0.005);
  // the angle: the round handle on top, dragged to the right, tilts it; the Angle and Turn sliders too
  await L.sleep(300);
  const rh = await page.locator('.spot-art.sel [data-art-rot]').boundingBox();
  const ab = await page.locator('.spot-art.sel').boundingBox();
  sv = saved();
  await page.mouse.move(rh.x + rh.width / 2, rh.y + rh.height / 2); await page.mouse.down();
  const cx = ab.x + ab.width / 2; const cy = ab.y + ab.height / 2; const R = cy - (rh.y + rh.height / 2);
  await page.mouse.move(cx + R * Math.sin(Math.PI / 9), cy - R * Math.cos(Math.PI / 9), { steps: 8 }); await page.mouse.up();
  await sv;
  const ar = (await settings()).rooms.config.family_room.assets[0].rot;
  assert.ok(Math.abs(ar - 20) <= 3, `tilted about 20 degrees: ${ar}`);
  sv = saved(); await page.locator('[data-art-rot-sl]').fill('-12'); await sv;
  sv = saved(); await page.locator('[data-art-turn-sl]').fill('35'); await sv;
  const at = (await settings()).rooms.config.family_room.assets[0];
  assert.equal(at.rot, -12); assert.equal(at.turn, 35);
  assert.match(await page.getAttribute('.spot-art.sel', 'style'), /rotateY\(35deg\) rotate\(-12deg\)/);
  assert.equal(a.name, 'Christmas tree'); assert.equal(a.entity, ent); assert.equal(a.hasOn, true); assert.equal(a.hasOff, true); assert.equal(a.show, true);
  assert.equal(await page.locator('.spot-art.sel img').count(), 1, 'the picture shows in the editor');
  const got = await fetch(`${s.url}/api/room-assets/${id}-on?v=${a.v}`);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), fs.readFileSync(onF), 'the PNG is kept as it was (see-through parts too)');
  await ctx.close();

  // the panel
  s.mock.setState(ent, { state: 'off' });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  const sel = `.cp-asset[data-asset="${id}"]`;
  await p.waitForFunction((q) => { const h = document.querySelector(q); return h && parseFloat(h.style.width) > 20; }, sel);
  const vis = () => p.evaluate((q) => { const el = document.querySelector(q); return { on: el.classList.contains('on'), off: getComputedStyle(el.querySelector('img.off')).opacity, onImg: getComputedStyle(el.querySelector('img.on')).opacity }; }, sel);
  await L.sleep(600);
  assert.deepEqual(await vis(), { on: false, off: '1', onImg: '0' });
  assert.match(await p.getAttribute(sel, 'style'), /rotateY\(35deg\) rotate\(-12deg\)/, 'the panel shows it at the same angle');
  const before = s.mock.calls.length;
  await p.click(sel);
  await p.waitForFunction((q) => document.querySelector(q).classList.contains('on'), sel);
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.domain, x.service, [].concat(x.data.entity_id)[0]]), [[ent.split('.')[0], 'turn_on', ent]]);
  await L.sleep(700);
  assert.deepEqual(await vis(), { on: true, off: '0', onImg: '1' });
  // out of season: Show off keeps it but hides it
  const st = await settings(); st.rooms.config.family_room.assets[0].show = false;
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  await p.waitForFunction((q) => !document.querySelector(q), sel);
  assert.equal((await settings()).rooms.config.family_room.assets.length, 1);
  await c.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('v2.9.245 TV caption: picked in Settings it gets a box under the TV; moved, sized and angled like an asset; the panel draws the caption in that box', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.family_room) break; await L.sleep(100); }
  const st0 = await settings(); st0.idle.homeRoom = '';
  st0.rooms.config.family_room.screen = [[0.4, 0.3], [0.6, 0.28], [0.6, 0.46], [0.4, 0.45]]; delete st0.rooms.config.family_room.cap;
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st0) });
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  await page.click('[data-spot-open="family_room"]');
  await page.waitForFunction(() => { const i = document.querySelector('[data-spot-pic] > img'); return i && i.complete && i.naturalWidth > 0; });
  const saved = () => page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  let sv = saved(); await page.click('[data-cap-pick="family_room"]'); await sv;
  const c0 = (await settings()).rooms.config.family_room.cap;
  assert.ok(c0 && Math.abs(c0.x - 0.5) < 0.01 && c0.y > 0.46 && c0.y < 0.56, `under the TV: ${JSON.stringify(c0)}`);
  await page.waitForSelector('.spot-art.cap.sel .art-h.br');
  assert.match(await page.textContent('.spot-art.cap'), /Plezy/);
  const pic = page.locator('[data-spot-pic="family_room"] > img'); await pic.scrollIntoViewIfNeeded();
  const b = await pic.boundingBox();
  const cb = await page.locator('.spot-art.cap.sel').boundingBox();
  sv = saved();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await page.mouse.down();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2 + b.height * 0.1, { steps: 8 }); await page.mouse.up();
  await sv;
  const c1 = (await settings()).rooms.config.family_room.cap;
  assert.ok(Math.abs(c1.y - (c0.y + 0.1)) < 0.01 && c1.x === c0.x, `moved: ${JSON.stringify(c1)}`);
  // wider: the right edge follows the finger, the height (the text size) stays
  const hb = await page.locator('.spot-art.cap.sel .art-h.br').boundingBox();
  sv = saved();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + b.width * 0.1, hb.y + hb.height / 2, { steps: 8 }); await page.mouse.up();
  await sv;
  const c15 = (await settings()).rooms.config.family_room.cap;
  assert.ok(Math.abs(c15.w - (c1.w + 0.1)) < 0.01 && Math.abs(c15.h - c1.h) < 0.002, `wider, same height: ${JSON.stringify(c15)}`);
  assert.ok(Math.abs((c15.x - c15.w / 2) - (c1.x - c1.w / 2)) < 0.005, 'the left edge stayed put');
  sv = saved(); await page.locator('[data-cap-h]').fill('60'); await sv;
  sv = saved(); await page.locator('[data-art-rot-sl]').fill('-8'); await sv;
  const c2 = (await settings()).rooms.config.family_room.cap;
  assert.ok(Math.abs(c2.h - 0.06) < 0.002 && Math.abs(c2.w - c15.w) < 0.002 && c2.rot === -8, JSON.stringify(c2));
  await ctx.close();

  s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { media_title: 'Digger', app_name: 'Plezy', device_class: 'tv' } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  await p.waitForSelector('.cp-tvcap.boxed.placed');
  const g = await p.evaluate(() => { const t = document.querySelector('.cp-tvcap'); const r = t.getBoundingClientRect(); const h = document.querySelector('.cp-dhero').getBoundingClientRect(); return { w: parseFloat(t.style.width), hw: h.width, tf: t.style.transform, fs: parseFloat(getComputedStyle(t).fontSize), ht: parseFloat(t.style.height), text: t.textContent }; });
  assert.match(g.text, /Digger/);
  assert.match(g.tf, /rotate\(-8deg\)/);
  assert.ok(g.w > g.hw * c2.w * 0.9, `as wide as set (the photo is cropped to fill, so a little wider): ${JSON.stringify(g)}`);
  assert.ok(Math.abs(g.fs - g.ht * 0.46) < 1, 'the text size follows the height');
  assert.equal(await p.evaluate(() => document.querySelector('.cp-tvcap').classList.contains('scroll')), false, 'a short title stands still');
  // a long title scrolls, and keeps scrolling through repaints (the same caption is kept)
  s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { media_title: 'The Lord of the Rings: The Return of the King (Extended Edition)', app_name: 'Plezy', device_class: 'tv' } });
  await p.waitForFunction(() => /Extended/.test(document.querySelector('.cp-tvcap').textContent) && document.querySelector('.cp-tvcap').classList.contains('scroll'));
  await p.evaluate(() => { window.__cap = document.querySelector('.cp-tvcap'); });
  // it scrolls at a readable pace (about two letter-heights a second), and lifting the photo out and back (what a repaint does) keeps its place
  const m1 = await p.evaluate(() => { const m = document.querySelector('.cp-tvcap b .mq'); const a = m.getAnimations()[0]; const fs = parseFloat(getComputedStyle(document.querySelector('.cp-tvcap')).fontSize); const kf = a.effect.getKeyframes(); const dist = -parseFloat(/-?[\d.]+/.exec(kf[2].transform)[0]); const move = (kf[2].computedOffset - kf[1].computedOffset) * a.effect.getTiming().duration / 1000; return { speed: dist / move, fs, t: a.currentTime }; });
  assert.ok(m1.speed <= Math.max(10, m1.fs * 2.2) + 0.5, `slow: ${JSON.stringify(m1)}`);
  // one way only: a pause, then left all the way round (a copy of the title follows, so the loop is seamless); it never slides back
  const dir = await p.evaluate(() => { const m = document.querySelector('.cp-tvcap b .mq'); const kf = m.getAnimations()[0].effect.getKeyframes().map((k) => parseFloat(/-?[\d.]+(?=px)/.exec(k.transform) || 0)); const c = m.querySelector('.mq2'); const f = m.querySelector('.mq1'); return { kf, copy: c && c.textContent === f.textContent, hidden: c && c.getAttribute('aria-hidden') }; });
  assert.ok(dir.kf.length === 3 && dir.kf[0] === 0 && dir.kf[1] === 0 && dir.kf[2] < 0, `left only: ${JSON.stringify(dir)}`);
  assert.equal(dir.copy, true, 'a copy follows'); assert.equal(dir.hidden, 'true', 'the copy is not read out twice');
  const m2 = await p.evaluate(() => { const h = document.querySelector('.cp-dhero'); const par = h.parentNode; const nx = h.nextSibling; h.remove(); par.insertBefore(h, nx); const a = document.querySelector('.cp-tvcap b .mq').getAnimations()[0]; return { t: a && a.currentTime, n: document.querySelector('.cp-tvcap b .mq').getAnimations().length }; });
  assert.ok(m2.n === 1 && m2.t >= m1.t, `kept its place through a repaint: ${JSON.stringify([m1, m2])}`);
  s.mock.setState(L.KITCHEN_LIGHT || 'light.kitchen_island_lights', { state: 'on', attributes: { brightness: 90 } });
  await L.sleep(1500);
  assert.equal(await p.evaluate(() => document.querySelector('.cp-tvcap') === window.__cap), true, 'not rebuilt by an unrelated change');
  await c.close();
});

test('v2.9.245 a receiver as an asset: a tap opens its controls (power, volume in dB that stops at 0 dB, mute, input, sound mode); the picture follows its power', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  const DEN = 'media_player.denon_avr_s760h';
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.family_room) break; await L.sleep(100); }
  const st = await settings(); st.idle.homeRoom = '';
  const id = 'avr0test01';
  const png = rgbaPng(40, 20, [30, 30, 30, 255]);
  for (const side of ['on', 'off']) assert.equal((await fetch(`${s.url}/api/room-assets/${id}-${side}`, { method: 'PUT', headers: { origin: s.url, 'content-type': 'image/png' }, body: png })).status, 200);
  st.rooms.config.family_room.assets = [{ id, name: 'Denon AVR', entity: DEN, x: 0.66, y: 0.57, w: 0.12, h: 0.06, show: true, hasOn: true, hasOff: true, v: '1' }];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  s.mock.setState(DEN, { state: 'on', attributes: { source: 'Game', volume_level: 0.27, is_volume_muted: false, sound_mode: 'DOLBY DIGITAL' } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  const sel = `.cp-asset[data-asset="${id}"]`;
  await p.waitForFunction((q) => { const h = document.querySelector(q); return h && parseFloat(h.style.width) > 10; }, sel);
  assert.equal(await p.evaluate((q) => document.querySelector(q).classList.contains('on'), sel), true, 'on: the power-on picture');
  let before = s.mock.calls.length;
  await p.click(sel);
  await p.waitForSelector('.cp-avr');
  assert.equal(s.mock.calls.length, before, 'opening the controls sends nothing');
  assert.match(await p.textContent('.cp-avr'), /Game · DOLBY DIGITAL/);
  assert.match(await p.textContent('[data-avr-v]'), /^-53 dB$/);
  const calls = () => s.mock.calls.slice(before).map((x) => [x.service, x.data.source || x.data.sound_mode || x.data.volume_level || x.data.is_volume_muted]);
  // Input and Sound mode are dropdowns showing the current ones
  assert.equal(await p.inputValue('[data-avr-sel="source"]'), 'Game');
  assert.equal(await p.inputValue('[data-avr-sel="mode"]'), 'DOLBY DIGITAL');
  await p.selectOption('[data-avr-sel="source"]', 'Blu-ray');
  await p.waitForFunction(() => document.querySelector('[data-avr-sel="source"]').value === 'Blu-ray' && /Blu-ray/.test(document.querySelector('[data-avr-sub]').textContent));
  await p.selectOption('[data-avr-sel="mode"]', 'STEREO');
  await p.waitForFunction(() => /Blu-ray · STEREO/.test(document.querySelector('[data-avr-sub]').textContent));
  // the volume: all the way up is 0 dB (level 0.8), never more
  const sl = await p.locator('.cp-avr [data-avr-vol]').boundingBox();
  await p.mouse.click(sl.x + sl.width - 1, sl.y + sl.height / 2);
  await L.sleep(800);
  const vols = s.mock.calls.slice(before).filter((x) => x.service === 'volume_set').map((x) => x.data.volume_level);
  assert.ok(vols.length && Math.max(...vols) <= 0.8 && Math.max(...vols) >= 0.75, `volume ${vols}`);
  await p.click('[data-avr-cmd="mute"]');
  await L.sleep(300);
  assert.deepEqual(calls().filter((x) => x[0] !== 'volume_set'), [['select_source', 'Blu-ray'], ['select_sound_mode', 'STEREO'], ['volume_mute', true]]);
  // power off: the popup says Off, the photo shows the power-off picture
  before = s.mock.calls.length;
  await p.click('[data-avr-cmd="power"]');
  await p.waitForFunction(() => /Off/.test(document.querySelector('[data-avr-sub]').textContent));
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.domain, x.service]), [['media_player', 'turn_off']]);
  await p.waitForFunction((q) => !document.querySelector(q).classList.contains('on'), sel);
  await p.mouse.click(5, 5);
  await p.waitForFunction(() => !document.querySelector('.cp-avr'));
  await c.close();
});

test('v2.9.245 a device\'s name and status can be hidden: Settings switch; the fan is then just a tap (toggle) and a long press sets its speed; with a box, nothing shows', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  const FAN = 'fan.family_room_ceiling_fan';
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.family_room) break; await L.sleep(100); }
  const st = await settings(); st.idle.homeRoom = ''; st.rooms.config.family_room.assets = [];
  const cfg = st.rooms.config.family_room;
  if (!cfg.items.some((x) => x.id === FAN) && !(cfg.main.lights || []).includes(FAN)) cfg.items.push({ id: FAN });
  cfg.spots = [{ id: FAN, x: 0.5, y: 0.2 }];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  // Settings: the switch
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); await ctx.addInitScript(OPEN_CARDS);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  await page.click('[data-spot-open="family_room"]');
  await page.click(`[data-spot-pick="${FAN}"]`);
  const box = page.locator(`[data-spot-t="family_room|${FAN}"]`);
  assert.equal(await box.isChecked(), true, 'shown by default');
  const sv = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await box.uncheck(); await sv;
  assert.equal((await settings()).rooms.config.family_room.spots.find((x) => x.id === FAN).t, false);
  await ctx.close();
  // the panel: an icon only; a tap toggles; a long press opens the speed
  s.mock.setState(FAN, { state: 'off', attributes: { percentage: 0 } });
  const c = await browser.newContext(L.FIRE); await c.addInitScript(OPEN_CARDS); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  const chip = `.cp-dev.bare[data-dev="${FAN}"]`;
  await p.waitForSelector(`${chip}.placed`);
  assert.equal((await p.textContent(chip)).trim(), '', 'no name, no On/Off');
  const look = await p.evaluate((q) => { const e = document.querySelector(q); const cs = getComputedStyle(e); const svg = e.querySelector('svg'); return { bg: cs.backgroundColor, border: cs.borderColor, icon: svg ? getComputedStyle(svg).display : 'none', w: e.getBoundingClientRect().width }; }, chip);
  assert.deepEqual([look.bg, look.icon], ['rgba(0, 0, 0, 0)', 'none'], `nothing visible: ${JSON.stringify(look)}`);
  assert.ok(look.w >= 36, 'still a finger-sized tap spot');
  let before = s.mock.calls.length;
  await p.click(chip);
  await L.sleep(400);
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.domain, x.service]), [['fan', 'turn_on']]);
  const bb = await p.locator(chip).boundingBox();
  before = s.mock.calls.length;
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down(); await L.sleep(700); await p.mouse.up();
  await p.waitForSelector('.cp-fanpop');
  await L.sleep(300);
  assert.equal(s.mock.calls.length, before, 'the long press did not toggle it');
  const sl = await p.locator('.cp-fanpop .cp-slider').boundingBox();
  await p.mouse.click(sl.x + sl.width * 0.5, sl.y + sl.height / 2);
  await L.sleep(800);
  const sp = s.mock.calls.slice(before).find((x) => x.service === 'set_percentage');
  assert.ok(sp && sp.data.percentage >= 40 && sp.data.percentage <= 60, JSON.stringify(s.mock.calls.slice(before)));
  await p.mouse.click(5, 5);
  // with a box drawn over it: nothing visible, the box is the button
  const st2 = await settings(); st2.rooms.config.family_room.spots = [{ id: FAN, x: 0.5, y: 0.2, w: 0.2, h: 0.1, t: false }];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st2) });
  await p.waitForFunction((f) => !document.querySelector(`.cp-dev[data-dev="${f}"]`) && document.querySelector(`.cp-devhit.solo[data-tog="${f}"]`), FAN);
  await p.waitForFunction(() => parseFloat(document.querySelector('.cp-devhit.solo').style.width) > 20);
  const hb = await p.locator('.cp-devhit.solo').boundingBox();
  before = s.mock.calls.length;
  await p.mouse.click(hb.x + 8, hb.y + 8);
  await L.sleep(400);
  assert.equal(s.mock.calls.slice(before).filter((x) => x.domain === 'fan').length, 1, 'a tap in the box toggles the fan');
  await c.close();
});

test('v2.9.245 an open room starts with its controls hidden (a refresh too); its name, bottom middle, shows them and hides them again; no Controls button', { skip, timeout: 90000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.kitchen) break; await L.sleep(100); }
  const st = await settings(); st.idle.homeRoom = 'kitchen';
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  const c = await browser.newContext(L.FIRE); const p = await c.newPage(); p.setDefaultTimeout(10000); // no OPEN_CARDS here
  await p.goto(s.url);
  await p.waitForSelector('.cp-root.detail [data-cards-show]');
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await L.sleep(600);
  const look = () => p.evaluate(() => { const r = (el) => el.getBoundingClientRect(); const n = document.querySelector('[data-cards-show]'); const h = document.querySelector('.cp-dhero'); const cards = document.querySelector('.cp-dcards');
    return { off: document.querySelector('.cp-root').classList.contains('cards-off'), text: n.textContent.trim(), mid: Math.abs((r(n).left + r(n).right) / 2 - (r(h).left + r(h).right) / 2), gap: r(h).bottom - r(n).bottom, aboveCards: r(n).bottom <= r(cards).top + 1, cardsOpacity: getComputedStyle(cards).opacity, topName: !!document.querySelector('.cp-dtop .cp-dname'), fs: parseFloat(getComputedStyle(n).fontSize) }; });
  let v = await look();
  assert.equal(v.off, true, 'hidden when the page loads on a room');
  assert.equal(v.text, 'Kitchen'); assert.ok(!/Controls/.test(v.text));
  assert.ok(v.mid < 4 && v.gap > 10 && v.gap < 60, `bottom middle, a little off the edge: ${JSON.stringify(v)}`);
  assert.equal(v.topName, false, 'not also at the top');
  assert.ok(v.fs >= 18, 'a good size');
  await p.click('[data-cards-show]'); await L.sleep(600);
  v = await look();
  assert.equal(v.off, false); assert.equal(v.cardsOpacity, '1'); assert.ok(v.aboveCards, 'the name rises above the controls');
  await p.click('[data-cards-show]'); await L.sleep(500);
  assert.equal((await look()).off, true, 'a second tap hides them');
  // another room, then a refresh: hidden each time
  await p.click('[data-detail-close]'); await p.click('.cp-room[data-room="family_room"]'); await L.sleep(600);
  assert.equal((await look()).off, true);
  await p.reload(); await p.waitForSelector('.cp-root.detail [data-cards-show]'); await L.sleep(800);
  assert.equal((await look()).off, true, 'hidden after a refresh');
  await c.close();
  const st2 = await settings(); st2.idle.homeRoom = '';
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st2) });
});

test('v2.9.245 an asset can turn on with another (a child reaching for the tree): set in Settings; it shows on and off with the tree, and a tap on it toggles the tree', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  for (let i = 0; i < 80; i++) { const x = await settings(); if (x && x.rooms && x.rooms.v3 === true && x.rooms.config && x.rooms.config.family_room) break; await L.sleep(100); }
  const st = await settings(); st.idle.homeRoom = '';
  const SW = Object.keys((await (await fetch(`${s.url}/api/state`)).json()).entities).find((id) => /^switch\./.test(id));
  const png = rgbaPng(30, 50, [20, 120, 40, 255]);
  for (const id of ['tree000001', 'kid0000001']) for (const side of ['on', 'off']) await fetch(`${s.url}/api/room-assets/${id}-${side}`, { method: 'PUT', headers: { origin: s.url, 'content-type': 'image/png' }, body: png });
  st.rooms.config.family_room.assets = [
    { id: 'tree000001', name: 'Tree', entity: SW, x: 0.5, y: 0.5, w: 0.1, h: 0.3, show: true, hasOn: true, hasOff: true, v: '1' },
    { id: 'kid0000001', name: 'Kid', entity: '', x: 0.62, y: 0.6, w: 0.08, h: 0.2, show: true, hasOn: true, hasOff: true, v: '1' },
  ];
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: { origin: s.url, 'content-type': 'application/json' }, body: JSON.stringify(st) });
  // Settings: Kid > Turns on with: Tree
  const ctx = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.goto(`${s.url}/settings#photos`);
  const sv = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await page.selectOption('[data-as-follow="family_room|kid0000001"]', 'tree000001'); await sv;
  assert.equal((await settings()).rooms.config.family_room.assets.find((a) => a.id === 'kid0000001').follow, 'tree000001');
  assert.equal(await page.locator('[data-as-ent="family_room|kid0000001"]').count(), 0, 'no device of its own to link');
  assert.equal(await page.locator('[data-as-follow="family_room|tree000001"] option[value="kid0000001"]').count(), 0, 'the tree cannot follow the kid back');
  await ctx.close();
  // the panel
  s.mock.setState(SW, { state: 'off' });
  const c = await browser.newContext(L.FIRE); const p = await c.newPage(); p.setDefaultTimeout(10000);
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(800);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-room[data-room="family_room"]');
  const kid = '.cp-asset[data-asset="kid0000001"]';
  await p.waitForFunction((q) => { const h = document.querySelector(q); return h && parseFloat(h.style.width) > 5; }, kid);
  assert.equal(await p.evaluate((q) => document.querySelector(q).classList.contains('on'), kid), false);
  s.mock.setState(SW, { state: 'on' });
  await p.waitForFunction((q) => document.querySelector(q).classList.contains('on'), kid);
  const before = s.mock.calls.length;
  await p.click(kid);
  await p.waitForFunction((q) => !document.querySelector(q).classList.contains('on'), kid);
  assert.deepEqual(s.mock.calls.slice(before).map((x) => [x.service, [].concat(x.data.entity_id)[0]]), [['turn_off', SW]], 'a tap on the kid toggles the tree');
  assert.equal(await p.evaluate(() => document.querySelector('.cp-asset[data-asset="tree000001"]').classList.contains('on')), false, 'the tree went off too');
  await c.close();
});
