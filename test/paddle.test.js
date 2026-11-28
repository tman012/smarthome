'use strict';
// What a paddle and its slider mean, in Node: the fan's Low/Med/Med Hi/High stops (no Off on the slider), where each device sits
// on its track, and the call a level turns into. A light slider's bottom is 1%; Off is the paddle itself.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let P; let built;
before(async () => {
  global.localStorage = { getItem: () => null, setItem: () => {} };
  global.location = { replace() {} };
  P = await import(pub('paddle.js'));
  built = buildModel(withLiveShape(makeStateFixtures()));
});

const view = (id, over = {}) => { const v = JSON.parse(JSON.stringify(built.entities[id])); return { ...v, ...over, attrs: { ...v.attrs, ...(over.attrs || {}) } }; };
const light = { id: 'light.kitchen_island_lights', kind: 'light', dimmer: true };
const fan = { id: 'fan.kitchen_table', kind: 'fan', speeds: null };
const speedFan = (step) => ({ id: 'fan.x', domain: 'fan', name: 'X', state: 'on', attrs: { caps: { speed: true }, percentage_step: step, percentage: 0 } });

test('fan stops: Low, Med, Med Hi, High, snapped to the fan\'s own step, with no Off', () => {
  assert.deepEqual(P.fanStops(speedFan(1), fan.speeds).map((s) => [s.name, s.pct, s.label]), [['low', 25, 'LOW'], ['medium', 50, 'MED'], ['medium_high', 75, 'MED HI'], ['high', 100, 'HIGH']]);
  assert.deepEqual(P.fanStops(speedFan(25), fan.speeds).map((s) => s.pct), [25, 50, 75, 100]);
  assert.deepEqual(P.fanStops(speedFan(100 / 12), fan.speeds).map((s) => s.pct), [25, 50, 75, 100]);
  assert.deepEqual(P.fanStops(speedFan(1), ['off', 'low', 'high']).map((s) => [s.name, s.pct]), [['low', 50], ['high', 100]], 'rooms.json can list fewer stops');
  assert.deepEqual(P.fanStops(speedFan(100 / 3), fan.speeds).map((s) => s.name), ['low', 'medium', 'high'], 'three steps get three names');
  assert.deepEqual(P.fanStops(speedFan(50), fan.speeds).map((s) => [s.name, s.pct]), [['low', 50], ['high', 100]], 'two steps get Low and High');
});

test('a fan with only preset modes gets its presets as stops, and one with neither has no slider', () => {
  const presets = { id: 'fan.p', domain: 'fan', name: 'P', state: 'on', attrs: { caps: {}, preset_modes: ['auto', 'sleep', 'breeze'] } };
  assert.deepEqual(P.fanStops(presets, fan.speeds).map((s) => s.name), ['sleep', 'breeze'], 'auto is a mode, not a speed');
  assert.equal(P.fanStops({ id: 'fan.n', domain: 'fan', name: 'N', state: 'on', attrs: { caps: {} } }, fan.speeds), null);
});

test('the Kitchen fan\'s real shape: four named speeds on 12 steps, no Off', () => {
  const v = view('fan.kitchen_table');
  const stops = P.fanStops(v, fan.speeds);
  assert.equal(stops.length, 4);
  assert.deepEqual(stops.map((s) => s.name), ['low', 'medium', 'medium_high', 'high']);
  assert.deepEqual(stops.map((s) => s.pct), [25, 50, 75, 100]);
  assert.deepEqual(stops.map((s) => s.label), ['LOW', 'MED', 'MED HI', 'HIGH']);
});

test('levels: a light reads its brightness (0 off), a fan its nearest named speed (0 is Low, and also off-at-rest), a dead device 0', () => {
  assert.equal(P.levelOf(light, view(light.id, { state: 'on', attrs: { brightness: 255 } })), 100);
  assert.equal(P.levelOf(light, view(light.id, { state: 'on', attrs: { brightness: 102 } })), 40);
  assert.equal(P.levelOf(light, view(light.id, { state: 'on', attrs: { brightness: 1 } })), 1, 'on is never shown as zero');
  assert.equal(P.levelOf(light, view(light.id, { state: 'off' })), 0);
  assert.equal(P.levelOf(light, view(light.id, { state: 'unavailable' })), 0);
  const f = (state, percentage) => ({ ...speedFan(1), state, attrs: { ...speedFan(1).attrs, percentage } });
  assert.equal(P.levelOf(fan, f('off', 0)), 0);
  assert.equal(P.levelOf(fan, f('on', 25)), 0, '25 is Low');
  assert.equal(P.levelOf(fan, f('on', 33)), 0, '33 is nearer Low than Med');
  assert.equal(P.levelOf(fan, f('on', 60)), 1, '60 is nearer Med than Med Hi');
  assert.equal(P.levelOf(fan, f('on', 100)), 3);
  assert.equal(P.levelOf(fan, f('on', undefined)), 0, 'on at an unknown speed shows the lowest stop');
  assert.equal(P.levelOf(fan, f('unavailable', 67)), 0);
});

test('slider position to level: the bottom of a light is 1%, a fan snaps to a named speed, off is not a stop', () => {
  const v = speedFan(1);
  assert.equal(P.levelAt(light, null, 0), 1, 'the bottom sends 1, never off');
  assert.equal(P.levelAt(light, null, 0.004), 1, 'a hair above the bottom is still 1');
  assert.equal(P.levelAt(light, null, 0.4), 40);
  assert.equal(P.levelAt(light, null, 1), 100);
  assert.equal(P.levelAt(light, null, 2), 100);
  assert.equal(P.levelAt(light, null, -1), 1);
  assert.deepEqual([0, 0.16, 0.2, 0.5, 0.84, 1].map((f) => P.levelAt(fan, v, f)), [0, 0, 1, 2, 3, 3]);
  assert.equal(P.fracOf(fan, v, 2), 2 / 3);
  assert.equal(P.fracOf(light, null, 40), 0.4);
  assert.equal(P.fracOf(light, null, 1), 0.01);
  assert.equal(P.fracOf(light, null, 0), 0, 'off still sits empty at the bottom');
});

test('a light level 0 (the paddle) turns it off; the slider\'s floor of 1 turns it on at 1 percent', () => {
  const v = view(light.id);
  assert.deepEqual(P.actionFor(light, v, 0), { domain: 'light', service: 'turn_off', data: {}, optimistic: { state: 'off' } });
  const on = P.actionFor(light, v, 40);
  assert.deepEqual([on.service, on.data, on.optimistic.state], ['turn_on', { brightness_pct: 40 }, 'on']);
  assert.equal(on.optimistic.attrs.brightness, 102);
  assert.deepEqual(P.actionFor(light, v, 1).data, { brightness_pct: 1 });
  assert.deepEqual(P.actionFor(light, v, 100).data, { brightness_pct: 100 });
});

test('fan steps: Low, Med, Med Hi and High set a speed; the slider never turns the fan off', () => {
  const v = speedFan(1);
  const a = (n) => P.actionFor(fan, v, n);
  assert.deepEqual([a(0).service, a(0).data, a(0).optimistic.state], ['set_percentage', { percentage: 25 }, 'on']);
  assert.deepEqual([a(1).service, a(1).data], ['set_percentage', { percentage: 50 }]);
  assert.deepEqual([a(2).service, a(2).data], ['set_percentage', { percentage: 75 }]);
  assert.deepEqual([a(3).service, a(3).data], ['set_percentage', { percentage: 100 }]);
  assert.equal(a(3).optimistic.state, 'on');
  const presets = { id: 'fan.p', domain: 'fan', state: 'on', attrs: { caps: {}, preset_modes: ['sleep', 'breeze'] } };
  assert.deepEqual([P.actionFor(fan, presets, 1).service, P.actionFor(fan, presets, 1).data], ['set_preset_mode', { preset_mode: 'breeze' }]);
});

test('every call a paddle can make is on the service allowlist', () => {
  const { validateServiceCall } = require('../lib/services');
  const v = speedFan(1);
  for (const [g, vw, levels] of [[light, view(light.id), [0, 1, 50, 100]], [fan, v, [0, 1, 2, 3]]]) {
    for (const n of levels) {
      const a = P.actionFor(g, vw, n);
      const res = validateServiceCall({ domain: a.domain, service: a.service, entity_id: g.id, ...(Object.keys(a.data).length ? { data: a.data } : {}) });
      assert.ok(res && !res.error, `${a.domain}.${a.service} ${JSON.stringify(a.data)}`);
    }
  }
});

test('a dead device is one Home Assistant calls unavailable or unknown, or does not have', () => {
  assert.equal(P.isDead(null), true);
  assert.equal(P.isDead({ state: 'unavailable' }), true);
  assert.equal(P.isDead({ state: 'unknown' }), true);
  assert.equal(P.isDead({ state: 'off' }), false);
});

test('a tap that turns a device on goes to full: a light at brightness_pct 100, a fan at its highest stop; a device that cannot dim or step just turns on', () => {
  const l = P.fullOnAction(light, view(light.id, { state: 'off', attrs: { brightness: 40 } }));
  assert.deepEqual([l.domain, l.service, l.data], ['light', 'turn_on', { brightness_pct: 100 }], 'never the last level');
  assert.equal(l.optimistic.attrs.brightness, 255);
  const f = P.fullOnAction(fan, view(fan.id, { state: 'off', attrs: { percentage: 33 } }));
  assert.deepEqual([f.domain, f.service, f.data], ['fan', 'set_percentage', { percentage: 100 }]);
  const presets = { id: 'fan.p', domain: 'fan', name: 'P', state: 'off', attrs: { caps: {}, preset_modes: ['auto', 'sleep', 'breeze'] } };
  assert.deepEqual(P.fullOnAction({ id: 'fan.p', kind: 'fan' }, presets).data, { preset_mode: 'breeze' }, 'a preset-only fan goes to its last preset');
  const plainFan = { id: 'fan.n', domain: 'fan', name: 'N', state: 'off', attrs: { caps: {} } };
  assert.deepEqual([P.fullOnAction({ id: 'fan.n', kind: 'fan' }, plainFan).service, P.fullOnAction({ id: 'fan.n', kind: 'fan' }, plainFan).data], ['turn_on', {}]);
  const onoff = view(light.id, { state: 'off', attrs: { caps: { dim: false } } });
  assert.deepEqual([P.fullOnAction(light, onoff).service, P.fullOnAction(light, onoff).data], ['turn_on', {}], 'an on/off light has no brightness to set');
});

test('Whole Room is on when any member light is on, with the average brightness of the lights that are on, and ignores fans', () => {
  const gang = { id: 'whole_room', kind: 'light', dimmer: true, whole: true, members: ['light.kitchen_island_lights', 'light.kitchen_table_light'] };
  const ents = {
    'light.kitchen_island_lights': view('light.kitchen_island_lights', { state: 'on', attrs: { brightness: 255 } }),
    'light.kitchen_table_light': view('light.kitchen_table_light', { state: 'on', attrs: { brightness: 128 } }),
    'fan.kitchen_table': view('fan.kitchen_table', { state: 'on' }),
  };
  const v = P.wholeView(gang, ents);
  assert.equal(v.state, 'on');
  assert.equal(v.attrs.brightness, Math.round((255 + 128) / 2));
  assert.equal(v.attrs.caps.dim, true);
  ents['light.kitchen_island_lights'] = view('light.kitchen_island_lights', { state: 'off', attrs: { brightness: 0 } });
  ents['light.kitchen_table_light'] = view('light.kitchen_table_light', { state: 'off', attrs: { brightness: 0 } });
  assert.equal(P.wholeView(gang, ents).state, 'off');
  assert.equal(P.wholeView(gang, ents).attrs.brightness, 0);
  ents['light.kitchen_island_lights'] = view('light.kitchen_island_lights', { state: 'unavailable' });
  ents['light.kitchen_table_light'] = view('light.kitchen_table_light', { state: 'unknown' });
  assert.equal(P.wholeView(gang, ents).state, 'unavailable');
  assert.equal(P.levelOf(gang, P.wholeView(gang, {
    'light.kitchen_island_lights': view('light.kitchen_island_lights', { state: 'on', attrs: { brightness: 255 } }),
    'light.kitchen_table_light': view('light.kitchen_table_light', { state: 'off' }),
  })), 100, 'only lights that are on set the slider');
});

test('the in-paddle readout shows a light percent or a fan label, and a faint ghost of the last value when off', () => {
  const on = P.readoutOf(light, view(light.id, { state: 'on', attrs: { brightness: 115 } }));
  assert.deepEqual([on.on, on.kind, on.text], [true, 'pct', '45']);
  const drag = P.readoutOf(light, view(light.id, { state: 'off', attrs: { brightness: 0 } }), 1);
  assert.equal(drag.text, '1', 'a live drag at the bottom is 1%');
  const ghost = P.readoutOf(light, view(light.id, { state: 'off', attrs: { brightness: 115 } }));
  assert.deepEqual([ghost.on, ghost.text], [false, '45'], 'off keeps a ghost of the last brightness');
  const empty = P.readoutOf(light, view(light.id, { state: 'off', attrs: { brightness: 0 } }));
  assert.equal(empty.text, '', 'no ghost when nothing was remembered');
  const v = view('fan.kitchen_table', { state: 'on', attrs: { percentage: 50, percentage_step: 100 / 12, caps: { speed: true } } });
  const med = P.readoutOf(fan, v);
  assert.deepEqual([med.on, med.kind, med.text], [true, 'word', 'MED']);
  const offFan = P.readoutOf(fan, { ...v, state: 'off' });
  assert.deepEqual([offFan.on, offFan.text], [false, 'MED'], 'an off fan ghosts the last speed');
});

test('LED intensity variables are an ice-blue tight halo that tracks level, and go dark when off', () => {
  const off = P.ledVars(0.45, false);
  assert.equal(off['--led-glow'], 'transparent');
  const low = P.ledVars(0.01, true);
  const mid = P.ledVars(0.45, true);
  const hi = P.ledVars(1, true);
  assert.match(low['--led-glow'], /^rgba\(56,150,255,/);
  assert.match(hi['--led-core'], /^rgb\(/);
  const blur = (s) => Number(String(s['--halo']).replace('px', ''));
  assert.ok(blur(low) < blur(mid) && blur(mid) < blur(hi), 'the halo grows with level but stays tight');
  assert.ok(blur(hi) <= 4, `tight halo, got ${hi['--halo']}`);
});

test('D5 paddle LED variables are a blue core with a white halo that tracks level, and go dark when off', () => {
  const off = P.d5LedVars(0.45, false);
  assert.equal(off['--led-glow'], 'transparent');
  const low = P.d5LedVars(0.01, true);
  const mid = P.d5LedVars(0.45, true);
  const hi = P.d5LedVars(1, true);
  assert.match(low['--led-glow'], /^rgba\(255,255,255,/);
  assert.match(hi['--led-core'], /^rgb\(/);
  const rgb = hi['--led-core'].match(/rgb\((\d+),(\d+),(\d+)\)/).slice(1).map(Number);
  assert.ok(rgb[2] > rgb[0] && rgb[2] > rgb[1], 'core is blue, not ice-white');
  assert.ok(rgb[0] < 80, 'core is not a pale ice fill');
  const blur = (s) => Number(String(s['--halo']).replace('px', ''));
  assert.ok(blur(low) < blur(mid) && blur(mid) < blur(hi), 'the white halo grows with level');
  assert.ok(Number(String(hi['--stroke']).replace('px', '')) > 0, 'white outline is present');
});
