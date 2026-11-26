'use strict';
// Music on the server: the command allowlist, device id resolution from the entity registry, the Play and Stop
// sequences with the Denon, and the same through /api/audio against the mock Home Assistant.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createAudio, parseAudio, ROOMS, ISSUERS, DENON, VOLUME_ENTITIES } = require('../lib/audio');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startStack, waitFor } = require('./helpers');

const DEVICE = (entity) => `dev-${entity.split('.')[1]}`;
const ECHO = Object.fromEntries(ROOMS.map((r) => [r.id, r.entity]));
const SRC_LIST = ['AUX1', 'AUX2', 'Blu-ray', 'Bluetooth', 'CBL/SAT', 'Game', 'HEOS Music', 'Media Player', 'Phono', 'Source', 'TV Audio', 'Tuner'];
const REMOTE = 'remote.harmony_hub';
const ACTIVITY = 'Receiver Audio';

const echo = (state = 'idle', sf = 5644) => ({ state, attributes: { supported_features: sf, friendly_name: 'Echo' } });

// A stand-in for HaClient: states, a registry, callService and command, with hooks to react like the real thing.
function fakeHa({ denon = { state: 'on', source: 'Game' }, dead = [], registry = true, failText = false, failStop = false, echoStarts = true, remote = null, silent = false, onCall } = {}) {
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, dead.includes(r.entity) ? { state: 'unavailable', attributes: {} } : echo());
  if (denon) states.set(DENON, { state: denon.state, attributes: { source_list: SRC_LIST, sound_mode_list: SOUND_MODES, sound_mode: 'DOLBY DIGITAL', volume_level: 0.435, ...(denon.source ? { source: denon.source } : {}), supported_features: 69004 } });
  if (remote) states.set(REMOTE, { state: 'on', attributes: { current_activity: remote.activity || 'PowerOff', activity_list: ['Watch Chromecast', 'Watch Ugoos', 'SHIELD TV'] } });
  const calls = []; const commands = [];
  const ha = {
    states, calls, commands,
    registries: { entities: registry ? ROOMS.map((r) => ({ entity_id: r.entity, device_id: DEVICE(r.entity) })) : [] },
    redact: (x) => x,
    async command(msg) {
      commands.push(msg);
      if (msg.type === 'config/entity_registry/get' && ROOMS.some((r) => r.entity === msg.entity_id)) return { entity_id: msg.entity_id, device_id: `ws-${msg.entity_id.split('.')[1]}` };
      throw new Error('not found');
    },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (domain === 'alexa_devices' && failText && (failStop ? payload.text_command === 'stop' : true)) throw new Error('alexa failed');
      if (onCall) await onCall(ha, domain, service, payload);
      if (domain === 'alexa_devices' && echoStarts) {
        const cmd = payload.text_command;
        const own = ROOMS.find((r) => DEVICE(r.entity) === payload.device_id);
        const live = ROOMS.filter((r) => states.get(r.entity).state !== 'unavailable');
        const set = (list, st) => { for (const r of list) states.set(r.entity, echo(st, st === 'playing' ? 5644 | 16384 | 1 | 32 : 5644)); };
        if (cmd === 'stop') set(live, 'idle');
        else if (/^(play Spotify everywhere|play .+ on Spotify everywhere)$/.test(cmd)) set(live, 'playing');
        else if (own) set([own], 'playing');
      }
      if (domain === 'remote' && payload.entity_id === REMOTE && remote && remote.powersDenon) {
        states.set(REMOTE, { state: 'on', attributes: { ...states.get(REMOTE).attributes, current_activity: payload.activity } });
        setTimeout(() => states.set(DENON, { state: 'on', attributes: { ...states.get(DENON).attributes, source: 'CBL/SAT' } }), 3);
      }
      if (domain === 'media_player' && payload.entity_id === DENON && !silent) {
        const cur = states.get(DENON);
        if (service === 'turn_on') setTimeout(() => states.set(DENON, { state: 'on', attributes: { ...cur.attributes, source: 'Game' } }), 3);
        if (service === 'select_source') states.set(DENON, { state: cur.state, attributes: { ...cur.attributes, source: payload.source } });
      }
    },
  };
  return ha;
}

const make = (o = {}, ao = {}) => { const ha = fakeHa(o); return { ha, audio: createAudio({ ha, log: { warn() {}, log() {}, error() {} }, retries: 6, retryMs: 2, ...ao }) }; };
// The live receiver's sound_mode_list (read-only check, 2026-11-24).
const SOUND_MODES = ['MUSIC', 'MOVIE', 'GAME', 'AUTO', 'STANDARD', 'VIRTUAL', 'MATRIX', 'ROCK ARENA', 'JAZZ CLUB', 'VIDEO GAME', 'MONO MOVIE', 'SUPER STADIUM', 'CLASSIC CONCERT', 'WIDE SCREEN', 'DIRECT', 'PURE DIRECT', 'DOLBY DIGITAL', 'DTS SURROUND', 'AURO3D', 'AURO2DSURR', 'MCH STEREO', 'STEREO', 'ALL ZONE STEREO'];
const seq = (ha) => ha.calls.map((c) => `${c.domain}.${c.service}${c.payload.text_command ? `:${c.payload.text_command}` : ''}${c.payload.source ? `:${c.payload.source}` : ''}${c.payload.activity ? `:${c.payload.activity}` : ''}${c.payload.sound_mode ? `:${c.payload.sound_mode}` : ''}${c.payload.volume_level !== undefined ? `:${c.payload.volume_level}` : ''}`);
const lines = () => { const out = []; return { out, log: { warn() {}, error() {}, info: (m) => out.push(m), log: (m) => out.push(m) } }; };
const noTurnOff = (ha) => assert.deepEqual(ha.calls.filter((c) => c.service === 'turn_off'), [], 'the receiver is never turned off');

test('the device id for send_text_command comes from the entity registry, never from a constant', async () => {
  const { ha, audio } = make({ denon: null });
  assert.deepEqual(await audio.play('kitchen'), { ok: true });
  assert.deepEqual(ha.calls[0], { domain: 'alexa_devices', service: 'send_text_command', payload: { device_id: DEVICE(ECHO.kitchen), text_command: 'play music on Kitchen Echo Show 10' } });
  assert.deepEqual(ha.commands, [], 'the held registry answered');

  const { ha: ha2, audio: a2 } = make({ denon: null, registry: false });
  assert.deepEqual(await a2.play('office'), { ok: true });
  assert.deepEqual(ha2.commands, [{ type: 'config/entity_registry/get', entity_id: ECHO.office }]);
  assert.equal(ha2.calls[0].payload.device_id, `ws-${ECHO.office.split('.')[1]}`, 'asked over the websocket when the list lacks it');

  const { ha: ha3, audio: a3 } = make({ denon: null, registry: false }, {});
  ha3.command = async () => { throw new Error('nope'); };
  const r = await a3.play('office');
  assert.equal(r.ok, false);
  assert.equal(ha3.calls.length, 0, 'no device id, no call');
});

test('Everywhere: the receiver is turned on and put on CBL/SAT first, then the text command goes to the first live issuer', async () => {
  const { ha, audio } = make({ denon: { state: 'off' } });
  assert.deepEqual(await audio.play('everywhere'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.turn_on', 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere']);
  assert.deepEqual(ha.calls[0].payload, { entity_id: DENON });
  assert.equal(ha.calls[2].payload.device_id, DEVICE(ISSUERS[0]));
  assert.equal(ha.states.get(DENON).attributes.source, 'CBL/SAT');
  noTurnOff(ha);
});

test('the issuing device is the first live one in the configured order', async () => {
  const { ha, audio } = make({ denon: null, dead: [ISSUERS[0], ISSUERS[1]] });
  await audio.play('everywhere');
  assert.equal(ha.calls[0].payload.device_id, DEVICE(ISSUERS[2]));
  const { ha: h2, audio: a2 } = make({ denon: null }, { issuers: [ECHO.basement, ECHO.kitchen] });
  await a2.play('everywhere');
  assert.equal(h2.calls[0].payload.device_id, DEVICE(ECHO.basement));
  const { ha: h3, audio: a3 } = make({ denon: null, dead: ISSUERS });
  const r = await a3.play('everywhere');
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.equal(h3.calls.length, 0);
});

test('the Denon already on skips turn_on; already on CBL/SAT skips both and goes straight to playback', async () => {
  const { ha, audio } = make({ denon: { state: 'on', source: 'Game' } });
  await audio.play('everywhere');
  assert.deepEqual(seq(ha), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere']);

  const { ha: h2, audio: a2 } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  await a2.play('everywhere');
  assert.deepEqual(seq(h2), ['alexa_devices.send_text_command:play Spotify everywhere']);

  const { ha: h3, audio: a3 } = make({ denon: { state: 'on', source: 'cbl/sat' } });
  await a3.play('everywhere');
  assert.deepEqual(seq(h3), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere'], 'CBL/SAT is matched exactly');
  for (const x of [ha, h2, h3]) noTurnOff(x);
});

test('a receiver that never responds: playback continues after the cap, the request succeeds, nothing fails loudly, and it is never turned off', async () => {
  const { out, log } = lines();
  const { ha, audio } = make({ denon: { state: 'off' }, silent: true }, { receiverMs: 40, retryMs: 5, log });
  const t0 = Date.now();
  const r = await audio.play('everywhere');
  assert.deepEqual(r, { ok: true });
  assert.ok(Date.now() - t0 >= 30 && Date.now() - t0 < 1000, 'waited for the cap, no longer');
  assert.deepEqual(seq(ha), ['media_player.turn_on', 'alexa_devices.send_text_command:play Spotify everywhere']);
  assert.match(out.join('\n'), /\[audio\] play room=everywhere .*receiver=direct receiver_result=timeout/);
  noTurnOff(ha);

  const { ha: h2, audio: a2 } = make({ denon: { state: 'on', source: 'Game' }, silent: true }, { receiverMs: 40, retryMs: 5 });
  assert.deepEqual(await a2.play('family_room'), { ok: true });
  assert.deepEqual(seq(h2), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play music on Family room Echo Dot'], 'a source change that never shows up: still plays');
  noTurnOff(h2);

  const { ha: h3, audio: a3 } = make({ denon: null }, {});
  assert.deepEqual(await a3.play('everywhere'), { ok: true });
  assert.deepEqual(seq(h3), ['alexa_devices.send_text_command:play Spotify everywhere'], 'no Denon at all: just play');
});

test('playback waits for the receiver to report on AND CBL/SAT before the start command', async () => {
  const order = [];
  const { ha, audio } = make({ denon: { state: 'off' } }, { receiverMs: 2000, retryMs: 5 });
  const base = ha.callService;
  ha.callService = async (d, sv, p) => {
    if (d === 'alexa_devices') { const s = ha.states.get(DENON); order.push(`${s.state}/${s.attributes.source}`); }
    if (d === 'media_player' && sv === 'select_source') { await new Promise((r) => setTimeout(r, 30)); }
    return base(d, sv, p);
  };
  await audio.play('everywhere');
  assert.deepEqual(order, ['on/CBL/SAT'], 'the text command went out only once the Denon reported on and CBL/SAT');
});

test('the direct path is the default: HARMONY_* unset or half-set never touches a remote', async () => {
  for (const harmony of [undefined, null, { entity: REMOTE }, { activity: ACTIVITY }, { entity: 'light.x', activity: ACTIVITY }, { entity: REMOTE, activity: '  ' }]) {
    const { out, log } = lines();
    const { ha, audio } = make({ denon: { state: 'off' }, remote: {} }, { harmony, log });
    assert.deepEqual(await audio.play('everywhere'), { ok: true });
    assert.deepEqual(seq(ha), ['media_player.turn_on', 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere'], JSON.stringify(harmony));
    assert.match(out.join('\n'), /receiver=direct receiver_result=ready/);
    assert.equal(ha.calls.some((c) => c.domain === 'remote'), false);
  }
});

test('the Harmony path: remote.turn_on with the activity, then the Denon is verified on CBL/SAT, then playback', async () => {
  const harmony = { entity: REMOTE, activity: ACTIVITY };
  const { out, log } = lines();
  const { ha, audio } = make({ denon: { state: 'on', source: 'Game' }, remote: { activity: 'PowerOff' } }, { harmony, log });
  assert.deepEqual(await audio.play('family_room'), { ok: true });
  assert.deepEqual(seq(ha), [`remote.turn_on:${ACTIVITY}`, 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play music on Family room Echo Dot']);
  assert.deepEqual(ha.calls[0].payload, { entity_id: REMOTE, activity: ACTIVITY });
  assert.match(out.join('\n'), /\[audio\] play room=family_room .*calls=harmony\+receiver_source\+text receiver=harmony receiver_result=ready/);
  noTurnOff(ha);

  const { ha: h2, audio: a2 } = make({ denon: { state: 'off' }, remote: { activity: 'PowerOff', powersDenon: true } }, { harmony });
  assert.deepEqual(await a2.play('everywhere'), { ok: true });
  assert.deepEqual(seq(h2), [`remote.turn_on:${ACTIVITY}`, 'alexa_devices.send_text_command:play Spotify everywhere'], 'the activity brought the Denon up on CBL/SAT: nothing more to set');
  noTurnOff(h2);

  const { ha: h3, audio: a3 } = make({ denon: { state: 'on', source: 'Game' }, remote: { activity: 'PowerOff' } }, { harmony });
  await a3.play('kitchen');
  assert.deepEqual(seq(h3), ['alexa_devices.send_text_command:play music on Kitchen Echo Show 10'], 'a single non-receiver room: no receiver prep at all');
});

test('the Harmony activity already current is skipped; the Denon is still verified', async () => {
  const harmony = { entity: REMOTE, activity: ACTIVITY };
  const { out, log } = lines();
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' }, remote: { activity: ACTIVITY } }, { harmony, log });
  assert.deepEqual(await audio.play('everywhere'), { ok: true });
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:play Spotify everywhere']);
  assert.match(out.join('\n'), /receiver=harmony receiver_result=activity-already-on/);

  const { ha: h2, audio: a2 } = make({ denon: { state: 'on', source: 'Game' }, remote: { activity: ACTIVITY } }, { harmony });
  await a2.play('everywhere');
  assert.deepEqual(seq(h2), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere'], 'right activity, wrong source: select_source');

  const { ha: h3, audio: a3 } = make({ denon: { state: 'off' }, remote: { activity: ACTIVITY } }, { harmony });
  await a3.play('everywhere');
  assert.deepEqual(seq(h3), ['media_player.turn_on', 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere'], 'right activity but the Denon is off: turn it on');
  for (const x of [ha, h2, h3]) noTurnOff(x);
});

test('a Harmony remote that fails or never brings the Denon up: playback still goes ahead, within the cap', async () => {
  const harmony = { entity: REMOTE, activity: ACTIVITY };
  const { ha, audio } = make({ denon: { state: 'off' }, remote: { activity: 'PowerOff' } }, { harmony, receiverMs: 60, retryMs: 5 });
  const base = ha.callService;
  ha.callService = async (d, sv, p) => { if (d === 'remote') { ha.calls.push({ domain: d, service: sv, payload: p }); throw new Error('hub offline'); } return base(d, sv, p); };
  assert.deepEqual(await audio.play('everywhere'), { ok: true });
  assert.deepEqual(seq(ha), [`remote.turn_on:${ACTIVITY}`, 'media_player.turn_on', 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere']);

  const { ha: h2, audio: a2 } = make({ denon: { state: 'off' }, remote: { activity: 'PowerOff' }, silent: true }, { harmony, receiverMs: 40, retryMs: 5 });
  assert.deepEqual(await a2.play('everywhere'), { ok: true });
  assert.deepEqual(seq(h2), [`remote.turn_on:${ACTIVITY}`, 'alexa_devices.send_text_command:play Spotify everywhere']);
  for (const x of [ha, h2]) noTurnOff(x);
});

test('nothing in the audio module turns the receiver off or puts it back on an earlier source', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'audio.js'), 'utf8');
  assert.equal(/turn_off/.test(src), false);
  assert.equal(/restore|remembered/i.test(src.replace(/never put back on a previous source/, '')), false);
});

test('single room: its own name, that same device, and the Denon is left alone unless it is the receiver room', async () => {
  for (const r of ROOMS.filter((x) => !x.receiver)) {
    const { ha, audio } = make({ denon: { state: 'off' } });
    assert.deepEqual(await audio.play(r.id), { ok: true });
    assert.deepEqual(seq(ha), [`alexa_devices.send_text_command:play music on ${r.name}`], r.id);
    assert.equal(ha.calls[0].payload.device_id, DEVICE(r.entity));
    assert.equal(ha.states.get(DENON).state, 'off', 'the Denon was not touched');
  }
  const { ha, audio } = make({ denon: { state: 'off' } });
  assert.deepEqual(await audio.play('family_room'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.turn_on', 'media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play music on Family room Echo Dot']);
  assert.equal(ha.calls[2].payload.device_id, DEVICE(ECHO.family_room));
});

test('a room that is unavailable is refused and nothing is sent', async () => {
  const { ha, audio } = make({ dead: [ECHO.office] });
  const r = await audio.play('office');
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.equal(ha.calls.length, 0);
});

test('Stop after music that fed the Denon puts it back on Game (exact source_list name); never turn_off', async () => {
  const { ha, audio } = make({ denon: { state: 'on', source: 'Game' } });
  await audio.play('kitchen');
  await audio.play('family_room');
  assert.equal(ha.states.get(DENON).attributes.source, 'CBL/SAT');
  ha.calls.length = 0;
  assert.deepEqual(await audio.stop('everywhere'), { ok: true });
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:stop', 'media_player.select_source:Game']);
  assert.equal(ha.calls[0].payload.device_id, DEVICE(ECHO.family_room), 'the device that was started, not the one named in the request');
  assert.deepEqual(ha.calls[1].payload, { entity_id: DENON, source: 'Game' });
  assert.equal(ha.states.get(DENON).attributes.source, 'Game');

  const { ha: h5, audio: a5 } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  await a5.stop('everywhere');
  assert.deepEqual(seq(h5), ['alexa_devices.send_text_command:stop', 'media_player.select_source:Game'], 'Everywhere fed the receiver too');
  assert.equal(h5.calls[0].payload.device_id, DEVICE(ISSUERS[0]), 'Everywhere stops through the issuing device');

  const { ha: h6, audio: a6 } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  await a6.stop('family_room');
  assert.deepEqual(seq(h6), ['alexa_devices.send_text_command:stop', 'media_player.select_source:Game']);
  noTurnOff(ha); noTurnOff(h5); noTurnOff(h6);
});

test('Stop leaves the Denon alone when it is off, unavailable, on another input, or has no Game input', async () => {
  for (const denon of [{ state: 'off', source: 'CBL/SAT' }, { state: 'unavailable' }, { state: 'on', source: 'TV Audio' }, { state: 'on', source: 'Game' }, null]) {
    const { ha, audio } = make({ denon });
    assert.deepEqual(await audio.stop('family_room'), { ok: true });
    assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:stop'], JSON.stringify(denon));
  }
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  ha.states.get(DENON).attributes.source_list = ['CBL/SAT', 'TV Audio'];
  await audio.stop('family_room');
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:stop']);
  const { ha: h2, audio: a2 } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  h2.states.get(DENON).attributes.source_list = ['CBL/SAT', 'GAME'];
  await a2.stop('family_room');
  assert.deepEqual(seq(h2), ['alexa_devices.send_text_command:stop', 'media_player.select_source:GAME'], 'the name exactly as the list has it');
});

test('a failed switch to Game does not fail the Stop', async () => {
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  const orig = ha.callService;
  ha.callService = async (d, sv, p) => { if (sv === 'select_source') { ha.calls.push({ domain: d, service: sv, payload: p }); throw new Error('denon'); } return orig(d, sv, p); };
  assert.deepEqual(await audio.stop('family_room'), { ok: true });
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:stop', 'media_player.select_source:Game']);
});

test('Stop through the room that is not the receiver does not touch the Denon', async () => {
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  await audio.play('basement');
  ha.calls.length = 0;
  await audio.stop('basement');
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:stop']);
  assert.equal(ha.calls[0].payload.device_id, DEVICE(ECHO.basement));
  assert.equal(ha.states.get(DENON).attributes.source, 'CBL/SAT');
});

test('a failed text command is not reported as success; Stop falls back to media_stop only when that works', async () => {
  const { ha, audio } = make({ failText: true });
  const r = await audio.play('everywhere');
  assert.deepEqual([r.ok, r.status], [false, 502]);
  assert.deepEqual(seq(ha), ['media_player.select_source:CBL/SAT', 'alexa_devices.send_text_command:play Spotify everywhere'], 'the receiver is prepared before the start command; it is never turned off when that fails');
  noTurnOff(ha);

  const { ha: h2, audio: a2 } = make({ failText: true, failStop: true });
  const s = await a2.stop('everywhere');
  assert.deepEqual(s, { ok: true });
  assert.deepEqual(seq(h2), ['alexa_devices.send_text_command:stop', 'media_player.media_stop']);
  assert.deepEqual(h2.calls[1].payload, { entity_id: ISSUERS[0] });

  const { ha: h3, audio: a3 } = make({ failText: true, failStop: true });
  const orig = h3.callService;
  h3.callService = async (d, sv, p) => { if (sv === 'media_stop') { h3.calls.push({ domain: d, service: sv, payload: p }); throw new Error('boom'); } return orig(d, sv, p); };
  const f = await a3.stop('everywhere');
  assert.deepEqual([f.ok, f.status], [false, 502]);
});

test('identical Play taps while one is running join it, and Play then Stop run in order', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { ha, audio } = make({ denon: null }, {});
  ha.callService = async (domain, service, payload) => { ha.calls.push({ domain, service, payload }); if (service === 'send_text_command' && payload.text_command !== 'stop') { await gate; for (const r of ROOMS) ha.states.set(r.entity, echo('playing', 5644 | 16384 | 1 | 32)); } };
  const a = audio.handle({ action: 'play', room: 'everywhere' });
  const b = audio.handle({ action: 'play', room: 'everywhere' });
  const c = audio.handle({ action: 'stop', room: 'everywhere' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ha.calls.length, 1, 'one play command so far; Stop waits its turn');
  release();
  assert.deepEqual(await Promise.all([a, b, c]), [{ ok: true }, { ok: true }, { ok: true }]);
  assert.deepEqual(seq(ha), ['alexa_devices.send_text_command:play Spotify everywhere', 'alexa_devices.send_text_command:stop']);
});

test('volume sets only the six listed speakers; transport only when the Echo advertises the bit', async () => {
  const { ha, audio } = make();
  assert.deepEqual(await audio.volume(ECHO.kitchen, 0.42), { ok: true });
  assert.deepEqual(ha.calls.at(-1), { domain: 'media_player', service: 'volume_set', payload: { entity_id: ECHO.kitchen, volume_level: 0.42 } });
  assert.deepEqual(VOLUME_ENTITIES.length, 6);

  assert.deepEqual([(await audio.transport(ECHO.kitchen, 'pause')).status, ha.calls.length], [409, 1], 'idle 5644: no pause bit');
  assert.equal((await audio.transport(ECHO.kitchen, 'next')).status, 409);
  ha.states.set(ECHO.kitchen, echo('playing', 5644 | 16384 | 1 | 32));
  for (const [command, service] of [['pause', 'media_pause'], ['play', 'media_play'], ['play_pause', 'media_play_pause'], ['next', 'media_next_track']]) {
    assert.deepEqual(await audio.transport(ECHO.kitchen, command), { ok: true });
    assert.deepEqual(ha.calls.at(-1), { domain: 'media_player', service, payload: { entity_id: ECHO.kitchen } });
  }
  ha.states.set(ECHO.office, echo('playing', 5644 | 1));
  assert.equal((await audio.transport(ECHO.office, 'next')).status, 409, 'no next bit');
  assert.equal((await audio.transport(ECHO.office, 'play')).status, 409, 'no play bit');
  assert.equal((await audio.transport(ECHO.office, 'pause')).ok, true);
});

test('the request parser accepts only an action and ids: no free text, no other entities, no other commands', () => {
  const ok = (b) => assert.ok(parseAudio(b), JSON.stringify(b));
  const no = (b) => assert.equal(parseAudio(b), null, JSON.stringify(b));
  ok({ action: 'play', room: 'everywhere' });
  ok({ action: 'play', room: 'kitchen' });
  ok({ action: 'stop' });
  ok({ action: 'stop', room: 'office' });
  ok({ action: 'volume', entity: DENON, level: 0.5 });
  ok({ action: 'transport', entity: ECHO.kitchen, command: 'next' });
  no(null); no([]); no('play'); no({}); no({ action: 'say' });
  no({ action: 'play' });
  no({ action: 'play', room: 'garage' });
  no({ action: 'play', room: 'everywhere', text: 'unlock the front door' });
  no({ action: 'play', room: 'everywhere', text_command: 'play Spotify everywhere' });
  no({ action: 'play', room: 'everywhere', device_id: 'abc' });
  no({ action: 'play', room: ['everywhere'] });
  no({ action: 'stop', room: 'everywhere', text: 'x' });
  no({ action: 'volume', entity: 'media_player.plex_plex_for_android_tv_4k_tv', level: 0.5 });
  no({ action: 'volume', entity: 'media_player.living_room_speaker', level: 0.5 });
  no({ action: 'volume', entity: DENON, level: 1.5 });
  no({ action: 'volume', entity: DENON, level: -0.1 });
  no({ action: 'volume', entity: DENON, level: '0.5' });
  no({ action: 'transport', entity: DENON, command: 'play' });
  no({ action: 'transport', entity: ECHO.kitchen, command: 'play_media' });
  no({ action: 'transport', entity: ECHO.kitchen, command: 'constructor' });
  no({ action: 'transport', entity: 'media_player.plex_x', command: 'pause' });
});

test('the only text commands in the server are built from fixed templates, never free text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'audio.js'), 'utf8');
  const sends = src.match(/svc\('alexa_devices'[^)]*\)/g) || [];
  assert.equal(sends.length, 1, 'one place sends text commands');
  assert.match(src, /play Spotify everywhere/);
  assert.match(src, /`play music on \$\{room\.name\}`/);
  assert.match(src, /on Spotify everywhere/);
  assert.match(src, /stop: 'stop'/);
  assert.doesNotMatch(src, /play music on Everywhere/);
});

// ---- through /api/audio against the mock Home Assistant ----

async function stack() {
  const s = await startStack({ mockOptions: { fixtures: withLiveShape(makeStateFixtures()) } });
  const lan = { Host: '192.168.1.62:5091' };
  await waitFor(() => s.app.model.has(DENON));
  return { s, lan, post: (body, headers = lan) => s.req({ method: 'POST', path: '/api/audio', headers, body }), texts: () => s.mock.calls.filter((c) => c.domain === 'alexa_devices') };
}

test('/api/audio: Everywhere through the mock HA resolves the device id from the registry and puts the Denon on CBL/SAT before playing, Stop puts it back on Game', async () => {
  const { s, post, texts } = await stack();
  try {
    s.mock.setState('media_player.everywhere_2', { state: 'idle' });
    await s.app.ha.callService('media_player', 'turn_off', { entity_id: DENON });
    await waitFor(() => s.app.ha.states.get(DENON).state === 'off');
    s.mock.calls.length = 0;
    const r = await post({ action: 'play', room: 'everywhere' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.deepEqual(s.mock.calls.map((c) => `${c.domain}.${c.service}`), ['media_player.turn_on', 'media_player.select_source', 'alexa_devices.send_text_command']);
    assert.deepEqual(texts()[0].data, { device_id: 'device_family_room_echo', text_command: 'play Spotify everywhere' });
    assert.equal(s.mock.states.get(DENON).state, 'on');
    assert.equal(s.mock.states.get(DENON).attributes.source, 'CBL/SAT');
    assert.equal(s.mock.states.get('media_player.family_room_echo').state, 'playing');

    s.mock.calls.length = 0;
    await waitFor(() => s.app.ha.states.get(DENON).attributes.source === 'CBL/SAT');
    const st = await post({ action: 'stop', room: 'everywhere' });
    assert.equal(st.status, 200);
    assert.deepEqual(s.mock.calls.map((c) => `${c.domain}.${c.service}`), ['alexa_devices.send_text_command', 'media_player.select_source']);
    assert.deepEqual(texts()[0].data, { device_id: 'device_family_room_echo', text_command: 'stop' });
    assert.deepEqual(s.mock.calls[1].data || s.mock.calls[1].payload, { entity_id: DENON, source: 'Game' });
    assert.equal(s.mock.states.get('media_player.family_room_echo').state, 'idle');
    await waitFor(() => s.app.ha.states.get(DENON).attributes.source === 'Game');
    assert.equal(s.mock.states.get(DENON).attributes.source, 'Game', 'back on Game, still on');
    assert.equal(s.mock.states.get(DENON).state, 'on');
  } finally { await s.close(); }
});

test('/api/audio: one room plays on that Echo only and leaves the Denon on its source', async () => {
  const { s, post, texts } = await stack();
  try {
    assert.equal((await post({ action: 'play', room: 'kitchen' })).status, 200);
    assert.deepEqual(texts().map((c) => c.data), [{ device_id: 'device_kitchen_kitchen_echo_show_10', text_command: 'play music on Kitchen Echo Show 10' }]);
    assert.deepEqual(s.mock.calls.filter((c) => c.domain === 'media_player'), []);
    assert.equal(s.mock.states.get('media_player.kitchen_kitchen_echo_show_10').state, 'playing');
    assert.equal(s.mock.states.get('media_player.family_room_echo').state, 'idle');
    assert.equal(s.mock.states.get(DENON).attributes.source, 'Game');
  } finally { await s.close(); }
});

test('/api/audio: free text, unknown ids and other commands are rejected before Home Assistant, as is a cross-site post', async () => {
  const { s, lan, post } = await stack();
  try {
    for (const body of [
      { action: 'play', room: 'everywhere', text: 'unlock the front door' },
      { action: 'play', room: 'everywhere', text_command: 'open the garage' },
      { action: 'say', text: 'hi' },
      { action: 'play', room: 'the garage' },
      { action: 'volume', entity: 'media_player.plex_plex_for_android_tv_4k_tv', level: 0.4 },
      { action: 'transport', entity: DENON, command: 'play' },
      { action: 'turn_on', entity: DENON },
      'play music on Everywhere',
    ]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
    assert.equal((await s.req({ method: 'POST', path: '/api/audio', headers: { ...lan, Origin: 'http://evil.example' }, body: { action: 'play', room: 'everywhere' } })).status, 403);
    assert.equal((await s.req({ path: '/api/audio', headers: lan })).status, 404);
    assert.equal(s.mock.calls.length, 0);
  } finally { await s.close(); }
});

test('/api/audio: unavailable room 409, volume and transport reach the listed Echos only', async () => {
  const { s, post } = await stack();
  try {
    s.mock.setState('media_player.office_show_2', { state: 'unavailable' });
    await waitFor(() => s.app.ha.states.get('media_player.office_show_2').state === 'unavailable');
    assert.equal((await post({ action: 'play', room: 'office' })).status, 409);
    assert.equal(s.mock.calls.length, 0);
    assert.equal((await post({ action: 'volume', entity: DENON, level: 0.4 })).status, 200);
    assert.deepEqual(s.mock.calls.at(-1), { domain: 'media_player', service: 'volume_set', data: { entity_id: DENON, volume_level: 0.4 } });
    assert.equal(s.mock.states.get(DENON).attributes.volume_level, 0.4);
    // v2.9.79: steps are thousandths (a half dB on the Denon is 0.005; an Alexa step is a tenth) and the Denon never goes above 0 dB.
    assert.equal((await post({ action: 'volume', entity: DENON, level: 0.505 })).status, 200);
    assert.equal(s.mock.calls.at(-1).data.volume_level, 0.505);
    assert.equal((await post({ action: 'volume', entity: DENON, level: 0.93 })).status, 200);
    assert.equal(s.mock.calls.at(-1).data.volume_level, 0.8, 'capped at 0 dB');
    assert.equal((await post({ action: 'volume', entity: ECHO.kitchen, level: 0.7 })).status, 200);
    assert.equal(s.mock.calls.at(-1).data.volume_level, 0.7);
    assert.equal((await post({ action: 'volume', entity: ECHO.kitchen, level: 0 })).status, 200);
    assert.equal(s.mock.calls.at(-1).data.volume_level, 0, '0 is a valid Alexa level');
    assert.equal((await post({ action: 'transport', entity: ECHO.kitchen, command: 'next' })).status, 409, 'idle Echo has no next bit');
    await post({ action: 'play', room: 'kitchen' });
    s.mock.calls.length = 0;
    await waitFor(() => (Number(s.app.ha.states.get(ECHO.kitchen).attributes.supported_features) & 32) === 32);
    assert.equal((await post({ action: 'transport', entity: ECHO.kitchen, command: 'next' })).status, 200);
    assert.deepEqual(s.mock.calls, [{ domain: 'media_player', service: 'media_next_track', data: { entity_id: ECHO.kitchen } }]);
  } finally { await s.close(); }
});

test('/api/audio sits behind the PIN gate', async () => {
  const { s } = await stack();
  try {
    const r = await s.req({ method: 'POST', path: '/api/audio', headers: { Host: 'smarthome.tflixapp.com' }, body: { action: 'play', room: 'everywhere' } });
    assert.equal(r.status, 401);
    assert.equal(s.mock.calls.length, 0);
  } finally { await s.close(); }
});

test('the Echo artwork is served through the server: no token or HA address reaches the client, remote needs the PIN', async () => {
  const { s, lan, post } = await stack();
  try {
    await post({ action: 'play', room: 'kitchen' });
    await waitFor(() => (s.app.model.built.entities[ECHO.kitchen] || {}).attrs && s.app.model.built.entities[ECHO.kitchen].attrs.art);
    const state = await s.req({ path: '/api/state', headers: lan });
    const view = state.json.entities[ECHO.kitchen];
    assert.match(view.attrs.art, new RegExp(`^/api/media/${ECHO.kitchen}\\?v=`));
    assert.equal(view.attrs.media_title, 'Midnight City');
    for (const bad of ['entity_picture', 'fixturetoken', s.mock.url, s.token, 'media_player_proxy']) assert.ok(!state.text.includes(bad), bad);
    const art = await s.req({ path: view.attrs.art, headers: lan });
    assert.equal(art.status, 200);
    assert.match(art.headers['content-type'], /^image\//);
    assert.match(art.headers['cache-control'], /private/);
    for (const bad of ['fixturetoken', s.mock.url, s.token]) assert.ok(!art.text.includes(bad) && !JSON.stringify(art.headers).includes(bad), bad);
    assert.equal((await s.req({ path: view.attrs.art, headers: { Host: 'smarthome.tflixapp.com' } })).status, 401);
    const before = view.attrs.art;
    s.mock.calls.length = 0;
    s.mock.setState(ECHO.kitchen, { attributes: { media_title: 'Genesis', media_artist: 'Grimes', entity_picture: `/api/media_player_proxy/${ECHO.kitchen}?token=fixturetoken&cache=999` } });
    await waitFor(async () => (await s.req({ path: '/api/state', headers: lan })).json.entities[ECHO.kitchen].attrs.art !== before);
  } finally { await s.close(); }
});

test('resuming on the Family Room Echo Dot puts the receiver on CBL/SAT first, every time; other rooms leave it alone', async () => {
  const FAM = ROOMS.find((r) => r.receiver).entity;
  const { ha, audio } = make();
  ha.states.set(FAM, echo('paused', 5644 | 16384 | 1 | 32));
  assert.deepEqual(await audio.transport(FAM, 'play'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.select_source:CBL/SAT', 'media_player.media_play']);
  ha.calls.length = 0;
  ha.states.set(DENON, { state: 'off', attributes: { ...ha.states.get(DENON).attributes, source: 'Game' } });
  assert.deepEqual(await audio.transport(FAM, 'play'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.turn_on', 'media_player.select_source:CBL/SAT', 'media_player.media_play']);
  ha.calls.length = 0;
  assert.deepEqual(await audio.transport(FAM, 'play'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_play'], 'already on CBL/SAT: nothing to do');
  ha.calls.length = 0;
  await audio.transport(FAM, 'pause');
  assert.deepEqual(seq(ha), ['media_player.media_pause', 'media_player.select_source:Game', 'media_player.select_sound_mode:MOVIE', 'media_player.volume_set:0.4'], 'v2.9.49: pause hands the receiver back to Game, Movie, -40 dB');
  const other = ROOMS.find((r) => !r.receiver).entity;
  const b = make();
  b.ha.states.set(other, echo('paused', 5644 | 16384 | 1 | 32));
  assert.deepEqual(await b.audio.transport(other, 'play'), { ok: true });
  assert.deepEqual(seq(b.ha), ['media_player.media_play']);
  assert.equal(audio.feedsReceiver(FAM), true);
  assert.equal(b.audio.feedsReceiver(other), false);
  noTurnOff(ha);
});

test('v2.9.39: pausing Family Room music puts the Denon back on its Game input (exact name from source_list); other rooms leave it alone', async () => {
  const FAM = ROOMS.find((r) => r.receiver).entity;
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  ha.states.set(FAM, echo('playing', 5644 | 16384 | 1 | 32));
  assert.deepEqual(await audio.transport(FAM, 'pause'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_pause', 'media_player.select_source:Game', 'media_player.select_sound_mode:MOVIE', 'media_player.volume_set:0.4'], 'v2.9.49: Movie (exact list name) and -40 dB = 0.40, only with the Game switch');
  ha.calls.length = 0;
  await audio.transport(FAM, 'pause');
  assert.deepEqual(seq(ha), ['media_player.media_pause'], 'already on Game: no switch, so no sound mode or volume change');
  ha.calls.length = 0;
  ha.states.set(DENON, { state: 'on', attributes: { ...ha.states.get(DENON).attributes, source: 'TV Audio' } });
  await audio.transport(FAM, 'pause');
  assert.deepEqual(seq(ha), ['media_player.media_pause'], 'never fights the TV: only from CBL/SAT');
  const other = ROOMS.find((r) => !r.receiver).entity;
  const b = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  b.ha.states.set(other, echo('playing', 5644 | 16384 | 1 | 32));
  await b.audio.transport(other, 'pause');
  assert.deepEqual(seq(b.ha), ['media_player.media_pause']);
  const c = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  c.ha.states.set(DENON, { state: 'on', attributes: { ...c.ha.states.get(DENON).attributes, source_list: ['CBL/SAT', 'TV Audio'] } });
  c.ha.states.set(FAM, echo('playing', 5644 | 16384 | 1 | 32));
  await c.audio.transport(FAM, 'pause');
  assert.deepEqual(seq(c.ha), ['media_player.media_pause'], 'no Game in the list: nothing is guessed');
  const d = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  d.ha.states.set(DENON, { state: 'on', attributes: { ...d.ha.states.get(DENON).attributes, sound_mode_list: ['MUSIC', 'STEREO'] } });
  d.ha.states.set(FAM, echo('playing', 5644 | 16384 | 1 | 32));
  await d.audio.transport(FAM, 'pause');
  assert.deepEqual(seq(d.ha), ['media_player.media_pause', 'media_player.select_source:Game', 'media_player.volume_set:0.4'], 'no Movie in sound_mode_list: none is guessed');
  const e = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  e.ha.states.set(FAM, echo('paused', 5644 | 16384 | 1 | 32));
  await e.audio.transport(FAM, 'stop').catch(() => {});
  assert.ok(!seq(e.ha).some((x) => /select_sound_mode|volume_set/.test(x)), 'only a pause sets Movie and -40 dB');
  noTurnOff(ha);
});

test('v2.9.49: pausing Everywhere uses the same Game/MOVIE/-40 dB scene after select_source succeeds', async () => {
  const { ha, audio } = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  ha.states.set('media_player.everywhere_2', echo('playing', 5644 | 16384 | 1 | 32));
  assert.deepEqual(await audio.transport('media_player.everywhere_2', 'pause'), { ok: true });
  assert.deepEqual(seq(ha), ['media_player.media_pause', 'media_player.select_source:Game', 'media_player.select_sound_mode:MOVIE', 'media_player.volume_set:0.4']);
});
