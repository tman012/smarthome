'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createButtons, pressOf, bindingMatches, pickShow, pickSeason, resolveRoom } = require('../lib/buttons');

const BLUES = {
  id: 'blues',
  name: 'Blues',
  deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3',
  deviceIeee: 'a4:c1:38:91:9c:0d:44:e0',
  press: 'short',
  room: 'Living Room',
  show: "Blue's Clues & You!",
  action: 'shuffle_random_season',
  enabled: true,
};

const zha = (data) => ({ event_type: 'zha_event', data });

test('pressOf maps TS004F scene and dimmer short-press commands', () => {
  assert.equal(pressOf(zha({ command: 'remote_button_short_press' })), 'short');
  assert.equal(pressOf(zha({ command: 'short_press' })), 'short');
  assert.equal(pressOf(zha({ command: 'toggle' })), 'short');
  assert.equal(pressOf(zha({ command: 'on' })), 'short');
  assert.equal(pressOf(zha({ command: 'press_type', args: [0] })), 'short');
  assert.equal(pressOf(zha({ command: 'press_type', args: [{ press_type: 0 }] })), 'short');
  assert.equal(pressOf(zha({ command: 'press_type', params: { press_type: 0 } })), 'short');
  assert.equal(pressOf(zha({ command: 'press_type', args: [1] })), 'double');
  assert.equal(pressOf(zha({ command: 'press_type', args: [2] })), 'long');
  assert.equal(pressOf(zha({ command: 'remote_button_double_press' })), 'double');
  assert.equal(pressOf(zha({ command: 'off' })), 'double');
  assert.equal(pressOf(zha({ command: 'remote_button_long_press' })), 'long');
  assert.equal(pressOf(zha({ command: 'attribute_updated' })), null);
});

test('bindingMatches uses device id or IEEE and skips disabled bindings', () => {
  const ev = zha({ device_id: '58b3aa6c36f39b54baf9e9a4b9054ce3', device_ieee: 'a4:c1:38:91:9c:0d:44:e0', command: 'toggle' });
  assert.equal(bindingMatches(BLUES, ev), true);
  assert.equal(bindingMatches({ ...BLUES, deviceId: '', deviceIeee: 'A4:C1:38:91:9C:0D:44:E0' }, ev), true);
  assert.equal(bindingMatches({ ...BLUES, deviceId: 'deadbeefdeadbeefdeadbeefdeadbeef', deviceIeee: '' }, ev), false);
  assert.equal(bindingMatches({ ...BLUES, enabled: false }, ev), false);
});

test('pickShow prefers an exact title, then a unique prefix', () => {
  const results = [
    { kind: 'show', title: "Blue's Clues & You!", rk: '90531' },
    { kind: 'show', title: 'Bluey (2018)', rk: '91797' },
    { kind: 'show', title: 'Blue Planet II', rk: '24600' },
    { kind: 'movie', title: "Blue's Clues", rk: '1' },
  ];
  assert.equal(pickShow(results, "Blue's Clues & You!").rk, '90531');
  assert.equal(pickShow(results, "Blue's Clues").rk, '90531');
  assert.equal(pickShow(results, 'Bluey (2018)').rk, '91797');
  assert.equal(pickShow(results, 'Blue'), null);
});

test('pickSeason skips specials and empty seasons, and uses the injected random', () => {
  const seasons = [
    { n: 0, rk: '9', title: 'Specials', count: 2 },
    { n: 1, rk: '90556', title: 'Season 1', count: 17 },
    { n: 2, rk: '90532', title: 'Season 2', count: 21 },
    { n: 3, rk: '90655', title: 'Season 3', count: 0 },
  ];
  assert.equal(pickSeason(seasons, () => 0).rk, '90556');
  assert.equal(pickSeason(seasons, () => 0.99).rk, '90532');
  assert.equal(pickSeason([{ n: 0, rk: '1', count: 4 }]), null);
});

test('resolveRoom accepts a Luma room id or a unique name', async () => {
  const luma = {
    rooms: async () => ({ rooms: [
      { id: 'aaf2d7c2', name: 'Family Room' },
      { id: '7df22a7a', name: 'Living Room' },
    ] }),
  };
  assert.equal((await resolveRoom(luma, '7df22a7a')).room.name, 'Living Room');
  assert.equal((await resolveRoom(luma, 'Living Room')).room.id, '7df22a7a');
  assert.equal((await resolveRoom(luma, 'Kitchen')).error, 'Unknown room: Kitchen');
  assert.equal((await resolveRoom(luma, '')).error, 'No room configured');
});

function setup(overrides = {}) {
  const logs = [];
  const log = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push('WARN ' + a.join(' ')) };
  const shuffles = [];
  const luma = {
    rooms: async () => ({ rooms: [{ id: '7df22a7a', name: 'Living Room' }, { id: 'aaf2d7c2', name: 'Family Room' }] }),
    async shuffle(body) {
      shuffles.push(body);
      return { status: 200, j: { ok: true, room: 'Living Room' } };
    },
  };
  const plex = {
    search: async (q) => ({ results: [
      { kind: 'show', title: "Blue's Clues & You!", rk: '90531' },
      { kind: 'show', title: 'Bluey (2018)', rk: '91797' },
    ] }),
    show: async (rk) => rk === '90531' ? {
      title: "Blue's Clues & You!",
      rk: '90531',
      seasons: [
        { n: 1, rk: '90556', title: 'Season 1', count: 17 },
        { n: 2, rk: '90532', title: 'Season 2', count: 21 },
        { n: 3, rk: '90655', title: 'Season 3', count: 18 },
        { n: 4, rk: '90623', title: 'Season 4', count: 30 },
        { n: 5, rk: '90574', title: 'Season 5', count: 4 },
      ],
    } : null,
  };
  const settings = { get: () => ({ buttons: { dryRun: false, items: [{ ...BLUES }] } }) };
  const ha = new EventEmitter();
  ha.connected = false;
  ha.subscribe = async (msg, sub) => {
    ha._sub = { msg, ...sub };
    return 42;
  };
  ha.unsubscribe = async () => { ha._sub = null; };
  const buttons = createButtons({
    ha, settings, luma, plex, log, random: () => 0.5, debounceMs: 1500,
    ...overrides,
  });
  return { buttons, ha, luma, plex, settings, logs, shuffles };
}

test('a short press shuffles a random season on the configured room via luma.shuffle', async () => {
  const { buttons, shuffles, logs } = setup();
  await buttons.handleEvent(zha({
    device_id: BLUES.deviceId, device_ieee: BLUES.deviceIeee, command: 'remote_button_short_press',
  }));
  assert.deepEqual(shuffles, [{ rk: '90655', room: '7df22a7a' }]);
  assert.match(logs.join('\n'), /shuffle Blue's Clues & You! Season 3 \(rk 90655\) -> Living Room \(7df22a7a\)/);
});

test('dry-run logs the Luma call and never shuffles', async () => {
  const { buttons, shuffles, logs } = setup({ dryRun: true });
  const plan = await buttons.dryRun('blues');
  assert.equal(plan.ok, true);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.call, { rk: '90655', room: '7df22a7a' });
  assert.equal(shuffles.length, 0);
  assert.match(logs.join('\n'), /\[dry-run\]/);
});

test('duplicate zha events from one press are debounced to a single shuffle', async () => {
  const { buttons, shuffles } = setup({ debounceMs: 1500 });
  const evs = [
    zha({ device_id: BLUES.deviceId, command: 'toggle' }),
    zha({ device_id: BLUES.deviceId, command: 'press_type', args: [0] }),
    zha({ device_id: BLUES.deviceId, command: 'remote_button_short_press' }),
  ];
  await buttons.handleEvent(evs[0]);
  await buttons.handleEvent(evs[1]);
  await buttons.handleEvent(evs[2]);
  assert.equal(shuffles.length, 1);
});

test('a long press does not start playback', async () => {
  const { buttons, shuffles } = setup();
  await buttons.handleEvent(zha({ device_id: BLUES.deviceId, command: 'remote_button_long_press' }));
  await buttons.handleEvent(zha({ device_id: BLUES.deviceId, command: 'press_type', args: [2] }));
  assert.equal(shuffles.length, 0);
});

test('room and show come from settings, not from hardcoded playback logic', async () => {
  const { buttons, shuffles } = setup({
    settings: { get: () => ({ buttons: { items: [{ ...BLUES, room: 'aaf2d7c2', show: 'Bluey (2018)' }] } }) },
    plex: {
      search: async () => ({ results: [{ kind: 'show', title: 'Bluey (2018)', rk: '91797' }] }),
      show: async (rk) => ({ title: 'Bluey (2018)', rk, seasons: [{ n: 1, rk: '100', title: 'Season 1', count: 10 }] }),
    },
    random: () => 0,
  });
  await buttons.handleEvent(zha({ device_id: BLUES.deviceId, command: 'toggle' }));
  assert.deepEqual(shuffles, [{ rk: '100', room: 'aaf2d7c2' }]);
});

test('start subscribes to zha_event once Home Assistant is ready', async () => {
  const { buttons, ha, logs } = setup();
  buttons.start();
  assert.equal(buttons.status().subscribed, false);
  ha.connected = true;
  ha.emit('ready');
  await new Promise((r) => setImmediate(r));
  assert.equal(buttons.status().subscribed, true);
  assert.deepEqual(ha._sub.msg, { type: 'subscribe_events', event_type: 'zha_event' });
  assert.match(logs.join('\n'), /listening for zha_event \(1 binding\)/);
  await buttons.stop();
});

test('rapid presses while a shuffle is starting, and during the cooldown, produce one shuffle', async () => {
  let t = 1_000_000;
  let release;
  const started = new Promise((r) => { release = r; });
  const { buttons, shuffles, logs, luma } = setup({ now: () => t, debounceMs: 50 });
  luma.shuffle = async (body) => {
    shuffles.push(body);
    await started;
    return { status: 200, j: { ok: true, room: 'Living Room' } };
  };
  const ev = zha({ device_id: BLUES.deviceId, command: 'toggle' });
  const first = buttons.handleEvent(ev);
  const deadline = Date.now() + 1000;
  while (shuffles.length === 0 && Date.now() < deadline) await new Promise((r) => setImmediate(r));
  assert.equal(shuffles.length, 1);
  t += 100;
  await buttons.handleEvent(ev);
  await buttons.handleEvent(ev);
  assert.match(logs.join('\n'), /ignored, shuffle already starting/);
  release();
  await first;
  t += 100;
  await buttons.handleEvent(ev);
  t += 60_000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 1);
  assert.match(logs.join('\n'), /ignored, cooldown \d+s left/);
});

test('a press after the cooldown starts another shuffle', async () => {
  let t = 1_000_000;
  const { buttons, shuffles } = setup({ now: () => t, debounceMs: 50 });
  const ev = zha({ device_id: BLUES.deviceId, command: 'toggle' });
  await buttons.handleEvent(ev);
  t += 1_799_000; // the default cooldown is 30 minutes
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 1);
  t += 2000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 2);
});

test('a failed start allows a retry after a short cooldown', async () => {
  let t = 1_000_000;
  const { buttons, shuffles, logs, luma } = setup({ now: () => t, debounceMs: 50 });
  luma.shuffle = async (body) => {
    shuffles.push(body);
    return { status: 409, j: { ok: false, error: "nothing started" } };
  };
  const ev = zha({ device_id: BLUES.deviceId, command: 'toggle' });
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 1);
  t += 10_000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 1);
  assert.match(logs.join('\n'), /ignored, cooldown \d+s left/);
  t += 6000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 2);
});

test('cooldownSeconds on the button setting is used after a successful start', async () => {
  let t = 1_000_000;
  const { buttons, shuffles } = setup({
    now: () => t,
    debounceMs: 50,
    settings: { get: () => ({ buttons: { items: [{ ...BLUES, cooldownSeconds: 60 }] } }) },
  });
  const ev = zha({ device_id: BLUES.deviceId, command: 'toggle' });
  await buttons.handleEvent(ev);
  t += 59_000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 1);
  t += 2000;
  await buttons.handleEvent(ev);
  assert.equal(shuffles.length, 2);
});
