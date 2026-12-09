'use strict';
// v2.9.218: the tablet's trailer stream (GET /api/luma/trailer/<rk>) and the pure choice of the trailer's mp4.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib, trailerPartOf } = require('../lib/plex-lib');
const { createLuma } = require('../lib/luma');

const VIDEO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const clip = (rk, medias, extra = {}) => ({ ratingKey: String(rk), type: 'clip', subtype: 'trailer', title: 'Trailer', Media: medias, ...extra });
const media = (h, br, key, extra = {}) => ({ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', height: h, bitrate: br, Part: [{ key }], ...extra });

test('trailerPartOf: H.264/AAC mp4 only, best up to 720p, else the smallest; never a non-trailer or an odd path', () => {
  const k = (n, b) => `/services/iva/assets/${n}/video.mp4?fmt=4&bitrate=${b}`;
  const t = clip(7, [media(1080, 5000, k(1, 5000)), media(720, 2500, k(1, 2500)), media(270, 750, k(1, 750))]);
  assert.equal(trailerPartOf(t), k(1, 2500));
  assert.equal(trailerPartOf(clip(7, [media(1080, 5000, k(1, 5000)), media(1080, 9000, k(1, 9000))])), k(1, 5000), 'nothing at 720p or below: the smallest');
  assert.equal(trailerPartOf(clip(7, [{ ...media(720, 2500, k(1, 2500)), container: 'mkv' }])), '');
  assert.equal(trailerPartOf(clip(7, [{ ...media(720, 2500, k(1, 2500)), videoCodec: 'hevc' }])), '');
  assert.equal(trailerPartOf(clip(7, [media(720, 2500, 'http://evil.example/x.mp4')])), '');
  assert.equal(trailerPartOf(clip(7, [media(720, 2500, '/library/parts/5/6/file.mp4')])), '/library/parts/5/6/file.mp4');
  assert.equal(trailerPartOf({ ...t, subtype: 'behindTheScenes', extraType: 5 }), '');
  assert.equal(trailerPartOf({ ...t, type: 'movie' }), '');
  assert.equal(trailerPartOf(null), '');
});

async function stack({ cdnAllowed = true } = {}) {
  const hits = { plexToken: [], cdn: [] };
  const cdn = http.createServer((req, res) => {
    hits.cdn.push({ token: req.headers['x-plex-token'] || '', range: req.headers.range || '', url: req.url });
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) { const a = Number(m[1] || 0); const b = m[2] ? Number(m[2]) : VIDEO.length - 1; res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${a}-${b}/${VIDEO.length}`, 'Content-Length': String(b - a + 1) }); res.end(VIDEO.subarray(a, b + 1)); return; }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(VIDEO.length) }); res.end(VIDEO);
  });
  await new Promise((r) => cdn.listen(0, '127.0.0.1', r));
  const cdnBase = `http://127.0.0.1:${cdn.address().port}`;
  const plexSrv = http.createServer((req, res) => {
    hits.plexToken.push(req.headers['x-plex-token'] || '');
    if (req.headers['x-plex-token'] !== 'tok-secret') { res.writeHead(401); res.end(); return; }
    const u = new URL(req.url, 'http://x');
    const meta = (m) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ MediaContainer: { Metadata: [m] } })); };
    if (u.pathname === '/library/metadata/900') return meta(clip(900, [media(720, 2500, '/services/iva/assets/9/video.mp4?fmt=4&bitrate=2500')]));
    if (u.pathname === '/library/metadata/901') return meta(clip(901, [media(720, 2500, '/library/parts/5/6/file.mp4')]));
    if (u.pathname === '/library/metadata/902') return meta({ ratingKey: '902', type: 'movie', title: 'Not a trailer', Media: [media(720, 2500, '/library/parts/7/8/file.mp4')] });
    if (u.pathname === '/library/metadata/903') return meta(clip(903, [media(720, 2500, '/services/iva/assets/3/video.mp4?fmt=4&bitrate=2500')]));
    if (u.pathname === '/services/iva/assets/9/video.mp4') { res.writeHead(302, { Location: `${cdnBase}/v/clip.mp4?sig=abc` }); res.end(); return; }
    if (u.pathname === '/services/iva/assets/3/video.mp4') { res.writeHead(302, { Location: 'https://evil.example.test/steal.mp4' }); res.end(); return; }
    if (u.pathname === '/library/parts/5/6/file.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(VIDEO.length), 'Accept-Ranges': 'bytes' }); res.end(VIDEO); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => plexSrv.listen(0, '127.0.0.1', r));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trailer-'));
  const warns = [];
  const plex = createPlexLib({ url: `http://127.0.0.1:${plexSrv.address().port}`, token: 'tok-secret', cacheDir, log: { log() {}, warn(m) { warns.push(String(m)); } }, warm: false, trailerCdn: cdnAllowed ? (u) => u.origin === cdnBase : undefined });
  const luma = createLuma({ base: 'http://127.0.0.1:9', key: 'k', log: { log() {} }, plex });
  const front = http.createServer(async (req, res) => { const u = new URL(req.url, 'http://x'); if (!(await luma.handle(req, res, u.pathname.slice(9), u.search))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const get = (p, headers = {}, method = 'GET') => new Promise((ok, bad) => {
    const rq = http.request({ host: '127.0.0.1', port: front.address().port, path: p, method, headers }, (res) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c) })); });
    rq.on('error', bad); rq.end();
  });
  return { get, hits, warns, async close() { await new Promise((r) => front.close(r)); plex.close(); await new Promise((r) => plexSrv.close(r)); await new Promise((r) => cdn.close(r)); fs.rmSync(cacheDir, { recursive: true, force: true }); } };
}

test('trailer stream: an online extra is fetched with the token from Plex, then from the CDN without it, with Range support', async () => {
  const s = await stack();
  try {
    const full = await s.get('/api/luma/trailer/900');
    assert.equal(full.status, 200);
    assert.match(full.headers['content-type'], /^video\/mp4/);
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.deepEqual(full.body, VIDEO);
    const part = await s.get('/api/luma/trailer/900', { Range: 'bytes=100-199' });
    assert.equal(part.status, 206);
    assert.equal(part.headers['content-range'], `bytes 100-199/${VIDEO.length}`);
    assert.deepEqual(part.body, VIDEO.subarray(100, 200));
    assert.ok(s.hits.cdn.length >= 2);
    assert.ok(s.hits.cdn.every((h) => h.token === ''), 'the Plex token is never sent to the CDN');
    const head = await s.get('/api/luma/trailer/900', {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    for (const r of [full, part, head]) assert.ok(!JSON.stringify(r.headers).includes('tok-secret') && !r.body.includes('tok-secret'), 'no token in a response');
    assert.ok(!s.warns.join(' ').includes('tok-secret'));
  } finally { await s.close(); }
});

test('trailer stream: a file part on the Plex server streams through; a malformed Range is ignored', async () => {
  const s = await stack();
  try {
    const r = await s.get('/api/luma/trailer/901', { Range: 'bytes=0-1;evil' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, VIDEO);
  } finally { await s.close(); }
});

test('trailer stream: only trailer extras, and only the Plex server or its CDN, are ever fetched', async () => {
  const s = await stack();
  try {
    assert.equal((await s.get('/api/luma/trailer/902')).status, 404, 'a movie is not a trailer');
    assert.equal((await s.get('/api/luma/trailer/404404')).status, 404, 'unknown rating key');
    const evil = await s.get('/api/luma/trailer/903');
    assert.equal(evil.status, 502, 'a redirect to another host is refused');
    assert.equal((await s.get('/api/luma/trailer/abc')).status, 404);
    assert.equal((await s.get('/api/luma/trailer/900', {}, 'POST')).status, 404, 'GET and HEAD only');
  } finally { await s.close(); }
});

test('trailer stream: without the CDN allowed, an online extra is refused', async () => {
  const s = await stack({ cdnAllowed: false });
  try {
    assert.equal((await s.get('/api/luma/trailer/900')).status, 502);
    assert.equal(s.hits.cdn.length, 0);
  } finally { await s.close(); }
});

test('the default trailer CDN allowlist is the Internet Video Archive and its CloudFront edge over plain https only', () => {
  const { TRAILER_CDN } = require('../lib/plex-lib');
  const ok = (s) => TRAILER_CDN(new URL(s));
  assert.ok(ok('https://video.internetvideoarchive.net/a.mp4'));
  assert.ok(ok('https://dlza6g8e6iucb.cloudfront.net/a.mp4?x=1'));
  assert.ok(!ok('http://dlza6g8e6iucb.cloudfront.net/a.mp4'));
  assert.ok(!ok('https://cloudfront.net.evil.com/a.mp4'));
  assert.ok(!ok('https://evilcloudfront.net/a.mp4'));
  assert.ok(!ok('https://user@dlza6g8e6iucb.cloudfront.net/a.mp4'));
  assert.ok(!ok('https://dlza6g8e6iucb.cloudfront.net:8443/a.mp4'));
  assert.ok(!ok('https://127.0.0.1/a.mp4'));
});
