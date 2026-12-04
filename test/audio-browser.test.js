'use strict';
// Music in a real browser at 1280x800 on the plain stack (no Spotify): the search-first shell, the docked mini player
// (idle, controls only per advertised bits, transport, Stop, one volume slider for every playing Echo, artwork crossfade without
// replacing elements, a tap opens Now Playing), and the pill. Skipped without playwright-core or Chrome.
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
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { width: 1280, height: 800 };
const DENON = 'media_player.denon_avr_s760h';
const LIVING = 'media_player.family_room_echo';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const OFFICE = 'media_player.office_show_2';
const BASEMENT = 'media_player.study';
const DOT = 'media_player.family_room_echo_dot';
const ECHOS = [LIVING, DOT, KITCHEN, OFFICE, BASEMENT];
// v2.9.7: the menu shows no status line; the Music state is read from the same panelStates() the menu uses to show or hide Music.
const audioValue = (page) => page.evaluate(() => Promise.all([import('/js/sidebar.js'), import('/js/store.js')]).then(([m, st]) => m.panelStates(st.withOverlays(), st.store.lights).audio.value));
const waitAudio = (page, want) => page.waitForFunction((w) => Promise.all([import('/js/sidebar.js'), import('/js/store.js')]).then(([m, st]) => m.panelStates(st.withOverlays(), st.store.lights).audio.value === w), want);

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  mock.setState('media_player.everywhere_2', { state: 'idle' });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function newPage(ctx, url) {
  const page = await ctx.newPage();
  const errors = []; const posts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A picture that is fetched just as playback stops can 404; the card keeps what it has.
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]|status of 409/.test(m.text()) && !(/status of 404/.test(m.text()) && /\/api\/media\//.test(m.location().url || ''))) errors.push(m.text()); });
  await page.route('**/api/audio', (route) => { posts.push(JSON.parse(route.request().postData())); return route.continue(); });
  await page.goto(url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  return { page, errors, posts };
}

async function open(url, { watch } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
  if (watch) await ctx.addInitScript(watch);
  const o = await newPage(ctx, url);
  return { ctx, ...o };
}

async function openAudio(page) {
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio');
  await sleep(350);
}
const closed = (page) => page.waitForSelector('.sheet', { state: 'detached' });
const mini = (page) => page.evaluate(() => ({ idle: document.querySelector('[data-np]').classList.contains('idle'), t: document.querySelector('.mn-t').textContent, by: document.querySelector('.mn-by').textContent, room: document.querySelector('.mn-room span:last-child').textContent, roomShown: !document.querySelector('.mn-room').hidden, pp: !document.querySelector('[data-np-pp]').hidden, m: document.querySelector('[data-np-pp]').dataset.m, next: !document.querySelector('[data-np-next]').hidden, prev: !document.querySelector('[data-np-prev]').hidden, vol: !document.querySelector('[data-np-vol]').hidden, stop: (() => { const b = document.querySelector('[data-np-stop]'); return !!b && !b.disabled; })() }));
const PLAYING = (extra = {}) => ({ state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', supported_features: 5644 | 16384 | 1 | 32, ...extra } });

test('the popup is the art-first shell: no title bar, a 56px search field, six 48px chips, the idle player bar is hidden; centered, tap outside closes, no helper text', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s.url);
    assert.equal(await audioValue(page), 'Idle');
    await openAudio(page);
    assert.equal(await page.$eval('.sheet.audio', (e) => e.getAttribute('aria-label')), 'Music', 'the popup is named Music');
    assert.equal(await page.evaluate(() => /whole home/i.test(document.body.innerText + [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' '))), false, 'the old name is nowhere on screen');
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const cs = (q) => getComputedStyle(document.querySelector(q));
      const sheet = r('.sheet'); const search = r('.au-sbox'); const chips = r('[data-tabs]'); const m = r('[data-np]'); const x = r('[data-close]');
      return {
        order: [search.bottom <= chips.top, getComputedStyle(document.querySelector('[data-np]')).display === 'none', chips.bottom <= sheet.bottom],
        search: search.height, close: [x.width, x.height], chips: [...document.querySelectorAll('[data-tab]')].map((b) => b.getBoundingClientRect().height),
        names: [...document.querySelectorAll('[data-tab]')].map((b) => b.textContent), radius: cs('.sheet').borderRadius, mini: m.height,
        cx: Math.abs((sheet.left + sheet.right) / 2 - 640), cy: Math.abs((sheet.top + sheet.bottom) / 2 - 400), inside: sheet.top >= 0 && sheet.bottom <= 800,
        head: !!document.querySelector('.sheet .sh-head'), place: document.querySelector('[data-search]').placeholder,
        legacy: !!document.querySelector('.sheet [data-room], .sheet [data-go], .sheet [data-vols], .sheet .lr'),
      };
    });
    assert.deepEqual(g.order, [true, true, true], 'v2.9.176: the idle player bar is hidden');
    assert.equal(g.search, 56);
    assert.deepEqual(g.close, [56, 56]);
    assert.deepEqual(g.chips, [48, 48, 48, 48, 48, 48]);
    assert.deepEqual(g.names, ['All', 'Songs', 'Playlists', 'Artists', 'Albums', 'Podcasts']);
    assert.equal(g.radius, '0px', 'full screen, no frame');
    assert.ok(g.cx <= 2 && g.cy <= 2, `centered ${g.cx},${g.cy}`);
    assert.equal(g.inside, true);
    assert.equal(g.head, false);
    assert.equal(g.place, 'Search');
    assert.equal(g.legacy, false, 'no room pills, Play button or per-room sliders');
    const idle = await mini(page);
    assert.deepEqual([idle.idle, idle.t], [true, ''], 'v2.9.176: idle shows no Not Playing text');
    assert.equal(await page.$eval('.au-np', (e) => getComputedStyle(e).display), 'none', 'v2.9.176: no bar at all when nothing plays');
    assert.equal(await page.$('[data-np-stop]'), null, 'Stop lives in the room picker, not on the panel');
    assert.equal(await page.$$eval('.sheet *', (all) => all.filter((e) => e.children.length === 0 && /tap|select a room|choose|swipe|try/i.test(e.textContent)).length), 0, 'no helper text');
    await page.click('[data-close]');
    await closed(page);
    await openAudio(page);
    await page.click('[data-close]');
    await closed(page);
    await openAudio(page);
    await page.keyboard.press('Escape');
    await closed(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the mini player: shows title, artist and room with artwork or the placeholder, full transport in every state, and transport acts on that Echo', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts, errors } = await open(s.url);
    await openAudio(page);
    s.mock.setState(KITCHEN, PLAYING({ entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=5` }));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Midnight City');
    const m = await mini(page);
    assert.deepEqual([m.idle, m.by, m.room, m.roomShown, m.pp, m.next, m.prev], [false, 'M83', 'Kitchen', true, true, true, true]);
    await page.waitForFunction(() => { const i = document.querySelector('.au-np .art img.show'); return i && i.complete && i.naturalWidth > 0; });
    const src = await page.$eval('.au-np .art img.show', (i) => i.getAttribute('src'));
    assert.match(src, new RegExp(`^/api/media/${KITCHEN}\\?v=`));
    assert.ok(!src.includes('token') && !src.includes('fixturetoken'));
    const g = await page.evaluate(() => {
      const r = (q) => document.querySelector(q).getBoundingClientRect();
      const a = r('.au-np .art'); const tx = r('.mn-tx'); const mn = r('[data-np]'); const main = r('.au-main');
      const gone = (q) => document.querySelector(q).getClientRects().length === 0;
      return { row: a.right <= tx.left && tx.right <= mn.right, below: mn.top >= main.bottom - 1, slim: mn.height >= 100 && mn.height <= 116, wide: mn.width >= main.width * 0.9, art: [Math.round(a.width), Math.round(a.height)], bare: ['.mn-room', '[data-np-vol]'].every(gone) };
    });
    assert.equal(g.row, true, 'art then title and artist');
    assert.equal(g.below, true, 'the player sits under the library');
    assert.equal(g.slim, true, 'a compact bar, about 1.5x the v2.9.37 one');
    assert.equal(g.wide, true);
    assert.equal(g.bare, true, 'no room or volume on the bar (v2.9.42 brought the transport back)');
    assert.ok(g.art[0] >= 70 && g.art[0] === g.art[1], `${g.art}`);

    const allOn = () => page.evaluate(() => ['[data-np-shuffle]', '[data-np-prev]', '[data-np-pp]', '[data-np-next]', '[data-np-repeat]'].every((q) => { const e = document.querySelector(q); return e && !e.hidden && e.getClientRects().length > 0; }));
    s.mock.setState(KITCHEN, { attributes: { supported_features: 5644 | 1 } });
    await page.waitForFunction(() => document.querySelector('[data-np-pp]').dataset.m === 'pause');
    assert.equal(await allOn(), true, 'PAUSE bit only: full controls stay up');
    s.mock.setState(KITCHEN, { attributes: { supported_features: 5644 | 32 } });
    await sleep(300);
    assert.equal(await allOn(), true, 'NEXT bit only: full controls stay up');
    s.mock.setState(KITCHEN, { attributes: { supported_features: 5644 } });
    await sleep(300);
    assert.equal(await allOn(), true, 'no bits: full controls stay up');
    s.mock.setState(KITCHEN, { state: 'paused', attributes: { supported_features: 5644 | 16384 } });
    await page.waitForFunction(() => !document.querySelector('[data-np-pp]').hidden && document.querySelector('[data-np-pp]').dataset.m === 'play');
    assert.equal(await allOn(), true, 'paused: full controls stay up');
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { supported_features: 5644 | 16384 | 1 | 32 } });
    await page.waitForFunction(() => !document.querySelector('[data-np-pp]').hidden && !document.querySelector('[data-np-next]').hidden && document.querySelector('[data-np-pp]').dataset.m === 'pause');

    posts.length = 0;
    await page.$eval('[data-np-pp]', (b) => b.click());
    await page.waitForFunction(() => document.querySelector('[data-np-pp]').dataset.m === 'play');
    assert.deepEqual(posts.at(-1), { action: 'transport', entity: KITCHEN, command: 'pause' });
    assert.equal(s.mock.states.get(KITCHEN).state, 'paused');
    await page.$eval('[data-np-pp]', (b) => b.click());
    await page.waitForFunction(() => document.querySelector('[data-np-pp]').dataset.m === 'pause');
    assert.deepEqual(posts.at(-1), { action: 'transport', entity: KITCHEN, command: 'play' });
    await page.$eval('[data-np-next]', (b) => b.click());
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Genesis');
    assert.deepEqual(posts.at(-1), { action: 'transport', entity: KITCHEN, command: 'next' });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('a missing picture shows the placeholder tile, never a broken image; the mini player follows a playing Echo', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url);
    await openAudio(page);
    s.mock.setState(OFFICE, PLAYING({ media_title: 'Genesis', media_artist: 'Grimes', entity_picture: undefined }));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Genesis');
    assert.equal(await page.$$eval('.au-np .art img.show', (i) => i.length), 0, 'no image without a picture');
    assert.equal(await page.$$eval('.au-np .art img', (i) => i.filter((x) => x.getAttribute('src') && (!x.complete || x.naturalWidth === 0) && x.classList.contains('show')).length), 0);
    assert.equal(await page.$eval('.au-np .art', (e) => getComputedStyle(e, '::before').backgroundImage.startsWith('url(')), true, 'the note tile sits behind');
    s.mock.setState(LIVING, PLAYING({ media_title: 'Dreams', media_artist: 'Fleetwood Mac' }));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Dreams');
    assert.equal((await mini(page)).room, 'Living Room', 'a playing Echo ahead in the list takes the card');
    await ctx.close();
  } finally { await s.close(); }
});

test('Stop sends one stop and silences every Echo; the mini player returns to idle', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts, errors } = await open(s.url);
    await openAudio(page);
    await page.evaluate(() => fetch('/api/audio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'play', room: 'everywhere' }) }));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Midnight City');
    await waitAudio(page, 'Playing');
    posts.length = 0;
    s.mock.calls.length = 0;
    await page.$eval('[data-np-room]', (b) => b.click());
    await page.click('[data-pt] [data-np-stop]');
    await page.waitForFunction(() => document.querySelector('[data-np]').classList.contains('idle'), null, { timeout: 6000 });
    assert.deepEqual(posts, [{ action: 'stop' }]);
    for (const id of ECHOS) assert.equal(s.mock.states.get(id).state, 'idle', id);
    assert.equal(s.mock.calls.some((c) => c.service === 'turn_off'), false);
    await waitAudio(page, 'Idle');
    assert.equal(await audioValue(page), 'Idle');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('one volume slider moves every Echo that is playing, each through volume_set; with one Echo it moves just that one; hidden with nothing to move', { skip: 'v2.9.37: the player bar has no volume; per-room volume lives in the room picker' }, async () => {
  const s = await stack();
  try {
    const { ctx, page, posts } = await open(s.url);
    await openAudio(page);
    assert.equal(await page.$eval('[data-np-vol]', (e) => e.hidden), true);
    s.mock.setState(KITCHEN, PLAYING());
    await page.waitForFunction(() => !document.querySelector('[data-np-vol]').hidden);
    const slide = async (f) => { const r = await page.$eval('[data-np-vol] [data-vol]', (e) => e.getBoundingClientRect().toJSON()); await page.mouse.click(r.x + r.width * f, r.y + r.height / 2); await sleep(500); };
    await slide(0.25);
    let v = posts.filter((x) => x.action === 'volume');
    assert.deepEqual(v.map((x) => x.entity), [KITCHEN]);
    assert.ok(Math.abs(v.at(-1).level - 0.25) < 0.05, `${v.at(-1).level}`);
    s.mock.setState(OFFICE, PLAYING());
    s.mock.setState(BASEMENT, PLAYING());
    await sleep(300);
    posts.length = 0;
    await slide(0.7);
    v = posts.filter((x) => x.action === 'volume');
    assert.deepEqual([...new Set(v.map((x) => x.entity))].sort(), [BASEMENT, KITCHEN, OFFICE].sort(), 'every playing Echo');
    for (const id of [KITCHEN, OFFICE, BASEMENT]) assert.ok(Math.abs(s.mock.states.get(id).attributes.volume_level - 0.7) < 0.05, id);
    assert.equal(s.mock.states.get(LIVING).attributes.volume_level === undefined || Math.abs(s.mock.states.get(LIVING).attributes.volume_level - 0.7) > 0.05, true, 'an idle Echo is left alone');
    assert.deepEqual(s.mock.calls.filter((c) => c.domain === 'media_player' && c.data.entity_id === DENON), [], 'the Denon is not touched');
    for (const id of [KITCHEN, OFFICE, BASEMENT]) s.mock.setState(id, { state: 'idle' });
    await page.waitForFunction(() => document.querySelector('[data-np-vol]').hidden);
    await ctx.close();
  } finally { await s.close(); }
});

test('tapping the mini player opens the full-screen Now Playing and closes the popup; the idle mini player is inert', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s.url);
    await openAudio(page);
    await page.click('[data-np-open]', { force: true, timeout: 800 }).catch(() => {});
    assert.equal(await page.$('.sheet.audio') !== null, true, 'idle: nothing opens');
    s.mock.setState(KITCHEN, PLAYING({ entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=5` }));
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Midnight City');
    await page.click('[data-np-open]');
    await closed(page);
    await page.waitForSelector('#npo:not([hidden])');
    assert.equal(await page.$eval('#npo', (e) => /Midnight City/.test(e.textContent)), true);
    await page.mouse.click(30, 30);
    await page.waitForSelector('#npo', { state: 'hidden' });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the Music state goes to Playing and back over the websocket: Echos and the receiver count, the receiver on CBL/SAT does not, and no speaker hides Music', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url);
    await sleep(500);
    s.mock.setState(LIVING, { state: 'playing' });
    await waitAudio(page, 'Playing');
    s.mock.setState(LIVING, { state: 'idle' });
    await waitAudio(page, 'Idle');
    s.mock.setState(DENON, { attributes: { source: 'CBL/SAT' } });
    await sleep(400);
    assert.equal(await audioValue(page), 'Idle', 'the receiver on CBL/SAT is not playback');
    s.mock.setState(KITCHEN, { state: 'playing' });
    await waitAudio(page, 'Playing');
    s.mock.setState(KITCHEN, { state: 'idle' });
    await waitAudio(page, 'Idle');
    s.mock.setState(DENON, { attributes: { source: 'Game' } });
    for (const id of ECHOS) s.mock.setState(id, { state: 'unavailable' });
    await page.waitForFunction(() => Promise.all([import('/js/sidebar.js'), import('/js/store.js')]).then(([m, st]) => m.panelStates(st.withOverlays(), st.store.lights).audio.hidden));
    await ctx.close();
  } finally { await s.close(); }
});

test('a track change updates title and artist in place and crossfades the artwork on two images: no element is replaced, never a blank frame', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page } = await open(s.url);
    await openAudio(page);
    s.mock.setState(KITCHEN, PLAYING({ entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=5` }));
    await page.waitForFunction(() => document.querySelector('.au-np .art img.show'));
    await page.evaluate(() => {
      const np = document.querySelector('[data-np]');
      window.__nodes = [np, ...np.querySelectorAll('*')];
      window.__muts = [];
      new MutationObserver((l) => { for (const m of l) if (m.type === 'childList') { const el = [...m.addedNodes, ...m.removedNodes].filter((n) => n.nodeType === 1); if (el.length) window.__muts.push(`${m.target.className}:${el.map((n) => n.nodeName).join()}`); } }).observe(np, { childList: true, subtree: true });
      window.__min = 9; window.__srcs = new Set();
      const tick = () => {
        const shown = [...document.querySelectorAll('.au-np .art img.show')].filter((i) => i.complete && i.naturalWidth > 0);
        window.__min = Math.min(window.__min, shown.length);
        for (const i of document.querySelectorAll('.au-np .art img.show')) window.__srcs.add(i.getAttribute('src'));
        window.__raf = requestAnimationFrame(tick);
      };
      tick();
    });
    const src0 = await page.$eval('.au-np .art img.show', (e) => e.getAttribute('src'));
    s.mock.setState(KITCHEN, { attributes: { media_title: 'Genesis', media_artist: 'Grimes', media_album_name: 'Visions', entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=777` } });
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Genesis' && document.querySelector('.mn-by').textContent === 'Grimes');
    await page.waitForFunction((a) => document.querySelector('.au-np .art img.show').getAttribute('src') !== a, src0);
    await sleep(700);
    s.mock.setState(KITCHEN, { attributes: { media_title: 'Dreams', media_artist: 'Fleetwood Mac', media_album_name: undefined, entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=778` } });
    await page.waitForFunction(() => document.querySelector('.mn-t').textContent === 'Dreams' && document.querySelector('.mn-by').textContent === 'Fleetwood Mac');
    await sleep(900);
    const r = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return { same: window.__nodes.every((n) => n.isConnected) && [...document.querySelector('[data-np]').querySelectorAll('*')].length === window.__nodes.length - 1, muts: window.__muts, min: window.__min, srcs: [...window.__srcs], shown: document.querySelectorAll('.au-np .art img.show').length, imgs: document.querySelectorAll('.au-np .art img').length }; });
    assert.equal(r.same, true, 'every card element is the same node');
    assert.deepEqual(r.muts, [], 'no element added or removed inside the card');
    assert.equal(r.imgs, 2);
    assert.equal(r.shown, 1, 'one image is shown after the swap');
    assert.ok(r.min >= 1, `an image was always showing (${r.min})`);
    assert.equal(r.srcs.length, 3, 'three distinct pictures were shown in turn');
    assert.ok(r.srcs.every((u) => u.startsWith(`/api/media/${KITCHEN}?v=`) && !u.includes('fixturetoken')));
    await ctx.close();
  } finally { await s.close(); }
});

