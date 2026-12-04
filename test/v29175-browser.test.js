'use strict';
// v2.9.175 (mock Home Assistant only; no real device is ever called): the Now Playing strip on the open room's photo and on the Rooms tiles,
// tapping it, a room's media players in Settings, and the per-panel switches for the full-screen Now Playing.
// SHOT_DIR=<dir> also writes the four renders.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = process.env.SHOT_DIR || '';
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, name) }) : null);
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const SHIELD = 'media_player.shield_2';

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  return startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-175b-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
}
async function page0(s, url = '/') {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${s.port}${url}`);
  return { ctx, page, errors };
}
const waitUntil = async (s, pred) => {
  for (let i = 0; i < 80; i++) {
    const g = (await s.req({ path: '/api/settings' })).json;
    if (g && g.settings && pred(g.settings)) return g.settings;
    await sleep(50);
  }
  throw new Error('settings were not saved in time');
};
const quiet = (s) => {
  // Nothing plays: the Android TVs and the SHIELDs the fixtures start with go to standby, the Echos are idle already.
  for (const id of ['media_player.android_tv_192_0_2_1220', 'media_player.android_tv_192_0_2_1126', 'media_player.shield_2', 'media_player.shield']) s.mock.setState(id, { state: 'standby' });
};
const playVideo = (s) => s.mock.setState(SHIELD, { state: 'playing', attributes: { media_title: 'The Bling Ring', app_name: 'Plezy', device_class: 'tv' } });
const playMusic = (s) => s.mock.setState(KITCHEN, { state: 'playing', attributes: { media_title: 'Christmas In My Home Town', media_artist: 'Charley Pride', device_class: 'speaker' } });

test('open room: the strip shows only what plays, video wins, the pause button does not navigate, a tap opens the TV page', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="family_room"]');
    await sleep(500);
    assert.equal(await page.locator('.tile-strip').count(), 0, 'nothing playing: no tile shows a strip');
    await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.locator('.np-strip').count(), 0, 'nothing playing: the photo is as before');
    assert.equal(await page.locator('.cp-dhero.has-np').count(), 0);

    playVideo(s);
    await page.waitForSelector('.np-strip');
    const v = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      const hero = r(document.querySelector('.cp-dhero'));
      return { hero, strip: r(document.querySelector('.np-strip')), name: r(document.querySelector('.cp-dfoot b')),
        title: document.querySelector('.np-strip .meta b').textContent, sub: document.querySelector('.np-strip .meta span').textContent, kind: document.querySelector('.np-strip').dataset.npKind };
    });
    assert.deepEqual([v.title, v.sub, v.kind], ['The Bling Ring', 'SHIELD · Plezy', 'video']);
    assert.ok(Math.abs(v.strip.bottom - v.hero.bottom) < 2 && Math.abs(v.strip.width - v.hero.width) < 2, 'along the foot of the photo');
    assert.ok(v.name.bottom <= v.strip.top + 1, 'the room name sits above the strip');
    assert.ok(v.name.left - v.hero.left < v.hero.width * 0.15, 'room name stays lower left');
    await shot(page, 'room-nowplaying-v29175.png');

    // The pause button plays or pauses; it does not open anything.
    const before0 = s.mock.calls.length;
    await page.click('.np-strip [data-act]');
    await sleep(300);
    const calls = s.mock.calls.slice(before0).filter((c) => c.domain === 'media_player');
    assert.deepEqual(calls.map((c) => `${c.service} ${c.data.entity_id}`), [`media_play_pause ${SHIELD}`]);
    assert.equal(await page.locator('.tvr-body, .tvr').count(), 0, 'the button does not open the TV page');

    // A tap on the strip opens the room's TV page with the remote.
    await page.click('.np-strip .meta');
    await page.waitForSelector('.tvr-b', { timeout: 8000 });
    assert.ok(await page.locator('.tvr-dpad').count() > 0, 'the remote');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('open room: music shows when only music plays, and a tap opens Now Playing', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="kitchen"]');
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.locator('.np-strip').count(), 0);
    playMusic(s);
    await page.waitForSelector('.np-strip[data-np-kind="music"]');
    assert.equal(await page.textContent('.np-strip .meta b'), 'Christmas In My Home Town');
    assert.equal(await page.textContent('.np-strip .meta span'), 'Charley Pride');
    await shot(page, 'room-nowplaying-music-v29175.png');
    // The overlay the music starting would have raised on its own is not what is being tested: close it if it came up.
    await page.evaluate(() => { const n = document.getElementById('npo'); if (n && !n.hidden) document.dispatchEvent(new Event('sh:idle-home')); });
    await sleep(300);
    await page.click('.np-strip .meta');
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Rooms grid: only tiles with something playing get a strip; tapping a tile still opens the room', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    playVideo(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="family_room"].np');
    assert.equal(await page.locator('.cp-room.np').count(), 1);
    assert.equal(await page.locator('.cp-room[data-room="kitchen"] .tile-strip').count(), 0);
    assert.equal(await page.textContent('.cp-room[data-room="family_room"] .tile-strip b'), 'The Bling Ring');
    playMusic(s);
    await page.waitForSelector('.cp-room[data-room="kitchen"].np');
    assert.equal(await page.textContent('.cp-room[data-room="kitchen"] .tile-strip .meta > span'), 'Charley Pride');
    await page.evaluate(() => { const n = document.getElementById('npo'); if (n && !n.hidden) document.dispatchEvent(new Event('sh:idle-home')); });
    await sleep(300);
    await shot(page, 'rooms-grid-nowplaying-v29175.png');
    const r = await page.evaluate(() => { const t = document.querySelector('.cp-room[data-room="family_room"]').getBoundingClientRect(); const s0 = document.querySelector('.cp-room[data-room="family_room"] .tile-strip').getBoundingClientRect(); const n = document.querySelector('.cp-room[data-room="family_room"] .cp-room-name').getBoundingClientRect(); return { tile: t.toJSON(), strip: s0.toJSON(), nameText: document.querySelector('.cp-room[data-room="family_room"] .cp-room-name').textContent }; });
    assert.ok(r.strip.bottom <= r.tile.bottom && r.strip.left >= r.tile.left && r.strip.height < r.tile.height / 3);
    await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.textContent('.cp-dfoot b'), 'Family Room');
    // With a room open, the side list of rooms shows no strips.
    assert.equal(await page.locator('.cp-room .tile-strip:visible').count(), 0);
    // Playback stops (and a stale paused Echo): everything goes back to how it was.
    s.mock.setState(SHIELD, { state: 'standby' });
    s.mock.setState(KITCHEN, { state: 'paused' });
    await page.waitForFunction(() => !document.querySelector('.np-strip'));
    assert.equal(await page.locator('.cp-dhero.has-np').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Settings > Rooms: a room\'s media players show the defaults, take an added player, and an emptied list is kept', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s, '/settings#rooms');
    await page.waitForSelector('.room-card[data-room="kitchen"]');
    await waitUntil(s, (st) => st.rooms.v3 === true);
    assert.deepEqual(await page.$$eval('.room-card[data-room="kitchen"] [data-media-item]', (e) => e.map((x) => x.dataset.mediaItem)), [KITCHEN]);
    assert.ok(!('media' in (await waitUntil(s, () => true)).rooms.config.kitchen), 'nothing was written for the defaults');
    await page.click('.room-card[data-room="kitchen"] [data-pick-open="kitchen"][data-list="media"]');
    await page.waitForSelector('.picker .pick-row');
    const doms = await page.$$eval('.pick-row[data-pick-add]', (els) => [...new Set(els.map((e) => e.dataset.pickAdd.split('.')[0]))]);
    assert.deepEqual(doms, ['media_player']);
    await page.fill('[data-pick-q]', 'shield');
    await page.click('.pick-row[data-pick-add="media_player.shield"]');
    let st = await waitUntil(s, (x) => x.rooms.config.kitchen.media && x.rooms.config.kitchen.media.length === 2);
    assert.deepEqual(st.rooms.config.kitchen.media.map((m) => m.id), [KITCHEN, 'media_player.shield']);
    await shot(page, 'settings-room-media-v29175.png');
    await page.click(`.room-card[data-room="kitchen"] [data-remove="kitchen"][data-list="media"][data-eid="${KITCHEN}"]`);
    await page.click('.room-card[data-room="kitchen"] [data-remove="kitchen"][data-list="media"][data-eid="media_player.shield"]');
    st = await waitUntil(s, (x) => Array.isArray(x.rooms.config.kitchen.media) && x.rooms.config.kitchen.media.length === 0);
    assert.deepEqual(st.rooms.config.kitchen.media, []);
    assert.equal(await page.locator('.room-card[data-room="kitchen"] [data-media-item]').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('This Panel: the full-screen music switch is per device and stops the takeover; the default is on', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/settings/.test(r.url())) posts.push(r.url()); });
    await page.goto(`http://127.0.0.1:${s.port}/settings#panel`);
    await page.waitForSelector('[data-overlay="movie"]');
    assert.equal(await page.locator('[data-nav="panel"]').count(), 1);
    assert.deepEqual(await page.$$eval('[data-overlay]', (e) => e.map((x) => x.checked)), [true, true], 'on by default');
    await shot(page, 'settings-overlay-v29175.png');
    await page.locator('[data-overlay="music"]').evaluate((e) => e.click());
    await sleep(300);
    assert.deepEqual(await page.$$eval('[data-overlay]', (e) => e.map((x) => x.checked)), [true, false]);
    assert.equal(await page.evaluate(() => [localStorage.getItem('sh.overlay.movie'), localStorage.getItem('sh.overlay.music')]).then((a) => a.join()), ',off');
    assert.deepEqual(posts, [], 'nothing about it goes to the server');
    // Music starts: this panel does not get taken over.
    await page.goto(`http://127.0.0.1:${s.port}/`);
    await page.waitForSelector('.cp-room[data-room="kitchen"]');
    await sleep(500);
    playMusic(s);
    await sleep(2500);
    assert.equal(await page.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden || !n.classList.contains('in'); }), true, 'no takeover');
    await ctx.close();

    // Another panel (a fresh browser profile) keeps the default: the music takes it over.
    const other = await browser.newContext(FIRE);
    const p2 = await other.newPage();
    p2.setDefaultTimeout(6000);
    s.mock.setState(KITCHEN, { state: 'idle' });
    await p2.goto(`http://127.0.0.1:${s.port}/`);
    await p2.waitForSelector('.cp-room[data-room="kitchen"]');
    await sleep(500);
    playMusic(s);
    await p2.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
    await other.close();
  } finally { await s.close(); }
});
