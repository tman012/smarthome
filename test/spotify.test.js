'use strict';
// Spotify on the server: capability gating, room -> Connect device mapping, the fallback to the Alexa path, the browse
// list, play_media only for items the server returned, the Denon rule on both paths, and the art host allowlist.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, parseAudio, ROOMS, DENON, VOLUME_ENTITIES, CONNECT, cleanTitle, spokenPlay, spokenTarget } = require('../lib/audio');
const { matchSource, artTarget, SPOTIFY, MAX_ITEMS } = require('../lib/spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');
const { startStack, waitFor } = require('./helpers');

const ECHO = Object.fromEntries(ROOMS.map((r) => [r.id, r.entity]));
const SRC_LIST = ['AUX1', 'AUX2', 'Blu-ray', 'Bluetooth', 'CBL/SAT', 'Game', 'HEOS Music', 'Media Player', 'Phono', 'Source', 'TV Audio', 'Tuner'];
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const DEVICES = ['Living Room Echo', 'Family room Echo Dot', 'Everywhere', 'Denon AVR-S760H'];
const quiet = { warn() {}, log() {}, error() {} };

const item = (n, extra = {}) => ({ title: `Mix ${n}`, media_class: 'playlist', media_content_id: `spotify:playlist:${n}`, media_content_type: 'spotify://playlist', can_play: true, can_expand: true, thumbnail: `/api/media_player_proxy/${SPOTIFY}?thumb=${n}`, ...extra });
const TREE = {
  top: { title: 'Spotify', can_play: false, can_expand: true, children: [
    { title: 'Playlists', media_content_id: 'spotify:playlists', media_content_type: 'spotify://pl', can_play: false, can_expand: true },
    { title: 'Recently played', media_content_id: 'spotify:recent', media_content_type: 'spotify://rec', can_play: false, can_expand: true },
  ] },
  'spotify:recent': { children: Array.from({ length: 12 }, (_, i) => item(i)) },
  'spotify:playlists': { children: [item(90)] },
};

function make({ spotify = 'active', features = ALL, devices = DEVICES, denon = true, state, echoStarts = true, onCall, audioOptions = {} } = {}) {
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, { state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });
  if (denon) states.set(DENON, { state: 'on', attributes: { source_list: SRC_LIST, source: 'Game', supported_features: 69004 } });
  if (spotify === 'shell') states.set(SPOTIFY, { state: 'idle', attributes: { supported_features: 2048, friendly_name: 'Bosley Spotify' } });
  else if (spotify) states.set(SPOTIFY, { state: state || 'paused', attributes: { supported_features: features, source_list: devices, friendly_name: 'Bosley Spotify', media_title: 'T' } });
  const calls = []; const commands = [];
  const ha = {
    states, calls, commands, redact: (x) => x,
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command(msg) {
      commands.push(msg);
      if (msg.type !== 'media_player/browse_media') throw new Error('nope');
      const node = msg.media_content_id === undefined ? TREE.top : TREE[msg.media_content_id];
      if (!node) throw new Error('not found');
      return node;
    },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (onCall) await onCall(ha, domain, service, payload);
      const sp = states.get(SPOTIFY);
      if (payload.entity_id === SPOTIFY && sp) {
        if (service === 'select_source') states.set(SPOTIFY, { state: sp.state, attributes: { ...sp.attributes, source: payload.source } });
        if (service === 'media_play' || service === 'play_media') states.set(SPOTIFY, { state: 'playing', attributes: sp.attributes });
        if (service === 'media_pause') states.set(SPOTIFY, { state: 'paused', attributes: sp.attributes });
      }
      if (echoStarts) {
        const on = (list) => { for (const r of list) states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644 | 16384 | 1 | 32, friendly_name: r.name } }); };
        const src = (states.get(SPOTIFY) || { attributes: {} }).attributes.source;
        if (payload.entity_id === SPOTIFY && (service === 'media_play' || service === 'play_media')) on(src === 'Everywhere' ? ROOMS : ROOMS.filter((r) => CONNECT[r.entity] === src));
        if (domain === 'alexa_devices' && payload.text_command !== 'stop') on(/on Spotify everywhere$|^play Spotify everywhere$/.test(payload.text_command) ? ROOMS : ROOMS.filter((r) => `dev-${r.id}` === payload.device_id));
      }
      if (payload.entity_id === DENON && service === 'select_source') states.set(DENON, { state: 'on', attributes: { ...states.get(DENON).attributes, source: payload.source } });
    },
  };
  return { ha, audio: createAudio({ ha, log: quiet, retries: 3, retryMs: 1, ...audioOptions }) };
}
const seq = (ha) => ha.calls.map((c) => `${c.domain}.${c.service}${c.payload.text_command ? `:${c.payload.text_command}` : ''}${c.payload.source ? `:${c.payload.source}` : ''}`);
const spseq = (ha) => seq(ha).filter((x) => !x.startsWith('alexa_devices'));
const alexa = (ha) => ha.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.payload.text_command);

test('the idle shell (SELECT_SOURCE only, no source list) leaves Play on the Alexa path and exposes nothing', async () => {
  const { ha, audio } = make({ spotify: 'shell' });
  assert.deepEqual(await audio.play('everywhere'), { ok: true });
  assert.deepEqual(alexa(ha), ['play Spotify everywhere']);
  assert.equal(ha.calls.some((c) => c.payload.entity_id === SPOTIFY), false, 'Spotify untouched');
  assert.deepEqual(await audio.spotify.browse(), []);
  assert.deepEqual(ha.commands.filter((c) => c.type === 'media_player/browse_media'), [], 'no browse without the bit');
  assert.equal((await audio.handle({ action: 'spotify_play', item: 'abcdef012345', room: null })).status, 400);
  assert.equal((await audio.transport(SPOTIFY, 'next')).status, 409);
  const kitchen = make({ spotify: 'shell' });
  assert.deepEqual(await kitchen.audio.play('kitchen'), { ok: true });
  assert.deepEqual(alexa(kitchen.ha), ['play music on Kitchen Echo Show 10']);
});

test('an unavailable Spotify entity, or one with an empty source list, also falls back to Alexa', async () => {
  const gone = make({ spotify: null });
  await gone.audio.play('office');
  assert.deepEqual(alexa(gone.ha), ['play music on Office Echo Show 8']);
  const empty = make({ devices: [] });
  await empty.audio.play('office');
  assert.deepEqual(alexa(empty.ha), ['play music on Office Echo Show 8']);
  const dead = make({ state: 'unavailable' });
  await dead.audio.play('everywhere');
  assert.deepEqual(alexa(dead.ha), ['play Spotify everywhere']);
});

test('names match case- and punctuation-insensitively, exact first, then contains', () => {
  assert.equal(matchSource(['Kitchen', 'LIVING-ROOM echo!'], ['Living Room Echo']), 'LIVING-ROOM echo!');
  assert.equal(matchSource(['Family Room Echo Dot Group', 'Family room echo dot'], ['Family room Echo Dot']), 'Family room echo dot', 'exact beats contains');
  assert.equal(matchSource(['Family Room Echo Dot Group'], ['Family room Echo Dot']), 'Family Room Echo Dot Group');
  assert.equal(matchSource(['Living Room Echo Dot (2nd Gen)'], ['Living Room Echo']), 'Living Room Echo Dot (2nd Gen)');
  assert.equal(matchSource(['Phone', 'Echo'], ['Kitchen Echo Show 10']), null, 'a short generic name is not a match');
  assert.equal(matchSource(['Phone'], ['Everywhere']), null);
  assert.equal(matchSource([], ['Everywhere']), null);
  assert.equal(matchSource(undefined, ['Everywhere']), null);
  assert.equal(matchSource(['everywhere'], ['Living Room Echo', 'Everywhere']), 'everywhere', 'any candidate name, exact first');
});

test('an active session maps the picked room to a Connect device: select_source, then media_play when it is not playing', async () => {
  const one = make({ denon: false });
  assert.deepEqual(await one.audio.play('living_room'), { ok: true });
  assert.deepEqual(spseq(one.ha), ['media_player.select_source:Living Room Echo', 'media_player.media_play']);
  assert.deepEqual(one.ha.calls[0].payload, { entity_id: SPOTIFY, source: 'Living Room Echo' });
  assert.deepEqual(alexa(one.ha), ['play Spotify'], 'one Alexa kick to that Echo, sent with the transfer');

  const every = make({ denon: false });
  await every.audio.play('everywhere');
  assert.deepEqual(seq(every.ha), ['media_player.select_source:Everywhere', 'media_player.media_play']);

  const playing = make({ denon: false, state: 'playing' });
  await playing.audio.play('everywhere');
  assert.deepEqual(seq(playing.ha), ['media_player.select_source:Everywhere'], 'already playing: no media_play');

  const noPlay = make({ denon: false, features: ALL & ~16384 });
  await noPlay.audio.play('everywhere');
  assert.deepEqual(seq(noPlay.ha), ['media_player.select_source:Everywhere'], 'no PLAY bit: no media_play');
});

test('the explicit Connect name map is primary; a normalized match is only the fallback; it covers exactly the five Echos', async () => {
  assert.deepEqual(Object.keys(CONNECT).sort(), ROOMS.map((r) => r.entity).sort());
  assert.deepEqual(CONNECT, {
    'media_player.family_room_echo_dot': 'Family room Echo Dot', 'media_player.family_room_echo': 'Living Room Echo',
    'media_player.kitchen_kitchen_echo_show_10': 'Kitchen Echo Show 10', 'media_player.office_show_2': 'Office Echo Show 8', 'media_player.study': 'Basement Echo Dot',
  });
  const decoys = ['living-room echo', 'LIVING ROOM ECHO!', 'Living Room Echo'];
  const { ha, audio } = make({ denon: false, devices: decoys });
  await audio.play('living_room');
  assert.equal(ha.calls[0].payload.source, 'Living Room Echo', 'the listed exact name wins over earlier look-alikes');
  for (const r of ROOMS) {
    const m = make({ denon: false, devices: ['Phone', CONNECT[r.entity]] });
    await m.audio.play(r.id);
    assert.equal(m.ha.calls[0].payload.source, CONNECT[r.entity], r.id);
  }
  const fb = make({ denon: false, devices: ['living-room ECHO'] });
  await fb.audio.play('living_room');
  assert.equal(fb.ha.calls[0].payload.source, 'living-room ECHO', 'fallback: normalized match');
});

test('Everywhere uses select_source when an Everywhere source appears, and Alexa text otherwise', async () => {
  const absent = make({ denon: false, devices: ['Living Room Echo', 'Kitchen Echo Show 10'] });
  await absent.audio.play('everywhere');
  assert.deepEqual(seq(absent.ha), ['alexa_devices.send_text_command:play Spotify everywhere'], 'no selection: the plain command');
  assert.equal(absent.ha.calls.some((c) => c.payload.entity_id === SPOTIFY), false);

  const appears = make({ denon: false, devices: ['Living Room Echo'] });
  await appears.audio.play('everywhere');
  assert.equal(alexa(appears.ha).length, 1);
  appears.ha.states.set(SPOTIFY, { state: 'paused', attributes: { ...appears.ha.states.get(SPOTIFY).attributes, source_list: ['Living Room Echo', 'everywhere'] } });
  appears.ha.calls.length = 0;
  await appears.audio.play('everywhere');
  assert.deepEqual(seq(appears.ha), ['media_player.select_source:everywhere', 'media_player.media_play'], 'picked up as soon as the source is listed');

  const near = make({ denon: false, devices: ['Everywhere Else', 'Everywhere speakers'] });
  await near.audio.play('everywhere');
  assert.deepEqual(alexa(near.ha), ['play Spotify everywhere'], 'Everywhere is an exact name, not a contains match');
});

test('spoken Alexa commands name the cleaned title, never raw catalog junk, and <script> is stripped', () => {
  const dirty = "Daily Mix 1 <script>alert('x')</script> & Co; rm -rf /";
  assert.equal(spokenPlay({ title: dirty, kind: 'playlist' }), 'play Daily Mix 1 script alert script and Co rm rf on Spotify');
  assert.equal(spokenTarget({ title: dirty, kind: 'playlist' }, null, null), 'play Daily Mix 1 script alert script and Co rm rf on Spotify everywhere');
  assert.doesNotMatch(spokenPlay({ title: dirty, kind: 'playlist' }), /<|>|alert\('x'\)|rm -rf/);
  assert.equal(spokenTarget({ title: 'Reindeer Boogie', sub: 'Peanuts Faircloth', kind: 'track' }, null, null), 'play Reindeer Boogie by Peanuts Faircloth on Spotify everywhere');
  const family = ROOMS.find((r) => r.id === 'family_room');
  assert.equal(spokenTarget({ title: 'Reindeer Boogie', sub: 'Peanuts Faircloth', kind: 'track' }, family, null), 'play Reindeer Boogie by Peanuts Faircloth on Spotify on Family room Echo Dot');
  assert.equal(spokenPlay({ title: 'Thanksgiving Acoustic', sub: '12172177173', kind: 'playlist' }), 'play Thanksgiving Acoustic on Spotify');
  assert.equal(cleanTitle('A'.repeat(200)).length, 60);
  assert.equal(cleanTitle('**'), '');
});

test('a selection on Everywhere without an Everywhere source and without a Web API sign-in: the cleaned title is spoken, and the group starts from that command', async () => {
  const { ha, audio } = make({ denon: false, devices: ['Living Room Echo'], audioOptions: { windowMs: 300, deviceWaitMs: 100 } });
  ha.command = async (msg) => (msg.media_content_id === undefined
    ? { children: [item(1, { title: "Daily Mix 1 <script>alert('x')</script> & Co; rm -rf /" }), item(2, { title: '日本語 Mix' })] }
    : (() => { throw new Error('nope'); })());
  const list = await audio.spotify.browse();
  ha.calls.length = 0;
  const r = await audio.handle({ action: 'spotify_play', item: list[0].key, room: 'everywhere' });
  assert.deepEqual(r, { ok: true, playing: true });
  const said = ha.calls.filter((c) => c.service === 'send_text_command').map((c) => c.payload.text_command);
  assert.deepEqual(said, ['play Daily Mix 1 scriptalert script and Co rm rf on Spotify everywhere']);
  assert.doesNotMatch(JSON.stringify(ha.calls), /<script>|alert\('x'\)|rm -rf \//);
  assert.equal(cleanTitle('A'.repeat(200)).length, 60);
  assert.equal(cleanTitle('**'), '');
});

test('a selection on Everywhere with an Everywhere source transfers and plays the item; the Denon follows', async () => {
  const via = make();
  const l1 = await via.audio.spotify.browse();
  via.ha.calls.length = 0;
  await via.audio.handle({ action: 'spotify_play', item: l1[0].key, room: 'everywhere' });
  assert.deepEqual(seq(via.ha), ['media_player.select_source:CBL/SAT', 'media_player.select_source:Everywhere', 'media_player.play_media']);
});

test('a room with no matching Connect device falls back to the Alexa text command', async () => {
  const { ha, audio } = make({ denon: false });
  assert.deepEqual(await audio.play('kitchen'), { ok: true });
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:play music on Kitchen Echo Show 10']);
});

test('the Denon goes to CBL/SAT for Everywhere and the Family room Echo Dot on the Spotify path, and is left alone otherwise', async () => {
  const fam = make();
  await fam.audio.play('family_room');
  assert.deepEqual(seq(fam.ha).filter((x) => !x.startsWith('alexa')), ['media_player.select_source:CBL/SAT', 'media_player.select_source:Family room Echo Dot', 'media_player.media_play'], 'the receiver first, then the transfer');

  const every = make();
  await every.audio.play('everywhere');
  assert.deepEqual(seq(every.ha), ['media_player.select_source:CBL/SAT', 'media_player.select_source:Everywhere', 'media_player.media_play']);

  const living = make();
  await living.audio.play('living_room');
  assert.equal(living.ha.calls.some((c) => c.payload.entity_id === DENON), false);

  const fallback = make({ devices: ['Phone'] });
  await fallback.audio.play('family_room');
  assert.deepEqual(seq(fallback.ha), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play music on Family room Echo Dot'], 'still applies on the Alexa path');
});

test('Stop after a Spotify Play pauses Spotify and puts the Denon back on Game (v2.9.13): no turn_off', async () => {
  const { ha, audio } = make();
  await audio.play('everywhere');
  ha.calls.length = 0;
  assert.deepEqual(await audio.stop('everywhere'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_pause', 'media_player.select_source:Game']);

  const paused = make();
  await paused.audio.play('everywhere');
  paused.ha.states.set(SPOTIFY, { state: 'paused', attributes: paused.ha.states.get(SPOTIFY).attributes });
  paused.ha.calls.length = 0;
  await paused.audio.stop('everywhere');
  assert.deepEqual(seq(paused.ha), ['media_player.select_source:Game'], 'already paused: nothing to pause, and the receiver still goes back to Game');

  const sole = make({ denon: false, state: 'playing' });
  await sole.audio.stop('everywhere');
  assert.deepEqual(seq(sole.ha), ['media_player.media_pause'], 'Spotify playing with no session: pause it');
  for (const x of [ha, paused.ha, sole.ha]) assert.equal(x.calls.some((c) => c.service === 'turn_off'), false);
});

test('browse runs only with BROWSE_MEDIA, reads the recently played folder, caps the list, and never shows ids or source URLs', async () => {
  const { ha, audio } = make();
  const list = await audio.spotify.browse();
  assert.equal(list.length, MAX_ITEMS);
  assert.deepEqual(ha.commands.map((c) => [c.type, c.media_content_id]), [['media_player/browse_media', undefined], ['media_player/browse_media', 'spotify:recent']]);
  const pub = audio.spotify.publicList(list);
  assert.deepEqual(Object.keys(pub[0]).sort(), ['key', 'thumb', 'title']);
  assert.match(pub[0].thumb, /^\/api\/spotify\/thumb\/[0-9a-f]{12}$/);
  const text = JSON.stringify(pub);
  assert.equal(text.includes('spotify:'), false);
  assert.equal(text.includes('media_player_proxy'), false);
  await audio.spotify.browse();
  assert.equal(ha.commands.length, 2, 'cached for a moment');

  const noBit = make({ features: ALL & ~131072 });
  assert.deepEqual(await noBit.audio.spotify.browse(), []);
  assert.equal(noBit.ha.commands.length, 0);

  const flat = make();
  flat.ha.command = async () => ({ children: [item(1), item(2, { can_play: false })] });
  assert.equal((await flat.audio.spotify.browse()).length, 1, 'top-level playable items when there is no folder');
});

test('play_media only takes an item the server returned, needs PLAY_MEDIA, and transfers to the picked room first', async () => {
  const { ha, audio } = make({ denon: false, audioOptions: { deviceWaitMs: 100 } });
  assert.equal((await audio.handle({ action: 'spotify_play', item: 'deadbeef0000', room: null })).status, 400, 'never browsed');
  const list = await audio.spotify.browse();
  ha.calls.length = 0;
  assert.deepEqual(await audio.handle({ action: 'spotify_play', item: list[2].key, room: 'living_room' }), { ok: true, playing: true });
  assert.deepEqual(spseq(ha), ['media_player.select_source:Living Room Echo', 'media_player.play_media']);
  assert.deepEqual(alexa(ha), [], 'no Alexa kick once the transfer and play_media went through');
  assert.deepEqual(ha.calls.find((c) => c.service === 'play_media').payload, { entity_id: SPOTIFY, media_content_id: 'spotify:playlist:2', media_content_type: 'spotify://playlist' });

  ha.calls.length = 0;
  await audio.handle({ action: 'spotify_play', item: list[0].key, room: null });
  assert.deepEqual(seq(ha), ['media_player.play_media'], 'no room picked: play where it is');
  ha.calls.length = 0;
  await audio.handle({ action: 'spotify_play', item: list[0].key, room: 'kitchen' });
  const k = (svc) => ha.calls.findIndex((c) => c.service === svc);
  assert.ok(k('play_media') === -1 || (k('send_text_command') !== -1 && k('send_text_command') < k('play_media')), 'room without a Connect device: play_media only after the wake started an Echo');
  assert.ok(ha.calls.filter((c) => c.service === 'send_text_command').every((c) => /^(stop|play Spotify( on .+)?|play .+ on Spotify( everywhere| on .+)?)$/.test(c.payload.text_command)));
  assert.ok(ha.calls.filter((c) => c.service === 'send_text_command' && c.payload.text_command !== 'stop').every((c) => /Kitchen Echo Show 10/.test(c.payload.text_command)));

  const noBit = make({ features: ALL & ~512 });
  const l2 = await noBit.audio.spotify.browse();
  assert.equal((await noBit.audio.handle({ action: 'spotify_play', item: l2[0].key, room: null })).status, 409);
  assert.equal(noBit.ha.calls.length, 0);
});

test('play_media on Everywhere or the Family room Echo Dot puts the Denon on CBL/SAT first', async () => {
  const { ha, audio } = make();
  const list = await audio.spotify.browse();
  ha.calls.length = 0;
  await audio.handle({ action: 'spotify_play', item: list[0].key, room: 'everywhere' });
  assert.deepEqual(seq(ha), ['media_player.select_source:CBL/SAT', 'media_player.select_source:Everywhere', 'media_player.play_media']);
});

test('transport on Spotify follows the advertised bits, re-read on every call', async () => {
  const { ha, audio } = make({ features: 2048 | 131072 });
  assert.equal((await audio.transport(SPOTIFY, 'pause')).status, 409);
  assert.equal((await audio.transport(SPOTIFY, 'previous')).status, 409);
  ha.states.set(SPOTIFY, { state: 'playing', attributes: { supported_features: ALL, source_list: DEVICES } });
  assert.deepEqual(await audio.transport(SPOTIFY, 'previous'), { ok: true });
  assert.deepEqual(await audio.transport(SPOTIFY, 'next'), { ok: true });
  assert.deepEqual(await audio.transport(SPOTIFY, 'play_pause'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_previous_track', 'media_player.media_next_track', 'media_player.media_play_pause']);
});

test('the parser: Spotify transport only on the Spotify entity; play items are 12 hex characters; no free text', () => {
  const key = 'abcdef012345';
  assert.deepEqual(parseAudio({ action: 'transport', entity: SPOTIFY, command: 'previous' }), { action: 'transport', entity: SPOTIFY, command: 'previous' });
  assert.deepEqual(parseAudio({ action: 'transport', entity: ECHO.kitchen, command: 'previous' }), { action: 'transport', entity: ECHO.kitchen, command: 'previous' }, 'Echos take previous too');
  assert.equal(parseAudio({ action: 'transport', entity: 'media_player.living_room_tv', command: 'next' }), null);
  assert.equal(parseAudio({ action: 'transport', entity: SPOTIFY, command: 'stop' }), null);
  assert.equal(parseAudio({ action: 'volume', entity: SPOTIFY, level: 0.2 }), null, 'Spotify Connect volume is separate: sliders are the Echos');
  assert.equal(VOLUME_ENTITIES.includes(SPOTIFY), false);
  assert.deepEqual(parseAudio({ action: 'spotify_play', item: key }), { action: 'spotify_play', item: key, room: null });
  assert.deepEqual(parseAudio({ action: 'spotify_play', item: key, room: 'everywhere' }), { action: 'spotify_play', item: key, room: 'everywhere' });
  for (const bad of [
    { action: 'spotify_play' }, { action: 'spotify_play', item: 'spotify:playlist:1' }, { action: 'spotify_play', item: key, room: 'garage' },
    { action: 'spotify_play', item: key, room: 'everywhere', media_content_id: 'x' }, { action: 'spotify_play', item: 5 }, { action: 'spotify_play', item: key.toUpperCase() },
    { action: 'spotify_play', item: key, source: 'Everywhere' }, { action: 'select_source', source: 'Everywhere' },
    { action: 'spotify_play', item: key, room: 'everywhere', text: 'play something else' }, { action: 'spotify_play', item: key, title: 'Mix 1' },
    { action: 'play', room: 'everywhere', text_command: 'play x' }, { action: 'play', room: 'play music on Everywhere' },
  ]) assert.equal(parseAudio(bad), null, JSON.stringify(bad));
});

test('art targets: i.scdn.co over https and Home Assistant proxy paths only', () => {
  const ha = 'http://ha.local:8123';
  assert.deepEqual(artTarget('https://i.scdn.co/image/abc', ha), { url: 'https://i.scdn.co/image/abc' });
  assert.deepEqual(artTarget('https://mosaic.scdn.co/640/abc', ha), { url: 'https://mosaic.scdn.co/640/abc' });
  assert.deepEqual(artTarget('https://image-cdn-ak.spotifycdn.com/image/abc', ha), { url: 'https://image-cdn-ak.spotifycdn.com/image/abc' });
  for (const h of ['seeded-session-images.scdn.co', 'dailymix-images.scdn.co', 'thisis-images.scdn.co', 'image-cdn-fa.spotifycdn.com', 'wrapped-images.spotifycdn.com']) assert.deepEqual(artTarget(`https://${h}/x`, ha), { url: `https://${h}/x` }, h);
  assert.deepEqual(artTarget('/api/media_player_proxy/x?token=t', ha), { path: '/api/media_player_proxy/x?token=t' });
  assert.deepEqual(artTarget('http://ha.local:8123/api/media_player_proxy/x?a=1', ha), { path: '/api/media_player_proxy/x?a=1' });
  for (const bad of [
    'http://i.scdn.co/image/abc', 'https://i.scdn.co.evil.example/a', 'https://evil.example/i.scdn.co', 'https://scdn.co.evil.example/x', 'https://scdn.co/x', 'https://image-cdn-ak.spotifycdn.com.evil.example/x', 'https://spotifycdn.com/x', 'https://i.scdn.co:8443/a',
    'https://user@i.scdn.co/a', 'https://127.0.0.1/a', 'https://localhost/a', '//evil.example/a', '/etc/passwd', '/api/../etc', 'http://ha.local:8123/other', 'http://other:8123/api/x',
    'file:///etc/passwd', 'javascript:alert(1)', '', null, undefined, 5,
  ]) assert.equal(artTarget(bad, ha), null, String(bad));
});

async function stack(mode, opts) {
  const s = await startStack({ mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), mode, opts) } });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const lan = { Host: '192.168.1.62:5091' };
  return { s, lan, get: (path) => s.req({ path, headers: lan }), post: (path, body) => s.req({ method: 'POST', path, headers: lan, body }) };
}

test('the model shows Spotify capabilities from the live bits, and only the ones advertised', async () => {
  const shell = await stack('shell');
  const active = await stack('playing');
  try {
    const sv = shell.s.app.model.built.entities[SPOTIFY].attrs;
    assert.equal(sv.caps.browse, undefined);
    assert.equal(sv.caps.playMedia, undefined);
    assert.equal(sv.caps.volume, false);
    assert.equal(sv.caps.source, false);
    const full = active.s.app.model.built.entities[SPOTIFY];
    const av = full.attrs;
    assert.deepEqual([av.caps.browse, av.caps.playMedia, av.caps.volume, av.caps.prev, av.caps.next, av.caps.pauseBit, av.caps.playBit], [true, true, true, true, true, true, true]);
    assert.match(av.art, /^\/api\/media\/media_player\.family_room_bosley_spotify\?v=/);
    assert.equal(JSON.stringify(full).includes('fixturetoken'), false);
    assert.equal(JSON.stringify(full).includes('entity_picture'), false);
    active.s.mock.setState(SPOTIFY, { attributes: { supported_features: 2048 } });
    await waitFor(() => active.s.app.model.built.entities[SPOTIFY].attrs.caps.browse === undefined);
  } finally { await shell.s.close(); await active.s.close(); }
});

test('/api/spotify/browse is empty on the shell and returns keys, titles and proxied thumbnails when active', async () => {
  const shell = await stack('shell');
  const active = await stack('playing');
  try {
    assert.deepEqual((await shell.get('/api/spotify/browse')).json, { ok: true, items: [] });
    assert.deepEqual(shell.s.mock.browseCalls, []);
    const r = await active.get('/api/spotify/browse');
    assert.equal(r.status, 200);
    assert.equal(r.json.items.length, MAX_ITEMS);
    assert.deepEqual(active.s.mock.browseCalls.map((c) => c.media_content_id), [undefined, 'spotify:recent']);
    assert.equal(r.headers['cache-control'], 'no-store');
    const text = JSON.stringify(r.json);
    assert.equal(text.includes('spotify:'), false);
    assert.equal(text.includes('fixturetoken'), false);
    const t = await active.get(r.json.items[0].thumb);
    assert.equal(t.status, 200);
    assert.match(t.headers['content-type'], /^image\//);
    assert.equal((await active.get('/api/spotify/thumb/000000000000')).status, 404);
    assert.equal((await active.get('/api/spotify/thumb/..%2f..%2fetc')).status, 404);
  } finally { await shell.s.close(); await active.s.close(); }
});

test('/api/audio spotify_play: unknown ids are rejected before Home Assistant; a browsed item plays after the transfer', async () => {
  const { s, post, get } = await stack('paused');
  try {
    s.mock.calls.length = 0;
    for (const body of [{ action: 'spotify_play', item: '0123456789ab' }, { action: 'spotify_play', item: 'spotify:playlist:recent0' }, { action: 'spotify_play', item: '0123456789ab', media_content_id: 'spotify:playlist:recent0' }]) {
      assert.equal((await post('/api/audio', body)).status, 400);
    }
    assert.deepEqual(s.mock.calls, []);
    const key = (await get('/api/spotify/browse')).json.items[1].key;
    const r = await post('/api/audio', { action: 'spotify_play', item: key, room: 'living_room' });
    assert.equal(r.status, 200);
    const mine = s.mock.calls.filter((c) => c.domain !== 'alexa_devices');
    assert.deepEqual(mine.map((c) => `${c.domain}.${c.service}`), ['media_player.select_source', 'media_player.play_media']);
    assert.equal(s.mock.calls.filter((c) => c.domain === 'alexa_devices').length, 0, 'no kick');
    assert.deepEqual(mine[0].data, { entity_id: SPOTIFY, source: 'Living Room Echo' });
    assert.deepEqual(mine[1].data, { entity_id: SPOTIFY, media_content_id: 'spotify:playlist:recent1', media_content_type: 'spotify://playlist' });
    await waitFor(() => s.mock.states.get(SPOTIFY).state === 'playing');
  } finally { await s.close(); }
});

test('/api/service select_source on Spotify must name a device from its current source list', async () => {
  const { s, post } = await stack('paused');
  try {
    s.mock.calls.length = 0;
    const call = (source) => post('/api/service', { domain: 'media_player', service: 'select_source', entity_id: SPOTIFY, data: { source } });
    assert.equal((await call('Not a device')).status, 400);
    assert.deepEqual(s.mock.calls, []);
    assert.equal((await call('Everywhere')).status, 200);
    assert.equal(s.mock.calls.length, 1);
    assert.equal((await post('/api/service', { domain: 'media_player', service: 'play_media', entity_id: SPOTIFY, data: { media_content_id: 'x', media_content_type: 'y' } })).status, 403, 'play_media is not in the generic allowlist');
  } finally { await s.close(); }
});

test('the art proxy fetches Spotify art from i.scdn.co or Home Assistant only, and never follows or reaches anything else', async () => {
  const { s, get } = await stack('playing');
  const real = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url, opts) => {
    if (!/i\.scdn\.co|evil/.test(String(url))) return real(url, opts);
    fetched.push([String(url), opts && opts.redirect]);
    return new Response(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
  };
  try {
    const path = `/api/media/${SPOTIFY}`;
    s.mock.setState(SPOTIFY, { attributes: { entity_picture: 'https://i.scdn.co/image/ab67616d0000b273abc', entity_picture_local: undefined } });
    await waitFor(() => s.app.ha.states.get(SPOTIFY).attributes.entity_picture.startsWith('https://i.scdn'));
    assert.equal((await get(path)).status, 200);
    assert.deepEqual(fetched, [['https://i.scdn.co/image/ab67616d0000b273abc', 'error']], 'redirects are refused');
    fetched.length = 0;
    for (const bad of ['https://evil.example/a.png', 'https://i.scdn.co.evil.example/a.png', 'http://i.scdn.co/a.png', 'https://i.scdn.co:444/a.png', 'https://scdn.co.evil.example/a.png']) {
      s.mock.setState(SPOTIFY, { attributes: { entity_picture: bad } });
      await waitFor(() => s.app.ha.states.get(SPOTIFY).attributes.entity_picture === bad);
      assert.equal((await get(path)).status, 404, bad);
    }
    assert.deepEqual(fetched, []);
    s.mock.setState(SPOTIFY, { attributes: { entity_picture: `/api/media_player_proxy/${SPOTIFY}?token=fixturetoken&cache=9` } });
    await waitFor(() => s.app.ha.states.get(SPOTIFY).attributes.entity_picture.includes('cache=9'));
    const ok = await get(path);
    assert.equal(ok.status, 200);
    assert.match(ok.headers['cache-control'], /^private/);
  } finally { globalThis.fetch = real; await s.close(); }
});

test('playlist thumbnails from Spotify\'s playlist hosts load through the thumb proxy; a host outside Spotify is refused and logged once, by host only', async () => {
  const hosts = ['https://mosaic.scdn.co/640/', 'https://image-cdn-ak.spotifycdn.com/image/', 'https://seeded-session-images.scdn.co/v1/', 'https://evil.example/'];
  const idx = (c) => Number(String(c.media_content_id).replace(/\D/g, ''));
  const s = await startStack({ mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'paused'), browseThumb: (t, c) => `${hosts[idx(c) % 4]}abc?token=SECRET-HA-TOKEN` } });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const get = (path) => s.req({ path, headers: { Host: '192.168.1.62:5091' } });
  const real = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url, opts) => {
    if (!/scdn\.co|spotifycdn\.com|evil/.test(String(url))) return real(url, opts);
    fetched.push(new URL(String(url)).hostname);
    return new Response(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
  };
  try {
    const items = (await get('/api/spotify/library/playlists')).json.items;
    assert.equal(items.length, 6);
    const status = [];
    for (const it of items) status.push((await get(it.thumb)).status);
    assert.deepEqual(status, [200, 200, 200, 404, 200, 200]);
    assert.deepEqual([...new Set(fetched)].sort(), ['image-cdn-ak.spotifycdn.com', 'mosaic.scdn.co', 'seeded-session-images.scdn.co']);
    await get(items[3].thumb);
    const refused = s.logs.filter((x) => /art not fetched/.test(x));
    assert.equal(refused.length, 1, 'logged once');
    assert.match(refused[0], /host evil\.example is not an allowed art source/);
    assert.doesNotMatch(s.logs.join('\n'), /SECRET-HA-TOKEN|abc/);
    assert.doesNotMatch(JSON.stringify(items), /scdn|spotifycdn|evil|SECRET-HA-TOKEN/);
  } finally { globalThis.fetch = real; await s.close(); }
});

test('previous restarts the song past three seconds or where there is no previous track, and goes back otherwise', async () => {
  const { ha, audio } = make({ features: ALL | 2 });
  const at = new Date().toISOString();
  ha.states.set(SPOTIFY, { state: 'paused', attributes: { supported_features: ALL | 2, source_list: DEVICES, media_position: 42, media_position_updated_at: at } });
  assert.deepEqual(await audio.transport(SPOTIFY, 'previous'), { ok: true });
  ha.states.set(SPOTIFY, { state: 'paused', attributes: { supported_features: ALL | 2, source_list: DEVICES, media_position: 1, media_position_updated_at: at } });
  assert.deepEqual(await audio.transport(SPOTIFY, 'previous'), { ok: true });
  ha.states.set(SPOTIFY, { state: 'paused', attributes: { supported_features: (ALL | 2) & ~16, source_list: DEVICES, media_position: 1, media_position_updated_at: at } });
  assert.deepEqual(await audio.transport(SPOTIFY, 'previous'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_seek', 'media_player.media_previous_track', 'media_player.media_seek']);
});

test('resuming Spotify on the Family Room Connect device (or Everywhere) readies the receiver first; on another device it does not', async () => {
  const { ha, audio } = make();
  const sp = (source) => ha.states.set(SPOTIFY, { state: 'paused', attributes: { supported_features: ALL, source_list: DEVICES, friendly_name: 'Bosley Spotify', source } });
  const famSrc = DEVICES.find((d) => /family/i.test(d));
  const other = 'Living Room Echo';
  sp(famSrc);
  ha.states.set(DENON, { state: 'on', attributes: { ...ha.states.get(DENON).attributes, source: 'Game' } });
  assert.equal(audio.feedsReceiver(SPOTIFY), true);
  assert.deepEqual(await audio.transport(SPOTIFY, 'play'), { ok: true });
  assert.equal(ha.states.get(DENON).attributes.source, 'CBL/SAT');
  ha.states.set(DENON, { state: 'on', attributes: { ...ha.states.get(DENON).attributes, source: 'Game' } });
  sp(other);
  assert.equal(audio.feedsReceiver(SPOTIFY), false);
  assert.deepEqual(await audio.transport(SPOTIFY, 'play'), { ok: true });
  assert.equal(ha.states.get(DENON).attributes.source, 'Game');
});
