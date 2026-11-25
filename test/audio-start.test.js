'use strict';
// Starting audio on an Echo: no pause can be sent while a start is under way (the v2.6.1 incident), the Alexa kick goes out with
// the transfer and is retried once, and every action leaves one [audio] line without secrets. Mock Home Assistant only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, ROOMS, CONNECT, TEXT } = require('../lib/audio');
const { SPOTIFY } = require('../lib/spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');
const { startStack, waitFor } = require('./helpers');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASEMENT = ROOMS.find((r) => r.id === 'basement');
const TOKEN = 'tok_SECRET_9f3a1c77e0b84d2a';
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const DEVICES = Object.values(CONNECT).concat(['Everywhere']);
const DEV = (r) => `dev-secret-${r.id}`;

// Spotify paused with every Connect device listed, Echos idle. Like the live system, Spotify says playing as soon as media_play
// lands, while the Echo itself is still idle: the Echo only starts when `echoStarts` says so.
function make({ echoStarts = false, onCall, audioOptions = {}, spotifyState = 'paused' } = {}) {
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, { state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });
  states.set(SPOTIFY, { state: spotifyState, attributes: { supported_features: ALL, source_list: DEVICES, friendly_name: 'Bosley Spotify', media_title: 'T' } });
  const calls = []; const lines = [];
  const play = (r) => states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644 | 16384 | 1 | 32, friendly_name: r.name } });
  const ha = {
    states, calls,
    redact: (x) => String(x).split(TOKEN).join('[redacted]'),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: DEV(r) })) },
    async command() { throw new Error('nope'); },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (onCall) await onCall(domain, service, payload);
      const sp = states.get(SPOTIFY);
      if (payload.entity_id === SPOTIFY) {
        if (service === 'select_source') states.set(SPOTIFY, { state: sp.state, attributes: { ...sp.attributes, source: payload.source } });
        if (service === 'media_play' || service === 'play_media') states.set(SPOTIFY, { state: 'playing', attributes: sp.attributes });
        if (service === 'media_pause') states.set(SPOTIFY, { state: 'paused', attributes: sp.attributes });
      }
      if (echoStarts && domain === 'alexa_devices') { const r = ROOMS.find((x) => DEV(x) === payload.device_id); if (r) play(r); }
    },
  };
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const audio = createAudio({ ha, log, retries: 3, retryMs: 1, windowMs: 400, kickRetryMs: 60, ...audioOptions });
  return { ha, audio, lines, play };
}
const names = (ha) => ha.calls.map((c) => `${c.domain}.${c.service}${c.payload.text_command ? `:${c.payload.text_command}` : ''}`);
const pauses = (ha) => ha.calls.filter((c) => c.service === 'media_pause' || c.service === 'media_play_pause');

test('the incident: Spotify says playing while the Echo is still idle; nothing sends a pause until the Echo reports playing', async () => {
  const { ha, audio, play } = make();
  assert.deepEqual(await audio.handle({ action: 'play', room: 'basement' }), { ok: true });
  assert.equal(ha.states.get(SPOTIFY).state, 'playing', 'Spotify reads playing');
  assert.equal(ha.states.get(BASEMENT.entity).state, 'idle', 'the Echo does not');
  assert.equal(audio.transferActive(), true);

  const calls0 = ha.calls.length;
  for (const req of [{ action: 'stop', room: 'basement' }, { action: 'stop', room: 'everywhere' }, { action: 'transport', entity: SPOTIFY, command: 'pause' }, { action: 'transport', entity: SPOTIFY, command: 'play_pause' }]) {
    const r = await audio.handle(req);
    assert.deepEqual([r.ok, r.status, r.error], [false, 409, 'Starting'], JSON.stringify(req));
  }
  ha.states.set(BASEMENT.entity, { state: 'idle', attributes: { supported_features: 5644 | 16384 | 1 | 32 } });
  assert.deepEqual(await audio.handle({ action: 'transport', entity: BASEMENT.entity, command: 'pause' }), { ok: false, status: 409, error: 'Starting' }, 'the Echo itself is covered too');
  assert.equal(ha.calls.length, calls0, 'not one call reached Home Assistant');
  assert.deepEqual(pauses(ha), []);

  play(BASEMENT);
  assert.equal(audio.transferActive(), false, 'the window closes when the target Echo reports playing');
  assert.deepEqual(await audio.handle({ action: 'stop', room: 'basement' }), { ok: true });
  assert.equal(pauses(ha).length, 1, 'after that Stop pauses as before');
  assert.equal(ha.calls.at(-1).service, 'media_pause');
});

test('a start that never reaches the Echo ends after the window; only then can Stop pause', async () => {
  const { ha, audio, lines } = make({ audioOptions: { windowMs: 80, kickRetryMs: 1000 } });
  await audio.handle({ action: 'play', room: 'basement' });
  assert.equal((await audio.handle({ action: 'stop', room: 'basement' })).status, 409);
  await sleep(150);
  assert.equal(audio.transferActive(), false);
  assert.deepEqual(await audio.handle({ action: 'stop', room: 'basement' }), { ok: true });
  assert.equal(pauses(ha).length, 1);
  assert.ok(lines.some((l) => /^\[audio\] play room=basement target=media_player\.study timeout after \d+ms$/.test(l)), lines.join('\n'));
});

test('repeated Play taps (double tap, stale button) never produce a pause and join while one is running', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { ha, audio } = make({ onCall: async (d, s) => { if (s === 'select_source') await gate; } });
  const a = audio.handle({ action: 'play', room: 'basement' });
  const b = audio.handle({ action: 'play', room: 'basement' });
  const c = audio.handle({ action: 'stop', room: 'basement' });
  await sleep(20);
  release();
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.deepEqual([ra.ok, rb.ok], [true, true]);
  assert.equal(rc.status, 409, 'a Stop queued behind the start is refused');
  assert.deepEqual(ha.calls.filter((x) => x.service === 'select_source').length, 1, 'one transfer');
  assert.deepEqual(pauses(ha), []);
  assert.equal((await audio.handle({ action: 'play', room: 'basement' })).ok, true, 'Play again while starting is allowed and supersedes');
  assert.deepEqual(pauses(ha), []);
});

test('selecting an Echo sends the transfer and the Alexa kick together, then media_play once', async () => {
  let selectPending = false; let textSeenWhilePending = false;
  let release; const gate = new Promise((r) => { release = r; });
  const { ha, audio } = make({
    onCall: async (d, s) => {
      if (s === 'select_source') { selectPending = true; await gate; selectPending = false; }
      if (d === 'alexa_devices' && selectPending) { textSeenWhilePending = true; release(); }
    },
    audioOptions: { kickRetryMs: 5000 },
  });
  assert.deepEqual(await audio.handle({ action: 'play', room: 'basement' }), { ok: true });
  assert.equal(textSeenWhilePending, true, 'the text command went out while select_source was still in flight');
  assert.deepEqual(names(ha).slice().sort(), ['alexa_devices.send_text_command:play Spotify', 'media_player.media_play', 'media_player.select_source']);
  assert.equal(names(ha).at(-1), 'media_player.media_play', 'media_play comes after both');
  assert.equal(ha.calls.filter((c) => c.service === 'media_play').length, 1);
  const kick = ha.calls.find((c) => c.domain === 'alexa_devices');
  assert.deepEqual(kick.payload, { device_id: DEV(BASEMENT), text_command: TEXT.kick }, 'device_id from the entity registry, fixed text');
  assert.deepEqual(ha.calls.find((c) => c.service === 'select_source').payload, { entity_id: SPOTIFY, source: 'Basement Echo Dot' });
});

test('a playlist selection on a Connect speaker sends no Alexa kick; Everywhere sends no per-Echo kick', async () => {
  const { ha, audio } = make({ audioOptions: { kickRetryMs: 5000 } });
  ha.command = async (m) => {
    if (m.type !== 'media_player/browse_media') throw new Error('nope');
    return m.media_content_id === undefined
      ? { children: [{ title: 'Recent', media_content_id: 'spotify:recent', media_content_type: 'x', can_expand: true }] }
      : { children: [{ title: 'Disco <b>Mix</b> ☃ 1', media_content_id: 'spotify:playlist:1', media_content_type: 'spotify://playlist', can_play: true }] };
  };
  const list = await audio.spotify.browse();
  ha.calls.length = 0;
  assert.deepEqual(await audio.handle({ action: 'spotify_play', item: list[0].key, room: 'basement' }), { ok: true, playing: true });
  assert.equal(ha.calls.some((c) => c.domain === 'alexa_devices'), false, 'no text kick once select_source and play_media went through');
  assert.deepEqual(names(ha), ['media_player.select_source', 'media_player.play_media']);
  assert.equal(audio.transferActive(), false, 'Spotify reads playing on the Echo after our call: the start is confirmed');

  const ev = make({ audioOptions: { kickRetryMs: 30 } });
  await ev.audio.handle({ action: 'play', room: 'everywhere' });
  assert.equal(ev.ha.calls.some((c) => c.domain === 'alexa_devices'), false);
  await sleep(120);
  assert.equal(ev.ha.calls.some((c) => c.domain === 'alexa_devices'), false, 'no retry for Everywhere');
});

test('if the Echo is not playing after the retry delay the text command is sent once more, and never again', async () => {
  const { ha, audio, lines } = make({ audioOptions: { kickRetryMs: 50, windowMs: 2000 } });
  await audio.handle({ action: 'play', room: 'basement' });
  const texts = () => ha.calls.filter((c) => c.domain === 'alexa_devices');
  assert.equal(texts().length, 1);
  await sleep(40);
  assert.equal(texts().length, 1, 'not before the delay');
  await sleep(80);
  assert.equal(texts().length, 2, 'once after it');
  assert.deepEqual(texts()[1].payload, texts()[0].payload, 'the same command');
  await sleep(300);
  assert.equal(texts().length, 2, 'no loop');
  assert.equal(ha.calls.filter((c) => c.service === 'media_play').length, 1, 'media_play once');
  assert.ok(lines.some((l) => /^\[audio\] play room=basement target=media_player\.study retry=text after \d+ms$/.test(l)));
});

test('no retry when the Echo reports playing in time; the Alexa-only path retries too', async () => {
  const quick = make({ audioOptions: { kickRetryMs: 60 } });
  await quick.audio.handle({ action: 'play', room: 'basement' });
  setTimeout(() => quick.play(BASEMENT), 15);
  await sleep(160);
  assert.equal(quick.ha.calls.filter((c) => c.domain === 'alexa_devices').length, 1, 'it was playing: no second command');

  const alexa = make({ audioOptions: { kickRetryMs: 40 } });
  alexa.ha.states.set(SPOTIFY, { state: 'idle', attributes: { supported_features: 2048 } });
  await alexa.audio.handle({ action: 'play', room: 'basement' });
  await sleep(150);
  assert.deepEqual(alexa.ha.calls.map((c) => c.payload.text_command), ['play music on Basement Echo Dot', 'play music on Basement Echo Dot']);
});

test('one [audio] line per action: action, target, calls, ms to ack, ms until playing; no tokens, device ids or text', async () => {
  const { ha, audio, lines, play } = make({ audioOptions: { kickRetryMs: 5000 } });
  await audio.handle({ action: 'play', room: 'basement' });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[audio\] play room=basement target=media_player\.study calls=select_source\+text\+media_play ack_ms=\d+ playing_ms=pending$/);
  await sleep(25);
  play(BASEMENT);
  await audio.handle({ action: 'transport', entity: BASEMENT.entity, command: 'pause' });
  const stop = await audio.handle({ action: 'stop', room: 'basement' });
  assert.equal(stop.ok, true);
  const joined = lines.join('\n');
  assert.match(lines[1], /^\[audio\] play room=basement target=media_player\.study playing_ms=\d+$/, 'the result line');
  assert.match(joined, /\[audio\] transport target=media_player\.study calls=media_pause ack_ms=\d+/);
  assert.match(joined, /\[audio\] stop room=basement target=media_player\.study calls=media_pause receiver=other_room ack_ms=\d+/);
  assert.equal(/dev-secret|device_id|play Spotify|text_command|tok_/.test(joined), false, joined);
  assert.ok(Number(lines[1].match(/playing_ms=(\d+)/)[1]) >= 20, 'measured from the start of the action');
});

test('log lines and failure messages redact the token', async () => {
  const { audio, lines } = make({
    onCall: async (d, s) => { if (s === 'select_source') throw Object.assign(new Error(`HA said no; auth was Bearer ${TOKEN}`), { status: 502 }); },
  });
  const r = await audio.handle({ action: 'play', room: 'basement' });
  assert.equal(r.ok, false);
  const joined = lines.join('\n');
  assert.equal(joined.includes(TOKEN), false, joined);
  assert.match(joined, /\[redacted\]/);
  assert.ok(lines.some((l) => /play room=basement target=media_player\.study failed/.test(l)));

  const blocked = make();
  await blocked.audio.handle({ action: 'play', room: 'basement' });
  await blocked.audio.handle({ action: 'stop', room: 'basement' });
  assert.ok(blocked.lines.some((l) => /^\[audio\] stop blocked: a start is in progress$/.test(l)));
});

test('through the server: /api/audio and /api/service refuse a pause while a start is in progress; Starting is the only reply', async () => {
  const s = await startStack({
    mockOptions: { echoStartMs: 600, fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'paused') },
    audioOptions: { kickRetryMs: 5000 },
  });
  try {
    const lan = { Host: '192.168.1.62:5091' };
    await waitFor(() => s.app.model.has(SPOTIFY));
    const post = (path, body) => s.req({ method: 'POST', path, headers: lan, body });
    s.mock.calls.length = 0;
    assert.equal((await post('/api/audio', { action: 'play', room: 'living_room' })).status, 200);
    await waitFor(() => s.mock.states.get(SPOTIFY).state === 'playing');
    const before = s.mock.calls.length;
    const stop = await post('/api/audio', { action: 'stop', room: 'living_room' });
    assert.deepEqual([stop.status, stop.json], [409, { ok: false, error: 'Starting' }]);
    assert.equal((await post('/api/audio', { action: 'transport', entity: SPOTIFY, command: 'pause' })).status, 409);
    for (const service of ['media_pause', 'media_play_pause']) {
      for (const entity_id of [SPOTIFY, 'media_player.family_room_echo']) {
        const r = await post('/api/service', { domain: 'media_player', service, entity_id });
        assert.equal(r.status, 409, `${service} ${entity_id}`);
      }
    }
    assert.equal(s.mock.calls.length, before, 'nothing reached Home Assistant');
    assert.equal(s.mock.calls.some((c) => c.service === 'media_pause' || c.service === 'media_play_pause'), false);
    await waitFor(() => s.mock.states.get('media_player.family_room_echo').state === 'playing', 3000);
    await waitFor(() => !s.app.audio.transferActive());
    assert.equal((await post('/api/audio', { action: 'stop', room: 'living_room' })).status, 200);
    assert.equal(s.mock.calls.some((c) => c.service === 'media_pause'), true, 'outside the window Stop pauses');
    assert.ok(s.logs.some((l) => /^\[audio\] play room=living_room target=media_player\.family_room_echo calls=select_source\+text\+media_play ack_ms=\d+/.test(l)), s.logs.join('\n'));
    assert.ok(s.logs.some((l) => /^\[audio\] play room=living_room target=media_player\.family_room_echo playing_ms=\d+$/.test(l)));
    assert.equal(s.logs.join('\n').includes(s.token), false);
  } finally { await s.close(); }
});
