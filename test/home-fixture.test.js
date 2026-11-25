'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startStack, sse, waitFor } = require('./helpers');
const { makeStateFixtures, FIXTURE } = require('../lib/state-fixture');
const { buildModel } = require('../lib/model');

const lan = { Host: '192.168.1.62:5091' };
const KITCHEN = [
  'light.kitchen_island_lights', 'light.kitchen_table_light', 'fan.kitchen_table', 'climate.main_floor',
  'switch.kitchen_table_panel_sound', 'switch.kitchen_show_do_not_disturb', 'media_player.kitchen_kitchen_echo_show_10',
];
const CAMERAS = ['camera.emmas_room_camera', 'camera.mikey_cam'];
const snapshot = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

let s;
before(async () => { s = await startStack({ mockOptions: { fixtures: makeStateFixtures() } }); });
after(async () => { await s.close(); });

test('the home fixture rebuilds into the same entity views as the saved snapshot', () => {
  const built = buildModel(makeStateFixtures());
  assert.equal(Object.keys(built.entities).length, Object.keys(snapshot.entities).length);
  for (const [id, want] of Object.entries(snapshot.entities)) {
    const got = JSON.parse(JSON.stringify(built.entities[id]));
    if (want.attrs && want.attrs.art) { assert.ok(got.attrs.art.startsWith(`/api/media/${id}?v=`), id); delete got.attrs.art; delete want.attrs.art; }
    if (got.attrs && got.attrs.caps && 'play' in (want.attrs.caps || {}) === false && want.attrs.caps && 'pause' in want.attrs.caps) { delete got.attrs.caps.pauseBit; delete got.attrs.caps.playBit; }
    assert.deepEqual(got, want, id);
  }
});

test('the fixture carries no account names, LAN addresses or secrets', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  for (const bad of [/@gmail\.com/i, /tbosley/i, /\b192\.168\./, /\b10\.\d+\.\d+\.\d+\b/, /(?!00:00:00:00:00:00)\b([0-9a-f]{2}:){5}[0-9a-f]{2}\b/i, /Bearer /i, /eyJ[A-Za-z0-9_-]{20,}/, /access_token/i]) {
    assert.ok(!bad.test(text), String(bad));
  }
});

test('the server exposes every Home screen entity, with the values the design shows', async () => {
  const st = await s.req({ path: '/api/state', headers: lan });
  assert.equal(st.status, 200);
  const e = st.json.entities;
  for (const id of [...KITCHEN, ...CAMERAS, 'weather.forecast_home', 'sun.sun']) assert.ok(e[id], id);
  assert.equal(e['light.kitchen_island_lights'].attrs.brightness, 255);
  assert.equal(e['light.kitchen_table_light'].attrs.brightness, 102);
  assert.equal(e['climate.main_floor'].attrs.temperature, 67);
  assert.equal(e['climate.main_floor'].state, 'heat');
  assert.equal(e['weather.forecast_home'].attrs.temperature, 60);
  assert.equal(e['weather.forecast_home'].state, 'partlycloudy');
});

test('kitchen toggles go through the allowlist and come back as live pushes', async () => {
  const stream = sse(s.port, {
    headers: lan,
    until: (ev) => ['light.kitchen_island_lights', 'fan.kitchen_table', 'climate.main_floor', 'switch.kitchen_table_panel_sound']
      .every((id) => ev.some((x) => x.event === 'state' && x.data.id === id)),
  });
  await waitFor(() => s.app.server.listening);
  await new Promise((r) => setTimeout(r, 150));
  const calls = [
    { domain: 'light', service: 'turn_off', entity_id: 'light.kitchen_island_lights' },
    { domain: 'fan', service: 'turn_on', entity_id: 'fan.kitchen_table' },
    { domain: 'climate', service: 'set_hvac_mode', entity_id: 'climate.main_floor', data: { hvac_mode: 'off' } },
    { domain: 'switch', service: 'turn_on', entity_id: 'switch.kitchen_table_panel_sound' },
  ];
  for (const body of calls) assert.equal((await s.req({ method: 'POST', path: '/api/service', headers: lan, body })).status, 200, body.entity_id);
  const r = await stream;
  const last = (id) => r.events.filter((x) => x.event === 'state' && x.data.id === id).at(-1).data;
  assert.equal(last('light.kitchen_island_lights').state, 'off');
  assert.equal(last('fan.kitchen_table').state, 'on');
  assert.equal(last('climate.main_floor').state, 'off');
  assert.equal(last('switch.kitchen_table_panel_sound').state, 'on');
  assert.deepEqual(s.mock.calls.map((c) => `${c.domain}.${c.service}`), ['light.turn_off', 'fan.turn_on', 'climate.set_hvac_mode', 'switch.turn_on']);
});

test('both cameras match the live Nest shape: WebRTC only, and the generic placeholder is never served as a still', async () => {
  const st = await s.req({ path: '/api/state', headers: lan });
  for (const id of CAMERAS) {
    const v = st.json.entities[id];
    assert.equal(v.attrs.brand, 'Google Nest');
    assert.equal(v.attrs.model, 'Camera');
    assert.equal(v.attrs.features, 2);
    assert.equal(v.attrs.fst, undefined);
    const info = await s.req({ path: `/api/camera/${id}/info`, headers: lan });
    assert.deepEqual(info.json.modes, ['webrtc'], id);
    assert.equal(info.json.placeholder, true);
    const still = await s.req({ path: `/api/camera/${id}`, headers: lan });
    assert.equal(still.status, 404, id);
    assert.ok(!/image\//.test(still.headers['content-type'] || ''));
  }
  assert.equal((await s.req({ path: '/api/camera/light.kitchen_island_lights', headers: lan })).status, 404);
  assert.equal((await s.req({ path: '/api/camera/camera.nope', headers: lan })).status, 404);
});

test('nothing in the design scenes exists in HA and nothing creates them', () => {
  for (const name of ['arrive_home', 'wake_up', 'leave_home']) {
    assert.ok(!snapshot.entities[`scene.${name}`], name);
  }
  const src = ['app.js', 'home.js', 'sidebar.js', 'actions.js', 'layout.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8')).join('\n');
  assert.ok(!/['"](create|apply|reload|delete)['"]|scene\.create|createscene/i.test(src), 'the client never creates or edits a scene, script or entity');
  assert.ok(!/'scene'/.test(src), 'v2.9.7: Leave Home is gone, so the client turns on no scene at all');
});
