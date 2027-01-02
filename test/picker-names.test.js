'use strict';
// v2.9.322: a sensor named after its room keeps its whole name in the Settings picker, and a device that is gone says so.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startStack, request, waitFor } = require('./helpers');

test('the picker lists a room sensor by its whole name, offline or not', async () => {
  const s = await startStack();
  try {
    const add = (id, name, state) => s.mock.addEntity({ entity_id: id, state, attributes: { friendly_name: name, device_class: 'temperature', unit_of_measurement: '°F' } },
      { entity_id: id, area_id: 'living_room', device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: 'Temperature', platform: 'zha' });
    add('sensor.living_room_temp_temperature', 'Living Room Temp Temperature', 'unavailable');
    add('sensor.living_room_two_temperature', 'Living Room Two Temperature', '70');
    const list = await waitFor(async () => {
      const r = await request(s.port, { path: '/api/settings', headers: { Host: '192.168.1.62:5091' } });
      const l = r.json.catalog.entities.filter((e) => /living_room_t/.test(e.id));
      return l.length >= 2 && l.every((e) => e.area) && l;
    });
    const by = Object.fromEntries(list.map((e) => [e.id, e]));
    const a = by['sensor.living_room_temp_temperature'];
    assert.deepEqual([a.name, a.dc, a.offline], ['Living Room Temp Temperature', 'temperature', true]);
    assert.equal(by['sensor.living_room_two_temperature'].offline, undefined);
  } finally { await s.close(); }
});
