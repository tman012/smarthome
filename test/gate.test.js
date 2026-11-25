'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack, sse, PIN, REMOTE_HOST } = require('./helpers');

let s;
before(async () => { s = await startStack(); });
after(async () => { await s.close(); });

const remote = (extra = {}) => ({ Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9', ...extra });
const login = (pin, headers = remote()) => s.req({ method: 'POST', path: '/api/pin/login', headers, body: { pin } });

test('LAN requests pass with no PIN', async () => {
  const lan = { Host: '192.168.1.62:5091' };
  assert.equal((await s.req({ path: '/api/state', headers: lan })).status, 200);
  assert.equal((await s.req({ path: '/api/health', headers: lan })).status, 200);
  assert.equal((await s.req({ path: '/', headers: lan })).status, 200);
  const me = await s.req({ path: '/api/me', headers: lan });
  assert.deepEqual(me.json, { ok: true, remote: false, authed: true, role: 'owner' });
  assert.equal((await sse(s.port, { headers: lan, until: (e) => e.length > 0 })).status, 200);
});

test('remote (tunnel host) traffic without a session is gated everywhere', async () => {
  for (const headers of [{ Host: REMOTE_HOST }, { Host: '192.168.1.62:5091', 'CF-Connecting-IP': '203.0.113.9' }, { Host: '192.168.1.62:5091', 'CF-Ray': 'abc-DFW' }]) {
    for (const p of ['/api/state', '/api/health', '/api/camera/camera.garage', '/api/media/media_player.living_room_speaker']) {
      const r = await s.req({ path: p, headers });
      assert.equal(r.status, 401, `${p} ${JSON.stringify(headers)}`);
    }
    const svc = await s.req({ method: 'POST', path: '/api/service', headers, body: { domain: 'light', service: 'turn_off', entity_id: 'light.living_room_lamp' } });
    assert.equal(svc.status, 401);
    assert.equal((await sse(s.port, { headers })).status, 401);
    const page = await s.req({ path: '/', headers });
    assert.equal(page.status, 302);
    assert.equal(page.headers.location, '/pin.html');
    assert.equal((await s.req({ path: '/js/app.js', headers })).status, 302);
  }
  assert.equal(s.mock.calls.length, 0);
});

test('remote can load the PIN page and /api/me reports unauthenticated', async () => {
  const pg = await s.req({ path: '/pin.html', headers: remote() });
  assert.equal(pg.status, 200);
  assert.match(pg.text, /SmartHome/);
  const me = await s.req({ path: '/api/me', headers: remote() });
  assert.equal(me.status, 200);
  assert.equal(me.json.authed, false);
  assert.equal(me.json.remote, true);
});

test('wrong PIN is rejected, correct PIN issues an sh_session cookie that unlocks the API', async () => {
  const bad = await login('0000', remote({ 'CF-Connecting-IP': '198.51.100.7' }));
  assert.equal(bad.status, 401);
  assert.equal(bad.json.ok, false);
  assert.equal(bad.headers['set-cookie'], undefined);

  const good = await login(PIN);
  assert.equal(good.status, 200);
  const cookie = good.headers['set-cookie'][0];
  assert.match(cookie, /^sh_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  const c = cookie.split(';')[0];

  const state = await s.req({ path: '/api/state', headers: remote({ Cookie: c }) });
  assert.equal(state.status, 200);
  assert.ok(Object.keys(state.json.entities).length > 10);
  const page = await s.req({ path: '/', headers: remote({ Cookie: c }) });
  assert.equal(page.status, 200);
  const stream = await sse(s.port, { headers: remote({ Cookie: c }), until: (e) => e.length > 0 });
  assert.equal(stream.status, 200);
  assert.equal((await s.req({ path: '/api/me', headers: remote({ Cookie: c }) })).json.authed, true);

  const tampered = c.replace(/.$/, (x) => (x === 'A' ? 'B' : 'A'));
  assert.equal((await s.req({ path: '/api/state', headers: remote({ Cookie: tampered }) })).status, 401);
});

test('a session from another cookie name or secret does not authenticate', async () => {
  const r = await s.req({ path: '/api/state', headers: remote({ Cookie: 'tv_session=1.2.3; remote_session=1.2.3' }) });
  assert.equal(r.status, 401);
});

test('repeated wrong PINs lock the client out', async () => {
  const h = remote({ 'CF-Connecting-IP': '198.51.100.99' });
  let last;
  for (let i = 0; i < 5; i++) last = await login('1111', h);
  assert.equal(last.status, 429);
  assert.equal(last.json.locked, true);
  assert.equal((await login(PIN, h)).status, 429);
});

test('LAN can clear lockouts; remote cannot', async () => {
  const h = remote({ 'CF-Connecting-IP': '198.51.100.99' });
  assert.equal((await s.req({ method: 'POST', path: '/api/pin/unlock', headers: remote() })).status, 403);
  assert.equal((await s.req({ method: 'POST', path: '/api/pin/unlock', headers: { Host: '192.168.1.62:5091' } })).status, 200);
  assert.equal((await login(PIN, h)).status, 200);
});

test('remote access fails closed when REMOTE_PIN is not configured', async () => {
  const off = await startStack({ pin: '' });
  try {
    const r = await off.req({ method: 'POST', path: '/api/pin/login', headers: remote(), body: { pin: '1234' } });
    assert.equal(r.status, 503);
    assert.equal((await off.req({ path: '/api/state', headers: remote() })).status, 401);
    assert.equal((await off.req({ path: '/api/state', headers: { Host: '192.168.1.62:5091' } })).status, 200);
  } finally { await off.close(); }
});
