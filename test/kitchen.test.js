'use strict';
// The Kitchen light group: the pill text, which source it uses (a Home Assistant Kitchen light group, else a virtual group of
// the table and island lights), the endpoint that is limited to light.turn_on and light.turn_off on those members, per-member
// support for brightness and color temperature, the averaged slider, and the fan never being touched.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape, withoutKitchenGroup } = require('../lib/state-fixture');
const { parseKitchen, resolveKitchen, KITCHEN_LIGHTS } = require('../lib/kitchen');
const { startStack, waitFor } = require('./helpers');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
const TABLE = 'light.kitchen_table_light';
const ISLAND = 'light.kitchen_island_lights';
const GROUP = 'light.kitchen_lights';
const FAN = 'fan.kitchen_table';
const lan = { Host: '192.168.1.62:5091' };

let S; let L;
before(async () => { S = await import(pub('summary.js')); L = await import(pub('layout.js')); });

const views = (fx) => JSON.parse(JSON.stringify(buildModel(fx).entities));
const virtual = () => views(withoutKitchenGroup(withLiveShape(makeStateFixtures())));
const grouped = () => views(withLiveShape(makeStateFixtures()));
const set = (e, id, state, attrs = {}) => { e[id] = { ...e[id], state, attrs: { ...e[id].attrs, ...attrs } }; };

async function stack(group) {
  const fx = withLiveShape(makeStateFixtures());
  const s = await startStack({ mockOptions: { fixtures: group ? fx : withoutKitchenGroup(fx) } });
  await waitFor(() => s.app.model.has(TABLE));
  return { s, post: (body, headers = lan) => s.req({ method: 'POST', path: '/api/kitchen', headers, body }), calls: () => s.mock.calls.map((c) => `${c.domain}.${c.service}:${c.data.entity_id}`) };
}

test('the pill reads "<n> On" for the Kitchen lights that are on, else Off; hidden with no Kitchen light', () => {
  const e = virtual();
  assert.deepEqual(S.kitchenGroup(e), { group: null, members: [TABLE, ISLAND] });
  set(e, TABLE, 'on'); set(e, ISLAND, 'on');
  assert.deepEqual(S.pillStates(e, []).kitchen, { value: '2 On', hidden: false });
  set(e, ISLAND, 'off');
  assert.equal(S.pillStates(e, []).kitchen.value, '1 On');
  set(e, TABLE, 'off');
  assert.equal(S.pillStates(e, []).kitchen.value, 'Off');
  set(e, TABLE, 'unavailable'); set(e, ISLAND, 'unavailable');
  assert.equal(S.pillStates(e, []).kitchen.hidden, true);
  delete e[TABLE]; delete e[ISLAND];
  assert.equal(S.pillStates(e, []).kitchen.hidden, true);
  set(virtual(), FAN, 'on');
  const f = virtual(); set(f, FAN, 'on'); set(f, TABLE, 'off'); set(f, ISLAND, 'off');
  assert.equal(S.pillStates(f, []).kitchen.value, 'Off', 'the fan is not a Kitchen light');
  assert.deepEqual(S.PILLS.map((p) => p.key).slice(0, 5), ['main', 'second', 'lights', 'kitchen', 'security']);
});

test('the Kitchen light group is used directly only when it is plainly the Kitchen\'s; the client and server agree', () => {
  const e = grouped();
  assert.equal(S.kitchenGroup(e).group, GROUP);
  assert.deepEqual(S.kitchenGroup(e).members, [ISLAND, TABLE]);
  const raw = (over = {}) => new Map(Object.entries({
    [GROUP]: { state: 'on', attributes: { friendly_name: 'Kitchen Lights', entity_id: [ISLAND, TABLE] } },
    [TABLE]: { state: 'on', attributes: { friendly_name: 'Kitchen Table Light' } },
    [ISLAND]: { state: 'on', attributes: { friendly_name: 'Island' } },
    'light.office': { state: 'on', attributes: { friendly_name: 'Office' } },
    ...over,
  }));
  assert.deepEqual(resolveKitchen(raw()), { group: GROUP, members: [ISLAND, TABLE] });
  const mixed = raw({ [GROUP]: { state: 'on', attributes: { friendly_name: 'Kitchen Lights', entity_id: [ISLAND, 'light.office'] } } });
  assert.deepEqual(resolveKitchen(mixed), { group: null, members: KITCHEN_LIGHTS }, 'a member that is not a Kitchen light disqualifies it');
  const other = raw({ [GROUP]: { state: 'on', attributes: { friendly_name: 'Downstairs', entity_id: [ISLAND, TABLE] } }, 'light.downstairs': undefined });
  other.set('light.downstairs', other.get(GROUP)); other.delete(GROUP);
  assert.equal(resolveKitchen(other).group, null, 'a group not named for the Kitchen is not used');
  const named = raw({ 'light.downstairs': { state: 'on', attributes: { friendly_name: 'Kitchen group', entity_id: [TABLE] } } });
  named.delete(GROUP);
  assert.equal(resolveKitchen(named).group, 'light.downstairs', 'the name can say kitchen when the id does not');
  const plain = raw(); plain.delete(GROUP);
  assert.deepEqual(resolveKitchen(plain), { group: null, members: KITCHEN_LIGHTS });
  const gone = raw(); gone.delete(GROUP); gone.delete(ISLAND);
  assert.deepEqual(resolveKitchen(gone).members, [TABLE], 'a missing member is left out');
  assert.deepEqual(L.KITCHEN_LIGHTS, KITCHEN_LIGHTS);
  assert.equal(KITCHEN_LIGHTS.includes(FAN), false);
});

test('the slider shows the average brightness of the members that are on, 0 when all are off; rows appear when any member supports them', () => {
  const e = virtual();
  set(e, TABLE, 'on', { brightness: 255 });
  set(e, ISLAND, 'on', { brightness: 128 });
  assert.equal(S.kitchenState(e).pct, Math.round((100 + Math.round((128 / 255) * 100)) / 2));
  set(e, ISLAND, 'off', { brightness: 128 });
  assert.equal(S.kitchenState(e).pct, 100, 'only members that are on count');
  set(e, TABLE, 'off');
  assert.equal(S.kitchenState(e).pct, 0);
  assert.equal(S.kitchenState(e).on, false);
  const st = S.kitchenState(virtual());
  assert.deepEqual([st.dim, st.ct, st.color], [true, true, false], 'the table light does color temperature, the island does not');
  assert.deepEqual([st.range.minK, st.range.maxK], [2700, 6500], 'the range of the members that support it');
  const none = virtual();
  none[TABLE] = { ...none[TABLE], attrs: { ...none[TABLE].attrs, caps: { dim: true, ct: false, color: false } } };
  assert.equal(S.kitchenState(none).ct, false, 'no member supports color temperature: no row');
  const color = virtual();
  color[ISLAND] = { ...color[ISLAND], attrs: { ...color[ISLAND].attrs, caps: { dim: true, ct: false, color: true } } };
  assert.equal(S.kitchenState(color).color, true, 'any member with color shows the hue row');
});

test('parseKitchen takes an action and a number only', () => {
  assert.deepEqual(parseKitchen({ action: 'power', on: true }), { action: 'power', on: true });
  assert.deepEqual(parseKitchen({ action: 'brightness', pct: 40 }), { action: 'brightness', pct: 40 });
  assert.deepEqual(parseKitchen({ action: 'color_temp', kelvin: 3000 }), { action: 'color_temp', kelvin: 3000 });
  assert.deepEqual(parseKitchen({ action: 'color', hs: [215, 90] }), { action: 'color', hs: [215, 90] });
  for (const bad of [
    null, [], 'on', {}, { action: 'toggle' }, { action: 'power' }, { action: 'power', on: 'yes' }, { action: 'power', on: true, entity_id: FAN },
    { action: 'brightness', pct: 0 }, { action: 'brightness', pct: 101 }, { action: 'brightness', pct: 40.5 }, { action: 'brightness', pct: '40' },
    { action: 'brightness', pct: 40, entity_id: ISLAND }, { action: 'color_temp', kelvin: 500 }, { action: 'color_temp', kelvin: 13000 },
    { action: 'color', hs: [400, 10] }, { action: 'color', hs: [10] }, { action: 'color', hs: [10, 200] }, { action: 'color', hs: ['a', 'b'] },
    { action: 'turn_on', domain: 'fan', entity_id: FAN }, { domain: 'light', service: 'turn_on', entity_id: TABLE },
  ]) assert.equal(parseKitchen(bad), null, JSON.stringify(bad));
});

test('virtual group: power turns both members on or off with light.turn_on and light.turn_off; the fan is never touched', async () => {
  const { s, post, calls } = await stack(false);
  try {
    await s.app.ha.callService('fan', 'turn_on', { entity_id: FAN });
    await waitFor(() => s.app.ha.states.get(FAN).state === 'on');
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'power', on: false })).status, 200);
    assert.deepEqual(calls().sort(), [`light.turn_off:${ISLAND}`, `light.turn_off:${TABLE}`]);
    assert.equal(s.mock.states.get(TABLE).state, 'off');
    assert.equal(s.mock.states.get(ISLAND).state, 'off');
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'power', on: true })).status, 200);
    assert.deepEqual(calls().sort(), [`light.turn_on:${ISLAND}`, `light.turn_on:${TABLE}`]);
    assert.equal(s.mock.states.get(FAN).state, 'on', 'the Kitchen Table Fan is untouched');
    assert.equal(s.mock.calls.some((c) => c.domain !== 'light'), false);
  } finally { await s.close(); }
});

test('virtual group: brightness and color temperature go only to the members that support them', async () => {
  const { s, post, calls } = await stack(false);
  try {
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'brightness', pct: 35 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data).sort((a, b) => a.entity_id.localeCompare(b.entity_id)), [{ entity_id: ISLAND, brightness_pct: 35 }, { entity_id: TABLE, brightness_pct: 35 }]);

    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'color_temp', kelvin: 4000 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data), [{ entity_id: TABLE, color_temp_kelvin: 4000 }], 'the island light does not do color temperature');
    assert.equal(s.mock.states.get(TABLE).attributes.color_temp_kelvin, 4000);

    s.mock.setState(ISLAND, { attributes: { supported_color_modes: ['onoff'] } });
    await waitFor(() => (s.app.ha.states.get(ISLAND).attributes.supported_color_modes || [])[0] === 'onoff');
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'brightness', pct: 60 })).status, 200);
    assert.deepEqual(calls(), [`light.turn_on:${TABLE}`], 'an on/off-only member gets no brightness');

    s.mock.setState(TABLE, { attributes: { supported_color_modes: ['brightness'] } });
    await waitFor(() => s.app.ha.states.get(TABLE).attributes.supported_color_modes[0] === 'brightness');
    s.mock.calls.length = 0;
    const r = await post({ action: 'color_temp', kelvin: 3000 });
    assert.equal(r.status, 409, 'no member supports it');
    assert.deepEqual(s.mock.calls, []);
    assert.equal((await post({ action: 'color', hs: [10, 90] })).status, 409);
    assert.deepEqual(s.mock.calls, []);
    s.mock.setState(TABLE, { state: 'unavailable' });
    await waitFor(() => s.app.ha.states.get(TABLE).state === 'unavailable');
    assert.equal((await post({ action: 'power', on: true })).status, 200);
    assert.deepEqual(calls(), [`light.turn_on:${ISLAND}`], 'an unavailable member is skipped');
  } finally { await s.close(); }
});

test('with a Home Assistant Kitchen group the calls go to that group alone', async () => {
  const { s, post, calls } = await stack(true);
  try {
    assert.equal(s.app.kitchen.resolve().group, GROUP);
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'power', on: false })).status, 200);
    assert.deepEqual(calls(), [`light.turn_off:${GROUP}`]);
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'brightness', pct: 50 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data), [{ entity_id: GROUP, brightness_pct: 50 }]);
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'color_temp', kelvin: 3500 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data), [{ entity_id: GROUP, color_temp_kelvin: 3500 }]);
    assert.equal(s.mock.calls.some((c) => c.domain === 'fan' || c.data.entity_id === FAN), false);
  } finally { await s.close(); }
});

test('/api/kitchen: same origin only, bad bodies are 400 before Home Assistant, other methods and the old All Off scope are refused', async () => {
  const { s, post } = await stack(false);
  try {
    s.mock.calls.length = 0;
    for (const bad of [{}, { action: 'power', on: true, entity_id: FAN }, { action: 'fan' }, { domain: 'fan', service: 'turn_off', entity_id: FAN }, 'x']) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post({ action: 'power', on: true }, { Host: '192.168.1.62:5091', Origin: 'https://evil.example' })).status, 403);
    assert.equal((await s.req({ path: '/api/kitchen', headers: lan })).status, 404);
    assert.equal((await s.req({ method: 'POST', path: '/api/off', headers: lan, body: { scope: 'kitchen' } })).status, 400);
    assert.deepEqual(s.mock.calls, []);
  } finally { await s.close(); }
});
