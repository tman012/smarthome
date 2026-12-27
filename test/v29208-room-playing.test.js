'use strict';
// v2.9.208: the Home tile's playing line names the app that is really playing (Plezy or Plex), a Plex show reads
// "Show · S2E5 · Episode name", and a YouTube video reads "Title · Channel". Pure helpers only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'room-media.js')).href);
const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });
const FAMILY = ['media_player.family_room_shield', 'media_player.android_tv_192_168_1_126', 'media_player.shield_2'];
const family = (cast = {}) => ({
  'media_player.family_room_shield': mp('media_player.family_room_shield', 'on', { device_class: 'tv', app_id: 'com.google.android.youtube.tv' }, 'Family Room Shield'),
  'media_player.android_tv_192_168_1_126': mp('media_player.android_tv_192_168_1_126', 'playing', { device_class: 'tv', app_id: 'com.google.android.youtube.tv', app_name: 'YouTube' }, 'Android TV 192.168.1.126'),
  'media_player.shield_2': mp('media_player.shield_2', 'playing', { app_id: '2C6A6E3D', app_name: 'YouTube', media_title: 'Everyone should know about this..', media_artist: 'Asmongold TV  ', media_content_type: 'video', ...cast }, 'SHIELD'),
});
const LIVING = ['media_player.living_room_tv'];
const living = (attrs = {}) => ({ 'media_player.living_room_tv': mp('media_player.living_room_tv', 'on', { device_class: 'tv', app_id: 'com.edde746.plezy', app_name: 'com.edde746.plezy', ...attrs }, 'Living Room TV') });
const ep = (over = {}) => ({ show: "Blue's Clues & You!", season: 2, episode: 5, title: 'Welcome to Blue\u2019s Bistro', state: 'playing', room: 'Living Room', app: 'Plezy', ...over });
const run = (o) => load().then(({ nowPlayingFor }) => nowPlayingFor({ ids: LIVING, roomKey: 'living_room', roomName: 'Living Room', ...o }));

test('YouTube: the channel comes first, then the title (the Cast entry\u2019s artist, trimmed)', async () => {
  const { nowPlayingFor } = await load();
  const r = nowPlayingFor({ ids: FAMILY, entities: family(), roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(r.appLabel, 'YouTube');
  assert.equal(r.title, 'Everyone should know about this..');
  assert.equal(r.lineTitle, 'Asmongold TV \u00b7 Everyone should know about this..');
});

test('v2.9.242 YouTube has no picture from Home Assistant: the video\u2019s thumbnail is looked up by title and channel', async () => {
  const { nowPlayingFor } = await load();
  const r = nowPlayingFor({ ids: FAMILY, entities: family(), roomKey: 'family_room', roomName: 'Family Room' });
  assert.match(r.art, /^\/api\/ytthumb\?q=Everyone%20should%20know%20about%20this\.\.%20Asmongold%20TV$/);
});

test('YouTube with no channel keeps just the title; a channel equal to the title is not repeated', async () => {
  const { nowPlayingFor } = await load();
  const a = nowPlayingFor({ ids: FAMILY, entities: family({ media_artist: '' }), roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(a.lineTitle, undefined);
  const b = nowPlayingFor({ ids: FAMILY, entities: family({ media_artist: 'Everyone should know about this..' }), roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(b.lineTitle, undefined);
});

test('Plezy episode: app Plezy, line "Show \u00b7 S2E5 \u00b7 Episode name"', async () => {
  const r = await run({ entities: living(), episodes: [ep()] });
  assert.equal(r.appLabel, 'Plezy');
  assert.equal(r.appKey, 'plezy');
  assert.equal(r.lineTitle, "Blue's Clues & You! \u00b7 S2E5 \u00b7 Welcome to Blue's Bistro".replace("Blue's Bistro", 'Blue\u2019s Bistro'));
});

test('the Plex session\u2019s player decides Plezy or Plex, even with no Home Assistant state for the TV', async () => {
  assert.equal((await run({ entities: {}, episodes: [ep({ app: 'Plezy' })] })).appLabel, 'Plezy');
  assert.equal((await run({ entities: {}, episodes: [ep({ app: 'Plex for Android (TV)' })] })).appLabel, 'Plex');
  assert.equal((await run({ entities: living(), episodes: [ep({ app: '' })] })).appLabel, 'Plezy', 'no product: the TV\u2019s own app name');
  assert.equal((await run({ entities: {}, episodes: [ep({ app: '' })] })).appLabel, 'Plex', 'nothing else known: Plex');
});

test('v2.9.231: a Plezy movie reads "Title (year)" on the playing line; the title itself stays plain', async () => {
  const r = await run({ entities: living(), movie: { title: 'Her', year: 2013, state: 'playing', room: 'Living Room', app: 'Plezy' } });
  assert.equal(r.appLabel, 'Plezy');
  assert.equal(r.title, 'Her');
  assert.equal(r.lineTitle, 'Her (2013)');
  assert.equal((await run({ entities: living(), movie: { title: 'Her', state: 'playing', room: 'Living Room', app: 'Plezy' } })).lineTitle, undefined, 'no year: the title alone');
});

test('an episode with no numbers reads "Show \u00b7 Episode name"', async () => {
  const r = await run({ entities: living(), episodes: [ep({ season: null, episode: null })] });
  assert.equal(r.lineTitle, "Blue's Clues & You! \u00b7 Welcome to Blue\u2019s Bistro");
});
