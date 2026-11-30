'use strict';
// Room resolution for the Home wall plate, without a browser: rooms.json and HOME_ROOM on the server, and the client rules for
// which room shows (?room=, the room saved on the panel, HOME_ROOM, then Kitchen) and which gangs it gets.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { cleanRooms, loadRooms, cleanHomeRoom } = require('../lib/rooms');
const { startStack } = require('./helpers');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let R; let built;
before(async () => {
  R = await import(pub('rooms.js'));
  built = buildModel(withLiveShape(makeStateFixtures()));
});

const ents = () => JSON.parse(JSON.stringify(built.entities));
const groups = () => JSON.parse(JSON.stringify(built.groups));
const choices = (rooms = loadRooms()) => R.roomChoices({ groups: groups(), entities: ents(), rooms });

test('rooms.json: Kitchen lists the island light, table light and fan, in that order, with no hard-coded names and the placeholder scene', () => {
  const k = loadRooms().kitchen;
  assert.deepEqual(k.switches, [
    { entity: 'light.kitchen_island_lights', dimmer: true },
    { entity: 'light.kitchen_table_light', dimmer: true },
    { entity: 'fan.kitchen_table', speeds: ['off', 'low', 'medium', 'high'] },
  ]);
  assert.equal(k.name, undefined, 'the room name is the Home Assistant area name unless one is set on purpose');
  assert.equal(k.scene, 'scene.leave_home');
  assert.equal(built.entities['scene.leave_home'], undefined, 'no such scene exists in Home Assistant, and none is created');
});

test('rooms.json is validated: bad keys, entities and scenes are dropped, a plate holds at most four gangs, a broken file means no rooms', () => {
  const out = cleanRooms({
    'Bad Key': { switches: [] },
    den: { name: ' Den <b>', scene: 'script.nope', switches: [
      { entity: 'light.a', label: 'A' }, { entity: 'light.a', label: 'again' }, { entity: 'switch.b', label: 'B' }, { entity: 'fan.c', speeds: ['low', 'warp', 'high'] },
      { entity: 'light.d' }, { entity: 'light.e' }, { entity: 'light.f' },
    ] },
  });
  assert.deepEqual(Object.keys(out), ['den']);
  assert.equal(out.den.name, 'Den b');
  assert.equal(out.den.scene, undefined);
  assert.deepEqual(out.den.switches.map((s) => s.entity), ['light.a', 'fan.c', 'light.d', 'light.e']);
  assert.deepEqual(out.den.switches[1].speeds, ['low', 'high']);
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-')), 'rooms.json');
  fs.writeFileSync(bad, '{ nope');
  assert.deepEqual(loadRooms(bad, { warn() {} }), {});
  assert.deepEqual(loadRooms(path.join(os.tmpdir(), 'no-such-rooms.json'), { warn() {} }), {});
  assert.equal(cleanHomeRoom('  Family Room '), 'family room');
  assert.equal(cleanHomeRoom('x'.repeat(80)), '');
  assert.equal(cleanHomeRoom(undefined), '');
});

test('the snapshot carries the rooms and the HOME_ROOM name, and no token', async () => {
  const s = await startStack({ appOptions: { homeRoom: 'Living Room' }, pin: '' });
  try {
    const res = await s.req({ path: '/api/state' });
    const body = res.json;
    assert.equal(body.config.homeRoom, 'living room');
    assert.equal(body.config.rooms.kitchen.switches.length, 3);
    assert.equal(body.config.tempUnit, '°F', 'the existing config is kept');
    assert.ok(!res.text.includes(s.token));
  } finally { await s.close(); }
});

test('room choices: rooms.json first, then every Home Assistant area', () => {
  const list = choices();
  assert.equal(list[0].key, 'kitchen');
  assert.equal(list[0].name, 'Kitchen');
  assert.ok(list.every((r) => r.switches.length <= 4));
  assert.equal(list.length, groups().filter((g) => g.kind === 'area').length, 'every Home Assistant area is a room, also one with no lights, fans or switches');
  assert.equal(new Set(list.map((r) => r.key)).size, list.length);
  assert.ok(list.length > 2, 'the other areas follow');
});

test('Kitchen keeps the hand-mapped Table Light even though Home Assistant has it in no area', () => {
  assert.ok(!built.groups.find((g) => g.key === 'area:kitchen').ids.includes('light.kitchen_table_light'));
  const k = choices().find((r) => r.key === 'kitchen');
  assert.deepEqual(R.gangsOf(k, ents()).map((g) => [g.id, g.label, g.kind, g.dimmer]), [
    ['light.kitchen_island_lights', 'Island Lights', 'light', true], ['light.kitchen_table_light', 'Table Light', 'light', true], ['fan.kitchen_table', 'Table Fan', 'fan', false],
  ]);
});

test('a room without an entry gets its area lights (dimmers marked) and then its fans', () => {
  const g = groups().find((x) => x.kind === 'area' && x.key !== 'area:kitchen' && x.ids.some((id) => id.startsWith('light.')));
  const room = choices({}).find((r) => `area:${r.key}` === g.key);
  assert.ok(room);
  const gangs = R.gangsOf(room, ents());
  const kinds = gangs.map((x) => x.kind);
  assert.deepEqual(kinds, [...kinds].sort((a, b) => (a === b ? 0 : a === 'light' ? -1 : 1)), 'lights before fans');
  for (const x of gangs) if (x.kind === 'light') assert.equal(x.dimmer, !!ents()[x.id].attrs.caps.dim, x.id);
});

test('room resolution: ?room= wins, then the saved panel choice, then HOME_ROOM, then Kitchen', () => {
  const c = choices();
  const pick = (o) => R.resolveRoom({ choices: c, ...o }).key;
  const other = c.find((r) => r.key !== 'kitchen');
  const third = c.find((r) => r.key !== 'kitchen' && r.key !== other.key);
  assert.equal(pick({}), 'kitchen');
  assert.equal(pick({ homeRoom: other.name.toLowerCase() }), other.key);
  assert.equal(pick({ homeRoom: other.key, saved: third.key }), third.key, 'the saved choice beats HOME_ROOM');
  assert.equal(pick({ homeRoom: other.key, saved: third.key, query: 'kitchen' }), 'kitchen', '?room= beats both');
  assert.equal(pick({ query: other.name }), other.key, 'a name works as well as a key');
  assert.equal(pick({ query: 'No Such Room', saved: 'gone', homeRoom: 'nowhere' }), 'kitchen', 'names that match nothing are skipped');
  assert.equal(R.resolveRoom({ choices: [] }), null);
  assert.equal(R.resolveRoom({ choices: [other], query: 'kitchen' }).key, other.key, 'with no Kitchen the first room shows');
});

test('slug folds case, apostrophes and spaces', () => {
  assert.equal(R.slug('Emma’s Room'), 'emmas_room');
  assert.equal(R.slug(' Family  Room '), 'family_room');
  assert.equal(R.slug(null), '');
});

// ---- names come from Home Assistant ----

const rebuilt = (edit) => {
  const fx = JSON.parse(JSON.stringify(withLiveShape(makeStateFixtures())));
  edit(fx);
  const b = buildModel(fx);
  return { ents: JSON.parse(JSON.stringify(b.entities)), groups: JSON.parse(JSON.stringify(b.groups)) };
};
const kitchenOf = (m, rooms = loadRooms()) => R.roomChoices({ groups: m.groups, entities: m.ents, rooms }).find((r) => r.key === 'kitchen');
const labels = (m, rooms) => R.gangsOf(kitchenOf(m, rooms), m.ents).map((g) => g.label);
const rename = (fx, id, name) => { fx.states.find((x) => x.entity_id === id).attributes.friendly_name = name; };

test('a paddle label is the live friendly_name from the entity state, never a hard-coded label', () => {
  const m = rebuilt((fx) => {
    rename(fx, 'light.kitchen_island_lights', 'Pendant Lamps');
    rename(fx, 'light.kitchen_table_light', 'Dining Spot');
    rename(fx, 'fan.kitchen_table', 'Ceiling Blower');
  });
  assert.deepEqual(labels(m), ['Pendant Lamps', 'Dining Spot', 'Ceiling Blower']);
  assert.equal(m.ents['fan.kitchen_table'].name, 'Ceiling Blower');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'rooms.json'), 'utf8');
  assert.doesNotMatch(src, /"label"/, 'rooms.json carries no labels unless one is set on purpose');
});

test('a name that starts with the room name loses that leading word; any other name is shown exactly', () => {
  assert.equal(R.stripRoom('Kitchen Island Lights', 'Kitchen'), 'Island Lights');
  assert.equal(R.stripRoom('kitchen table fan', 'Kitchen'), 'table fan', 'case does not matter for the match, the rest is untouched');
  assert.equal(R.stripRoom('Kitchenette Lamp', 'Kitchen'), 'Kitchenette Lamp', 'only a whole word');
  assert.equal(R.stripRoom('Island Kitchen Lights', 'Kitchen'), 'Island Kitchen Lights', 'only at the start');
  assert.equal(R.stripRoom('Kitchen', 'Kitchen'), 'Kitchen', 'a name that is only the room name stays');
  assert.equal(R.stripRoom('Den Lamp', 'Kitchen'), 'Den Lamp');
  const m = rebuilt((fx) => {
    rename(fx, 'light.kitchen_island_lights', 'Kitchen Island Lights');
    rename(fx, 'light.kitchen_table_light', 'Table Light');
    rename(fx, 'fan.kitchen_table', 'Dining Fan');
  });
  assert.deepEqual(labels(m), ['Island Lights', 'Table Light', 'Dining Fan']);
});

test('an explicit rooms.json label or room name wins over what Home Assistant says', () => {
  const m = rebuilt(() => {});
  const rooms = cleanRooms({ kitchen: { name: 'Galley', switches: [
    { entity: 'light.kitchen_island_lights', label: 'Over Island', dimmer: true },
    { entity: 'light.kitchen_table_light', dimmer: true },
    { entity: 'fan.kitchen_table' },
  ] } });
  assert.deepEqual(labels(m, rooms), ['Over Island', 'Table Light', 'Table Fan'], 'only the label that is set wins; the rest still read from Home Assistant, minus the area word');
  assert.equal(kitchenOf(m, rooms).name, 'Galley');
});

test('the room name is the Home Assistant area name, and follows a rename', () => {
  assert.equal(kitchenOf(rebuilt(() => {})).name, 'Kitchen');
  const m = rebuilt((fx) => { fx.areas.find((a) => a.area_id === 'kitchen').name = 'Galley'; });
  const k = kitchenOf(m);
  assert.equal(k.name, 'Galley');
  assert.equal(k.key, 'kitchen', 'the key is the area id, so ?room=kitchen still works');
  assert.equal(R.resolveRoom({ query: 'galley', choices: R.roomChoices({ groups: m.groups, entities: m.ents, rooms: loadRooms() }) }).key, 'kitchen');
  assert.deepEqual(labels(m), ['Island Lights', 'Kitchen Table Light', 'Kitchen Table Fan'], 'the room is now Galley, so a Kitchen prefix is Home Assistant\'s own wording and shows exactly');
});

test('the plate is Main (every enabled light) plus the room\'s fans: individual lights live on All Lights, not on the plate', () => {
  const k = choices().find((r) => r.key === 'kitchen');
  const gangs = R.plateGangs(k, ents());
  assert.equal(gangs[0].id, R.WHOLE_ROOM_ID);
  assert.equal(gangs[0].label, 'Main');
  assert.equal(gangs[0].kind, 'light');
  assert.equal(gangs[0].whole, true);
  assert.equal(gangs[0].dimmer, true);
  assert.deepEqual(gangs[0].members, ['light.kitchen_island_lights', 'light.kitchen_table_light']);
  assert.deepEqual(gangs.slice(1).map((g) => g.id), ['fan.kitchen_table'], 'Main, then the fan; no light paddles');
});

test('Whole Room is omitted when a room has no enabled lights, and a hidden light is not a member', () => {
  const settings = { rooms: { order: [], hidden: [], entities: { kitchen: { hidden: ['light.kitchen_island_lights', 'light.kitchen_table_light'], order: ['fan.kitchen_table'] } } } };
  const k = R.roomChoices({ groups: groups(), entities: ents(), rooms: loadRooms(), settings }).find((r) => r.key === 'kitchen');
  assert.ok(k);
  const gangs = R.plateGangs(k, ents());
  assert.deepEqual(gangs.map((g) => g.id), ['fan.kitchen_table']);
  const one = { rooms: { order: [], hidden: [], entities: { kitchen: { hidden: ['light.kitchen_table_light'], order: ['light.kitchen_island_lights', 'fan.kitchen_table'] } } } };
  const k2 = R.roomChoices({ groups: groups(), entities: ents(), rooms: loadRooms(), settings: one }).find((r) => r.key === 'kitchen');
  const g2 = R.plateGangs(k2, ents());
  assert.equal(g2[0].id, R.WHOLE_ROOM_ID);
  assert.deepEqual(g2[0].members, ['light.kitchen_island_lights']);
  assert.ok(!g2[0].members.includes('fan.kitchen_table'));
});
