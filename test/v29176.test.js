'use strict';
// v2.9.176 (pure helpers, no browser): a TV in Live TV keeps its screen capture and is called Live TV everywhere, the Weather model
// gives five 3-hour slots, and the strip takes the capture from the TV's other entity.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const T = require('../lib/tvs');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const ENT = (id, state, attrs, name) => ({ id, domain: 'media_player', name: name || id, state, attrs });
const ADB = 'media_player.android_tv_192_168_1_126';
const SHIELD = 'media_player.family_room_shield';
const withRoom = (e, room) => ({ ...T.haEntry(e, room), room });

test('TiviGlass and TiViMate are Live TV, by package or by name, and nothing else is renamed', () => {
  for (const raw of ['com.tiviglass.iptv', 'ar.tvplayer.tv', 'TiviGlass', 'TiViMate', 'tivi glass']) assert.equal(T.appName(raw), 'Live TV', raw);
  assert.equal(T.appName('com.nostalgiatv'), 'NostalgiaTV');
  assert.equal(T.appName('com.google.android.youtube.tv'), 'YouTube');
});

test('Live TV card: the Remote entry is on in the app, the ADB entity is idle with the capture; the card has the capture and says Live TV', () => {
  const shot = `/api/media/${ADB}?v=abc`;
  for (const adbState of ['idle', 'on', 'playing']) {
    const entries = [
      withRoom(ENT(SHIELD, 'on', { app_name: 'com.tiviglass.iptv', device_class: 'tv' }), 'family_room'),
      withRoom(ENT(ADB, adbState, { app_name: 'com.tiviglass.iptv', hdmi_input: 'HDMI1', art: shot, scr: true, device_class: 'tv' }), 'family_room'),
    ];
    const [c] = T.cards({ entries, rooms: [{ key: 'family_room', name: 'Family Room' }] });
    assert.equal(c.state, 'playing', adbState);
    assert.equal(c.app, 'Live TV'); assert.equal(c.title, 'Live TV'); assert.equal(c.ab, 'tv');
    assert.equal(c.screen, shot, `the capture is kept (ADB ${adbState})`);
  }
});

test('an ADB entity that is off, asleep or unavailable gives no capture', () => {
  for (const adbState of ['off', 'standby', 'unavailable']) {
    const entries = [
      withRoom(ENT(SHIELD, 'on', { app_name: 'com.tiviglass.iptv', device_class: 'tv' }), 'family_room'),
      withRoom(ENT(ADB, adbState, { app_name: 'com.tiviglass.iptv', hdmi_input: 'HDMI1', art: `/api/media/${ADB}?v=old`, scr: true }), 'family_room'),
    ];
    const [c] = T.cards({ entries, rooms: [{ key: 'family_room', name: 'Family Room' }] });
    assert.equal(c.screen, '', adbState);
  }
});

test('the capture of another device or room is never used', () => {
  const entries = [
    withRoom(ENT(SHIELD, 'on', { app_name: 'com.tiviglass.iptv', device_class: 'tv' }), 'family_room'),
    withRoom(ENT('media_player.android_tv_192_168_1_220', 'idle', { app_name: 'com.tiviglass.iptv', hdmi_input: 'HDMI1', art: '/api/media/media_player.android_tv_192_168_1_220?v=x', scr: true }), 'foyer'),
  ];
  const cards = T.cards({ entries, rooms: [{ key: 'family_room', name: 'Family Room' }, { key: 'foyer', name: 'Foyer' }] });
  assert.equal(cards.find((c) => c.room === 'family_room').screen, '');
});

test('the Rooms strip: Live TV by name, with the capture from the idle ADB entity', async () => {
  const { nowPlayingFor, roomMediaIds } = await load('room-media.js');
  const ents = {
    [SHIELD]: ENT(SHIELD, 'on', { app_name: 'com.tiviglass.iptv', device_class: 'tv' }, 'Shield'),
    [ADB]: ENT(ADB, 'idle', { app_name: 'com.tiviglass.iptv', device_class: 'tv', art: `/api/media/${ADB}?v=1`, scr: true }, 'Android TV 192.168.1.126'),
  };
  const np = nowPlayingFor({ ids: [SHIELD, ADB], entities: ents, roomName: 'Family Room' });
  assert.equal(np.kind, 'video'); assert.equal(np.state, 'playing'); assert.equal(np.title, 'Live TV'); assert.equal(np.app, 'Live TV');
  assert.equal(np.art, `/api/media/${ADB}?v=1`);
  for (const raw of ['TiviGlass', 'TiViMate', 'ar.tvplayer.tv']) {
    const e2 = { ...ents, [SHIELD]: ENT(SHIELD, 'on', { app_name: raw, device_class: 'tv' }, 'Shield') };
    assert.equal(nowPlayingFor({ ids: [SHIELD], entities: e2, roomName: 'Family Room' }).title, 'Live TV', raw);
  }
  assert.ok(roomMediaIds);
});

test('Weather model: five 3-hour slots after now and five days', async () => {
  const { buildWeather } = await load('weather-model.js');
  const now = Date.UTC(2026, 11, 4, 8, 15);
  const hourly = Array.from({ length: 24 }, (_, i) => ({ datetime: new Date(now - 15 * 60000 + i * 3600000).toISOString(), temperature: 48 + i, condition: 'partlycloudy' }));
  const daily = Array.from({ length: 7 }, (_, i) => ({ datetime: new Date(now + (i - 0.3) * 86400000).toISOString(), temperature: 58 + i, templow: 47 - i, condition: 'cloudy' }));
  const m = buildWeather({ entity: { id: 'weather.home', domain: 'weather', state: 'partlycloudy', attrs: { temperature: 47, temperature_unit: '°F' } }, sun: null, climate: null, forecast: { hourly, daily }, now });
  assert.equal(m.slots.length, 5);
  assert.ok(m.slots.every((s) => s.label !== 'Now'));
  assert.equal(m.days.length, 5);
});
