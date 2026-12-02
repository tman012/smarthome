'use strict';
// v2.9.146: a finished track that Home Assistant still reports as 'playing' (the live incident: the Spotify entity,
// re-polled every ~30 s, said "Christmas In My Home Town" by Charley Pride was playing on the Living Room Echo with its
// position parked at 125 of 125 s; the Echo itself had last written 124 of 124 s 34 minutes earlier). Such a player is
// shown as paused on its last track and never counts as playing; live playback, radio streams and real track changes
// are untouched. Pure helpers over the entity map; nothing real is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const SPOT = 'media_player.family_room_bosley_spotify';
const LIVING = 'media_player.family_room_echo';
const load = () => import('../public/js/playing.js');
const CP = { media_title: 'Christmas In My Home Town', media_artist: 'Charley Pride' };

test('the live incident: Spotify parked at 2:05 / 2:05 and a 34-minute-old Echo position are not playing; the track shows as paused', async () => {
  const { nowDevice, observe } = await load();
  const map = {
    [SPOT]: { id: SPOT, state: 'playing', attrs: { ...CP, source: 'Living Room Echo', dur: 125, pos: 125, rp: 125, upd: Date.now(), age: 0 } },
    [LIVING]: { id: LIVING, state: 'playing', attrs: { ...CP, dur: 124, pos: 124, rp: 4, upd: Date.now() - 2040000, age: 2040 } },
  };
  const d = nowDevice(map);
  assert.ok(d, 'the last track is still named (Music shows it)');
  assert.equal(d.id, SPOT);
  assert.equal(d.state, 'paused', 'parked at the end on first sight: a finished track, not playing');
  assert.equal(d.ended, true);
  const v = observe(map);
  assert.equal(v.playing, false, 'Now Playing is not raised');
  assert.equal(v.start, false);
});

test('a live track reaching its end gets 20 seconds for the next track; the same track parked there afterwards is finished', async () => {
  const { ended } = await load();
  const id = 'media_player.test_end_1';
  const mk = (rp, title = 'A') => ({ id, state: 'playing', attrs: { media_title: title, dur: 180, rp, upd: Date.now(), age: 0 } });
  assert.equal(ended(mk(120), 1000), false, 'mid-track');
  assert.equal(ended(mk(180), 2000), false, 'just reached the end');
  assert.equal(ended(mk(180), 15000), false, '13 s at the end: still waiting for the next track');
  assert.equal(ended(mk(180), 23000), true, '21 s parked at the end: finished');
  assert.equal(ended(mk(2, 'B'), 24000), false, 'the next track arrives: playing again');
});

test('a position written long ago and run past the end is finished; a fresh one mid-track and a radio stream (no duration) are not', async () => {
  const { ended } = await load();
  assert.equal(ended({ id: 'media_player.t2', state: 'playing', attrs: { media_title: 'X', dur: 200, rp: 10, upd: 0, age: 600 } }, 5000), true);
  assert.equal(ended({ id: 'media_player.t3', state: 'playing', attrs: { media_title: 'X', dur: 200, rp: 10, upd: 0, age: 30 } }, 5000), false);
  assert.equal(ended({ id: 'media_player.t4', state: 'playing', attrs: { media_title: 'Radio', upd: 0, age: 9000 } }, 5000), false, 'no duration');
  assert.equal(ended({ id: 'media_player.t5', state: 'paused', attrs: { media_title: 'X', dur: 100, rp: 100, upd: 0, age: 900 } }, 5000), false, 'paused is never touched');
});

test('normal Spotify playback on the Living Room Echo still raises Now Playing', async () => {
  const { nowDevice } = await load();
  const map = {
    [SPOT]: { id: 'media_player.family_room_bosley_spotify', state: 'playing', attrs: { media_title: 'Jingle Bell Rock', media_artist: 'Bobby Helms', source: 'Living Room Echo', dur: 130, pos: 40, rp: 40, upd: Date.now(), age: 0 } },
    [LIVING]: { id: LIVING, state: 'playing', attrs: { media_title: 'Jingle Bell Rock', dur: 130, rp: 40, upd: Date.now(), age: 0 } },
  };
  const d = nowDevice(map);
  assert.equal(d.id, SPOT);
  assert.equal(d.state, 'playing');
});
