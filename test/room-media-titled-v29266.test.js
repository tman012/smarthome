'use strict';
// v2.9.266: the Basement TV in Home Assistant: the ADB entry still names TiviGlass (no title) while the Cast entry plays a YouTube video.
// The room card must read YouTube and the video, as the TV page does.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const mod = () => import(pathToFileURL(path.join(__dirname, '../public/js/room-media.js')).href);
const ents = {
  'media_player.basement_backyard': { state: 'on', attrs: { app_name: 'com.google.android.tv.remote.service', app_id: 'com.google.android.tv.remote.service' } },
  'media_player.basement_basement_tv': { state: 'playing', attrs: { app_name: 'com.tiviglass.iptv', app_id: 'com.tiviglass.iptv', source: 'com.tiviglass.iptv' } },
  'media_player.googletv8764': { state: 'playing', attrs: { app_name: 'YouTube', app_id: '2C6A6E3D', media_title: 'Handyman Hal Builds a Holiday Workshop Playhouse', media_artist: 'Handyman Hal' } },
};
for (const [id, v] of Object.entries(ents)) v.id = id;
const ids = ['media_player.study', 'media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'];

test('a titled Cast entry beats an untitled ADB entry of the same TV', async () => {
  const { nowPlayingFor } = await mod();
  const np = nowPlayingFor({ ids, entities: ents, roomKey: 'basement', roomName: 'Basement' });
  assert.equal(np.id, 'media_player.googletv8764');
  assert.equal(np.appLabel, 'YouTube');
  assert.equal(np.title, 'Handyman Hal Builds a Holiday Workshop Playhouse');
  assert.equal(np.lineTitle, 'Handyman Hal \u00b7 Handyman Hal Builds a Holiday Workshop Playhouse');
});

test('TiviGlass alone still reads Live TV', async () => {
  const { nowPlayingFor } = await mod();
  const only = { ...ents, 'media_player.googletv8764': { id: 'media_player.googletv8764', state: 'off', attrs: {} } };
  const np = nowPlayingFor({ ids, entities: only, roomKey: 'basement', roomName: 'Basement' });
  assert.equal(np.appLabel, 'Live TV');
});
