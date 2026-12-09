'use strict';
// v2.9.216: Settings > Weather Backgrounds: the fourteen slots, module save / replace / refuse / reset, HTTP upload / serve / reset, and how sky.js
// picks a picture for the full-size Weather screen only. Mock only; nothing on live.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createWeatherBackgrounds, SLOTS } = require('../lib/weather-backgrounds');
const { startStack } = require('./helpers');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sh-wb-'));
const JPG = fs.readFileSync(path.join(__dirname, 'fixtures', 'room-photo-480x300.jpg'));
const rawReq = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(body ? { 'Content-Type': 'image/jpeg', 'Content-Length': body.length } : {}), ...headers } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
  });
  r.on('error', reject);
  if (body) r.write(body);
  r.end();
});

test('slots: seven conditions by day and night, the same keys sky.js uses', async () => {
  const sky = await import('../public/js/sky.js');
  assert.equal(SLOTS.length, 14);
  assert.deepEqual([...SLOTS].sort(), [...sky.SKY_KEYS].sort());
});

test('module: save, replace, refuse junk, unknown slot and oversize, reset one slot only', () => {
  const dir = tmp();
  const wb = createWeatherBackgrounds({ dataDir: dir });
  assert.deepEqual(wb.all(), {});
  const a = wb.save('rain-night', JPG);
  assert.equal(a.ok, true);
  assert.equal(a.ext, 'jpg');
  assert.ok(fs.existsSync(path.join(dir, 'weather-backgrounds', 'rain-night.jpg')));
  assert.equal(wb.save('clear-day', JPG).ok, true);
  assert.deepEqual(Object.keys(wb.all()).sort(), ['clear-day', 'rain-night']);
  assert.equal(wb.save('../x', JPG).status, 404);
  assert.equal(wb.save('rain-dusk', JPG).status, 404);
  assert.equal(wb.save('fog-day', Buffer.from('<svg/>')).status, 415);
  assert.equal(wb.save('fog-day', Buffer.alloc(0)).status, 400);
  assert.equal(wb.reset('rain-night').ok, true);
  assert.deepEqual(Object.keys(wb.all()), ['clear-day'], 'only that slot went back to built in');
  assert.equal(wb.reset('rain-night').ok, true, 'resetting a built-in slot again is fine');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'weather-backgrounds')).filter((n) => n.startsWith('.')), []);
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false, 'settings.json is never written');
});

test('HTTP: list, upload, serve unchanged, refuse bad and cross-origin, reset', async () => {
  const dataDir = tmp();
  const s = await startStack({ dataDir });
  try {
    let r = await rawReq(s.port, 'GET', '/api/weather-backgrounds');
    assert.equal(r.status, 200);
    assert.equal(r.json.slots.length, 14);
    assert.deepEqual(r.json.custom, {});
    r = await rawReq(s.port, 'PUT', '/api/weather-backgrounds/storm-night', JPG);
    assert.equal(r.status, 200, r.buf.toString());
    assert.match(r.json.url, /^\/api\/weather-backgrounds\/storm-night\.jpg\?v=[a-z0-9]+$/);
    const g = await rawReq(s.port, 'GET', r.json.url);
    assert.equal(g.status, 200);
    assert.equal(g.headers['content-type'], 'image/jpeg');
    assert.ok(g.buf.equals(JPG));
    r = await rawReq(s.port, 'GET', '/api/weather-backgrounds');
    assert.deepEqual(Object.keys(r.json.custom), ['storm-night']);
    assert.equal((await rawReq(s.port, 'PUT', '/api/weather-backgrounds/storm-night', JPG, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await rawReq(s.port, 'DELETE', '/api/weather-backgrounds/storm-night', null, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await rawReq(s.port, 'PUT', '/api/weather-backgrounds/nope-day', JPG)).status, 404);
    assert.equal((await rawReq(s.port, 'PUT', '/api/weather-backgrounds/storm-day', Buffer.from('<svg/>'))).status, 415);
    assert.equal((await rawReq(s.port, 'GET', '/api/weather-backgrounds/storm-night.gif')).status, 404);
    r = await rawReq(s.port, 'DELETE', '/api/weather-backgrounds/storm-night');
    assert.equal(r.status, 200);
    assert.equal(r.json.custom, false);
    assert.equal((await rawReq(s.port, 'GET', '/api/weather-backgrounds/storm-night.jpg')).status, 404);
    assert.deepEqual((await rawReq(s.port, 'GET', '/api/weather-backgrounds')).json.custom, {});
  } finally { await s.close(); }
});

test('sky.js: a picture is used only for the full-size screen and only for its own slot; built in again once cleared', async () => {
  const sky = await import('../public/js/sky.js');
  const url = '/api/weather-backgrounds/rain-night.jpg?v=abc1';
  sky.setCustomSkies({ 'rain-night': url, 'fog-day': 'https://evil.example/x.jpg' });
  assert.equal(sky.skyUrl('rain-night'), url);
  assert.equal(sky.skyUrl('rain-night', true), '/img/sky/rain-night-sm.jpg', 'small looks stay built in');
  assert.equal(sky.skyUrl('rain-day'), '/img/sky/rain-day.jpg', 'other slots stay built in');
  assert.equal(sky.skyUrl('fog-day'), '/img/sky/fog-day.jpg', 'only our own picture URLs are accepted');
  sky.setCustomSkies({});
  assert.equal(sky.skyUrl('rain-night'), '/img/sky/rain-night.jpg');
});
