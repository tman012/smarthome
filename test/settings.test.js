'use strict';
// v2.9.17: panel settings persist in the data volume, are served at /api/settings, and default
// to the same behavior the panel already had until someone edits them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSettings, clean, defaults, roomCatalog } = require('../lib/settings');
const { startStack, request, sse, PIN, REMOTE_HOST } = require('./helpers');

const lan = { Host: '127.0.0.1:1' };

test('defaults match current panel behavior and clean clamps values', () => {
  const d = defaults();
  assert.deepEqual(d.home.cards.map((c) => [c.id, c.on]), [['temp', true], ['hourly', true], ['daily', true], ['avail', true], ['game1', true], ['game2', true]]);
  assert.deepEqual(d.home.games, { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } });
  assert.equal(d.home.interval, 12);
  assert.deepEqual(d.idle, { timeout: 60, music: true, liveGames: true, movieFull: true, musicFull: true, homeRoom: '' });
  assert.equal(d.weather.entity, '');
  assert.deepEqual(d.media.rows, { released: true, movies: true, shows: true });
  assert.deepEqual(d.rooms, { order: [], hidden: [], entities: {}, names: {}, seeded: false, v3: false, config: {} });
  assert.deepEqual(d.cameras, { order: [], hidden: [], seeded: false });
  assert.deepEqual(d.climate, { main: { id: '', name: '' }, second: { id: '', name: '' } });
  assert.deepEqual(d.playTo, { order: [], hidden: [] });
  assert.equal(d.buttons.dryRun, false);
  assert.equal(d.buttons.items[0].id, 'blues');
  assert.equal(d.buttons.items[0].room, 'Living Room');
  assert.equal(d.buttons.items[0].show, "Blue's Clues & You!");
  assert.equal(clean({}).buttons.items[0].id, 'blues');
  assert.deepEqual(clean({ buttons: { items: [] } }).buttons.items, []);
  const kept = clean({ buttons: { items: [{ id: 'blues', deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3', room: 'Family Room', show: 'Bluey (2018)' }] } });
  assert.equal(kept.buttons.items[0].room, 'Family Room');
  assert.equal(kept.buttons.items[0].show, 'Bluey (2018)');
  assert.equal(d.buttons.items[0].cooldownSeconds, 1800, 'the default cooldown is 30 minutes');
  assert.equal(kept.buttons.items[0].cooldownSeconds, 1800);
  assert.equal(clean({ buttons: { items: [{ id: 'blues', deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3', cooldownSeconds: 120 }] } }).buttons.items[0].cooldownSeconds, 120);
  assert.equal(clean({ buttons: { items: [{ id: 'blues', deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3', cooldownSeconds: 0 }] } }).buttons.items[0].cooldownSeconds, 0);
  assert.equal(clean({ buttons: { items: [{ id: 'blues', deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3', cooldownSeconds: 999999 }] } }).buttons.items[0].cooldownSeconds, 86400);
  assert.equal(clean({ buttons: { items: [{ id: 'blues', deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3', cooldownSeconds: -5 }] } }).buttons.items[0].cooldownSeconds, 1800);
  const c = clean({
    home: { interval: 1, cards: [{ id: 'daily', on: false }, { id: 'temp' }, { id: 'nope' }] },
    idle: { timeout: 9999, music: false },
    weather: { entity: 'light.kitchen' },
    rooms: { hidden: ['Kitchen', 'office'], order: ['office'], entities: { office: { hidden: ['switch.x', 'bogus'], order: ['light.a'] } } },
  });
  assert.equal(c.home.interval, 3);
  assert.deepEqual(c.home.cards.map((x) => x.id), ['daily', 'temp', 'hourly', 'avail', 'game1', 'game2']);
  assert.deepEqual(c.home.games, { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } });
  assert.equal(c.home.cards.find((x) => x.id === 'daily').on, false);
  assert.equal(c.idle.timeout, 600);
  assert.equal(c.idle.music, false);
  assert.equal(c.idle.liveGames, true);
  assert.equal(clean({ idle: { liveGames: false } }).idle.liveGames, false);
  assert.equal(clean({ idle: { timeout: 60 } }).idle.liveGames, true);
  // v2.9.229: the two full-screen Now Playing switches are house settings (on unless turned off)
  assert.equal(clean({ idle: { movieFull: false } }).idle.movieFull, false);
  assert.equal(clean({ idle: { timeout: 60 } }).idle.movieFull, true);
  assert.equal(clean({ idle: { musicFull: false } }).idle.musicFull, false);
  assert.equal(c.weather.entity, '');
  assert.deepEqual(c.rooms.hidden, ['office']);
  assert.deepEqual(c.rooms.entities.office.hidden, ['switch.x']);
  assert.deepEqual(c.rooms.entities.office.order, ['light.a']);
  const g = clean({ home: { games: { game1: { league: 'mlb', team: 'nope' }, game2: { league: 'cfb', team: '213' }, game3: { league: 'nfl', team: '1' } } } });
  assert.deepEqual(g.home.games, { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '213' } });
});

test('theme selector defaults to light blue and clean clamps Theme values', () => {
  const d = defaults();
  assert.deepEqual(d.theme, { selector: { color: '#8EC4F0', fill: 28, outline: true, glow: false } });
  assert.deepEqual(clean({}).theme, d.theme);
  assert.deepEqual(clean({ idle: { timeout: 45 } }).theme, d.theme, 'a settings file with no theme keeps the default');
  const ok = clean({ theme: { selector: { color: '#f6d78b', fill: 40, outline: false, glow: true } } });
  assert.deepEqual(ok.theme.selector, { color: '#F6D78B', fill: 40, outline: false, glow: true });
  const bad = clean({ theme: { selector: { color: 'blue', fill: 999, outline: 'no', glow: 'yes' } } });
  assert.equal(bad.theme.selector.color, '#8EC4F0');
  assert.equal(bad.theme.selector.fill, 100);
  assert.equal(bad.theme.selector.outline, true);
  assert.equal(bad.theme.selector.glow, false);
  assert.equal(clean({ theme: { selector: { color: '#00ff00', fill: -10 } } }).theme.selector.fill, 0);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-theme-'));
  const store = createSettings({ dataDir, log: { log() {}, warn() {} } });
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);
  store.get();
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false, 'reading defaults does not write settings.json');
  store.save({ theme: { selector: { color: '#5BA3E0', fill: 50, outline: true, glow: true } } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).theme.selector.color, '#5BA3E0');
  store.save({ theme: { selector: { color: '#8EC4F0', fill: 28, outline: true, glow: false } } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json.bak'), 'utf8')).theme.selector.color, '#5BA3E0', 'the next write keeps a backup of the previous settings');
});


test('settings are not written until the first save, then a backup is kept', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-set-'));
  const s = createSettings({ dataDir, log: { log() {}, warn() {} } });
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);
  const first = s.get();
  assert.equal(first.idle.timeout, 60);
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);
  const saved = s.save({ idle: { timeout: 45, music: true } });
  assert.equal(saved.idle.timeout, 45);
  const file = path.join(dataDir, 'settings.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).idle.timeout, 45);
  s.save({ idle: { timeout: 30 } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json.bak'), 'utf8')).idle.timeout, 45);
  assert.equal(s.get().idle.timeout, 30);
  const again = createSettings({ dataDir, log: { log() {}, warn() {} } });
  assert.equal(again.get().idle.timeout, 30);
});

test('GET /api/settings returns defaults and POST saves, is same-origin only, and broadcasts', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-set-'));
  // Seeding from Home Assistant (v2.9.83, test/ha-driven.test.js) is a save of its own; this test is about saves from the page.
  const s = await startStack({ dataDir, pin: '', appOptions: { seedSettings: false } });
  try {
    const get = await s.req({ path: '/api/settings' });
    assert.equal(get.status, 200);
    assert.equal(get.json.ok, true);
    assert.equal(get.json.settings.home.interval, 12);
    assert.ok(Array.isArray(get.json.catalog.rooms));
    assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), false);

    const stream = sse(s.port, { until: (ev) => ev.some((e) => e.event === 'settings'), timeoutMs: 3000 });
    const cross = await s.req({
      method: 'POST', path: '/api/settings',
      headers: { Origin: 'https://evil.example', Host: `127.0.0.1:${s.port}` },
      body: { idle: { timeout: 20 } },
    });
    assert.equal(cross.status, 403);

    const post = await s.req({
      method: 'POST', path: '/api/settings',
      headers: { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` },
      body: { idle: { timeout: 20, music: false }, home: { interval: 8, cards: [{ id: 'hourly', on: false }] } },
    });
    assert.equal(post.status, 200);
    assert.equal(post.json.settings.idle.timeout, 20);
    assert.equal(post.json.settings.idle.music, false);
    assert.equal(post.json.settings.home.interval, 8);
    assert.equal(post.json.settings.home.cards.find((c) => c.id === 'hourly').on, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).idle.timeout, 20);

    const evs = await stream;
    const set = evs.events.find((e) => e.event === 'settings');
    assert.ok(set);
    assert.equal(set.data.settings.idle.timeout, 20);

    const snap = await s.req({ path: '/api/state' });
    assert.equal(snap.json.settings.idle.timeout, 20);
    assert.ok(!snap.text.includes(s.token));
    assert.ok(!get.text.includes(s.token));
  } finally { await s.close(); }
});

test('remote /api/settings requires a PIN session; /settings serves the desktop page', async () => {
  const s = await startStack();
  try {
    const host = { Host: REMOTE_HOST };
    const denied = await s.req({ path: '/api/settings', headers: host });
    assert.equal(denied.status, 401);
    const page = await s.req({ path: '/settings', headers: host });
    assert.equal(page.status, 302);
    assert.match(page.headers.location, /\/pin\.html\?next=%2Fsettings$/);

    const login = await s.req({
      method: 'POST', path: '/api/pin/login',
      headers: { ...host, Origin: `https://${REMOTE_HOST}` },
      body: { pin: PIN },
    });
    assert.equal(login.status, 200);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const ok = await s.req({ path: '/api/settings', headers: { ...host, Cookie: cookie } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);

    const html = await s.req({ path: '/settings' });
    assert.equal(html.status, 200);
    assert.match(html.headers['content-type'], /text\/html/);
    assert.match(html.text, /Settings · SmartHome/);
    assert.match(html.text, /<script type="module" src="\/js\/settings\.js">/);
    const html2 = await s.req({ path: '/settings.html' });
    assert.equal(html2.status, 200);
  } finally { await s.close(); }
});

test('a hidden room and a hidden light show up in the catalog and room choices', async () => {
  const { pathToFileURL } = require('url');
  const R = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'rooms.js')).href);
  const { loadRooms } = require('../lib/rooms');
  const { buildModel } = require('../lib/model');
  const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
  const built = buildModel(withLiveShape(makeStateFixtures()));
  const settings = defaults();
  settings.rooms.hidden = ['office'];
  settings.rooms.entities.kitchen = { hidden: ['light.kitchen_table_light'], order: ['light.kitchen_island_lights', 'fan.kitchen_table'] };
  const list = R.roomChoices({ groups: built.groups, entities: built.entities, rooms: loadRooms(), settings });
  assert.ok(!list.some((r) => r.key === 'office'));
  const k = list.find((r) => r.key === 'kitchen');
  assert.ok(k);
  assert.deepEqual(k.switches.map((s) => s.entity), ['light.kitchen_island_lights', 'fan.kitchen_table']);
  const cat = roomCatalog({ groups: built.groups, entities: built.entities, rooms: loadRooms(), settings });
  const ck = cat.find((r) => r.key === 'kitchen');
  assert.equal(ck.entities.find((e) => e.id === 'light.kitchen_table_light').on, false);
  assert.equal(ck.entities.find((e) => e.id === 'light.kitchen_island_lights').on, true);
  const co = cat.find((r) => r.key === 'office');
  assert.ok(co, 'the catalog still lists a hidden room so it can be turned back on');
  assert.equal(co.hidden, true);
  assert.ok(co.entities.length, 'per-light settings for a hidden room are kept');
});
