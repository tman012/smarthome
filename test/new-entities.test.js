'use strict';
// Entities that appear in Home Assistant after the server started: picked up without a restart, including the
// camera capability probe and the [cam] log line.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startStack, sse, waitFor } = require('./helpers');

const lan = { Host: '192.168.1.62:5091' };
const FRONT = 'camera.front_door_clear';
const DRIVE = 'camera.driveway_clear';

const cam = (id, name, state = 'idle') => ({ entity_id: id, state, attributes: { friendly_name: name, supported_features: 2, access_token: 'zzz', entity_picture: `/api/camera_proxy/${id}?token=zzz` } });
const reg = (id, extra = {}) => ({ entity_id: id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture', ...extra });
const camLines = (s, id) => s.logs.filter((l) => l.startsWith(`[cam] ${id} `));

test('a camera that appears through state_changed alone is served, probed and logged once', async () => {
  const s = await startStack();
  try {
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    assert.equal(camLines(s, FRONT).length, 0);
    assert.equal((await s.req({ path: `/api/camera/${FRONT}/info`, headers: lan })).status, 404);

    s.mock.setCamera(FRONT, { types: ['hls'], still: 'real' });
    const seen = sse(s.port, { headers: lan, until: (e) => e.filter((x) => x.event === 'snapshot').some((x) => x.data.entities[FRONT]) });
    await new Promise((r) => setTimeout(r, 100));
    s.mock.addEntity(cam(FRONT, 'Front Door Clear'));
    const out = await seen;
    const snap = out.events.filter((x) => x.event === 'snapshot').pop().data;
    assert.equal(snap.entities[FRONT].name, 'Front Door Clear');
    assert.ok(!JSON.stringify(snap).includes('zzz'));

    await waitFor(() => camLines(s, FRONT).length === 1);
    const line = camLines(s, FRONT)[0];
    assert.match(line, /state=idle/);
    assert.match(line, /supported_features=2 \(stream\)/);
    assert.match(line, /frontend_stream_type=absent/);
    assert.match(line, /capabilities=hls \(ha\)/);
    assert.match(line, /still=svg\+xml|still=image/);
    assert.match(line, /modes=hls,still/);
    assert.ok(!line.includes('zzz'));

    const info = await s.req({ path: `/api/camera/${FRONT}/info`, headers: lan });
    assert.equal(info.status, 200);
    assert.deepEqual(info.json.modes, ['hls', 'still']);
    assert.equal((await s.req({ path: `/api/camera/${FRONT}`, headers: lan })).status, 200);

    s.mock.setState(FRONT, { state: 'recording' });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(camLines(s, FRONT).length, 1, 'later state changes do not log again');
  } finally { await s.close(); }
});

test('entity_registry_updated (create) assigns the area of a camera that is already showing', async () => {
  const s = await startStack();
  try {
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    s.mock.setCamera(DRIVE, { types: ['hls', 'web_rtc'], still: 'real' });
    s.mock.addEntity(cam(DRIVE, 'Driveway Clear'));
    await waitFor(() => s.app.model.has(DRIVE));
    const group = () => s.app.model.built.groups.find((g) => g.ids.includes(DRIVE));
    assert.equal(group().key, 'domain:camera');
    await waitFor(() => camLines(s, DRIVE).length === 1);

    s.mock.addEntity(cam(DRIVE, 'Driveway Clear'), reg(DRIVE, { area_id: 'garage' }));
    await waitFor(() => group().key === 'area:garage');
    assert.match(camLines(s, DRIVE)[0], /capabilities=hls,web_rtc \(ha\)/);
    assert.match(camLines(s, DRIVE)[0], /modes=webrtc,hls,still/);
    assert.equal(camLines(s, DRIVE).length, 1, 'the registry update does not repeat the log line');
  } finally { await s.close(); }
});

test('a registry create for an entity that was disabled brings it in, and disabling it again removes it', async () => {
  const s = await startStack();
  try {
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    s.mock.setCamera(FRONT, { types: ['hls'], still: 'real' });
    s.mock.setRegistry({ entities: [...s.mock.fixtures.entities, reg(FRONT, { disabled_by: 'user' })] });
    s.mock.emitRegistry('entity_registry_updated', { action: 'create', entity_id: FRONT });
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(s.app.model.has(FRONT), false);

    s.mock.addEntity(cam(FRONT, 'Front Door Clear'), reg(FRONT));
    await waitFor(() => s.app.model.has(FRONT));
    await waitFor(() => camLines(s, FRONT).length === 1);
    assert.equal((await s.req({ path: `/api/camera/${FRONT}/info`, headers: lan })).status, 200);

    s.mock.setRegistry({ entities: s.mock.fixtures.entities.map((e) => (e.entity_id === FRONT ? { ...e, disabled_by: 'user' } : e)) });
    s.mock.emitRegistry('entity_registry_updated', { action: 'update', entity_id: FRONT });
    await waitFor(() => !s.app.model.has(FRONT));
    assert.equal((await s.req({ path: `/api/camera/${FRONT}/info`, headers: lan })).status, 404);

    s.mock.setRegistry({ entities: s.mock.fixtures.entities.map((e) => (e.entity_id === FRONT ? { ...e, disabled_by: null } : e)) });
    s.mock.emitRegistry('entity_registry_updated', { action: 'update', entity_id: FRONT });
    await waitFor(() => s.app.model.has(FRONT));
    await waitFor(() => camLines(s, FRONT).length === 2);
  } finally { await s.close(); }
});

test('a camera that was unavailable when it appeared is probed and logged again once it is back', async () => {
  const s = await startStack();
  try {
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    s.mock.setCamera(DRIVE, { types: ['hls'], still: 'real' });
    s.mock.addEntity(cam(DRIVE, 'Driveway Clear', 'unavailable'));
    await waitFor(() => camLines(s, DRIVE).length === 1);
    assert.match(camLines(s, DRIVE)[0], /state=unavailable/);
    assert.match(camLines(s, DRIVE)[0], /modes=none/);
    assert.equal((await s.req({ path: `/api/camera/${DRIVE}/info`, headers: lan })).json.reason, 'unavailable');

    s.mock.setState(DRIVE, { state: 'idle' });
    await waitFor(() => camLines(s, DRIVE).length === 2);
    assert.match(camLines(s, DRIVE)[1], /state=idle/);
    assert.match(camLines(s, DRIVE)[1], /modes=hls,still/);
    assert.deepEqual((await s.req({ path: `/api/camera/${DRIVE}/info`, headers: lan })).json.modes, ['hls', 'still']);
  } finally { await s.close(); }
});

test('after a reconnect only cameras not seen before are logged', async () => {
  const s = await startStack();
  try {
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    const before = s.logs.filter((l) => l.startsWith('[cam] camera.')).length;
    s.mock.setCamera(FRONT, { types: ['hls'], still: 'real' });
    s.mock.addEntity(cam(FRONT, 'Front Door Clear'));
    await waitFor(() => camLines(s, FRONT).length === 1);
    s.mock.dropConnections();
    await waitFor(() => !s.app.ha.connected);
    await waitFor(() => s.app.ha.connected);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(s.logs.filter((l) => l.startsWith('[cam] camera.')).length, before + 1);
  } finally { await s.close(); }
});
