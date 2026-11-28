'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildModel, Model } = require('../lib/model');
const { makeFixtures } = require('../lib/fixtures');

const fx = makeFixtures();
const model = buildModel(fx);
const group = (key) => model.groups.find((g) => g.key === key);

test('entities group by area from the entity registry', () => {
  const lr = group('area:living_room');
  assert.equal(lr.kind, 'area');
  assert.equal(lr.name, 'Living Room');
  for (const id of ['light.living_room_ceiling', 'climate.living_room_thermostat', 'cover.living_room_blinds', 'fan.living_room_fan', 'sensor.living_room_temperature']) {
    assert.ok(lr.ids.includes(id), id);
  }
});

test('an entity without its own area falls back to its device area', () => {
  assert.ok(group('area:living_room').ids.includes('media_player.living_room_speaker'));
  assert.ok(group('area:entry').ids.includes('lock.front_door'));
  assert.ok(group('area:entry').ids.includes('camera.front_door'));
  assert.ok(group('area:office').ids.includes('media_player.office_tv'));
});

test('entities with no area fall back to grouping by domain', () => {
  const scenes = group('domain:scene');
  assert.equal(scenes.kind, 'domain');
  assert.equal(scenes.name, 'Scenes');
  assert.deepEqual([...scenes.ids].sort(), ['scene.all_off', 'scene.good_morning', 'scene.movie_night']);
  assert.ok(group('domain:script').ids.includes('script.goodnight'));
  assert.ok(group('domain:automation').ids.includes('automation.porch_lights_at_sunset'));
  assert.ok(group('domain:input_boolean').ids.includes('input_boolean.guest_mode'));
  assert.ok(group('domain:sensor').ids.includes('sensor.outdoor_temperature'));
  assert.ok(group('domain:binary_sensor').ids.includes('binary_sensor.internet'));
  assert.equal(group('domain:select').name, 'Selectors');
  assert.ok(group('domain:select').ids.includes('input_select.house_mode'));
});

test('a device pointing at an unknown area is treated as having no area', () => {
  assert.ok(group('domain:sensor').ids.includes('sensor.orphan_reading'));
  assert.ok(!model.groups.some((g) => g.key === 'area:gone_area'));
});

test('areas come first (alphabetical), then domain groups', () => {
  const kinds = model.groups.map((g) => g.kind);
  assert.equal(kinds.indexOf('domain'), kinds.lastIndexOf('area') + 1);
  const areaNames = model.groups.filter((g) => g.kind === 'area').map((g) => g.name);
  assert.deepEqual(areaNames, [...areaNames].sort((a, b) => a.localeCompare(b)));
  assert.equal(areaNames.length, 7);
});

test('disabled, hidden and config/diagnostic entities are kept out of the default lists', () => {
  const all = model.groups.flatMap((g) => g.ids);
  for (const id of ['light.old_bulb', 'switch.living_room_boost', 'sensor.living_room_ceiling_rssi', 'button.living_room_restart', 'sensor.front_door_battery']) {
    assert.ok(!all.includes(id), id);
  }
  assert.equal(model.entities['light.old_bulb'], undefined, 'disabled entities are dropped entirely');
  const hidden = model.groups.flatMap((g) => g.hiddenIds);
  assert.deepEqual([...hidden].sort(), ['button.living_room_restart', 'sensor.front_door_battery', 'sensor.living_room_ceiling_rssi', 'switch.living_room_boost']);
  assert.ok(group('area:living_room').hiddenIds.includes('switch.living_room_boost'));
  assert.ok(group('area:entry').hiddenIds.includes('sensor.front_door_battery'), 'category + device-area fallback');
  for (const id of hidden) assert.equal(model.entities[id].hidden, true);
});

test('system domains never appear', () => {
  for (const id of ['conversation.home_assistant', 'tts.google_en_com']) assert.equal(model.entities[id], undefined);
});

test('every discovered entity belongs to exactly one group, and ids are unique', () => {
  const ids = model.groups.flatMap((g) => [...g.ids, ...g.hiddenIds]);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), Object.keys(model.entities).sort());
});

test('area prefix is stripped from names, domain-group names are untouched', () => {
  assert.equal(model.entities['light.living_room_ceiling'].name, 'Ceiling');
  assert.equal(model.entities['light.bedside_left'].name, 'Bedside Left');
  assert.equal(model.entities['sensor.outdoor_temperature'].name, 'Outdoor Temperature');
});

test('groups order controls before read-only sensors', () => {
  const ids = group('area:living_room').ids.map((id) => id.split('.')[0]);
  assert.ok(ids.indexOf('light') < ids.indexOf('climate'));
  assert.ok(ids.indexOf('media_player') < ids.indexOf('sensor'));
  assert.ok(ids.lastIndexOf('sensor') < ids.indexOf('binary_sensor'));
});

test('light capabilities derive from supported_color_modes', () => {
  const caps = (id) => model.entities[id].attrs.caps;
  assert.deepEqual(caps('light.living_room_ceiling'), { dim: true, color: true, ct: true });
  assert.deepEqual(caps('light.living_room_lamp'), { dim: true, color: false, ct: false });
  assert.deepEqual(caps('light.office_desk'), { dim: true, color: false, ct: true });
  assert.deepEqual(caps('light.entry_pendant'), { dim: true, color: false, ct: false });
  assert.deepEqual(model.entities['light.garage_shelf'].attrs.caps, { dim: false, color: false, ct: false });
});

test('climate, cover, fan and media capabilities derive from supported_features', () => {
  assert.deepEqual(model.entities['climate.living_room_thermostat'].attrs.caps, { target: true, range: false });
  assert.deepEqual(model.entities['climate.primary_bedroom'].attrs.caps, { target: true, range: true });
  assert.deepEqual(model.entities['cover.living_room_blinds'].attrs.caps, { open: true, close: true, position: true, stop: true });
  assert.deepEqual(model.entities['cover.garage_door'].attrs.caps, { open: true, close: true, position: false, stop: false });
  assert.deepEqual(model.entities['fan.living_room_fan'].attrs.caps, { speed: true, oscillate: true });
  const m = model.entities['media_player.living_room_speaker'].attrs;
  assert.equal(m.caps.next, true);
  assert.equal(m.caps.volume, true);
  assert.equal(m.caps.source, true);
  assert.equal(model.entities['media_player.kitchen_display'].attrs.caps.next, false);
});

test('client-bound attributes are an allowlist; media/camera pictures are rewritten to server routes', () => {
  const m = model.entities['media_player.living_room_speaker'].attrs;
  assert.match(m.art, /^\/api\/media\/media_player\.living_room_speaker\?v=[0-9a-f]{8}$/);
  assert.ok(!JSON.stringify(model).includes('fixturetoken'));
  assert.equal(model.entities['camera.garage'].attrs.cam, '/api/camera/camera.garage');
  assert.equal(model.entities['sensor.living_room_temperature'].attrs.unit_of_measurement, '°F');
  assert.equal(model.entities['light.living_room_ceiling'].attrs.supported_features, undefined);
});

test('works with no registries at all: everything groups by domain', () => {
  const bare = buildModel({ states: fx.states });
  assert.ok(bare.groups.every((g) => g.kind === 'domain'));
  assert.ok(bare.groups.find((g) => g.key === 'domain:light').ids.length >= 10);
});

test('Model.applyChange reports updates, no-ops and rebuilds', () => {
  const m = new Model();
  m.setStates(fx.states); m.setRegistries({ areas: fx.areas, devices: fx.devices, entities: fx.entities }); m.rebuild();
  const lamp = fx.states.find((s) => s.entity_id === 'light.living_room_lamp');
  const off = { ...lamp, state: 'off', attributes: { ...lamp.attributes, brightness: null } };
  const r = m.applyChange(lamp.entity_id, off);
  assert.equal(r.type, 'update');
  assert.equal(r.view.state, 'off');
  assert.equal(m.applyChange(lamp.entity_id, { ...off, last_updated: 'later' }).type, 'none');
  assert.equal(m.applyChange('light.brand_new', { entity_id: 'light.brand_new', state: 'on', attributes: {} }).type, 'rebuild');
  assert.ok(m.has('light.brand_new'));
  assert.equal(m.applyChange('light.brand_new', null).type, 'rebuild');
  assert.ok(!m.has('light.brand_new'));
  assert.equal(m.applyChange('conversation.x', { entity_id: 'conversation.x', state: 'unknown', attributes: {} }).type, 'none');
});

test('fan views expose preset modes and direction only when the entity advertises them', () => {
  const { makeStateFixtures, withKitchenFan, FANS } = require('../lib/state-fixture');
  const view = (kind) => buildModel(withKitchenFan(makeStateFixtures(), kind)).entities['fan.kitchen_table'].attrs;
  const full = view('full');
  assert.deepEqual(full.caps, { speed: true, oscillate: true, direction: true, preset: true });
  assert.deepEqual(full.preset_modes, FANS.full.attributes.preset_modes);
  assert.equal(full.direction, 'forward');
  assert.equal(full.percentage_step, 25);
  const speed = view('speed');
  assert.deepEqual(speed.caps, { speed: true, oscillate: false });
  assert.equal(speed.preset_modes, undefined);
  assert.equal(speed.direction, undefined);
  assert.deepEqual(view('minimal').caps, { speed: false, oscillate: false });
});

test('a playing media player carries when its position was last written (epoch ms, age in seconds) and the raw position; an idle one carries none', () => {
  const id = 'media_player.living_room_speaker';
  const at = new Date(Date.now() - 45000).toISOString();
  const states = fx.states.map((s) => (s.entity_id === id ? { ...s, state: 'playing', attributes: { ...s.attributes, media_duration: 200, media_position: 30, media_position_updated_at: at } } : s));
  const a = buildModel({ states, entities: fx.entities, areas: fx.areas, devices: fx.devices }).entities[id].attrs;
  assert.equal(a.upd, Date.parse(at));
  assert.ok(a.age >= 45 && a.age <= 47, `age ${a.age}`);
  assert.equal(a.rp, 30);
  const idle = states.map((s) => (s.entity_id === id ? { ...s, state: 'idle' } : s));
  const b = buildModel({ states: idle, entities: fx.entities, areas: fx.areas, devices: fx.devices }).entities[id].attrs;
  assert.equal(b.upd, undefined);
  assert.equal(b.age, undefined);
  assert.equal(b.rp, undefined);
});

test('WLED registry siblings: a controller light carries its Main light and Preset select by device, not by id; Kasa switches are tagged', () => {
  const st = (id, state, attributes = {}) => ({ entity_id: id, state, attributes, last_changed: '2026-11-28T00:00:00Z', last_updated: '2026-11-28T00:00:00Z', context: {} });
  const reg = (entity_id, platform, original_name, device_id) => ({ entity_id, platform, original_name, device_id, area_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null });
  const m = buildModel({
    states: [st('light.office', 'on'), st('light.office_main', 'off'), st('light.office_segment_1', 'on'), st('select.office_preset', 'Snow'), st('light.office_4', 'on'), st('light.office_office_main', 'on'), st('switch.plug', 'off')],
    areas: [], devices: [],
    entities: [reg('light.office', 'wled', null, 'd1'), reg('light.office_main', 'wled', 'Main', 'd1'), reg('light.office_segment_1', 'wled', 'Segment 1', 'd1'), reg('select.office_preset', 'wled', 'Preset', 'd1'),
      reg('light.office_4', 'wled', null, 'd2'), reg('light.office_office_main', 'wled', 'Main', 'd2'), reg('switch.plug', 'tplink', null, 'd3')],
  });
  const e = m.entities;
  assert.equal(e['light.office'].main, 'light.office_main');
  assert.equal(e['light.office'].preset, 'select.office_preset');
  assert.equal(e['light.office'].plat, 'wled');
  assert.equal(e['light.office_4'].main, 'light.office_office_main', 'by device: the id does not say');
  assert.equal(e['light.office_main'].plat, undefined);
  assert.equal(e['light.office_segment_1'].plat, undefined);
  assert.equal(e['switch.plug'].plat, 'tplink');
});
