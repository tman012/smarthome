'use strict';
// v2.9.193: a room tile names what plays: Plex title, then a Home Assistant media_title from any of the room's video players,
// then a readable file name, and only last the app's name. Pure helpers only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'room-media.js')).href);
const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });
const FAMILY = ['media_player.family_room_shield', 'media_player.android_tv_192_168_1_126', 'media_player.shield_2', 'media_player.family_room_echo_dot', 'media_player.denon_avr_s760h'];
const familyEnts = (over = {}) => ({
  'media_player.family_room_shield': mp('media_player.family_room_shield', 'on', { device_class: 'tv', app_id: 'com.google.android.youtube.tv', app_name: 'com.google.android.youtube.tv' }, 'Family Room Shield'),
  'media_player.android_tv_192_168_1_126': mp('media_player.android_tv_192_168_1_126', 'playing', { device_class: 'tv', app_id: 'com.google.android.youtube.tv', app_name: 'YouTube', source: 'YouTube' }, 'Android TV 192.168.1.126'),
  'media_player.shield_2': mp('media_player.shield_2', 'playing', { app_id: '2C6A6E3D', app_name: 'YouTube', media_title: 'A Real Video Title', media_artist: 'Some Channel', media_content_type: 'video' }, 'SHIELD'),
  'media_player.family_room_echo_dot': mp('media_player.family_room_echo_dot', 'idle', { device_class: 'speaker' }, 'Family room Echo Dot'),
  'media_player.denon_avr_s760h': mp('media_player.denon_avr_s760h', 'on', { device_class: 'receiver', source: 'Game', media_title: 'Game', media_content_type: 'channel' }, 'Denon AVR-S760H'),
  ...over,
});

test('Family Room YouTube: the Cast entry\u2019s media_title names the tile even though the Remote entry only knows the app', async () => {
  const { nowPlayingFor } = await load();
  const r = nowPlayingFor({ ids: FAMILY, entities: familyEnts(), roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(r.title, 'A Real Video Title');
  assert.equal(r.line, 'Playing \u00b7 Shield TV');
  assert.equal(r.app, 'YouTube');
});

test('the receiver\u2019s source "Game" and the app name are never the title', async () => {
  const { nowPlayingFor } = await load();
  const e = familyEnts({ 'media_player.shield_2': mp('media_player.shield_2', 'idle', { app_name: 'YouTube' }, 'SHIELD') });
  const r = nowPlayingFor({ ids: FAMILY, entities: e, roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(r.title, 'YouTube', 'last resort: the app');
  assert.notEqual(r.title, 'Game');
});

test('a Plex title wins over an HA title, from the room\u2019s own session only', async () => {
  const { nowPlayingFor } = await load();
  const movie = { title: 'Elf', year: 2003, state: 'playing', roomKey: 'family_room' };
  assert.equal(nowPlayingFor({ ids: FAMILY, entities: familyEnts(), roomKey: 'family_room', roomName: 'Family Room', movie }).title, 'Elf');
  const other = { ...movie, roomKey: 'foyer' };
  assert.equal(nowPlayingFor({ ids: FAMILY, entities: familyEnts(), roomKey: 'family_room', roomName: 'Family Room', movie: other }).title, 'A Real Video Title');
});

test('a real HA title beats a file name on another player; a file name alone is cleaned; the app is last', async () => {
  const { nowPlayingFor } = await load();
  const ids = ['media_player.a', 'media_player.b'];
  const foyer = (a, b) => ({ 'media_player.a': mp('media_player.a', 'playing', { device_class: 'tv', app_name: 'VLC', ...a }, 'SHIELD'), 'media_player.b': mp('media_player.b', 'playing', { device_class: 'tv', ...b }, 'SHIELD') });
  const file = 'SV_SpecialDelivery_Win_Standard_H';
  assert.equal(nowPlayingFor({ ids, entities: foyer({ media_title: file }, { media_title: 'Elf' }), roomKey: 'foyer', roomName: 'Foyer' }).title, 'Elf');
  const r = nowPlayingFor({ ids, entities: foyer({ media_title: file, media_album_name: 'Unknown Album' }, {}), roomKey: 'foyer', roomName: 'Foyer' });
  assert.equal(r.title, 'Special Delivery');
  assert.equal(r.line, 'Playing \u00b7 Shield TV');
  assert.equal(nowPlayingFor({ ids, entities: foyer({ media_title: 'Unknown' }, {}), roomKey: 'foyer', roomName: 'Foyer' }).title, 'VLC');
});

test('cleanFileTitle: extension, separators, CamelCase and quality tokens', async () => {
  const { cleanFileTitle, isFileTitle } = await load();
  assert.equal(cleanFileTitle('SV_SpecialDelivery_Win_Standard_H'), 'Special Delivery');
  assert.equal(cleanFileTitle('Home.Alone.1990.1080p.BluRay.x264-GRP.mkv'), 'Home Alone (1990)');
  assert.equal(cleanFileTitle('The_Grinch_2018_720p_WEB-DL.mp4'), 'The Grinch (2018)');
  assert.equal(cleanFileTitle('Elf (2003).mkv'), 'Elf (2003)');
  assert.equal(cleanFileTitle('Unknown'), '');
  assert.ok(isFileTitle('my holiday video.mp4') && isFileTitle('Home.Alone.1990.mkv') && !isFileTitle('Teen Lifeguard\u2019s Secret') && !isFileTitle('Elf'));
});
