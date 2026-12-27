'use strict';
// v2.9.219: the Music page in a real browser at the Fire HD 10 viewport, on mock Home Assistant with the /api/music routes answered by
// tools/music-shot.js (stored lists, cached art; nothing is played). Checks what a tap sends, never what Spotify does.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const shot = skip ? null : require('../tools/music-shot.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mu-browser-'));
const pageErrors = (errors) => errors.filter((e) => !/Error: luma/.test(e));

test('opens at once with the library painted, the mini player and no page errors', { skip }, async () => {
  await shot.render(out(), [], { act: async (page, { errors, openMs }) => {
    assert.ok(openMs < 2500, `opened in ${openMs} ms`);
    const t = await page.evaluate(() => ({
      quicks: document.querySelectorAll('.mu-quick').length,
      rails: [...document.querySelectorAll('.mu-v-home .mu-sec h2')].map((n) => n.textContent),
      bar: !document.querySelector('.mu-bar').hidden,
      title: document.querySelector('[data-bar-title]').textContent,
      chip: document.querySelector('[data-chip]').textContent,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(t.quicks >= 1 && t.quicks <= 6);
    assert.ok(t.rails.includes('Your Playlists'));
    assert.equal(t.rails[0], 'Recently Played');
    assert.equal(t.bar, true);
    assert.equal(t.title, 'Blue Christmas');
    assert.equal(t.chip, 'Kitchen');
    assert.equal(t.overflow, 0);
    assert.deepEqual(pageErrors(errors), []);
  } });
});

test('a card\'s play button starts that exact item on the room the music is on; a track in a playlist carries the playlist', { skip }, async () => {
  await shot.render(out(), [], { act: async (page, { posts }) => {
    const uri = await page.$eval('.mu-sec .mu-card[data-kind="playlist"]', (n) => n.dataset.uri);
    await page.click('.mu-sec .mu-card[data-kind="playlist"] [data-play]');
    await sleep(300);
    assert.deepEqual(posts.at(-1), { path: '/api/music/play', body: { room: 'kitchen', uri } });
    await page.click('.mu-sec .mu-card[data-kind="playlist"] b');
    await page.waitForSelector('.mu-v-detail .mu-row');
    await page.click('.mu-v-detail .mu-row:nth-child(2)');
    await sleep(300);
    const p = posts.at(-1);
    assert.equal(p.path, '/api/music/play');
    assert.match(p.body.uri, /^spotify:track:/);
    assert.equal(p.body.ctx, uri);
    assert.equal(Object.keys(p.body).sort().join(), 'ctx,room,uri');
  } });
});

test('Next, Previous and Play/Pause go to /api/music/control; Shuffle sends the new state', { skip }, async () => {
  await shot.render(out(), [], { act: async (page, { posts }) => {
    await page.click('.mu-bar [data-c="next"]'); await sleep(150);
    await page.click('.mu-bar [data-c="previous"]'); await sleep(150);
    await page.click('[data-open-now]'); await sleep(400);
    await page.click('.mu-now [data-c="shuffle"]'); await sleep(150);
    await page.click('[data-close-now]'); await sleep(400);
    await page.click('.mu-bar [data-c="toggle"]'); await sleep(250);
    const ctl = posts.filter((p) => p.path === '/api/music/control').map((p) => p.body);
    assert.deepEqual(ctl, [{ cmd: 'next' }, { cmd: 'previous' }, { cmd: 'shuffle', value: false }, { cmd: 'pause' }]);
    assert.equal(await page.$eval('.mu-bar', (n) => n.hidden), true, 'paused: the mini player is gone');
  } });
});

test('the speaker panel lists every room; volume steps go to that room; a room while music plays moves it there', { skip }, async () => {
  await shot.render(out(), [], { act: async (page, { posts }) => {
    await page.click('.mu-chip');
    await page.waitForSelector('.mu-spk.in');
    const rooms = await page.$$eval('.mu-spk-row b', (n) => n.map((x) => x.textContent));
    assert.deepEqual(rooms, ['Living Room', 'Kitchen', 'Office', 'Basement', 'Family Room', 'Everywhere']);
    assert.equal(await page.$eval('.mu-spk-row[data-room="family_room"] [data-vl]', (n) => n.textContent), '−39.5 dB');
    await page.click('.mu-spk-row[data-room="office"] [data-vstep="1"]');
    await sleep(400);
    assert.deepEqual(posts.find((p) => p.path === '/api/music/volume').body, { room: 'office', level: 0.35 });
    await page.click('.mu-spk-row[data-room="basement"] b');
    await sleep(400);
    assert.deepEqual(posts.find((p) => p.path === '/api/music/move').body, { room: 'basement' });
  } });
});

test('with the Denon off the Family Room volume is disabled and sends nothing', { skip }, async () => {
  await shot.render(out(), [], { denon: 'off', act: async (page, { posts }) => {
    await page.click('.mu-chip');
    await page.waitForSelector('.mu-spk.in');
    assert.equal(await page.$eval('.mu-spk-row[data-room="family_room"] [data-vol]', (n) => n.classList.contains('off')), true);
    await page.click('.mu-spk-row[data-room="family_room"] [data-vstep="1"]', { force: true });
    await sleep(400);
    assert.equal(posts.some((p) => p.path === '/api/music/volume'), false);
  } });
});

test('search shows a top result and songs; Back returns to Home with the field cleared', { skip }, async () => {
  await shot.render(out(), [], { act: async (page) => {
    await page.click('[data-q]');
    await page.fill('[data-q]', 'christmas');
    await page.waitForSelector('.mu-top-res');
    assert.ok((await page.$$('.mu-ssongs .mu-row')).length >= 1);
    await page.click('[data-back]');
    await sleep(300);
    assert.equal(await page.$eval('[data-q]', (n) => n.value), '');
    assert.equal(await page.$eval('[data-title]', (n) => n.textContent), 'Music', 'back on the first page; Back stays (it closes Music from there)');
  } });
});

test('v2.9.220: the on-screen keyboard (window height drops while the search field has focus) does not shrink or move the page', { skip }, async () => {
  await shot.render(out(), [], { act: async (page) => {
    await page.click('[data-q]');
    await page.waitForTimeout(400);
    const box = () => page.$eval('[data-q]', (n) => { const r = n.getBoundingClientRect(); return { y: Math.round(r.y), h: Math.round(r.height), font: getComputedStyle(n).fontSize }; });
    const chip = () => page.$eval('.mu-chip', (n) => Math.round(n.getBoundingClientRect().height));
    const leave = () => page.$eval('.cp-leave', (n) => Math.round(n.getBoundingClientRect().y));
    const before = { box: await box(), chip: await chip(), leave: await leave() };
    await page.setViewportSize({ width: 853, height: 260 });
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('kb')), true);
    assert.deepEqual({ box: await box(), chip: await chip(), leave: await leave() }, before, 'the Leave button stays at the bottom of the sidebar, under the keyboard');
    await page.$eval('[data-q]', (n) => n.blur());
    await page.setViewportSize({ width: 853, height: 533 });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('kb')), false);
  } });
});

test('v2.9.222: with the music paused the mini player is not shown; it comes back when the music plays', { skip }, async () => {
  await shot.render(out(), [], { paused: true, act: async (page, { mock, player }) => {
    await sleep(300);
    assert.equal(await page.$eval('.mu-bar', (n) => n.hidden), true);
    player.playing = true;
    mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { friendly_name: 'Kitchen Echo Show 10', media_title: 'Blue', media_artist: 'Joni Mitchell' } });
    await page.waitForFunction(() => !document.querySelector('.mu-bar').hidden, null, { timeout: 8000 });
  } });
});

test('v2.9.222: with nothing playing the mini player is not shown', { skip }, async () => {
  await shot.render(out(), [], { playing: false, act: async (page) => {
    await sleep(300);
    assert.equal(await page.$eval('.mu-bar', (n) => n.hidden), true);
  } });
});
