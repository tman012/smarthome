'use strict';
// v2.9.323: Settings > Christmas Lights, one switch. Off: every enabled light and plug is off and in no room. On: each is in its room and on.
// Mock Home Assistant only.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { startStack, waitFor } = require('./helpers');

const mod = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
let X; let R;
before(async () => { X = await mod('xmas-model.js'); R = await mod('rooms.js'); });

const light = (id, state, more = {}) => ({ id, domain: 'light', name: id, state, attrs: {}, ...more });
const plug = (id, state, more = {}) => ({ id, domain: 'switch', name: id, state, attrs: {}, ...more });
const ents = () => Object.fromEntries([
  light('light.office', 'on', { plat: 'wled', main: 'light.office_main', name: 'Left Roof' }), light('light.office_main', 'off'), light('light.office_segment_1', 'on', { main: 'light.office_main' }),
  light('light.living_room_2', 'unavailable', { plat: 'wled' }), plug('switch.living_room_windows', 'on'),
  plug('switch.family_room_tree', 'off'), light('light.lamp', 'on'), plug('switch.deck_lights', 'on'),
].map((v) => [v.id, v]));
const groups = [
  { key: 'area:attic', kind: 'area', name: 'Attic', ids: ['light.office', 'light.office_main', 'light.office_segment_1'] },
  { key: 'area:living_room', kind: 'area', name: 'Living Room', ids: ['light.living_room_2', 'switch.living_room_windows'] },
  { key: 'area:family_room', kind: 'area', name: 'Family Room', ids: ['switch.family_room_tree', 'light.lamp'] },
];
const cfg = { entities: { 'light.living_room_2': { on: true }, 'switch.deck_lights': { on: false } } };
const config = () => ({
  attic: { main: { lights: ['light.office_main'] }, items: [] }, living_room: { main: { lights: [] }, items: [] },
  family_room: { main: { lights: ['light.lamp'] }, items: [], spots: [{ id: 'switch.family_room_tree', x: 0.5, y: 0.5 }, { id: 'light.lamp', x: 0.1, y: 0.1 }], assets: [{ id: 'a1', entity: 'switch.family_room_tree' }, { id: 'a2', entity: 'light.lamp' }] },
});

test('each light joins the room of its area once; a controller with its own plug is left to the plug', () => {
  const c = X.placeInRooms(config(), ents(), groups, cfg);
  assert.deepEqual(c.attic.items, [], 'its Main is there already');
  assert.deepEqual(c.living_room.items, [{ id: 'switch.living_room_windows' }]);
  assert.deepEqual(c.family_room.items, [{ id: 'switch.family_room_tree' }]);
  assert.deepEqual(X.placeInRooms(c, ents(), groups, cfg), c, 'a second year adds nothing');
});

test('put away, they are in no room; the saved lists keep them', () => {
  const saved = X.placeInRooms(config(), ents(), groups, cfg);
  const rooms = (up) => Object.fromEntries(R.roomChoices({ groups, entities: ents(), settings: { rooms: { seeded: true, v3: true, config: saved, entities: {} }, christmas: { ...cfg, ...(up ? {} : { up: false }) } } }).map((r) => [r.key, r]));
  const up = rooms(true); const away = rooms(false);
  assert.deepEqual(up.family_room.config.items.map((x) => x.id), ['switch.family_room_tree']);
  assert.deepEqual(up.attic.config.main.lights, ['light.office_main']);
  assert.deepEqual([away.attic.config.main.lights, away.living_room.config.items, away.family_room.config.items], [[], [], []]);
  assert.deepEqual(away.family_room.config.main.lights, ['light.lamp'], 'the room keeps its own lights');
  assert.deepEqual(away.family_room.config.spots.map((x) => x.id), ['light.lamp']);
  assert.deepEqual(away.family_room.config.assets.map((x) => x.id), ['a2'], 'the picture of the tree goes too');
  assert.deepEqual(saved.family_room.items, [{ id: 'switch.family_room_tree' }]);
});

test('the calls: only what is enabled, reachable and not already there', () => {
  const ids = (on) => X.seasonJobs(ents(), cfg, on).jobs.flat().map((j) => `${j.service} ${j.id}`).sort();
  assert.deepEqual(ids(false), ['turn_off switch.living_room_windows']);
  assert.deepEqual(ids(true), ['turn_on light.office_main', 'turn_on switch.family_room_tree']);
  assert.deepEqual(X.seasonJobs(ents(), cfg, true).wait, ['light.living_room_2']);
});

test('POST /api/christmas: off, on again, a late controller, and an old page that cannot flip it', async () => {
  const s = await startStack({ pin: '', appOptions: { christmasRetry: [150, 400, 900] }, mockOptions: { simulate: false } });
  try {
    const add = (id, name, state) => s.mock.addEntity({ entity_id: id, state, attributes: { friendly_name: name } },
      { entity_id: id, area_id: 'living_room', device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: name, platform: 'tplink' });
    add('switch.family_room_tree', 'Tree', 'on'); add('light.family_room_mantel', 'Mantel', 'unavailable');
    const hdr = { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` };
    const get = async () => (await s.req({ path: '/api/settings' })).json;
    const post = (p, body, headers = hdr) => s.req({ method: 'POST', path: p, headers, body });
    await waitFor(async () => { const j = await get(); return j.settings.rooms.v3 && j.settings.rooms.config.living_room && j.catalog.christmas.entities.filter((e) => e.place).length >= 2; });
    const before0 = await get();
    await post('/api/settings', { ...before0.settings, leaving: { ...before0.settings.leaving, code: '2468' } });
    assert.equal((await get()).settings.leaving.codeSet, true);

    const calls = () => s.mock.calls.splice(0).map((c) => `${c.service} ${[].concat(c.data.entity_id).join()}`);
    calls();
    const off = await post('/api/christmas', { on: false });
    assert.equal(off.status, 200);
    assert.deepEqual(calls(), ['turn_off switch.family_room_tree']);
    assert.equal(off.json.settings.christmas.up, false);
    assert.equal(off.json.catalog.christmas.up, false);
    assert.ok(off.json.catalog.christmas.away.includes('switch.family_room_tree'));
    assert.equal(off.json.settings.leaving.codeSet, true, 'the Leaving code is kept');

    await post('/api/settings', before0.settings);
    assert.equal((await get()).settings.christmas.up, false, 'an old page saves its copy and nothing turns on');
    assert.deepEqual(calls(), []);

    s.mock.setState('switch.family_room_tree', { state: 'off' });
    await waitFor(async () => (await s.req({ path: '/api/state' })).json.entities['switch.family_room_tree'].state === 'off');
    const on = await post('/api/christmas', { on: true });
    assert.deepEqual(calls(), ['turn_on switch.family_room_tree']);
    assert.equal(on.json.settings.christmas.up, undefined);
    assert.ok(on.json.settings.rooms.config.living_room.items.some((x) => x.id === 'switch.family_room_tree'), 'in its room');
    s.mock.setState('light.family_room_mantel', { state: 'off' });
    await waitFor(() => s.mock.calls.some((c) => [].concat(c.data.entity_id).includes('light.family_room_mantel') && c.service === 'turn_on'));

    assert.equal((await post('/api/christmas', { on: 'yes' })).status, 400);
    assert.equal((await post('/api/christmas', { on: false }, { ...hdr, Origin: 'http://evil.example' })).status, 403);
    assert.equal((await s.req({ path: '/api/christmas' })).status, 405);
  } finally { await s.close(); }
});
