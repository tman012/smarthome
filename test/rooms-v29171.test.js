'use strict';
// v2.9.171: the per-room config (Main lights + any entities), its seeding from the old rooms data, the vacuum row helpers, and the
// vacuum services allowlist.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { cleanRoomConfig, clean } = require('../lib/settings');
const { ALLOWED, validateServiceCall } = require('../lib/services');
const { seedSettings } = require('../lib/seed');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);

test('cleanRoomConfig keeps valid entities, de-dupes, limits Main to lights and switches, and drops junk', () => {
  const c = cleanRoomConfig({
    kitchen: { main: { label: ' Main ', lights: ['light.a', 'light.a', 'fan.x', 'switch.s', 'bad'] }, items: [{ id: 'vacuum.v', name: '  Robot  ' }, { id: 'vacuum.v' }, { id: 'sensor.t', name: '' }, { id: 'NOPE' }, 'x'] },
    'Bad Key!': { main: { lights: ['light.z'] }, items: [] },
    empty: null,
  });
  assert.deepEqual(Object.keys(c), ['kitchen']);
  assert.deepEqual(c.kitchen.main.lights, ['light.a', 'switch.s']);
  assert.deepEqual(c.kitchen.items, [{ id: 'vacuum.v', name: 'Robot' }, { id: 'sensor.t' }]);
  const d = clean({ rooms: { v3: true, config: { kitchen: { main: { lights: [] }, items: [] } } } });
  assert.equal(d.rooms.v3, true);
  assert.ok(d.rooms.config.kitchen);
  assert.equal(clean({}).rooms.v3, false);
});

test('vacuumView: Docked / Cleaning / Returning / Error with the battery, and which buttons apply', async () => {
  const { vacuumView, rowKind } = await load('room-rows.js');
  const ents = { 'sensor.robo_battery': { state: '83' } };
  const v = (state, features = 13084 | 8192) => ({ domain: 'vacuum', state, attrs: { features } });
  assert.deepEqual((({ status, primary, canDock }) => ({ status, primary, canDock }))(vacuumView('vacuum.robo', v('docked'), ents)), { status: 'Docked · 83%', primary: 'start', canDock: false });
  assert.deepEqual((({ status, primary, canDock, cleaning }) => ({ status, primary, canDock, cleaning }))(vacuumView('vacuum.robo', v('cleaning'), ents)), { status: 'Cleaning · 83%', primary: 'pause', canDock: true, cleaning: true });
  assert.equal(vacuumView('vacuum.robo', v('returning'), ents).status, 'Returning · 83%');
  assert.equal(vacuumView('vacuum.robo', v('error'), ents).error, true);
  assert.equal(vacuumView('vacuum.robo', { domain: 'vacuum', state: 'docked', attrs: { battery: 55 } }, {}).status, 'Docked · 55%');
  assert.equal(vacuumView('vacuum.robo', null, ents).status, 'Unavailable');
  assert.equal(vacuumView('vacuum.robo', v('unavailable'), ents).canPrimary, false);
  assert.equal(rowKind('vacuum.x'), 'vacuum');
  assert.equal(rowKind('fan.x'), 'fan');
  assert.equal(rowKind('sensor.x'), 'value');
  assert.equal(rowKind('scene.x'), 'run');
});

test('the vacuum services are allowlisted with no data fields; anything else is refused', () => {
  assert.deepEqual(Object.keys(ALLOWED.vacuum).sort(), ['pause', 'return_to_base', 'start', 'stop']);
  assert.equal(validateServiceCall({ domain: 'vacuum', service: 'start', entity_id: 'vacuum.roborock_s6_pure' }).ok, true);
  assert.equal(validateServiceCall({ domain: 'vacuum', service: 'clean_spot', entity_id: 'vacuum.roborock_s6_pure' }).ok, false);
  assert.equal(validateServiceCall({ domain: 'vacuum', service: 'start', entity_id: 'vacuum.x', data: { fan_speed: 'max' } }).ok, false);
});

test('seeding: every room gets Main over its lights, its fans, and its own Roborock (never the dock); saved configs are kept', async () => {
  const R = await load('rooms.js');
  const L = await load('layout.js');
  const groups = [
    { kind: 'area', key: 'area:kitchen', name: 'Kitchen', ids: ['light.kitchen_island_lights', 'light.kitchen_table_light', 'fan.kitchen_table', 'vacuum.roborock_s6_pure'], hiddenIds: ['sensor.roborock_s6_pure_battery'] },
    { kind: 'area', key: 'area:family_room', name: 'Family Room', ids: ['light.family_room_lamp', 'switch.family_room_roborock_s8_dock_dust_emptying', 'vacuum.family_room_roborock_s8'], hiddenIds: [] },
    { kind: 'area', key: 'area:office', name: 'Office', ids: ['light.office'], hiddenIds: [] },
  ];
  const ent = (id, state = 'on', extra = {}) => [id, { id, domain: id.split('.')[0], state, name: id, attrs: {}, ...extra }];
  const entities = Object.fromEntries([
    ent('light.kitchen_island_lights'), ent('light.kitchen_table_light'), ent('fan.kitchen_table', 'off'), ent('vacuum.roborock_s6_pure', 'docked'),
    ent('sensor.roborock_s6_pure_battery', '83'), ent('light.family_room_lamp'), ent('switch.family_room_roborock_s8_dock_dust_emptying', 'off'),
    ent('vacuum.family_room_roborock_s8', 'docked'), ent('light.office'),
  ]);
  const st = clean({ cameras: { seeded: true }, rooms: { seeded: true, order: ['kitchen', 'family_room'], entities: { kitchen: { whole: { exclude: ['light.kitchen_table_light'] } } }, config: { office: { main: { label: 'Desk', lights: ['light.office'] }, items: [{ id: 'sensor.x', name: 'Temp' }] } } } });
  const out = seedSettings(st, { groups, entities, config: {} }, {}, R, L);
  const cfg = out.rooms.config;
  assert.equal(out.rooms.v3, true);
  assert.deepEqual(cfg.kitchen.main.lights, ['light.kitchen_island_lights']);
  assert.deepEqual(cfg.kitchen.items.map((x) => x.id), ['fan.kitchen_table', 'vacuum.roborock_s6_pure']);
  assert.deepEqual(cfg.family_room.items.map((x) => x.id), ['vacuum.family_room_roborock_s8']);
  assert.deepEqual(cfg.office, { main: { label: 'Desk', lights: ['light.office'] }, items: [{ id: 'sensor.x', name: 'Temp' }] }, 'a saved room config is never replaced');
  assert.deepEqual(out.rooms.entities, st.rooms.entities, 'the old per-room data stays as it was');
  assert.deepEqual(out.rooms.order.slice(0, 2), ['kitchen', 'family_room']);
  // Seeding again changes nothing.
  const again = seedSettings(out, { groups, entities, config: {} }, {}, R, L);
  assert.equal(again, null);
});
