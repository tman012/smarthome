'use strict';
// v2.9.250: a light's places on the room photo last only while the light is in the room. The Living Room's WLED strip
// (light.living_room_main) was taken out of Main but kept its place on the chandelier, so the photo stayed lit with the chandelier off,
// and Settings (which lists only the room's own lights) gave no way to see or remove it.
const test = require('node:test');
const assert = require('node:assert');
const { cleanRoomConfig } = require('../lib/settings');

test('a place on the photo for a light no longer in the room is dropped; Main lights and own rows keep theirs', () => {
  const out = cleanRoomConfig({
    living_room: {
      main: { lights: ['light.living_room_chandelier'] },
      items: [{ id: 'fan.living_room_fan' }],
      spots: [
        { id: 'light.living_room_main', x: 0.40, y: 0.26 },
        { id: 'light.living_room_chandelier', x: 0.39, y: 0.26, r: 0.3 },
        { id: 'fan.living_room_fan', x: 0.5, y: 0.1 },
      ],
    },
    office: { main: { lights: [] }, items: [], spots: [{ id: 'light.gone', x: 0.1, y: 0.1 }] },
  });
  assert.deepEqual(out.living_room.spots.map((s) => s.id), ['light.living_room_chandelier', 'fan.living_room_fan']);
  assert.ok(!('spots' in out.office), 'none left: no spots key');
});

test('the tablet ignores a leftover place too (rooms.js), so an old saved file behaves the same before it is saved again', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'rooms.js'), 'utf8');
  assert.match(src, /spots: saved\.spots\.filter\(\(x\) => x && x\.id && inRoom\(saved, x\.id\)\)/);
});
