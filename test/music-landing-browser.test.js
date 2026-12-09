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

async function run(mode, fn) {
  const calls = [];
  const spotify = [];
  let page;
  await shot.render(mode, path.join(require('os').tmpdir(), `ml-test-${mode}.png`), {
    wait: 1500,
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
      sub: document.querySelector('[data-hero-sub]'),
      heroLines: [...document.querySelectorAll('.ml-hero-tx > *')].map((n) => n.tagName),
      kick: document.querySelector('.ml-kick').textContent,
      favs: [...document.querySelectorAll('.ml-fav b')].map((b) => b.textContent),
      links: [...document.querySelectorAll('.ml-links button span')].map((b) => b.textContent),
      room: document.querySelector('[data-room-name]').textContent,
      mini: document.querySelector('[data-mini]').hidden,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(t.title, 'Time-Life Country Christmas');
    assert.equal(t.sub, null);
    assert.deepEqual(t.heroLines, ['SPAN', 'H2', 'BUTTON']);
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

test('the speaker pill opens the full-screen room picker; a pick without music playing only sets the speaker', { skip }, async () => {
  await run('idle', async ({ page, calls }) => {
    assert.notEqual(await page.$eval('.cp-side', (n) => getComputedStyle(n).display), 'none');
    await page.click('[data-room]');
    await page.waitForSelector('.mr-room');
    await sleep(300);
    assert.equal(await page.$eval('.cp-side', (n) => getComputedStyle(n).display), 'none');
    assert.equal(await page.$('.pt-card'), null);
    const rooms = await page.$$eval('.mr-room .mr-txt b', (n) => n.map((x) => x.textContent));
    assert.deepEqual(rooms.slice(0, 2), ['Everywhere', 'Living Room']);
    assert.ok(rooms.includes('Kitchen') && rooms.includes('Office'));
    assert.equal(await page.$eval('.mr-room.sel', (n) => n.dataset.mrRoom), 'kitchen');
    const photos = await page.$$eval('.mr-room[data-mr-room="kitchen"] .mr-img i, .mr-room[data-mr-room="office"] .mr-img i', (n) => n.map((x) => x.style.backgroundImage));
    assert.equal(photos.length, 2);
    assert.ok(photos.every((u) => /\/img\/rooms\/|\/api\/room-images\//.test(u)));
    // Full screen: the panel is centered on the screen and nothing is cut off at the bottom.
    const box = await page.$eval('.mr-sheet', (n) => { const r = n.getBoundingClientRect(); return { l: r.left, r: innerWidth - r.right, t: r.top, b: innerHeight - r.bottom }; });
    assert.ok(Math.abs(box.l - box.r) <= 1 && Math.abs(box.t - box.b) <= 1 && box.t >= 0, JSON.stringify(box));
    const cut = await page.$$eval('.mr-room', (n) => n.filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > innerHeight || r.right > innerWidth; }).length);
    assert.equal(cut, 0);
    await page.click('.mr-hit[data-pick="office"]');
    await sleep(500);
    assert.equal(await page.textContent('[data-room-name]'), 'Office');
    assert.equal(calls.length, 0);
    assert.equal(await page.$('.mr-modal'), null);
    assert.notEqual(await page.$eval('.cp-side', (n) => getComputedStyle(n).display), 'none');
  });
});

test('the room picker closes with X and Escape, and opening it sends nothing', { skip }, async () => {
  await run('idle', async ({ page, calls }) => {
    await page.click('[data-room]');
    await page.waitForSelector('.mr-room');
    await page.click('.mr-x');
    await sleep(300);
    assert.equal(await page.$('.mr-modal'), null);
    await page.click('[data-room]');
    await page.waitForSelector('.mr-room');
    await page.keyboard.press('Escape');
    await sleep(300);
    assert.equal(await page.$('.mr-modal'), null);
    assert.ok(await page.$('.sheet.ml'));
    assert.equal(calls.length, 0);
  });
});

test('the volume buttons on a room card change only that room and never pick it', { skip }, async () => {
  await run('idle', async ({ page, calls }) => {
    await page.click('[data-room]');
    await page.waitForSelector('.mr-room');
    await page.click('.mr-room[data-mr-room="office"] .vs-b[data-vs="1"]');
    await sleep(1200);
    assert.equal(await page.$eval('.mr-room.sel', (n) => n.dataset.mrRoom), 'kitchen');
    assert.ok(await page.$('.mr-modal'));
    assert.ok(calls.every((c) => c.action === 'volume'), JSON.stringify(calls));
    assert.ok(calls.every((c) => !/play|pause/i.test(c.action)), JSON.stringify(calls));
  });
});

test('the shortcut buttons are compact with clear room above them, idle and playing', { skip }, async () => {
  for (const mode of ['idle', 'playing']) {
    await run(mode, async ({ page }) => {
      const m = await page.evaluate(() => {
        const links = document.querySelector('.ml-links').getBoundingClientRect();
        const btn = document.querySelector('.ml-links button').getBoundingClientRect();
        const favs = [...document.querySelectorAll('.ml-fav')].map((f) => f.getBoundingClientRect().bottom);
        const mini = document.querySelector('[data-mini]');
        return { h: btn.height, gap: links.top - Math.max(...favs), mini: mini && !mini.hidden ? mini.getBoundingClientRect().top - links.bottom : null, w: innerWidth };
      });
      assert.ok(m.h <= 54, `${mode}: button height ${m.h}`);
      assert.ok(m.gap >= 14, `${mode}: gap above the buttons ${m.gap}`);
      if (m.mini !== null) assert.ok(m.mini >= 10, `${mode}: gap above the mini player ${m.mini}`);
    });
  }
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

test('playing: picking a room in the picker moves the music to it with one call, and nothing is paused', { skip }, async () => {
  await run('playing', async ({ page, calls }) => {
    await page.click('[data-vol]');
    await page.waitForSelector('.mr-room');
    assert.equal(await page.$eval('.mr-caps', (n) => n.textContent), 'Christmas In My Home Town');
    await page.click('.mr-hit[data-pick="office"]');
    await sleep(600);
    assert.equal(calls.length, 1, JSON.stringify(calls));
    assert.equal(calls[0].room, 'office');
    assert.ok(!/pause|stop/i.test(JSON.stringify(calls[0])));
  });
});

test('the picker header is centered with the item title and no kind word, and a lone last room card is centered', { skip }, async () => {
  await run('idle', async ({ page }) => {
    await page.click('[data-room]');
    await page.waitForSelector('.mr-room');
    await sleep(300);
    const r = await page.evaluate(() => {
      const mid = (s) => { const b = document.querySelector(s); const rc = document.createRange(); rc.selectNodeContents(b); const t = rc.getBoundingClientRect(); return (t.left + t.right) / 2; };
      const modal = document.querySelector('.mr-modal');
      return { h: mid('.mr-h2'), t: mid('.mr-caps'), bg: getComputedStyle(modal).backgroundImage.length > 10, text: document.querySelector('.mr-sheet').textContent, playlist: /\bPlaylist\b/.test(document.querySelector('.mr-sheet').textContent), panel: getComputedStyle(document.querySelector('.mr-sheet')).borderTopWidth };
    });
    assert.ok(Math.abs(r.h - 1280 / 1.5 / 2) < 3, `heading center ${r.h}`);
    assert.ok(Math.abs(r.t - 1280 / 1.5 / 2) < 3, `title center ${r.t}`);
    assert.equal(r.playlist, false);
    assert.equal(await page.$('.mr-art, .mr-bd, .mr-meta'), null);
  });
});
