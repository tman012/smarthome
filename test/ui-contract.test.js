'use strict';
// Loads the real client modules in Node and checks that what the Home screen sends is accepted by the
// service allowlist, and that the wall plate's values come from the same entities.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures } = require('../lib/state-fixture');
const { validateServiceCall } = require('../lib/services');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let store; let A; let built;
const sent = [];

before(async () => {
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, status: 200 }; };
  global.localStorage = { getItem: () => null, setItem: () => {} };
  global.location = { replace() {} };
  built = buildModel(makeStateFixtures());
  ({ store } = await import(pub('store.js')));
  A = await import(pub('actions.js'));
  store.entities = built.entities;
  store.groups = built.groups;
});

const view = (id) => JSON.parse(JSON.stringify(built.entities[id]));
const KITCHEN = [
  'light.kitchen_island_lights', 'light.kitchen_table_light', 'fan.kitchen_table', 'climate.main_floor',
  'switch.kitchen_table_panel_sound', 'switch.kitchen_show_do_not_disturb',
];

test('every Kitchen toggle sends a call the allowlist accepts', () => {
  for (const id of KITCHEN) {
    for (const state of [view(id).state, view(id).state === 'off' ? 'on' : 'off']) {
      sent.length = 0;
      A.toggle({ ...view(id), state });
      assert.equal(sent.length, 1, `${id} ${state}`);
      const v = validateServiceCall(sent[0], (x) => built.entities[x] !== undefined);
      assert.ok(v.ok, `${id} ${state}: ${JSON.stringify(sent[0])}`);
    }
  }
});

test('toggling follows the device state', () => {
  const calls = (id, patch) => { sent.length = 0; A.toggle({ ...view(id), ...patch }); return sent[0]; };
  assert.equal(calls('light.kitchen_island_lights', { state: 'on' }).service, 'turn_off');
  assert.equal(calls('light.kitchen_island_lights', { state: 'off' }).service, 'turn_on');
  assert.deepEqual(calls('climate.main_floor', { state: 'heat' }).data, { hvac_mode: 'off' });
  assert.deepEqual(calls('climate.main_floor', { state: 'off' }).data, { hvac_mode: 'heat' });
});

test('the Echo Show 10 has nothing to toggle and sends nothing', () => {
  sent.length = 0;
  A.toggle(view('media_player.kitchen_kitchen_echo_show_10'));
  assert.equal(sent.length, 0);
});

