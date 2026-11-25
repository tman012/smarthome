'use strict';
// The thermostat dial in Node: where a temperature sits, the detents (12 degrees of ring turn = one step), the two-setpoint range
// and its gap, what the mode menu offers (Eco and Fan only when Home Assistant returns them), and the service call each choice
// makes. climateView() has to carry the preset and fan lists through for any of it to show.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

let D; let built;
before(async () => {
  D = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'dial.js')).href);
  built = buildModel(withLiveShape(makeStateFixtures()));
});

const view = (id = 'climate.main_floor', over = {}) => { const v = JSON.parse(JSON.stringify(built.entities[id])); return { ...v, ...over, attrs: { ...v.attrs, ...(over.attrs || {}) } }; };
const keys = (s) => D.menuItems(s).map((i) => i.key);

test('climateView carries preset_modes, fan_modes and fan_mode through, and only when Home Assistant has them', () => {
  const a = view().attrs;
  assert.deepEqual(a.preset_modes, ['none', 'eco']);
  assert.deepEqual(a.fan_modes, ['on', 'off']);
  assert.equal(a.fan_mode, 'off');
  const states = makeStateFixtures().states.map((s) => (s.entity_id === 'climate.main_floor' ? { ...s, attributes: Object.fromEntries(Object.entries(s.attributes).filter(([k]) => !/^(preset|fan)_mode/.test(k))) } : s));
  const bare = buildModel({ states }).entities['climate.main_floor'].attrs;
  assert.equal(bare.preset_modes, undefined);
  assert.equal(bare.fan_modes, undefined);
});

test('the sweep is 280 degrees over the range, with the gap at the bottom', () => {
  assert.equal(D.angleOf(50, 50, 90), -140);
  assert.equal(D.angleOf(90, 50, 90), 140);
  assert.equal(D.angleOf(70, 50, 90), 0);
  assert.equal(D.angleOf(200, 50, 90), 140);
  assert.equal(D.angleOf(-5, 50, 90), -140);
});

test('one detent is 12 degrees of ring turn and one step, held at both ends', () => {
  const o = { step: 1, min: 50, max: 90 };
  assert.equal(D.DETENT_DEG, 12);
  assert.equal(D.turnedValue(70, 0, o), 70);
  assert.equal(D.turnedValue(70, 5, o), 70);
  assert.equal(D.turnedValue(70, 6.1, o), 71);
  assert.equal(D.turnedValue(70, 12, o), 71);
  assert.equal(D.turnedValue(70, 36, o), 73);
  assert.equal(D.turnedValue(70, -24, o), 68);
  assert.equal(D.turnedValue(89, 120, o), 90);
  assert.equal(D.turnedValue(51, -120, o), 50);
  assert.equal(D.turnedValue(20.5, 24, { step: 0.5, min: 10, max: 32 }), 21.5);
});

test('a turn around the ring is unwrapped, so it passes over the bottom without a jump', () => {
  const t = D.createTurn(170);
  assert.equal(Math.round(t(178)), 8);
  assert.equal(Math.round(t(-174)), 16);
  assert.equal(Math.round(t(-166)), 24);
  const back = D.createTurn(-170);
  assert.equal(Math.round(back(-178)), -8);
  assert.equal(Math.round(back(174)), -16);
});

test('the range keeps its two setpoints at least 3 degrees apart inside the limits', () => {
  const o = { step: 1, min: 50, max: 90 };
  assert.equal(D.RANGE_GAP, 3);
  assert.deepEqual(D.movedRange('low', 68, 66, 72, o), { low: 68, high: 72 });
  assert.deepEqual(D.movedRange('low', 71, 66, 72, o), { low: 69, high: 72 });
  assert.deepEqual(D.movedRange('high', 60, 66, 72, o), { low: 66, high: 69 });
  assert.deepEqual(D.movedRange('high', 120, 66, 72, o), { low: 66, high: 90 });
  assert.deepEqual(D.movedRange('low', 10, 66, 72, o), { low: 50, high: 72 });
  assert.equal(D.nearerEnd(-40, 64, 70, o), 'low');
  assert.equal(D.nearerEnd(30, 64, 70, o), 'high');
});

test('thermoState reads the setpoint, the range and what is off or unavailable', () => {
  const heat = D.thermoState(view('climate.main_floor', { state: 'heat', attrs: { temperature: 68, current_temperature: 72 } }));
  assert.equal(heat.target, 68); assert.equal(heat.current, 72); assert.equal(heat.range, false); assert.equal(heat.min, 50); assert.equal(heat.max, 90);
  const hc = D.thermoState(view('climate.main_floor', { state: 'heat_cool', attrs: { temperature: undefined, target_temp_low: 66, target_temp_high: 74 } }));
  assert.equal(hc.range, true); assert.equal(hc.low, 66); assert.equal(hc.high, 74); assert.equal(hc.target, undefined);
  const off = D.thermoState(view('climate.main_floor', { state: 'off' }));
  assert.equal(off.off, true); assert.equal(off.target, undefined); assert.equal(off.range, false);
  const dead = D.thermoState(view('climate.main_floor', { state: 'unavailable' }));
  assert.equal(dead.dead, true);
  assert.equal(D.thermoState(null).dead, true);
});

test('the mode menu lists Heat, Cool, Heat\u00B7Cool and Off, and Eco and Fan only when Home Assistant returns them', () => {
  const s = D.thermoState(view('climate.main_floor', { state: 'heat' }));
  assert.deepEqual(keys(s), ['heat', 'cool', 'heat_cool', 'off', 'eco', 'fan']);
  assert.deepEqual(D.menuItems(s).map((i) => i.label).slice(0, 4), ['Heat', 'Cool', 'Heat\u00B7Cool', 'Off']);
  assert.deepEqual(D.menuItems(s).filter((i) => i.on).map((i) => i.key), ['heat']);

  const noFan = D.thermoState(view('climate.main_floor', { attrs: { fan_modes: undefined, fan_mode: undefined } }));
  assert.deepEqual(keys(noFan), ['heat', 'cool', 'heat_cool', 'off', 'eco']);
  const noEco = D.thermoState(view('climate.main_floor', { attrs: { preset_modes: undefined, preset_mode: undefined } }));
  assert.deepEqual(keys(noEco), ['heat', 'cool', 'heat_cool', 'off', 'fan']);
  const presetsWithoutEco = D.thermoState(view('climate.main_floor', { attrs: { preset_modes: ['home', 'away'] } }));
  assert.ok(!keys(presetsWithoutEco).includes('eco'));
  const none = D.thermoState(view('climate.main_floor', { attrs: { preset_modes: undefined, fan_modes: undefined } }));
  assert.deepEqual(keys(none), ['heat', 'cool', 'heat_cool', 'off']);

  const fewer = D.thermoState(view('climate.main_floor', { attrs: { hvac_modes: ['heat', 'off'], preset_modes: undefined, fan_modes: undefined } }));
  assert.deepEqual(keys(fewer), ['heat', 'off']);
  const auto = D.thermoState(view('climate.main_floor', { state: 'auto', attrs: { hvac_modes: ['heat', 'cool', 'auto', 'off'] } }));
  assert.ok(D.menuItems(auto).find((i) => i.key === 'auto' && i.on));
});

test('each menu choice is one climate service call', () => {
  const s = D.thermoState(view('climate.main_floor', { state: 'heat' }));
  const item = (k) => D.menuItems(s).find((i) => i.key === k);
  assert.deepEqual(D.menuAction(item('cool'), s), { service: 'set_hvac_mode', data: { hvac_mode: 'cool' }, optimistic: { state: 'cool' } });
  assert.equal(D.menuAction(item('off'), s).data.hvac_mode, 'off');
  assert.deepEqual(D.menuAction(item('eco'), s).data, { preset_mode: 'eco' });
  assert.deepEqual(D.menuAction(item('fan'), s).data, { fan_mode: 'on' });
  const eco = D.thermoState(view('climate.main_floor', { attrs: { preset_mode: 'eco', fan_mode: 'on' } }));
  const on = (k) => D.menuItems(eco).find((i) => i.key === k);
  assert.deepEqual(D.menuAction(on('eco'), eco).data, { preset_mode: 'none' });
  assert.deepEqual(D.menuAction(on('fan'), eco).data, { fan_mode: 'off' });
});

test('the setpoint call is one temperature, or the low and high pair in Heat\u00B7Cool', () => {
  const heat = D.thermoState(view('climate.main_floor', { state: 'heat', attrs: { temperature: 68 } }));
  assert.deepEqual(D.setpointAction(heat, { target: 71 }).data, { temperature: 71 });
  const hc = D.thermoState(view('climate.main_floor', { state: 'heat_cool', attrs: { temperature: undefined, target_temp_low: 66, target_temp_high: 74 } }));
  const a = D.setpointAction(hc, { low: 65, high: 75 });
  assert.equal(a.service, 'set_temperature');
  assert.deepEqual(a.data, { target_temp_low: 65, target_temp_high: 75 });
});

test('the arc is orange when the setpoint calls for heat and blue when it calls for cooling', () => {
  const heat = D.thermoState(view('climate.main_floor', { state: 'heat', attrs: { temperature: 68, current_temperature: 70, hvac_action: 'idle' } }));
  assert.equal(D.statusOf(heat), 'idle');
  assert.equal(D.statusOf(heat, { target: 74 }), 'heating');
  const cool = D.thermoState(view('climate.main_floor', { state: 'cool', attrs: { temperature: 74, current_temperature: 72, hvac_action: 'idle' } }));
  assert.equal(D.statusOf(cool, { target: 70 }), 'cooling');
  assert.equal(D.statusOf(cool, { target: 76 }), 'idle');
  const live = D.thermoState(view('climate.main_floor', { state: 'heat', attrs: { hvac_action: 'heating' } }));
  assert.equal(D.statusOf(live), 'heating');
  assert.equal(D.statusOf(D.thermoState(view('climate.main_floor', { state: 'off' }))), 'idle');
});

test('tintOf: heat and cool always wear their color, live only while heating or cooling; Off and unavailable stay gray', () => {
  const heat = (extra) => D.thermoState({ state: 'heat', attrs: { current_temperature: 70, temperature: 72, ...extra } });
  assert.deepEqual(D.tintOf(heat(), 'idle'), { mode: 'heat', heatEnd: false, coolEnd: false, live: false });
  assert.equal(D.tintOf(heat(), 'heating').live, true);
  const cool = D.thermoState({ state: 'cool', attrs: { current_temperature: 74, temperature: 70 } });
  assert.equal(D.tintOf(cool, 'idle').mode, 'cool');
  assert.equal(D.tintOf(cool, 'cooling').live, true);
  const hc = D.thermoState({ state: 'heat_cool', attrs: { current_temperature: 68, target_temp_low: 70, target_temp_high: 76 } });
  assert.equal(D.tintOf(hc, 'idle').mode, 'hc');
  assert.deepEqual([D.tintOf(hc, 'heating').heatEnd, D.tintOf(hc, 'heating').coolEnd], [true, false]);
  assert.deepEqual([D.tintOf(hc, 'cooling').heatEnd, D.tintOf(hc, 'cooling').coolEnd], [false, true]);
  assert.equal(D.tintOf(D.thermoState({ state: 'off', attrs: { current_temperature: 70 } }), 'idle').mode, null);
  assert.equal(D.tintOf(D.thermoState({ state: 'unavailable', attrs: {} }), 'idle').mode, null);
});
