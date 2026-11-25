'use strict';
// The Music popup's library in a real browser: his playlists under All with Recently Played below, the chips that
// filter library browse, search (Spotify's own when advertised, the library filter otherwise) with the Top Result card, play from
// a row's ⋯ button on the speaker tapped, and the phone layout. Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPOT = 'media_player.family_room_bosley_spotify';
const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack({ search = false, mode = 'paused', browseThumb } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, ...(browseThumb ? { browseThumb } : {}), fixtures: withSpotify(withLiveShape(fx), mode, { search }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s, viewport = TABLET) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = []; const posts = []; const bodies = []; const reqs = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409/.test(m.text()) && !(/status of 404/.test(m.text()) && /\/api\/media\//.test(m.location().url || ''))) errors.push(m.text()); });
  page.on('request', (r) => { if (/\/api\/spotify\//.test(r.url())) reqs.push(r.url().replace(/^https?:\/\/[^/]+/, '')); });
  page.on('response', async (r) => { if (/\/api\/spotify\/(library|search)/.test(r.url())) bodies.push(await r.text().catch(() => '')); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio [data-item]');
  await sleep(350);
  return { ctx, page, errors, posts, bodies, reqs };
}

const titles = (page) => page.$$eval('[data-item] b', (b) => b.map((x) => x.textContent));
const tabs = (page) => page.$$eval('[data-tab]', (b) => b.map((x) => x.textContent));
const onTab = (page) => page.$eval('[data-tab].on', (b) => b.textContent);
const chip = async (page, kind) => { await page.click(`[data-tab="${kind}"]`); await sleep(120); };
const tapMore = async (page, row) => {
  const sel = `${row} [data-more]`;
  if (await page.$(sel)) { await page.click(sel); return; }
  await page.click(`${row} [data-item]`);
  await page.click('[data-am] [data-act="playto"]');
};
const playTo = async (page, row, room) => {
  await tapMore(page, row);
  await page.waitForSelector('[data-pt] [data-pt-room]');
  await page.click(`[data-pt-room="${room}"]`);
  await page.waitForFunction(() => !document.querySelector('[data-pt]'));
};
const wait = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(40); } throw new Error('timed out'); };
const typeQuery = async (page, q) => { await page.fill('[data-search]', q); await page.waitForTimeout(450); };
const ROW = '.au-res .rows .sr';

test('the popup at 1280x800: search on top, six chips, then art rails; no player panel while idle; no helper text', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    assert.deepEqual(await tabs(page), ['All', 'Songs', 'Playlists', 'Artists', 'Albums', 'Podcasts']);
    assert.equal(await onTab(page), 'All');
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const sheet = r('.sheet'); const search = r('.au-sbox'); const chips = r('[data-tabs]'); const res = r('.au-scroll'); const mini = r('[data-np]'); const x = r('[data-close]'); const main = r('.au-main');
      const cs = (q) => getComputedStyle(document.querySelector(q));
      return {
        order: [search.bottom <= chips.top, chips.bottom <= res.top, res.bottom <= main.bottom + 1, getComputedStyle(document.querySelector('[data-np]')).display === 'none' || mini.top >= main.bottom - 1],
        searchH: search.height, closeH: x.height, closeW: x.width, chipH: [...document.querySelectorAll('[data-tab]')].map((b) => b.getBoundingClientRect().height),
        radius: cs('.sheet').borderRadius, inside: sheet.top >= 0 && sheet.bottom <= 800 && sheet.width === 1280 && sheet.height === 800,
        header: !!document.querySelector('.sheet .sh-head'), rowH: document.querySelector('.sr').getBoundingClientRect().height, moreH: document.querySelector('.mb').getBoundingClientRect().height,
        tile: document.querySelector('.au-res .ly-rail .sr .ar').getBoundingClientRect().width,
        rails: [...document.querySelectorAll('.au-res .ly-rail .rows')].every((r) => getComputedStyle(r).overflowX === 'auto' && new Set([...r.querySelectorAll('.sr')].map((e) => Math.round(e.getBoundingClientRect().top))).size === 1),
      };
    });
    assert.deepEqual(g.order, [true, true, true, true]);
    assert.equal(g.searchH, 56);
    assert.deepEqual([g.closeW, g.closeH], [56, 56]);
    assert.deepEqual(g.chipH, [48, 48, 48, 48, 48, 48]);
    assert.equal(g.radius, '0px', 'full screen, no frame');
    assert.equal(g.inside, true);
    assert.equal(g.header, false, 'no title bar');
    assert.ok(g.tile >= 150, `art tiles, ${g.tile}`);
    assert.equal(g.rails, true, 'each section under All is one horizontally scrolling rail of art tiles');
    assert.equal(await page.$eval('[data-search]', (i) => i.placeholder), 'Search');
    assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => e.children.length === 0 && /tap|select a room|choose|swipe|try/i.test(e.textContent)).length), 0, 'no helper text');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('with nothing typed the results are his playlists first, Recently Played below; the chips filter library browse; artists are round', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, bodies } = await open(s);
    assert.deepEqual((await titles(page)).slice(0, 3), ['Morning Run', 'Dinner Party', 'Rainy Day']);
    assert.deepEqual(await page.$$eval('.au-res h3', (h) => h.map((x) => x.textContent)), ['Your Playlists', 'Recently Played', 'Albums', 'Artists']);
    assert.equal((await titles(page)).includes('Daily Mix 1'), true, 'Recently Played sits under All');
    assert.equal((await titles(page)).some((t) => /top hits|rapcaviar/i.test(t)), false, 'featured playlists are not the user\'s');
    await wait(() => page.$$eval('.sr [data-item] img, .sr-main img', (im) => im.length >= 6 && im.every((i) => i.complete && i.naturalWidth > 0)));
    assert.ok(await page.$$eval('.sr-main img', (im) => im.every((i) => /^\/api\/spotify\/thumb\/[0-9a-f]{12}$/.test(i.getAttribute('src')))), 'artwork through the server by key');

    await chip(page, 'playlist');
    await wait(async () => (await titles(page)).length === 6);
    assert.deepEqual(await page.$$eval('.au-res h3', (h) => h.map((x) => x.textContent)), ['Your Playlists']);
    await chip(page, 'artist');
    await wait(async () => (await titles(page))[0] === 'M83');
    assert.equal((await titles(page)).length, 8);
    assert.equal(await page.$$eval('.ar.round', (t) => t.length), 8);
    assert.equal(await page.$eval('.sr .ar', (e) => getComputedStyle(e).borderRadius), '50%');
    await chip(page, 'album');
    await wait(async () => (await titles(page))[0] === 'Hurry Up, We\'re Dreaming');
    assert.equal(await page.$$eval('.ar.round', (t) => t.length), 0);
    await chip(page, 'podcast');
    await wait(async () => (await titles(page))[0] === 'The Daily');
    assert.equal(await onTab(page), 'Podcasts');
    await chip(page, 'track');
    await sleep(200);
    assert.ok((await page.$$eval('[data-item]', (t) => t.every((x) => x.dataset.kind === 'track'))), 'Songs shows only songs');
    await chip(page, 'all');
    await wait(async () => (await titles(page)).length > 10);

    for (const bad of [s.mock.token, 'spotify:', 'media_content', 'i.scdn.co', 'fixturetoken']) assert.equal(bodies.some((b) => b.includes(bad)), false, `${bad} in a library payload`);
    const html = await page.content();
    for (const bad of [s.mock.token, 'fixturetoken', 'spotify:playlist']) assert.equal(html.includes(bad), false, `${bad} in the page`);
    await ctx.close();
  } finally { await s.close(); }
});

test('search: the library is filtered on the server when SEARCH_MEDIA is not advertised; Spotify\'s own search runs when it is', { skip }, async () => {
  for (const search of [false, true]) {
    const s = await stack({ search });
    try {
      const { ctx, page, reqs } = await open(s);
      await typeQuery(page, 'jazz');
      await wait(async () => (await titles(page)).length === 2);
      assert.deepEqual((await titles(page)).sort(), ['Late Night Jazz', 'Late Night Jazz Piano']);
      assert.equal(await onTab(page), 'All', 'the chip stays on while searching');
      assert.deepEqual(await page.$$eval('[data-item] em', (e) => e.map((x) => x.textContent)), ['Playlist', 'Playlist']);
      assert.equal(await page.$$eval('.top', (t) => t.length), 1, 'the best match is the Top Result');
      assert.ok(reqs.some((r) => r === '/api/spotify/search?q=jazz'));
      assert.equal(s.mock.searchCalls.length, search ? 1 : 0, search ? 'search_media was called' : 'the library was filtered instead');
      await typeQuery(page, 'm83');
      await wait(async () => (await titles(page)).join() === 'M83');
      assert.equal(await page.$eval('.top .ar', (t) => t.classList.contains('round')), true);
      await typeQuery(page, 'zzzz');
      await page.waitForSelector('[data-empty]:not([hidden])');
      assert.equal(await page.$eval('[data-empty]', (e) => e.textContent), 'No results');
      assert.equal(await page.$$eval('[data-item]', (t) => t.length), 0);
      await page.click('[data-clear]');
      await wait(async () => (await titles(page)).length > 10);
      assert.equal(await page.$eval('[data-search]', (i) => i.value), '');
      assert.equal(await onTab(page), 'All', 'clearing returns to the library');
      const n = (await titles(page)).length;
      await typeQuery(page, 'j');
      assert.equal((await titles(page)).length, n, 'one character is not a search');
      await ctx.close();
    } finally { await s.close(); }
  }
});

test('the ⋯ button on a row opens Play To; tapping a speaker plays it on that room through the start path: one request with ids only, the Echo plays', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts, errors } = await open(s);
    await chip(page, 'album');
    await wait(async () => (await titles(page))[0] === 'Hurry Up, We\'re Dreaming');
    s.mock.calls.length = 0;
    await playTo(page, `${ROW}:nth-child(3)`, 'living_room');
    await wait(() => s.mock.calls.some((c) => c.service === 'play_media'));
    const post = posts.at(-1);
    assert.deepEqual(Object.keys(post).sort(), ['action', 'item', 'room']);
    assert.equal(post.action, 'spotify_play');
    assert.match(post.item, /^[0-9a-f]{12}$/);
    assert.equal(post.room, 'living_room');
    assert.deepEqual(s.mock.calls.find((c) => c.service === 'play_media').data, { entity_id: SPOT, media_content_id: 'spotify:album:album2', media_content_type: 'spotify://album' });
    assert.equal(s.mock.calls.some((c) => c.service === 'media_pause'), false, 'no pause during the transfer');
    await page.waitForFunction((t) => document.querySelector('.mn-t').textContent === t, s.mock.states.get(SPOT).attributes.media_title);

    await chip(page, 'all');
    await typeQuery(page, 'khruangbin');
    await wait(async () => (await titles(page)).join() === 'Khruangbin');
    assert.equal(await page.$eval('[data-item]', (t) => t.disabled), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('without BROWSE_MEDIA the shell stays (search, chips) and the results area is empty; the library comes back with the bit', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    s.mock.setState(SPOT, { attributes: { supported_features: 4 | 1 | 16 | 32 | 512 | 2048 | 16384 } });
    await page.waitForFunction(() => document.querySelectorAll('[data-item]').length === 0);
    assert.equal(await page.$eval('[data-tabs]', (e) => !e.hidden), true);
    assert.equal(await page.$eval('.au-sbox', (e) => e.getClientRects().length > 0), true);
    assert.equal(await page.$eval('[data-res]', (e) => e.hidden), true);
    s.mock.setState(SPOT, { attributes: { supported_features: 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072 } });
    await page.waitForFunction(() => document.querySelectorAll('[data-item]').length > 0);
    await ctx.close();
  } finally { await s.close(); }
});

test('browsing never repaints a row the finger is on: a state change leaves the results\' nodes alone', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s);
    await page.evaluate(() => {
      window.__rows = [...document.querySelectorAll('.sr')];
      window.__muts = 0;
      new MutationObserver((l) => { window.__muts += l.length; }).observe(document.querySelector('[data-res]'), { childList: true, subtree: true });
    });
    s.mock.setState(SPOT, { attributes: { media_title: 'Genesis', media_artist: 'Grimes' } });
    s.mock.setState('media_player.study', { attributes: { volume_level: 0.6 } });
    await sleep(600);
    assert.equal(await page.evaluate(() => window.__rows.every((n) => n.isConnected) && window.__muts === 0), true);
    await ctx.close();
  } finally { await s.close(); }
});

test('at 390x844 the popup fits the phone: art rails scroll sideways, chips scroll sideways, nothing overflows', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s, PHONE);
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const sheet = r('.sheet'); const mini = r('[data-np]'); const chipsEl = document.querySelector('[data-tabs]'); const sc = document.querySelector('.au-scroll');
      const cols = new Set([...document.querySelectorAll('.sr')].map((t) => Math.round(t.getBoundingClientRect().left))).size;
      const inMini = [...document.querySelectorAll('[data-np] button, [data-np] .hs')].filter((b) => !b.hidden && b.getClientRects().length).map((b) => { const x = b.getBoundingClientRect(); return x.left >= mini.left - 0.5 && x.right <= mini.right + 0.5 && x.top >= mini.top - 0.5 && x.bottom <= mini.bottom + 0.5; });
      return { sheet: sheet.toJSON(), chipsScroll: chipsEl.scrollWidth > chipsEl.clientWidth, cols, scrolls: sc.scrollHeight > sc.clientHeight, page: document.documentElement.scrollWidth, input: parseFloat(getComputedStyle(document.querySelector('[data-search]')).fontSize), miniFits: inMini.length > 0 && inMini.every(Boolean), miniInside: mini.bottom <= sheet.bottom && mini.left >= sheet.left, targets: [...document.querySelectorAll('.mb, [data-tab], .au-rb, .tb')].filter((b) => !b.hidden && b.getClientRects().length).every((b) => b.getBoundingClientRect().height >= 44) };
    });
    assert.ok(g.sheet.left >= 0 && g.sheet.right <= 390 && g.sheet.top >= 0 && g.sheet.bottom <= 844, JSON.stringify(g.sheet));
    assert.equal(g.chipsScroll, true);
    assert.ok(g.cols >= 2, 'art rails');
    assert.equal(g.scrolls, true);
    assert.ok(g.page <= 390);
    assert.ok(g.input >= 16, 'no zoom on focus');
    assert.equal(g.targets, true, 'touch targets of at least 44px');
    await page.click('.sr-main');
    await sleep(300);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a row whose art is missing, refused or broken shows a clean placeholder tile, never a broken image, and still plays', { skip }, async () => {
  const idx = (c) => Number(String(c.media_content_id).replace(/\D/g, ''));
  const s = await stack({ browseThumb: (t, c) => (c.media_class !== 'playlist' ? t : [t, 'https://evil.example/a.jpg', '', '/api/media_player_proxy/media_player.nope?thumb=x', t, t][idx(c)]) });
  try {
    const { ctx, page } = await open(s);
    await chip(page, 'playlist');
    await wait(() => page.$$eval('.sr-main', (t) => t.length === 6 && t.every((x) => x.querySelector('.ar.ph svg') || (x.querySelector('img') && x.querySelector('img').complete))));
    await sleep(600);
    const r = await page.$$eval('.sr-main', (tiles) => tiles.map((t) => {
      const im = t.querySelector('img');
      return { ph: !!t.querySelector('.ar.ph svg'), img: !!im, ok: !!im && im.complete && im.naturalWidth > 0 };
    }));
    assert.deepEqual(r.map((x) => x.ph), [false, true, true, true, false, false], JSON.stringify(r));
    assert.ok(r.every((x) => (x.ph && !x.img) || (!x.ph && x.ok)), 'a row has a loaded image or a placeholder, nothing between');
    assert.equal(await page.$$eval('.sr-main img', (im) => im.filter((i) => i.complete && i.naturalWidth === 0).length), 0, 'no broken image icon anywhere');
    const box = await page.$eval(`${ROW}:nth-child(2) .ar`, (a) => { const b = a.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; });
    const ref = await page.$eval(`${ROW}:nth-child(1) .ar`, (a) => { const b = a.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; });
    assert.deepEqual(box, ref, 'the placeholder is a square tile like the others');
    assert.equal(box[0], box[1]);
    s.mock.calls.length = 0;
    await playTo(page, `${ROW}:nth-child(2)`, 'living_room');
    await wait(() => s.mock.calls.some((c) => c.service === 'play_media'));
    await ctx.close();
  } finally { await s.close(); }
});

test('missing or failing artwork shows the clean placeholder tile on rows, the Top Result card and the mini player: never a broken image', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/spotify/thumb/**', (route) => route.fulfill({ status: 404, body: '' }));
    await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
    await page.waitForSelector('.gang[data-id]');
    await openPill(page, 'audio');
    await page.waitForSelector('.sheet.audio [data-item]');
    await page.waitForFunction(() => { const a = [...document.querySelectorAll('.sr .ar')]; return a.length > 5 && a.every((x) => x.classList.contains('ph')); }, null, { timeout: 5000 });
    await typeQuery(page, 'midnight');
    await page.waitForSelector('.top');
    await page.waitForFunction(() => [...document.querySelectorAll('.top .ar, .sr .ar')].every((x) => x.classList.contains('ph')), null, { timeout: 5000 });
    const g = await page.evaluate(() => ({
      imgs: document.querySelectorAll('.sr .ar img, .top .ar img').length,
      notes: [...document.querySelectorAll('.top .ar, .sr .ar')].every((x) => !!x.querySelector('svg') && x.getBoundingClientRect().width >= 52),
      broken: [...document.querySelectorAll('.sheet img')].filter((i) => i.getClientRects().length && (!i.complete || i.naturalWidth === 0) && getComputedStyle(i).opacity !== '0').length,
    }));
    assert.equal(g.imgs, 0, 'the failed images are gone');
    assert.equal(g.notes, true, 'a note tile in every cover, full size');
    assert.equal(g.broken, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
