'use strict';
// Now Playing follows what is really heard: an Echo that is playing is the truth for its room, so its own title, artist and
// (server-proxied) picture are shown; the Spotify entity stands in only while it plays on that Echo, and never when it is idle,
// paused or playing somewhere else. Pure helpers over the entity map; nothing real is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const SPOT = 'media_player.family_room_bosley_spotify';
const DOT = 'media_player.family_room_echo_dot';
const LIVING = 'media_player.family_room_echo';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const STUDY = 'media_player.study';
const OFFICE = 'media_player.office_show_2';
// An Echo whose position the integration wrote just now (the server sends its epoch ms and age in seconds with every event).
const e = (id, state, attrs = {}) => ({ id, state, attrs: { media_title: '', ...(id === SPOT ? {} : { upd: Date.now(), age: 0 }), ...attrs } });
const load = () => import('../public/js/playing.js');

test('the live incident: the Spotify entity is idle with an old album, the Echo plays another song: the Echo\'s title, artist and art show', async () => {
  const { nowDevice } = await load();
  const map = {
    [SPOT]: e(SPOT, 'idle', { media_title: 'Winter Wonderland', media_artist: 'Dolly Parton', art: '/api/media/spotify?v=old' }),
    [DOT]: e(DOT, 'playing', { media_title: 'Teri Meri yaari', media_artist: 'Kishore Kumar', art: '/api/media/dot?v=live' }),
  };
  const d = nowDevice(map);
  assert.equal(d.id, DOT);
  assert.deepEqual([d.attrs.media_title, d.attrs.media_artist, d.attrs.art], ['Teri Meri yaari', 'Kishore Kumar', '/api/media/dot?v=live']);
  assert.match(d.attrs.art, /^\/api\/media\//, 'the art goes through the server like every other picture');
});

test('a paused or stale-playing Spotify entity that is not on the playing Echo never replaces it', async () => {
  const { nowDevice } = await load();
  const echo = e(DOT, 'playing', { media_title: 'Live Song', media_artist: 'Live Artist' });
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'paused', { media_title: 'Old', source: 'Family room Echo Dot' }), [DOT]: echo }).id, DOT);
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'playing', { media_title: 'Old', source: 'Kitchen Echo Show 10' }), [DOT]: echo }).id, DOT, 'playing, but on another device');
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'playing', { media_title: 'Old' }), [DOT]: echo }).id, DOT, 'no source at all');
});

test('the Spotify entity is used while it plays on the Echo that is playing (richer controls, same song)', async () => {
  const { nowDevice } = await load();
  const map = { [SPOT]: e(SPOT, 'playing', { media_title: 'Song', source: 'Family room Echo Dot' }), [DOT]: e(DOT, 'playing', { media_title: 'Song' }) };
  assert.equal(nowDevice(map).id, SPOT);
});

test('with no Echo playing: Spotify when it has something, else a paused Echo; nothing when nothing has a title', async () => {
  const { nowDevice } = await load();
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'paused', { media_title: 'Held' }) }).id, SPOT);
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'idle', { media_title: 'Stale' }), [LIVING]: e(LIVING, 'paused', { media_title: 'Paused here' }) }).id, LIVING);
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'idle', { media_title: 'Stale' }), [DOT]: e(DOT, 'idle') }), null);
});

test('Everywhere: a Spotify entity whose source names no single room covers the Echos only when several play', async () => {
  const { nowDevice } = await load();
  const two = { [SPOT]: e(SPOT, 'playing', { media_title: 'Song', source: 'Everywhere' }), [DOT]: e(DOT, 'playing', { media_title: 'Song' }), [LIVING]: e(LIVING, 'playing', { media_title: 'Song' }) };
  assert.equal(nowDevice(two).id, SPOT);
  const one = { [SPOT]: e(SPOT, 'playing', { media_title: 'Old', source: 'Everywhere' }), [DOT]: e(DOT, 'playing', { media_title: 'Live' }) };
  assert.equal(nowDevice(one).id, DOT);
});

test('the stale Kitchen incident: an Echo that says playing with an old title and a position written hours ago is not Now Playing', async () => {
  const { nowDevice, observe } = await load();
  const stale = e(KITCHEN, 'playing', { media_title: 'Winter Wonderland / Sleigh Ride', media_artist: 'Dolly Parton', upd: Date.now() - 7200000, age: 7200 });
  const sp = e(SPOT, 'paused', { media_title: 'Winter Wonderland', source: 'Kitchen Echo Show 10' });
  assert.equal(nowDevice({ [SPOT]: sp, [KITCHEN]: stale }).state, 'paused', 'only the paused Spotify entity is left, so nothing is playing');
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'idle'), [KITCHEN]: stale }), null);
  assert.equal(observe({ [SPOT]: e(SPOT, 'idle'), [KITCHEN]: stale }).playing, false);
});

test('an Echo whose position was written within the last minute is believed, until that minute runs out (the page is told when to look again)', async () => {
  const { nowDevice, observe } = await load();
  const echo = e(OFFICE, 'playing', { media_title: 'Fresh', upd: Date.now() - 20000, age: 20, rp: 20 });
  const map = { [SPOT]: e(SPOT, 'idle'), [OFFICE]: echo };
  assert.equal(nowDevice(map).id, OFFICE);
  const v = observe(map);
  assert.equal(v.playing, true);
  assert.ok(v.recheck > 30000 && v.recheck <= 40000, `recheck in ${v.recheck}`);
});

test('an Echo that reports no position time proves nothing the first time it is seen; once its position moves or it starts anew it is believed', async () => {
  const { nowDevice } = await load();
  const bare = (state, rp) => ({ id: STUDY, state, attrs: { media_title: 'No Stamp', ...(rp === undefined ? {} : { rp }) } });
  const map = (echo) => ({ [SPOT]: e(SPOT, 'idle'), [STUDY]: echo });
  assert.equal(nowDevice(map(bare('playing'))), null, 'first sight: nothing shows it moving');
  assert.equal(nowDevice(map(bare('playing', 10))).id, STUDY, 'the position moved: it is playing');
  assert.equal(nowDevice(map(bare('paused', 10))), null, 'first sight of a paused Echo with no stamp is leftover, not music');
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'idle'), [STUDY]: e(STUDY, 'paused', { media_title: 'Just paused' }) }).state, 'paused', 'a paused Echo with a fresh position stamp is still the last track');
});

test('the Spotify entity playing on a room needs no position proof, and a live Echo beats a stale one', async () => {
  const { nowDevice } = await load();
  const sp = e(SPOT, 'playing', { media_title: 'Song', source: 'Kitchen Echo Show 10' });
  const stale = e(KITCHEN, 'playing', { media_title: 'Old', upd: Date.now() - 600000, age: 600 });
  assert.equal(nowDevice({ [SPOT]: sp, [KITCHEN]: stale }).id, SPOT);
  const live = e(DOT, 'playing', { media_title: 'Live', rp: 3 });
  assert.equal(nowDevice({ [SPOT]: e(SPOT, 'idle'), [KITCHEN]: stale, [DOT]: live }).id, DOT);
});

test('the Living Room incident: a paused Echo left on "Blue\'s Clues & You Theme Song" (no position stamp) is not Music', async () => {
  const { nowDevice, observe } = await load();
  const echo = { id: LIVING, state: 'paused', attrs: { media_title: "Blue's Clues & You Theme Song", media_artist: "Blue's Clues & You", media_album_name: 'Recommendations from Spotify', pos: 14, dur: 93 } };
  const map = { [SPOT]: e(SPOT, 'idle'), [LIVING]: echo };
  assert.equal(nowDevice(map), null);
  assert.equal(observe(map).playing, false);
});
