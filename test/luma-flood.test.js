'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createLuma } = require('../lib/luma');

async function front(l) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!(await l.handle(req, res, u.pathname.slice(9), u.search))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, close: () => new Promise((r) => srv.close(r)) };
}
const call = (port, path) => new Promise((ok, bad) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => {
      const b = Buffer.concat(c); let j = null; try { j = JSON.parse(b.toString()); } catch { /* */ }
      ok({ status: res.statusCode, json: j });
    });
  });
  req.on('error', bad); req.end();
});

test('genres is cached and never calls /api/library/genres, even when that path 404s and the client retries', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.headers['x-api-key'] !== 'k3y') { res.writeHead(401); res.end('{}'); return; }
    if (req.url === '/api/home/libraries') {
      // a bloated list (the historical flood looked like one request per title)
      const libraries = Array.from({ length: 80 }, (_, i) => ({ title: `Lib ${i}`, type: 'movie', source: 'plex' }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ libraries })); return;
    }
    if (req.url.startsWith('/api/library/genres')) { res.writeHead(404); res.end('{}'); return; }
    if (req.url.startsWith('/api/library/browse')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ movies: [], total: 0, genres: ['Comedy', 'Drama'] })); return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const l = createLuma({ base: `http://127.0.0.1:${srv.address().port}`, key: 'k3y', log: { log() {} } });
  const f = await front(l);
  try {
    const a = await Promise.all(Array.from({ length: 40 }, () => call(f.port, '/api/luma/genres')));
    assert.ok(a.every((r) => r.status === 200));
    assert.deepEqual(a[0].json.genres, ['Comedy', 'Drama']);
    const genreHits = seen.filter((u) => u.startsWith('/api/library/genres')).length;
    const browseHits = seen.filter((u) => u.startsWith('/api/library/browse')).length;
    assert.equal(genreHits, 0, `must not call /api/library/genres (got ${genreHits})`);
    assert.ok(browseHits <= 8, `browse for genres should be tiny, got ${browseHits}`);
    assert.ok(seen.length < 30, `total luma hits ${seen.length} should stay small`);
  } finally {
    await f.close();
    await new Promise((r) => srv.close(r));
  }
});

test('4xx from Luma is not retried in a tight loop; later calls back off', async () => {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/api/library/search')) { hits += 1; res.writeHead(404); res.end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const l = createLuma({ base: `http://127.0.0.1:${srv.address().port}`, key: 'k3y', log: { log() {} } });
  const f = await front(l);
  try {
    for (let i = 0; i < 20; i += 1) await call(f.port, '/api/luma/search?q=movie');
    assert.ok(hits <= 2, `404 search should back off, got ${hits} upstream hits`);
  } finally {
    await f.close();
    await new Promise((r) => srv.close(r));
  }
});
