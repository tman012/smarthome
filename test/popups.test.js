'use strict';
// Home camera selection, the light and thermostat controls, and the room discovery that moved off Home.
// The client modules run in Node against the real store; fetch is stubbed.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withHomeCameras } = require('../lib/state-fixture');
const { validateServiceCall } = require('../lib/services');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let store; let get; let C; let L; let R; let built;
const sent = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
  global.localStorage = { getItem: () => null, setItem: () => {} };
  global.location = { replace() {} };
  ({ store, get } = await import(pub('store.js')));
  C = await import(pub('controls.js'));
  L = await import(pub('layout.js'));
  R = await import(pub('rooms.js'));
  built = buildModel(makeStateFixtures());
  store.entities = JSON.parse(JSON.stringify(built.entities));
  store.groups = built.groups;
});

beforeEach(() => { sent.length = 0; });

const homeModel = (clear) => buildModel(withHomeCameras(makeStateFixtures(), { clear }).fx);
const allowed = (body) => validateServiceCall(body, (id) => store.entities[id] !== undefined);

test('camera slots: Home takes the _fluent cameras whatever _clear cameras exist; a missing _fluent camera leaves its tile out', () => {
  const pick = (clear) => L.pickCameras(L.CAMERAS, homeModel(clear).entities);
  const want = ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent', 'camera.driveway_fluent'];
  for (const clear of ['both', 'front', 'driveway', 'none']) assert.deepEqual(pick(clear), want, clear);

  const e = homeModel('both').entities;
  const noDriveway = Object.fromEntries(Object.entries(e).filter(([id]) => id !== 'camera.driveway_fluent'));
  assert.deepEqual(L.pickCameras(L.CAMERAS, noDriveway), ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent']);
  assert.deepEqual(L.pickCameras(L.CAMERAS, {}), []);
  assert.deepEqual(L.pickCameras([['camera.a', 'camera.b']], { 'camera.b': { domain: 'camera' }, 'camera.a': { domain: 'light' } }), ['camera.b'], 'only camera entities count');
  assert.deepEqual(L.pickCameras([['camera.a'], ['camera.a', 'camera.b']], { 'camera.a': { domain: 'camera' }, 'camera.b': { domain: 'camera' } }), ['camera.a'], 'no camera shows twice');
});

test('a disabled _fluent camera is not in the model, so Home leaves its tile out and never falls back to _clear', () => {
  const { fx } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  fx.entities = fx.entities.map((r) => (r.entity_id === 'camera.driveway_fluent' ? { ...r, disabled_by: 'user' } : r));
  const picked = L.pickCameras(L.CAMERAS, buildModel(fx).entities);
  assert.ok(!picked.includes('camera.driveway_fluent') && !picked.includes('camera.driveway_clear'));
  assert.ok(picked.includes('camera.front_door_fluent'));
});

test('the Home camera list is a plain, ordered preference list that is easy to edit', () => {
  assert.deepEqual(L.CAMERAS, [
    ['camera.emmas_room_camera'], ['camera.mikey_cam'],
    ['camera.front_door_fluent'], ['camera.driveway_fluent'],
  ]);
});

test('tile labels drop a trailing Clear or Fluent', () => {
  assert.equal(L.cameraLabel('Front Door Clear'), 'Front Door');
  assert.equal(L.cameraLabel('Driveway Clear'), 'Driveway');
  assert.equal(L.cameraLabel('Driveway Fluent'), 'Driveway');
  assert.equal(L.cameraLabel('Emmy Cam'), 'Emmy Cam');
  assert.equal(L.cameraLabel('Clear'), 'Clear');
  assert.equal(L.cameraLabel('Clear View Cam'), 'Clear View Cam');
  const e = homeModel('both').entities;
  assert.deepEqual(['camera.front_door_fluent', 'camera.driveway_fluent', 'camera.living_room_fluent', 'camera.mikey_fluent'].filter((id) => e[id]).map((id) => L.cameraLabel(e[id].name)), ['Front Door', 'Driveway', 'Living Room']);
});

test('the mock home carries the real cameras: both variants, a missing-_clear case, the extras', () => {
  const ids = (clear) => Object.keys(homeModel(clear).entities).filter((id) => id.startsWith('camera.'));
  assert.deepEqual(ids('both').sort(), [
    'camera.driveway_clear', 'camera.driveway_fluent', 'camera.driveway_telephoto_fluent', 'camera.emmas_room_camera', 'camera.front_door_clear',
    'camera.front_door_fluent', 'camera.front_door_telephoto_fluent', 'camera.mikey_cam', 'camera.mikey_fluent',
  ]);
  assert.ok(!ids('front').includes('camera.driveway_clear') && ids('front').includes('camera.driveway_fluent'));
  assert.ok(!ids('none').some((id) => id.endsWith('_clear')));
  assert.throws(() => withHomeCameras(makeStateFixtures(), { clear: 'bogus' }));
  const v = homeModel('both').entities['camera.front_door_clear'];
  assert.deepEqual([v.state, v.name, v.attrs.features, v.attrs.brand, v.attrs.fst], ['idle', 'Front Door Clear', 2, undefined, undefined]);
});

test('rooms are still discovered for the side panel, and Kitchen stays out of them', () => {
  const rooms = R.discoverRooms(store.groups, store.entities, new Set(['light.kitchen_island_lights']));
  assert.ok(rooms.length >= 10);
  assert.ok(rooms.every((r) => r.key !== 'area:kitchen' && r.ids.length));
  assert.ok(rooms.some((r) => r.name === 'Attic' && r.ids.includes('light.office')));
});

test('dragging the light slider updates at once and sends a throttled series ending on the final value', async () => {
  const id = 'light.kitchen_island_lights';
  for (let pct = 90; pct >= 30; pct -= 2) C.setBrightness(id, pct);
  assert.equal(get(id).attrs.brightness, Math.round(30 * 2.55), 'the tile already shows the latest value');
  assert.equal(get(id).state, 'on');
  assert.equal(sent.length, 0, 'nothing is sent inside the throttle window');
  await sleep(C.TIMING.brightnessThrottleMs + 120);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { domain: 'light', service: 'turn_on', entity_id: id, data: { brightness_pct: 30 } });
  assert.ok(allowed(sent[0]).ok);
  let last = 0;
  for (let pct = 31; pct <= 60; pct += 3) { last = pct; C.setBrightness(id, pct); await sleep(20); }
  await sleep(C.TIMING.brightnessThrottleMs + 120);
  assert.ok(sent.length >= 2 && sent.length <= 6, `throttled, not one call per move (${sent.length})`);
  assert.equal(sent.at(-1).data.brightness_pct, last);
  assert.ok(sent.every((b) => b.service === 'turn_on' && allowed(b).ok));
  assert.ok(sent.every((b) => b.data.brightness_pct >= 1 && b.data.brightness_pct <= 100));
});

test('light colors and color temperature send calls the allowlist accepts, with an optimistic color mode', () => {
  const id = 'light.kitchen_table_light';
  C.setColorTemp(id, 4000);
  C.setColor(id, [215, 90]);
  assert.deepEqual(sent.map((b) => b.data), [{ color_temp_kelvin: 4000 }, { hs_color: [215, 90] }]);
  assert.ok(sent.every((b) => allowed(b).ok));
  assert.equal(get(id).attrs.color_mode, 'hs');
  const s = C.lightState(get(id));
  assert.deepEqual(s.hs, [215, 90]);
  assert.equal(C.lightState({ state: 'on', attrs: { caps: { dim: false }, color_mode: 'onoff' } }).dim, false);
  const sw = C.temperatureSwatches(store.entities['light.kitchen_table_light'].attrs);
  assert.deepEqual([sw[0], sw.at(-1), sw.length], [2700, 6500, 5]);
});

test('the thermostat sheet reads the entity: temperatures, modes in order, range only when the entity uses it', () => {
  const s = C.climateState(store.entities['climate.main_floor'], '°F');
  assert.deepEqual([s.off, s.mode, s.range, s.target, s.current, s.min, s.max, s.step], [false, 'heat', false, 67, 74, 50, 90, 1]);
  assert.deepEqual(s.modes, ['off', 'heat', 'cool', 'heat_cool']);
  const auto = C.climateState({ ...store.entities['climate.main_floor'], state: 'heat_cool', attrs: { ...store.entities['climate.main_floor'].attrs, temperature: undefined, target_temp_low: 66, target_temp_high: 72 } });
  assert.deepEqual([auto.range, auto.low, auto.high], [true, 66, 72]);
  const plain = C.climateState({ id: 'climate.x', state: 'heat_cool', attrs: { hvac_modes: ['heat_cool', 'off'], temperature: 70, caps: { target: true, range: false } } });
  assert.equal(plain.range, false, 'a heat_cool mode without a low/high pair stays a single setpoint');
  assert.equal(C.climateState({ ...store.entities['climate.main_floor'], state: 'off' }).off, true);
  assert.equal(C.climateState({ id: 'climate.c', state: 'cool', attrs: { temperature: 21 } }, '°C').step, 0.5);
});

test('a burst of setpoint changes becomes one set_temperature call and never turns the thermostat off', async () => {
  const id = 'climate.main_floor';
  for (let i = 1; i <= 5; i++) { C.setTarget(id, C.climateState(get(id), '°F'), (get(id).attrs.temperature) + 1); await sleep(30); }
  assert.equal(get(id).attrs.temperature, 72);
  assert.equal(get(id).state, 'heat', 'optimistic state keeps the mode');
  assert.equal(sent.length, 0, 'nothing is sent while the taps keep coming');
  await sleep(C.TIMING.setpointDebounceMs + 150);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { domain: 'climate', service: 'set_temperature', entity_id: id, data: { temperature: 72 } });
  assert.ok(allowed(sent[0]).ok);
  assert.ok(!sent.some((b) => b.service === 'set_hvac_mode'));
});

test('setpoints snap to the step and stay inside the entity limits; a range keeps low below high', async () => {
  const id = 'climate.main_floor';
  const s = C.climateState(store.entities[id]);
  C.setTarget(id, s, 120);
  await sleep(C.TIMING.setpointDebounceMs + 150);
  assert.equal(sent.at(-1).data.temperature, 90);
  C.setTarget(id, s, 66.4);
  await sleep(C.TIMING.setpointDebounceMs + 150);
  assert.equal(sent.at(-1).data.temperature, 66);
  sent.length = 0;
  C.setRange(id, s, 70, 68);
  C.setRange(id, s, 68, 74);
  await sleep(C.TIMING.setpointDebounceMs + 150);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].data, { target_temp_low: 68, target_temp_high: 74 });
  assert.ok(allowed(sent[0]).ok);
  C.setRange(id, s, 80, 70);
  await sleep(C.TIMING.setpointDebounceMs + 150);
  assert.ok(sent.at(-1).data.target_temp_low < sent.at(-1).data.target_temp_high);
});

test('picking a mode sends one set_hvac_mode the allowlist accepts', () => {
  C.setMode('climate.main_floor', 'heat_cool');
  assert.deepEqual(sent, [{ domain: 'climate', service: 'set_hvac_mode', entity_id: 'climate.main_floor', data: { hvac_mode: 'heat_cool' } }]);
  assert.ok(allowed(sent[0]).ok);
  assert.equal(get('climate.main_floor').state, 'heat_cool');
});
