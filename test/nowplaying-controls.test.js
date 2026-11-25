'use strict';
// The server side of the Now Playing redesign: progress, shuffle and repeat in the media player view, and the seek, shuffle and
// repeat actions on /api/audio (only for the Spotify device or an Echo, only when it advertises the feature).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeView } = require('../lib/model');
const { createAudio, parseAudio, SPOTIFY, ISSUERS, DENON } = require('../lib/audio');

const view = (state, attributes) => makeView({ entity_id: 'media_player.x', state, attributes: { friendly_name: 'X', ...attributes } }, undefined, new Map(), new Map()).view.attrs;
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

test('the view carries seek, shuffle and repeat capabilities from supported_features', () => {
  const on = view('playing', { supported_features: 2 | 32768 | 262144 | 1 });
  assert.deepEqual([on.caps.seek, on.caps.shuffle, on.caps.repeat], [true, true, true]);
  const off = view('playing', { supported_features: 1 });
  assert.deepEqual([off.caps.seek, off.caps.shuffle, off.caps.repeat], [undefined, undefined, undefined]);
});

test('position and duration are whole seconds; a playing track moves on by the age of the position, a paused one does not', () => {
  const playing = view('playing', { media_duration: 183, media_position: 62, media_position_updated_at: ago(10) });
  assert.equal(playing.dur, 183);
  assert.ok(playing.pos >= 72 && playing.pos <= 73, `pos ${playing.pos}`);
  const paused = view('paused', { media_duration: 183, media_position: 62, media_position_updated_at: ago(10) });
  assert.equal(paused.pos, 62);
  assert.equal(view('playing', { media_duration: 100, media_position: 99, media_position_updated_at: ago(60) }).pos, 100, 'never past the end');
  const none = view('playing', { media_title: 'Live' });
  assert.deepEqual([none.pos, none.dur], [undefined, undefined]);
  const noPos = view('playing', { media_duration: 200 });
  assert.deepEqual([noPos.pos, noPos.dur], [undefined, 200]);
  assert.equal(view('playing', { media_duration: -4, media_position: 3 }).dur, undefined);
});

test('shuffle is a boolean and repeat is off, all or one; anything else is left out', () => {
  assert.deepEqual([view('playing', { shuffle: true }).shuffle, view('playing', { shuffle: false }).shuffle, view('playing', { shuffle: 'yes' }).shuffle], [true, false, undefined]);
  assert.deepEqual(['off', 'all', 'one', 'loop'].map((r) => view('playing', { repeat: r }).repeat), ['off', 'all', 'one', undefined]);
});

test('the parser takes seek, shuffle and repeat only for the Spotify device or an Echo, with exact keys and sane values', () => {
  const echo = ISSUERS[0];
  const ok = (b) => assert.ok(parseAudio(b), JSON.stringify(b));
  const no = (b) => assert.equal(parseAudio(b), null, JSON.stringify(b));
  ok({ action: 'seek', entity: SPOTIFY, position: 62 });
  ok({ action: 'seek', entity: echo, position: 0 });
  assert.equal(parseAudio({ action: 'seek', entity: SPOTIFY, position: 61.6 }).position, 62);
  ok({ action: 'shuffle', entity: SPOTIFY, shuffle: true });
  ok({ action: 'repeat', entity: SPOTIFY, repeat: 'one' });
  no({ action: 'seek', entity: SPOTIFY, position: -1 });
  no({ action: 'seek', entity: SPOTIFY, position: 90000 });
  no({ action: 'seek', entity: SPOTIFY, position: '5' });
  no({ action: 'seek', entity: SPOTIFY, position: NaN });
  no({ action: 'seek', entity: DENON, position: 5 });
  no({ action: 'seek', entity: 'media_player.plex_x', position: 5 });
  no({ action: 'seek', entity: SPOTIFY, position: 5, extra: 1 });
  no({ action: 'shuffle', entity: SPOTIFY, shuffle: 'true' });
  no({ action: 'shuffle', entity: DENON, shuffle: true });
  no({ action: 'repeat', entity: SPOTIFY, repeat: 'loop' });
  no({ action: 'repeat', entity: SPOTIFY });
});

function fakeHa(states) {
  const calls = [];
  return { calls, states: new Map(Object.entries(states)), redact: (x) => x, registries: { entities: [] }, async callService(domain, service, payload) { calls.push({ domain, service, payload }); } };
}

test('seek, shuffle and repeat call the matching media_player service on that one entity, and only when it advertises the feature', async () => {
  const ha = fakeHa({
    [SPOTIFY]: { state: 'playing', attributes: { supported_features: 2 | 32768 | 262144 | 1 | 16384 } },
    [ISSUERS[0]]: { state: 'playing', attributes: { supported_features: 5644 | 1 | 16384 } },
  });
  const audio = createAudio({ ha, log: { log() {}, warn() {}, error() {} } });
  assert.deepEqual(await audio.handle({ action: 'seek', entity: SPOTIFY, position: 62 }), { ok: true });
  assert.deepEqual(await audio.handle({ action: 'shuffle', entity: SPOTIFY, shuffle: true }), { ok: true });
  assert.deepEqual(await audio.handle({ action: 'repeat', entity: SPOTIFY, repeat: 'all' }), { ok: true });
  assert.deepEqual(ha.calls, [
    { domain: 'media_player', service: 'media_seek', payload: { entity_id: SPOTIFY, seek_position: 62 } },
    { domain: 'media_player', service: 'shuffle_set', payload: { entity_id: SPOTIFY, shuffle: true } },
    { domain: 'media_player', service: 'repeat_set', payload: { entity_id: SPOTIFY, repeat: 'all' } },
  ]);
  ha.calls.length = 0;
  const echoSeek = await audio.handle({ action: 'seek', entity: ISSUERS[0], position: 5 });
  assert.deepEqual([echoSeek.ok, echoSeek.status, ha.calls.length], [false, 409, 0], 'an Echo without the seek bit is refused and nothing is called');
  ha.states.set(SPOTIFY, { state: 'unavailable', attributes: {} });
  assert.equal((await audio.handle({ action: 'shuffle', entity: SPOTIFY, shuffle: false })).status, 409);
  assert.equal(ha.calls.length, 0);
});
