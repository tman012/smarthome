'use strict';
// The Starting state in a real browser: a tap on a speaker in Play To reads "Starting…" at once on the option and in the mini
// player, ignores the stale playing state Spotify reports before the Echo does, never sends a pause meanwhile, resolves when the
// chosen Echo reports playing, and shows Failed after the timeout. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');
const { startFixtureServer } = require('../tools/lib');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const LIVING = 'media_player.family_room_echo';

let browser; let slow; let never;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  [slow, never] = await Promise.all([
    startFixtureServer(0, { HA_MOCK_SPOTIFY: 'paused', HA_MOCK_ECHO_START_MS: '2500' }),
    startFixtureServer(0, { HA_MOCK_SPOTIFY: 'paused', HA_MOCK_ECHO_START_MS: '-1' }),
  ]);
});
after(async () => {
  if (browser) await browser.close();
  for (const s of [slow, never]) if (s) s.stop();
});

async function open(srv, { clock = false, reply } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409|status of 404/.test(m.text())) errors.push(m.text()); });
  await page.route('**/api/audio', async (route) => {
    posts.push(JSON.parse(route.request().postData()));
    if (reply === 'pending') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, playing: false }) });
    if (reply === 'slow') await sleep(1200);
    return route.continue();
  });
  await page.route('**/api/service', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(srv.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  await sleep(350);
  return { ctx, page, errors, posts };
}
const until = async (fn) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await sleep(50); } assert.ok(await fn(), 'condition not met'); };
const mini = (page) => page.evaluate(() => ({ t: document.querySelector('.mn-t').textContent, room: document.querySelector('.mn-room span:last-child').textContent, wait: document.querySelector('[data-np]').classList.contains('wait'), bad: document.querySelector('[data-np]').classList.contains('bad'), pp: document.querySelector('[data-np-pp]').hidden || document.querySelector('[data-np-pp]').disabled }));
const pickRoom = async (page, room) => {
  await page.waitForSelector('.sr [data-more]');
  await page.click('.sr:first-child [data-more]');
  await page.waitForSelector('[data-pt] [data-pt-room]');
  await page.click(`[data-pt-room="${room}"]`);
};

test('tapping a speaker in Play To shows Starting… in the mini player at once, even though Spotify still reports its old state, sends no pause, and plays once the start is confirmed', { skip }, async () => {
  const { ctx, page, errors, posts } = await open(slow, { reply: 'slow' });
  assert.equal(s_state(await fetchState(slow), SPOT), 'paused', 'Spotify reports its old state');
  await pickRoom(page, 'living_room');
  await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Starting…', null, { timeout: 1000 });
  assert.deepEqual(await mini(page), { t: 'Starting…', room: 'Living Room', wait: true, bad: false, pp: true });
  const opt = await page.$('[data-pt-room="living_room"].busy');
  if (opt) assert.equal(await opt.$eval('.st', (e) => e.textContent), 'Starting…', 'the tapped option shows it too');
  await page.click('[data-np-pp]', { force: true, timeout: 400 }).catch(() => {});
  await page.click('[data-np-stop]', { force: true, timeout: 400 }).catch(() => {});
  assert.deepEqual(posts.filter((p) => p.action === 'stop' || p.command === 'pause' || p.service === 'media_pause'), [], 'no pause or stop leaves the page');

  await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Midnight City', null, { timeout: 6000 });
  const done = await mini(page);
  assert.deepEqual([done.wait, done.bad], [false, false]);
  assert.equal(posts.filter((p) => p.action === 'spotify_play').length, 1, 'one request');
  assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => e.children.length === 0 && /wait|please|tap/i.test(e.textContent)).length), 0, 'no helper text');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Starting survives closing and reopening the popup', { skip }, async () => {
  const { ctx, page } = await open(never, { reply: 'pending' });
  await pickRoom(page, 'living_room');
  await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Starting…');
  await page.click('[data-close]');
  await page.waitForSelector('.sheet', { state: 'detached' });
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  assert.equal((await mini(page)).t, 'Starting…');
  assert.equal((await mini(page)).room, 'Living Room');
  await ctx.close();
});

test('after about 30 seconds without the Echo playing the mini player shows Failed, then returns to idle, and another speaker can be tried', { skip }, async () => {
  const fresh = await startFixtureServer(0, { HA_MOCK_SPOTIFY: 'paused', HA_MOCK_ECHO_START_MS: '-1' });
  const { ctx, page, errors } = await open(fresh, { clock: true, reply: 'pending' });
  await pickRoom(page, 'living_room');
  await until(async () => (await mini(page)).t === 'Starting…');
  await page.clock.fastForward(29000);
  assert.equal((await mini(page)).t, 'Starting…', 'still starting before the timeout');
  await page.clock.fastForward(1100);
  await until(async () => (await mini(page)).bad);
  const bad = await mini(page);
  assert.deepEqual([bad.t, bad.room, bad.wait], ['Failed', 'Living Room', false]);
  await page.clock.fastForward(4000);
  await until(async () => !(await mini(page)).bad);
  await page.waitForSelector('.sr [data-more]');
  await page.click('.sr:first-child [data-more]');
  await page.waitForSelector('[data-pt-room="kitchen"]');
  assert.equal(await page.$eval('[data-pt-room="kitchen"]', (b) => b.disabled), false, 'ready for another try');
  assert.deepEqual(errors, []);
  await ctx.close();
  fresh.stop();
});

async function fetchState(srv) { return (await fetch(`${srv.url}/api/state`)).json(); }
function s_state(st, id) {
  const e = st.entities ? st.entities[id] : (st.states || []).find((x) => x.entity_id === id);
  return e && e.state;
}
