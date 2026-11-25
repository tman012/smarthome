'use strict';
// Camera paths against a mocked HA: real still, HLS, WebRTC signaling and placeholder detection,
// the gate on every camera route, and the guarantee that no secret reaches a client.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { startStack, waitFor, PIN, REMOTE_HOST } = require('./helpers');
const { makeStateFixtures } = require('../lib/state-fixture');
const { buildModel } = require('../lib/model');
const { inspectImage, stillProblem } = require('../lib/camera');
const { placeholderPng } = require('../lib/mock-ha');

const TOKEN = 'tok_SECRET_9f3a1c77e0b84d2a';
const lan = { Host: '192.168.1.62:5091' };
const NEST = 'camera.emmas_room_camera';
const NEST2 = 'camera.mikey_cam';
const SECRETS = [TOKEN, 'fixtureaccess', 'access_token', 'entity_picture', 'camera_proxy', 'mocktok'];

const stack = (o = {}) => startStack({ token: TOKEN, ...o, mockOptions: { fixtures: makeStateFixtures(), ...(o.mockOptions || {}) } });
// The default mock home: three plain cameras (front_door, garage, backyard) that are not Nest.
const plain = (o = {}) => startStack({ token: TOKEN, ...o });
// Waits for the startup probe, then applies per-camera mock behavior and drops the cached probe results.
async function configure(s, cams, lines = 3) {
  await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= lines);
  for (const [id, cfg] of Object.entries(cams)) s.mock.setCamera(id, cfg);
  s.app.cameras.reset();
}
const leaks = (text) => SECRETS.filter((x) => text.includes(x));

// One browser-side relay connection: collects every message and lets a test wait for a type.
async function relayClient(port, headers) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/webrtc`, headers ? { headers } : undefined);
  const msgs = []; let closed = null;
  ws.onmessage = (ev) => msgs.push(JSON.parse(ev.data));
  ws.onclose = (ev) => { closed = ev.code; };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('ws error')); });
  return {
    ws, msgs, get closed() { return closed; },
    send: (o) => ws.send(JSON.stringify(o)),
    next: (type, sid) => waitFor(() => msgs.find((m) => m.type === type && (!sid || m.sid === sid))),
    close: () => ws.close(),
  };
}

function rawUpgrade(port, { path: p = '/api/webrtc', headers = {} } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'), ...headers } });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve(0));
    req.end();
  });
}

test('the model keeps camera capability attributes and drops the access token and entity picture', async () => {
  const built = buildModel(makeStateFixtures());
  assert.deepEqual(built.entities[NEST].attrs, { cam: `/api/camera/${NEST}`, features: 2, brand: 'Google Nest', model: 'Camera', caps: { stream: true, onoff: false } });
  const raw = makeStateFixtures().states.find((x) => x.entity_id === NEST).attributes;
  assert.ok(raw.access_token && raw.entity_picture, 'the fixture really carries the secrets');
  const fst = buildModel({ states: [{ entity_id: 'camera.x', state: 'idle', attributes: { friendly_name: 'X', supported_features: 3, frontend_stream_type: 'hls', model_name: 'M', brand: 'B', access_token: 'zzz', entity_picture: '/api/camera_proxy/camera.x?token=zzz' } }] });
  assert.deepEqual(fst.entities['camera.x'].attrs, { cam: '/api/camera/camera.x', features: 3, brand: 'B', model: 'M', fst: 'hls', caps: { stream: true, onoff: true } });
  assert.ok(!JSON.stringify(fst).includes('zzz'));
});

test('image inspection recognizes HA placeholder-like images and real ones', () => {
  const ph = inspectImage(placeholderPng(), 'image/png');
  assert.equal(ph.w, 640); assert.equal(ph.h, 480); assert.equal(ph.gray, true);
  assert.equal(stillProblem(ph), 'generic');
  assert.equal(stillProblem(inspectImage(Buffer.alloc(100), 'image/png')), 'tiny');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03]), Buffer.alloc(1200)]);
  const j = inspectImage(jpeg, 'image/jpeg');
  assert.deepEqual([j.w, j.h, j.format], [1280, 720, 'jpeg']);
  assert.equal(stillProblem(j), null);
  const tinyDims = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00, 0x08, 0x03]), Buffer.alloc(1200)]);
  assert.equal(stillProblem(inspectImage(tinyDims, 'image/jpeg')), 'tiny');
});

test('Nest shape: WebRTC only, placeholder still detected and never served, startup log shows the stream type', async () => {
  const s = await stack();
  try {
    for (const id of [NEST, NEST2]) {
      const info = await s.req({ path: `/api/camera/${id}/info`, headers: lan });
      assert.equal(info.status, 200);
      assert.deepEqual(info.json.modes, ['webrtc']);
      assert.deepEqual(info.json.streamTypes, ['web_rtc']);
      assert.equal(info.json.placeholder, true);
      assert.equal(info.json.still, false);
      assert.deepEqual(leaks(info.text), []);
      const still = await s.req({ path: `/api/camera/${id}`, headers: lan });
      assert.equal(still.status, 404);
      assert.equal(still.buf.length < 100, true);
    }
    await waitFor(() => s.logs.filter((l) => l.startsWith('[cam] ')).length >= 2);
    const lines = s.logs.filter((l) => l.startsWith('[cam] '));
    const emma = lines.find((l) => l.includes(NEST));
    assert.match(emma, /state=streaming brand="Google Nest" model="Camera" supported_features=2 \(stream\) frontend_stream_type=absent capabilities=web_rtc \(ha\) still=png 640x480 gray \d+B sha=[0-9a-f]{8} placeholder=generic modes=webrtc$/);
    assert.deepEqual(leaks(lines.join('\n')), []);
    assert.ok(!s.logs.some((l) => l.includes(TOKEN)));
    // logged once per process: a reconnect does not repeat it
    s.mock.dropConnections();
    await waitFor(() => !s.app.ha.connected);
    await waitFor(() => s.app.ha.connected);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(s.logs.filter((l) => l.startsWith('[cam] ') && l.includes(NEST)).length, 1);
  } finally { await s.close(); }
});

test('real still: a camera whose camera_proxy returns a real image takes the still path', async () => {
  const s = await plain();
  try {
    await configure(s, { 'camera.garage': { types: [], still: 'real' } });
    const info = await s.req({ path: '/api/camera/camera.garage/info', headers: lan });
    assert.deepEqual(info.json.modes, ['still']);
    assert.equal(info.json.still, true);
    assert.equal(info.json.placeholder, false);
    const still = await s.req({ path: '/api/camera/camera.garage', headers: lan });
    assert.equal(still.status, 200);
    assert.match(still.headers['content-type'], /^image\//);
    assert.equal(still.headers['cache-control'], 'no-store');
    assert.equal((await s.req({ path: '/api/camera/light.living_room_lamp/info', headers: lan })).status, 404);
    assert.equal((await s.req({ path: '/api/camera/camera.ghost/info', headers: lan })).status, 404);
  } finally { await s.close(); }
});

test('identical stills from different cameras are flagged as placeholders', async () => {
  const s = await plain();
  try {
    await configure(s, { 'camera.garage': { types: [], still: 'same' }, 'camera.backyard': { types: [], still: 'same' } });
    await s.req({ path: '/api/camera/camera.backyard/info', headers: lan });
    const a = await s.req({ path: '/api/camera/camera.garage/info', headers: lan });
    const b = await s.req({ path: '/api/camera/camera.backyard/info', headers: lan });
    assert.equal(a.json.placeholderReason, 'duplicate');
    assert.equal(b.json.placeholderReason, 'duplicate');
    assert.deepEqual(a.json.modes, []);
    assert.equal(a.json.reason, 'no_picture');
    assert.equal((await s.req({ path: '/api/camera/camera.backyard', headers: lan })).status, 404);
  } finally { await s.close(); }
});

test('HLS: playlists and segments are proxied through our server and HA URLs and tokens stay server-side', async () => {
  const s = await plain();
  try {
    await configure(s, { 'camera.garage': { types: ['hls'], still: 'real' } });
    const info = await s.req({ path: '/api/camera/camera.garage/info', headers: lan });
    assert.deepEqual(info.json.modes, ['hls', 'still']);
    const bodies = [info];
    const master = await s.req({ path: '/api/hls/camera.garage/master_playlist.m3u8', headers: lan });
    assert.equal(master.status, 200);
    assert.equal(master.headers['content-type'], 'application/vnd.apple.mpegurl');
    assert.match(master.text, /^#EXTM3U/);
    assert.ok(master.text.includes('/api/hls/camera.garage/playlist.m3u8'), 'absolute HA path rewritten to ours');
    const media = await s.req({ path: '/api/hls/camera.garage/playlist.m3u8', headers: lan });
    assert.equal(media.status, 200);
    assert.match(media.text, /#EXT-X-MAP:URI="init\.mp4\?sequence=1"/);
    const init = await s.req({ path: '/api/hls/camera.garage/init.mp4?sequence=1', headers: lan });
    assert.equal(init.status, 200);
    assert.equal(init.headers['content-type'], 'video/mp4');
    assert.equal(init.text, 'mock-mp4:init.mp4');
    const seg = await s.req({ path: '/api/hls/camera.garage/segment/2.m4s', headers: lan });
    assert.equal(seg.text, 'mock-mp4:segment/2.m4s');
    bodies.push(master, media, init, seg);
    for (const r of bodies) assert.deepEqual(leaks(r.text + JSON.stringify(r.headers)), []);
    assert.ok(s.mock.hlsRequests.length >= 4);
    assert.ok(s.mock.hlsRequests.every((r) => r.token.startsWith('mocktok')));
    // closed doors
    for (const p of ['/api/hls/camera.ghost/master_playlist.m3u8', '/api/hls/light.living_room_lamp/master_playlist.m3u8', '/api/hls/camera.garage/..%2f..%2fapi%2fstates', '/api/hls/camera.garage/a/../b.m3u8', '/api/hls/camera.garage/secrets.txt']) {
      assert.equal((await s.req({ path: p, headers: lan })).status, 404, p);
    }
    assert.equal((await s.req({ path: '/api/hls/camera.garage/playlist.m3u8?x=a;b', headers: lan })).status, 400);
    s.mock.setCamera('camera.backyard', { types: [], still: 'real' });
    assert.equal((await s.req({ path: '/api/hls/camera.backyard/master_playlist.m3u8', headers: lan })).status, 502);
  } finally { await s.close(); }
});

test('capabilities fall back to the frontend_stream_type attribute on an older HA', async () => {
  const s = await plain({ mockOptions: { noCapabilities: true } });
  try {
    await configure(s, { 'camera.garage': { types: [], still: 'real' } });
    s.mock.setState('camera.garage', { attributes: { frontend_stream_type: 'web_rtc' } });
    s.app.cameras.reset();
    const info = await s.req({ path: '/api/camera/camera.garage/info', headers: lan });
    assert.deepEqual(info.json.streamTypes, ['web_rtc']);
    assert.deepEqual(info.json.modes, ['webrtc', 'still']);
    // a camera that only reports the STREAM feature and nothing else is tried as HLS
    const bare = await s.req({ path: '/api/camera/camera.backyard/info', headers: lan });
    assert.deepEqual(bare.json.modes, ['hls', 'still']);
  } finally { await s.close(); }
});

test('WebRTC: config, offer/answer, trickle candidates both ways, and stop, through the relay', async () => {
  const s = await stack();
  const c = await relayClient(s.port);
  try {
    c.send({ type: 'start', sid: 'a1', cam: NEST });
    const cfg = await c.next('config', 'a1');
    assert.deepEqual(cfg.configuration.iceServers[0], { urls: ['stun:stun.mock.test:3478'] });
    assert.deepEqual(cfg.configuration.iceServers[1], { urls: ['turn:turn.mock.test:3478'], username: 'u', credential: 'c' });
    assert.equal(cfg.getCandidatesUpfront, false);
    assert.equal(cfg.dataChannel, undefined);

    c.send({ type: 'offer', sid: 'a1', sdp: 'v=0\r\no=browser offer\r\n' });
    // sent before HA has told us the session id: must be queued and delivered after it
    c.send({ type: 'candidate', sid: 'a1', candidate: { candidate: 'candidate:9 1 udp 1 198.51.100.7 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    const answer = await c.next('answer', 'a1');
    assert.equal(answer.sdp, `v=0\r\no=mock-answer ${NEST}\r\n`);
    const cand = await c.next('candidate', 'a1');
    assert.deepEqual(cand.candidate, { candidate: 'candidate:1 1 udp 2130706431 192.0.2.10 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 });
    assert.equal(s.mock.webrtc.offers.length, 1);
    assert.equal(s.mock.webrtc.offers[0].entity, NEST);
    assert.equal(s.mock.webrtc.offers[0].offer, 'v=0\r\no=browser offer\r\n');
    await waitFor(() => s.mock.webrtc.candidates.length === 1);
    assert.deepEqual(s.mock.webrtc.candidates[0], { entity: NEST, sessionId: s.mock.webrtc.offers[0].sessionId, candidate: { candidate: 'candidate:9 1 udp 1 198.51.100.7 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    c.send({ type: 'candidate', sid: 'a1', candidate: { candidate: 'candidate:10 1 udp 1 198.51.100.7 5001 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    await waitFor(() => s.mock.webrtc.candidates.length === 2);

    c.send({ type: 'stop', sid: 'a1' });
    await waitFor(() => s.mock.webrtc.closed.includes(s.mock.webrtc.offers[0].sessionId));
    assert.equal(s.app.relay.stats().sessions, 0);
    assert.deepEqual(leaks(JSON.stringify(c.msgs)), []);
    assert.ok(!s.logs.some((l) => l.includes(TOKEN)));
  } finally { c.close(); await s.close(); }
});

test('WebRTC: HA client config extras (data channel, candidates upfront) are passed on; unsafe fields are not', async () => {
  const s = await stack();
  const c = await relayClient(s.port);
  try {
    s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder', dataChannel: 'dataSendChannel', upfront: true });
    c.send({ type: 'start', sid: 'u1', cam: NEST });
    const cfg = await c.next('config', 'u1');
    assert.equal(cfg.dataChannel, 'dataSendChannel');
    assert.equal(cfg.getCandidatesUpfront, true);
    assert.deepEqual(Object.keys(cfg).sort(), ['configuration', 'dataChannel', 'getCandidatesUpfront', 'sid', 'type']);
  } finally { c.close(); await s.close(); }
});

test('WebRTC: older HA candidate format (plain strings) works both ways, and end-of-candidates markers are dropped', async () => {
  const s = await stack();
  const c = await relayClient(s.port);
  try {
    s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder', candidateString: true });
    c.send({ type: 'start', sid: 'o1', cam: NEST });
    await c.next('config', 'o1');
    c.send({ type: 'offer', sid: 'o1', sdp: 'v=0\r\n' });
    const cand = await c.next('candidate', 'o1');
    assert.deepEqual(cand.candidate, { candidate: 'candidate:1 1 udp 2130706431 192.0.2.10 50000 typ host', sdpMid: null, sdpMLineIndex: null });
    await c.next('answer', 'o1');
    c.send({ type: 'candidate', sid: 'o1', candidate: { candidate: 'candidate:7 1 udp 1 198.51.100.7 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
    await waitFor(() => s.mock.webrtc.candidates.length === 1);
    assert.equal(s.mock.webrtc.candidates[0].candidate, 'candidate:7 1 udp 1 198.51.100.7 5000 typ host');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(c.msgs.filter((m) => m.type === 'candidate').length, 1, 'the empty end-of-candidates event is not forwarded');
  } finally { c.close(); await s.close(); }
});

test('WebRTC: a stream the camera expires is reported as an error and closed on our side', async () => {
  const s = await stack();
  const c = await relayClient(s.port);
  try {
    s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder', expireMs: 120 });
    c.send({ type: 'start', sid: 'e1', cam: NEST });
    await c.next('config', 'e1');
    c.send({ type: 'offer', sid: 'e1', sdp: 'v=0\r\n' });
    await c.next('answer', 'e1');
    const err = await c.next('error', 'e1');
    assert.equal(err.code, 'webrtc_offer_failed');
    assert.equal(err.message, 'Camera stream failed');
    await waitFor(() => s.app.relay.stats().sessions === 0);
    // a fresh session on the same socket works (renegotiation)
    s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder' });
    c.send({ type: 'start', sid: 'e2', cam: NEST });
    await c.next('config', 'e2');
    c.send({ type: 'offer', sid: 'e2', sdp: 'v=0\r\n' });
    await c.next('answer', 'e2');
  } finally { c.close(); await s.close(); }
});

test('WebRTC: only existing cameras, stream limits, bad input, and teardown when the socket closes', async () => {
  const s = await stack();
  const c = await relayClient(s.port);
  try {
    for (const [sid, cam] of [['n1', 'camera.ghost'], ['n2', 'light.living_room_lamp'], ['n3', '../etc/passwd']]) {
      c.send({ type: 'start', sid, cam });
      assert.equal((await c.next('error', sid)).code, 'unknown_camera');
    }
    s.mock.setCamera(NEST2, { types: ['hls'], still: 'placeholder' });
    c.send({ type: 'start', sid: 'h1', cam: NEST2 });
    await c.next('config', 'h1');
    c.send({ type: 'offer', sid: 'h1', sdp: 'v=0\r\n' });
    assert.equal((await c.next('error', 'h1')).code, 'webrtc_offer_failed');

    c.send({ type: 'offer', sid: 'nosession', sdp: 'v=0' });
    c.send({ type: 'start', sid: 'bad sid!', cam: NEST });
    c.send({ type: 'start', sid: 's0', cam: NEST });
    await c.next('config', 's0');
    c.send({ type: 'offer', sid: 's0', sdp: 'x'.repeat(30000) });
    assert.equal((await c.next('error', 's0')).code, 'bad_offer');
    for (const sid of ['s1', 's2', 's3', 's4', 's5']) c.send({ type: 'start', sid, cam: NEST });
    await c.next('config', 's4');
    assert.equal((await c.next('error', 's5')).code, 'too_many_streams');
    assert.ok(!c.msgs.some((m) => m.sid === 'bad sid!' || m.sid === 'nosession'));

    c.send({ type: 'offer', sid: 's1', sdp: 'v=0\r\n' });
    await c.next('answer', 's1');
    assert.equal(s.app.relay.stats().connections, 1);
    c.close();
    await waitFor(() => s.app.relay.stats().sessions === 0);
    await waitFor(() => s.mock.webrtc.closed.length === 1);
  } finally { await s.close(); }
});

test('WebRTC: an oversized message closes the socket; losing HA ends the stream with an error', async () => {
  const s = await stack({ haOptions: { backoffMinMs: 60000, backoffMaxMs: 60000 } });
  const c = await relayClient(s.port);
  try {
    c.send({ type: 'start', sid: 'd1', cam: NEST });
    await c.next('config', 'd1');
    c.send({ type: 'offer', sid: 'd1', sdp: 'v=0\r\n' });
    await c.next('answer', 'd1');
    s.mock.dropConnections();
    const err = await c.next('error', 'd1');
    assert.equal(err.code, 'ha_disconnected');
    const big = await relayClient(s.port);
    big.ws.send('x'.repeat(70000));
    await waitFor(() => big.closed !== null);
    assert.equal(big.closed, 1009);
  } finally { c.close(); await s.close(); }
});

test('the gate covers every camera route: info, still, HLS and the signaling websocket', async () => {
  const s = await stack();
  try {
    const login = await s.req({ method: 'POST', path: '/api/pin/login', headers: { Host: REMOTE_HOST }, body: { pin: PIN } });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const remote = { Host: REMOTE_HOST };
    const authed = { Host: REMOTE_HOST, Cookie: cookie };
    for (const p of [`/api/camera/${NEST}/info`, `/api/camera/${NEST}`, '/api/hls/camera.garage/master_playlist.m3u8']) {
      assert.equal((await s.req({ path: p, headers: remote })).status, 401, p);
      assert.equal((await s.req({ path: p, headers: { ...remote, 'CF-Ray': 'x' } })).status, 401, p);
    }
    assert.equal((await s.req({ path: `/api/camera/${NEST}/info`, headers: authed })).status, 200);

    assert.equal(await rawUpgrade(s.port, { headers: remote }), 401);
    assert.equal(await rawUpgrade(s.port, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), 401);
    assert.equal(await rawUpgrade(s.port, { headers: { Host: REMOTE_HOST, Cookie: 'sh_session=1.2.3' } }), 401);
    assert.equal(await rawUpgrade(s.port, { headers: authed }), 101);
    assert.equal(await rawUpgrade(s.port, { headers: lan }), 101);
    assert.equal(await rawUpgrade(s.port, { headers: { ...authed, Origin: 'https://evil.example' } }), 403);
    assert.equal(await rawUpgrade(s.port, { headers: { ...authed, Origin: `https://${REMOTE_HOST}` } }), 101);
    assert.equal(await rawUpgrade(s.port, { path: '/api/events', headers: lan }), 404);
    assert.equal(await rawUpgrade(s.port, { headers: { ...lan, 'Sec-WebSocket-Key': '' } }), 400);
    const plain = await s.req({ path: '/api/webrtc', headers: lan });
    assert.equal(plain.status, 404);
  } finally { await s.close(); }
});

test('the CSP names this host for the websocket and stays otherwise strict', async () => {
  const s = await stack();
  try {
    const r = await s.req({ path: '/api/health', headers: lan });
    const csp = r.headers['content-security-policy'];
    assert.match(csp, /connect-src 'self' ws:\/\/192\.168\.1\.62:5091 wss:\/\/192\.168\.1\.62:5091;/);
    assert.match(csp, /default-src 'self'/);
    assert.ok(!/unsafe-eval|\*/.test(csp));
    const odd = await s.req({ path: '/api/health', headers: { Host: 'a b;c' } }).catch(() => null);
    if (odd) assert.ok(!/ws:\/\/a b/.test(odd.headers['content-security-policy'] || ''));
  } finally { await s.close(); }
});

test('HA unreachable: health stays OK, camera routes answer without hanging, nothing leaks', async () => {
  const dead = net.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port; await new Promise((r) => dead.close(r));
  const s = await stack({ haUrl: `http://127.0.0.1:${port}`, waitReady: false });
  try {
    const h = await s.req({ path: '/api/health', headers: lan });
    assert.equal(h.status, 200); assert.equal(h.json.ok, true); assert.equal(h.json.ha.connected, false);
    assert.equal((await s.req({ path: `/api/camera/${NEST}/info`, headers: lan })).status, 404);
    assert.equal((await s.req({ path: `/api/camera/${NEST}`, headers: lan })).status, 404);
    const c = await relayClient(s.port);
    c.send({ type: 'start', sid: 'x1', cam: NEST });
    assert.equal((await c.next('error', 'x1')).code, 'unknown_camera');
    c.close();
  } finally { await s.close(); }

  const t = await stack({ haOptions: { backoffMinMs: 60000, backoffMaxMs: 60000 } });
  try {
    t.mock.dropConnections();
    await waitFor(() => !t.app.ha.connected);
    const info = await t.req({ path: `/api/camera/${NEST}/info`, headers: lan });
    assert.equal(info.status, 200);
    assert.deepEqual(info.json.modes, []);
    assert.equal(info.json.reason, 'ha_unavailable');
    assert.equal((await t.req({ path: '/api/health', headers: lan })).status, 200);
    const c = await relayClient(t.port);
    c.send({ type: 'start', sid: 'x2', cam: NEST });
    assert.equal((await c.next('error', 'x2')).code, 'ha_unavailable');
    c.close();
  } finally { await t.close(); }
});

test('no camera response, state snapshot or event ever carries the token, an access token or a camera URL from HA', async () => {
  const s = await plain();
  try {
    const login = await s.req({ method: 'POST', path: '/api/pin/login', headers: { Host: REMOTE_HOST }, body: { pin: PIN } });
    const remote = { Host: REMOTE_HOST, Cookie: login.headers['set-cookie'][0].split(';')[0] };
    await configure(s, { 'camera.garage': { types: ['hls'], still: 'real' } });
    const paths = ['/api/state', `/api/camera/${NEST}/info`, `/api/camera/${NEST}`, '/api/camera/camera.garage', '/api/camera/camera.garage/info',
      '/api/hls/camera.garage/master_playlist.m3u8', '/api/hls/camera.garage/playlist.m3u8', '/api/hls/camera.garage/segment/1.m4s', '/api/hls/camera.garage/init.mp4', '/api/webrtc'];
    for (const headers of [lan, remote]) {
      for (const p of paths) {
        const r = await s.req({ path: p, headers });
        assert.deepEqual(leaks(r.text + JSON.stringify(r.headers) + r.buf.toString('latin1')), [], `${p} ${headers.Host}`);
      }
    }
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
    walk(path.join(__dirname, '..', 'public', 'js'));
    for (const f of files) assert.ok(!/Bearer |HA_TOKEN|access_token|camera_proxy/.test(fs.readFileSync(f, 'utf8')), f);
  } finally { await s.close(); }
});

test('the service worker cache version moved to v3, ships the new module, and still never touches /api', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.ok(Number(src.match(/const VERSION = 'smarthome-shell-v(\d+)'/)[1]) >= 3);
  assert.ok(src.includes("'/js/camstream.js'"));
  assert.ok(/pathname\.startsWith\('\/api\/'\)\) return/.test(src));
});
