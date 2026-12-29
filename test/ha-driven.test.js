'use strict';
// v2.9.83: rooms and cameras come from Home Assistant and are arranged in Settings. Settings are seeded once from what the panel
// shows, so nothing changes on the day of the update; after that, entities new to Home Assistant show on their own.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { loadRooms } = require('../lib/rooms');
const { seedSettings } = require('../lib/seed');
const S = require('../lib/settings');
const { startStack } = require('./helpers');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let R; let L;
before(async () => { R = await import(pub('rooms.js')); L = await import(pub('layout.js')); });

const fixture = (edit) => { const fx = JSON.parse(JSON.stringify(withLiveShape(makeStateFixtures()))); if (edit) edit(fx); return fx; };
const model = (edit) => buildModel(fixture(edit));
const plates = (b, settings) => R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings })
  .map((r) => [r.key, r.name, R.plateGangs(r, b.entities).map((g) => (g.whole ? `${g.label}[${g.members.join(',')}]` : g.id))]);
const seed = (b, st = S.defaults()) => S.clean(seedSettings(st, b, loadRooms(), R, L));
const addLight = (fx, id, area, name) => {
  fx.states.push({ entity_id: id, state: 'off', attributes: { friendly_name: name, supported_color_modes: ['brightness'], color_mode: null } });
  fx.entities.push({ entity_id: id, area_id: area, device_id: null, disabled_by: null, hidden_by: null, entity_category: null });
};

test('seeding keeps every room exactly as it was, Kitchen included, and marks rooms and cameras seeded', () => {
  const b = model();
  const st = S.defaults(); st.rooms.hidden = ['office'];
  const s = seed(b, st);
  assert.equal(s.rooms.seeded, true);
  assert.equal(s.cameras.seeded, true);
  assert.deepEqual(plates(b, s), plates(b, st));
  assert.deepEqual(s.rooms.entities.kitchen.added, ['light.kitchen_table_light', 'fan.kitchen_table'], 'rooms.json extras become entities added to Kitchen');
  assert.deepEqual(s.rooms.hidden, ['office']);
  assert.deepEqual(L.homeCameras(b.entities, s), L.pickCameras(L.CAMERAS, b.entities));
  assert.equal(seedSettings(s, b, loadRooms(), R, L), null, 'seeding happens once');
  assert.equal(seedSettings(S.defaults(), { groups: [], entities: {} }, loadRooms(), R, L), null, 'never without Home Assistant areas');
});

test('a light added to an area in Home Assistant shows on that room\'s plate and joins Whole Room; Settings can turn it off', () => {
  const s = seed(model());
  const b = model((fx) => addLight(fx, 'light.kitchen_pantry', 'kitchen', 'Kitchen Pantry'));
  const k = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: s }).find((r) => r.key === 'kitchen');
  assert.deepEqual(k.switches.map((x) => x.entity), ['light.kitchen_island_lights', 'light.kitchen_table_light', 'fan.kitchen_table', 'light.kitchen_pantry']);
  const gangs = R.plateGangs(k, b.entities);
  assert.deepEqual(gangs[0].members, ['light.kitchen_island_lights', 'light.kitchen_table_light', 'light.kitchen_pantry']);
  const off = JSON.parse(JSON.stringify(s));
  off.rooms.entities.kitchen.order.push('light.kitchen_pantry');
  off.rooms.entities.kitchen.hidden.push('light.kitchen_pantry');
  const k2 = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: S.clean(off) }).find((r) => r.key === 'kitchen');
  assert.ok(!k2.switches.some((x) => x.entity === 'light.kitchen_pantry'));
  const cat = S.roomCatalog({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: s }).find((r) => r.key === 'kitchen');
  assert.equal(cat.entities.find((e) => e.id === 'light.kitchen_pantry').on, true, 'Settings lists it as on');
  assert.equal(cat.entities.find((e) => e.id === 'switch.kitchen_show_do_not_disturb').on, false, 'what was off at seeding stays off');
});

test('Whole Room can be renamed, can leave a light out and can take in a switch of the room; never a fan', () => {
  const b = model();
  const s = seed(b);
  s.rooms.entities.kitchen.whole = { label: 'Everything', exclude: ['light.kitchen_table_light'], include: ['switch.kitchen_show_do_not_disturb', 'fan.kitchen_table'] };
  const c = S.clean(s);
  assert.deepEqual(c.rooms.entities.kitchen.whole.include, ['switch.kitchen_show_do_not_disturb'], 'fans are dropped');
  const k = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: c }).find((r) => r.key === 'kitchen');
  const w = R.plateGangs(k, b.entities)[0];
  assert.equal(w.label, 'Everything');
  assert.deepEqual(w.members, ['light.kitchen_island_lights', 'switch.kitchen_show_do_not_disturb']);
  const cat = S.roomCatalog({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: c }).find((r) => r.key === 'kitchen');
  assert.equal(cat.whole.label, 'Everything');
  assert.deepEqual(cat.whole.members.filter((m) => m.on).map((m) => m.id), w.members);
  c.rooms.entities.kitchen.whole = { exclude: ['light.kitchen_island_lights', 'light.kitchen_table_light'] };
  const k2 = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: S.clean(c) }).find((r) => r.key === 'kitchen');
  assert.ok(!R.plateGangs(k2, b.entities).some((g) => g.whole), 'no members, no Whole Room paddle');
});

test('rooms can be renamed and can add an entity from anywhere in Home Assistant; up to eight switches', () => {
  const b = model();
  const s = seed(b);
  s.rooms.names = { kitchen: 'Galley' };
  const other = Object.keys(b.entities).find((id) => id.startsWith('light.') && !b.entities[id].hidden && !(b.entities[id].attrs || {}).group && !s.rooms.entities.kitchen.order.includes(id));
  s.rooms.entities.kitchen.added.push(other);
  const c = S.clean(s);
  const k = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: c }).find((r) => r.key === 'kitchen');
  assert.equal(k.name, 'Galley');
  assert.ok(k.switches.some((x) => x.entity === other));
  assert.equal(R.MAX_GANGS, 8);
  assert.ok(S.plateCandidates(b.entities, b.groups).some((e) => e.id === other));
});

test('cameras: a camera new to Home Assistant waits in Settings until it is added, also one hidden there', () => {
  const b = model();
  const s = seed(b);
  const b2 = model((fx) => {
    fx.states.push({ entity_id: 'camera.garage_cam', state: 'idle', attributes: { friendly_name: 'Garage Cam', supported_features: 2 } });
  });
  const before = L.pickCameras(L.CAMERAS, b.entities);
  const on = () => S.cameraCatalog(b2.entities, S.clean(s)).find((x) => x.id === 'camera.garage_cam').on;
  assert.deepEqual(L.homeCameras(b2.entities, s), before);
  assert.equal(on(), false);
  b2.entities['camera.garage_cam'].hidden = true;
  s.cameras.order.push('camera.garage_cam');
  assert.deepEqual(L.homeCameras(b2.entities, S.clean(s)), [...before, 'camera.garage_cam']);
  assert.equal(on(), true);
  s.cameras.hidden.push('camera.garage_cam');
  assert.ok(!L.homeCameras(b2.entities, S.clean(s)).includes('camera.garage_cam'));
});

test('climate pills can be renamed and pinned to a thermostat; empty values keep the defaults', () => {
  L.applyClimateSettings({ climate: { main: { id: 'climate.upstairs', name: 'Downstairs' }, second: { id: '', name: '' } } });
  assert.equal(L.CLIMATE_PILLS[0].id, 'climate.upstairs');
  assert.equal(L.CLIMATE_PILLS[0].name, 'Downstairs');
  assert.equal(L.CLIMATE_PILLS[1].id, 'climate.upstairs');
  assert.equal(L.CLIMATE_PILLS[1].name, 'Second Floor');
  L.applyClimateSettings({});
  assert.equal(L.CLIMATE_PILLS[0].id, 'climate.main_floor');
  assert.equal(L.CLIMATE_PILLS[0].name, 'Main Floor');
  assert.deepEqual(S.clean({ climate: { main: { id: 'light.x', name: ' A  B ' } } }).climate.main, { id: '', name: 'A B' });
});

test('the server seeds Settings once Home Assistant is connected, serves the catalogs, and a pre-v2.9.83 page cannot unseed', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-seed-'));
  const s = await startStack({ dataDir, pin: '' });
  try {
    let get;
    for (let i = 0; i < 40; i++) {
      get = await s.req({ path: '/api/settings' });
      if (get.json.settings.rooms.seeded) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(get.json.settings.rooms.seeded, true);
    assert.equal(get.json.settings.cameras.seeded, true);
    assert.ok(Array.isArray(get.json.catalog.addable) && get.json.catalog.addable.length);
    assert.ok(Array.isArray(get.json.catalog.cameras));
    assert.ok(get.json.catalog.climate && Array.isArray(get.json.catalog.climate.pills));
    const k = get.json.catalog.rooms.find((r) => r.key === 'kitchen');
    assert.ok(k && k.whole && k.whole.members.length);
    const old = JSON.parse(JSON.stringify(get.json.settings));
    delete old.rooms.seeded; delete old.cameras; delete old.climate;
    const post = await s.req({ method: 'POST', path: '/api/settings', headers: { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` }, body: old });
    assert.equal(post.status, 200);
    assert.equal(post.json.settings.rooms.seeded, true);
    assert.equal(post.json.settings.cameras.seeded, true);
    assert.ok(!get.text.includes(s.token));
  } finally { await s.close(); }
});

test('every Home Assistant area is a room: one with only a TV, and one with nothing at all (v2.9.116)', () => {
  const tweak = (fx) => {
    fx.areas.push({ area_id: 'master_bedroom', name: 'Master Bedroom' }, { area_id: 'upstairs_hallway', name: 'Upstairs Hallway' });
    fx.states.push({ entity_id: 'media_player.android_tv_192_168_1_168', state: 'idle', attributes: { friendly_name: 'Android TV 192.168.1.168', device_class: 'tv' } });
    fx.entities.push({ entity_id: 'media_player.android_tv_192_168_1_168', area_id: 'master_bedroom', device_id: null, disabled_by: null, hidden_by: null, entity_category: null });
  };
  const before = model();
  const b = model(tweak);
  assert.ok(b.groups.some((g) => g.key === 'area:master_bedroom'), 'the TV-only area has its group');
  assert.ok(b.groups.some((g) => g.key === 'area:upstairs_hallway' && !g.ids.length), 'an area with nothing has an empty group');
  // a saved Settings (seeded, with a room order) before the areas existed: they join at the end, the empty one starts off, nothing else moves
  const st = seed(before); st.rooms.order = ['kitchen', 'living_room']; st.rooms.hidden = ['office']; st.rooms.names = { kitchen: 'The Kitchen' };
  const s = S.clean(seedSettings(st, b, loadRooms(), R, L));
  assert.deepEqual(s.rooms.order.slice(0, 2), ['kitchen', 'living_room']);
  assert.ok(s.rooms.order.includes('master_bedroom') && s.rooms.order.includes('upstairs_hallway'));
  assert.deepEqual(s.rooms.hidden.sort(), ['office', 'upstairs_hallway']);
  assert.equal(s.rooms.names.kitchen, 'The Kitchen');
  assert.deepEqual(s.rooms.entities, st.rooms.entities, 'room customizations stay');
  assert.equal(seedSettings(s, b, loadRooms(), R, L), null, 'once');
  // the Settings list and the panel's room list both have it
  const cat = S.roomCatalog({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: s });
  const mb = cat.find((r) => r.key === 'master_bedroom');
  assert.ok(mb && mb.name === 'Master Bedroom' && mb.entities.length === 0 && mb.hidden === false);
  assert.equal(cat.find((r) => r.key === 'upstairs_hallway').hidden, true);
  const ch = R.roomChoices({ groups: b.groups, entities: b.entities, rooms: loadRooms(), settings: s });
  const room = ch.find((r) => r.key === 'master_bedroom');
  assert.ok(room && room.switches.length === 0 && R.plateGangs(room, b.entities).length === 0);
  assert.ok(!ch.some((r) => r.key === 'upstairs_hallway'), 'turned off in Settings');
});
