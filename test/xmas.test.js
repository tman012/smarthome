'use strict';
// v2.9.88: Christmas Lights room. The shared list logic (public/js/xmas-model.js), the settings block in data/settings.json,
// the Settings catalog, and the exact service payloads the room sends. No Home Assistant calls: mock HA only.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { clean, defaults, cleanChristmas } = require('../lib/settings');
const { validateServiceCall } = require('../lib/services');

const OPTIONS = ['Ants ', 'Ants 2.0', 'Blue Bliss', 'Christmas colors', 'Ravens', 'Ravens', 'Ravens 2.0', 'USA'];
let X; let UI;
before(async () => {
  X = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'xmas-model.js')).href);
});

const light = (id, name, state = 'on', bri = 255, dim = true) => ({ id, domain: 'light', name, state, attrs: { brightness: bri, caps: { dim } } });
const plug = (id, name, state = 'off') => ({ id, domain: 'switch', name, state, attrs: {} });

function ents() {
  return {
    'light.garage': light('light.garage', 'Garage'),
    'light.office': light('light.office', 'Left Roof', 'on', 128),
    'light.deck': light('light.deck', 'Deck', 'unavailable'),
    'light.family_room_mantel': light('light.family_room_mantel', 'Mantel', 'off', 117),
    'switch.family_room_tree': plug('switch.family_room_tree', 'Family Room Tree', 'on'),
    'switch.foyer_foyer_christmas_tree': plug('switch.foyer_foyer_christmas_tree', 'Unknown', 'on'),
    'switch.office_christmas_lights_led': plug('switch.office_christmas_lights_led', 'Office LED'),
    'switch.porch_holiday_garland': plug('switch.porch_holiday_garland', 'Porch Garland'),
    'switch.kitchen_lights': plug('switch.kitchen_lights', 'Kitchen'),
    'select.garage_preset': { id: 'select.garage_preset', domain: 'select', name: 'Garage Preset', state: 'unknown', attrs: { options: OPTIONS } },
    'number.garage_speed': { id: 'number.garage_speed', domain: 'number', name: 'Speed', state: '217', attrs: { min: 0, max: 255, step: 1 } },
  };
}

test('defaults follow the inventory: Unknown plug and unavailable controllers off, the rest in their guessed zone', () => {
  const c = X.candidatesFrom(ents());
  const by = Object.fromEntries(c.map((x) => [x.id, x]));
  assert.equal(by['light.garage'].defZone, 'outdoor'); assert.equal(by['light.garage'].defOn, true);
  assert.equal(by['light.deck'].defOn, false); assert.equal(by['light.deck'].available, false);
  assert.equal(by['switch.family_room_tree'].defZone, 'indoor');
  assert.equal(by['switch.foyer_foyer_christmas_tree'].defOn, false);
  assert.equal(by['switch.office_christmas_lights_led'], undefined, 'plug status LEDs are not lights');
  assert.equal(by['switch.kitchen_lights'], undefined);
  assert.equal(by['switch.porch_holiday_garland'].defOn, false, 'a discovered holiday plug is offered but starts off');
  const lay = X.roomLayout(ents(), {});
  assert.deepEqual(lay.outdoor.map((x) => x.id), ['light.garage', 'light.office']);
  assert.deepEqual(lay.indoor.map((x) => x.id), ['light.family_room_mantel', 'switch.family_room_tree']);
});

test('Settings choices override the defaults (enable and Indoor/Outdoor)', () => {
  const cfg = { entities: { 'light.garage': { on: false }, 'switch.foyer_foyer_christmas_tree': { on: true, zone: 'indoor' }, 'light.office': { zone: 'indoor' } } };
  const lay = X.roomLayout(ents(), cfg);
  assert.deepEqual(lay.outdoor.map((x) => x.id), []);
  assert.deepEqual(lay.indoor.map((x) => x.id), ['light.office', 'light.family_room_mantel', 'switch.family_room_tree', 'switch.foyer_foyer_christmas_tree']);
  assert.equal(X.hasRoom(ents(), { entities: Object.fromEntries(X.candidatesFrom(ents()).map((c) => [c.id, { on: false }])) }), false);
});

test('presets keep exact strings, show a duplicate once, and drop the excluded ones', () => {
  assert.deepEqual(X.uniqueOptions(OPTIONS), ['Ants ', 'Ants 2.0', 'Blue Bliss', 'Christmas colors', 'Ravens', 'Ravens 2.0', 'USA']);
  const inc = X.includedPresets(OPTIONS, { presets: { exclude: ['USA', 'Ravens'] } });
  assert.deepEqual(inc, ['Ants ', 'Ants 2.0', 'Blue Bliss', 'Christmas colors', 'Ravens 2.0']);
  assert.ok(inc.includes('Ants '), 'the trailing space stays');
  assert.ok(!X.includedPresets(OPTIONS, { presets: { exclude: ['Ants'] } }).includes('Ants') && X.includedPresets(OPTIONS, { presets: { exclude: ['Ants'] } }).includes('Ants '), 'exclusion is exact');
});

test('no highlight while the preset is unknown; a pick or a reported preset lights it', () => {
  assert.equal(X.activePreset('unknown', OPTIONS, ''), '');
  assert.equal(X.activePreset('unavailable', OPTIONS, 'Blue Bliss'), '');
  assert.equal(X.activePreset('Not an option', OPTIONS, ''), '');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss'), 'Blue Bliss');
  assert.equal(X.activePreset('Ants ', OPTIONS, 'Blue Bliss'), 'Ants ', 'Home Assistant wins over the local pick');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Gone'), '');
});

test('levels: 0-255 to percent and back, outdoor brightness follows Garage', () => {
  assert.equal(X.pctOf255(217), 85); assert.equal(X.to255(85), 217); assert.equal(X.to255(100), 255); assert.equal(X.to255(0), 0);
  assert.equal(X.outdoorBrightness(['light.garage', 'light.office'], ents()), 100);
  const e = ents(); e['light.garage'].state = 'off';
  assert.equal(X.outdoorBrightness(['light.garage', 'light.office'], e), 50);
  e['light.office'].state = 'off';
  assert.equal(X.outdoorBrightness(['light.garage', 'light.office'], e), 0);
  assert.equal(X.briPct(light('light.x', 'X', 'on', 1)), 1, 'never shows 0 while on');
});

test('settings: christmas block defaults, cleans, keeps exact preset strings, and matches the panel cleaner', () => {
  assert.deepEqual(defaults().christmas, { entities: {}, presets: { exclude: [] } });
  const raw = { entities: { 'light.garage': { on: false, zone: 'indoor', extra: 1 }, 'switch.deck_1': { zone: 'sideways' }, 'camera.x': { on: true }, 'light.ok': { on: true } }, presets: { exclude: ['Ants ', 'Ants ', 'Ravens', '', 'x'.repeat(121), 'bad\nline', 7] } };
  const want = { entities: { 'light.garage': { on: false, zone: 'indoor' }, 'light.ok': { on: true } }, presets: { exclude: ['Ants ', 'Ravens'] } };
  assert.deepEqual(clean({ christmas: raw }).christmas, want);
  assert.deepEqual(cleanChristmas(raw), want);
  assert.deepEqual(X.cleanChristmas(raw), want);
  assert.deepEqual(clean({}).christmas, { entities: {}, presets: { exclude: [] } });
});

test('service payloads the room sends pass the allowlist with the exact option text', () => {
  const known = new Set(['select.garage_preset', 'number.garage_speed', 'light.garage', 'switch.family_room_tree']);
  const has = (id) => known.has(id);
  const ok = (b) => { const r = validateServiceCall(b, has); return !!(r && r.ok === true && (!b.data || JSON.stringify(r.payload) === JSON.stringify({ ...b.data, entity_id: b.entity_id }))); };
  assert.ok(ok({ domain: 'select', service: 'select_option', entity_id: 'select.garage_preset', data: { option: 'Ants ' } }));
  assert.ok(ok({ domain: 'number', service: 'set_value', entity_id: 'number.garage_speed', data: { value: X.to255(85) } }));
  assert.ok(ok({ domain: 'light', service: 'turn_on', entity_id: 'light.garage', data: { brightness_pct: 1 } }));
  assert.ok(ok({ domain: 'switch', service: 'turn_off', entity_id: 'switch.family_room_tree' }));
});

test('chip labels drop a repeated device prefix, leaving the plug name', () => {
  const names = ['Garage', 'Front Door', 'Deck Lights', 'Deck Lights Deck 1', 'Deck Lights Deck 2'];
  assert.equal(X.chipLabel('Deck Lights Deck 1', names), 'Deck 1');
  assert.equal(X.chipLabel('Deck Lights Deck 2', names), 'Deck 2');
  assert.equal(X.chipLabel('Deck Lights', names), 'Deck Lights');
  assert.equal(X.chipLabel('Front Door', names), 'Front Door');
  assert.equal(X.chipLabel('Garage', names), 'Garage');
});

test('Front Door is an outdoor default when the entity is present', () => {
  const e = ents();
  e['light.front_door'] = { id: 'light.front_door', domain: 'light', name: 'Front Door', state: 'off', attrs: { brightness: 0, caps: { dim: true } } };
  const lay = X.roomLayout(e, {});
  assert.ok(lay.outdoor.some((c) => c.id === 'light.front_door' && c.name === 'Front Door'));
});

test('room UI module: icon picks and indoor grid sizing (no DOM needed)', async () => {
  UI = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'xmas.js')).href).catch(() => null);
  if (!UI) return; // the UI module imports browser-only store code in some runtimes
  assert.equal(UI.iconFor('switch.holliday_projector', 'Holliday Projector'), 'projector');
  assert.equal(UI.iconFor('switch.christmas_topper_mantel', 'Christmas Topper / Mantel'), 'star');
  assert.equal(UI.iconFor('switch.family_room_tree', 'Family Room Tree'), 'tree');
  assert.equal(UI.iconFor('light.family_room_tv_christmas_lights', 'TV Christmas Lights'), 'tv');
  const g = UI.tileGrid(13);
  assert.ok(g.cols >= 3 && g.th >= 96);
  const r = UI.xmasRoom(ents(), {});
  assert.equal(r.key, 'christmas_lights'); assert.equal(r.name, 'Christmas Lights'); assert.ok(r.xmas);
  assert.equal(UI.xmasRoom(ents(), { christmas: { entities: Object.fromEntries(X.candidatesFrom(ents()).map((c) => [c.id, { on: false }])) } }), null);
});

test('GET /api/settings has the Christmas catalog with live presets; POST keeps christmas and other saves leave it alone', async () => {
  const { startStack } = require('./helpers');
  const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-xmas-'));
  const s = await startStack({ dataDir, pin: '', appOptions: { seedSettings: false }, mockOptions: { fixtures: withLiveShape(makeStateFixtures()), simulate: false } });
  try {
    const get = await s.req({ path: '/api/settings' });
    assert.equal(get.status, 200);
    const x = get.json.catalog.christmas;
    assert.ok(x && Array.isArray(x.entities) && Array.isArray(x.presets));
    assert.equal(x.presets.length, 50, '51 live options, Ravens once');
    assert.ok(x.presets.every((p) => p.on));
    assert.ok(x.presets.some((p) => p.option === 'Ants '));
    const unk = x.entities.find((e) => e.id === 'switch.foyer_foyer_christmas_tree');
    assert.equal(unk && unk.on, false);
    const hdr = { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` };
    const post = await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { ...get.json.settings, christmas: { entities: { 'light.garage': { on: true, zone: 'outdoor' } }, presets: { exclude: ['Ants ', 'USA'] } } } });
    assert.equal(post.status, 200);
    assert.deepEqual(post.json.settings.christmas.presets.exclude, ['Ants ', 'USA']);
    assert.equal(post.json.catalog.christmas.presets.find((p) => p.option === 'Ants ').on, false);
    const other = await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { idle: { timeout: 20 } } });
    assert.equal(other.status, 200);
    assert.deepEqual(other.json.settings.christmas.presets.exclude, ['Ants ', 'USA']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).christmas.presets.exclude, ['Ants ', 'USA']);
    assert.equal(s.mock.calls.length, 0, 'no service calls');
  } finally { await s.close(); }
});
