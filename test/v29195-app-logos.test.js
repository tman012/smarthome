'use strict';
// v2.9.195: app logos (Settings > App Logos) and the app prefix / logo key on the Home tile's playing line.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { createAppLogos, sniff } = require('../lib/app-logos');
const { startStack } = require('./helpers');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sh-al-'));
function png(w = 64, h = 64) {
  // minimal valid PNG built by zlib-free approach: use a stored 1x1 and patch? Use Pillow-free encoder via canvas? Build with zlib.
  const zlib = require('zlib');
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const JPG = fs.readFileSync(path.join(__dirname, 'fixtures', 'room-photo-480x300.jpg'));

test('sniff tells PNG, JPEG and WebP apart and refuses SVG and junk', () => {
  assert.equal(sniff(png()).ext, 'png');
  assert.equal(sniff(JPG).ext, 'jpg');
  assert.equal(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniff(Buffer.from('hello')), null);
});

test('save, list, replace with another type, reset', () => {
  const dir = tmp();
  const al = createAppLogos({ dataDir: dir });
  assert.deepEqual(al.list(), {});
  assert.equal(al.save('youtube', png()).ok, true);
  assert.equal(al.list().youtube.ext, 'png');
  assert.ok(fs.existsSync(path.join(dir, 'app-logos', 'youtube.png')));
  assert.equal(al.save('youtube', JPG).ext, 'jpg');
  assert.equal(fs.existsSync(path.join(dir, 'app-logos', 'youtube.png')), false, 'the old PNG is gone after a JPEG replaces it');
  assert.equal(al.save('../x', png()).ok, false);
  assert.equal(al.save('Bad Key', png()).ok, false);
  assert.equal(al.save('plex', Buffer.from('<svg/>')).status, 415);
  al.reset('youtube');
  assert.deepEqual(al.list(), {});
});

test('HTTP: list with seeded apps, upload, serve with type and long cache, refuse SVG and cross-origin, reset', async () => {
  const dataDir = tmp();
  const s = await startStack({ dataDir });
  const http = require('http');
  const raw = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, method, path: p, headers: { ...(body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {}), ...headers } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
  try {
    let r = await raw('GET', '/api/app-logos');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.logos, {});
    const names = r.json.apps.map((a) => a.name);
    for (const n of ['Plex', 'Plezy', 'YouTube', 'Kodi', 'TiviGlass', 'VLC', 'Netflix', 'Disney+', 'Hulu', 'Prime Video', 'Max', 'YouTube TV', 'Spotify']) assert.ok(names.includes(n), `seed has ${n}`);
    const P = png();
    r = await raw('PUT', '/api/app-logos/youtube', P, { 'Content-Type': 'image/png' });
    assert.equal(r.status, 200, r.buf.toString());
    assert.equal(r.json.logos.youtube.ext, 'png');
    r = await raw('GET', '/api/app-logos/youtube.png');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'image/png');
    assert.match(r.headers['cache-control'], /immutable/);
    assert.ok(r.buf.equals(P), 'PNG bytes, transparency included, are served unchanged');
    assert.equal((await raw('GET', '/api/app-logos/youtube.jpg')).status, 404);
    assert.equal((await raw('PUT', '/api/app-logos/plex', Buffer.from('<svg onload="alert(1)"/>'))).status, 415);
    assert.equal((await raw('PUT', '/api/app-logos/plex', P, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await raw('DELETE', '/api/app-logos/youtube', null, { Origin: 'http://evil.example' })).status, 403);
    r = await raw('DELETE', '/api/app-logos/youtube');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.logos, {});
  } finally { await s.close(); }
});

test('app keys: HA app ids and names map to the logo keys', async () => {
  const { appKeyFor } = await load('app-logos.js');
  assert.equal(appKeyFor('YouTube'), 'youtube');
  assert.equal(appKeyFor('com.google.android.youtube.tv'), 'youtube');
  assert.equal(appKeyFor('', '2C6A6E3D'), 'youtube');
  assert.equal(appKeyFor('YouTube TV'), 'youtube_tv');
  assert.equal(appKeyFor('Plex'), 'plex');
  assert.equal(appKeyFor('com.edde746.plezy'), 'plezy');
  assert.equal(appKeyFor('org.videolan.vlc'), 'vlc');
  assert.equal(appKeyFor('Disney+'), 'disney_plus');
  assert.equal(appKeyFor('Prime Video'), 'prime_video');
  assert.equal(appKeyFor('Some New App'), 'some_new_app');
  assert.equal(appKeyFor('com.unknown.pkg'), '');
});

test('playing line: the app label is the prefix; a Plex library title is labeled Plex', async () => {
  const { nowPlayingFor } = await load('room-media.js');
  const mp = (id, state, attrs = {}, name = id) => ({ id, domain: 'media_player', name, state, attrs });
  const ids = ['media_player.android_tv_192_168_1_126', 'media_player.shield_2'];
  const ents = {
    'media_player.android_tv_192_168_1_126': mp(ids[0], 'playing', { device_class: 'tv', app_name: 'YouTube', app_id: 'com.google.android.youtube.tv' }),
    'media_player.shield_2': mp(ids[1], 'playing', { app_name: 'YouTube', media_title: 'Teen Lifeguard\u2019s Sick Sexual Secret EXPOSED', media_content_type: 'video' }, 'SHIELD'),
  };
  const r = nowPlayingFor({ ids, entities: ents, roomKey: 'family_room', roomName: 'Family Room' });
  assert.equal(r.title, 'Teen Lifeguard\u2019s Sick Sexual Secret EXPOSED');
  assert.equal(r.appLabel, 'YouTube');
  assert.equal(r.appKey, 'youtube');
  const movie = { title: 'Elf', state: 'playing', roomKey: 'family_room' };
  const p = nowPlayingFor({ ids, entities: ents, roomKey: 'family_room', roomName: 'Family Room', movie });
  assert.equal(p.title, 'Elf');
  assert.equal(p.appLabel, 'Plex');
  assert.equal(p.appKey, 'plex');
});
