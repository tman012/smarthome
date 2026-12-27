'use strict';
// v2.9.178 (mock Home Assistant and mock Plex only; no real device is ever called): a TV show on Plex shows on the Rooms tile and the open room's
// strip, a show and a song share the strip, and each side opens its own page (the room's TV page, the full-screen music page).
// SHOT_DIR=<dir> also writes the renders.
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
const { startMockPlex, episodeSession, movieSession } = require('./mock-plex');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = process.env.SHOT_DIR || '';
const shot = async (page, name) => { if (!SHOT) return; await page.evaluate(() => document.dispatchEvent(new Event('sh:idle-home'))); await sleep(700); await page.screenshot({ path: path.join(SHOT, name) }); };
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));
const ECHO = 'media_player.family_room_echo';
const SHOW = "Blue's Clues & You!";
const EP = (o = {}) => episodeSession({
  ratingKey: '5001', title: "Sage and Ginger's Baby Book", grandparentTitle: SHOW, parentIndex: 4, index: 3,
  grandparentThumb: '/library/metadata/4000/thumb/1700000000', thumb: '/library/metadata/5001/thumb/1700000002',
  Player: { title: 'Living Room TV', product: 'Plezy', device: 'TV', state: 'playing', machineIdentifier: 'lr1' }, ...o,
});

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(sessions) {
  const plex = await startMockPlex({ sessions });
  const s = await startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-178b-')), pin: '', appOptions: { mock: true, plexUrl: plex.url, plexToken: plex.token }, mockOptions: { fixtures: fixtures() } });
  for (const id of ['media_player.android_tv_192_0_2_1220', 'media_player.android_tv_192_0_2_1126', 'media_player.shield_2', 'media_player.shield']) s.mock.setState(id, { state: 'standby' });
  const close = s.close;
  s.plex = plex;
  s.close = async () => { await close.call(s); await plex.close(); };
  return s;
}
async function page0(s, url = '/') {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  // Renders only: the mock Plex has no pictures, so a stand-in poster fills the Plex art URLs.
  if (SHOT && process.env.POSTER) await page.route('**/api/luma/img/plex*', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(process.env.POSTER) }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${s.port}${url}`);
  return { ctx, page, errors };
}
const closeNpo = async (page) => { await page.evaluate(() => { const n = document.getElementById('npo'); if (n && !n.hidden) document.dispatchEvent(new Event('sh:idle-home')); }); await sleep(350); };
const playSong = (s) => s.mock.setState(ECHO, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', device_class: 'speaker' } });
const TILE = '.cp-room[data-room="living_room"]';

test('Rooms tile: a show reads as the show, season and episode, and its poster; a tap on the strip opens the room\'s TV page, not the room', { skip }, async () => {
  const s = await stack([EP()]);
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector(`${TILE}.np`, { timeout: 12000 });
    assert.equal(await page.evaluate((sel) => document.querySelector(`${sel} .tile-strip .pl-run`).childNodes[0].textContent, TILE), SHOW);
    assert.equal(await page.locator(`${TILE} .tile-strip .pl-eq`).count(), 1, 'v2.9.195: equalizer instead of the "Playing · device" line');
    assert.equal(await page.locator(`${TILE} .tile-strip .pl-logo`).count(), 1, 'v2.9.195: the app logo leads the line (the poster art is not on the Home tile)');
    assert.equal(await page.locator(`${TILE} .tile-strip .ts-note`).count(), 0, 'no song');
    assert.equal(await page.locator(`${TILE} .tile-strip button, ${TILE} .tile-strip [data-act]`).count(), 0, 'no pause button');
    await shot(page, 'grid-show-v29178.png');
    await page.click(`${TILE} .tile-strip`);
    await page.waitForSelector('.tvr-b', { timeout: 9000 });
    assert.ok(await page.locator('.tvr-dpad').count() > 0, 'the remote');
    assert.equal(await page.locator('.cp-dhero').count(), 0, 'the room did not open');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('show and song together: tile and open room show both, the show side opens the TV page, the song side the full-screen music page', { skip }, async () => {
  const s = await stack([EP()]);
  try {
    playSong(s);
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector(`${TILE}.np .ts-note`, { timeout: 12000 });
    await closeNpo(page);
    assert.equal(await page.evaluate((sel) => document.querySelector(`${sel} .tile-strip .pl-run`).childNodes[0].textContent, TILE), SHOW);
    assert.equal(await page.textContent(`${TILE} .tile-strip .ts-note em`), 'Midnight City');
    assert.equal(await page.locator(`${TILE} .tile-strip .pl-eq`).count(), 1, 'v2.9.195: equalizer instead of the "Playing · device" line');
    const g = await page.evaluate((sel) => { const r = (e) => e.getBoundingClientRect().toJSON(); const t = document.querySelector(`${sel} .tile-strip`); return { strip: r(t), b: r(t.querySelector('.pl-title')), note: r(t.querySelector('.ts-note')), sub: r(t.querySelector('.pl-eq') || t) }; }, TILE);
    assert.ok(g.note.left >= g.b.left && Math.abs(g.note.top + g.note.height / 2 - (g.b.top + g.b.height / 2)) < 12, 'the song sits on the title row');
    assert.ok(g.note.right <= g.strip.right && g.sub.bottom <= g.strip.bottom, 'inside the strip');
    await shot(page, 'grid-both-v29178.png');
    // The song side of the tile: full-screen music page.
    await page.click(`${TILE} .tile-strip .ts-note`);
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
    assert.equal(await page.locator('.cp-dhero').count(), 0, 'the room did not open');
    await closeNpo(page);
    // The show side of the tile: the TV page.
    await page.click(`${TILE} .tile-strip .pl-title`);
    await page.waitForSelector('.tvr-b');
    await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    await page.reload();
    await page.waitForSelector(`${TILE}.np .ts-note`, { timeout: 12000 });
    await closeNpo(page);
    await page.click(TILE + ' .cp-room-name');
    await page.waitForSelector('.np-strip.duo');
    assert.equal(await page.locator('.np-strip .np-c').count(), 2);
    assert.equal(await page.locator('.np-strip .np-vr').count(), 1);
    assert.equal(await page.textContent('.np-strip .np-c:first-child .meta b'), SHOW);
    assert.equal(await page.textContent('.np-strip .np-c:first-child .meta span'), "S4 E3 \u00b7 Sage and Ginger's Baby Book");
    assert.equal(await page.textContent('.np-strip .np-c.mu .meta b'), 'Midnight City');
    assert.equal(await page.textContent('.np-strip .np-c.mu .meta span'), 'M83');
    const h = await page.evaluate(() => { const r = (e) => e.getBoundingClientRect().toJSON(); return { hero: r(document.querySelector('.cp-dhero')), strip: r(document.querySelector('.np-strip')), a: r(document.querySelector('.np-c')), b: r(document.querySelector('.np-c.mu')) }; });
    assert.ok(Math.abs(h.strip.bottom - h.hero.bottom) < 2 && h.a.right <= h.b.left + 1 && h.b.right <= h.strip.right + 1, 'two sides along the foot of the photo');
    await shot(page, 'room-both-v29178.png');
    await page.click('.np-strip .np-c.mu .meta');
    await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
    await closeNpo(page);
    await page.click('.np-strip .np-c:first-child .meta');
    await page.waitForSelector('.tvr-b');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('open room: a show alone is one whole-strip target that opens the TV page; the song stopping drops back to one item', { skip }, async () => {
  const s = await stack([EP()]);
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector(`${TILE}.np`, { timeout: 12000 });
    await page.click(TILE + ' .cp-room-name');
    await page.waitForSelector('.np-strip');
    assert.equal(await page.locator('.np-strip.duo').count(), 0);
    assert.equal(await page.getAttribute('.np-strip', 'data-np-kind'), 'video');
    await shot(page, 'room-show-v29178.png');
    playSong(s);
    await page.waitForSelector('.np-strip.duo');
    await closeNpo(page);
    s.mock.setState(ECHO, { state: 'idle' });
    await page.waitForFunction(() => !document.querySelector('.np-strip.duo') && document.querySelector('.np-strip'));
    await page.click('.np-strip .meta');
    await page.waitForSelector('.tvr-b');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a movie reads as its title and year; idle shows nothing', { skip }, async () => {
  const s = await stack([movieSession({ Player: { title: 'Living Room TV', state: 'playing', machineIdentifier: 'lr1' } })]);
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector(`${TILE}.np`, { timeout: 12000 });
    assert.equal(await page.evaluate((sel) => document.querySelector(`${sel} .tile-strip .pl-run`).childNodes[0].textContent, TILE).then((t) => /^Rob Lowe: The Outsider( \(\d{4}\))?$/.test(t)), true, 'v2.9.231: the title, with its year when Plex has one');
    assert.equal(await page.locator(`${TILE} .tile-strip .pl-eq`).count(), 1, 'v2.9.195: equalizer instead of the "Playing · device" line');
    await shot(page, 'grid-movie-v29178.png');
    s.plex.set([]);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} .tile-strip`), TILE, { timeout: 15000 });
    assert.equal(await page.locator('.tile-strip').count(), 0, 'nothing playing: no strip, no "Not Playing"');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
