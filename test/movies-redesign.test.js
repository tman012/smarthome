'use strict';
// Movies redesign (mockup): Plex picture/sound flags, the Plex trailer, Continue Watching from the owner's On Deck, and art requests that
// carry a height (Plex's photo transcoder answers 400 without one).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib, qualityOf, plexTrailerOf } = require('../lib/plex-lib');

test('qualityOf reads 4K, Dolby Vision, HDR and Atmos from Plex media and streams', () => {
  const uhd = { Media: [{ videoResolution: '4k', Part: [{ Stream: [
    { streamType: 1, displayTitle: '4K DoVi/HDR10+', DOVIPresent: true, colorTrc: 'smpte2084' },
    { streamType: 2, displayTitle: 'English (TRUEHD 7.1 + Atmos)' },
  ] }] }] };
  assert.deepStrictEqual(qualityOf(uhd), { uhd: true, dv: true, hdr: true, atmos: true });
  const hd = { Media: [{ videoResolution: '1080', Part: [{ Stream: [{ streamType: 1, displayTitle: '1080p (H.264)' }, { streamType: 2, displayTitle: 'English (AC3 5.1)' }] }] }] };
  assert.deepStrictEqual(qualityOf(hd), { uhd: false, dv: false, hdr: false, atmos: false });
  assert.deepStrictEqual(qualityOf(null), { uhd: false, dv: false, hdr: false, atmos: false });
});

test('plexTrailerOf picks the first trailer extra', () => {
  assert.strictEqual(plexTrailerOf({ Extras: { Metadata: [{ subtype: 'sceneOrSample', ratingKey: '7' }, { subtype: 'trailer', ratingKey: '9' }] } }), '9');
  assert.strictEqual(plexTrailerOf({ Extras: { Metadata: [{ subtype: 'behindTheScenes', ratingKey: '7' }] } }), '');
  assert.strictEqual(plexTrailerOf({}), '');
});

function server(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); seen.push(u); handler(u, res); });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() })));
}

test('Continue Watching is movies from On Deck with progress', async (t) => {
  const up = await server((u, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/library/onDeck') res.end(JSON.stringify({ MediaContainer: { Metadata: [
      { type: 'movie', ratingKey: '11', title: 'A', year: 2001, duration: 1000, viewOffset: 250, art: '/library/metadata/11/art/1' },
      { type: 'episode', ratingKey: '12', title: 'B', duration: 1000, viewOffset: 10 },
      { type: 'movie', ratingKey: '13', title: 'C', duration: 0 },
    ] } }));
    else res.end('{}');
  });
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  const list = await plex.onDeckMovies();
  assert.deepStrictEqual(list.map((x) => [x.rk, x.title, x.progress]), [['11', 'A', 0.25]]);
  assert.match(list[0].art, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F11%2Fart%2F1&w=780$/);
});

test('art images ask the photo transcoder for a 16:9 height', async (t) => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60), Buffer.from([0xff, 0xd9])]);
  const up = await server((u, res) => {
    if (u.pathname === '/photo/:/transcode' && !u.searchParams.get('height')) { res.writeHead(400); res.end('bad'); return; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(jpg);
  });
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  const got = await plex._loadImage('/library/metadata/11/art/1', '1280');
  assert.ok(got && got.body.length);
  const tr = up.seen.find((u) => u.pathname === '/photo/:/transcode');
  assert.strictEqual(tr.searchParams.get('width'), '1280');
  assert.strictEqual(tr.searchParams.get('height'), '720');
  assert.ok(!up.seen.some((u) => u.pathname.startsWith('/library/metadata/')), 'no raw fallback');
});
