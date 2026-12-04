'use strict';
// v2.9.180: a TV show in a room must not look like music. The live incident was Blue's Clues & You playing on the
// Living Room TV while the Living Room Echo sat paused (or stale-playing) on "Blue's Clues & You Theme Song" from
// Alexa's Spotify recommendations — nothing was actually heard. Pure helpers; no real device is called.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });

const TV = 'media_player.living_room_tv_2';
const ECHO = 'media_player.family_room_echo';
const EPI = {
  room: 'Living Room', roomKey: 'living_room', show: "Blue's Clues & You!", season: 2, episode: 17,
  title: "Blue's Beach Bonanza", state: 'playing', art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F90531%2Fthumb%2F1&w=342',
};
const theme = {
  media_title: "Blue's Clues & You Theme Song",
  media_artist: "Blue's Clues & You",
  media_album_name: 'Recommendations from Spotify',
  device_class: 'speaker',
};
const tvPlaying = mp(TV, 'playing', { app_name: 'Plezy', media_title: "Blue's Beach Bonanza", media_artist: "Blue's Clues & You! • S2 E17" }, 'Living Room TV');

test('kindOf: a TV or cast entry is video even when the content type is music; a speaker stays music', async () => {
  const { kindOf } = await load('room-media.js');
  assert.equal(kindOf(mp('media_player.living_room_tv_3', 'on', { device_class: 'tv', media_content_type: 'music', media_title: "Blue's Clues & You Theme Song" }, 'TV')), 'video');
  assert.equal(kindOf(mp('media_player.googletv4916', 'playing', { media_content_type: 'music', media_title: 'Theme' }, 'GoogleTV4916')), 'video');
  assert.equal(kindOf(mp(ECHO, 'paused', theme, 'Living Room Echo')), 'music');
  assert.equal(kindOf(mp(TV, 'playing', { media_content_type: 'episode', media_title: "Blue's Beach Bonanza" }, 'Living Room TV')), 'video');
});

test('titlesRelated: the theme song is the show; an unrelated track is not', async () => {
  const { titlesRelated } = await load('room-media.js');
  const show = { title: "Blue's Clues & You!", sub: "S2 E17 · Blue's Beach Bonanza", show: "Blue's Clues & You!" };
  assert.equal(titlesRelated({ title: "Blue's Clues & You Theme Song", artist: "Blue's Clues & You" }, show), true);
  assert.equal(titlesRelated({ title: 'Midnight City', artist: 'M83' }, show), false);
  assert.equal(titlesRelated({ title: 'Tower Heist' }, { title: 'Tower Heist', year: 2011 }), true);
});

test('the live incident: show on the TV, Echo paused on the theme song — the room shows only the show', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = { [TV]: tvPlaying, [ECHO]: mp(ECHO, 'paused', theme, 'Living Room Echo') };
  const np = nowPlayingFor({ ids: [ECHO, TV], entities: ents, roomKey: 'living_room', roomName: 'Living Room', episodes: [EPI] });
  assert.equal(np.kind, 'video');
  assert.equal(np.title, "Blue's Clues & You!");
  assert.equal(np.sub, "S2 E17 \u00b7 Blue's Beach Bonanza");
  assert.equal(np.also, undefined, 'the leftover Echo title is not a second stream');
});

test('a stale "playing" Echo on the theme song is still not music; a stale Echo on an old song is dropped too', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const themePlaying = { [TV]: tvPlaying, [ECHO]: mp(ECHO, 'playing', { ...theme, age: 5 }, 'Living Room Echo') };
  const np = nowPlayingFor({ ids: [ECHO, TV], entities: themePlaying, roomKey: 'living_room', roomName: 'Living Room', episodes: [EPI] });
  assert.equal(np.title, "Blue's Clues & You!");
  assert.equal(np.also, undefined, 'the theme song is the show, even if the Echo says playing');
  const stale = { [TV]: tvPlaying, [ECHO]: mp(ECHO, 'playing', { media_title: 'Winter Wonderland', media_artist: 'Dolly Parton', device_class: 'speaker', age: 7200 }, 'Living Room Echo') };
  const s = nowPlayingFor({ ids: [ECHO, TV], entities: stale, roomKey: 'living_room', roomName: 'Living Room', episodes: [EPI] });
  assert.equal(s.also, undefined, 'a speaker whose position was written hours ago is not music');
});

test('real both-playing still works: a live unrelated song sits beside the show', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = {
    [TV]: tvPlaying,
    [ECHO]: mp(ECHO, 'playing', { media_title: 'Midnight City', media_artist: 'M83', device_class: 'speaker', age: 3 }, 'Living Room Echo'),
  };
  const np = nowPlayingFor({ ids: [ECHO, TV], entities: ents, roomKey: 'living_room', roomName: 'Living Room', episodes: [EPI] });
  assert.equal(np.kind, 'video');
  assert.equal(np.title, "Blue's Clues & You!");
  assert.equal(np.also.kind, 'music');
  assert.equal(np.also.title, 'Midnight City');
  assert.equal(np.also.sub, 'M83');
});

test('a YouTube title on a TV is still video, never the music cluster', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = { [TV]: mp(TV, 'playing', { app_name: 'com.google.android.youtube.tv', media_title: 'Barstool College Football Show', media_content_type: 'music' }, 'Living Room TV') };
  const y = nowPlayingFor({ ids: [TV], entities: ents, roomName: 'Living Room' });
  assert.equal(y.kind, 'video');
  assert.equal(y.title, 'Barstool College Football Show');
  assert.equal(y.also, undefined);
});
