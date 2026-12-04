'use strict';
// v2.9.178: a TV show on Plex shows in its room (show, "S4 E3 · episode", poster), a movie shows title and year, and a video and a song
// at once share one strip. Pure helpers plus the mock Plex server; nothing is sent to Home Assistant.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, movieSession, episodeSession, TOKEN } = require('./mock-plex');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString() })); }).on('error', reject);
});
async function stack(sessions) {
  const plex = await startMockPlex({ sessions });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v178-')) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { plex, port, async close() { await app.close(); await mock.close(); await plex.close(); } };
}
const EP = (o = {}) => episodeSession({
  ratingKey: '5001', title: "Sage and Ginger's Baby Book", grandparentTitle: "Blue's Clues & You!", parentIndex: 4, index: 3,
  grandparentThumb: '/library/metadata/4000/thumb/1700000000', parentThumb: '/library/metadata/4001/thumb/1700000001', thumb: '/library/metadata/5001/thumb/1700000002',
  Player: { title: 'Living Room', product: 'Plezy', device: 'TV', state: 'playing', machineIdentifier: 'abc123' }, ...o,
});

test('plex now: the owner\'s episode comes back as show, season, episode, title and the show poster; movies keep a poster; no token', async () => {
  const s = await stack([EP(), EP({ ratingKey: '9', User: { title: 'corbin93' } }), movieSession()]);
  try {
    const r = await get(s.port, '/api/plex/now');
    const j = JSON.parse(r.text);
    assert.equal(j.now.title, 'Rob Lowe: The Outsider', 'the movie slot is still the movie');
    assert.match(j.now.poster, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F94809%2Fthumb%2F\d+&w=342$/);
    assert.equal(j.episodes.length, 1, "another account's episode is ignored");
    const e = j.episodes[0];
    assert.equal(e.show, "Blue's Clues & You!");
    assert.equal(e.season, 4);
    assert.equal(e.episode, 3);
    assert.equal(e.title, "Sage and Ginger's Baby Book");
    assert.equal(e.state, 'playing');
    assert.equal(e.room, 'Living Room');
    assert.equal(e.roomKey, 'living_room', 'the TV cards\' room for that Plex client');
    assert.equal(e.art, '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F4000%2Fthumb%2F1700000000&w=342', "the show's poster");
    assert.ok(!r.text.includes(TOKEN) && !/X-Plex-Token/i.test(r.text));
  } finally { await s.close(); }
  const s2 = await stack([EP({ grandparentThumb: undefined, Player: { title: 'Living Room', state: 'paused' } })]);
  try {
    const e = JSON.parse((await get(s2.port, '/api/plex/now')).text).episodes[0];
    assert.equal(e.state, 'paused');
    assert.match(e.art, /4001/, "no show poster: the season's");
  } finally { await s2.close(); }
});

const EPI = { room: 'Living Room', show: "Blue's Clues & You!", season: 4, episode: 3, title: "Sage and Ginger's Baby Book", state: 'playing', art: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F4000%2Fthumb%2F1&w=342' };
const SHIELD = 'media_player.living_room_tv_2';
const ECHO = 'media_player.family_room_echo';

test('a show reads as the show, "S4 E3 · episode" and its poster; a Plex show shows even when Home Assistant has no state for the TV', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = { [SHIELD]: mp(SHIELD, 'on', { app_name: 'com.edde746.plezy', device_class: 'tv' }, 'Living Room TV') };
  const np = nowPlayingFor({ ids: [SHIELD, ECHO], entities: ents, roomName: 'Living Room', episodes: [EPI] });
  assert.equal(np.kind, 'video');
  assert.equal(np.title, "Blue's Clues & You!");
  assert.equal(np.sub, "S4 E3 \u00b7 Sage and Ginger's Baby Book");
  assert.equal(np.art, EPI.art);
  assert.equal(np.id, SHIELD);
  assert.equal(np.also, undefined);
  // Home Assistant playing with the episode's own title: the show still leads.
  const ents2 = { [SHIELD]: mp(SHIELD, 'playing', { app_name: 'com.edde746.plezy', media_title: "Sage and Ginger's Baby Book" }, 'Living Room TV') };
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents2, roomName: 'Living Room', episodes: [{ ...EPI, room: 'Living Room TV' }] }).title, "Blue's Clues & You!", 'a player named "Living Room TV" is the Living Room');
  // Another room's episode, a paused one, and a missing season number.
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents, roomName: 'Family Room', episodes: [EPI] }), null);
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents, roomName: 'Living Room', episodes: [{ ...EPI, state: 'paused' }] }), null, 'a paused show with the TV not playing stays hidden');
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents, roomName: 'Living Room', episodes: [{ ...EPI, season: null }] }).sub, "Sage and Ginger's Baby Book");
});

test('a movie reads as its title and year; a title Home Assistant alone knows (YouTube) shows as before', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const movie = { room: 'Family Room', title: 'Tower Heist', year: 2011, state: 'playing', poster: '/api/luma/img/plex?url=%2Flibrary%2Fmetadata%2F1%2Fthumb%2F2&w=342', backdrop: '/api/luma/img/plex?url=b&w=1280' };
  const ents = { 'media_player.shield': mp('media_player.shield', 'playing', { app_name: 'com.edde746.plezy', media_title: 'Tower Heist', device_class: 'tv' }, 'SHIELD') };
  const np = nowPlayingFor({ ids: ['media_player.shield'], entities: ents, roomName: 'Family Room', movie });
  assert.equal(np.title, 'Tower Heist');
  assert.equal(np.sub, '2011');
  assert.equal(np.art, movie.poster, 'the poster, not the wide backdrop');
  assert.equal(nowPlayingFor({ ids: ['media_player.shield'], entities: ents, roomName: 'Family Room', movie: { ...movie, poster: undefined } }).art, movie.backdrop);
  const yt = { 'media_player.shield': mp('media_player.shield', 'playing', { app_name: 'com.google.android.youtube.tv', media_title: 'Barstool College Football Show' }, 'SHIELD') };
  const y = nowPlayingFor({ ids: ['media_player.shield'], entities: yt, roomName: 'Family Room', movie: null, episodes: [] });
  assert.equal(y.title, 'Barstool College Football Show');
  assert.equal(y.sub, 'SHIELD \u00b7 YouTube');
  // A stale paused Plex session never renames what the TV is playing now.
  assert.equal(nowPlayingFor({ ids: ['media_player.shield'], entities: yt, roomName: 'Family Room', movie: { ...movie, state: 'paused' } }).title, 'Barstool College Football Show');
});

test('a show and a song at once: the show leads and the song is `also`; each alone has no `also`', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const tv = mp(SHIELD, 'playing', { app_name: 'com.edde746.plezy', media_title: 'x' }, 'Living Room TV');
  const echo = mp(ECHO, 'playing', { media_title: 'Midnight City', media_artist: 'M83, Other' });
  const both = nowPlayingFor({ ids: [ECHO, SHIELD], entities: { [SHIELD]: tv, [ECHO]: echo }, roomName: 'Living Room', episodes: [EPI] });
  assert.equal(both.kind, 'video');
  assert.equal(both.title, "Blue's Clues & You!");
  assert.equal(both.also.kind, 'music');
  assert.equal(both.also.id, ECHO);
  assert.equal(both.also.title, 'Midnight City');
  assert.equal(both.also.sub, 'M83');
  assert.equal(both.also.also, undefined);
  const song = nowPlayingFor({ ids: [ECHO, SHIELD], entities: { [SHIELD]: mp(SHIELD, 'off'), [ECHO]: echo }, roomName: 'Living Room' });
  assert.equal(song.kind, 'music');
  assert.equal(song.also, undefined);
  const paused = nowPlayingFor({ ids: [ECHO, SHIELD], entities: { [SHIELD]: tv, [ECHO]: { ...echo, state: 'paused' } }, roomName: 'Living Room', episodes: [EPI] });
  assert.equal(paused.also, undefined, 'a paused song is not shown');
});

test('rooms summary carries the episode and the song for the room; other rooms are untouched', async () => {
  const { roomsNowPlaying } = await load('room-media.js');
  const ents = { [SHIELD]: mp(SHIELD, 'on', { app_name: 'com.edde746.plezy', device_class: 'tv' }, 'Living Room TV'), [ECHO]: mp(ECHO, 'playing', { media_title: 'Midnight City', media_artist: 'M83' }) };
  const out = roomsNowPlaying({ rooms: [{ key: 'living_room', name: 'Living Room' }, { key: 'kitchen', name: 'Kitchen' }], entities: ents, episodes: [EPI] });
  assert.deepEqual(Object.keys(out), ['living_room']);
  assert.equal(out.living_room.sub, "S4 E3 \u00b7 Sage and Ginger's Baby Book");
  assert.equal(out.living_room.also.title, 'Midnight City');
});

test('a session\'s room key wins over the player name; with no key the name is compared', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = { [SHIELD]: mp(SHIELD, 'on', { app_name: 'com.edde746.plezy', device_class: 'tv' }, 'Living Room TV') };
  const keyed = { ...EPI, room: 'Plezy Box', roomKey: 'living_room' };
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents, roomKey: 'living_room', roomName: 'Living Room', episodes: [keyed] }).title, "Blue's Clues & You!", 'a client named something else still lands in its room');
  assert.equal(nowPlayingFor({ ids: [SHIELD], entities: ents, roomKey: 'living_room', roomName: 'Living Room', episodes: [{ ...EPI, roomKey: 'family_room' }] }), null, 'the key says another room, so not here even if the name matches');
});
