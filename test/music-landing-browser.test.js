'use strict';
// v2.9.196 (mockup): the Music landing. Runs the real front end on mock Home Assistant data and a snapshot of the cached Spotify list
// titles. Every /api/audio call is answered by the test itself, so nothing is ever played or paused, and the Spotify routes the screen
// may use are counted: only the two cached lists and the thumbnails, never the playback or sign-in routes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
process.env.PLEX_SAMPLE = '0';
const shot = skip ? null : require('../tools/music-landing-shot.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mode, fn, opts = {}) {
  const calls = [];
  const spotify = [];
  let page;
  await shot.render(mode, path.join(require('os').tmpdir(), `ml-test-${mode}.png`), {
    wait: 1500,
    ...opts,
    prepare: async (p) => {
      p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/spotify/')) spotify.push(u.pathname); });
      await p.route('**/api/audio', (r) => { calls.push(JSON.parse(r.request().postData() || '{}')); return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    },
    extra: async (p) => { page = p; await fn({ page: p, calls, spotify }); },
  });
  return page;
}

test('idle: the last played playlist, four favorites, three shortcuts, no mini player', { skip }, async () => {
  await run('idle', async ({ page, spotify }) => {
    const t = await page.evaluate(() => ({
      title: document.querySelector('[data-hero-title]').textContent,
      sub: document.querySelector('[data-hero-sub]').textContent,
      kick: document.querySelector('.ml-kick').textContent,
      favs: [...document.querySelectorAll('.ml-fav b')].map((b) => b.textContent),
      links: [...document.querySelectorAll('.ml-links button span')].map((b) => b.textContent),
      room: document.querySelector('[data-room-name]').textContent,
      mini: document.querySelector('[data-mini]').hidden,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(t.title, 'Time-Life Country Christmas');
    assert.equal(t.sub, 'Playlist');
    assert.equal(t.kick, 'Pick up where you left off');
    assert.deepEqual(t.favs, ['Thanksgiving Acoustic', 'Ultimate Country Christmas', "Time-Life Dick Clark's Rock 'n' Roll Christmas", 'Time-Life Your Hit Parade: Christmas Memories']);
    assert.deepEqual(t.links, ['Library', 'Recents', 'Liked Songs']);
    assert.equal(t.room, 'Kitchen');
    assert.equal(t.mini, true);
    assert.equal(t.overflow, 0);
    const used = [...new Set(spotify.filter((p) => !p.startsWith('/api/spotify/thumb/')))].sort();
    assert.deepEqual(used, ['/api/spotify/library', '/api/spotify/library/playlists', '/api/spotify/library/recent']);
  });
});

test('the hero subtitle is the item type when Spotify sends only digits or nothing, and a real subtitle stays', { skip }, async () => {
  const sub = () => async ({ page }) => page.evaluate(() => document.querySelector('[data-hero-sub]').textContent);
  for (const [recentSub, want] of [['12172177173', 'Playlist'], ['', 'Playlist'], ['  ', 'Playlist'], ['Time-Life', 'Time-Life']]) {
    let got;
    await run('idle', async (ctx) => { got = await sub()(ctx); }, { recentSub });
    assert.equal(got, want, `subtitle ${JSON.stringify(recentSub)}`);
  }
});

test('Resume starts the last played playlist on the chosen speaker, and nothing else', { skip }, async () => {
  await run('idle', async ({ page, calls }) => {
    await page.click('[data-resume]');
    await sleep(300);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'spotify_play');
    assert.equal(calls[0].room, 'kitchen');
    assert.match(calls[0].item, /^[0-9a-f]{12}$/);
  });
});

test('the speaker pill opens the room list and a pick without music playing only sets the speaker', { skip }, async () => {
  await run('idle', async ({ page, calls }) => {
    await page.click('[data-room]');
    await page.waitForSelector('.pt-card .po');
    const rooms = await page.$$eval('.pt-card .po .pn', (n) => n.map((x) => x.textContent));
    assert.ok(rooms.includes('Kitchen') && rooms.includes('Office'));
    await page.click('.pt-card .po[data-pt-room="office"]');
    await sleep(500);
    assert.equal(await page.textContent('[data-room-name]'), 'Office');
    assert.equal(calls.length, 0);
  });
});

test('playing: the mini player shows the track, artist and room, the times, and sends transport to the player the app follows', { skip }, async () => {
  await run('playing', async ({ page, calls, spotify }) => {
    const t = await page.evaluate(() => ({
      shown: !document.querySelector('[data-mini]').hidden,
      title: document.querySelector('[data-mini-title]').textContent,
      by: document.querySelector('[data-mini-by]').textContent,
      du: document.querySelector('.ml-mini [data-du]').textContent,
      el: document.querySelector('.ml-mini [data-el]').textContent,
      art: !!document.querySelector('.ml-mini-art img.show'),
      pp: document.querySelector('[data-pp]').dataset.m,
      room: document.querySelector('[data-room-name]').textContent,
    }));
    assert.equal(t.shown, true);
    assert.equal(t.title, 'Christmas In My Home Town');
    assert.equal(t.by, 'Charley Pride · Kitchen');
    assert.equal(t.du, '2:32');
    assert.match(t.el, /^1:0\d$/);
    assert.equal(t.art, true);
    assert.equal(t.pp, 'pause');
    assert.equal(t.room, 'Kitchen');
    await page.click('[data-pp]'); await page.click('[data-next]'); await page.click('[data-prev]');
    await sleep(300);
    assert.deepEqual(calls.map((c) => c.command), ['pause', 'next', 'previous']);
    assert.ok(calls.every((c) => c.action === 'transport' && /^media_player\./.test(c.entity)));
    assert.ok(!spotify.some((p) => /\/(now|web|usage|search|saved)$/.test(p)), `unexpected Spotify routes: ${spotify}`);
  });
});

test('View All, Recents and the search button open the existing Music library', { skip }, async () => {
  await run('idle', async ({ page }) => {
    await page.click('[data-all]');
    await page.waitForSelector('.sheet.audio');
    assert.equal(await page.$eval('.sheet.audio [data-tab="playlist"]', (b) => b.getAttribute('aria-pressed')), 'true');
  });
  await run('idle', async ({ page }) => {
    await page.click('[data-link="recents"]');
    await page.waitForSelector('.sheet.audio');
    assert.equal(await page.$eval('.sheet.audio [data-tab="track"]', (b) => b.getAttribute('aria-pressed')), 'true');
  });
  await run('idle', async ({ page }) => {
    await page.click('[data-search]');
    await page.waitForSelector('.sheet.audio');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.matches('[data-search]')), true);
  });
});

test('the sidebar stays and Media returns to the media hub', { skip }, async () => {
  await run('idle', async ({ page }) => {
    assert.ok(await page.$('.cp-nav button[data-tab="rooms"], .cp-nav button[data-tab="lights"]'));
    await page.click('.cp-nav button[data-tab="media"]');
    await sleep(800);
    assert.equal(await page.$('.sheet.ml'), null);
    assert.ok(await page.$('[data-hub=music]'));
  });
});
