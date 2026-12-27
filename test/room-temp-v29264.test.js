'use strict';
// v2.9.264: a room may name its own temperature sensor (Settings > Rooms > Temperature); without one, or while it reads nothing, the room
// shows its floor's temperature.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { cleanRoomConfig } = require('../lib/settings');

const rows = () => import(pathToFileURL(path.join(__dirname, '../public/js/room-rows.js')).href);
const ents = {
  'sensor.office_temp': { state: '71.6' },
  'climate.main_floor': { attrs: { current_temperature: 68 } },
};

test('the room sensor wins over the floor', async () => {
  const { roomTemp } = await rows();
  assert.deepEqual(roomTemp({ temp: 'sensor.office_temp', floor: 'main' }, ents, 'Office'), { label: 'Office', text: '72', own: true });
});

test('no sensor: the floor', async () => {
  const { roomTemp } = await rows();
  assert.deepEqual(roomTemp({ floor: 'main' }, ents, 'Office'), { label: 'Main Floor', text: '68', own: false });
});

test('an unavailable or missing sensor falls back to the floor', async () => {
  const { roomTemp } = await rows();
  for (const e of [{ ...ents, 'sensor.office_temp': { state: 'unavailable' } }, { 'climate.main_floor': ents['climate.main_floor'] }]) {
    assert.equal(roomTemp({ temp: 'sensor.office_temp', floor: 'main' }, e, 'Office').text, '68');
  }
});

test('neither: nothing', async () => {
  const { roomTemp } = await rows();
  assert.equal(roomTemp({}, ents, 'Office'), null);
  assert.equal(roomTemp(null, ents, 'Office'), null);
});

test('settings keep a sensor or climate id and drop anything else', () => {
  const base = { main: { lights: [] }, items: [] };
  assert.equal(cleanRoomConfig({ office: { ...base, temp: 'sensor.office_temp' } }).office.temp, 'sensor.office_temp');
  assert.equal(cleanRoomConfig({ office: { ...base, temp: 'climate.upstairs' } }).office.temp, 'climate.upstairs');
  for (const bad of ['light.lamp', 'sensor.', '<x>', 42]) assert.equal('temp' in cleanRoomConfig({ office: { ...base, temp: bad } }).office, false);
});
