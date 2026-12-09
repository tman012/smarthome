'use strict';
// v2.9.192: room photos chosen in Settings. The module (checks, versions, reset) and the HTTP path (upload, list, serve, reset),
// against the mock home. Nothing here writes data/settings.json: the mapping is the file names under <dataDir>/room-images.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRoomImages, jpegSize, MAX_BYTES } = require('../lib/room-images');
const { startStack } = require('./helpers');

const JPG = fs.readFileSync(path.join(__dirname, 'fixtures', 'room-photo-480x300.jpg'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sh-ri-'));
// A JPEG header with a chosen size (enough for the size check; not a picture).
const head = (w, h) => {
  const b = Buffer.alloc(32, 0);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xc0; b.writeUInt16BE(17, 4); b[6] = 8; b.writeUInt16BE(h, 7); b.writeUInt16BE(w, 9);
  return b;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('jpegSize reads a real JPEG and refuses anything else', () => {
  assert.deepEqual(jpegSize(JPG), { w: 480, h: 300 });
  assert.equal(jpegSize(Buffer.from('\x89PNG\r\n\x1a\n0000', 'binary')), null);
  assert.equal(jpegSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(jpegSize(JPG.subarray(0, 20)), null);
  assert.equal(jpegSize(Buffer.alloc(0)), null);
});

test('save, list, replace, reset; every check refuses bad input and leaves the folder alone', async () => {
  const dir = tmp();
  const ri = createRoomImages({ dataDir: dir });
  assert.deepEqual(ri.list(), {}, 'no folder yet: nothing custom');
  const a = ri.save('foyer', JPG);
  assert.equal(a.ok, true);
  assert.deepEqual(Object.keys(ri.list()), ['foyer']);
  assert.ok(fs.existsSync(path.join(dir, 'room-images', 'foyer.jpg')));
  assert.equal(ri.path('foyer'), path.join(dir, 'room-images', 'foyer.jpg'));
  await sleep(15);
  const b = ri.save('foyer', Buffer.concat([JPG, Buffer.from([0])]));
  assert.notEqual(a.v, b.v, 'a new photo gets a new version (cache-busting)');
  for (const bad of ['../x', 'Foyer', 'a b', '', 'x'.repeat(61), 'foyer.jpg', null]) assert.equal(ri.save(bad, JPG).ok, false, `key ${bad}`);
  assert.equal(ri.save('kitchen', Buffer.from('not a picture')).status, 415);
  assert.equal(ri.save('kitchen', head(100, 100)).status, 400, 'too small');
  assert.equal(ri.save('kitchen', head(5000, 3000)).status, 413, 'too many pixels');
  assert.equal(ri.save('kitchen', Buffer.concat([JPG, Buffer.alloc(MAX_BYTES)])).status, 413, 'too many bytes');
  assert.equal(ri.save('kitchen', Buffer.alloc(0)).status, 400);
  assert.deepEqual(Object.keys(ri.list()), ['foyer'], 'refused uploads leave nothing behind');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'room-images')), ['foyer.jpg'], 'no temp files left');
  assert.equal(ri.reset('foyer').ok, true);
  assert.deepEqual(ri.list(), {});
  assert.equal(ri.reset('foyer').ok, true, 'resetting a room that is already the default is fine');
  assert.equal(ri.path('../etc/passwd'), null);
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false, 'settings.json is never written');
});

test('HTTP: upload, list, serve with a long cache, replace, refuse bad uploads, reset', async () => {
  const dataDir = tmp();
  const s = await startStack({ dataDir });
  try {
    // The shared request helper writes strings as UTF-8, so the photo bytes go out with a raw request.
    const http = require('http');
    const raw = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: s.port, method, path: p, headers: { ...(body ? { 'Content-Type': 'image/jpeg', 'Content-Length': body.length } : {}), ...headers } }, (res) => {
        const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
      });
      r.on('error', reject);
      if (body) r.write(body);
      r.end();
    });

    let r = await s.req({ path: '/api/room-images' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.images, {});
    assert.match(r.headers['cache-control'], /no-store/);

    r = await raw('PUT', '/api/room-images/foyer', JPG);
    assert.equal(r.status, 200, r.buf.toString());
    assert.deepEqual(Object.keys(r.json.images), ['foyer']);
    const v1 = r.json.images.foyer.v;

    r = await raw('GET', '/api/room-images/foyer.jpg');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'image/jpeg');
    assert.match(r.headers['cache-control'], /max-age=31536000, immutable/);
    assert.ok(r.buf.equals(JPG), 'the served bytes are the uploaded photo');

    await sleep(15);
    r = await raw('PUT', '/api/room-images/foyer', Buffer.concat([JPG, Buffer.from([0])]));
    assert.equal(r.status, 200);
    assert.notEqual(r.json.images.foyer.v, v1, 'the version moves when the photo changes');

    // Refused uploads.
    assert.equal((await raw('PUT', '/api/room-images/kitchen', JPG, { 'Content-Type': 'image/png' })).status, 415);
    assert.equal((await raw('PUT', '/api/room-images/kitchen', Buffer.from('<svg/>'))).status, 415);
    assert.equal((await raw('PUT', '/api/room-images/kitchen', JPG, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await raw('DELETE', '/api/room-images/foyer', null, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await raw('PUT', '/api/room-images/Kitchen', JPG)).status, 404);
    assert.equal((await raw('PUT', '/api/room-images/..%2Fx', JPG)).status, 404);
    assert.equal((await raw('PUT', '/api/room-images/kitchen', Buffer.concat([JPG, Buffer.alloc(MAX_BYTES + 10)]))).status, 413);
    assert.equal((await raw('GET', '/api/room-images/kitchen.jpg')).status, 404, 'a room with no custom photo has nothing to serve');
    assert.deepEqual(Object.keys((await s.req({ path: '/api/room-images' })).json.images), ['foyer']);

    // Reset: back to the default photo.
    r = await raw('DELETE', '/api/room-images/foyer');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.images, {});
    assert.equal((await raw('GET', '/api/room-images/foyer.jpg')).status, 404);
    assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')) && /room-images|photo/i.test(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')), false, 'nothing about photos is stored in settings.json');
  } finally { await s.close(); }
});
