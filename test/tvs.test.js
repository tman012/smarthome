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
  // the Foyer SHIELD (the holiday projector's): Cast, ADB capture and Android TV Remote entries are one TV in the Foyer
  assert.equal(d('media_player.christmas_shield', 'Christmas Shield', 'spare_bedroom'), 'foyer');
  assert.equal(d('media_player.android_tv_192_168_1_220', 'Android TV', 'spare_bedroom'), 'foyer');
  assert.equal(d('media_player.shield', 'SHIELD'), 'foyer');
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
  const e = (id, room, state, play, source = 'Home Assistant') => ({ id, room, state, play, source, dev: id === 'd' || id === 'f' ? 'one-device' : '' });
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
    assert.equal(r.json.playing, 3, 'the Foyer SHIELD (the holiday projector\u2019s) is on its card now');
    const states = r.json.rooms.map((c) => c.state);
    assert.deepEqual(states, [...states].sort((a, b) => ({ playing: 0, paused: 1, off: 2 }[a] - { playing: 0, paused: 1, off: 2 }[b])), 'playing, then paused, then off');
    assert.equal(by.master_bedroom.title, 'Severance', 'an episode reads as its show');
    assert.equal(by.master_bedroom.sub, 'S1 E11 \u00b7 The Grim Barbarity of Optics and Design');
    assert.equal(by.master_bedroom.app, 'Plex');
    assert.match(by.master_bedroom.media, /^show:\d+$/, 'an episode opens its show');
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
    assert.equal(tvs.find((t) => t.id === 'media_player.christmas_shield').room, 'foyer');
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
  const plex = { ...real, titleArt: async (t) => (t === 'Snowpiercer' ? { kind: 'movie', rk: '77', title: 'Snowpiercer', year: '2013', art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fart%2F2&w=780' } : null) };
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
    assert.equal(by.office.media, 'movie:77', 'its page in the library');
    assert.equal(by.living_room.media, undefined);
    assert.match(by.office.art, /^\/api\/luma\/img\/plex\?/);
    assert.match(by.office.sub, /^2013/);
    assert.match(by.office.sub, /Ch 1098/);
    assert.notEqual(by.living_room.art && by.living_room.art.slice(0, 20), '/api/luma/img/plex?');
  } finally { await app.close(); await mock.close(); await plexSrv.close(); }
});

test('cards: a picture or a title is only taken from the same physical device, never from another entity that shares the room', () => {
  const rooms = [{ key: 'family_room', name: 'Family Room' }, { key: 'foyer', name: 'Foyer' }];
  const play = (o) => ({ title: '', sub: '', app: '', pos: 0, dur: 0, art: '', scr: false, ...o });
  const out = T.cards({
    rooms,
    entries: [
      // two different devices in one room: the Cast player with a file name and no picture, and a screen capture of another SHIELD
      { id: 'media_player.shield', room: 'foyer', state: 'playing', source: 'Home Assistant', dev: 'cast-dev', play: play({ title: 'SV_SpecialDelivery_Win_Standard_H', sub: 'Unknown Album', app: 'VLC' }) },
      { id: 'media_player.android_tv_other', room: 'foyer', state: 'playing', source: 'Home Assistant', dev: 'adb-dev', play: play({ app: 'Live TV', art: '/api/media/media_player.android_tv_other?v=1', scr: true }) },
      // the Family Room SHIELD: its capture, Android TV Remote and Cast entries are one device (a fixed group)
      { id: 'media_player.family_room_shield', room: 'family_room', state: 'playing', source: 'Home Assistant', dev: 'remote-dev', play: play({ title: 'Game', app: 'Live TV' }) },
      { id: 'media_player.android_tv_192_168_1_126', room: 'family_room', state: 'playing', source: 'Home Assistant', dev: 'adb-126', play: play({ app: 'Live TV', art: '/api/media/media_player.android_tv_192_168_1_126?v=9', scr: true }) },
    ],
  });
  const foyer = out.find((c) => c.room === 'foyer');
  assert.equal(foyer.title, 'SV_SpecialDelivery_Win_Standard_H');
  assert.equal(foyer.sub, 'Unknown Album');
  assert.equal(foyer.art, '');
  assert.equal(foyer.screen, '', 'another device\u2019s capture is not this card\u2019s');
  const fam = out.find((c) => c.room === 'family_room');
  assert.equal(fam.title, 'Game');
  assert.equal(fam.screen, '/api/media/media_player.android_tv_192_168_1_126?v=9', 'the Family Room SHIELD\u2019s own capture is kept apart from library art');
  assert.equal(fam.art, '');
  assert.equal(T.deviceKey({ id: 'media_player.shield_2' }), T.deviceKey({ id: 'media_player.android_tv_192_168_1_126' }));
  assert.notEqual(T.deviceKey({ id: 'media_player.android_tv_192_168_1_126' }), T.deviceKey({ id: 'media_player.android_tv_192_168_1_220' }));
  assert.equal(T.deviceKey({ id: 'a', dev: 'x' }), T.deviceKey({ id: 'b', dev: 'x' }), 'two entities of one Home Assistant device');
  // a title for the library only when it is a title
  for (const t of ['SV_SpecialDelivery_Win_Standard_H', 'Unknown Album', 'movie.mkv', 'a', '']) assert.equal(T.realTitle(t), false, t);
  for (const t of ['Snowpiercer', 'Ravens at Steelers', 'Rob Lowe: The Outsider']) assert.equal(T.realTitle(t), true, t);
  assert.equal(T.appName('com.nostalgiatv'), 'NostalgiaTV');
  assert.equal(T.appName('com.tiviglass.iptv'), 'Live TV');
});

test('/api/tvs: Foyer keeps its file name and gets no other room\u2019s picture, no library lookup for a file name; the same-device capture ranks below library art', async () => {
  const { createPlexLib } = require('../lib/plex-lib');
  const plexSrv = await startMockPlex({ sessions: [] });
  const real = createPlexLib({ url: plexSrv.url, token: plexSrv.token });
  const asked = [];
  const plex = { ...real, titleArt: async (t) => { asked.push(t); return t === 'Snowpiercer' ? { kind: 'movie', title: 'Snowpiercer', year: '2013', art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fart%2F2&w=780' } : null; } };
  const fx = withLiveShape(makeStateFixtures());
  const add = (entity_id, state, attributes) => fx.entities.push({ entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' }) && fx.states.push({ entity_id, state, attributes, last_changed: '2026-11-20T23:54:00+00:00', last_updated: '2026-11-20T23:54:00+00:00', context: { id: entity_id } });
  add('media_player.foyer_cast_tv', 'playing', { friendly_name: 'Foyer Cast TV', device_class: 'tv', media_title: 'SV_SpecialDelivery_Win_Standard_H', media_album_name: 'Unknown Album', app_name: 'VLC', media_duration: 120, media_position: 5 });
  add('media_player.office_capture_tv', 'playing', { friendly_name: 'Office Capture TV', device_class: 'tv', app_name: 'com.tiviglass.iptv', hdmi_input: 'HDMI1', entity_picture: '/api/media_player_proxy/media_player.office_capture_tv?token=t&cache=1' });
  add('media_player.living_capture_tv', 'playing', { friendly_name: 'Living Room Capture TV', device_class: 'tv', media_title: 'Snowpiercer', app_name: 'NostalgiaTV', hdmi_input: 'HDMI1', entity_picture: '/api/media_player_proxy/media_player.living_capture_tv?token=t&cache=1' });
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const quiet = { log() {}, warn() {}, error() {} };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tvs-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plex, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    for (let i = 0; i < 100; i += 1) {
      const ents = (await req(port, 'GET', '/api/state')).json;
      if (ents && ents.entities && ents.entities['media_player.foyer_cast_tv'] && ents.entities['media_player.living_capture_tv']) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    let r = await req(port, 'GET', '/api/settings');
    r = await req(port, 'POST', '/api/settings', { ...r.json.settings, tvs: { ...r.json.settings.tvs, rooms: { 'media_player.foyer_cast_tv': 'foyer', 'media_player.office_capture_tv': 'office', 'media_player.shield': 'none', 'media_player.android_tv_192_168_1_220': 'none', 'media_player.christmas_shield': 'none' } } });
    assert.equal(r.status, 200);
    r = await req(port, 'GET', '/api/tvs');
    const by = Object.fromEntries(r.json.rooms.map((c) => [c.room, c]));
    assert.equal(by.foyer.title, 'SV_SpecialDelivery_Win_Standard_H');
    assert.equal(by.foyer.sub, 'Unknown Album');
    assert.equal(by.foyer.app, 'VLC');
    assert.equal(by.foyer.ab, 'vlc');
    assert.equal(by.foyer.art, '', 'no picture for it: the page draws the VLC tile');
    assert.ok(!asked.includes('SV_SpecialDelivery_Win_Standard_H') && !asked.includes('Unknown Album'), 'a file name is not looked up');
    assert.match(by.office.art, /^\/api\/media\/media_player\.office_capture_tv\?v=[0-9a-f]{8}$/, 'with no title, the device\u2019s own capture');
    assert.equal(by.office.app, 'Live TV');
    assert.match(by.living_room.art, /^\/api\/luma\/img\/plex\?/, 'a real title\u2019s library picture ranks above the capture');
    assert.ok(!('screen' in by.foyer) && !('dev' in by.foyer), 'internal fields stay on the server');
    for (const c of r.json.rooms) if (c.room !== 'living_room' && c.art) assert.ok(!c.art.includes('living_capture'), `${c.room} has another room\u2019s picture`);
  } finally { await app.close(); await mock.close(); await plexSrv.close(); }
});

test('the Foyer SHIELD: Cast, ADB and Android TV Remote entries are one device; the card gets the ADB capture and the Cast title, and the Family Room SHIELD stays apart', () => {
  const ids = ['media_player.shield', 'media_player.android_tv_192_168_1_220', 'media_player.christmas_shield'];
  assert.equal(new Set(ids.map((id) => T.deviceKey({ id }))).size, 1);
  assert.notEqual(T.deviceKey({ id: ids[0] }), T.deviceKey({ id: 'media_player.android_tv_192_168_1_126' }));
  assert.deepEqual(T.groupMembers('media_player.christmas_shield'), ids);
  assert.deepEqual(T.groupMembers('media_player.other'), ['media_player.other']);
  const play = (o) => ({ title: '', sub: '', app: '', pos: 0, dur: 0, art: '', scr: false, ...o });
  const [out] = T.cards({
    rooms: [{ key: 'foyer', name: 'Foyer' }],
    entries: [
      { id: ids[2], room: 'foyer', state: 'playing', source: 'Home Assistant', dev: 'c', play: play({ app: 'VLC' }) },
      { id: ids[1], room: 'foyer', state: 'playing', source: 'Home Assistant', dev: 'b', play: play({ app: 'VLC', art: '/api/media/media_player.android_tv_192_168_1_220?v=7', scr: true }) },
      { id: ids[0], room: 'foyer', state: 'playing', source: 'Home Assistant', dev: 'a', play: play({ title: 'SV_SpecialDelivery_Win_Standard_H', sub: 'Unknown Album', app: 'VLC', dur: 120 }) },
    ],
  });
  assert.equal(out.title, 'SV_SpecialDelivery_Win_Standard_H');
  assert.equal(out.dur, 120);
  assert.equal(out.screen, '/api/media/media_player.android_tv_192_168_1_220?v=7');
  assert.equal(out.art, '');
  assert.equal(out.ab, 'vlc');
});

test('the Living Room TCL: Cast and Android TV Remote entries are one device and one room; the remote entity is named differently from its media player', () => {
  const ids = ['media_player.living_room_tv', 'media_player.living_room_tv_2', 'media_player.living_room_tv_3'];
  assert.equal(new Set(ids.map((id) => T.deviceKey({ id }))).size, 1);
  assert.equal(T.remoteFor('media_player.living_room_tv_3'), 'remote.living_room_tv');
  assert.equal(T.remoteFor('media_player.chromecast'), 'remote.chromecast');
  const d = (id, name) => T.defaultRoom({ id, name, area: '' });
  assert.equal(d('media_player.living_room_tv_3', 'Living Room TV'), 'living_room');
  assert.notEqual(T.deviceKey({ id: ids[0] }), T.deviceKey({ id: 'media_player.shield_2' }));
});

test('the Master Bedroom TV: its Android TV Remote entry and its ADB entry are one device in the Master Bedroom', () => {
  const ids = ['media_player.chromecast', 'media_player.android_tv_192_168_1_168'];
  assert.equal(new Set(ids.map((id) => T.deviceKey({ id }))).size, 1);
  for (const id of ids) assert.equal(T.defaultRoom({ id, name: 'x', area: 'foyer' }), 'master_bedroom', 'Home Assistant files the Cast entry under Foyer');
  assert.equal(T.remoteFor('media_player.chromecast'), 'remote.chromecast');
});

// v2.9.128: Settings > TV's, one row per physical TV, with the TV's no room takes under Other devices.
const LIVE_ROSTER = [
  ['media_player.android_tv_192_168_1_220', 'Home Assistant', 'Android TV 192.168.1.220', 'playing', 'spare_bedroom'],
  ['media_player.shield', 'Home Assistant', 'SHIELD', 'playing', ''],
  ['plex:64848452-0cff', 'Plex', 'Living Room TV', '', ''], ['plex:10cd1c04-6c8e', 'Plex', 'SHIELD', '', ''], [`plex:${SMART}`, 'Plex', 'Smart TV', '', ''],
  ['plex:f1ffa6f2e5d19010-com-plexapp-android', 'Plex', 'Living Room TV', '', ''], ['plex:69b1e1869392a918-com-plexapp-android', 'Plex', 'Backyard', '', ''],
  ['plex:3d8a78d01e97b28a-com-plexapp-android', 'Plex', 'SHIELD', '', ''], ['plex:4c90c14baaf3beb8-com-plexapp-android', 'Plex', 'Master Bedroom TV', '', ''],
  ['plex:6bb104da9967cfd5-com-plexapp-android', 'Plex', 'SHIELD', '', ''],
  ['media_player.android_tv_192_168_1_126', 'Home Assistant', 'Android TV 192.168.1.126', 'off', 'family_room'], ['media_player.family_room_shield', 'Home Assistant', 'Shield', 'off', 'family_room'],
  ['media_player.christmas_shield', 'Home Assistant', 'Christmas Shield', 'on', 'spare_bedroom'], ['media_player.chromecast', 'Home Assistant', 'Master Bedroom TV', 'on', 'foyer'],
  ['media_player.shield_2', 'Home Assistant', 'SHIELD', 'off', ''], ['media_player.office_tv', 'Home Assistant', 'TV', 'off', 'office'],
  ['media_player.googletv8764', 'Home Assistant', 'Backyard', 'off', ''], ['media_player.basement_backyard', 'Home Assistant', 'Backyard', 'on', 'basement'],
  ['media_player.basement_basement_tv', 'Home Assistant', 'TV', 'playing', 'basement'],
  ['media_player.living_room_tv', 'Home Assistant', 'Living Room TV', 'unavailable', ''], ['media_player.smart_tv', 'Home Assistant', 'Smart TV', 'unavailable', ''],
  ['media_player.googletv4916', 'Home Assistant', 'GoogleTV4916', 'unavailable', ''], ['media_player.living_room_tv_2', 'Home Assistant', 'Living Room TV', 'unavailable', ''],
  ['media_player.googletv3056', 'Home Assistant', 'GoogleTV3056', 'unavailable', ''], ['media_player.living_room_tv_3', 'Home Assistant', 'TV', 'unavailable', 'living_room'],
  ['media_player.android_tv_192_168_1_168', 'Home Assistant', 'Android TV 192.168.1.168', 'unavailable', 'master_bedroom'],
].map(([id, source, def, state, area]) => ({ id, source, def, state, area }));
const rowsFor = (settings) => T.settingsRows(LIVE_ROSTER.map((t) => ({ ...t, room: T.roomOf(settings, t) })), settings);

test('Settings TV rows: the 26 live entries make 5 TV rows in order, the Foyer holiday projector among them; Office and the JMGO under Other devices', () => {
  const st = { tvs: { names: {}, rooms: { 'media_player.shield': 'foyer' } } };
  const rows = rowsFor(st);
  const main = rows.filter((r) => !r.other);
  const other = rows.filter((r) => r.other);
  assert.deepEqual(main.map((r) => [r.def, r.room]), [
    ['Family Room SHIELD', 'family_room'], ['Master Bedroom TV', 'master_bedroom'], ['Living Room TV', 'living_room'], ['Basement TV', 'basement'], ['Foyer SHIELD', 'foyer'],
  ]);
  assert.deepEqual(other.map((r) => r.def), ['Office Chromecast', 'JMGO Projector']);
  assert.equal(rows.reduce((n, r) => n + r.ids.length, 0), LIVE_ROSTER.length, 'every entry is in exactly one row');
  const by = Object.fromEntries(rows.map((r) => [r.def, r]));
  assert.deepEqual(by['Family Room SHIELD'].ids.filter((id) => id.startsWith('plex:')).length, 3, 'the three Plex SHIELD clients fold in');
  assert.ok(by['Master Bedroom TV'].ids.includes('media_player.smart_tv') && by['Master Bedroom TV'].ids.includes(`plex:${SMART}`));
  assert.ok(by['Living Room TV'].ids.includes('media_player.googletv4916'));
  assert.equal(by['Living Room TV'].ids.filter((id) => id.startsWith('plex:')).length, 2);
  assert.deepEqual(by['Basement TV'].ids, ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764', 'plex:69b1e1869392a918-com-plexapp-android']);
  assert.equal(by['Foyer SHIELD'].state, 'playing');
  assert.equal(by['Living Room TV'].state, '', 'off on Plex is not unavailable');
  assert.equal(by['JMGO Projector'].state, 'unavailable');
});

test('Settings TV rows: "Not shown" moves a TV under Other devices, a saved room brings Office back, and a name shows for the whole TV', () => {
  const ids = rowsFor({ tvs: { names: {}, rooms: {} } }).find((r) => r.def === 'Basement TV').ids;
  const rooms = Object.fromEntries(ids.map((id) => [id, 'none']));
  rooms['media_player.office_tv'] = 'office';
  const names = Object.fromEntries(ids.map((id) => [id, 'Basement']));
  const rows = rowsFor({ tvs: { names, rooms } });
  const bsm = rows.find((r) => r.def === 'Basement TV');
  assert.equal(bsm.other, true);
  assert.equal(bsm.name, 'Basement');
  assert.equal(rows.find((r) => r.def === 'Office Chromecast').other, false);
  assert.equal(T.defaultRoom({ id: 'media_player.office_tv', name: 'TV', area: 'office' }), 'office', 'the TV screen keeps the Office TV');
  assert.equal(T.defaultRoom({ id: 'media_player.googletv4916', name: 'GoogleTV4916', area: '' }), 'living_room');
  assert.deepEqual(T.groupMembers('media_player.googletv8764'), ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764']);
  assert.equal(T.deviceKey({ id: 'media_player.smart_tv' }), T.deviceKey({ id: 'media_player.chromecast' }));
});

test('Basement TV on in Live TV is playing Live TV; Family Room off stays idle', () => {
  const basement = T.haEntry({
    id: 'media_player.basement_backyard', name: 'Backyard', state: 'on', dev: 'bsmt',
    attrs: { app_name: 'com.tiviglass.iptv', device_class: 'tv', volume_level: 0.12 },
  }, 'backyard');
  assert.equal(basement.state, 'playing');
  assert.equal(basement.play.app, 'Live TV');
  assert.equal(basement.play.title, 'Live TV');
  assert.ok(!String(basement.play.app).includes('com.'));
  const channel = T.haEntry({
    id: 'media_player.basement_backyard', name: 'Backyard', state: 'on', dev: 'bsmt',
    attrs: { app_name: 'com.tiviglass.iptv', media_title: 'ESPN', device_class: 'tv' },
  }, 'backyard');
  assert.equal(channel.play.title, 'ESPN');
  assert.equal(channel.play.app, 'Live TV');
  const family = T.haEntry({
    id: 'media_player.family_room_shield', name: 'Shield', state: 'off', dev: 'fam',
    attrs: { device_class: 'tv' },
  }, 'family_room');
  assert.equal(family.state, '');
  assert.equal(family.play, null);
  const bareOn = T.haEntry({
    id: 'media_player.christmas_shield', name: 'SHIELD', state: 'on', dev: 'foyer',
    attrs: { device_class: 'tv' },
  }, 'foyer');
  assert.equal(bareOn.state, '');
  assert.equal(bareOn.play, null);
});

test('cards: Backyard shows Live TV when the Basement TV is on in that app', () => {
  const entries = [
    { ...T.haEntry({
      id: 'media_player.basement_backyard', name: 'Backyard', state: 'on', dev: '96e4',
      attrs: { app_name: 'com.tiviglass.iptv', device_class: 'tv' },
    }, 'backyard'), room: 'backyard' },
    { ...T.haEntry({
      id: 'media_player.googletv8764', name: 'Backyard', state: 'off', dev: '60ce',
      attrs: {},
    }, 'backyard'), room: 'backyard' },
    { ...T.haEntry({
      id: 'media_player.family_room_shield', name: 'Shield', state: 'off', dev: 'c91c',
      attrs: { device_class: 'tv' },
    }, 'family_room'), room: 'family_room' },
  ];
  const by = Object.fromEntries(T.cards({ entries, rooms: [{ key: 'family_room', name: 'Family Room' }, { key: 'backyard', name: 'Backyard' }] }).map((c) => [c.room, c]));
  assert.equal(by.backyard.state, 'playing');
  assert.equal(by.backyard.app, 'Live TV');
  assert.equal(by.backyard.title, 'Live TV');
  assert.equal(by.backyard.ab, 'tv');
  assert.equal(by.family_room.state, 'off');
  assert.equal(by.family_room.title, '');
});

test('a VLC file title on one entity is not replaced by another entity\'s app name', () => {
  const entries = [
    { ...T.haEntry({
      id: 'media_player.shield', name: 'SHIELD', state: 'playing', dev: 'foyer-dev',
      attrs: { media_title: 'SV_SpecialDelivery_Win_Standard_H', media_album_name: 'Unknown Album', app_name: 'VLC', device_class: 'tv', pos: 0, dur: 120 },
    }, 'foyer'), room: 'foyer' },
    { ...T.haEntry({
      id: 'media_player.android_tv_192_168_1_220', name: 'Android TV', state: 'playing', dev: 'foyer-dev',
      attrs: { app_name: 'VLC', device_class: 'tv', hdmi_input: 'HDMI1', art: '/api/media/media_player.android_tv_192_168_1_220?v=1' },
    }, 'foyer'), room: 'foyer' },
  ];
  const foyer = T.cards({ entries, rooms: [{ key: 'foyer', name: 'Foyer' }] })[0];
  assert.equal(foyer.title, 'SV_SpecialDelivery_Win_Standard_H');
  assert.equal(foyer.app, 'VLC');
  assert.equal(foyer.sub, 'Unknown Album');
});

test('the Basement TV: Android TV Remote, ADB screen capture and Cast entries are one device; the card keeps the ADB capture', () => {
  const ids = ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'];
  assert.equal(new Set(ids.map((id) => T.deviceKey({ id }))).size, 1);
  assert.deepEqual(T.groupMembers('media_player.basement_backyard'), ids);
  assert.deepEqual(T.groupMembers('media_player.basement_basement_tv'), ids);
  assert.notEqual(T.deviceKey({ id: ids[0] }), T.deviceKey({ id: 'media_player.android_tv_192_168_1_126' }));
  const play = (o) => ({ title: '', sub: '', app: '', pos: 0, dur: 0, art: '', scr: false, ...o });
  const [out] = T.cards({
    rooms: [{ key: 'basement', name: 'Basement' }],
    entries: [
      { id: ids[0], room: 'basement', state: 'playing', source: 'Home Assistant', dev: '96e4', play: play({ title: 'Live TV', app: 'Live TV' }) },
      { id: ids[2], room: 'basement', state: 'off', source: 'Home Assistant', dev: '60ce', play: null },
      { id: ids[1], room: 'basement', state: 'playing', source: 'Home Assistant', dev: 'f444', play: play({ title: 'Live TV', app: 'Live TV', art: '/api/media/media_player.basement_basement_tv?v=abc', scr: true }) },
    ],
  });
  assert.equal(out.room, 'basement');
  assert.equal(out.state, 'playing');
  assert.equal(out.app, 'Live TV');
  assert.equal(out.title, 'Live TV');
  assert.equal(out.ab, 'tv');
  assert.equal(out.screen, '/api/media/media_player.basement_basement_tv?v=abc', 'the Basement TV ADB capture is kept on the card');
  assert.equal(out.art, '', 'a screen capture ranks below library art and stays in screen until the server promotes it');
});

test('a Backyard-named entity in the Basement area resolves to basement, and a Settings override still wins', () => {
  const ids = ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'];
  const empty = { tvs: { names: {}, rooms: {} } };
  assert.equal(T.roomOf(empty, { id: ids[0], def: 'Backyard', area: 'basement' }), 'basement');
  const roster = [
    { id: ids[0], def: 'Backyard', area: 'basement', source: 'Home Assistant' },
    { id: ids[1], def: 'TV', area: 'basement', source: 'Home Assistant' },
    { id: ids[2], def: 'Backyard', area: '', source: 'Home Assistant' },
  ];
  assert.equal(T.roomOf(empty, roster[2], roster), 'basement', 'a group member with no area follows the live HA area');
  const summer = { tvs: { names: {}, rooms: Object.fromEntries(ids.map((id) => [id, 'backyard'])) } };
  assert.equal(T.roomOf(summer, { id: ids[0], def: 'Backyard', area: 'basement' }), 'backyard');
});

test('the Basement/Backyard TV: a Plex client named Backyard does not create a second card', () => {
  const ids = ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'];
  const empty = { tvs: { names: {}, rooms: {} } };
  const entries = [
    { id: ids[0], def: 'Backyard', area: 'basement', state: 'playing', source: 'Home Assistant', play: { title: 'Live TV', sub: '', app: 'Live TV', pos: 0, dur: 0, art: '', scr: false } },
    { id: ids[1], def: 'TV', area: 'basement', state: 'off', source: 'Home Assistant', play: null },
    { id: ids[2], def: 'Backyard', area: '', state: 'off', source: 'Home Assistant', play: null },
    { id: 'plex:69b1e1869392a918-com-plexapp-android', def: 'Backyard', area: '', state: 'off', source: 'Plex', play: null },
  ];
  T.assignRooms(empty, entries);
  assert.ok(entries.every((t) => t.room === 'basement'), `rooms=${entries.map((t) => `${t.id}:${t.room}`).join(',')}`);
  const plex = entries[3];
  assert.equal(T.deviceKey(plex), T.deviceKey({ id: ids[0] }), 'the Plex client inherits the group deviceKey');
  const out = T.cards({
    rooms: [{ key: 'basement', name: 'Basement' }, { key: 'backyard', name: 'Backyard' }],
    entries,
  });
  const rooms = out.filter((c) => c.room === 'basement' || c.room === 'backyard');
  assert.equal(rooms.length, 1, `expected one card, got ${rooms.map((c) => c.room).join(',')}`);
  assert.equal(rooms[0].room, 'basement');
});

test('changing the Basement TV HA area to backyard moves the single card without a Settings edit', () => {
  const ids = ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'];
  const empty = { tvs: { names: {}, rooms: {} } };
  const entries = [
    { id: ids[0], def: 'Backyard', area: 'backyard', state: 'off', source: 'Home Assistant', play: null },
    { id: ids[1], def: 'TV', area: 'backyard', state: 'off', source: 'Home Assistant', play: null },
    { id: ids[2], def: 'Backyard', area: 'backyard', state: 'off', source: 'Home Assistant', play: null },
    { id: 'plex:69b1e1869392a918-com-plexapp-android', def: 'Backyard', area: '', state: 'off', source: 'Plex', play: null },
  ];
  T.assignRooms(empty, entries);
  assert.ok(entries.every((t) => t.room === 'backyard'), `rooms=${entries.map((t) => `${t.id}:${t.room}`).join(',')}`);
  const out = T.cards({
    rooms: [{ key: 'basement', name: 'Basement' }, { key: 'backyard', name: 'Backyard' }],
    entries,
  });
  const rooms = out.filter((c) => c.room === 'basement' || c.room === 'backyard');
  assert.equal(rooms.length, 1, `expected one card, got ${rooms.map((c) => c.room).join(',')}`);
  assert.equal(rooms[0].room, 'backyard');
});
