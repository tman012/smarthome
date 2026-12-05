'use strict';
// v2.9.186 (mock Home Assistant only; no real device is ever called): the full-screen Music page and the Music page buttons.
//  1. The progress bar of a player that cannot seek (every Echo) is a full-width bar again; a stray `.ro` rule had turned it into a dot over the play button.
//  2. Everywhere (several Echos playing together) is controlled through the Everywhere group, not one member: the tap posts the group entity.
//  3. Shuffle and Repeat show only where the player advertises them (an Echo does not).
// SHOT_DIR=<dir> also writes the renders.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');
const { parseAudio } = require('../lib/audio');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ECHOS = ['media_player.family_room_echo', 'media_player.kitchen_kitchen_echo_show_10', 'media_player.office_show_2', 'media_player.family_room_echo_dot'];
const GROUP = 'media_player.everywhere_2';
const FEATURES = 5644 | 16384 | 1 | 32 | 16;
const song = (extra = {}) => ({ media_title: 'Rudolph the Red-Nosed Reindeer', media_artist: 'Gene Autry', media_duration: 190, media_position: 24, media_position_updated_at: new Date().toISOString(), device_class: 'speaker', supported_features: FEATURES, ...extra });

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack(playing) {
  const s = await startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-186-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: F.withVacuums(F.withLiveShape(F.makeStateFixtures())) } });
  for (const id of playing) s.mock.setState(id, { state: 'playing', attributes: song() });
  return s;
}
async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const posts = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(`http://127.0.0.1:${s.port}/`);
  await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); }, null, { timeout: 15000 });
  await sleep(900);
  return { ctx, page, posts, errors };
}
const shot = async (page, name) => { if (SHOT) await page.screenshot({ path: path.join(SHOT, name) }); };
const mediaCalls = (s) => s.mock.calls.filter((c) => c.domain === 'media_player' && /^media_(pause|play|next_track|previous_track|play_pause)$/.test(c.service));

test('the request parser takes transport for the Everywhere group, and still nothing else', () => {
  for (const id of [GROUP, 'media_player.everywhere']) for (const command of ['play', 'pause', 'next', 'previous']) assert.ok(parseAudio({ action: 'transport', entity: id, command }), `${id} ${command}`);
  assert.equal(parseAudio({ action: 'transport', entity: 'media_player.denon_avr_s760h', command: 'play' }), null);
  assert.equal(parseAudio({ action: 'transport', entity: 'media_player.everywhere_3', command: 'pause' }), null);
  assert.equal(parseAudio({ action: 'transport', entity: GROUP, command: 'play_media' }), null);
  assert.equal(parseAudio({ action: 'volume', entity: GROUP, level: 0.4 }), null, 'no group volume');
});

test('Everywhere: the progress bar is full width (no dot on the play button), Shuffle and Repeat are not offered, and the buttons control the group', { skip }, async () => {
  const s = await stack([...ECHOS, GROUP]);
  try {
    const { ctx, page, posts, errors } = await open(s);
    assert.equal(await page.textContent('.npo-room span'), 'Everywhere');
    const g = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      return { prog: r('.npo-prog'), bar: r('.npo-bar'), knob: r('.npo-knob'), pp: r('[data-npo-pp]'), shuffle: document.querySelector('[data-npo-shuffle]').hidden, repeat: document.querySelector('[data-npo-repeat]').hidden, pos: getComputedStyle(document.querySelector('.npo-bar')).position };
    });
    assert.ok(g.bar.w > g.prog.w * 0.9, `bar spans the page (${g.bar.w} of ${g.prog.w})`);
    assert.equal(g.pos, 'relative');
    const clear = g.knob.r < g.pp.x || g.knob.x > g.pp.r || g.knob.b < g.pp.y || g.knob.y > g.pp.b;
    assert.ok(clear, 'the knob is not on the play button');
    assert.ok(g.knob.x < g.bar.x + g.bar.w * 0.3, 'the knob sits near the start of a track 24 s in');
    assert.equal(g.shuffle, true, 'no Shuffle on an Echo');
    assert.equal(g.repeat, true, 'no Repeat on an Echo');
    await shot(page, 'music-player-v29186.png');
    // The mock moves only the entity it is asked about (a real Everywhere moves its members too), so everything is put back playing each time.
    const again = async () => { await sleep(150); for (const id of [...ECHOS, GROUP]) s.mock.setState(id, { state: 'playing', attributes: song() }); await page.waitForFunction(() => document.querySelector('.npo-room span').textContent === 'Everywhere'); };
    await page.click('[data-npo-pp]'); await again();
    await page.click('[data-npo-next]'); await again();
    await page.click('[data-npo-prev]'); await again();
    assert.deepEqual(posts.map((p) => [p.entity, p.command]), [[GROUP, 'pause'], [GROUP, 'next'], [GROUP, 'previous']]);
    const sent = mediaCalls(s).map((c) => [c.service, c.data.entity_id]);
    assert.deepEqual(sent, [['media_pause', GROUP], ['media_next_track', GROUP], ['media_previous_track', GROUP]], 'one call each, on the group, none on a member Echo');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Everywhere, paused: the play button resumes the group, not one Echo', { skip }, async () => {
  const s = await stack([...ECHOS, GROUP]);
  try {
    const { ctx, page, posts } = await open(s);
    const fresh = () => new Date().toISOString();
    for (const id of [...ECHOS, GROUP]) s.mock.setState(id, { state: 'paused', attributes: { media_position_updated_at: fresh() } });
    await page.waitForFunction(() => document.querySelector('[data-npo-pp]').dataset.m === 'play');
    assert.equal(await page.textContent('.npo-room span'), 'Everywhere');
    await page.click('[data-npo-pp]'); await sleep(300);
    assert.deepEqual(posts.map((p) => [p.entity, p.command]), [[GROUP, 'play']]);
    await ctx.close();
  } finally { await s.close(); }
});

test('one Echo playing alone: its own room, its own entity, a full-width bar', { skip }, async () => {
  const s = await stack([ECHOS[0]]);
  try {
    const { ctx, page, posts } = await open(s);
    assert.equal(await page.textContent('.npo-room span'), 'Living Room');
    const w = await page.evaluate(() => ({ bar: document.querySelector('.npo-bar').getBoundingClientRect().width, prog: document.querySelector('.npo-prog').getBoundingClientRect().width }));
    assert.ok(w.bar > w.prog * 0.9);
    await page.click('[data-npo-pp]'); await sleep(250);
    assert.deepEqual(posts.map((p) => [p.entity, p.command]), [[ECHOS[0], 'pause']]);
    await ctx.close();
  } finally { await s.close(); }
});
