'use strict';
// Mobile PWA tests: routing, manifest, phone UA auto-redirect (with tablet opt-out), PIN next=/mobile,
// Assist text endpoint, and real-browser mobile rendering (390x844) across Home, Smart Home, Room Detail,
// Climate, Cameras, TV Remote, Media, Jarvis Voice Studio, Weather, Calendar, and More.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { request, PIN, SECRET, REMOTE_HOST } = require('./helpers');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skipBrowser = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;

const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const FIRE_UA = 'Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.0 Safari/537.36';
const PHONE_VIEW = { width: 390, height: 844 };

let mockHa;
let app;
let port;
let browser;

before(async () => {
  const base = makeStateFixtures();
  const { fx: withCams, cameraTypes } = withHomeCameras(base, { clear: 'both' });
  const fx = withLiveShape(withCams);
  const cameras = {
    ...Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }])),
    ...Object.fromEntries(Object.keys(cameraTypes).map((id) => [id, { types: [], still: 'real' }])),
  };
  mockHa = await startMockHa({ simulate: true, fixtures: fx, cameras });
  app = createApp({
    haUrl: mockHa.url,
    haToken: mockHa.token,
    mock: true,
    pin: PIN,
    secret: SECRET,
    hosts: [REMOTE_HOST],
    log: { log() {}, warn() {}, error() {} },
  });
  app.start();
  await app.listen(0, '127.0.0.1');
  port = app.server.address().port;
  if (!skipBrowser) {
    browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  }
});

after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mockHa) await mockHa.close();
});

test('Mobile PWA routes: /mobile serves mobile.html with build-versioned assets, /m redirects, manifest is valid', async () => {
  const r = await request(port, { path: '/mobile' });
  assert.equal(r.status, 200);
  assert.match(r.text, /class="sh-mobile"/);
  assert.match(r.text, /href="\/manifest-mobile\.webmanifest"/);
  assert.match(r.text, /\/v\/[^"]+\/css\/mobile\.css/);
  assert.match(r.text, /\/v\/[^"]+\/js\/mobile\/app\.js/);

  const mRedir = await request(port, { path: '/m' });
  assert.equal(mRedir.status, 302);
  assert.equal(mRedir.headers.location, '/mobile');

  const mf = await request(port, { path: '/manifest-mobile.webmanifest' });
  assert.equal(mf.status, 200);
  assert.equal(mf.json.start_url, '/mobile');
  assert.equal(mf.json.display, 'standalone');
  assert.equal(mf.json.orientation, 'portrait');
});

test('Phone User-Agent auto-redirects / to /mobile, while Fire tablet and ?tablet=1 stay on tablet dashboard', async () => {
  const phone = await request(port, { path: '/', headers: { 'User-Agent': PHONE_UA } });
  assert.equal(phone.status, 302);
  assert.equal(phone.headers.location, '/mobile');

  const optOut = await request(port, { path: '/?tablet=1', headers: { 'User-Agent': PHONE_UA } });
  assert.equal(optOut.status, 200);
  assert.doesNotMatch(optOut.text, /class="sh-mobile"/);

  const fire = await request(port, { path: '/', headers: { 'User-Agent': FIRE_UA } });
  assert.equal(fire.status, 200);
  assert.doesNotMatch(fire.text, /class="sh-mobile"/);
});

test('Remote PIN gate redirects /mobile to /pin.html?next=%2Fmobile and allows manifest publicly', async () => {
  const locked = await request(port, { path: '/mobile', headers: { Host: REMOTE_HOST } });
  assert.equal(locked.status, 302);
  assert.equal(locked.headers.location, '/pin.html?next=%2Fmobile');

  const pubMf = await request(port, { path: '/manifest-mobile.webmanifest', headers: { Host: REMOTE_HOST } });
  assert.equal(pubMf.status, 200);
});

test('POST /api/assist/text validates input cleanly', async () => {
  const empty = await request(port, { method: 'POST', path: '/api/assist/text', body: { text: '' } });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.ok, false);
});

test('Mobile PWA real browser (390x844): Home intent hub, Smart Home, Room controls, Climate, Voice Studio, Media, Weather, More render cleanly with zero console errors or horizontal overflow', { skip: skipBrowser }, async () => {
  const ctx = await browser.newContext({ viewport: PHONE_VIEW, isMobile: true, hasTouch: true, timezoneId: 'America/New_York' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });

  await page.goto(`http://127.0.0.1:${port}/mobile`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-m-home]');
  await page.waitForTimeout(500);

  // Home (v2.9.282): the sky, the sentence, the rooms as windows, cameras, media, and the bar with the orb in its middle
  await page.waitForFunction(() => document.querySelectorAll('.hm-room').length > 0);
  const homeCheck = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const nav = box('.hm-nav'); const fab = box('#mVoiceFab');
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      hi: document.querySelector('.hm-hi h1').textContent, say: document.querySelector('.hm-say').innerText, hour: new Date().getHours(),
      weather: document.querySelector('.hm-sky').style.backgroundImage,
      extras: document.querySelectorAll('.hm-tile, .hm-bell').length,
      cams: [document.querySelectorAll('.hm-cam').length, document.querySelector('.hm-cams').scrollWidth > document.querySelector('.hm-cams').clientWidth],
      heads: [...document.querySelectorAll('.hm section:not([hidden]):not(.hm-soon) > h2')].map((h) => h.textContent),
      chips: [...document.querySelectorAll('.hm-watch button')].map((b) => b.textContent),
      tabs: [...document.querySelectorAll('.hm-tab span')].map((b) => b.textContent),
      navAtBottom: Math.abs(nav.bottom - innerHeight) < 1,
      orbOff: Math.abs(fab.x + fab.width / 2 - innerWidth / 2), orbInBar: fab.y + fab.height / 2 > nav.y && fab.y + fab.height / 2 < nav.bottom, orbW: Math.round(fab.width),
      orb: !!document.querySelector('#mVoiceFab canvas.m-vfab-orb'),
      bodyOverflowY: getComputedStyle(document.body).overflowY,
      shellPos: getComputedStyle(document.querySelector('.m-shell')).position,
    };
  });
  assert.equal(homeCheck.overflow, false, 'Home should not horizontally overflow');
  assert.equal(homeCheck.hi, homeCheck.hour >= 5 && homeCheck.hour < 12 ? 'Good morning' : homeCheck.hour >= 12 && homeCheck.hour < 17 ? 'Good afternoon' : 'Good evening');
  assert.match(homeCheck.say, /° outside\..*° inside\.|° outside\./);
  assert.match(homeCheck.weather, /\/img\/sky\/[a-z]+-(day|night)\.jpg|\/api\/weather-backgrounds\//, 'a picture of the sky outside');
  assert.equal(homeCheck.extras, 0, 'no tiles or bell');
  assert.ok(homeCheck.cams[0] > 2 && homeCheck.cams[1], `every camera, in a row that scrolls: ${homeCheck.cams}`);
  assert.deepEqual(homeCheck.heads, ['Cameras', 'Watch and listen']);
  assert.deepEqual(homeCheck.chips, ['Live TV', 'Movies', 'Shows', 'Music', 'Sports']);
  assert.deepEqual(homeCheck.tabs, ['Home', 'Cameras', 'Media', 'Menu']);
  assert.equal(homeCheck.navAtBottom, true);
  assert.ok(homeCheck.orb && homeCheck.orbOff < 1 && homeCheck.orbInBar && homeCheck.orbW === 100, JSON.stringify(homeCheck));
  assert.equal(homeCheck.bodyOverflowY, 'auto', 'Body must use document scroll for iOS lower safe-area bleed');
  assert.equal(homeCheck.shellPos, 'relative', 'Shell must be in-flow (not fixed inset:0) for iOS safe-area bleed');

  // The sentence says what the Weather page says; the bar's Menu opens the menu
  const wet = [0, 1, 2, 3].map((h) => ({ datetime: new Date(Date.now() + h * 3600e3).toISOString(), condition: h > 1 ? 'rainy' : 'cloudy', temperature: 50 }));
  await page.route('**/api/weather', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, hourly: wet, daily: [] }) }));
  await page.reload();
  await page.waitForFunction(() => /^(Rain|Storms|Snow|Heavy rain|Wintry mix) /.test(document.querySelector('[data-hm-wx-say]')?.textContent || ''));
  const say = await page.locator('[data-hm-wx-say]').innerText();
  await page.click('.hm-say [data-go="weather"]');
  await page.waitForFunction((t) => (document.querySelector('.wx-hero-card')?.innerText || '').includes(t), say);
  await page.evaluate(() => window.__shMobile.go('home'));
  await page.click('.hm-nav [data-go="more"]');
  await page.waitForSelector('[data-more-root]');

  // Search is on Media
  await page.evaluate(() => window.__shMobile.go('media'));
  await page.click('[data-m-search]');
  await page.waitForSelector('.ls-shelf [data-ls-in]');
  await page.click('.ls-shelf .m-notch');
  await page.waitForFunction(() => !document.querySelector('.ls-shelf'));
  await page.evaluate(() => window.__shMobile.go('home'));

  // A room's window opens that room; the menu has the list
  await page.locator('.hm-room').first().click();
  await page.waitForSelector('[data-rd-root]');
  await page.evaluate(() => window.__shMobile.go('home'));
  await page.click('.hm-nav [data-go="more"]');
  await page.click('[data-more-root] [data-m-sub="rooms"]');
  await page.waitForSelector('.sh-rooms .sh-room');
  const roomCount = await page.locator('.sh-rooms .sh-room').count();
  assert.ok(roomCount > 0, 'Rooms grid should list rooms');

  await page.locator('.sh-rooms .sh-room').first().click();
  await page.waitForSelector('[data-rd-root]');

  // Climate
  await page.evaluate(() => window.__shMobile.go('smarthome', 'climate'));
  await page.waitForSelector('.cl-card');
  const climateCount = await page.locator('.cl-card').count();
  assert.ok(climateCount > 0, 'Climate should show thermostat cards');

  // Cameras
  await page.evaluate(() => window.__shMobile.go('smarthome', 'cameras'));
  await page.waitForSelector('[data-cam-pick]');

  // Voice Overlay via floating Synth Pill (exact tablet 3D Jarvis orb overlay — stays over page, no separate page)
  await page.click('#mVoiceFab');
  await page.waitForSelector('#vaOverlay.open');
  const voiceReady = await page.evaluate(() => ({
    overlayOpen: !!document.querySelector('#vaOverlay.open'),
    hasOrbOrMsg: !!(document.querySelector('.va-orb-cv') || document.querySelector('.va-answer')),
    fabBusy: !!document.querySelector('#mVoiceFab.va-busy'),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  assert.equal(voiceReady.overlayOpen, true, 'Tablet-style Jarvis overlay should open over current page');
  assert.equal(voiceReady.hasOrbOrMsg, true);
  assert.equal(voiceReady.fabBusy, true, 'Floating synth pill should hide while overlay is open');
  assert.equal(voiceReady.overflow, false);
  await page.click('#vaOverlay');
  await page.waitForTimeout(100);

  // Media Hub & Live TV Luma-style modal sheet (/tvg/)
  await page.evaluate(() => window.__shMobile.go('media'));
  await page.waitForSelector('[data-md-root]');
  await page.evaluate(() => window.__shMobile.go('media', 'livetv'));
  await page.waitForSelector('.m-tvg-portal .m-tvg-card .m-tvg-frame');
  const tvGuideCheck = await page.evaluate(() => {
    const card = document.querySelector('.m-tvg-card');
    const cs = card ? getComputedStyle(card) : null;
    return {
      src: document.querySelector('.m-tvg-frame')?.getAttribute('src') || '',
      topOffset: card ? Math.round(card.getBoundingClientRect().top) : 0,
      radius: cs ? cs.borderTopLeftRadius : '',
      hasNotch: !!document.querySelector('.m-tvg-card > .m-notch'),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.match(tvGuideCheck.src, /^\/tvg\/\?sb=\d+$/, 'Live TV should mount Luma-style /tvg/ modal sheet');
  assert.ok(tvGuideCheck.topOffset >= 6, 'Live TV modal should sit under top safe area like movie modal');
  assert.equal(tvGuideCheck.radius, '20px', 'Live TV modal should keep 20px rounded top corners');
  assert.equal(tvGuideCheck.hasNotch, true, 'Live TV has the notch, like every sheet');
  assert.equal(tvGuideCheck.overflow, false);
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());

  // Weather & More
  await page.evaluate(() => window.__shMobile.go('weather'));
  await page.waitForSelector('[data-wx-root]');

  await page.evaluate(() => window.__shMobile.go('more'));
  await page.waitForSelector('[data-more-root]');
  const moreOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(moreOverflow, false);

  await ctx.close();
  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
});

test('Luma DetailSheet (390x844): exact PlexBlur canvas, dampened ambient gradient, masked hero, pointerdown prefetch, and 4-phase reveal without Loading flash', { skip: skipBrowser }, async () => {
  // Build a tiny valid 1x1 PNG buffer (used as mocked 48x104 UltraBlur PNG & backdrop)
  const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNg+M/A8J+BgYGBgYGBgQEABwIB/b3j7gAAAABJRU5ErkJggg==',
    'base64',
  );
  const ctx = await browser.newContext({ viewport: PHONE_VIEW, isMobile: true, hasTouch: true, timezoneId: 'America/New_York' });
  const page = await ctx.newPage();
  const errors = [];
  const requested = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });

  await page.route('**/api/luma/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname.replace(/^\/api\/luma/, '');
    requested.push(p + url.search);
    if (p === '/tv/home') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ recent: [{ kind: 'show', rk: '202', title: 'Severance', year: 2022, poster: '' }] }) });
    if (p === '/hub' || p === '/movies/home') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          continue: [],
          released: [{
            kind: 'movie', rk: '101', title: 'Dune: Part Two', sub: '2024', year: 2024, rating: 'PG-13', genres: ['Sci-Fi', 'Adventure'],
            poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F101%2Fthumb%2F1&w=342',
            art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F101%2Fart%2F1&w=780',
            ultrablur: { topLeft: '#d97706', topRight: '#92400e', bottomRight: '#1e1b4b', bottomLeft: '#451a03' },
          }],
          movies: [],
          shows: [{
            kind: 'show', rk: '202', title: 'Severance', sub: '2022', year: 2022, rating: 'TV-MA', genres: ['Drama', 'Sci-Fi'],
            poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F202%2Fthumb%2F1&w=342',
            art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F202%2Fart%2F1&w=780',
            ultrablur: { topLeft: '#0e7490', topRight: '#155e75', bottomRight: '#0f172a', bottomLeft: '#164e63' },
          }],
        }),
      });
    }
    if (p === '/movie/101') {
      await new Promise((r) => setTimeout(r, 90));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'movie', rk: '101', tmdb: 693134, title: 'Dune: Part Two', year: 2024, runtime: 166, rating: 'PG-13',
          genres: ['Sci-Fi', 'Adventure'], summary: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.',
          backdrop: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F101%2Fart%2F1&w=1280',
          ultrablur: { topLeft: '#d97706', topRight: '#92400e', bottomRight: '#1e1b4b', bottomLeft: '#451a03' },
          ratings: { imdb: { score: 8.5 }, rtc: { score: 92, fresh: true }, rta: { score: 95, upright: true } },
          trailer: { key: 'Way9Dexny3w' },
          cast: [{ name: 'Denis Villeneuve', job: 'Director' }, { name: 'Timothée Chalamet', role: 'Paul Atreides' }],
          libraries: [{ name: 'Movies', rk: '101' }],
          inLibrary: true,
        }),
      });
    }
    if (p === '/show/202') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'show', rk: '202', tmdb: 95396, title: 'Severance', year: 2022, seasonsCount: 2, network: 'Apple TV+', rating: 'TV-MA',
          genres: ['Drama', 'Sci-Fi'], summary: 'Mark leads a team of office workers whose memories have been surgically divided between their work and personal lives.',
          backdrop: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F202%2Fart%2F1&w=1280',
          ultrablur: { topLeft: '#0e7490', topRight: '#155e75', bottomRight: '#0f172a', bottomLeft: '#164e63' },
          ratings: { imdb: { score: 8.7 }, rtc: { score: 97, fresh: true } },
          seasons: [{ n: 1, rk: '2021', title: 'Season 1', count: 9 }, { n: 2, rk: '2022', title: 'Season 2', count: 10 }],
          cast: [{ name: 'Dan Erickson', job: 'Creator' }, { name: 'Adam Scott', role: 'Mark Scout' }],
          inLibrary: true,
        }),
      });
    }
    if (p === '/show/202/season/1') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ episodes: [{ n: 1, rk: '20211', title: 'Good News About Hell', summary: 'Mark is promoted to lead a team of severed workers.' }] }),
      });
    }
    if (p === '/resume/101') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ seconds: 0 }) });
    if (p === '/watchlist') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ids: [] }) });
    if (p === '/ultrablur/image' || p === '/img/plex') {
      return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await page.goto(`http://127.0.0.1:${port}/mobile#media/movies`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-open-movie="101"]');

  // Fire pointerdown first to verify Luma prefetch kicks off before click
  await page.locator('[data-open-movie="101"]').dispatchEvent('pointerdown');
  await page.waitForTimeout(30);
  assert.ok(requested.some((u) => u.startsWith('/ultrablur/image?topLeft=d97706')), 'pointerdown should prefetch PlexBlur PNG');
  assert.ok(requested.some((u) => u === '/movie/101'), 'pointerdown should prefetch movie detail JSON');

  // Click card to open Movie DetailSheet
  await page.locator('[data-open-movie="101"]').click();
  await page.waitForSelector('.ld-card');

  // Frame-0 check: NO "Loading…" spinner, ambient gradient already tinted, meta pre-hydrated
  const frame0 = await page.evaluate(() => ({
    text: document.querySelector('.ld-card')?.textContent || '',
    ambientBg: document.querySelector('.ld-ambient')?.style.backgroundImage || '',
    metaText: document.querySelector('[data-ld-meta]')?.textContent || '',
  }));
  assert.equal(/Loading…/.test(frame0.text), false, 'DetailSheet must never flash "Loading…"');
  assert.match(frame0.ambientBg, /radial-gradient/, 'Layer 0 ambient gradient should be painted at frame 0');
  assert.match(frame0.metaText, /2024/, 'Meta row should be pre-hydrated from card seed at frame 0');

  // Wait for 520ms sheet settle + 4-phase DetailStackReveal
  await page.waitForSelector('.ld-watch-pill');
  await page.waitForTimeout(350);

  const movieState = await page.evaluate(() => {
    const hero = document.querySelector('.ld-hero');
    const cs = hero ? getComputedStyle(hero) : null;
    const cv = document.querySelector('.ld-plexblur-cv');
    return {
      hasPlexBlurCanvas: !!cv && cv.width > 0 && cv.height > 0,
      hasHeroImg: !!document.querySelector('.ld-hero-img'),
      hasHeroMask: !!cs && ((cs.maskImage && cs.maskImage !== 'none') || (cs.webkitMaskImage && cs.webkitMaskImage !== 'none')),
      hasWatchPill: !!document.querySelector('.ld-watch-pill'),
      hasCast: document.querySelectorAll('.ld-person').length > 0,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.equal(movieState.hasPlexBlurCanvas, true, 'PlexBlur canvas must paint at 0.5x resolution');
  assert.equal(movieState.hasHeroImg, true, 'Hero artwork image should mount inside masked hero container');
  assert.equal(movieState.hasHeroMask, true, 'Hero must use CSS mask-image so artwork melts into PlexBlur');
  assert.equal(movieState.hasWatchPill, true, 'Primary Watch pill should reveal after sheet settles');
  assert.equal(movieState.hasCast, true, 'Cast rail should mount in lower stack');
  assert.equal(movieState.overflow, false);

  // Close movie modal and open TV show modal
  await page.click('.ld-card [data-sheet-close]');
  await page.waitForTimeout(450);
  await page.evaluate(() => window.__shMobile.go('media', 'shows'));
  await page.locator('[data-open-show="202"]').click();
  await page.waitForSelector('.ld-ep-row');
  const tvCheck = await page.evaluate(() => ({
    hasPlexBlurCanvas: !!document.querySelector('.ld-plexblur-cv'),
    hasSeasonsBtn: !!document.querySelector('[data-sh-seasons]'),
    epCount: document.querySelectorAll('.ld-ep-row').length,
  }));
  assert.equal(tvCheck.hasPlexBlurCanvas, true);
  assert.equal(tvCheck.hasSeasonsBtn, true);
  assert.ok(tvCheck.epCount >= 1);

  await ctx.close();
  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
});

test('Phone Music speaks the server\'s language: the library, search, tracks, playing and the player\'s buttons', { skip: skipBrowser }, async () => {
  const { parsePlay, parseControl } = require('../lib/music');
  const ctx = await browser.newContext({ viewport: PHONE_VIEW, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const id = (k, c) => `spotify:${k}:${c.repeat(22)}`;
  const pl = { uri: id('playlist', 'a'), kind: 'playlist', title: 'My List', sub: 'me', art: '' };
  const song = { uri: id('track', 'b'), kind: 'track', title: 'A Song', sub: 'A Singer', art: '' };
  let playing = true;
  const sent = [];
  await page.route('**/api/music/**', async (route) => {
    const q = route.request(); const p = new URL(q.url()).pathname.slice(11);
    const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...o }) });
    if (q.method() === 'POST') {
      const body = q.postDataJSON(); const parsed = { play: parsePlay, control: parseControl }[p](body);
      sent.push([p, parsed]); // null: the server would refuse it
      if (body.cmd === 'pause') playing = false;
      return parsed ? json({}) : route.fulfill({ status: 400, contentType: 'application/json', body: '{"ok":false,"error":"Invalid request"}' });
    }
    if (p === 'home') return json({ connected: true, sections: { recent: [pl], playlists: [pl], liked: [song], albums: [], artists: [] } });
    if (p === 'search') return json({ groups: [{ kind: 'track', title: 'Songs', items: [song] }, { kind: 'playlist', title: 'Playlists', items: [pl] }] });
    if (p === 'detail') return json({ ...pl, groups: [{ kind: 'track', title: 'Tracks', items: [song] }] });
    if (p === 'player') return json({ active: true, playing, pos: 30000, shuffle: false, repeat: 'off', room: 'kitchen', device: 'Kitchen', item: { ...song, dur: 60000 } });
    return json({});
  });
  await page.goto(`http://127.0.0.1:${port}/mobile`, { waitUntil: 'domcontentloaded' });
  // Home's card
  await page.waitForSelector('.hm-play [data-music="pause"]');
  assert.match(await page.locator('.hm-play').first().innerText(), /Kitchen\s+A Song\s+A Singer · Spotify/);
  await page.click('.hm-play [data-music="pause"]');
  await page.waitForSelector('.hm-play [data-music="resume"]');
  playing = true;
  await page.evaluate(() => window.__shMobile.go('media', 'music'));
  await page.waitForSelector('.mu-card');
  assert.match(await page.locator('[data-mu-home]').innerText(), /Jump Back In\s+My List[\s\S]*Your Playlists\s+Liked Songs[\s\S]*My List/);
  await page.locator('.mu-card').first().click();
  await page.locator('[data-play-track]').click();
  await page.locator('[data-play-ctx][data-shuf]').click();
  await page.waitForFunction(() => /^Playing on/.test(document.getElementById('mToast').textContent));
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
  await page.click('[data-mu-now]');
  await page.waitForSelector('[data-mc]');
  assert.equal(await page.evaluate(() => document.querySelector('.m-sheet .p3-prog-bar i').style.width), '50%');
  for (const b of ['shuffle', 'repeat', 'next', 'previous', 'play_pause']) { const n = sent.length; await page.click(`[data-mc="${b}"]`); for (let i = 0; i < 50 && sent.length === n; i++) await page.waitForTimeout(20); }
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
  await page.fill('[data-mu-q]', 'song');
  await page.waitForSelector('[data-mu-search-out] .mu-row');
  assert.match(await page.locator('[data-mu-search-out]').innerText(), /Songs\s+A Song\s+A Singer\s+Playlists\s+My List/);
  assert.deepEqual(sent, [['control', { cmd: 'pause' }], ['play', { room: 'kitchen', uri: song.uri, ctx: pl.uri }], ['play', { room: 'kitchen', uri: pl.uri, shuffle: true }],
    ['control', { cmd: 'shuffle', value: true }], ['control', { cmd: 'repeat', value: 'context' }], ['control', { cmd: 'next' }], ['control', { cmd: 'previous' }], ['control', { cmd: 'pause' }]]);
  await ctx.close();
});
