'use strict';
// The Alexa Everywhere group has been exposed as media_player.everywhere_2 and as media_player.everywhere.
// The one present in Home Assistant is the one that is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, EVERYWHERE_ENTITY, EVERYWHERE_ENTITIES, ROOMS, DENON, DENON_SOURCE } = require('../lib/audio');
const { SPOTIFY } = require('../lib/spotify');

const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;

function setup(statesExtra = {}) {
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, { state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });
  states.set(SPOTIFY, { state: 'paused', attributes: { supported_features: ALL, source_list: ['Everywhere', 'Living Room Echo'], source: 'Living Room Echo' } });
  states.set(DENON, { state: 'on', attributes: { source: DENON_SOURCE, source_list: ['CBL/SAT', 'Game'], supported_features: 69004 } });
  for (const [k, v] of Object.entries(statesExtra)) states.set(k, v);
  const calls = [];
  const lines = [];
  const ha = {
    states,
    redact: (x) => String(x),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command() { return { device_id: 'dev-living_room' }; },
    async callService(domain, service, payload) { calls.push({ domain, service, payload }); },
  };
  const audio = createAudio({ ha, log: { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) }, retries: 2, retryMs: 1, windowMs: 200, verifyMs: 20 });
  return { audio, ha, calls, lines, states };
}

test('EVERYWHERE_ENTITIES prefers media_player.everywhere and still recognizes everywhere_2', () => {
  assert.deepEqual(EVERYWHERE_ENTITIES, ['media_player.everywhere', 'media_player.everywhere_2']);
  assert.equal(EVERYWHERE_ENTITY, 'media_player.everywhere');
});

test('play to Everywhere is unavailable only when the present group entity is unavailable', async () => {
  const down = setup({ 'media_player.everywhere': { state: 'unavailable', attributes: {} } });
  const r = await down.audio.handle({ action: 'play', room: 'everywhere' });
  assert.deepEqual([r.ok, r.status, r.error], [false, 409, 'Unavailable']);

  const ok = setup({ 'media_player.everywhere': { state: 'idle', attributes: { supported_features: 5644, friendly_name: 'Everywhere' } } });
  const a = await ok.audio.handle({ action: 'play', room: 'everywhere' });
  assert.equal(a.ok, true);

  const legacy = setup({ 'media_player.everywhere_2': { state: 'unavailable', attributes: {} } });
  const b = await legacy.audio.handle({ action: 'play', room: 'everywhere' });
  assert.deepEqual([b.ok, b.status], [false, 409]);

  const prefer = setup({
    'media_player.everywhere': { state: 'idle', attributes: { supported_features: 5644, friendly_name: 'Everywhere' } },
    'media_player.everywhere_2': { state: 'unavailable', attributes: {} },
  });
  const c = await prefer.audio.handle({ action: 'play', room: 'everywhere' });
  assert.equal(c.ok, true, 'the live media_player.everywhere wins over a leftover everywhere_2');
});
