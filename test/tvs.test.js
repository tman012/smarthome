'use strict';
// TV's (v2.9.105): one card per room, playing first, then paused, then off; every TV's room comes from its name (or its Home Assistant
// area) unless Settings > TV's picked one. No playback or device calls: the mock Plex and Home Assistant only answer reads.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { clean } = require('../lib/settings');
const T = require('../lib/tvs');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, episodeSession } = require('./mock-plex');

const SMART = 'ac6bb0189a1e8331-com-plexapp-android';
const req = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : '';
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString(), json: (() => { try { return JSON.parse(Buffer.concat(c).toString()); } catch { return null; } })() }));
  });
  r.on('error', reject); r.end(data);
});

test('a TV defaults to the room its name says, else its Home Assistant area; the holiday Shields default to no room', () => {
  const d = (id, name, area) => T.defaultRoom({ id, name, area });
  assert.equal(d('plex:a', 'Smart TV'), 'master_bedroom');
  assert.equal(d('media_player.chromecast', 'Master Bedroom TV'), 'master_bedroom');
  assert.equal(d('plex:b', 'SHIELD'), 'family_room');
  assert.equal(d('media_player.shield_2', 'SHIELD 2'), 'family_room');
  assert.equal(d('media_player.family_room_shield', 'Family Room Shield'), 'family_room');
  assert.equal(d('plex:c', 'Living Room TV'), 'living_room');
  assert.equal(d('media_player.office_tv', 'Office TV'), 'office');
  assert.equal(d('plex:d', 'Backyard'), 'backyard');
  assert.equal(d('media_player.christmas_shield', 'Christmas Shield', 'spare_bedroom'), '');
  assert.equal(d('media_player.android_tv_192_168_1_220', 'Android TV', 'spare_bedroom'), '');
  assert.equal(d('media_player.googletv3056', 'googletv3056', ''), '');
  assert.equal(d('media_player.den_tv', 'Den TV', 'den'), 'den');
  assert.equal(d('media_player.spare_tv', 'Spare TV', 'spare_bedroom'), '');
  assert.equal(T.appName('org.videolan.vlc'), 'VLC');
  assert.equal(T.appName('com.unknown.thing'), '');
});

test('Settings wins over the default; "none" leaves a TV out; bad values are dropped on save', () => {
  const t = { id: 'plex:b', def: 'SHIELD' };
  assert.equal(T.roomOf({ tvs: { rooms: {} } }, t), 'family_room');
  assert.equal(T.roomOf({ tvs: { rooms: { 'plex:b': 'office' } } }, t), 'office');
  assert.equal(T.roomOf({ tvs: { rooms: { 'plex:b': 'none' } } }, t), '');
  const s = clean({ tvs: { rooms: { 'plex:ok': 'none', 'media_player.x': 'den', 'media_player.y': 'Bad Room', 'light.z': 'office', 'plex:q': 5 } } });
  assert.deepEqual(s.tvs.rooms, { 'plex:ok': 'none', 'media_player.x': 'den' });
  assert.deepEqual(clean({}).tvs, { names: {}, rooms: {} });
  const ch = T.roomChoices([{ key: 'office', name: 'Office' }]);
  assert.deepEqual(ch.map((r) => r.key), ['office', 'master_bedroom', 'backyard']);
});

test('cards: one per room, playing then paused then off, a room fills what its best TV lacks, no-room TVs are left out', () => {
  const rooms = [{ key: 'family_room', name: 'Family Room' }, { key: 'living_room', name: 'Living Room' }, { key: 'office', name: 'Office' }, { key: 'master_bedroom', name: 'Master Bedroom' }];
  const e = (id, room, state, play, source = 'Home Assistant') => ({ id, room, state, play, source });
  const out = T.cards({
    rooms,
    entries: [
      e('a', 'office', '', null),
      e('b', 'living_room', 'paused', { title: 'Paused Show', sub: 'S01E02  \u00b7  Show', app: 'Plex', pos: 10, dur: 100, art: '' }, 'Plex'),
      e('c', 'family_room', 'unavailable', null),
      e('d', 'family_room', 'playing', { title: 'Big Movie', sub: '', app: '', pos: 50, dur: 200, art: '' }),
      e('f', 'family_room', 'playing', { title: '', sub: '', app: 'YouTube', pos: 0, dur: 0, art: '/api/media/media_player.shield_2?v=abc' }),
      e('g', 'master_bedroom', 'playing', { title: 'Another', sub: '2015', app: 'Plex', pos: 1, dur: 2, art: '' }, 'Plex'),
      e('h', '', 'playing', { title: 'Hidden', sub: '', app: '', pos: 0, dur: 0, art: '' }),
      e('i', 'family_room', '', null),
    ],
  });
  assert.deepEqual(out.map((c) => `${c.room}:${c.state}`), ['family_room:playing', 'master_bedroom:playing', 'living_room:paused', 'office:off']);
  const fam = out[0];
  assert.equal(fam.title, 'Big Movie');
  assert.equal(fam.app, 'YouTube');
  assert.equal(fam.ab, 'yt');
  assert.equal(fam.art, '/api/media/media_player.shield_2?v=abc');
  assert.equal(fam.dur, 200);
  assert.equal(fam.name, 'Family Room');
  assert.equal(out[1].ab, 'px');
  assert.equal(out[3].title, '');
});

async function stack() {
  const plex = await startMockPlex({ sessions: [episodeSession({ User: { title: 'tbosley02' }, thumb: '/library/metadata/5001/thumb/1', Player: { title: 'Smart TV', device: 'Smart TV', platform: 'Android', machineIdentifier: SMART, state: 'playing' }, parentIndex: 1, index: 11 })] });
  const fx = withLiveShape(makeStateFixtures());
  const st = (entity_id, state, attributes) => fx.entities.push({ entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' }) && fx.states.push({ entity_id, state, attributes, last_changed: '2026-11-20T23:54:00+00:00', last_updated: '2026-11-20T23:54:00+00:00', context: { id: entity_id } });
  st('media_player.test_office_tv', 'paused', { friendly_name: 'Office Test TV', device_class: 'tv', media_title: 'Paused Thing', app_name: 'com.google.android.youtube.tv', media_duration: 600, media_position: 60, media_position_updated_at: new Date().toISOString() });
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const quiet = { log() {}, warn() {}, error() {} };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tvs-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  for (let i = 0; i < 100; i += 1) {
    const ents = (await req(port, 'GET', '/api/state')).json;
    if (ents && ents.entities && ents.entities['media_player.test_office_tv']) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { plex, port, async close() { await app.close(); await mock.close(); await plex.close(); } };
}

test('/api/tvs: the rooms with their TV, what is playing, in order; the Settings room picker moves a TV', async () => {
  const s = await stack();
  try {
    let r = await req(s.port, 'GET', '/api/tvs');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    const by = Object.fromEntries(r.json.rooms.map((c) => [c.room, c]));
    for (const k of ['family_room', 'living_room', 'master_bedroom', 'office']) assert.ok(by[k], k);
    assert.ok(!r.json.rooms.some((c) => c.room === 'spare_bedroom'));
    assert.equal(r.json.playing, 2);
    const states = r.json.rooms.map((c) => c.state);
    assert.deepEqual(states, [...states].sort((a, b) => ({ playing: 0, paused: 1, off: 2 }[a] - { playing: 0, paused: 1, off: 2 }[b])), 'playing, then paused, then off');
    assert.equal(by.master_bedroom.title, 'The Grim Barbarity of Optics and Design');
    assert.equal(by.master_bedroom.sub, 'S01E11  \u00b7  Severance');
    assert.equal(by.master_bedroom.app, 'Plex');
    assert.match(by.master_bedroom.art, /^\/api\/luma\/img\/plex\?/);
    assert.equal(by.family_room.state, 'playing');
    assert.ok(by.family_room.title, 'the Family Room shows its title');
    assert.equal(by.office.state, 'paused');
    assert.equal(by.office.app, 'YouTube');
    assert.equal(by.office.title, 'Paused Thing');
    assert.equal(by.office.dur, 600);
    assert.equal(by.living_room.state, 'off');
    assert.ok(!/token/i.test(r.text), 'no token in the payload');
    // Settings lists each TV with its room; the holiday Shield and the unplaced Google TV are not shown
    r = await req(s.port, 'GET', '/api/settings');
    const tvs = r.json.catalog.tvs;
    assert.equal(tvs.find((t) => t.id === `plex:${SMART}`).room, 'master_bedroom');
    assert.equal(tvs.find((t) => t.id === 'media_player.christmas_shield').room, 'none');
    assert.ok(r.json.catalog.tvRooms.some((x) => x.key === 'backyard') && r.json.catalog.tvRooms.some((x) => x.key === 'master_bedroom'));
    // move the Office TV to the Living Room 
    const next = { ...r.json.settings, tvs: { ...r.json.settings.tvs, rooms: { 'media_player.test_office_tv': 'living_room' } } };
    r = await req(s.port, 'POST', '/api/settings', next);
    assert.equal(r.status, 200);
    r = await req(s.port, 'GET', '/api/tvs');
    const by2 = Object.fromEntries(r.json.rooms.map((c) => [c.room, c]));
    assert.notEqual(by2.office && by2.office.state, 'paused');
    assert.equal(by2.living_room.state, 'paused');
    // an older page that sends names but not rooms keeps the rooms
    const cur = (await req(s.port, 'GET', '/api/settings')).json.settings;
    r = await req(s.port, 'POST', '/api/settings', { ...cur, tvs: { names: { 'media_player.test_office_tv': 'Den' } } });
    assert.equal(r.json.settings.tvs.rooms['media_player.test_office_tv'], 'living_room');
  } finally { await s.close(); }
});

test('names saved before v2.9.105 (no rooms) load intact, and a save keeps names and rooms together', () => {
  const old = clean({ tvs: { names: { 'plex:ab': 'Master Bedroom', 'media_player.x': 'Den' } } });
  assert.deepEqual(old.tvs, { names: { 'plex:ab': 'Master Bedroom', 'media_player.x': 'Den' }, rooms: {} });
  const both = clean({ tvs: { names: old.tvs.names, rooms: { 'plex:ab': 'master_bedroom', 'media_player.x': 'none' } } });
  assert.equal(both.tvs.names['plex:ab'], 'Master Bedroom');
  assert.equal(both.tvs.rooms['media_player.x'], 'none');
});

test('/api/tvs: a title another app plays takes its library picture; a title not in the library keeps the TV frame', async () => {
  const { createPlexLib } = require('../lib/plex-lib');
  const plexSrv = await startMockPlex({ sessions: [] });
  const real = createPlexLib({ url: plexSrv.url, token: plexSrv.token });
  const plex = { ...real, titleArt: async (t) => (t === 'Snowpiercer' ? { kind: 'movie', title: 'Snowpiercer', year: '2013', art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fart%2F2&w=780' } : null) };
  const fx = withLiveShape(makeStateFixtures());
  const add = (entity_id, state, attributes) => fx.entities.push({ entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' }) && fx.states.push({ entity_id, state, attributes, last_changed: '2026-11-20T23:54:00+00:00', last_updated: '2026-11-20T23:54:00+00:00', context: { id: entity_id } });
  add('media_player.nostalgia_test_tv', 'playing', { friendly_name: 'Office Nostalgia TV', device_class: 'tv', media_title: 'Snowpiercer', media_artist: 'Ch 1098', app_name: 'NostalgiaTV' });
  add('media_player.other_test_tv', 'playing', { friendly_name: 'Living Room Other TV', device_class: 'tv', media_title: 'Not In Library', app_name: 'NostalgiaTV' });
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const quiet = { log() {}, warn() {}, error() {} };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tvs-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plex, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    for (let i = 0; i < 100; i += 1) {
      const ents = (await req(port, 'GET', '/api/state')).json;
      if (ents && ents.entities && ents.entities['media_player.nostalgia_test_tv'] && ents.entities['media_player.other_test_tv']) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const r = await req(port, 'GET', '/api/tvs');
    const by = Object.fromEntries(r.json.rooms.map((c) => [c.room, c]));
    assert.equal(by.office.title, 'Snowpiercer');
    assert.match(by.office.art, /^\/api\/luma\/img\/plex\?/);
    assert.match(by.office.sub, /^2013/);
    assert.match(by.office.sub, /Ch 1098/);
    assert.notEqual(by.living_room.art && by.living_room.art.slice(0, 20), '/api/luma/img/plex?');
  } finally { await app.close(); await mock.close(); await plexSrv.close(); }
});
