'use strict';
// v2.9.175: what is playing in a room (the strip on the open-room panel, the Rooms grid and /api/rooms/now-playing), a room's media
// players in Settings, and the per-panel switches for the full-screen Now Playing. Pure helpers and the mock home only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { cleanRoomConfig } = require('../lib/settings');
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });

test('a room uses its saved players; with none saved the defaults apply, and an emptied list means none', async () => {
  const { roomMediaIds, DEFAULT_MEDIA } = await load('room-media.js');
  assert.deepEqual(roomMediaIds('kitchen', undefined), ['media_player.kitchen_kitchen_echo_show_10']);
  assert.deepEqual(roomMediaIds('family_room', undefined), DEFAULT_MEDIA.family_room);
  assert.deepEqual(roomMediaIds('garage', undefined), []);
  assert.deepEqual(roomMediaIds('kitchen', [{ id: 'media_player.a' }, { id: 'media_player.a' }, { id: 'light.x' }, 'media_player.b']), ['media_player.a', 'media_player.b']);
  assert.deepEqual(roomMediaIds('kitchen', []), [], 'turned off on purpose');
  assert.deepEqual(Object.keys(DEFAULT_MEDIA), ['family_room', 'kitchen', 'living_room', 'office', 'basement', 'foyer', 'master_bedroom']);
});

test('settings keep a room\'s media players: media_player only, once each, an empty list kept, absent stays absent', () => {
  const c = cleanRoomConfig({
    a: { main: { lights: [] }, items: [], media: [{ id: 'media_player.tv' }, { id: 'media_player.tv' }, { id: 'light.x' }, { id: 'media_player.BAD' }, 'media_player.echo'] },
    b: { main: { lights: [] }, items: [], media: [] },
    c: { main: { lights: [] }, items: [] },
    d: { main: { lights: [] }, items: [], media: Array.from({ length: 40 }, (_, i) => ({ id: `media_player.m${i}` })) },
  });
  assert.deepEqual(c.a.media, [{ id: 'media_player.tv' }, { id: 'media_player.echo' }]);
  assert.deepEqual(c.b.media, []);
  assert.ok(!('media' in c.c));
  assert.equal(c.d.media.length, 12);
});

test('now playing for a room: video beats music, playing beats paused, anything paused stays hidden unless just paused from the strip', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = {
    'media_player.shield': mp('media_player.shield', 'playing', { device_class: 'tv', media_title: 'The Bling Ring', app_name: 'Plex', art: '/api/media/media_player.shield?v=1' }, 'Shield'),
    'media_player.echo': mp('media_player.echo', 'playing', { device_class: 'speaker', media_title: 'Song', media_artist: 'Artist A, Artist B' }, 'Echo'),
    'media_player.den': mp('media_player.den', 'paused', { device_class: 'receiver', media_title: 'Old' }, 'Denon'),
  };
  const v = nowPlayingFor({ ids: ['media_player.echo', 'media_player.shield', 'media_player.den'], entities: ents, roomName: 'Family Room' });
  assert.equal(v.id, 'media_player.shield');
  assert.equal(v.kind, 'video');
  assert.equal(v.title, 'The Bling Ring');
  assert.equal(v.sub, 'SHIELD · Plex');
  assert.equal(v.art, '/api/media/media_player.shield?v=1');
  const m = nowPlayingFor({ ids: ['media_player.echo', 'media_player.den'], entities: ents, roomName: 'Family Room' });
  assert.deepEqual([m.kind, m.title, m.sub, m.state], ['music', 'Song', 'Artist A', 'playing']);
  assert.equal(nowPlayingFor({ ids: ['media_player.den'], entities: ents, roomName: 'Family Room' }), null, 'paused music is not now playing');
  const pausedTv = { 'media_player.tv': mp('media_player.tv', 'paused', { device_class: 'tv', media_title: 'Old Movie' }, 'TV'), 'media_player.sb': mp('media_player.sb', 'standby', { device_class: 'tv' }, 'TV'), 'media_player.idle': mp('media_player.idle', 'idle', {}, 'Echo'), 'media_player.off': mp('media_player.off', 'off', { device_class: 'tv' }, 'TV') };
  assert.equal(nowPlayingFor({ ids: Object.keys(pausedTv), entities: pausedTv, roomName: 'X' }), null, 'paused, standby, idle and off show nothing');
  const held = nowPlayingFor({ ids: ['media_player.den'], entities: ents, roomName: 'X', hold: { id: 'media_player.den', until: Date.now() + 5000 } });
  assert.equal(held.state, 'paused', 'a player just paused from the strip stays to be resumed');
  assert.equal(nowPlayingFor({ ids: ['media_player.den'], entities: ents, roomName: 'X', hold: { id: 'media_player.den', until: Date.now() - 5 } }), null);
  assert.equal(nowPlayingFor({ ids: [], entities: ents }), null);
  assert.equal(nowPlayingFor({ ids: ['media_player.missing'], entities: ents }), null);
});

test('the Plex movie names a TV that gives no title, only for the room it is playing in', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const ents = { 'media_player.shield': mp('media_player.shield', 'playing', { device_class: 'tv', app_name: 'Plex' }, 'Shield') };
  const movie = { title: 'Heat', state: 'playing', room: 'Family Room', backdrop: '/api/luma/img/plex?p=1' };
  assert.equal(nowPlayingFor({ ids: ['media_player.shield'], entities: ents, roomName: 'Family Room', movie }).title, 'Heat');
  assert.equal(nowPlayingFor({ ids: ['media_player.shield'], entities: ents, roomName: 'Family Room', movie }).art, '/api/luma/img/plex?p=1');
  assert.equal(nowPlayingFor({ ids: ['media_player.shield'], entities: ents, roomName: 'Office', movie }).title, 'Plex');
});

test('/api/rooms/now-playing: one summary per room that has something playing, from Home Assistant states only', async () => {
  const s = await startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-175-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: F.withVacuums(F.withLiveShape(F.makeStateFixtures())) } });
  try {
    const r = await s.req({ path: '/api/rooms/now-playing' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.json.ok, true);
    const fam = r.json.rooms.family_room;
    assert.ok(fam, 'the Family Room has a player running in the mock home');
    assert.equal(fam.kind, 'video');
    assert.ok(!('kitchen' in r.json.rooms), 'an idle Echo is not now playing');
    s.mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { media_title: 'Blue', media_artist: 'Joni', device_class: 'speaker' } });
    for (let i = 0; i < 40; i++) { const j = (await s.req({ path: '/api/rooms/now-playing' })).json; if (j.rooms.kitchen) { assert.deepEqual([j.rooms.kitchen.kind, j.rooms.kitchen.title, j.rooms.kitchen.sub], ['music', 'Blue', 'Joni']); return; } await new Promise((x) => setTimeout(x, 50)); }
    assert.fail('kitchen never showed');
  } finally { await s.close(); }
});

test('panel preferences: the full-screen Now Playing is on unless this device turned it off', async () => {
  const store = new Map();
  global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const { overlayOn, setOverlay } = await load('panel-prefs.js');
    assert.equal(overlayOn('movie'), true);
    assert.equal(overlayOn('music'), true);
    setOverlay('music', false);
    assert.equal(overlayOn('music'), false);
    assert.equal(overlayOn('movie'), true, 'the two switches are separate');
    setOverlay('music', true);
    assert.equal(overlayOn('music'), true);
    assert.equal(store.size, 0, 'on is the absence of a setting');
    assert.equal(overlayOn('nonsense'), true);
  } finally { delete global.localStorage; }
});
