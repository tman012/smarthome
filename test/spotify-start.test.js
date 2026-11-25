'use strict';
// The v2.7.1 live failure: an album played to Basement never started. Spotify's entity still said playing from a prior session,
// the target Echo stayed idle, and a pause arrived seconds after the Alexa text kick. A start now counts as playing only on the
// target's own report or on fresh Spotify state for that device, goes out without the kick, retries with media_play once, and
// fails plainly if that does not work. Mock Home Assistant (a fake with the live behavior) only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, ROOMS, CONNECT } = require('../lib/audio');
const { SPOTIFY } = require('../lib/spotify');

const BASEMENT = ROOMS.find((r) => r.id === 'basement');
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const DEVICES = Object.values(CONNECT).concat(['Everywhere']);
const TARGET = CONNECT[BASEMENT.entity];
const ALBUM = 'spotify:album:4aawyAB9vmqN3uQ7FjRGTy';

// The live system around the incident. `after` says what the Spotify entity does for each call.
function make({ prior = { state: 'playing', source: 'Living Room Echo' }, transfer = 'paused', playMedia = 'stays', mediaPlay = 'plays', kickPauses = true, features = ALL, echoPlays = false, verifyMs = 60 } = {}) {
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, { state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });
  const sp = (state, extra = {}) => ({ state, attributes: { supported_features: features, source_list: DEVICES, friendly_name: 'Bosley Spotify', media_title: 'Prior Song', source: prior.source, ...extra } });
  states.set(SPOTIFY, sp(prior.state));
  const calls = []; const lines = [];
  const ha = {
    states, calls,
    redact: (x) => String(x),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command() { throw new Error('nope'); },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload, at: Date.now() });
      const cur = states.get(SPOTIFY);
      if (payload.entity_id === SPOTIFY) {
        if (service === 'select_source' && transfer) states.set(SPOTIFY, { state: transfer, attributes: { ...cur.attributes, source: payload.source } });
        if (service === 'play_media' && playMedia === 'plays') states.set(SPOTIFY, { state: 'playing', attributes: { ...cur.attributes, media_title: 'Album Track' } });
        if (service === 'media_play' && mediaPlay === 'plays') states.set(SPOTIFY, { state: 'playing', attributes: { ...cur.attributes } });
      }
      if (domain === 'alexa_devices' && kickPauses) states.set(SPOTIFY, { state: 'paused', attributes: { ...cur.attributes } });
      if (service === 'media_play' && echoPlays && payload.entity_id === SPOTIFY) states.set(BASEMENT.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: BASEMENT.name } });
    },
  };
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const audio = createAudio({ ha, log, retries: 3, retryMs: 1, windowMs: 2000, verifyMs, textVerifyMs: verifyMs * 3 });
  const [group] = audio.spotify.adopt([{ kind: 'album', title: 'Albums', items: [{ id: ALBUM, type: 'spotify://album', title: 'Midnight Atlas', sub: 'Neon Harbor', thumb: '' }] }]);
  return { ha, audio, lines, key: group.items[0].key, states };
}
const names = (ha) => ha.calls.map((c) => `${c.domain}.${c.service}`);
const play = (t) => t.audio.handle({ action: 'spotify_play', item: t.key, room: 'basement' });

test('the incident: prior session still playing, target idle, a kick that pauses; no kick is sent, media_play lands once, and only then is it playing', async () => {
  const t = make();
  assert.equal(t.states.get(SPOTIFY).state, 'playing', 'stale: Spotify reads playing from the prior session');
  const r = await play(t);
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(names(t.ha), ['media_player.select_source', 'media_player.play_media', 'media_player.media_play'], 'no alexa text at all, media_play once');
  assert.equal(t.ha.calls.some((c) => c.domain === 'alexa_devices'), false);
  assert.equal(t.states.get(SPOTIFY).state, 'playing');
  assert.equal(t.states.get(SPOTIFY).attributes.source, TARGET);
  assert.equal(t.states.get(BASEMENT.entity).state, 'idle', 'the Echo itself never reported playing');
  assert.equal(t.audio.transferActive(), false);
  const j = t.lines.join('\n');
  for (const step of ['select_source', 'play_media', 'verify', 'media_play', 'verify_after_media_play']) assert.match(j, new RegExp(`step=${step} ms=\\d+ at_ms=\\d+`), step);
  assert.match(j, /step=verify ms=\d+ at_ms=\d+ result=not_playing spotify=paused source=set/);
  assert.match(j, /step=verify_after_media_play ms=\d+ at_ms=\d+ result=playing via=spotify/);
  assert.match(j, /\[audio\] spotify_play room=basement target=media_player\.study playing_ms=\d+ via=spotify calls=select_source\+play_media\+media_play/);
});

test('stale state is never evidence: Spotify left playing on the same device by a prior session does not count, however long it has said so', async () => {
  const t = make({ prior: { state: 'playing', source: TARGET }, transfer: null, playMedia: 'stays', mediaPlay: 'nothing', kickPauses: false });
  const r = await play(t);
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.equal(t.audio.transferActive(), false, 'the failed start is over');
  assert.doesNotMatch(t.lines.join('\n'), /playing_ms=/, 'no line claims it played');
  assert.match(t.lines.join('\n'), /\[audio\] spotify_play room=basement target=media_player\.study failed: not playing on the target after \d+ms/);
});

test('a start that Spotify does not play even after media_play ends as a plain failure: one media_play, never a loop, no text kick', async () => {
  const t = make({ mediaPlay: 'nothing', kickPauses: false });
  const r = await play(t);
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.deepEqual(names(t.ha), ['media_player.select_source', 'media_player.play_media', 'media_player.media_play', 'alexa_devices.send_text_command']);
  assert.equal(t.ha.calls.at(-1).payload.text_command, 'stop', 'the failed start ends with a stop for the room\'s Echo, the only text sent');
  assert.match(t.lines.join('\n'), /step=verify_after_media_play ms=\d+ at_ms=\d+ result=not_playing/);
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(t.ha.calls.length, 4, 'nothing more is sent afterwards');
});

test('a play_media that works straight away is confirmed at once: no media_play, no kick, via=spotify', async () => {
  const t = make({ playMedia: 'plays', kickPauses: true });
  assert.deepEqual(await play(t), { ok: true, playing: true });
  assert.deepEqual(names(t.ha), ['media_player.select_source', 'media_player.play_media']);
  assert.match(t.lines.join('\n'), /step=verify ms=\d+ at_ms=\d+ result=playing via=spotify/);
});

test('the target Echo reporting playing is enough on its own, whatever Spotify says', async () => {
  const t = make({ mediaPlay: 'plays', echoPlays: true });
  assert.deepEqual(await play(t), { ok: true, playing: true });
  assert.match(t.lines.join('\n'), /via=(echo|spotify)/);
  const echo = make({ transfer: 'paused', playMedia: 'stays' });
  setTimeout(() => echo.states.set(BASEMENT.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: BASEMENT.name } }), 15);
  assert.deepEqual(await play(echo), { ok: true, playing: true });
  assert.deepEqual(names(echo.ha), ['media_player.select_source', 'media_player.play_media'], 'no media_play when the Echo is already playing');
  assert.match(echo.lines.join('\n'), /step=verify ms=\d+ at_ms=\d+ result=playing via=echo/);
});

test('Spotify playing on another device never counts for this room', async () => {
  const t = make({ transfer: null, playMedia: 'plays', mediaPlay: 'plays', kickPauses: false, prior: { state: 'paused', source: 'Living Room Echo' } });
  const r = await play(t);
  assert.equal(r.ok, false, 'playing, but on Living Room Echo, not Basement Echo Dot');
});

test('without the play bit there is no media_play to retry with: the start fails after the first check', async () => {
  const t = make({ features: ALL & ~16384, playMedia: 'stays', kickPauses: false });
  const r = await play(t);
  assert.deepEqual([r.ok, r.status], [false, 502]);
  assert.deepEqual(names(t.ha), ['media_player.select_source', 'media_player.play_media', 'alexa_devices.send_text_command']);
  assert.equal(t.ha.calls.at(-1).payload.text_command, 'stop');
});
