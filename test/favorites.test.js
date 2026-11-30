'use strict';
// v2.9.122: Favorites (TV shows saved in Settings, shown as Plex posters behind a Favorites pill in Video Home) and the
// Buttons settings for the Blues button. Party Mode shuffles a whole show through the same luma.shuffle the Blues button
// uses. Fake Plex and fake Luma only; nothing real is contacted or played.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { clean, defaults, createSettings } = require('../lib/settings');
const { createPlexLib } = require('../lib/plex-lib');
const { createLuma } = require('../lib/luma');
const { createButtons } = require('../lib/buttons');
const { startStack } = require('./helpers');

const lan = { Host: '127.0.0.1:1' };
const BLUES_DEVICE = '58b3aa6c36f39b54baf9e9a4b9054ce3';

test('favorites default empty, keep Plex rating keys and titles, drop junk and duplicates, and cap at 60', () => {
  assert.deepEqual(defaults().favorites, { items: [] });
  assert.deepEqual(clean({}).favorites, { items: [] });
  const c = clean({ favorites: { items: [
    { rk: '123', title: "  Blue's   Clues & You! " }, { rk: 123, title: 'dup' }, { rk: 'abc', title: 'x' }, { rk: '9', title: '' },
    { rk: '77', title: 'Bluey<script>' }, null, 'nope', { rk: '1234567890', title: 'too long' },
  ] } });
  assert.deepEqual(c.favorites.items, [{ rk: '123', title: "Blue's Clues & You!" }, { rk: '77', title: 'Blueyscript' }]);
  const many = clean({ favorites: { items: Array.from({ length: 80 }, (_, i) => ({ rk: String(i + 1), title: `S${i}` })) } });
  assert.equal(many.favorites.items.length, 60);
  // The Blues button is untouched by the new key.
  assert.equal(c.buttons.items[0].room, 'Living Room');
  assert.equal(c.buttons.items[0].show, "Blue's Clues & You!");
  assert.equal(c.buttons.items[0].cooldownSeconds, 1800, 'the default cooldown is 30 minutes');
  const withB = (it) => clean({ buttons: { items: [{ ...c.buttons.items[0], cooldownSeconds: undefined, ...it }] } }).buttons.items[0].cooldownSeconds;
  assert.equal(withB({ cooldownSeconds: 300 }), 300, 'a saved value in seconds is kept');
  assert.equal(withB({ cooldownMinutes: 45 }), 2700, 'minutes are accepted');
  assert.equal(withB({ cooldownSeconds: 0 }), 0, 'zero turns the cooldown off');
  assert.equal(withB({ cooldownSeconds: -1 }), 1800);
  assert.equal(withB({ cooldownSeconds: '' }), 1800);
  assert.equal(withB({ cooldownSeconds: 999999 }), 86400);
});

test('the Buttons section edits keep the device binding and add the picked rating key', () => {
  const cur = defaults();
  const b = { ...cur.buttons.items[0], room: 'Family Room', show: 'Bluey', rk: '4242', cooldownSeconds: 120 };
  const c = clean({ ...cur, buttons: { ...cur.buttons, items: [b] } });
  const it = c.buttons.items[0];
  assert.equal(it.deviceId, BLUES_DEVICE);
  assert.equal(it.deviceIeee, 'a4:c1:38:91:9c:0d:44:e0');
  assert.equal(it.room, 'Family Room');
  assert.equal(it.show, 'Bluey');
  assert.equal(it.rk, '4242');
  assert.equal(it.cooldownSeconds, 120);
  assert.equal(it.action, 'shuffle_random_season');
});

function plexServer() {
  const meta = {
    501: { ratingKey: '501', type: 'show', title: "Blue's Clues & You!", year: 2019, thumb: '/library/metadata/501/thumb/9' },
    502: { ratingKey: '502', type: 'show', title: 'Bluey', year: 2018, thumb: '/library/metadata/502/thumb/3' },
  };
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.headers['x-plex-token'] !== 'tok-test') { res.writeHead(401); res.end(); return; }
    const m = req.url.match(/^\/library\/metadata\/(\d+)(\?|$)/);
    if (m && meta[m[1]]) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ MediaContainer: { Metadata: [meta[m[1]]] } })); return; }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((c) => srv.close(c)) })));
}

test('plex.card reads one title from Plex metadata as a poster card, with no token in the poster URL', async () => {
  const px = await plexServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-fav-plex-'));
  const plex = createPlexLib({ url: px.url, token: 'tok-test', cacheDir: dir, log: { log() {}, warn() {} } });
  try {
    const c = await plex.card('501');
    assert.deepEqual(c && { kind: c.kind, rk: c.rk, title: c.title, sub: c.sub }, { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019' });
    assert.equal(c.poster, `/api/luma/img/plex?url=${encodeURIComponent('/library/metadata/501/thumb/9')}&w=342`);
    assert.ok(!/tok-test/.test(JSON.stringify(c)));
    assert.equal(await plex.card('999'), null);
    assert.ok(px.seen.every((u) => !/children/.test(u)), 'a card never reads seasons');
  } finally { plex.close && plex.close(); await px.close(); }
});

function fakePlex() {
  const cards = { 501: { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019', poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F501%2Fthumb%2F9&w=342' } };
  return {
    configured: true,
    async warm() {},
    calls: [],
    async card(rk) { this.calls.push(['card', rk]); if (rk === '666') throw new Error('down'); return cards[rk] || null; },
    async search(q) {
      this.calls.push(['search', q]);
      return { results: [
        { kind: 'movie', rk: '11', title: 'Blue Movie', sub: '2001', poster: '' },
        { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019', poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F501%2Fthumb%2F9&w=342' },
        { kind: 'show', rk: '502', title: 'Bluey', sub: '2018', poster: '' },
        { kind: 'show', rk: '502', title: 'Bluey', sub: '2018', poster: '' },
      ] };
    },
  };
}

test('GET /api/favorites returns the saved shows as Plex poster cards, in order, with the saved title when Plex fails', async () => {
  const plex = fakePlex();
  const s = await startStack({ pin: '', appOptions: { mock: true, plex } });
  try {
    let r = await s.req({ path: '/api/favorites' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items, []);
    const cur = (await s.req({ path: '/api/settings' })).json.settings;
    r = await s.req({ path: '/api/settings', method: 'POST', headers: lan, body: { ...cur, favorites: { items: [{ rk: '666', title: 'Down Show' }, { rk: '501', title: 'Old Title' }] } } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.settings.favorites.items.map((x) => x.rk), ['666', '501']);
    r = await s.req({ path: '/api/favorites' });
    assert.deepEqual(r.json.items, [
      { kind: 'show', rk: '666', title: 'Down Show', sub: '', poster: '' },
      { kind: 'show', rk: '501', title: "Blue's Clues & You!", sub: '2019', poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F501%2Fthumb%2F9&w=342' },
    ]);
    // a page that does not send favorites keeps them
    const { favorites, ...rest } = r.json && (await s.req({ path: '/api/settings' })).json.settings;
    assert.equal(favorites.items.length, 2);
    r = await s.req({ path: '/api/settings', method: 'POST', headers: lan, body: rest });
    assert.equal(r.json.settings.favorites.items.length, 2);
  } finally { await s.close(); }
});

test('GET /api/favorites/search lists only Plex TV shows, once each', async () => {
  const plex = fakePlex();
  const s = await startStack({ pin: '', appOptions: { mock: true, plex } });
  try {
    let r = await s.req({ path: '/api/favorites/search?q=blue' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items.map((x) => [x.rk, x.title, x.sub]), [['501', "Blue's Clues & You!", '2019'], ['502', 'Bluey', '2018']]);
    r = await s.req({ path: '/api/favorites/search?q=' });
    assert.deepEqual(r.json.items, []);
    r = await s.req({ path: `/api/favorites/search?q=${'x'.repeat(101)}` });
    assert.equal(r.status, 400);
  } finally { await s.close(); }
});

test('POST /api/favorites adds one show (no duplicates), removes one, keeps every other setting, and rejects bad input', async () => {
  const s = await startStack({ pin: '', appOptions: { mock: true, plex: fakePlex() } });
  try {
    const cur = (await s.req({ path: '/api/settings' })).json.settings;
    let r = await s.req({ path: '/api/settings', method: 'POST', headers: lan, body: { ...cur, favorites: { items: [{ rk: '501', title: "Blue's Clues & You!" }] } } });
    const before = r.json.settings;
    r = await s.req({ path: '/api/favorites', method: 'POST', headers: lan, body: { op: 'add', rk: '502', title: 'Bluey' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items, [{ rk: '501', title: "Blue's Clues & You!" }, { rk: '502', title: 'Bluey' }]);
    r = await s.req({ path: '/api/favorites', method: 'POST', headers: lan, body: { op: 'add', rk: '502', title: 'Bluey again' } });
    assert.deepEqual(r.json.items.map((x) => x.rk), ['501', '502'], 'adding twice keeps one');
    let st = (await s.req({ path: '/api/settings' })).json.settings;
    assert.deepEqual(st.favorites.items.map((x) => [x.rk, x.title]), [['501', "Blue's Clues & You!"], ['502', 'Bluey']]);
    const { favorites: _a, ...restBefore } = before; const { favorites: _b, ...restNow } = st;
    assert.deepEqual(restNow, restBefore, 'nothing else changes');
    r = await s.req({ path: '/api/favorites', method: 'POST', headers: lan, body: { op: 'remove', rk: '501' } });
    assert.deepEqual(r.json.items, [{ rk: '502', title: 'Bluey' }]);
    r = await s.req({ path: '/api/favorites', method: 'POST', headers: lan, body: { op: 'remove', rk: '501' } });
    assert.deepEqual(r.json.items.map((x) => x.rk), ['502'], 'removing a missing one is a no-op');
    for (const body of [{ op: 'add', rk: 'abc', title: 'x' }, { op: 'add', rk: '9' }, { op: 'drop', rk: '9', title: 'x' }, { op: 'add', rk: '1234567890', title: 'x' }]) {
      r = await s.req({ path: '/api/favorites', method: 'POST', headers: lan, body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    r = await s.req({ path: '/api/favorites', method: 'POST', headers: { ...lan, Origin: 'http://evil.example' }, body: { op: 'add', rk: '9', title: 'x' } });
    assert.equal(r.status, 403);
    st = (await s.req({ path: '/api/settings' })).json.settings;
    assert.deepEqual(st.favorites.items.map((x) => x.rk), ['502']);
  } finally { await s.close(); }
});

test('remote /api/favorites and its search need a PIN session', async () => {
  const s = await startStack({ appOptions: { mock: true, plex: fakePlex() } });
  try {
    const { REMOTE_HOST } = require('./helpers');
    for (const p of ['/api/favorites', '/api/favorites/search?q=blue']) {
      const r = await s.req({ path: p, headers: { Host: REMOTE_HOST } });
      assert.equal(r.status, 401, p);
    }
    const w = await s.req({ path: '/api/favorites', method: 'POST', headers: { Host: REMOTE_HOST }, body: { op: 'add', rk: '9', title: 'x' } });
    assert.equal(w.status, 401, 'adding needs a PIN session too');
  } finally { await s.close(); }
});

// Fake Luma for the play path: records every POST; the play queue answers with an id.
function fakeLuma() {
  const posts = [];
  const rooms = { rooms: [
    { id: 'lr', name: 'Living Room', devices: [{ id: 'dev-lr', host: '10.0.0.21', services: [{ id: 'svc-lr', type: 'plex' }] }] },
    { id: 'fam', name: 'Family Room', devices: [{ id: 'dev-fam', host: '10.0.0.22', services: [{ id: 'svc-fam', type: 'plex' }] }] },
  ] };
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url);
    if ((o.method || 'GET') === 'POST') {
      const body = JSON.parse(o.body || '{}');
      posts.push({ path: u.pathname, body });
      if (u.pathname === '/api/plex/playqueue') return new Response(JSON.stringify({ success: true, play_queue_id: 4711 }), { status: 200 });
      return new Response('{"success":true}', { status: 200 });
    }
    if (u.pathname === '/api/settings/rooms') return new Response(JSON.stringify(rooms), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  return { posts, luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) };
}

test('Party Mode: POST /api/luma/shuffle with a show and a room is the Blues button path, on the whole show', async () => {
  const f = fakeLuma();
  const s = await startStack({ pin: '', appOptions: { mock: true, luma: f.luma, plex: fakePlex() } });
  try {
    const r = await s.req({ path: '/api/luma/shuffle', method: 'POST', headers: lan, body: { rk: '501', room: 'fam' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, room: 'Family Room' });
    assert.deepEqual(f.posts, [
      { path: '/api/plex/playqueue', body: { rating_key: 501, shuffle: true } },
      { path: '/api/player/play', body: { rating_key: 501, client_ip: '10.0.0.22', room_id: 'fam', resume_offset: 0, play_queue_id: 4711, device_id: 'dev-fam', service_id: 'svc-fam' } },
    ]);
  } finally { await s.close(); }
});

test('Party Mode and the Blues button send the same Luma calls for the same rating key and room', async () => {
  const a = fakeLuma();
  await a.luma.shuffle({ rk: '777', room: 'lr' });
  const b = fakeLuma();
  const settings = { get: () => ({ buttons: { dryRun: false, items: [{ id: 'blues', name: 'Blues', deviceId: BLUES_DEVICE, press: 'short', room: 'Living Room', show: 'X', rk: '501', cooldownSeconds: 300, enabled: true }] } }) };
  const plex = { async show() { return { rk: '501', title: 'X', seasons: [{ n: 1, rk: '777', count: 5 }] }; } };
  const btn = createButtons({ settings, luma: b.luma, plex, log: { log() {}, warn() {} }, random: () => 0 });
  const res = await btn.run(settings.get().buttons.items[0]);
  assert.equal(res.ok, true);
  assert.deepEqual(a.posts, b.posts);
});

test('Buttons settings changes apply on the next press without a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-fav-btn-'));
  const settings = createSettings({ dataDir: dir, log: { log() {}, warn() {} } });
  const f = fakeLuma();
  const shows = { 501: { rk: '501', title: "Blue's Clues & You!", seasons: [{ n: 1, rk: '601', count: 4 }] }, 502: { rk: '502', title: 'Bluey', seasons: [{ n: 1, rk: '701', count: 4 }] } };
  const plex = {
    async show(rk) { return shows[rk] || null; },
    async search() { return { results: [{ kind: 'show', rk: '501', title: "Blue's Clues & You!" }] }; },
  };
  let now = 1e6;
  const btn = createButtons({ settings, luma: f.luma, plex, log: { log() {}, warn() {} }, random: () => 0, now: () => now, debounceMs: 0 });
  const press = { event_type: 'zha_event', data: { device_id: BLUES_DEVICE, command: 'remote_button_short_press' } };
  await btn.handleEvent(press);
  assert.deepEqual(f.posts.map((p) => [p.path, p.body.rating_key, p.body.room_id]), [['/api/plex/playqueue', 601, undefined], ['/api/player/play', 601, 'lr']]);
  // Settings: Family Room, Bluey, 10 second cooldown.
  const cur = settings.get();
  settings.save({ ...cur, buttons: { ...cur.buttons, items: [{ ...cur.buttons.items[0], room: 'Family Room', show: 'Bluey', rk: '502', cooldownSeconds: 10 }] } });
  f.posts.length = 0;
  now += 11e3; // past the new 10 second cooldown (the default is 30 minutes)
  await btn.handleEvent(press);
  assert.deepEqual(f.posts.map((p) => [p.path, p.body.rating_key, p.body.room_id]), [['/api/plex/playqueue', 701, undefined], ['/api/player/play', 701, 'fam']]);
});
