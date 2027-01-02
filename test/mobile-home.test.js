'use strict';
// The phone's Home (v2.9.296) in a real browser over a mock Home Assistant: each floor's tile, and Activity (now, coming, lately).
// Home sends nothing to the house by itself. GET /api/sightings remembers a real off to on, and nothing else.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { PIN, SECRET, REMOTE_HOST } = require('./helpers');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
let mockHa; let app; let browser; let page; let base;
let sent = [];
const errors = [];
const json = (o) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });

before(async () => {
  if (skip) return;
  const fx = withLiveShape(withHomeCameras(makeStateFixtures(), { clear: 'both' }).fx);
  mockHa = await startMockHa({ simulate: true, fixtures: fx });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, pin: PIN, secret: SECRET, hosts: [REMOTE_HOST], log: { log() {}, warn() {}, error() {} } });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', timezoneId: 'America/New_York' })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (r) => { if (r.request().method() !== 'GET') sent.push(r.request().url()); return r.fallback(); });
  await page.route('**/api/tvs', (r) => r.fulfill(json({ ok: true, rooms: tvRooms })));
  await page.route('**/api/luma/continue', (r) => r.fulfill(json({ ok: true, items: deck })));
  await page.route('**/api/games/upcoming', (r) => r.fulfill(json({ ok: true, games })));
  await page.route('**/api/p1s/status', (r) => r.fulfill(json({ ok: true, ...print })));
  await page.route('**/api/p1s/preview?*', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('**/api/luma/activity?*', (r) => r.fulfill(json(luma)));
  await page.route('**/api/notifications', (r) => r.fulfill(json({ ok: true, unread: 0, items })));
  await page.route('**/api/sightings', (r) => r.fulfill(json({ ok: true, seen })));
  await page.route('**/api/calendar/events?*', (r) => r.fulfill(json({ ok: true, events })));
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mockHa) await mockHa.close();
});

let tvRooms = []; let deck = [];
const inDays = (n) => new Date(Date.now() + n * 86400e3).toISOString();
const PRINT = { reachable: true, connected: true, active: true, state: 'Printing', stage: 'Printing', percent: 48, remainingMin: 60, layerNum: 120, totalLayers: 450, printName: 'x', displayName: 'Bracket' };
const NEXT = { state: 'pre', prep: 'at', kickoff: inDays(3), network: 'Prime Video', us: { name: 'Ravens', abbr: 'BAL', color: '#29126f' }, opp: { name: 'Bengals', abbr: 'CIN', color: 'red;x' } };
let games = []; let print = {}; let events = []; let luma = { active: [], recent: [] }; let seen = []; let items = [];
const open = async () => { await page.goto(`${base}/mobile`); await page.waitForSelector('.hm-floor'); };
const change = (id, v) => page.evaluate(([k, x]) => { const { store, go } = window.__shMobile; const e = store.entities[k] || { id: k, domain: k.split('.')[0], attrs: {} }; store.entities[k] = { ...e, ...x, attrs: { ...e.attrs, ...(x.attrs || {}) } }; go('home'); }, [id, v]);
const rows = () => page.locator('.hm-row').allInnerTexts();
const count = (n) => page.waitForFunction((k) => document.querySelectorAll('.hm-row').length === k, n);

test('each floor: now, what it is set to, and a tint only while it heats or cools', { skip }, async () => {
  await open();
  const id = await page.evaluate(() => Object.keys(window.__shMobile.store.entities).find((k) => k.startsWith('climate.main')));
  const first = page.locator('.hm-floor').first();
  const is = async (cls, re) => { assert.match(await first.innerText(), re); assert.equal(await first.evaluate((x) => x.className.replace('hm-card hm-floor', '').trim()), cls); };
  await change(id, { state: 'heat', attrs: { hvac_action: 'heating', current_temperature: 66, temperature: 70 } });
  await is('heat', /66°\s+Heating to 70°/);
  await change(id, { state: 'cool', attrs: { hvac_action: 'cooling' } });
  await is('cool', /Cooling to 70°/);
  await change(id, { state: 'heat_cool', attrs: { hvac_action: 'idle', temperature: null, target_temp_low: 68, target_temp_high: 74 } });
  await is('', /Set to 68°–74°/);
  await change(id, { state: 'off' });
  await is('', /Off/);
});

test('nothing going on: no lists at all. A person at a camera is on top, opens it, and is gone when they are', { skip }, async () => {
  await open();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.hm-list:visible, .hm h2:visible').count(), 0);
  await change('binary_sensor.front_door_person', { state: 'on' });
  assert.match((await rows())[0], /^Person at Front Door/);
  await page.click('.hm-row');
  await page.waitForSelector('.px-full');
  await page.click('.px-full-x');
  await change('binary_sensor.front_door_person', { state: 'off' });
  assert.equal(await page.locator('.hm-row').count(), 0);
});

test('the house, Latest Media (the newest released movie, then two episodes, no other movies) and Upcoming Games', { skip }, async () => {
  const at = (h) => Date.now() - h * 3600e3;
  const ep = (n, h) => ({ title: 'The Show', kind: 'show', tmdb: 5, season: 2, episode: n, at: at(h), ok: true });
  print = PRINT;
  games = [{ league: 'ncaam', state: 'pre', prep: 'vs', kickoff: inDays(1), timeValid: true, network: 'BTN', us: { name: 'Terps', abbr: 'MD' }, opp: { name: 'Radford', abbr: 'RAD' } }, NEXT, { ...NEXT, kickoff: inDays(9), timeValid: false }];
  events = [{ title: 'Dentist <b>', allDay: false, start: inDays(-0.01), end: inDays(0.04) }];
  items = [{ type: 'released', title: 'Older Movie', ts: at(30), action: { kind: 'movie', rk: '1' } }, { type: 'released', title: 'Newest Movie', subtitle: '2026', ts: at(5), action: { kind: 'movie', rk: '2' } }];
  luma = { active: [{ title: 'Some.Film.2026', kind: 'movie', tmdb: 9, progress: 0.429, eta: '12m', speed: 5242880, status: 'downloading' }, { title: 'B', kind: 'movie', progress: 1, status: 'importing' }],
    recent: [ep(4, 1), ep(4, 2), ep(3, 3), { title: 'Roulette', kind: 'movie', tmdb: 8, at: at(1), ok: true }, { title: 'Broken', kind: 'movie', tmdb: 6, at: at(4), ok: false }, ep(2, 50), ep(1, 60)] };
  await open();
  await count(8);
  const t = await rows();
  const cards = await page.locator('.hm-print, .hm-down').allInnerTexts();
  assert.equal(cards.length, 3);
  assert.match(cards[0], /^\s*Bracket\s+48%\s+Printing\s+Done around [\d:]+ [AP]M\s*$/);
  assert.match(cards[1], /Downloading\s+42%\s+Some Film 2026\s+12m left, 5\.0 MB\/s/);
  assert.equal(await page.locator('.hm-down .hm-play-bar i').first().evaluate((x) => x.style.width), '42%');
  assert.match(cards[2], /Downloaded\s+B\s+Adding to your library/);
  assert.match(t[0], /Dentist <b>\s+Until /);
  const list = (k) => page.locator(`[data-hm="${k}"] .hm-row`).allInnerTexts();
  assert.deepEqual(await page.locator('.hm h2:visible').allInnerTexts(), ['Latest Media', 'Upcoming Games']);
  assert.equal((await list('house')).length, 1);
  const m = await list('media');
  assert.match(m[0], /^Newest Movie\s+2026\s+5h$/);
  assert.match(m[1], /The Show\s+Season 2, episode 4\s+1h/);
  assert.match(m[2], /episode 3\s+3h/);
  assert.match(m[3], /Broken\s+Download failed\s+4h/);
  const g = await list('games');
  assert.match(g[0], /Terps vs Radford\s+Tomorrow, [\d:]+ [AP]M on BTN/);
  assert.match(g[1], /Ravens at Bengals\s+\w+day, .+ on Prime Video/);
  assert.match(g[2], /Ravens at Bengals\s+\w{3}, \w{3} \d+ on Prime Video/);
  // a download moves on, without the page being opened again
  luma = { ...luma, active: [{ ...luma.active[0], progress: 0.8 }] };
  await page.waitForFunction(() => /80%/.test(document.querySelector('.hm-down').innerText), null, { timeout: 12000 });
  // finished: the print and the download are gone
  items = [];
  games = [{ ...NEXT, state: 'in', quarter: 3, clock: '8:42 - 3rd', us: { ...NEXT.us, score: '21' }, opp: { ...NEXT.opp, score: '17' } }];
  events = []; luma = { active: [], recent: [] }; print = {};
  seen = [{ id: 'binary_sensor.front_door_person', at: at(2) }];
  await open();
  await change('binary_sensor.front_door_person', { state: 'off' });
  await page.waitForSelector('.gc');
  assert.equal(await page.locator('.hm-row').count(), 0, 'not in Upcoming Games any more');
  assert.match(await page.locator('.gc').innerText(), /^BAL\s+21\s+8:42 - 3rd\s+Prime Video\s+17\s+CIN\s*$/, 'Game Day not answering: what the schedule knows');
  assert.match(await page.locator('.hm-cam').filter({ hasText: 'Front Door' }).first().innerText(), /Person 2h ago/);
  assert.equal(await page.locator('.hm-print, .hm-down').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(sent.filter((x) => /\/api\/(service|lights|off|leaving|tvs|music)/.test(x)), []);
  assert.deepEqual(errors, []);
});

test('headings alike, the cameras are under Home; the search is on Home itself; the orb is on Home, not over a page or a sheet', { skip }, async () => {
  items = [{ type: 'released', title: 'A Movie', ts: Date.now(), action: { kind: 'movie', rk: '2' } }];
  await open();
  await count(1);
  const orb = () => page.locator('#mVoiceFab').isVisible();
  const heads = await page.evaluate(() => [document.querySelector('.hm h1 button'), document.querySelector('.hm section:not([hidden]) h2')].map((x) => { const c = getComputedStyle(x); const g = document.createRange(); g.selectNodeContents(x); return [c.fontSize, c.fontWeight, c.letterSpacing, c.color, Math.round(g.getBoundingClientRect().x)].join(); }));
  assert.equal(heads[0], heads[1]);
  const order = await page.evaluate(() => [...document.querySelector('.hm').children].map((x) => x.dataset.hm || (x.querySelector('.hm-cams') ? 'cams' : x.className || x.tagName)));
  assert.deepEqual(order, ['hm-head', 'hm-found', 'wx', 'clim', 'playing', 'live', 'print', 'down', 'vac', 'hm-quick', 'SECTION', 'cams', 'house', 'SECTION', 'SECTION', 'hm-nav']);
  assert.equal(await orb(), true);
  await page.click('.hm-find');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'hm-in', 'ready to type at once');
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.ls-shelf'), document.documentElement.dataset.lumaSheet === undefined]), [null, true], 'no sheet');
  await page.route('**/api/luma/people?*', (r) => r.fulfill(json({ ok: true, people: [] })));
  await page.route('**/api/luma/search?*', (r) => r.fulfill(json({ ok: true, results: [{ kind: 'movie', rk: '7', title: 'Found It', year: 2020 }] })));
  await page.keyboard.type('found');
  await page.waitForSelector('.hm-found .ls-row');
  assert.match(await page.locator('.hm-found .ls-row').innerText(), /Found It/);
  assert.equal(await page.locator('.hm-wx').isVisible(), false);
  await page.click('.hm-find');
  assert.equal(await page.locator('.hm-wx').isVisible(), true);
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.hm-in').value, document.querySelectorAll('.hm-found .ls-row').length]), ['', 0]);
  await page.click('.hm h1 button');
  await page.waitForSelector('[data-more-root]');
  assert.equal(await orb(), false);
  await page.evaluate(() => window.__shMobile.go('home'));
  assert.equal(await orb(), true);
  await page.evaluate(() => window.__shMobile.ctx.openNotifications());
  assert.equal(await orb(), false);
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
  assert.equal(await orb(), true);
});

test('the weather card: the place, the temperature and the condition down the left, a large picture on the right, over the sky; the Weather page says where too', { skip }, async () => {
  await page.route('**/api/weather', (r) => r.fulfill(json({ ok: true, hourly: [], daily: [], location: 'Manchester, MD' })));
  await open();
  await page.waitForFunction(() => document.querySelector('.hm-wx small')?.textContent);
  assert.match(await page.locator('.hm-wx').innerText(), /^Manchester, MD\s+-?\d+°\s+[A-Z][A-Za-z ]+$/);
  const at = await page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const c = box('.hm-wx'); const place = box('.hm-wx small'); const t = box('.hm-wx .hm-num'); const say = box('.hm-wx b'); const im = box('.hm-wx img');
    return { ok: [place.x - c.x >= 36, t.x - place.x < 12, Math.abs(t.x + t.width / 2 - (say.x + say.width / 2)) < 2, place.y - c.y < 26, place.bottom <= t.y, t.bottom <= say.y, im.x > c.x + c.width / 2, im.width >= 110, Math.abs(im.y + im.height / 2 - (c.y + c.height / 2)) < 2], sky: document.querySelector('.hm-sky').style.backgroundImage };
  });
  assert.ok(at.ok.every(Boolean), JSON.stringify(at));
  assert.match(at.sky, /\/img\/sky\/[a-z]+-(day|night)\.jpg|\/api\/weather-backgrounds\//);
  assert.equal(await page.locator('.hm-floor svg, .hm-search').count(), 0);
  await page.click('.hm-wx');
  await page.waitForFunction(() => /Manchester, MD/.test(document.querySelector('[data-wx-root]')?.innerText || ''));
});

test('what is playing: the TV and the app, a still beside the show, the episode and the minutes left, a bar, and a pause button that pauses', { skip }, async () => {
  let state = 'playing';
  const posts = [];
  await page.route('**/api/tvs', (r) => r.fulfill(json({ ok: true, rooms: [{ room: 'family_room', name: 'Family Room', state, app: 'Plex', title: 'The <Show>', sub: 'S1 E2 \u00b7 Pilot', pos: 1366, dur: 3369, art: '/x.png' }] })));
  await page.route('**/api/tvs/control', (r) => { posts.push(r.request().postDataJSON()); state = 'paused'; return r.fulfill(json({ ok: true })); });
  await open();
  await page.waitForSelector('.hm-plex');
  assert.match(await page.locator('.hm-play').first().innerText(), /^Family Room TV\s+ple\s+The <Show>\s+S1 E2 · 33 min remaining\s*$/);
  assert.equal(await page.locator('.hm-play-bar i').first().evaluate((x) => x.style.width), '41%');
  await page.click('[aria-label="Pause Family Room TV"]');
  await page.waitForSelector('[aria-label="Play Family Room TV"]');
  assert.deepEqual(posts, [{ room: 'family_room', action: 'play_pause' }]);
  await page.click('.hm-play-open');
  await page.waitForFunction(() => document.documentElement.dataset.lumaSheet !== undefined);
  await page.route('**/api/tvs', (r) => r.fulfill(json({ ok: true, rooms: tvRooms })));
});

test('a game being played: Game Day’s card with the ball, the field and the timeouts; a tap opens that game', { skip }, async () => {
  const live = { id: '401', league: 'nfl', clock: '6:33 - 1st', down: '1st & 10', spot: 'BAL 25', distance: 10, yardLine: null, redZone: false, network: 'Prime Video',
    away: { id: '33', abbr: 'BAL', record: '5-9-1', color: '#29126f', alt: '#000000', logo: '', score: '0', rank: null, timeouts: 2, ball: true },
    home: { id: '4', abbr: 'C<b>', record: '10-5', color: 'red;x', alt: '', logo: '', score: '7', rank: 3, timeouts: 3, ball: false } };
  items = []; games = [{ ...NEXT, state: 'in', live }, { ...NEXT, kickoff: inDays(8) }];
  try {
    await open();
    await page.waitForSelector('.gc');
    assert.match(await page.locator('.gc').innerText(), /^BAL\s+5-9-1\s+0\s+6:33 - 1st\s+1st & 10\s+BAL 25\s+Prime Video\s+7\s+3\s*C<b>\s+10-5\s+20\s+50\s+20\s*$/);
    assert.equal(await page.locator('[data-hm="games"] .hm-row').count(), 1);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.gc-s')].map((s) => [!!s.querySelector('.gc-ball'), s.querySelectorAll('.gc-to .on').length])), [[true, 2], [false, 3]]);
    assert.deepEqual(await page.evaluate(() => ['.gc-los', '.gc-fd'].map((q) => document.querySelector(q).style.left)), ['25%', '35%']);
    await page.click('.gc');
    await page.waitForSelector('.m-tvg-frame, .m-tvg-card .m-empty');
    assert.match(await page.evaluate(() => performance.getEntriesByType('resource').map((x) => x.name).find((x) => /\/gd\//.test(x)) || ''), /\/gd\/\?sh=phone/);
  } finally { games = []; await open(); }
});

test('the vacuum has a card until it is back on its dock', { skip }, async () => {
  await open();
  const is = async (state) => { await change('vacuum.robo', { name: 'Robo', state, attrs: {} }); return page.locator('.hm-vac').allInnerTexts(); };
  await change('sensor.robo_current_room', { state: 'Kitchen' });
  await change('sensor.robo_cleaning_time', { state: '12.6' });
  await change('sensor.robo_vacuum_error', { state: 'main_brush_jammed' });
  assert.match((await is('cleaning'))[0], /^Robo\s+Cleaning\s+Kitchen · 12 min\s*$/);
  assert.match((await is('returning'))[0], /Going back to its dock/);
  assert.match((await is('error'))[0], /Needs help\s+Main brush jammed/);
  assert.deepEqual(await is('docked'), []);
  assert.deepEqual(await is('unavailable'), []);
});

test('GET /api/sightings: off to on is a person; anything else (Home Assistant restarting) is not', { skip }, async () => {
  const get = async () => (await (await fetch(`${base}/api/sightings`)).json()).seen;
  const until = async (id, state) => { for (let i = 0; i < 100; i++) { const e = app.model.built.entities[id]; if (e && e.state === state) return; await new Promise((r) => { setTimeout(r, 30); }); } assert.fail(`${id} never became ${state}`); };
  const ids = ['binary_sensor.porch_person', 'binary_sensor.porch_motion'];
  for (const id of ids) { mockHa.addEntity({ entity_id: id, state: 'unavailable', attributes: { friendly_name: 'Porch' } }); await until(id, 'unavailable'); }
  const say = async (id, state) => { mockHa.setState(id, { state }); await until(id, state); };
  await say(ids[0], 'on'); await say(ids[0], 'off');
  await say(ids[1], 'off'); await say(ids[1], 'on');
  assert.deepEqual(await get(), []);
  await say(ids[0], 'on');
  const [s, ...rest] = await get();
  assert.equal(s.id, ids[0]);
  assert.equal(rest.length, 0);
  assert.ok(Date.now() - s.at < 5000);
});

const DECK = [{ kind: 'movie', rk: '201', title: 'Dune: Part Two', sub: '2024', progress: 0.09 }, { kind: 'episode', rk: '301', show: '300', title: 'Show A', sub: 'S1 · E1 · Pilot', progress: 0.5 },
  { kind: 'episode', rk: '401', show: '400', title: 'Show B', sub: 'S2 · E3 · Next Up', progress: 0 }, { kind: 'movie', rk: '501', title: 'Older Movie', sub: '1986', progress: 0.4 }];
const ALL = DECK.map((x) => x.title);
const cont = () => page.locator('[data-hm="cont"] .hm-cw b').allInnerTexts();
const tv = (title) => ({ room: 'living_room', name: 'Living Room', state: 'playing', app: 'Plex', title, sub: '', pos: 60, dur: 600, art: '' });

test('Continue Watching: everything in progress in one row that scrolls, and it stays when something else plays on a TV', { skip }, async () => {
  deck = DECK; tvRooms = [];
  try {
    await open();
    await page.waitForSelector('[data-resume]');
    assert.deepEqual(await cont(), ALL);
    assert.ok(await page.evaluate(() => { const x = document.querySelector('.hm-cws'); return x.scrollWidth > x.clientWidth && document.documentElement.scrollWidth === 390; }), 'the row scrolls, the page does not');
    tvRooms = [tv('Something Else')];
    await open();
    await page.waitForSelector('[data-tv]');
    await page.waitForSelector('[data-resume]');
    assert.deepEqual(await cont(), ALL, 'another TV changes nothing');
    tvRooms = [tv('Show A')];
    await open();
    await page.waitForSelector('[data-resume]');
    assert.deepEqual(await cont(), ALL, 'what is on now is still in it, as in Plex');
  } finally { deck = []; tvRooms = []; }
});

test('Continue watching: a tap asks for the title’s page or the room, then plays from the saved spot; a lost spot is asked about', { skip }, async () => {
  deck = DECK;
  const plays = [];
  let spot = { resume: true, offset: 910743, at: '15:10' };
  await page.route('**/api/luma/rooms', (r) => r.fulfill(json({ rooms: [{ id: 'den', name: 'Den', devices: [] }] })));
  await page.route('**/api/luma/resume/*', (r) => r.fulfill(json(spot)));
  await page.route('**/api/luma/play', (r) => { plays.push(JSON.parse(r.request().postData())); return r.fulfill(json({ ok: true })); });
  const pick = async (rk) => { await open(); await page.click(`[data-resume="${rk}"]`); await page.waitForSelector('[data-pick-tv]'); };
  try {
    await pick('201');
    assert.equal(await page.locator('.ld-portal').count(), 0, 'not the movie page');
    assert.match(await page.locator('.lpb-lbl').innerText(), /Continue Dune: Part Two in/);
    assert.match(await page.locator('[data-lpb-details]').innerText(), /Go to Movie/);
    assert.ok(await page.evaluate(() => document.querySelector('[data-lpb-details]').getBoundingClientRect().bottom <= document.querySelector('.lpb-lbl').getBoundingClientRect().top), 'over the line that leads into the rooms');
    await page.click('[data-pick-tv="den"]');
    await page.waitForSelector('.lpb-ok');
    assert.deepEqual(plays, [{ rk: '201', room: 'den', offset: 910743 }]);
    await pick('301');
    await page.click('[data-pick-tv="den"]');
    await page.waitForSelector('.lpb-ok');
    assert.equal(plays[1].rk, '301', 'the episode, not the show');
    spot = { resume: false, offset: 0, at: '' };
    await pick('201');
    await page.click('[data-pick-tv="den"]');
    await page.waitForSelector('[data-start-at="0"]');
    assert.equal(plays.length, 2, 'never starts over by itself');
    const asked = []; page.on('request', (q) => asked.push(q.url()));
    await pick('301');
    await page.click('[data-lpb-details]');
    await page.waitForSelector('.ld-portal');
    await page.waitForFunction(() => !document.querySelector('.lpb-sheet'));
    assert.ok(asked.some((u) => /\/(show|tv)\/300\b/.test(u)) && !asked.some((u) => /\/show\/301\b/.test(u)), 'the show’s page, not the episode’s');
    assert.equal(plays.length, 2);
  } finally { deck = []; }
});

test('Live TV, Sports and Music are over Continue Watching, and open', { skip }, async () => {
  deck = DECK;
  try {
    await open();
    await page.waitForSelector('[data-resume]');
    assert.deepEqual(await page.locator('.hm-quick button').allInnerTexts(), ['Live TV', 'Sports', 'Music']);
    assert.ok(await page.evaluate(() => document.querySelector('.hm-quick').getBoundingClientRect().bottom <= document.querySelector('.hm-cws').getBoundingClientRect().top));
    await page.click('.hm-quick [data-sub="music"]');
    await page.waitForFunction(() => location.hash === '#media/music');
    assert.equal((await page.locator('.m-page .m-top-title').innerText()).trim(), 'Music');
    for (const sub of ['livetv', 'sports']) {
      await open();
      await page.click(`.hm-quick [data-sub="${sub}"]`);
      await page.waitForSelector('.m-tvg-frame, .m-tvg-card .m-empty');
    }
  } finally { deck = []; await open(); }
});

test('Media: no name and no row of buttons over it, and a large search button', { skip }, async () => {
  await open();
  await page.evaluate(() => window.__shMobile.go('media'));
  await page.waitForSelector('.md-find');
  const got = await page.evaluate(() => { const p = document.querySelector('.m-page'); const b = p.querySelector('.md-find').getBoundingClientRect(); return [p.querySelectorAll('.m-chip').length, p.querySelectorAll('.m-top-title').length, b.width, b.height]; });
  assert.deepEqual(got, [0, 0, 56, 56]);
  await page.click('.md-find');
  await page.waitForSelector('[data-ls-in]');
  await open();
});

test('the TV remote is one tap from Home', { skip }, async () => {
  await open();
  await page.click('.hm-find');
  assert.equal(await page.locator('.hm-rmt').isVisible(), false, 'out of the way of the search');
  await page.click('.hm-find');
  await page.click('.hm-rmt');
  assert.equal(await page.evaluate(() => location.hash), '#smarthome/tvs');
  assert.deepEqual(errors, []);
});
