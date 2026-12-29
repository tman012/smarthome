'use strict';
// v2.9.127: the /api/p1s proxy to the P1S monitor. Every command here goes to a fake P1S server, never a printer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startFakeP1s } = require('./fake-p1s');
const { cleanStatus, ACTIONS } = require('../lib/p1s');

const quiet = { log() {}, warn() {}, error() {} };

async function start(opts = {}, fakeOpts = {}) {
  const fake = await startFakeP1s(fakeOpts);
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, seedSettings: false, p1sUrl: fake.url, ...opts });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { fake, app, url: `http://127.0.0.1:${port}`, port, async close() { await app.close(); await mock.close(); await fake.close(); } };
}

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('status is proxied with only the fields the page draws (no access code or serial)', async () => {
  const s = await start();
  try {
    const r = await fetch(`${s.url}/api/p1s/status`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.state, 'Printing');
    assert.equal(j.percent, 42);
    assert.equal(j.remainingMin, 72);
    assert.equal(j.displayName, 'Blue_remote_chamfered');
    assert.equal(j.plateIdx, 25);
    assert.equal(j.speed, 2);
    assert.deepEqual(j.jobFilaments, [{ type: 'PLA', color: 'FFFFFF', usedG: 42.55, slot: 'A1', remain: 72 }]);
    assert.deepEqual(j.ams.map((t) => [t.tray, t.color, t.active]), [[0, 'FFFFFF', true], [1, '2850E0', false], [2, '76D9F4', false], [3, 'D4B1DD', false]]);
    const raw = JSON.stringify(j);
    assert.ok(!/SECRET|SERIAL|access|serial|wifi/i.test(raw), raw);
  } finally { await s.close(); }
});

test('status answers Offline when the P1S monitor is down', async () => {
  const s = await start();
  try {
    s.fake.down = true;
    const r = await fetch(`${s.url}/api/p1s/status`);
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.equal(j.state, 'Offline');
    assert.equal(j.connected, false);
    assert.equal(j.reachable, false);
  } finally { await s.close(); }
});

test('the plate preview and camera snapshot are passed through as images', async () => {
  const s = await start();
  try {
    const p = await fetch(`${s.url}/api/p1s/preview`);
    assert.equal(p.status, 200);
    assert.equal(p.headers.get('content-type'), 'image/png');
    assert.ok((await p.arrayBuffer()).byteLength > 100);
    const q = await fetch(`${s.url}/api/p1s/webcam/snapshot`);
    assert.equal(q.status, 200);
    assert.equal(q.headers.get('content-type'), 'image/jpeg');
    assert.equal((await fetch(`${s.url}/api/p1s/nope`)).status, 404);
    assert.equal((await fetch(`${s.url}/api/p1s/../api/status`)).status, 404);
  } finally { await s.close(); }
});

test('only the five printer actions are forwarded, as plain LAN requests with no cookies or forwarded headers', async () => {
  const s = await start();
  try {
    assert.deepEqual([...ACTIONS].sort(), ['light_off', 'light_on', 'pause', 'resume', 'stop']);
    for (const action of ['pause', 'resume', 'light_off', 'light_on', 'stop']) {
      const r = await post(`${s.url}/api/p1s/command`, { action }, { Cookie: 'sh_session=abc' });
      assert.equal(r.status, 200, action);
      assert.deepEqual(await r.json(), { ok: true, action });
    }
    assert.deepEqual(s.fake.commands.map((c) => c.action), ['pause', 'resume', 'light_off', 'light_on', 'stop']);
    for (const c of s.fake.commands) {
      assert.equal(c.headers.cookie, '');
      assert.equal(c.headers.origin, '');
      assert.equal(c.headers.cf, '');
      assert.match(c.headers.host, /^127\.0\.0\.1:\d+$/);
    }
    const before = s.fake.commands.length;
    for (const body of [{ action: 'home' }, { action: 'set_temp' }, { action: '' }, {}, { action: ['pause'] }, { action: 'PAUSE' }]) {
      const r = await post(`${s.url}/api/p1s/command`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await post(`${s.url}/api/p1s/command`, '{bad')).status, 400);
    assert.equal((await fetch(`${s.url}/api/p1s/command`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"action":"pause"}' })).status, 415);
    assert.equal((await post(`${s.url}/api/p1s/command`, 'x'.repeat(400))).status, 413);
    assert.equal((await fetch(`${s.url}/api/p1s/command`)).status, 405);
    assert.equal(s.fake.commands.length, before);
  } finally { await s.close(); }
});

test('settings go on only with a whole number in range, and a refusal by the printer is passed back', async () => {
  const s = await start();
  try {
    const send = (b) => post(`${s.url}/api/p1s/command`, b);
    for (const b of [{ action: 'speed', value: 4 }, { action: 'bed_temp', value: 0 }, { action: 'bed_temp', value: 100 }, { action: 'fan', fan: 'chamber', value: 50, extra: 'x' }]) {
      const r = await send(b);
      assert.equal(r.status, 200, JSON.stringify(b));
      assert.deepEqual(await r.json(), { ok: true, action: b.action, confirmed: true });
    }
    assert.deepEqual(s.fake.commands.map(({ headers, ...c }) => c), [{ action: 'speed', value: 4 }, { action: 'bed_temp', value: 0 }, { action: 'bed_temp', value: 100 }, { action: 'fan', value: 50, fan: 'chamber' }]);
    for (const b of [{ action: 'speed' }, { action: 'speed', value: 0 }, { action: 'speed', value: 5 }, { action: 'speed', value: '2' }, { action: 'bed_temp', value: 101 }, { action: 'bed_temp', value: 60.5 }, { action: 'bed_temp', value: -1 }, { action: 'fan', value: 50 }, { action: 'fan', fan: 'toString', value: 50 }, { action: 'constructor', value: 1 }]) {
      assert.equal((await send(b)).status, 400, JSON.stringify(b));
    }
    assert.equal(s.fake.commands.length, 4);
    s.fake.refuse = true;
    const no = await send({ action: 'speed', value: 1 });
    assert.equal(no.status, 409);
    assert.deepEqual(await no.json(), { ok: false, action: 'speed', refused: true });
  } finally { await s.close(); }
});

test('a cross-origin command is refused before it reaches the printer', async () => {
  const s = await start();
  try {
    const r = await post(`${s.url}/api/p1s/command`, { action: 'stop' }, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    assert.equal(s.fake.commands.length, 0);
    const ok = await post(`${s.url}/api/p1s/command`, { action: 'pause' }, { Origin: s.url });
    assert.equal(ok.status, 200);
    assert.deepEqual(s.fake.commands.map((c) => c.action), ['pause']);
  } finally { await s.close(); }
});

test('remote requests need a PIN session for status, pictures, the stream and commands', async () => {
  const s = await start({ hosts: ['home.example.com'], pin: '4821', secret: 'x'.repeat(32) });
  try {
    const remote = { 'cf-connecting-ip': '203.0.113.9' };
    for (const p of ['status', 'preview', 'webcam/snapshot', 'webcam/stream']) {
      const r = await fetch(`${s.url}/api/p1s/${p}`, { headers: remote });
      assert.equal(r.status, 401, p);
    }
    assert.equal((await post(`${s.url}/api/p1s/command`, { action: 'stop' }, remote)).status, 401);
    assert.equal(s.fake.commands.length, 0);
    assert.equal(s.fake.streamsTotal, 0);
    const login = await post(`${s.url}/api/pin/login`, { pin: '4821' }, remote);
    assert.equal(login.status, 200);
    const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie);
    assert.equal((await fetch(`${s.url}/api/p1s/status`, { headers: { ...remote, Cookie: cookie } })).status, 200);
    assert.equal((await post(`${s.url}/api/p1s/command`, { action: 'light_off' }, { ...remote, Cookie: cookie })).status, 200);
    assert.deepEqual(s.fake.commands.map((c) => c.action), ['light_off']);
    assert.equal(s.fake.commands[0].headers.cookie, '');
    assert.equal(s.fake.commands[0].headers.cf, '');
  } finally { await s.close(); }
});

test('the MJPEG stream flows unbuffered and the upstream request ends when the client disconnects', async () => {
  const s = await start({}, { frameMs: 100 });
  try {
    const got = await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: s.port, path: '/api/p1s/webcam/stream' }, (res) => {
        let bytes = 0; let parts = 0;
        res.on('data', (c) => {
          bytes += c.length;
          parts += (c.toString('latin1').match(/--fakeboundary/g) || []).length;
          if (parts >= 3) { req.destroy(); resolve({ status: res.statusCode, type: res.headers['content-type'], buffering: res.headers['x-accel-buffering'], bytes, parts }); }
        });
      });
      req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    });
    assert.equal(got.status, 200);
    assert.match(got.type, /^multipart\/x-mixed-replace;\s*boundary=fakeboundary/);
    assert.equal(got.buffering, 'no');
    assert.ok(got.parts >= 3);
    const t0 = Date.now();
    while (s.fake.streamsOpen > 0 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 25));
    assert.equal(s.fake.streamsOpen, 0, 'upstream stream still open after the client left');
    assert.equal(s.fake.streamsTotal, 1);
  } finally { await s.close(); }
});

test('a camera that is down answers 502, and closing the app ends every open stream', async () => {
  const s = await start();
  try {
    s.fake.camDown = true;
    assert.equal((await fetch(`${s.url}/api/p1s/webcam/stream`)).status, 502);
    s.fake.camDown = false;
    const req = http.get({ host: '127.0.0.1', port: s.port, path: '/api/p1s/webcam/stream' });
    req.on('error', () => {});
    await new Promise((r) => req.on('response', r));
    assert.equal(s.fake.streamsOpen, 1);
    await s.app.close();
    const t0 = Date.now();
    while (s.fake.streamsOpen > 0 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 25));
    assert.equal(s.fake.streamsOpen, 0);
  } finally { await s.close(); }
});

test('cleanStatus keeps plain types and drops anything unexpected', () => {
  const c = cleanStatus({ state: 'Printing', percent: '42', speed: 3, active: 1, connected: true, access_code: 'x', serial: 'y', ams: [{ tray: 0, type: 'PETG', color: '#ff0000ff', active: true, sn: 'z' }], jobFilaments: [{ type: 'PLA', color: 'abc', usedG: '12.5', slot: 'A2' }] });
  assert.equal(c.percent, 42);
  assert.equal(c.active, true);
  assert.equal(c.access_code, undefined);
  assert.equal(c.serial, undefined);
  assert.deepEqual(c.ams, [{ tray: 0, type: 'PETG', color: 'FF0000', remain: null, active: true }]);
  assert.deepEqual(c.jobFilaments, [{ type: 'PLA', color: '', usedG: 12.5, slot: 'A2', remain: null }]);
  assert.deepEqual(cleanStatus({ amsUnits: [{ unit: 0, level: 5, humidity: '20', sn: 'z' }] }).amsUnits, [{ unit: 0, level: 5, humidity: 20 }]);
  const off = cleanStatus(null);
  assert.equal(off.connected, false);
  assert.deepEqual(off.ams, []);
});
