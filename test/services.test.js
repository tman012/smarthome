'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { validateServiceCall, ALLOWED } = require('../lib/services');
const { startStack } = require('./helpers');

const known = () => true;
const call = (domain, service, entity_id, data) => validateServiceCall({ domain, service, entity_id, ...(data ? { data } : {}) }, known);

test('allowed calls the UI needs validate and build a single-entity payload', () => {
  const cases = [
    ['light', 'turn_on', 'light.a', { brightness_pct: 40, color_temp_kelvin: 3000 }],
    ['light', 'turn_on', 'light.a', { hs_color: [120, 50] }],
    ['light', 'turn_off', 'light.a'],
    ['switch', 'toggle', 'switch.a'],
    ['input_boolean', 'turn_on', 'input_boolean.a'],
    ['climate', 'set_temperature', 'climate.a', { temperature: 71 }],
    ['climate', 'set_temperature', 'climate.a', { target_temp_low: 66, target_temp_high: 74 }],
    ['climate', 'set_hvac_mode', 'climate.a', { hvac_mode: 'cool' }],
    ['climate', 'set_preset_mode', 'climate.a', { preset_mode: 'eco' }],
    ['climate', 'set_fan_mode', 'climate.a', { fan_mode: 'on' }],
    ['cover', 'open_cover', 'cover.a'],
    ['cover', 'stop_cover', 'cover.a'],
    ['cover', 'set_cover_position', 'cover.a', { position: 30 }],
    ['lock', 'unlock', 'lock.a'],
    ['media_player', 'media_play_pause', 'media_player.a'],
    ['media_player', 'volume_set', 'media_player.a', { volume_level: 0.4 }],
    ['media_player', 'select_source', 'media_player.a', { source: 'Spotify' }],
    ['fan', 'set_percentage', 'fan.a', { percentage: 66 }],
    ['fan', 'oscillate', 'fan.a', { oscillating: true }],
    ['fan', 'turn_on', 'fan.a'], ['fan', 'turn_on', 'fan.a', { percentage: 50, preset_mode: 'auto' }], ['fan', 'turn_off', 'fan.a'],
    ['fan', 'set_preset_mode', 'fan.a', { preset_mode: 'sleep' }], ['fan', 'set_direction', 'fan.a', { direction: 'reverse' }],
    ['fan', 'set_direction', 'fan.a', { direction: 'forward' }],
    ['scene', 'turn_on', 'scene.a'],
    ['script', 'turn_on', 'script.a'],
    ['automation', 'trigger', 'automation.christmas_projector_start_show', { skip_condition: true }],
    ['automation', 'trigger', 'automation.a'],
  ];
  for (const [d, sv, id, data] of cases) {
    const r = call(d, sv, id, data);
    assert.equal(r.ok, true, `${d}.${sv}`);
    assert.deepEqual(r.payload, { ...(data || {}), entity_id: id });
  }
});

test('domains and services outside the allowlist are refused', () => {
  const bad = [
    ['homeassistant', 'restart', 'homeassistant.x'], ['homeassistant', 'turn_off', 'light.a'], ['shell_command', 'x', 'shell_command.x'],
    ['hassio', 'host_reboot', 'hassio.x'], ['notify', 'notify', 'notify.x'], ['persistent_notification', 'create', 'persistent_notification.x'],
    ['rest_command', 'x', 'rest_command.x'], ['python_script', 'x', 'python_script.x'], ['script', 'reload', 'script.a'],
    ['script', 'turn_off', 'script.a'], ['scene', 'create', 'scene.a'], ['light', 'reload', 'light.a'], ['lock', 'open', 'lock.a'],
    ['climate', 'set_humidity', 'climate.a'], ['climate', 'set_swing_mode', 'climate.a'], ['camera', 'turn_off', 'camera.a'], ['media_player', 'play_media', 'media_player.a'],
    ['__proto__', 'x', 'a.b'], ['light', 'constructor', 'light.a'],
  ];
  for (const [d, sv, id] of bad) {
    const r = call(d, sv, id);
    assert.equal(r.ok, false, `${d}.${sv}`);
    assert.equal(r.status, 403);
  }
});

test('entity targeting is restricted to one entity of the same domain', () => {
  for (const id of ['all', 'light.a,light.b', 'LIGHT.a', 'switch.a', 'light.', '.a', 'light.a b', ['light.a'], null, 5, 'light.a\n']) {
    assert.equal(call('light', 'turn_on', id).ok, false, String(id));
  }
  for (const extra of [{ area_id: 'kitchen' }, { device_id: 'x' }]) {
    assert.equal(validateServiceCall({ domain: 'light', service: 'turn_on', entity_id: 'light.a', ...extra }, known).ok, false);
    assert.equal(call('light', 'turn_on', 'light.a', extra).ok, false);
  }
  assert.equal(call('light', 'turn_on', 'light.a', { entity_id: 'all' }).ok, false);
});

test('data fields are allowlisted, typed, and range checked', () => {
  const bad = [
    ['light', 'turn_on', 'light.a', { brightness_pct: 101 }], ['light', 'turn_on', 'light.a', { brightness_pct: '50' }],
    ['light', 'turn_on', 'light.a', { brightness_pct: NaN }], ['light', 'turn_on', 'light.a', { hs_color: [400, 10] }],
    ['light', 'turn_on', 'light.a', { hs_color: [1] }], ['light', 'turn_on', 'light.a', { effect: 'x' }],
    ['light', 'turn_off', 'light.a', { brightness_pct: 10 }], ['cover', 'set_cover_position', 'cover.a', { position: -1 }],
    ['media_player', 'volume_set', 'media_player.a', { volume_level: 2 }], ['fan', 'oscillate', 'fan.a', { oscillating: 'yes' }],
    ['fan', 'set_direction', 'fan.a', { direction: 'sideways' }], ['fan', 'set_direction', 'fan.a', { direction: 1 }],
    ['fan', 'set_preset_mode', 'fan.a', { preset_mode: 5 }], ['fan', 'set_preset_mode', 'fan.a', { preset_mode: 'x'.repeat(41) }],
    ['fan', 'set_percentage', 'fan.a', { percentage: 101 }], ['fan', 'turn_off', 'fan.a', { percentage: 10 }],
    ['fan', 'toggle', 'fan.a'], ['fan', 'increase_speed', 'fan.a'],
    ['climate', 'set_temperature', 'climate.a', { temperature: 'hot' }],
    ['climate', 'set_fan_mode', 'climate.a', { fan_mode: 5 }], ['climate', 'set_preset_mode', 'climate.a', { fan_mode: 'on' }],
  ];
  for (const [d, sv, id, data] of bad) assert.equal(call(d, sv, id, data).ok, false, `${d}.${sv} ${JSON.stringify(data)}`);
  assert.equal(validateServiceCall(null, known).ok, false);
  assert.equal(validateServiceCall([], known).ok, false);
  assert.equal(validateServiceCall({ domain: 'light', service: 'turn_on', entity_id: 'light.a', data: [] }, known).ok, false);
});

test('unknown entities are rejected with 404', () => {
  const r = validateServiceCall({ domain: 'light', service: 'turn_on', entity_id: 'light.ghost' }, () => false);
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
});

test('the allowlist has no destructive or system domains', () => {
  for (const d of ['homeassistant', 'hassio', 'shell_command', 'notify', 'rest_command', 'python_script', 'script_reload', 'system_log', 'recorder']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(ALLOWED, d), d);
  }
});

let s;
before(async () => { s = await startStack(); });
after(async () => { await s.close(); });
const lan = { Host: '192.168.1.62:5091' };
const post = (body, headers = lan) => s.req({ method: 'POST', path: '/api/service', headers, body });

test('POST /api/service forwards allowed calls to HA and refuses the rest without calling HA', async () => {
  const ok = await post({ domain: 'light', service: 'turn_on', entity_id: 'light.living_room_lamp', data: { brightness_pct: 25 } });
  assert.equal(ok.status, 200);
  assert.deepEqual(s.mock.calls.at(-1), { domain: 'light', service: 'turn_on', data: { brightness_pct: 25, entity_id: 'light.living_room_lamp' } });
  const before = s.mock.calls.length;
  assert.equal((await post({ domain: 'homeassistant', service: 'restart', entity_id: 'homeassistant.x' })).status, 403);
  assert.equal((await post({ domain: 'light', service: 'turn_on', entity_id: 'light.ghost' })).status, 404);
  assert.equal((await post({ domain: 'light', service: 'turn_on', entity_id: 'sensor.living_room_temperature' })).status, 400);
  assert.equal((await post({ domain: 'light', service: 'turn_on', entity_id: 'light.old_bulb' })).status, 404);
  assert.equal(s.mock.calls.length, before);
});

test('POST /api/service requires JSON and a same-origin request', async () => {
  const body = { domain: 'switch', service: 'toggle', entity_id: 'switch.sprinklers' };
  const before = s.mock.calls.length;
  assert.equal((await s.req({ method: 'POST', path: '/api/service', headers: { ...lan, 'Content-Type': 'text/plain' }, body: JSON.stringify(body) })).status, 415);
  assert.equal((await post(body, { ...lan, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(JSON.stringify({ ...body, pad: 'x'.repeat(6000) }))).status, 413);
  assert.equal(s.mock.calls.length, before);
  assert.equal((await post(body, { ...lan, Origin: 'http://192.168.1.62:5091' })).status, 200);
});
