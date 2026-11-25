'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startStack, sse, PIN, REMOTE_HOST } = require('./helpers');

const TOKEN = 'tok_SECRET_9f3a1c77e0b84d2a';
let s;
before(async () => { s = await startStack({ token: TOKEN, mockOptions: { failServices: true } }); });
after(async () => { await s.close(); });

const leaks = (r) => r.text.includes(TOKEN) || JSON.stringify(r.headers).includes(TOKEN) || r.buf.includes(Buffer.from(TOKEN));

test('the HA token never appears in any client-bound response', async () => {
  const lan = { Host: '192.168.1.62:5091' };
  const login = await s.req({ method: 'POST', path: '/api/pin/login', headers: { Host: REMOTE_HOST }, body: { pin: PIN } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const remote = { Host: REMOTE_HOST, Cookie: cookie };

  const probes = [];
  for (const headers of [lan, remote, { Host: REMOTE_HOST }]) {
    for (const p of [
      '/', '/index.html', '/pin.html', '/manifest.webmanifest', '/sw.js', '/js/app.js', '/css/app.css',
      '/api/health', '/api/state', '/api/me', '/api/nope',
      '/api/camera/camera.garage', '/api/camera/camera.nope', '/api/media/media_player.living_room_speaker',
      '/.env', '/../.env', '/%2e%2e/.env', '/lib/app.js', '/server.js',
    ]) probes.push(s.req({ path: p, headers }));
    probes.push(s.req({ method: 'POST', path: '/api/service', headers, body: { domain: 'light', service: 'turn_off', entity_id: 'light.living_room_lamp' } }));
    probes.push(s.req({ method: 'POST', path: '/api/service', headers, body: { domain: 'homeassistant', service: 'restart', entity_id: 'x.y' } }));
    probes.push(s.req({ method: 'POST', path: '/api/pin/login', headers, body: { pin: '0000' } }));
  }
  const results = await Promise.all(probes);
  for (const r of results) assert.ok(!leaks(r), `leak in ${r.status} ${r.text.slice(0, 80)}`);

  const stream = await sse(s.port, { headers: lan, until: (e) => e.length > 0 });
  assert.ok(!stream.events.some((e) => JSON.stringify(e.data).includes(TOKEN)));
  assert.ok(!JSON.stringify(stream.headers).includes(TOKEN));
});

test('a failing HA call returns a generic error and never echoes HA output', async () => {
  const r = await s.req({ method: 'POST', path: '/api/service', headers: { Host: '192.168.1.62:5091' }, body: { domain: 'light', service: 'turn_off', entity_id: 'light.living_room_lamp' } });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { ok: false, error: 'Home Assistant request failed' });
  assert.ok(s.mock.calls.length >= 1);
});

test('the server never logs the token', () => {
  assert.ok(s.logs.length > 0);
  assert.ok(!s.logs.some((l) => l.includes(TOKEN)));
});

test('the token is never embedded in the shipped client files, and .env is not tracked', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const root = path.join(__dirname, '..');
  for (const f of walk(path.join(root, 'public'))) {
    if (/\.(woff2|png)$/.test(f)) continue;
    const t = fs.readFileSync(f, 'utf8');
    assert.ok(!/HA_TOKEN|Bearer /.test(t), `${f} references the token`);
  }
  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.match(ignore, /^\.env$/m);
  const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  for (const k of ['HA_URL', 'HA_TOKEN', 'REMOTE_PIN', 'REMOTE_SECRET']) assert.match(example, new RegExp(`^${k}=`, 'm'));
  assert.ok(!/eyJ[A-Za-z0-9_-]{20,}/.test(example), '.env.example must hold placeholders only');
});
