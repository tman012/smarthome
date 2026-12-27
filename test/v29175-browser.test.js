'use strict';
// v2.9.175 (mock Home Assistant only; no real device is ever called): the Now Playing strip on the open room's photo and on the Rooms tiles,
// tapping it, a room's media players in Settings, and the per-panel switches for the full-screen Now Playing.
// SHOT_DIR=<dir> also writes the four renders.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { OPEN_CARDS } = require('./cards-open');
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
  const ctx = await browser.newContext(FIRE); await ctx.addInitScript(OPEN_CARDS);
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

test('v2.9.237 open room: a Now Playing card top right shows only what plays, video wins; a tap opens the TV remote', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="family_room"]');
    await sleep(500);
    assert.equal(await page.locator('.tile-strip').count(), 0, 'nothing playing: no tile shows a strip');
    await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.locator('.cp-npc').count(), 0, 'nothing playing: no card');

    playVideo(s);
    await page.waitForSelector('.cp-npc');
    const v = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      return { hero: r(document.querySelector('.cp-dhero')), card: r(document.querySelector('.cp-npc-in')), name: r(document.querySelector('.cp-dshow span')),
        title: document.querySelector('.cp-npc-title').textContent, app: document.querySelector('.cp-npc-app').textContent.trim(), sub: (document.querySelector('.cp-npc-sub') || {}).textContent || '', kind: document.querySelector('.cp-npc-in').dataset.npKind };
    });
    assert.deepEqual([v.title, v.app, v.kind], ['The Bling Ring', 'Plezy', 'video']);
    assert.match(v.sub, /^Playing/);
    assert.ok(v.hero.right - v.card.right < 30 && v.card.top - v.hero.top < 30, 'top right of the photo');
    assert.ok(v.card.bottom < v.name.top, 'clear of the room name (it is at the bottom)');
    assert.equal(await page.locator('.cp-npc button, .cp-npc [data-act]').count(), 0, 'no play / pause button: the whole card is the control');
    await shot(page, 'room-nowplaying-v29237.png');
    await page.click('.cp-npc-in');
    await page.waitForSelector('.tvr-b', { timeout: 8000 });
    assert.ok(await page.locator('.tvr-dpad').count() > 0, 'the remote');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('v2.9.237 open room: music shows on the card when only music plays, and a tap opens the Music page', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-room[data-room="kitchen"]');
    // the house's "music full screen" would take over the screen on its own when the music starts: not what is tested here
    const st = (await (await fetch(`http://127.0.0.1:${s.port}/api/settings`)).json()).settings; st.idle = { ...(st.idle || {}), musicFull: false };
    const base = `http://127.0.0.1:${s.port}`;
    await fetch(`${base}/api/settings`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(st) });
    await sleep(600);
    await page.click('.cp-room[data-room="kitchen"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.locator('.cp-npc').count(), 0);
    playMusic(s);
    await page.waitForSelector('.cp-npc-in[data-np-kind="music"]');
    assert.equal(await page.textContent('.cp-npc-title'), 'Christmas In My Home Town');
    assert.equal(await page.textContent('.cp-npc-sub'), 'Charley Pride');
    await page.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
    await page.click('.cp-npc-in');
    await page.waitForSelector('.sheet.mu', { timeout: 8000 });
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
    assert.equal(await page.evaluate(() => document.querySelector('.cp-room[data-room="family_room"] .tile-strip .pl-run').childNodes[0].textContent), 'The Bling Ring');
    playMusic(s);
    await page.waitForSelector('.cp-room[data-room="kitchen"].np');
    assert.equal(await page.evaluate(() => document.querySelector('.cp-room[data-room="kitchen"] .tile-strip .pl-text').innerText), 'Christmas In My Home Town'); // v2.9.195: one line, the song title (the artist line is gone)
    await page.evaluate(() => { const n = document.getElementById('npo'); if (n && !n.hidden) document.dispatchEvent(new Event('sh:idle-home')); });
    await sleep(300);
    await shot(page, 'rooms-grid-nowplaying-v29175.png');
    const r = await page.evaluate(() => { const t = document.querySelector('.cp-room[data-room="family_room"]').getBoundingClientRect(); const s0 = document.querySelector('.cp-room[data-room="family_room"] .tile-strip').getBoundingClientRect(); const n = document.querySelector('.cp-room[data-room="family_room"] .cp-room-name').getBoundingClientRect(); return { tile: t.toJSON(), strip: s0.toJSON(), nameText: document.querySelector('.cp-room[data-room="family_room"] .cp-room-name').textContent }; });
    assert.ok(r.strip.bottom <= r.tile.bottom && r.strip.left >= r.tile.left && r.strip.height < r.tile.height / 3);
    await page.evaluate(() => { const b = document.querySelector('[data-detail-close]'); if (b) b.click(); }); await page.click('.cp-room[data-room="family_room"]');
    await page.waitForSelector('.cp-dhero');
    assert.equal(await page.textContent('.cp-dshow span'), 'Family Room');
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

test('v2.9.229: the full-screen music switch is a house setting (saved on the server, so any browser can turn it off for the tablet) and stops the takeover; the default is on', { skip }, async () => {
  const s = await stack();
  try {
    quiet(s);
    const ctx = await browser.newContext(FIRE); await ctx.addInitScript(OPEN_CARDS);
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(`http://127.0.0.1:${s.port}/settings#panel`);
    await page.waitForSelector('[data-overlay="movie"]');
    // v2.9.226: no separate This Panel entry; #panel lands on Idle, where the Full Screen Now Playing card lives.
    assert.equal(await page.locator('[data-nav="panel"]').count(), 0);
    assert.deepEqual(await page.$$eval('[data-overlay]', (e) => e.map((x) => x.checked)), [true, true], 'on by default');
    await shot(page, 'settings-overlay-v29175.png');
    const saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
    await page.locator('[data-overlay="music"]').evaluate((e) => e.click());
    await saved;
    assert.deepEqual(await page.$$eval('[data-overlay]', (e) => e.map((x) => x.checked)), [true, false]);
    const idle = await page.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.idle);
    assert.equal(idle.musicFull, false, 'saved for the house'); assert.equal(idle.movieFull, true);
    await ctx.close();

    // The tablet (a different browser profile that never opened Settings) follows it: music starts, no takeover.
    const tab = await browser.newContext(FIRE); await tab.addInitScript(OPEN_CARDS);
    const p2 = await tab.newPage();
    p2.setDefaultTimeout(6000);
    await p2.goto(`http://127.0.0.1:${s.port}/`);
    await p2.waitForSelector('.cp-room[data-room="kitchen"]');
    await sleep(500);
    playMusic(s);
    await sleep(2500);
    assert.equal(await p2.evaluate(() => !document.querySelector('.sheet.mu') && !(document.getElementById('npo') && !document.getElementById('npo').hidden)), true, 'no takeover');
    await tab.close();

    // Turned back on: music takes the tablet over again (the Music page, never the old overlay).
    const c3 = await browser.newContext(FIRE); await c3.addInitScript(OPEN_CARDS);
    const p3 = await c3.newPage();
    p3.setDefaultTimeout(6000);
    await p3.goto(`http://127.0.0.1:${s.port}/settings#panel`);
    await p3.waitForSelector('[data-overlay="music"]');
    const back = p3.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
    await p3.locator('[data-overlay="music"]').evaluate((e) => e.click());
    await back;
    s.mock.setState(KITCHEN, { state: 'idle' });
    await p3.goto(`http://127.0.0.1:${s.port}/`);
    await p3.waitForSelector('.cp-room[data-room="kitchen"]');
    await sleep(500);
    playMusic(s);
    await p3.waitForSelector('.sheet.mu');
    assert.equal(await p3.evaluate(() => { const n = document.getElementById('npo'); return !n || n.hidden; }), true, 'the old overlay stays down');
    await c3.close();
  } finally { await s.close(); }
});
