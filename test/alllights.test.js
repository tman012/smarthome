'use strict';
// All Lights (v2.9.103), in Node: the plate is Main plus fans, the tiles are the plate's lights minus the Christmas lights,
// and the color picker's geometry and capability rules. No browser, no network.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { loadRooms } = require('../lib/rooms');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let R; let M; let built;
before(async () => {
  R = await import(pub('rooms.js'));
  M = await import(pub('alllights-model.js'));
  built = buildModel(withLiveShape(makeStateFixtures()));
});

const ents = () => JSON.parse(JSON.stringify(built.entities));
const groups = () => JSON.parse(JSON.stringify(built.groups));
const kitchen = (settings) => R.roomChoices({ groups: groups(), entities: ents(), rooms: loadRooms(), settings }).find((r) => r.key === 'kitchen');
const light = (caps, extra = {}) => ({ id: 'light.x', domain: 'light', state: 'on', attrs: { caps, ...extra } });

test('a room with a fan has Main and Fan on its plate; a room without one has Main only', () => {
  assert.deepEqual(R.plateGangs(kitchen(), ents()).map((g) => g.id), [R.WHOLE_ROOM_ID, 'fan.kitchen_table']);
  const noFan = { rooms: { order: [], hidden: [], entities: { kitchen: { hidden: ['fan.kitchen_table'], order: ['light.kitchen_island_lights', 'light.kitchen_table_light'] } } } };
  const g = R.plateGangs(kitchen(noFan), ents());
  assert.deepEqual(g.map((x) => x.id), [R.WHOLE_ROOM_ID]);
  assert.equal(g[0].label, 'Main');
});

test('a fan added to a room in Settings joins that room\'s plate even when Home Assistant files it elsewhere', () => {
  const e = ents();
  e['fan.family_room_ceiling_fan'] = { id: 'fan.family_room_ceiling_fan', domain: 'fan', name: 'Family Room Ceiling Fan', state: 'off', attrs: { caps: { speed: true } } };
  const settings = { rooms: { seeded: true, order: [], hidden: [], entities: { kitchen: { added: ['fan.family_room_ceiling_fan'] } } } };
  const k = R.roomChoices({ groups: groups(), entities: e, rooms: loadRooms(), settings }).find((r) => r.key === 'kitchen');
  assert.ok(R.plateGangs(k, e).some((g) => g.id === 'fan.family_room_ceiling_fan' && g.kind === 'fan'));
});

test('tiles are the lights on the plate today, in plate order, minus the Christmas lights', () => {
  const k = kitchen();
  const tiles = M.tileLights(k, ents(), {});
  assert.deepEqual(tiles.map((t) => t.id), ['light.kitchen_island_lights', 'light.kitchen_table_light']);
  assert.ok(tiles.every((t) => t.label && (t.icon === 'bulb' || t.icon === 'strip')));
  const room = { key: 'x', name: 'X', switches: [{ entity: 'light.deck_2' }, { entity: 'light.kitchen_table_light' }] };
  const e = ents();
  e['light.deck_2'] = { id: 'light.deck_2', domain: 'light', name: 'Deck 2', state: 'on', attrs: { caps: { dim: true } } };
  assert.deepEqual(M.tileLights(room, e, { entities: { 'light.deck_2': { on: true, zone: 'indoor' } } }).map((t) => t.id), ['light.kitchen_table_light'], 'a light enabled in the Christmas Lights room is not a tile');
  assert.deepEqual(M.tileLights(room, e, { entities: { 'light.deck_2': { on: false, zone: 'indoor' } } }).map((t) => t.id), ['light.deck_2', 'light.kitchen_table_light'], 'one that is not enabled there is');
  const named = ents();
  named['light.kitchen_island_lights'].name = 'Kitchen Christmas Lights';
  assert.ok(!M.tileLights(k, named, {}).some((t) => t.id === 'light.kitchen_island_lights'), 'a light named for Christmas is not a tile');
  assert.deepEqual(M.tileLights(null, ents(), {}), []);
});

test('the picker opens by capability: color or white gets the full picker, brightness-only gets brightness, on/off-only and unavailable do not open', () => {
  assert.equal(M.pickerKind(light({ dim: true, color: true, ct: true })), 'full');
  assert.equal(M.pickerKind(light({ dim: true, color: false, ct: true })), 'full');
  assert.equal(M.pickerKind(light({ dim: true })), 'bri');
  assert.equal(M.pickerKind(light({ dim: false })), 'none');
  assert.equal(M.pickerKind({ ...light({ dim: true, color: true }), state: 'unavailable' }), 'none');
  assert.deepEqual(M.pickerModes(light({ color: true })), { color: true, white: false }, 'no color temperature, no white button');
  assert.deepEqual(M.pickerModes(light({ color: true, ct: true })), { color: true, white: true });
});

test('the picker starts on white for a light in color temperature mode, else on the color wheel', () => {
  assert.equal(M.startMode(light({ color: true, ct: true }, { color_mode: 'color_temp' })), 'white');
  assert.equal(M.startMode(light({ color: true, ct: true }, { color_mode: 'hs' })), 'color');
  assert.equal(M.startMode(light({ ct: true }, { color_mode: 'color_temp' })), 'white');
  assert.equal(M.startMode(light({ color: true }, { color_mode: 'hs' })), 'color');
});

test('wheel geometry: hue and saturation map to a point and back, red sits at 330 degrees, the center is white, the edge is saturated', () => {
  const p = M.hsToPoint(28, 64.7);
  assert.ok(Math.abs(p.x * 580 - 283.5) < 1 && Math.abs(p.y * 580 - 102.5) < 1, 'the mock\'s pin: hue 28, saturation 64.7');
  assert.deepEqual(M.hsToPoint(0, 0), { x: 0.5, y: 0.5 });
  const red = M.hsToPoint(0, 100);
  assert.ok(red.x < 0.5 && red.y < 0.5, 'red is up and to the left of center');
  for (const [h, s] of [[0, 100], [90, 50], [180, 100], [270, 25], [359, 80], [28, 65]]) {
    const q = M.hsToPoint(h, s);
    const [h2, s2] = M.pointToHs((q.x - 0.5) * 2, (q.y - 0.5) * 2);
    assert.ok(Math.abs(s2 - s) <= 1 && (Math.min(Math.abs(h2 - h), 360 - Math.abs(h2 - h)) <= 1 || s === 0), `round trip ${h},${s} -> ${h2},${s2}`);
  }
  assert.deepEqual(M.pointToHs(0, 0)[1], 0);
  assert.equal(M.pointToHs(3, 0)[1], 100, 'past the edge stays on the edge');
});

test('warm to cool white: warm at the top, snapped to 50 K inside the light\'s own range', () => {
  assert.equal(M.fracToKelvin(0, 2000, 6500), 2000);
  assert.equal(M.fracToKelvin(1, 2000, 6500), 6500);
  assert.equal(M.fracToKelvin(0.5, 2200, 6500) % 50, 0);
  assert.ok(M.fracToKelvin(-3, 2000, 6500) >= 2000 && M.fracToKelvin(9, 2000, 6500) <= 6500);
  assert.equal(M.kelvinToFrac(2000, 2000, 6500), 0);
  assert.equal(M.kelvinToFrac(6500, 2000, 6500), 1);
});
