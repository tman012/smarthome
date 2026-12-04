'use strict';
// v2.9.172: the Leaving list (what it may hold, what turning each kind off means, which entities are skipped), a room's floor and its
// temperature reading. Pure helpers only; nothing here talks to Home Assistant.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { leavingPlan, LEAVING_SERVICES } = require('../lib/leaving');
const { cleanLeaving, cleanRoomConfig, clean, defaults } = require('../lib/settings');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);

test('Leaving defaults to an empty list; cleaning keeps only kinds that can be put away, once each, in order', () => {
  assert.deepEqual(defaults().leaving, { entities: [] });
  assert.deepEqual(clean({}).leaving, { entities: [] });
  assert.deepEqual(cleanLeaving({ entities: ['light.a', 'media_player.tv', 'light.a', 'sensor.temp', 'climate.main_floor', 'vacuum.v', 'BAD', 5, 'lock.front', 'cover.garage'] }).entities,
    ['light.a', 'media_player.tv', 'lock.front', 'cover.garage']);
  assert.deepEqual(cleanLeaving('x'), { entities: [] });
  assert.equal(cleanLeaving({ entities: Array.from({ length: 300 }, (_, i) => `light.l${i}`) }).entities.length, 100);
});

test('Leaving plan: the right service per kind, entities already away or unavailable are skipped, unknown ones never reached', () => {
  assert.deepEqual(LEAVING_SERVICES, { light: 'turn_off', switch: 'turn_off', fan: 'turn_off', input_boolean: 'turn_off', media_player: 'turn_off', remote: 'turn_off', cover: 'close_cover', lock: 'lock' });
  const ents = {
    'light.a': { state: 'on' }, 'light.b': { state: 'off' }, 'switch.s': { state: 'on' }, 'fan.f': { state: 'on' },
    'media_player.tv': { state: 'playing' }, 'media_player.idle': { state: 'standby' }, 'remote.r': { state: 'on' },
    'cover.g': { state: 'open' }, 'cover.shut': { state: 'closed' }, 'lock.d': { state: 'unlocked' }, 'light.gone': { state: 'unavailable' },
    'climate.t': { state: 'heat' },
  };
  const plan = leavingPlan(['light.a', 'light.b', 'switch.s', 'fan.f', 'media_player.tv', 'media_player.idle', 'remote.r', 'cover.g', 'cover.shut', 'lock.d', 'light.gone', 'climate.t', 'light.missing', 'light.a'], ents);
  assert.deepEqual(plan.map((p) => `${p.domain}.${p.service} ${p.id}`), [
    'light.turn_off light.a', 'switch.turn_off switch.s', 'fan.turn_off fan.f', 'media_player.turn_off media_player.tv', 'remote.turn_off remote.r',
    'cover.close_cover cover.g', 'lock.lock lock.d',
  ]);
  assert.deepEqual(leavingPlan([], ents), []);
});

test('a room keeps its floor only when it is one of the three', () => {
  const c = cleanRoomConfig({ a: { main: { lights: [] }, items: [], floor: 'upstairs' }, b: { main: { lights: [] }, items: [], floor: 'attic' }, c: { main: { lights: [] }, items: [] } });
  assert.equal(c.a.floor, 'upstairs');
  assert.ok(!('floor' in c.b) && !('floor' in c.c));
});

test('floorTemp reads the floor thermostat or sensor; None, unknown and unavailable show nothing', async () => {
  const { floorTemp, FLOORS } = await load('room-rows.js');
  assert.deepEqual(FLOORS.map((f) => [f.key, f.label, f.entity]), [['main', 'Main Floor', 'climate.main_floor'], ['upstairs', 'Upstairs', 'climate.upstairs'], ['basement', 'Basement', 'sensor.basement_sensor_temperature']]);
  const ents = {
    'climate.main_floor': { domain: 'climate', state: 'heat', attrs: { current_temperature: 68.6, temperature: 70 } },
    'climate.upstairs': { domain: 'climate', state: 'heat', attrs: {} },
    'sensor.basement_sensor_temperature': { domain: 'sensor', state: 'unknown', attrs: {} },
  };
  assert.deepEqual(floorTemp('main', ents), { label: 'Main Floor', text: '69' });
  assert.equal(floorTemp('upstairs', ents), null, 'a thermostat with no reading');
  assert.equal(floorTemp('basement', ents), null, 'unknown');
  assert.equal(floorTemp('', ents), null, 'None');
  assert.equal(floorTemp('main', {}), null);
  assert.deepEqual(floorTemp('basement', { ...ents, 'sensor.basement_sensor_temperature': { domain: 'sensor', state: '64.4', attrs: {} } }), { label: 'Basement', text: '64' });
  assert.equal(floorTemp('basement', { ...ents, 'sensor.basement_sensor_temperature': { domain: 'sensor', state: 'unavailable', attrs: {} } }), null);
});

test('a light with its own row in Devices is dropped from Main, in the saved config and in the room the panel shows', async () => {
  const c = cleanRoomConfig({ k: { main: { lights: ['light.a', 'light.b', 'switch.s'] }, items: [{ id: 'light.b', name: 'Table' }, { id: 'fan.f' }] } });
  assert.deepEqual(c.k.main.lights, ['light.a', 'switch.s']);
  assert.deepEqual(c.k.items.map((x) => x.id), ['light.b', 'fan.f']);
  const R = await load('rooms.js');
  const groups = [{ kind: 'area', key: 'area:kitchen', name: 'Kitchen', ids: ['light.a', 'light.b'], hiddenIds: [] }];
  const entities = { 'light.a': { id: 'light.a', domain: 'light', state: 'on', name: 'A', attrs: {} }, 'light.b': { id: 'light.b', domain: 'light', state: 'on', name: 'B', attrs: {} } };
  const settings = { rooms: { seeded: true, v3: true, order: [], hidden: [], entities: {}, names: {}, config: { kitchen: { main: { label: '', lights: ['light.a', 'light.b'] }, items: [{ id: 'light.b' }] } } } };
  const room = R.roomChoices({ groups, entities, rooms: {}, settings }).find((r) => r.key === 'kitchen');
  assert.deepEqual(room.whole.members, ['light.a']);
  assert.deepEqual(room.config.items, [{ id: 'light.b' }]);
});

const { hashLeavingCode, verifyLeavingCode, validStored, publicLeaving } = require('../lib/leaving');
const { publicSettings, createSettings } = require('../lib/settings');

test('a 4-digit Leaving code is hashed; only the right code verifies; public settings never include the code or the hash', () => {
  assert.equal(hashLeavingCode('12'), null);
  assert.equal(hashLeavingCode('25800'), null);
  assert.equal(hashLeavingCode('25a0'), null);
  const h = hashLeavingCode('2580');
  assert.ok(validStored(h));
  assert.equal(verifyLeavingCode('2580', h), true);
  assert.equal(verifyLeavingCode('2581', h), false);
  assert.equal(verifyLeavingCode('258', h), false);
  assert.equal(verifyLeavingCode('', h), false);
  assert.equal(verifyLeavingCode('2580', {}), false);
  assert.equal(verifyLeavingCode('2580', null), false);
  const pub = publicLeaving({ entities: ['light.a'], ...h, code: '2580' });
  assert.deepEqual(pub, { entities: ['light.a'], codeSet: true });
  assert.ok(!('salt' in pub) && !('hash' in pub) && !('code' in pub));
  assert.deepEqual(publicLeaving({ entities: [] }), { entities: [], codeSet: false });
});

test('cleanLeaving keeps a hash loaded from disk, hashes a new code on save, and ignores a hash the client tries to send', () => {
  const h = hashLeavingCode('1234');
  const fromDisk = cleanLeaving({ entities: ['light.a'], salt: h.salt, hash: h.hash });
  assert.equal(fromDisk.salt, h.salt);
  assert.equal(fromDisk.hash, h.hash);
  const saved = cleanLeaving({ entities: ['light.a', 'fan.f'], code: '9876', _prev: fromDisk });
  assert.ok(verifyLeavingCode('9876', saved));
  assert.equal(verifyLeavingCode('1234', saved), false);
  assert.deepEqual(saved.entities, ['light.a', 'fan.f']);
  const kept = cleanLeaving({ entities: ['light.b'], codeSet: true, salt: 'aa'.repeat(16), hash: 'bb'.repeat(32), _prev: fromDisk });
  assert.equal(kept.salt, fromDisk.salt, 'a client-supplied hash is ignored');
  assert.equal(kept.hash, fromDisk.hash);
  assert.deepEqual(publicSettings({ leaving: kept }).leaving, { entities: ['light.b'], codeSet: true });
  const unset = cleanLeaving({ entities: ['light.a'] });
  assert.deepEqual(unset, { entities: ['light.a'] });
});

test('createSettings stores the hash on disk, never returns it from publicSettings, and a later save that omits leaving keeps the code', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-leave-code-'));
  const s = createSettings({ dataDir: dir, log: { log() {}, warn() {} } });
  s.save({ leaving: { entities: ['light.a'], code: '2580' } });
  const stored = s.get().leaving;
  assert.ok(validStored(stored));
  assert.deepEqual(stored.entities, ['light.a']);
  assert.ok(!('code' in stored));
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.ok(validStored(file.leaving));
  assert.ok(!('code' in file.leaving));
  const pub = publicSettings(s.get()).leaving;
  assert.deepEqual(pub, { entities: ['light.a'], codeSet: true });
  s.save({ idle: { timeout: 40 } });
  assert.equal(s.get().leaving.hash, stored.hash);
  assert.equal(s.get().idle.timeout, 40);
  const again = createSettings({ dataDir: dir, log: { log() {}, warn() {} } });
  assert.equal(verifyLeavingCode('2580', again.get().leaving), true);
  assert.equal(verifyLeavingCode('0000', again.get().leaving), false);
});
