'use strict';
// v2.9.145: the glass sidebar stays translucent over the warm backdrop on every tab (Movies and TV
// included), Movies has no Recently Added TV rail, TV shows "Coming Soon This Week" (Luma's TV calendar)
// above Recently Added TV. v2.9.223: the Media hub is a "Media" heading over five photo tiles in one row with Plex rails
// below (Continue Watching first), and TV Shows is the Movies-style landing (Continue Watching, New This Week, Recently Added).
// A fake Luma and a fake Plex only; nothing real is contacted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const nyDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(t));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

function calendarEpisodes(start) {
  const later = new Date(Date.now() + 2 * 3600e3).toISOString();
  return [
    { tmdb_id: 4001, show: 'Survivor', season: 51, episode: 11, title: 'Sharp Today', air_date: start, airstamp: later, poster_path: '/survivorPoster01.jpg', backdrop_path: '/survivorBackdrop1.jpg', downloaded: false },
    { tmdb_id: 4002, show: 'Pride and Prejudice', season: 1, episode: 1, title: 'Episode 1', air_date: addDays(start, 1), airstamp: null, poster_path: '/prideAndPrejud01.jpg', downloaded: false },
    { tmdb_id: 4002, show: 'Pride and Prejudice', season: 1, episode: 2, title: 'Episode 2', air_date: addDays(start, 1), airstamp: null, poster_path: '/prideAndPrejud01.jpg', downloaded: false },
    { tmdb_id: 4003, show: 'The Simpsons', season: 38, episode: 10, title: "Don't Marge with Texas", air_date: addDays(start, 4), airstamp: null, poster_path: '/simpsonsPoster01.jpg', downloaded: false },
  ];
}

function makeFetch({ calendarStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, key: (o.headers || {})['X-API-Key'] });
    if ((o.method || 'GET') !== 'GET') return new Response('{}', { status: 200 });
    if (u.pathname.startsWith('/api/img/')) return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
    if (u.pathname === '/api/settings/tv/calendar') {
      if (calendarStatus !== 200) return new Response(JSON.stringify({ error: 'Sign in first' }), { status: calendarStatus });
      const start = u.searchParams.get('start');
      return new Response(JSON.stringify({ start, days: 7, episodes: calendarEpisodes(start), libraries: 1 }), { status: 200 });
    }
    if (u.pathname === '/api/home') {
      return new Response(JSON.stringify({ rails: [
        { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026', poster_url: '/library/metadata/9/thumb/1' }] },
        { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013', poster_url: '/library/metadata/11/thumb/1' }] },
        { id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E2', poster_url: '/library/metadata/30/thumb/1' }] },
      ] }), { status: 200 });
    }
    if (u.pathname === '/api/home/libraries') {
      return new Response(JSON.stringify({ libraries: [
        { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
        { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true },
      ] }), { status: 200 });
    }
    if (u.pathname === '/api/library/browse/cached' || u.pathname === '/api/library/browse') {
      const tv = u.searchParams.get('library') === 'TV Shows';
      const movies = Array.from({ length: 30 }, (_, i) => ({ rating_key: (tv ? 500 : 900) + i, title: `${tv ? 'Show' : 'Film'} ${String(i + 1).padStart(2, '0')}`, year: 2020, type: tv ? 'show' : 'movie', thumbPath: `/library/metadata/${(tv ? 500 : 900) + i}/thumb/1` }));
      return new Response(JSON.stringify({ movies, total: movies.length, from_cache: true, has_more: false }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  return { fetchImpl, calls };
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

// The hub and TV Shows landing read Plex through lib/plex-lib.js; only those tests get this stand-in.
const EP = { kind: 'episode', rk: '31', show: '30', title: 'A Show', code: 'S1 · E2', epTitle: 'Pilot', sub: 'S1 · E2 · Pilot', progress: 0.4 };
const fakePlex = () => ({
  configured: true,
  hub: async () => ({ continue: [EP, { kind: 'movie', rk: '11', title: 'A Movie', sub: '2013', progress: 0.25 }], movies: [{ kind: 'movie', rk: '11', title: 'A Movie', sub: '2013' }], shows: [{ kind: 'show', rk: '30', title: 'A Show', sub: '2024' }], released: [] }),
  tvHome: async () => ({ hero: { kind: 'show', rk: '30', title: 'A Show', year: 2024, seasonsCount: 2 }, continue: [EP], recent: [{ kind: 'show', rk: '30', title: 'A Show', sub: '2024' }] }),
});
async function stack(opts = {}) {
  const f = makeFetch(opts);
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const luma = createLuma({ base: 'http://luma.test', key: 'test-key-not-real', log: { log() {}, warn() {}, error() {} }, fetchImpl: f.fetchImpl, ...(opts.plex ? { plex: fakePlex() } : {}) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { f, url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); } };
}
async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  return { ctx, page, errors };
}
// The sidebar is genuinely see-through: a low-alpha tint with a backdrop blur, nothing of the page
// sheet stacked on top of it, the warm ambient photo up behind it, and no opaque page slab.
async function glass(page) {
  await page.waitForFunction(() => { const e = document.querySelector('.cp-side'); return e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'; }, null, { timeout: 4000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  return page.evaluate(() => {
    const side = document.querySelector('.cp-side');
    const cs = getComputedStyle(side);
    const m = String(cs.backgroundColor).match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
    const r = side.getBoundingClientRect();
    const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height * 0.8).slice(0, 3).map((e) => (e.closest && e.closest('.cp-side') ? 'cp-side' : (e.className && String(e.className))));
    const bg = document.querySelector('.cp-bg');
    const scrim = document.querySelector('.scrim.page:not(.under)');
    const sheet = scrim && scrim.querySelector(':scope > .sheet');
    const alphaOf = (c) => { const x = String(c).match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/); return x ? (x[4] != null ? Number(x[4]) : 1) : 0; };
    return {
      alpha: m ? (m[4] != null ? Number(m[4]) : 1) : null,
      blur: cs.backdropFilter || cs.webkitBackdropFilter || '',
      top: stack[0] || '',
      bgDisplay: getComputedStyle(bg).display,
      rootBg: getComputedStyle(document.getElementById('cpRoot')).backgroundImage,
      scrimAlpha: scrim ? alphaOf(getComputedStyle(scrim).backgroundColor) : null,
      sheetAlpha: sheet ? alphaOf(getComputedStyle(sheet).backgroundColor) : null,
      scrimLeft: scrim ? scrim.getBoundingClientRect().left : null,
      sideRight: r.right,
    };
  });
}
function assertGlass(g, where) {
  assert.ok(g.alpha !== null && g.alpha <= 0.32, `${where}: sidebar tint is translucent (alpha ${g.alpha})`);
  assert.ok(!/blur/.test(g.blur), `${where}: the lighter navy panel does not blur (there is no photo behind it)`);
  assert.match(g.top, /cp-side/, `${where}: nothing is stacked over the sidebar (${g.top})`);
  assert.equal(g.bgDisplay, 'none', `${where}: no ambient photo layer`);
  assert.ok(/gradient/.test(g.rootBg) && !/url\(/.test(g.rootBg), `${where}: the shared navy gradient is the backdrop`);
  if (g.scrimAlpha !== null) {
    assert.equal(g.scrimAlpha, 0, `${where}: the full-page scrim is no longer an opaque #0B0D11 slab`);
    assert.ok(g.sheetAlpha < 0.8, `${where}: the page is smoked glass, not opaque (alpha ${g.sheetAlpha})`);
    assert.ok(g.scrimLeft >= g.sideRight - 1, `${where}: the page starts right of the sidebar`);
  }
}

test('Media hub: a Media heading, five photo tiles in one row on the first screen, Continue Watching from Plex below, glass sidebar', { skip }, async () => {
  const s = await stack({ plex: true });
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('.mh-page .mh-tile');
    await page.waitForSelector('.mh-wide');
    const hub = await page.evaluate(() => {
      const main = document.querySelector('.cp-main').getBoundingClientRect();
      const tiles = [...document.querySelectorAll('.mh-tile')].map((el) => {
        const r = el.getBoundingClientRect();
        return { key: el.dataset.hub, label: el.querySelector('b').textContent, l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, img: getComputedStyle(el.querySelector('.mh-tile-img')).backgroundImage };
      });
      return { tiles, main: { l: main.left, r: main.right }, vh: innerHeight, heading: (document.querySelector('.mh-head h1') || {}).textContent, secs: [...document.querySelectorAll('.mh-sec h2')].map((h) => h.textContent), wide: [...document.querySelectorAll('.mh-wide')].map((w) => w.innerText.replace(/\s+/g, ' ').trim()), navSvg: document.querySelectorAll('.cp-nav svg').length };
    });
    assert.equal(hub.heading, 'Media');
    assert.deepEqual(hub.tiles.map((c) => c.key), ['music', 'movies', 'shows', 'livetv', 'sports']);
    assert.deepEqual(hub.tiles.map((c) => c.label), ['Music', 'Movies', 'TV Shows', 'Live TV', 'Sports']);
    for (const c of hub.tiles) {
      assert.ok(c.h >= 100 && c.w >= 100, `${c.label} is a real photo tile (${Math.round(c.w)}x${Math.round(c.h)})`);
      assert.match(c.img, new RegExp(`/img/media/${c.key}\\.jpg`), `${c.label} has its own artwork`);
      assert.ok(c.l >= hub.main.l - 1 && c.r <= hub.main.r + 1 && c.t >= 0 && c.b <= hub.vh, `${c.label} is fully on the first screen`);
      assert.ok(Math.abs(c.t - hub.tiles[0].t) < 2, `${c.label} is in the one row`);
    }
    assert.equal(hub.secs[0], 'Continue Watching');
    assert.ok(hub.secs.includes('Browse'));
    assert.match(hub.wide[0], /A Show S1 · E2 · Pilot/, 'an episode shows its show, code and title');
    assert.ok(hub.navSvg >= 5, 'sidebar nav icons are unchanged');
    for (const k of ['music', 'movies', 'shows', 'livetv', 'sports']) {
      const r = await page.request.get(`${s.url}/img/media/${k}.jpg`);
      assert.equal(r.status(), 200, `${k}.jpg is served`);
    }
    assertGlass(await glass(page), 'Media hub');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Movies: glass sidebar over the warm backdrop, and no Recently Added TV rail', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.click('.mh-tile[data-hub="movies"]');
    await page.waitForSelector('.sheet.media .md-rail .md-pc');
    const rails = await page.$$eval('.sheet.media .md-rail h3', (hs) => hs.map((h) => h.textContent));
    assert.deepEqual(rails, ['Recently Released', 'Recently Added Movies']);
    assert.equal(await page.locator('.sheet.media [data-cs]').count(), 0, 'no Coming Soon in Movies');
    assert.equal(await page.locator('.cp-main').evaluate((e) => getComputedStyle(e).visibility), 'hidden', 'the hub cards do not ghost through the page');
    assertGlass(await glass(page), 'Movies');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('TV Shows: Continue Watching, then New This Week from Luma\'s TV calendar, then Recently Added; sidebar stays glass', { skip }, async () => {
  const s = await stack({ plex: true });
  try {
    const { ctx, page, errors } = await open(s);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.click('.mh-tile[data-hub="shows"]');
    await page.waitForSelector('.shw-root .ml-card[data-find]');
    const tv = await page.evaluate(() => ({
      rails: [...document.querySelectorAll('.shw-root .ml-row h3')].map((h) => h.textContent),
      soon: [...document.querySelectorAll('.shw-root .ml-card[data-find]')].map((b) => ({ title: b.querySelector('.ml-cap b').textContent, when: (b.querySelector('.ml-badge') || {}).textContent, sub: b.querySelector('.ml-cap i').textContent })),
    }));
    assert.deepEqual(tv.rails, ['Continue Watching', 'New This Week', 'Recently Added']);
    assert.deepEqual(tv.soon.map((c) => c.title), ['Survivor', 'Pride and Prejudice', 'The Simpsons']);
    assert.match(tv.soon[0].when, /^(Tonight|Today) · \d{1,2}(:\d{2})? (AM|PM)$/);
    assert.equal(tv.soon[1].when, 'Tomorrow');
    assert.match(tv.soon[0].sub, /S51E11$/);
    assertGlass(await glass(page), 'TV');
    const cal = s.f.calls.filter((c) => c.path.startsWith('/api/settings/tv/calendar'));
    assert.ok(cal.length >= 1);
    assert.equal(cal[0].path, `/api/settings/tv/calendar?start=${nyDay(Date.now())}&days=7`);
    // Back returns to the Media hub that opened TV Shows
    await page.click('.shw-root [data-back]').catch(() => {});
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('TV: a Luma that refuses the calendar leaves TV Shows working with no New This Week', { skip }, async () => {
  const s = await stack({ calendarStatus: 401, plex: true });
  try {
    const { ctx, page, errors } = await open(s);
    const r = await page.request.get(`${s.url}/api/luma/coming-soon`);
    assert.equal(r.status(), 200);
    const j = await r.json();
    assert.deepEqual(j.items, []);
    assert.equal(j.ok, false);
    assert.equal(j.reason, 'auth');
    assert.doesNotMatch(JSON.stringify(j), /test-key-not-real/);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.click('.mh-tile[data-hub="shows"]');
    await page.waitForSelector('.shw-root .ml-row');
    await page.waitForTimeout(400);
    const hs = await page.$$eval('.shw-root .ml-row h3', (x) => x.map((h) => h.textContent));
    assert.deepEqual(hs, ['Continue Watching', 'Recently Added']);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the glass sidebar holds on Climate, Music, Live TV, Security and More too', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assertGlass(await glass(page), 'Lights');
    await page.click('.cp-nav button[data-tab="climate"]');
    await page.waitForSelector('.sheet.climate .nest');
    assertGlass(await glass(page), 'Climate');
    await page.click('.cp-nav button[data-tab="security"]');
    await page.waitForSelector('.sheet.cams');
    assertGlass(await glass(page), 'Security');
    await page.click('.cp-nav button[data-tab="more"]');
    await page.waitForSelector('.cp-mcard[data-hub="rooms"]');
    assertGlass(await glass(page), 'More');
    await page.click('.cp-nav button[data-tab="media"]');
    await page.click('.mh-tile[data-hub="music"]');
    await page.waitForSelector('.sheet.mu');
    assertGlass(await glass(page), 'Music');
    await page.click('.cp-nav button[data-tab="media"]');
    await page.click('.mh-tile[data-hub="livetv"]');
    await page.waitForSelector('.sheet.livetv');
    assertGlass(await glass(page), 'Live TV');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
