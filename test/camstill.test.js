'use strict';
// v2.9.85: the Home hub Cameras tile picks the first real still in Settings order.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let C;
before(async () => { C = await import(pub('camstill.js')); });

const jpeg = () => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new ArrayBuffer(0) });
const png = () => ({ ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => new ArrayBuffer(0) });
const miss = () => ({ ok: false, status: 404, headers: { get: () => 'application/json' }, arrayBuffer: async () => new ArrayBuffer(37) });

test('the Home hub Cameras tile skips cameras without a still and uses the first JPEG or PNG, trying at most a few once', async () => {
  const order = ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent', 'camera.driveway_fluent'];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(decodeURIComponent(url.replace(/^.*\/api\/camera\//, '')));
    if (url.endsWith('camera.front_door_fluent') || url.endsWith('camera.driveway_fluent')) return jpeg();
    return miss();
  };
  const hit = await C.firstCameraStill(order, fetchImpl);
  assert.equal(hit.id, 'camera.front_door_fluent');
  assert.deepEqual(hit.tried, ['camera.emmas_room_camera', 'camera.mikey_cam', 'camera.front_door_fluent']);
  assert.deepEqual(calls, hit.tried, 'stops at the first success and does not fetch later cameras');

  const none = await C.firstCameraStill(order.slice(0, 2), fetchImpl);
  assert.equal(none.id, null);
  assert.deepEqual(none.tried, ['camera.emmas_room_camera', 'camera.mikey_cam']);

  const pngHit = await C.firstCameraStill(['camera.driveway_fluent'], async () => png());
  assert.equal(pngHit.id, 'camera.driveway_fluent');

  const many = Array.from({ length: 8 }, (_, i) => `camera.cam_${i}`);
  const cappedCalls = [];
  const capped = await C.firstCameraStill(many, async (url) => {
    cappedCalls.push(url);
    return miss();
  });
  assert.equal(capped.id, null);
  assert.equal(capped.tried.length, C.STILL_TRIES);
  assert.equal(cappedCalls.length, C.STILL_TRIES);
  assert.ok(C.STILL_TRIES <= 6);
});
