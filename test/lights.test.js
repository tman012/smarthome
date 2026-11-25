'use strict';
// The Lights group behind the Lights pill: which group it controls (LIGHTS_GROUP_ENTITY, else a detected whole-house group, else
// the Kitchen's Home Assistant group, else the Kitchen virtual group of the table and island lights), the pill text, the endpoint
// that is limited to light.turn_on and light.turn_off, per-member support for brightness and color temperature, the averaged
// slider, and the fan never being touched.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape, withoutKitchenGroup, withHouseGroup, ROOM_GROUPS } = require('../lib/state-fixture');
const { parseLights, resolveLights, resolveKitchen, KITCHEN_LIGHTS } = require('../lib/lights');
const { startStack, waitFor } = require('./helpers');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
const TABLE = 'light.kitchen_table_light';
const ISLAND = 'light.kitchen_island_lights';
const GROUP = 'light.kitchen_lights';
const FAN = 'fan.kitchen_table';
const lan = { Host: '192.168.1.62:5091' };

let S;
before(async () => { S = await import(pub('summary.js')); });

const views = (fx) => JSON.parse(JSON.stringify(buildModel(fx).entities));
const virtual = () => views(withoutKitchenGroup(withLiveShape(makeStateFixtures())));
const set = (e, id, state, attrs = {}) => { e[id] = { ...e[id], state, attrs: { ...e[id].attrs, ...attrs } }; };

async function stack(group, { house = false, groupEntity = '' } = {}) {
  let fx = withLiveShape(makeStateFixtures());
  if (house) fx = withHouseGroup(fx);
  const s = await startStack({ mockOptions: { fixtures: group ? fx : withoutKitchenGroup(fx) }, appOptions: { lightsGroup: groupEntity } });
  await waitFor(() => s.app.model.has(TABLE));
  return { s, post: (body, headers = lan) => s.req({ method: 'POST', path: '/api/lights', headers, body }), calls: () => s.mock.calls.map((c) => `${c.domain}.${c.service}:${c.data.entity_id}`) };
}

const VIRT = { group: null, members: [TABLE, ISLAND] };

test('the pill reads "<n> On" for the Kitchen lights that are on, else Off; hidden with no Kitchen light', () => {
  const e = virtual();
  const pill = () => S.pillStates(e, [], VIRT).lights;
  set(e, TABLE, 'on'); set(e, ISLAND, 'on');
  assert.deepEqual(pill(), { value: '2 On', hidden: false });
  set(e, ISLAND, 'off');
  assert.equal(pill().value, '1 On');
  set(e, TABLE, 'off');
  assert.equal(pill().value, 'Off');
  set(e, TABLE, 'unavailable'); set(e, ISLAND, 'unavailable');
  assert.equal(pill().hidden, true);
  delete e[TABLE]; delete e[ISLAND];
  assert.equal(pill().hidden, true);
  const f = virtual(); set(f, FAN, 'on'); set(f, TABLE, 'off'); set(f, ISLAND, 'off');
  assert.equal(S.pillStates(f, [], VIRT).lights.value, 'Off', 'the fan is not a light');
});

test('the Kitchen light group is used directly only when it is plainly the Kitchen\'s', () => {
  const raw = (over = {}) => new Map(Object.entries({
    [GROUP]: { state: 'on', attributes: { friendly_name: 'Kitchen Lights', entity_id: [ISLAND, TABLE] } },
    [TABLE]: { state: 'on', attributes: { friendly_name: 'Kitchen Table Light' } },
    [ISLAND]: { state: 'on', attributes: { friendly_name: 'Island' } },
    'light.office': { state: 'on', attributes: { friendly_name: 'Office' } },
    ...over,
  }));
  assert.deepEqual(resolveKitchen(raw()), { group: GROUP, members: [ISLAND, TABLE], source: 'kitchen' });
  const mixed = raw({ [GROUP]: { state: 'on', attributes: { friendly_name: 'Kitchen Lights', entity_id: [ISLAND, 'light.office'] } } });
  assert.deepEqual(resolveKitchen(mixed), { group: null, members: KITCHEN_LIGHTS, source: 'virtual' }, 'a member that is not a Kitchen light disqualifies it');
  const other = raw({ [GROUP]: { state: 'on', attributes: { friendly_name: 'Downstairs', entity_id: [ISLAND, TABLE] } }, 'light.downstairs': undefined });
  other.set('light.downstairs', other.get(GROUP)); other.delete(GROUP);
  assert.equal(resolveKitchen(other).group, null, 'a group not named for the Kitchen is not used');
  const named = raw({ 'light.downstairs': { state: 'on', attributes: { friendly_name: 'Kitchen group', entity_id: [TABLE] } } });
  named.delete(GROUP);
  assert.equal(resolveKitchen(named).group, 'light.downstairs', 'the name can say kitchen when the id does not');
  const plain = raw(); plain.delete(GROUP);
  assert.deepEqual(resolveKitchen(plain), { group: null, members: KITCHEN_LIGHTS, source: 'virtual' });
  const gone = raw(); gone.delete(GROUP); gone.delete(ISLAND);
  assert.deepEqual(resolveKitchen(gone).members, [TABLE], 'a missing member is left out');
  assert.equal(KITCHEN_LIGHTS.includes(FAN), false);
});

test('the slider shows the average brightness of the members that are on, 0 when all are off; rows appear when any member supports them', () => {
  const e = virtual();
  set(e, TABLE, 'on', { brightness: 255 });
  set(e, ISLAND, 'on', { brightness: 128 });
  assert.equal(S.lightsState(e, VIRT).pct, Math.round((100 + Math.round((128 / 255) * 100)) / 2));
  set(e, ISLAND, 'off', { brightness: 128 });
  assert.equal(S.lightsState(e, VIRT).pct, 100, 'only members that are on count');
  set(e, TABLE, 'off');
  assert.equal(S.lightsState(e, VIRT).pct, 0);
  assert.equal(S.lightsState(e, VIRT).on, false);
  const st = S.lightsState(virtual(), VIRT);
  assert.deepEqual([st.dim, st.ct, st.color], [true, true, false], 'the table light does color temperature, the island does not');
  assert.deepEqual([st.range.minK, st.range.maxK], [2700, 6500], 'the range of the members that support it');
  const none = virtual();
  none[TABLE] = { ...none[TABLE], attrs: { ...none[TABLE].attrs, caps: { dim: true, ct: false, color: false } } };
  assert.equal(S.lightsState(none, VIRT).ct, false, 'no member supports color temperature: no row');
  const color = virtual();
  color[ISLAND] = { ...color[ISLAND], attrs: { ...color[ISLAND].attrs, caps: { dim: true, ct: false, color: true } } };
  assert.equal(S.lightsState(color, VIRT).color, true, 'any member with color shows the hue row');
});

test('parseLights takes an action and a number only', () => {
  assert.deepEqual(parseLights({ action: 'power', on: true }), { action: 'power', on: true });
  assert.deepEqual(parseLights({ action: 'brightness', pct: 40 }), { action: 'brightness', pct: 40 });
  assert.deepEqual(parseLights({ action: 'color_temp', kelvin: 3000 }), { action: 'color_temp', kelvin: 3000 });
  assert.deepEqual(parseLights({ action: 'color', hs: [215, 90] }), { action: 'color', hs: [215, 90] });
  for (const bad of [
    null, [], 'on', {}, { action: 'toggle' }, { action: 'power' }, { action: 'power', on: 'yes' }, { action: 'power', on: true, entity_id: FAN },
    { action: 'brightness', pct: 0 }, { action: 'brightness', pct: 101 }, { action: 'brightness', pct: 40.5 }, { action: 'brightness', pct: '40' },
    { action: 'brightness', pct: 40, entity_id: ISLAND }, { action: 'color_temp', kelvin: 500 }, { action: 'color_temp', kelvin: 13000 },
    { action: 'color', hs: [400, 10] }, { action: 'color', hs: [10] }, { action: 'color', hs: [10, 200] }, { action: 'color', hs: ['a', 'b'] },
    { action: 'turn_on', domain: 'fan', entity_id: FAN }, { domain: 'light', service: 'turn_on', entity_id: TABLE },
  ]) assert.equal(parseLights(bad), null, JSON.stringify(bad));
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
    assert.equal(s.app.lights.resolve().group, GROUP);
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

test('/api/lights: same origin only, bad bodies are 400 before Home Assistant, other methods and the old All Off scope are refused', async () => {
  const { s, post } = await stack(false);
  try {
    s.mock.calls.length = 0;
    for (const bad of [{}, { action: 'power', on: true, entity_id: FAN }, { action: 'fan' }, { domain: 'fan', service: 'turn_off', entity_id: FAN }, 'x']) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post({ action: 'power', on: true }, { Host: '192.168.1.62:5091', Origin: 'https://evil.example' })).status, 403);
    assert.equal((await s.req({ path: '/api/lights', headers: lan })).status, 404);
    assert.equal((await s.req({ method: 'POST', path: '/api/off', headers: lan, body: { scope: 'kitchen' } })).status, 400);
    assert.deepEqual(s.mock.calls, []);
  } finally { await s.close(); }
});

// ---- Which group the Lights pill controls ----

const rawStates = (fx) => new Map(fx.states.map((s) => [s.entity_id, s]));
const live = () => withLiveShape(makeStateFixtures());
const grp = (name, list, extra = {}) => ({ state: 'on', attributes: { friendly_name: name, entity_id: list, ...extra } });
const lt = (name) => ({ state: 'on', attributes: { friendly_name: name } });

test('the six live room groups are never picked: the live home resolves to the Kitchen group, then the Kitchen virtual group', () => {
  const fx = live();
  const st = rawStates(fx);
  for (const id of Object.keys(ROOM_GROUPS)) assert.ok(Array.isArray(st.get(id).attributes.entity_id), `${id} is a group in the live shape`);
  assert.deepEqual(Object.keys(ROOM_GROUPS).sort(), ['light.basement', 'light.dining_room', 'light.family_room', 'light.lawn', 'light.mikeys_room', 'light.office_3']);
  const r = resolveLights(st);
  assert.equal(r.source, 'kitchen');
  assert.equal(r.group, GROUP);
  assert.equal(resolveLights(rawStates(withoutKitchenGroup(live()))).source, 'virtual');
  assert.deepEqual(resolveLights(rawStates(withoutKitchenGroup(live()))).members, KITCHEN_LIGHTS);
  for (const id of Object.keys(ROOM_GROUPS)) assert.notEqual(r.group, id);
});

test('detection: a group is a whole-house group only when it lists several lights and its id or name says all, house, home or whole', () => {
  const ids = ['light.a', 'light.b', 'light.c'];
  const base = () => new Map([['light.a', lt('A')], ['light.b', lt('B')], ['light.c', lt('C')]]);
  const pick = (id, name, list = ids) => { const m = base(); m.set(id, grp(name, list)); return resolveLights(m); };
  for (const [id, name] of [['light.whole_house', 'Whole House'], ['light.all_lights', 'Lights'], ['light.house', 'x'], ['light.group_1', 'Entire Home'], ['light.x', 'All the Lights'], ['light.home_lights', 'Y'], ['light.z', 'Whole Home']]) {
    const r = pick(id, name);
    assert.equal(r.source, 'detected', `${id} / ${name}`);
    assert.equal(r.group, id);
    assert.deepEqual(r.members, ids);
  }
  for (const [id, name] of [['light.family_room', 'Family Room'], ['light.lawn', 'Lawn'], ['light.basement', 'Basement'], ['light.mikeys_room', 'Mikeys Room'], ['light.hallway', 'Hallway'], ['light.warehouse', 'Warehouse']]) {
    assert.notEqual(pick(id, name).source, 'detected', `${id} / ${name} is a room, not the house`);
  }
  assert.notEqual(pick('light.whole_house', 'Whole House', ['light.a']).source, 'detected', 'a group of one light is not the house');
  assert.notEqual(pick('light.whole_house', 'Whole House', []).source, 'detected', 'a group that lists nothing is not the house');
  assert.notEqual(pick('light.whole_house', 'Whole House', ['switch.a', 'switch.b']).source, 'detected', 'only lights count');
  const two = base(); two.set('light.house_small', grp('House small', ['light.a', 'light.b'])); two.set('light.house_all', grp('House all', ids));
  assert.equal(resolveLights(two).group, 'light.house_all', 'the group that lists the most lights wins');
  const other = base(); other.set('light.sensor_all', { state: 'on', attributes: { friendly_name: 'All sensors' } });
  assert.notEqual(resolveLights(other).source, 'detected', 'an entity without a member list is not a group');
});

test('LIGHTS_GROUP_ENTITY wins over detection and the Kitchen, but only when that light exists', () => {
  const fx = withHouseGroup(live());
  const st = rawStates(fx);
  assert.equal(resolveLights(st).group, 'light.whole_house');
  assert.equal(resolveLights(st).source, 'detected');
  const forced = resolveLights(st, { groupEntity: 'light.lawn' });
  assert.deepEqual([forced.group, forced.source], ['light.lawn', 'env']);
  assert.equal(forced.members.length, ROOM_GROUPS['light.lawn'].filter((m) => st.has(m)).length);
  assert.equal(resolveLights(rawStates(live()), { groupEntity: 'light.office_3' }).source, 'env');
  assert.equal(resolveLights(st, { groupEntity: 'light.nope' }).group, 'light.whole_house', 'a missing entity falls back to detection');
  assert.equal(resolveLights(rawStates(live()), { groupEntity: 'light.nope' }).source, 'kitchen');
  assert.equal(resolveLights(st, { groupEntity: 'not an entity' }).group, 'light.whole_house', 'junk is ignored');
  assert.equal(resolveLights(st, { groupEntity: 'switch.whole_house' }).group, 'light.whole_house', 'only light entities');
});

test('the snapshot carries the resolved group; with a house group the client lights popup and pill use it', async () => {
  const { s } = await stack(true, { house: true });
  try {
    const snap = (await s.req({ path: '/api/state', headers: lan })).json;
    assert.equal(snap.lights.group, 'light.whole_house');
    assert.ok(snap.lights.members.length >= 2 && snap.lights.members.every((m) => m.startsWith('light.')));
    const st = S.lightsState(snap.entities, snap.lights);
    assert.equal(st.group, 'light.whole_house');
    assert.equal(st.exists, true);
    assert.ok(S.pillStates(snap.entities, [], snap.lights).lights.value.endsWith('On') || S.pillStates(snap.entities, [], snap.lights).lights.value === 'Off');
  } finally { await s.close(); }
});

test('production shape: the live home sends the Kitchen group, never a room group, and calls go to it', async () => {
  const { s, post, calls } = await stack(true);
  try {
    const snap = (await s.req({ path: '/api/state', headers: lan })).json;
    assert.equal(snap.lights.group, GROUP);
    assert.deepEqual([...snap.lights.members].sort(), [ISLAND, TABLE]);
    assert.equal((await post({ action: 'power', on: false })).status, 200);
    assert.deepEqual(calls(), [`light.turn_off:${GROUP}`]);
  } finally { await s.close(); }
});

test('a house group gets every call, as one service call on the group, and nothing else is touched', async () => {
  const { s, post, calls } = await stack(true, { house: true });
  try {
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'power', on: false })).status, 200);
    assert.deepEqual(calls(), ['light.turn_off:light.whole_house']);
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'brightness', pct: 45 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data), [{ entity_id: 'light.whole_house', brightness_pct: 45 }]);
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'color_temp', kelvin: 3000 })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.data), [{ entity_id: 'light.whole_house', color_temp_kelvin: 3000 }]);
    assert.equal(s.mock.calls.every((c) => c.domain === 'light'), true);
  } finally { await s.close(); }
});

test('LIGHTS_GROUP_ENTITY on the app: the named room group is controlled; a missing one warns once and falls back', async () => {
  const a = await stack(true, { groupEntity: 'light.family_room' });
  try {
    assert.equal(a.s.app.lights.resolve().group, 'light.family_room');
    a.s.mock.calls.length = 0;
    assert.equal((await a.post({ action: 'power', on: true })).status, 200);
    assert.deepEqual(a.calls(), ['light.turn_on:light.family_room']);
  } finally { await a.s.close(); }
  const b = await stack(true, { groupEntity: 'light.nope' });
  try {
    assert.equal(b.s.app.lights.resolve().group, GROUP);
    b.s.app.lights.resolve();
    assert.equal(b.s.logs.filter((l) => /LIGHTS_GROUP_ENTITY light\.nope does not exist/.test(l)).length, 1, 'one warning, not one per call');
  } finally { await b.s.close(); }
});
