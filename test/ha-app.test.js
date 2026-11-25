'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { startStack, sse, waitFor } = require('./helpers');
const { HaClient } = require('../lib/ha');
const { startMockHa } = require('../lib/mock-ha');

const lan = { Host: '192.168.1.62:5091' };
const quiet = { log() {}, warn() {}, error() {} };

test('health answers and the server keeps retrying while HA is unreachable', async () => {
  const dead = net.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port; await new Promise((r) => dead.close(r));
  const s = await startStack({ haUrl: `http://127.0.0.1:${port}`, waitReady: false });
  try {
    const h = await s.req({ path: '/api/health', headers: lan });
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    assert.equal(h.json.ha.connected, false);
    const st = await s.req({ path: '/api/state', headers: lan });
    assert.equal(st.status, 200);
    assert.equal(st.json.ha.connected, false);
    assert.deepEqual(st.json.groups, []);
    const a1 = s.app.ha.attempts;
    await waitFor(() => s.app.ha.attempts > a1 + 1);
    const svc = await s.req({ method: 'POST', path: '/api/service', headers: lan, body: { domain: 'light', service: 'turn_on', entity_id: 'light.x' } });
    assert.equal(svc.status, 404);
  } finally { await s.close(); }
});

test('missing HA_TOKEN degrades without connecting', async () => {
  const s = await startStack({ haToken: '', waitReady: false });
  try {
    const h = await s.req({ path: '/api/health', headers: lan });
    assert.equal(h.json.ha.connected, false);
    assert.equal(h.json.ha.error, 'HA_TOKEN is not set');
    assert.equal(s.mock.socketCount(), 0);
  } finally { await s.close(); }
});

test('a rejected token is reported without leaking it, and retries continue', async () => {
  const s = await startStack({ haToken: 'wrong-token-value-123', waitReady: false });
  try {
    await waitFor(async () => /rejected/.test((await s.req({ path: '/api/health', headers: lan })).json.ha.error || ''));
    const h = await s.req({ path: '/api/health', headers: lan });
    assert.match(h.json.ha.error, /rejected/);
    assert.ok(!h.text.includes('wrong-token-value-123'));
    assert.ok(!s.logs.some((l) => l.includes('wrong-token-value-123')));
  } finally { await s.close(); }
});

test('loads states and registries, then pushes live state over SSE', async () => {
  const s = await startStack();
  try {
    const stream = sse(s.port, { headers: lan, until: (e) => e.some((x) => x.event === 'state' && x.data.id === 'light.living_room_lamp') });
    await waitFor(() => s.app.server.listening && s.app.ha.connected);
    await new Promise((r) => setTimeout(r, 150));
    const res = await s.req({ method: 'POST', path: '/api/service', headers: lan, body: { domain: 'light', service: 'turn_off', entity_id: 'light.living_room_lamp' } });
    assert.equal(res.status, 200);
    const out = await stream;
    assert.equal(out.events[0].event, 'snapshot');
    assert.equal(out.events[0].data.ha.connected, true);
    assert.ok(out.events[0].data.groups.some((g) => g.key === 'area:kitchen'));
    const upd = out.events.find((x) => x.event === 'state');
    assert.equal(upd.data.state, 'off');
  } finally { await s.close(); }
});

test('camera and media art are proxied by the server with the token kept server-side', async () => {
  const s = await startStack();
  try {
    const cam = await s.req({ path: '/api/camera/camera.front_door', headers: lan });
    assert.equal(cam.status, 200);
    assert.match(cam.headers['content-type'], /^image\//);
    assert.equal(cam.headers['cache-control'], 'no-store');
    const art = await s.req({ path: '/api/media/media_player.living_room_speaker', headers: lan });
    assert.equal(art.status, 200);
    assert.match(art.headers['content-type'], /^image\//);
    assert.equal((await s.req({ path: '/api/camera/light.living_room_lamp', headers: lan })).status, 404);
    assert.equal((await s.req({ path: '/api/camera/camera.ghost', headers: lan })).status, 404);
    assert.equal((await s.req({ path: '/api/media/media_player.kitchen_display', headers: lan })).status, 404);
  } finally { await s.close(); }
});

test('reconnects with backoff after the HA websocket drops, and refreshes state', async () => {
  const s = await startStack();
  try {
    const drops = [];
    s.app.ha.on('status', (st) => drops.push(st.connected));
    s.mock.dropConnections();
    await waitFor(() => drops.includes(false));
    s.mock.setState('light.kitchen_pendants', { state: 'off' });
    await waitFor(() => s.app.ha.connected && drops.at(-1) === true);
    assert.equal(s.app.model.snapshot().entities['light.kitchen_pendants'].state, 'off');
  } finally { await s.close(); }
});

test('registry updates in HA re-group entities and push a new snapshot', async () => {
  const s = await startStack();
  try {
    const stream = sse(s.port, { headers: lan, timeoutMs: 3000, until: (e) => e.filter((x) => x.event === 'snapshot').length >= 2 });
    await new Promise((r) => setTimeout(r, 200));
    const fx = s.mock.fixtures;
    s.mock.setRegistry({ entities: [...fx.entities, { entity_id: 'scene.movie_night', area_id: 'office', device_id: null, disabled_by: null, hidden_by: null, entity_category: null }] });
    s.mock.emitRegistry('entity_registry_updated');
    const out = await stream;
    const snaps = out.events.filter((x) => x.event === 'snapshot');
    assert.ok(snaps.length >= 2);
    const office = snaps.at(-1).data.groups.find((g) => g.key === 'area:office');
    assert.ok(office.ids.includes('scene.movie_night'));
  } finally { await s.close(); }
});

test('HaClient buffers events that race the initial get_states and applies them after', async () => {
  const mock = await startMockHa({ token: 't-1234567890' });
  const c = new HaClient({ url: mock.url, token: 't-1234567890', log: quiet });
  try {
    c.start();
    await waitFor(() => c.connected);
    const seen = [];
    c.on('state', (e) => seen.push(e.entity_id));
    mock.setState('switch.sprinklers', { state: 'on' });
    await waitFor(() => seen.includes('switch.sprinklers'));
    assert.equal(c.states.get('switch.sprinklers').state, 'on');
  } finally { c.stop(); await mock.close(); }
});

test('HaClient tolerates empty registry results', async () => {
  const mock = await startMockHa({ token: 't-1234567890' });
  mock.fixtures.areas = null;
  const c = new HaClient({ url: mock.url, token: 't-1234567890', log: quiet });
  try { c.start(); await waitFor(() => c.connected); assert.ok(c.states.size > 10); } finally { c.stop(); await mock.close(); }
});

test('HaClient.refreshState reads one entity over REST and keeps it as the tracked state (a stale tracked entry is replaced); a missing entity is null', async () => {
  const mock = await startMockHa({ token: 't-1234567890' });
  const c = new HaClient({ url: mock.url, token: 't-1234567890', log: quiet });
  try {
    c.start();
    await waitFor(() => c.connected);
    const id = 'switch.sprinklers';
    const seen = [];
    c.on('state', (e) => seen.push(e.entity_id));
    c.states.set(id, { entity_id: id, state: 'stale', attributes: {} });
    mock.setState(id, { state: 'on' });
    c.states.set(id, { entity_id: id, state: 'stale', attributes: {} });
    const st = await c.refreshState(id);
    assert.equal(st.state, 'on');
    assert.equal(c.states.get(id).state, 'on');
    assert.ok(seen.includes(id), 'listeners are told');
    assert.equal(await c.refreshState('switch.nothing_here'), null);
    await c.callService('homeassistant', 'update_entity', { entity_id: id });
    assert.deepEqual(mock.calls.at(-1), { domain: 'homeassistant', service: 'update_entity', data: { entity_id: id } });
  } finally { c.stop(); await mock.close(); }
});
