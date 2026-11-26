'use strict';
// The room name above the volume bar is a pill that opens a centered room picker (Music mini player and Now Playing), and the art
// of what is playing opens its album. Mock Home Assistant and mock Spotify only; nothing real is contacted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const LIVING = 'media_player.family_room_echo';
const DOT = 'media_player.family_room_echo_dot';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const DENON = 'media_player.denon_avr_s760h';
const EVERY = 'media_player.everywhere_2';
const ROOM_SOURCES = ['Living Room Echo', 'Family room Echo Dot', 'Kitchen Echo Show 10', 'Denon AVR-S760H'];
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.SHOT_DIR || '';
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const trackUri = (name) => { const h = crypto.createHash('sha1').update(`t${name}`).digest(); let out = ''; for (let i = 0; out.length < 22; i++) out += B62[h[i % h.length] % 62]; return `spotify:track:${out}`; };
const PLAYING = (extra = {}) => ({ state: 'playing', attributes: { media_title: 'Midnight Drive', media_artist: 'Neon Harbor', supported_features: 5644 | 16384 | 1 | 32, ...extra } });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ everywhere = false, issuerOnly = false, sources = ROOM_SOURCES, denonOff = false, spotifyPlays } = {}) {
  const mock = await startMockHa({ simulate: false, ...(spotifyPlays !== undefined ? { spotifyPlays } : {}), ...(issuerOnly ? { everywhereIssuerOnly: true } : {}), fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'idle') });
  const sp = await startMockSpotify();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'picker-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  sp.behave.devices = [['Everywhere', 'Speaker']];
  sp.behave.onPlay = ({ device }) => {
    if (device !== 'Everywhere') return;
    const ids = issuerOnly ? [LIVING] : [LIVING, DOT, 'media_player.kitchen_kitchen_echo_show_10', 'media_player.office_show_2', 'media_player.study'];
    for (const id of ids) mock.setState(id, PLAYING());
    if (!issuerOnly) mock.setState(SPOT, { state: 'playing', attributes: { source: 'Everywhere' } });
  };
  const quiet = { log() {}, warn() {}, error() {} };
  let url = '';
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    audioOptions: { verifyMs: 600, retryMs: 40, receiverMs: 1200, windowMs: 2500, webVerifyMs: 1200, identityMs: 300, deviceWaitMs: 300 },
    spotifyWeb: { clientId: sp.clientId, get redirectUri() { return `${url}/api/spotify/callback`; }, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${port}`;
  if (everywhere) mock.setState(EVERY, { state: 'idle' });
  mock.setState(SPOT, { attributes: { source_list: sources } });
  if (denonOff) mock.setState(DENON, { state: 'off', attributes: { source: undefined, volume_level: undefined } });
  return { mock, sp, url, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

// Family Room playing through Connect: the Echo Dot and the Spotify entity agree.
function playOnDot(s, hint = true) {
  s.mock.setState(DOT, PLAYING());
  s.mock.setState(SPOT, { state: 'playing', attributes: { source: 'Family room Echo Dot', media_title: 'Midnight Drive', media_artist: 'Neon Harbor', ...(hint ? { media_content_id: trackUri('Midnight Drive') } : { media_content_id: undefined }) } });
}

async function open(s, viewport = TABLET) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US', ...(viewport.width < 700 ? { hasTouch: true } : {}) });
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { ctx, page, errors, posts };
}

const openMusic = async (page) => { await openPill(page, 'audio'); await page.waitForSelector('.sheet.audio'); await sleep(350); };
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const roomLabel = (page) => page.$eval('[data-np-room] span:last-child', (e) => e.textContent);
const options = (page) => page.$$eval('[data-pt] .po', (all) => all.map((b) => ({ id: b.dataset.ptRoom, label: b.querySelector('.pn').textContent, on: b.classList.contains('on'), disabled: b.disabled, st: b.querySelector('.st').textContent })));
const overlayUp = (page) => page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
const playingMini = async (page) => { await page.waitForFunction(() => { const m = document.querySelector('[data-np]'); return m && !m.classList.contains('idle') && !document.querySelector('[data-np-room]').hidden; }); };

test('the room pill opens a centered picker: Everywhere (disabled while its entity is unavailable), every room, then the groups Spotify lists; the active room carries the ring and the check; a tap outside closes it and calls nothing', { skip }, async () => {
  const s = await stack({ sources: [...ROOM_SOURCES, 'Downstairs Group'] });
  try {
    const { ctx, page, errors, posts } = await open(s);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    assert.equal(await roomLabel(page), 'Family Room');
    s.mock.calls.length = 0;
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    await sleep(350);
    const list = await options(page);
    assert.deepEqual([...list.map((o) => o.id)].sort(), ['basement', 'everywhere', 'family_room', 'group:Downstairs Group', 'kitchen', 'living_room', 'office']);
    assert.equal(list[0].id, 'everywhere');
    assert.equal(list[0].disabled, true, 'Everywhere is off while everywhere_2 is unavailable');
    assert.equal(list[list.length - 1].label, 'Downstairs Group');
    assert.deepEqual(list.filter((o) => o.on).map((o) => o.id), ['family_room']);
    const mark = await page.$eval('[data-pt] .po.on', (b) => ({ ring: getComputedStyle(b).boxShadow, ck: getComputedStyle(b.querySelector('.ck')).opacity, ckW: b.querySelector('.ck').getBoundingClientRect().width }));
    assert.notEqual(mark.ring, 'none');
    assert.ok(Number(mark.ck) > 0.9 && mark.ckW > 8, JSON.stringify(mark));
    const geo = await page.evaluate(() => { const c = document.querySelector('[data-pt] .pt-card').getBoundingClientRect(); const h = document.querySelector('.sheet.audio').getBoundingClientRect(); return { dx: (c.left + c.right) / 2 - (h.left + h.right) / 2, dy: (c.top + c.bottom) / 2 - (h.top + h.bottom) / 2 }; });
    assert.ok(Math.abs(geo.dx) < 3 && Math.abs(geo.dy) < 3, `centered ${JSON.stringify(geo)}`);
    assert.equal(await page.$('[data-pt] .pt-help, [data-pt] .ph'), null, 'no helper text');
    await shot(page, 'picker-1280x800');
    await page.click('[data-pt]', { position: { x: 60, y: 60 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.deepEqual(posts, []);
    assert.deepEqual(s.mock.calls, []);
    assert.ok(await page.$('.sheet.audio'), 'the Music popup stays open');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('picking a Connect room moves the playback through the same Play To path (select_source, verified); Family Room goes through the Denon prep first; the label follows the real room', { skip }, async () => {
  const s = await stack({ denonOff: true });
  try {
    const { ctx, page, errors, posts } = await open(s);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    s.mock.calls.length = 0;
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    await page.click('[data-pt-room="kitchen"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.deepEqual(posts, [{ action: 'spotify_play', item: 'current', room: 'kitchen' }]);
    assert.deepEqual(s.mock.calls.filter((c) => c.data.entity_id === SPOT).map((c) => `${c.service}:${c.data.source || ''}`), ['select_source:Kitchen Echo Show 10']);
    assert.equal(s.mock.calls.some((c) => c.data.entity_id === DENON), false, 'no Denon prep for the Kitchen');
    s.mock.setState(KITCHEN, PLAYING());
    s.mock.setState(DOT, { state: 'idle' });
    await page.waitForFunction(() => document.querySelector('[data-np-room] span:last-child').textContent === 'Kitchen');
    s.mock.calls.length = 0;
    posts.length = 0;
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    await page.click('[data-pt-room="family_room"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.deepEqual(posts, [{ action: 'spotify_play', item: 'current', room: 'family_room' }]);
    const seq = s.mock.calls.map((c) => `${c.service}:${c.data.source || ''}`);
    assert.deepEqual(seq, ['turn_on:', 'select_source:CBL/SAT', 'select_source:Family room Echo Dot']);
    assert.equal(s.mock.states.get(DENON).attributes.source, 'CBL/SAT');
    assert.equal(s.mock.calls.some((c) => c.service === 'turn_off'), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Everywhere: only the Echo that was asked starting is Failed (picker stays open, the label is the room that really plays); a real multi-room start succeeds and closes the picker', { skip }, async () => {
  const s = await stack({ everywhere: true, issuerOnly: true });
  try {
    const { ctx, page, errors, posts } = await open(s);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    assert.equal((await options(page))[0].disabled, false, 'Everywhere is available while its entity is');
    await page.click('[data-pt-room="everywhere"]');
    await page.waitForFunction(() => document.querySelector('[data-pt] .po.bad .st') && document.querySelector('[data-pt] .po.bad .st').textContent === 'Failed', null, { timeout: 15000 });
    assert.ok(await page.$('[data-pt]'), 'the picker only closes on verified success');
    assert.ok(s.mock.calls.some((c) => c.domain === 'alexa_devices' && c.data.text_command === 'stop'), 'the failed start stops the Echo that was asked');
    assert.notEqual(s.mock.states.get(DOT).state, 'playing');
    assert.notEqual(s.mock.states.get(LIVING).state, 'playing');
    assert.deepEqual((await options(page)).filter((o) => o.id === 'everywhere' && o.on), [], 'the ring is never on Everywhere after a failure');
    await page.click('[data-pt]', { position: { x: 60, y: 60 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.equal(posts.length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
  const t = await stack({ everywhere: true });
  try {
    const { ctx, page, errors } = await open(t);
    await openMusic(page);
    playOnDot(t);
    await playingMini(page);
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    await page.click('[data-pt-room="everywhere"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('[data-np-room] span:last-child').textContent === 'Everywhere');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await t.close(); }
});

test('Now Playing: the same pill and picker on the overlay; a selection goes through the same path; a tap outside closes the picker only', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s, PHONE);
    playOnDot(s);
    await overlayUp(page);
    await sleep(500);
    assert.equal(await page.$eval('[data-npo-rooms]', (e) => e.textContent.trim()), 'Family Room');
    await page.click('[data-npo-rooms]');
    await page.waitForSelector('#npo [data-pt].center');
    await sleep(350);
    const list = await options(page);
    assert.equal(list[0].id, 'everywhere');
    assert.deepEqual(list.filter((o) => o.on).map((o) => o.id), ['family_room']);
    const inside = await page.evaluate(() => { const c = document.querySelector('[data-pt] .pt-card').getBoundingClientRect(); return c.left >= 0 && c.right <= innerWidth && c.top >= 0 && c.bottom <= innerHeight; });
    assert.ok(inside, 'the picker fits the phone');
    const sl = await page.evaluate(() => {
      const v = document.querySelector('[data-pt] .po-row[data-pt-row="family_room"] .po-vol'); const g = (e, p) => getComputedStyle(e)[p];
      const bs = [...v.querySelectorAll('.vs-b')].map((b) => b.getBoundingClientRect()); const n = v.querySelector('.vs-n');
      const c = document.querySelector('[data-pt] .pt-card').getBoundingClientRect(); const r = v.getBoundingClientRect();
      return { bg: g(v, 'backgroundColor'), btns: bs.length, w: bs.map((x) => Math.round(x.width)), h: bs.map((x) => Math.round(x.height)), font: g(n, 'fontStyle'), text: n.textContent, inside: r.left >= c.left && r.right <= c.right, slider: !!v.querySelector('.hf') };
    });
    assert.equal(sl.bg, 'rgba(0, 0, 0, 0)', 'no shaded track');
    assert.equal(sl.btns, 2); assert.deepEqual(sl.w, [48, 48]); assert.deepEqual(sl.h, [48, 48]);
    assert.equal(sl.font, 'normal'); assert.match(sl.text, /^-?\d+(\.5)? dB$/); assert.equal(sl.inside, true); assert.equal(sl.slider, false, 'no slider');
    await shot(page, 'picker-390x844');
    await page.click('[data-pt]', { position: { x: 60, y: 60 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.ok(await page.$eval('#npo', (n) => !n.hidden), 'Now Playing stays open');
    assert.deepEqual(posts, []);
    await page.click('[data-npo-rooms]');
    await page.waitForSelector('#npo [data-pt].center');
    await page.click('[data-pt-room="kitchen"]');
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.deepEqual(posts, [{ action: 'spotify_play', item: 'current', room: 'kitchen' }]);
    s.mock.setState(KITCHEN, PLAYING());
    s.mock.setState(DOT, { state: 'idle' });
    await page.waitForFunction(() => document.querySelector('[data-npo-rooms]').textContent.trim() === 'Kitchen');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('art tap: the album opens in the existing detail view; no album but a playlist context opens the playlist; nothing known does nothing; the title still opens Now Playing', { skip: skip || 'v2.9.37: a tap on the player bar opens Now Playing; a song opens a menu with Play and Go to Album' }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: null };
    await page.click('[data-np-art]');
    await page.waitForFunction(() => { const h = document.querySelector('[data-dt-head]'); return h && !h.hidden && document.querySelector('[data-dt-title]').textContent === 'Midnight Atlas'; });
    await page.waitForFunction(() => document.querySelectorAll('.sheet.audio [data-item]').length > 3);
    assert.ok(await page.$('.sheet.audio'), 'the Music popup shows the album, not Now Playing');
    assert.deepEqual(posts, [], 'nothing was started');
    await sleep(300);
    await shot(page, 'album-from-art-1280x800');
    await page.click('[data-back]');
    await page.waitForFunction(() => document.querySelector('[data-dt-head]').hidden);

    await sleep(3100);
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: null, context: { type: 'playlist', name: 'Night Focus' } };
    await page.click('[data-np-art]');
    await page.waitForFunction(() => { const h = document.querySelector('[data-dt-head]'); return h && !h.hidden && document.querySelector('[data-dt-title]').textContent === 'Night Focus'; });
    await page.click('[data-back]');
    await page.waitForFunction(() => document.querySelector('[data-dt-head]').hidden);

    await sleep(3100);
    s.sp.behave.playing = null;
    s.mock.setState(SPOT, { attributes: { media_content_id: undefined } });
    await sleep(300);
    await page.click('[data-np-art]');
    await sleep(900);
    assert.ok(await page.$eval('[data-dt-head]', (h) => h.hidden), 'nothing known: no detail view');
    assert.ok(await page.$('.sheet.audio'), 'the popup is still the Music popup');
    assert.ok(await page.$('[data-pt]') === null);
    assert.deepEqual(posts, []);

    await page.click('[data-np-open]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await overlayUp(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('inside an album a song row opens Rooms directly (clean numbered list, no art); in a playlist a song opens its album and the dots open Rooms; nothing plays', { skip: skip || 'v2.9.37: a tap on the player bar opens Now Playing; a song opens a menu with Play and Go to Album' }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors, posts } = await open(s);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: null };
    await page.click('[data-np-art]');
    await page.waitForFunction(() => document.querySelector('[data-dt-title]').textContent === 'Midnight Atlas' && document.querySelectorAll('.sheet.audio .sr.trk').length > 2);
    const list = await page.$$eval('.sheet.audio .sr.trk', (rs) => ({ rows: rs.length, art: rs.filter((r) => r.querySelector('.ar, img')).length, num: rs.filter((r) => /^\d+$/.test(r.querySelector('.trn').textContent.trim())).length, dur: rs.filter((r) => /^\d+:\d\d$/.test(r.querySelector('.trd').textContent.trim())).length, dots: rs.filter((r) => r.querySelector('[data-more]')).length }));
    assert.deepEqual([list.art, list.num, list.dur, list.dots], [0, list.rows, list.rows, list.rows], JSON.stringify(list));
    await shot(page, 'album-tracks-1280x800');
    s.mock.calls.length = 0;
    await page.click('.sheet.audio .sr.trk:nth-child(2) [data-item]');
    await page.waitForSelector('[data-pt] [data-pt-room]');
    assert.equal(await page.$eval('[data-dt-title]', (t) => t.textContent), 'Midnight Atlas', 'still in the album');
    await shot(page, 'album-song-rooms-1280x800');
    await page.click('[data-pt]', { position: { x: 60, y: 60 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    assert.deepEqual(posts, [], 'no room picked, nothing started');
    assert.equal(s.mock.calls.filter((c) => c.service === 'play_media' || c.service === 'send_text_command').length, 0);
    await page.click('[data-back]');
    await page.waitForFunction(() => document.querySelector('[data-dt-head]').hidden);

    await sleep(3100);
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: null, context: { type: 'playlist', name: 'Night Focus' } };
    await page.click('[data-np-art]');
    await page.waitForFunction(() => document.querySelector('[data-dt-title]').textContent === 'Night Focus' && document.querySelectorAll('.sheet.audio .dt-row').length > 2);
    await page.waitForFunction(() => document.querySelector('.sheet.audio .dt-row [data-item][data-album]'), null, { timeout: 3000 });
    assert.ok(await page.$$eval('.sheet.audio .dt-row', (rs) => rs.some((r) => r.querySelector('.ar, img'))), 'playlist rows keep their art');
    await page.click('.sheet.audio .dt-row [data-more]');
    await page.waitForSelector('[data-pt] [data-pt-room]');
    await page.click('[data-pt]', { position: { x: 60, y: 60 } });
    await page.waitForFunction(() => !document.querySelector('[data-pt]'));
    const al = await page.$eval('.sheet.audio .dt-row [data-item][data-album]', (b) => b.dataset.albumTitle);
    await page.click('.sheet.audio .dt-row [data-item][data-album]');
    await page.waitForFunction((t) => document.querySelector('[data-dt-title]').textContent === t, al);
    assert.equal(await page.$('[data-pt]'), null, 'a song in a playlist opens its album, not Rooms');
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('at 390x844: the album opens from the art tap, and a failed Everywhere shows Failed in the centered picker', { skip: skip || 'v2.9.37: a tap on the player bar opens Now Playing; a song opens a menu with Play and Go to Album' }, async () => {
  const s = await stack({ everywhere: true, issuerOnly: true });
  try {
    const { ctx, page, errors, posts } = await open(s, PHONE);
    await openMusic(page);
    playOnDot(s);
    await playingMini(page);
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: null };
    await page.click('[data-np-art]');
    await page.waitForFunction(() => { const h = document.querySelector('[data-dt-head]'); return h && !h.hidden && document.querySelector('[data-dt-title]').textContent === 'Midnight Atlas'; });
    await page.waitForFunction(() => document.querySelectorAll('.sheet.audio [data-item]').length > 3);
    await sleep(300);
    await shot(page, 'album-from-art-390x844');
    await page.click('[data-back]');
    await page.waitForFunction(() => document.querySelector('[data-dt-head]').hidden);
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.waitForSelector('[data-pt].center');
    await page.click('[data-pt-room="everywhere"]');
    await page.waitForFunction(() => document.querySelector('[data-pt] .po.bad .st') && document.querySelector('[data-pt] .po.bad .st').textContent === 'Failed', null, { timeout: 15000 });
    await sleep(250);
    await shot(page, 'picker-everywhere-failed-390x844');
    assert.deepEqual(posts, [{ action: 'spotify_play', item: 'current', room: 'everywhere' }]);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
