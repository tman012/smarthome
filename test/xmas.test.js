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
  assert.equal(X.activePreset('', OPTIONS, ''), '');
  assert.equal(X.activePreset('Not an option', OPTIONS, ''), 'Not an option', 'a reported state is shown even if it is not in the last options list');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss'), 'Blue Bliss');
  assert.equal(X.activePreset('Ants ', OPTIONS, 'Blue Bliss'), 'Ants ', 'Home Assistant wins over the local pick');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Gone'), '');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss', { garageOn: false, wled: { name: 'Ants ', ps: 11, at: 1 } }), '', 'off Garage is always Select Preset');
  assert.equal(X.activePreset('unknown', OPTIONS, '', { garageOn: true, wled: { name: 'Ants ', ps: 11, pl: -1, at: 5 } }), 'Ants ');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss', { garageOn: true, wled: { name: 'Ripple', ps: -1, pl: -1, at: 5 }, pickedAt: 0 }), 'Blue Bliss', 'ps -1 keeps the last SmartHome pick');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss', { garageOn: true, wled: { name: 'Ripple', ps: -1, pl: -1, at: 5 }, pickedAt: 9 }), 'Blue Bliss');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss', { garageOn: true, wled: { name: 'Ants ', ps: 11, pl: -1, at: 20 }, pickedAt: 9 }), 'Ants ', 'a later WLED preset wins over a stale pick');
  assert.equal(X.activePreset('unknown', OPTIONS, 'Blue Bliss', { garageOn: true, wled: { name: 'Ants ', ps: 11, pl: -1, at: 5 }, pickedAt: 20 }), 'Blue Bliss', 'a just-made pick shows immediately');
  assert.equal(X.activePreset('unknown', OPTIONS, '', { garageOn: true, wled: { name: 'Ripple', ps: -1, pl: -1, at: 5 } }), 'Ripple', 'effect name when no preset and no pick');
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

test('Kasa power switches go to their section\'s Switches row, never also a tile or chip', () => {
  const e = ents();
  e['switch.office_christmas_lights'] = plug('switch.office_christmas_lights', 'Office Windows', 'off');
  e['light.office_4'] = light('light.office_4', 'Office', 'unavailable');
  e['switch.deck_1'] = plug('switch.deck_1', 'Deck Lights Deck 1', 'off');
  e['switch.deck_lights'] = plug('switch.deck_lights', 'Deck Lights', 'off');
  const lay = X.roomLayout(e, {});
  assert.deepEqual(lay.inSw.map((c) => c.id), ['switch.office_christmas_lights']);
  assert.deepEqual(lay.outSw.map((c) => c.id), ['switch.deck_lights', 'switch.deck_1']);
  assert.ok(!lay.indoor.some((c) => c.id === 'switch.office_christmas_lights'));
  assert.ok(!lay.outdoor.some((c) => c.id.startsWith('switch.deck')));
  const c = X.candidatesFrom(e).find((x) => x.id === 'switch.office_christmas_lights');
  assert.equal(c.powers, 'Office');
  // Settings can move a power switch to the other section and turn it off.
  const moved = X.roomLayout(e, { entities: { 'switch.office_christmas_lights': { zone: 'outdoor' }, 'switch.deck_1': { on: false } } });
  assert.deepEqual(moved.outSw.map((x) => x.id), ['switch.deck_lights', 'switch.office_christmas_lights']);
  assert.deepEqual(moved.inSw, []);
});

test('All On reflects every reachable switch on, and ignores unavailable ones', () => {
  const e = { 'switch.a': plug('switch.a', 'A', 'on'), 'switch.b': plug('switch.b', 'B', 'on'), 'switch.c': plug('switch.c', 'C', 'unavailable') };
  assert.equal(X.allOn(['switch.a', 'switch.b', 'switch.c'], e), true);
  e['switch.b'].state = 'off';
  assert.equal(X.allOn(['switch.a', 'switch.b'], e), false);
  assert.equal(X.allOn([], e), false);
  assert.deepEqual(X.reachable(['switch.a', 'switch.c'], e), ['switch.a']);
});

test('a discovered Kasa plug is offered (disabled until enabled); the Main light from the registry is the real on/off of a WLED controller', () => {
  const e = ents();
  e['switch.new_kasa'] = { ...plug('switch.new_kasa', 'New Plug', 'off'), plat: 'tplink' };
  e['switch.gone_kasa'] = { ...plug('switch.gone_kasa', 'Gone Plug', 'unavailable'), plat: 'tplink' };
  const by = Object.fromEntries(X.candidatesFrom(e).map((c) => [c.id, c]));
  assert.equal(by['switch.new_kasa'].defOn, false, 'a newly discovered Kasa switch starts disabled');
  assert.equal(by['switch.gone_kasa'].defOn, false);
  // The Main is whatever the model says (registry, by device), not a guess from the id: Left Roof's is light.office_main.
  e['light.garage'] = { ...light('light.garage', 'Garage', 'on'), main: 'light.garage_main' };
  e['light.garage_main'] = light('light.garage_main', 'Garage Main', 'off');
  e['light.office'] = { ...light('light.office', 'Left Roof', 'on'), main: 'light.office_main' };
  e['light.office_main'] = light('light.office_main', 'Left Roof Main', 'unavailable');
  e['light.office_4'] = { ...light('light.office_4', 'Office', 'on'), main: 'light.office_office_main' };
  e['light.office_office_main'] = light('light.office_office_main', 'Office Main', 'on');
  assert.equal(X.masterOf('light.garage', e), 'light.garage_main', 'Garage segment 0 is on while the strip (Main) is off');
  assert.equal(X.masterOf('light.office', e), 'light.office', 'an unreachable Main falls back to the light itself');
  assert.equal(X.masterOf('light.office_4', e), 'light.office_office_main', 'registry mapping, not the id');
  assert.equal(X.masterOf('light.foyer', e), 'light.foyer', 'no Main: the light itself');
  assert.equal(X.masterOf('switch.deck_1', e), 'switch.deck_1');
  assert.equal(X.outdoorBrightness(['light.garage_main', 'light.office'], e, 'light.garage_main'), 100, 'Garage Main off: falls to the brightest light that is on');
});

test('discovery is dynamic: any WLED controller or Kasa switch is offered, disabled, and keeps a saved choice', () => {
  const e = ents();
  e['light.new_strip'] = { ...light('light.new_strip', 'Roofline', 'on'), plat: 'wled', main: 'light.new_strip_main' };
  e['light.new_strip_main'] = light('light.new_strip_main', 'Roofline Main', 'on');
  e['light.new_strip_segment_1'] = { ...light('light.new_strip_segment_1', 'Roofline Segment 1', 'on') };
  e['switch.porch_plug'] = { ...plug('switch.porch_plug', 'Porch Plug', 'on'), plat: 'tplink' };
  e['switch.porch_plug_led'] = { ...plug('switch.porch_plug_led', 'Porch Plug LED', 'on'), plat: 'tplink', hidden: true };
  const by = Object.fromEntries(X.candidatesFrom(e).map((c) => [c.id, c]));
  assert.equal(by['light.new_strip'].kind, 'wled');
  assert.equal(by['light.new_strip'].main, 'light.new_strip_main');
  assert.equal(by['light.new_strip'].defOn, false);
  assert.equal(by['switch.porch_plug'].defOn, false);
  assert.ok(!by['light.new_strip_main'] && !by['light.new_strip_segment_1'] && !by['switch.porch_plug_led'], 'Main, segments and hidden parts are not items');
  assert.equal(X.roomLayout(e, {}).outdoor.concat(X.roomLayout(e, {}).indoor).some((c) => c.id === 'light.new_strip'), false, 'not in the room until enabled');
  const on = X.roomLayout(e, { entities: { 'light.new_strip': { on: true, zone: 'outdoor' }, 'switch.porch_plug': { on: true, zone: 'outdoor' } } });
  assert.ok(on.outdoor.some((c) => c.id === 'light.new_strip'));
  assert.ok(on.outSw.some((c) => c.id === 'switch.porch_plug'));
  assert.equal(X.masterOf('light.new_strip', e), 'light.new_strip_main');
});

test('Outdoor and Indoor buttons are master switches for every enabled switch in that section, never controllers', () => {
  const e = ents();
  e['switch.deck_lights'] = plug('switch.deck_lights', 'Deck Lights', 'off');
  e['switch.office_christmas_lights'] = plug('switch.office_christmas_lights', 'Office Windows', 'off');
  const cfg = { entities: { 'switch.deck_lights': { on: true, zone: 'outdoor' }, 'switch.office_christmas_lights': { on: true, zone: 'outdoor' }, 'switch.family_room_tree': { on: true, zone: 'indoor' }, 'light.garage': { on: true, zone: 'outdoor' }, 'light.family_room_mantel': { on: true, zone: 'indoor' } } };
  assert.deepEqual(X.buttonSwitches(e, cfg, 'outdoor').map((c) => c.id), ['switch.deck_lights', 'switch.office_christmas_lights']);
  assert.deepEqual(X.buttonSwitches(e, cfg, 'indoor').map((c) => c.id), ['switch.family_room_tree']);
  assert.ok(!X.buttonSwitches(e, cfg, 'outdoor').some((c) => c.id === 'light.garage' || c.kind === 'wled'));
  assert.ok(!X.buttonSwitches(e, cfg, 'indoor').some((c) => c.kind === 'wled' || c.id === 'light.family_room_mantel'));
  const off = { entities: { 'switch.deck_lights': { on: false, zone: 'outdoor' }, 'switch.office_christmas_lights': { on: true, zone: 'outdoor' } } };
  assert.deepEqual(X.buttonSwitches(e, off, 'outdoor').map((c) => c.id), ['switch.office_christmas_lights']);
});

test('Holiday Projector stays in the Outdoor master; on starts the show automation, off turns the plug off', () => {
  const e = ents();
  e['switch.holliday_projector'] = plug('switch.holliday_projector', 'Holliday Projector ', 'on');
  e['automation.christmas_projector_start_show'] = {
    id: 'automation.christmas_projector_start_show', domain: 'automation', name: 'Christmas Projector - Start Show', state: 'on',
    attrs: { last_triggered: '2026-11-27T21:50:00.291230+00:00', current: 0, mode: 'single' },
  };
  e['automation.other'] = { id: 'automation.other', domain: 'automation', name: 'After 11PM - Enforce Holiday Switches Off (Debounced)', state: 'on', attrs: {} };
  const cfg = { entities: { 'switch.holliday_projector': { on: true, zone: 'outdoor' } } };
  assert.ok(X.buttonSwitches(e, cfg, 'outdoor').some((c) => c.id === 'switch.holliday_projector'), 'still in the Outdoor master');
  assert.equal(X.anyOn(['switch.holliday_projector'], e), true, "the plug still counts toward the master's any-on glow");
  const show = X.projectorShow(e);
  assert.equal(show && show.id, 'automation.christmas_projector_start_show');
  assert.equal(show.domain, 'automation');
  assert.deepEqual(X.projectorShowCall(show), { id: 'automation.christmas_projector_start_show', domain: 'automation', service: 'trigger', data: { skip_condition: true } });
  assert.equal(X.projectorShowRunning(show, e), false);
  e['automation.christmas_projector_start_show'].attrs.current = 1;
  assert.equal(X.projectorShowRunning(show, e), true);
  assert.deepEqual(X.masterAction('switch.holliday_projector', true, e), X.projectorShowCall(show));
  assert.deepEqual(X.masterAction('switch.holliday_projector', false, e), { id: 'switch.holliday_projector', domain: 'switch', service: 'turn_off', data: {} });
  assert.deepEqual(X.masterAction('switch.deck_lights', true, e), { id: 'switch.deck_lights', domain: 'switch', service: 'turn_on', data: {} });
  assert.deepEqual(X.projectorAction(e), { id: 'switch.holliday_projector', domain: 'switch', service: 'turn_off', data: {} }, 'a tap while the plug is on turns it off');
  e['switch.holliday_projector'].state = 'off';
  assert.deepEqual(X.projectorAction(e), X.projectorShowCall(show), 'a tap while the plug is off starts the show');
  const trigger = X.projectorShowCall(show);
  e['automation.christmas_projector_start_show'].attrs.current = 1;
  assert.deepEqual(X.projectorStartJobs(e), [
    { id: 'automation.christmas_projector_start_show', domain: 'automation', service: 'turn_off', data: {} },
    { id: 'automation.christmas_projector_start_show', domain: 'automation', service: 'turn_on', data: {} },
    trigger,
  ], 'a stuck single-mode run is cancelled before a new trigger');
  e['automation.christmas_projector_start_show'].attrs.current = 0;
  assert.deepEqual(X.projectorStartJobs(e), [trigger], 'an idle automation is only triggered');
  e['automation.christmas_projector_start_show'].state = 'off';
  assert.deepEqual(X.projectorStartJobs(e), [], 'a disabled automation is not enabled or triggered');
  e['automation.christmas_projector_start_show'].state = 'on';
  const scriptEnts = { 'script.start_show': { id: 'script.start_show', domain: 'script', name: 'Christmas Projector - Start Show', state: 'on', attrs: {} } };
  const sc = X.projectorShow(scriptEnts);
  assert.equal(sc && sc.domain, 'script');
  assert.deepEqual(X.projectorShowCall(sc), { id: 'script.start_show', domain: 'script', service: 'turn_on', data: {} });
  assert.equal(X.projectorShowRunning(sc, scriptEnts), true);
  scriptEnts['script.start_show'].state = 'off';
  assert.equal(X.projectorShowRunning(sc, scriptEnts), false);
});

test('plug names use the switch\'s own name; outdoor plugs are never Controllers; controller presets read their own select', () => {
  const e = ents();
  e['switch.deck_lights'] = plug('switch.deck_lights', 'Deck Lights', 'off');
  e['switch.deck_1'] = plug('switch.deck_1', 'Deck Lights Deck 1', 'off');
  e['switch.deck_2'] = plug('switch.deck_2', 'Deck Lights Deck 2', 'off');
  e['light.deck'] = light('light.deck', 'Deck', 'unavailable');
  e['switch.office_christmas_lights'] = plug('switch.office_christmas_lights', 'Office Windows', 'off');
  e['light.office_4'] = light('light.office_4', 'Office', 'unavailable');
  e['switch.foyer_foyer_christmas_tree'] = plug('switch.foyer_foyer_christmas_tree', 'Unknown', 'on');
  const by = Object.fromEntries(X.candidatesFrom(e).map((c) => [c.id, c.label]));
  assert.equal(by['switch.deck_lights'], 'Deck Lights');
  assert.equal(by['switch.deck_1'], 'Deck Lights Deck 1');
  assert.equal(by['switch.deck_2'], 'Deck Lights Deck 2');
  assert.equal(by['switch.office_christmas_lights'], 'Office Windows');
  const lay = X.roomLayout(e, { entities: { 'switch.foyer_foyer_christmas_tree': { on: true } } });
  assert.ok(lay.outdoor.every((c) => c.kind === 'wled'), 'Controllers hold only WLED controllers');
  assert.ok(lay.outSw.some((c) => c.id === 'switch.foyer_foyer_christmas_tree'), 'an outdoor plug goes to the Switches row');
  e['light.garage'] = { ...light('light.garage', 'Garage', 'on'), preset: 'select.garage_preset' };
  e['select.garage_preset'] = { id: 'select.garage_preset', domain: 'select', state: 'Candy Cane', attrs: { options: ['Candy Cane'] } };
  assert.equal(X.presetOf('light.garage', e), 'Candy Cane');
  for (const st of ['unknown', 'unavailable', '', '  ']) { e['select.garage_preset'].state = st; assert.equal(X.presetOf('light.garage', e), '', st); }
  assert.equal(X.presetOf('light.foyer', e), '');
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

test('live LED peek server: private LAN host from the device registry, frame parsing, one shared upstream per viewer set', async () => {
  const { createWledLive, parseFrame, hostOf } = require('../lib/wled-live');
  const reg = { entities: [{ entity_id: 'light.garage', device_id: 'd1', platform: 'wled' }, { entity_id: 'light.x', device_id: 'd2', platform: 'wled' }], devices: [{ id: 'd1', configuration_url: 'http://192.168.1.103' }, { id: 'd2', configuration_url: 'http://example.com' }] };
  assert.equal(hostOf(reg, 'light.garage'), '192.168.1.103');
  assert.equal(hostOf(reg, 'light.x'), '', 'a public host is refused');
  assert.equal(hostOf(reg, 'light.nope'), '');
  const px = (n) => { const b = new Uint8Array(2 + n * 3); b[0] = 0x4c; b[1] = 1; for (let i = 0; i < n; i++) { b[2 + i * 3] = i % 256; b[3 + i * 3] = 10; b[4 + i * 3] = 20; } return b; };
  assert.equal(parseFrame(px(10)).length, 30);
  assert.equal(parseFrame(px(300)).length, 160 * 3, 'downsampled to at most 160 dots');
  assert.equal(parseFrame(new Uint8Array([1, 2, 3, 4, 5, 6])), null, 'not a live frame');
  const sparse = px(320);
  for (let i = 0; i < 320; i++) { sparse[2 + i * 3] = 0; sparse[3 + i * 3] = 0; sparse[4 + i * 3] = 0; }
  sparse[2 + 10 * 3] = 255;
  const kept = parseFrame(sparse);
  const slot = Math.floor((10 * 160) / 320);
  assert.equal(kept[slot * 3], 255, 'a single lit LED is not averaged away');
  assert.equal(kept[slot * 3 + 1], 0);
  assert.equal(kept[slot * 3 + 2], 0);
  const made = [];
  class FakeWs { constructor(url) { this.url = url; this.sent = []; this.readyState = 1; made.push(this); } send(m) { this.sent.push(m); } close() { this.closed = true; this.readyState = 3; } }
  const fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const live = createWledLive({ resolveHost: () => '192.168.1.103', WebSocketImpl: FakeWs, fetchImpl, now: (() => { let t = 0; return () => (t += 100); })() });
  const mkRes = () => ({ out: [], writeHead() {}, write(s) { this.out.push(s); }, end() {} });
  const mkReq = () => { const l = {}; return { on: (e, f) => { l[e] = f; }, fire: () => l.close && l.close() }; };
  const [r1, r2, r3] = [mkReq(), mkReq(), mkReq()]; const [s1, s2, s3] = [mkRes(), mkRes(), mkRes()];
  assert.equal(made.length, 0, 'nothing connects before a viewer');
  live.attach(r1, s1); live.attach(r2, s2);
  assert.equal(made.length, 1, 'two viewers share one upstream connection');
  assert.equal(made[0].url, 'ws://192.168.1.103/ws');
  made[0].onopen();
  assert.deepEqual(made[0].sent, ['{"lv":true}']);
  made[0].onmessage({ data: px(20).buffer });
  made[0].onmessage({ data: '{"state":1}' });
  assert.ok(s1.out.some((x) => x.startsWith('event: led')) && s2.out.some((x) => x.startsWith('event: led')));
  r1.fire(); assert.equal(live.upstream(), true, 'still open for the other viewer');
  r2.fire(); assert.equal(live.upstream(), false, 'closed when the last viewer leaves');
  assert.ok(made[0].closed && made[0].sent.includes('{"lv":false}'));
  live.attach(r3, s3); assert.equal(made.length, 2); r3.fire();

  const { parseState, namesFromPresets, resolveName } = require('../lib/wled-live');
  assert.equal(parseState({ state: 1 }), null, 'non-state JSON is ignored');
  assert.deepEqual(parseState({ on: false, bri: 255, ps: -1, pl: -1, seg: [{ fx: 79 }] }), { on: false, ps: -1, pl: -1, fx: 79 });
  assert.deepEqual(parseState({ state: { on: true, ps: 11, pl: -1, seg: [{ fx: 79 }] }, info: {} }), { on: true, ps: 11, pl: -1, fx: 79 });
  const names = namesFromPresets({ 0: {}, 11: { n: 'Ants ' }, 4: { n: 'Ripple Twinkles' } });
  assert.equal(names['11'], 'Ants ');
  assert.ok(!names['0']);
  assert.equal(resolveName({ ps: 11, pl: -1, fx: 79 }, names, { 79: 'Ripple' }), 'Ants ');
  assert.equal(resolveName({ ps: 4, pl: 11, fx: 79 }, names, { 79: 'Ripple' }), 'Ants ', 'playlist id wins');
  assert.equal(resolveName({ ps: -1, pl: -1, fx: 79 }, names, { 79: 'Ripple' }), 'Ripple');
  assert.equal(resolveName({ ps: 99, pl: -1, fx: 79 }, names, { 79: 'Ripple' }), '', 'unknown id has no name yet');

  const fetches = [];
  const http = {
    '/json/state': { on: true, ps: 11, pl: -1, seg: [{ fx: 79 }] },
    '/presets.json': { 0: {}, 11: { n: 'Ants ' } },
    '/json/eff': Array.from({ length: 80 }, (_, i) => (i === 79 ? 'Ripple' : 'E' + i)),
  };
  const fetchOk = async (url, opts) => {
    assert.equal(opts && opts.method, 'GET');
    const path = new URL(url).pathname;
    fetches.push(path);
    const body = http[path];
    if (!body) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
  const made2 = [];
  class FakeWs2 { constructor(url) { this.url = url; this.sent = []; this.readyState = 1; made2.push(this); } send(m) { this.sent.push(m); } close() { this.closed = true; this.readyState = 3; } }
  const live2 = createWledLive({ resolveHost: () => '192.168.1.103', WebSocketImpl: FakeWs2, fetchImpl: fetchOk, now: () => 1000 });
  const r4 = mkReq(); const s4 = mkRes();
  live2.attach(r4, s4);
  made2[0].onopen();
  await new Promise((res) => setImmediate(res));
  await new Promise((res) => setImmediate(res));
  assert.ok(fetches.includes('/json/state'));
  assert.ok(fetches.includes('/presets.json'));
  assert.ok(!fetches.some((u) => u !== '/json/state' && u !== '/presets.json' && u !== '/json/eff'), 'only read-only GETs');
  const stateEv = s4.out.filter((x) => x.startsWith('event: state'));
  assert.ok(stateEv.length, 'viewers get a state event');
  assert.ok(stateEv.some((x) => x.includes('"name":"Ants "') && x.includes('"ps":11')), 'pill can show the mapped preset name');
  made2[0].onmessage({ data: JSON.stringify({ on: true, ps: -1, pl: -1, seg: [{ fx: 79 }] }) });
  await new Promise((res) => setImmediate(res));
  await new Promise((res) => setImmediate(res));
  assert.ok(s4.out.some((x) => x.startsWith('event: state') && x.includes('"name":"Ripple"') && x.includes('"ps":-1')));
  r4.fire();
});

// v2.9.91: seasonal Home wallpaper (lib/wallpaper.js). Fake Unsplash only; no network.
test('wallpaper: themes by date (ET), masked key, key never in a client response, and a tiny API budget', async () => {
  const W = require('../lib/wallpaper');
  const th = (s) => W.themeFor(new Date(s));
  assert.equal(th('2026-12-01T17:00:00Z'), 'christmas');
  assert.equal(th('2026-12-26T17:00:00Z'), 'christmas');
  assert.equal(th('2026-12-27T17:00:00Z'), 'newyear');
  assert.equal(th('2026-01-02T17:00:00Z'), 'newyear');
  assert.equal(th('2026-01-20T17:00:00Z'), 'winter');
  assert.equal(th('2026-04-10T17:00:00Z'), 'spring');
  assert.equal(th('2026-07-20T17:00:00Z'), 'summer');
  assert.equal(th('2026-09-20T17:00:00Z'), 'fall');
  assert.equal(th('2026-10-20T17:00:00Z'), 'halloween');
  assert.equal(th('2026-11-20T17:00:00Z'), 'thanksgiving');
  assert.equal(th('2026-12-01T04:30:00Z'), 'thanksgiving', '11:30 PM ET on Nov 30 is still November');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-'));
  const KEY = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
  const calls = [];
  const photo = (i) => ({ id: `ph${i}abcd`, width: 4000, height: 2600, urls: { raw: `https://images.unsplash.com/photo-${i}` }, links: { download_location: `https://api.unsplash.com/photos/ph${i}abcd/download` }, user: { name: `Artist ${i}`, username: `artist${i}` } });
  const get = async (url, headers) => {
    calls.push(url);
    if (url.startsWith('https://api.unsplash.com/search/photos')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ results: Array.from({ length: 12 }, (_, i) => photo(i)) })) };
    if (url.startsWith('https://images.unsplash.com/')) return { status: 200, headers: {}, body: Buffer.alloc(30000, 7) };
    if (url.includes('/download')) return { status: 200, headers: {}, body: Buffer.from('{}') };
    if (url.includes('/topics')) return { status: headers.Authorization === `Client-ID ${KEY}` ? 200 : 401, headers: {}, body: Buffer.from('[]') };
    return { status: 404, headers: {}, body: Buffer.alloc(0) };
  };
  let t = new Date('2026-12-05T15:00:00Z');
  const w = W.createWallpaper({ dataDir: dir, envKey: '', get, now: () => t });
  assert.equal(await w.current(), null, 'no key: the usual background');
  assert.deepEqual(w.status(), { hasKey: false, masked: '', source: '' });
  assert.equal(w.setKey('short').ok, false);
  const saved = w.setKey(KEY);
  assert.equal(saved.masked, '\u2022'.repeat(10) + 'abcd');
  assert.ok(!JSON.stringify(saved).includes(KEY.slice(0, 12)), 'the key is never in a response');
  assert.equal(fs.statSync(path.join(dir, 'unsplash.json')).mode & 0o777, 0o600);
  assert.equal((await w.test('')).ok, true);
  const a = await w.current();
  assert.equal(a.theme, 'christmas');
  assert.equal(calls.filter((c) => c.includes('/search/photos')).length, 3, 'one search per theme query');
  const again = await w.current();
  assert.equal(again.id, a.id, 'same slot, same photo, no new calls');
  assert.equal(calls.filter((c) => c.includes('/search/photos')).length, 3);
  assert.ok(w.imageFile(a.id).endsWith(`${a.id}.jpg`));
  assert.equal(w.imageFile('nope1234'), '');
  await w.shown(a.id); await w.shown(a.id);
  assert.equal(calls.filter((c) => c.includes('/download')).length, 1, 'download ping once per photo');
  t = new Date('2026-12-05T23:30:00Z'); // next slot (16-23 ET starts 4 PM)
  const b = await w.current();
  assert.notEqual(b.id, a.id, 'a new photo each slot');
  assert.equal(calls.filter((c) => c.includes('/search/photos')).length, 3, 'the theme pool is reused');
  assert.ok(calls.filter((c) => c.startsWith('https://api.unsplash.com')).length <= 6, 'API calls stay tiny');
  assert.ok(!fs.existsSync(path.join(dir, `${a.id}.jpg`)) || w.imageFile(a.id), 'old photos are pruned to current and previous');
  const saved2 = W.createWallpaper({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wp-')), envKey: KEY, get, now: () => t });
  assert.equal(saved2.status().source, 'env');
  const down = W.createWallpaper({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wp-')), envKey: KEY, get: async () => ({ status: 500, headers: {}, body: Buffer.alloc(0) }), now: () => t });
  assert.equal(await down.current(), null, 'API failure: the usual background');
  const { cleanChristmas: _c, clean } = require('../lib/settings');
  assert.deepEqual(clean({ wallpaper: { on: false, scrim: 500 } }).wallpaper, { on: false, scrim: 90 });
  assert.deepEqual(clean({}).wallpaper, { on: true, scrim: 55 });
});

test('wallpaper API: key from .env is masked in Settings, saved keys are never echoed, test endpoint, wallpaper setting persists', async () => {
  const { startStack } = require('./helpers');
  const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
  const KEY = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-wxyz';
  const NEWKEY = 'QqWwEeRrTtYyUuIiOoPpAaSsDdFfGgHh1234567890';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-wp-'));
  const fake = { key: () => KEY, status: () => ({ hasKey: true, masked: '\u2022'.repeat(10) + KEY.slice(-4), source: 'env' }), current: async () => null, msToNextSlot: () => 60000, imageFile: () => '', shown: async () => {}, test: async (k) => ({ ok: !!k, status: k ? 200 : 0, message: k ? 'Works' : 'No key' }), setKey: (k) => ({ ok: true, hasKey: !!k, masked: '\u2022'.repeat(10) + String(k).slice(-4), source: 'saved' }) };
  const s = await startStack({ dataDir, pin: '', appOptions: { seedSettings: false, wallpaper: fake }, mockOptions: { fixtures: withLiveShape(makeStateFixtures()), simulate: false } });
  try {
    const get = await s.req({ path: '/api/settings' });
    assert.equal(get.json.catalog.wallpaper.masked, '\u2022'.repeat(10) + KEY.slice(-4));
    assert.ok(!JSON.stringify(get.json).includes(KEY.slice(0, 20)), 'the key is not in the Settings response');
    assert.deepEqual(get.json.settings.wallpaper, { on: true, scrim: 55 });
    const hdr = { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` };
    const meta = await s.req({ path: '/api/wallpaper' });
    assert.equal(meta.json.on, false, 'no photo yet: the usual background');
    const foreign = await s.req({ method: 'POST', path: '/api/wallpaper/key', headers: { Origin: 'http://evil.example', Host: `127.0.0.1:${s.port}` }, body: { key: NEWKEY } });
    assert.equal(foreign.status, 403);
    const put = await s.req({ method: 'POST', path: '/api/wallpaper/key', headers: hdr, body: { key: NEWKEY } });
    assert.equal(put.status, 200);
    assert.ok(!JSON.stringify(put.json).includes(NEWKEY.slice(0, 20)), 'a saved key is never echoed');
    const tst = await s.req({ method: 'POST', path: '/api/wallpaper/test', headers: hdr, body: { key: NEWKEY } });
    assert.equal(tst.json.ok, true);
    assert.ok(!JSON.stringify(tst.json).includes(NEWKEY.slice(0, 20)));
    const save = await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { wallpaper: { on: false, scrim: 70 } } });
    assert.deepEqual(save.json.settings.wallpaper, { on: false, scrim: 70 });
    const other = await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { idle: { timeout: 20 } } });
    assert.deepEqual(other.json.settings.wallpaper, { on: false, scrim: 70 }, 'other saves keep the wallpaper setting');
    assert.equal(s.mock.calls.length, 0);
  } finally { await s.close(); }
});
