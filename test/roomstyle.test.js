'use strict';
// Room picker look: a fixed icon and accent for known rooms, a mapped Home Assistant
// area.icon or a generic door for a new area, a lights-on count from live plate state,
// and a column count that still fits on the 1280×800 panel.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let S;
before(async () => {
  S = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'roomstyle.js')).href);
});

test('known rooms keep their icon and accent, including a name-only match and an alias', () => {
  assert.deepEqual(S.roomStyle({ key: 'kitchen' }), { icon: 'oven', accent: '#E07A3D' });
  assert.deepEqual(S.roomStyle({ key: 'family_room' }), { icon: 'sofa', accent: '#E8A044' });
  assert.deepEqual(S.roomStyle({ name: 'Dining Room' }), { icon: 'dining', accent: '#C45C5C' });
  assert.deepEqual(S.roomStyle({ area: 'Living Room' }), { icon: 'tv', accent: '#4A8FBF' });
  assert.deepEqual(S.roomStyle({ key: 'study' }), { icon: 'desk', accent: '#3D6B8A' });
  assert.equal(S.roomStyle({ key: 'foyer' }).icon, 'door');
  assert.ok(S.ICONS.oven && S.ICONS.sofa && S.ICONS.tv);
});

test('a known room keeps its look even when Home Assistant sends a different area.icon', () => {
  const st = S.roomStyle({ key: 'kitchen', areaIcon: 'mdi:sofa' });
  assert.equal(st.icon, 'oven');
  assert.equal(st.accent, '#E07A3D');
});

test('an unknown room uses a mapped area.icon, or a door and muted steel', () => {
  const mapped = S.roomStyle({ key: 'sunroom', name: 'Sunroom', areaIcon: 'mdi:sofa' });
  assert.equal(mapped.icon, 'sofa');
  assert.equal(mapped.accent, S.FALLBACK.accent);
  const generic = S.roomStyle({ key: 'craft_room', name: 'Craft Room' });
  assert.deepEqual(generic, S.FALLBACK);
  assert.equal(generic.icon, 'door');
  assert.equal(generic.accent, '#7A8494');
  assert.equal(S.iconSvg('nope'), S.ICONS.door);
});

test('lightsOn counts shown plate lights that are on, and skips fans, switches and unavailable', () => {
  const room = {
    switches: [
      { entity: 'light.island' },
      { entity: 'light.table' },
      { entity: 'fan.ceiling' },
      { entity: 'switch.outlet' },
      { entity: 'light.hidden_not_on_plate' },
    ],
  };
  const ents = {
    'light.island': { state: 'on' },
    'light.table': { state: 'unavailable' },
    'fan.ceiling': { state: 'on' },
    'switch.outlet': { state: 'on' },
  };
  assert.equal(S.lightsOn(room, ents), 1);
  ents['light.table'] = { state: 'on' };
  assert.equal(S.lightsOn(room, ents), 2);
  assert.equal(S.lightsOn({ switches: [] }, ents), 0);
  assert.equal(S.lightsOn({}, ents), 0);
});

test('colsFor grows from one to four columns so nine or eleven rooms fit the panel', () => {
  assert.equal(S.colsFor(1), 1);
  assert.equal(S.colsFor(2), 2);
  assert.equal(S.colsFor(4), 2);
  assert.equal(S.colsFor(5), 3);
  assert.equal(S.colsFor(9), 3);
  assert.equal(S.colsFor(10), 4);
  assert.equal(S.colsFor(11), 4);
  assert.equal(S.colsFor(16), 4);
  assert.equal(S.rowsFor(9), 3);
  assert.equal(S.rowsFor(11), 3);
  assert.equal(S.rowsFor(16), 4);
});
