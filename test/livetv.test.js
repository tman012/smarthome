'use strict';
// The Live TV proxy (/api/tv/*): only the Live TV app's popup routes pass, nothing private goes upstream, remote needs the PIN.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createLiveTv } = require('../lib/livetv');

async function upstream() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: b });
      if (req.url.startsWith('/stream/')) { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\nseg_00001.ts?t=x\n'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { seen, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}
async function front(tv) {
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!(await tv.handle(req, res, u.pathname.slice(7), u.search))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, close: () => new Promise((r) => srv.close(r)) };
}
const call = (port, path, opts = {}) => new Promise((ok, bad) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: b })); });
  req.on('error', bad); if (opts.body) req.write(opts.body); req.end();
});

test('allowlisted routes reach the Live TV app; anything else is refused before it goes upstream', async () => {
  const up = await upstream(); const f = await front(createLiveTv({ base: up.base, log: { log() {} } }));
  try {
    for (const p of ['/api/tv/groups', '/api/tv/now?group=USA%20Premium&limit=5', '/api/tv/guide?group=x&from=1&to=2&offset=0&limit=40', '/api/tv/search?q=espn', '/api/tv/home?group=x', '/api/tv/program/123', '/api/tv/alts/0123456789', '/api/tv/play/0123456789', '/api/tv/rooms']) {
      const r = await call(f.port, p); assert.equal(r.status, 200, p); assert.equal(JSON.parse(r.body).url, p.replace('/api/tv', '/api'));
    }
    const s = await call(f.port, '/api/tv/stream/0123456789/index.m3u8?t=a.b&b=low');
    assert.equal(s.status, 200); assert.match(s.body, /seg_00001\.ts/);
    assert.equal(up.seen.at(-1).url, '/stream/0123456789/index.m3u8?t=a.b&b=low');
    const n = up.seen.length;
    for (const [p, m] of [['/api/tv/refresh', 'POST'], ['/api/tv/guest-pins', 'GET'], ['/api/tv/shares', 'GET'], ['/api/tv/share/0123456789', 'POST'], ['/api/tv/probe/0123456789', 'GET'], ['/api/tv/../api/groups', 'GET'], ['/api/tv/stream/0123456789/../../x', 'GET'], ['/api/tv/groups', 'POST']]) {
      const r = await call(f.port, p, { method: m }); assert.ok(r.status === 404 || r.status === 400, `${m} ${p} -> ${r.status}`);
    }
    assert.equal((await call(f.port, '/api/tv/search?q=a;b')).status, 400);
    assert.equal(up.seen.length, n);
  } finally { await f.close(); await up.close(); }
});

test('Watch on TV passes only the channel id; cookies and forwarded headers never go upstream', async () => {
  const up = await upstream(); const f = await front(createLiveTv({ base: up.base, log: { log() {} } }));
  try {
    const h = { 'Content-Type': 'application/json', Cookie: 'sh_session=secret', 'CF-Connecting-IP': '1.2.3.4', 'X-Forwarded-For': '1.2.3.4' };
    const r = await call(f.port, '/api/tv/rooms/family-room/watch', { method: 'POST', headers: h, body: JSON.stringify({ channelId: '0123456789', extra: 'x' }) });
    assert.equal(r.status, 200);
    const last = up.seen.at(-1);
    assert.equal(last.url, '/api/rooms/family-room/watch'); assert.deepEqual(JSON.parse(last.body), { channelId: '0123456789' });
    for (const k of ['cookie', 'cf-connecting-ip', 'x-forwarded-for', 'cf-ray']) assert.equal(last.headers[k], undefined, k);
    assert.equal((await call(f.port, '/api/tv/rooms/family-room/watch', { method: 'POST', headers: h, body: '{"channelId":"nope"}' })).status, 400);
    await call(f.port, '/api/tv/groups', { headers: h });
    assert.equal(up.seen.at(-1).headers.cookie, undefined);
  } finally { await f.close(); await up.close(); }
});

test('Live TV unreachable: a quick 502, no hang', async () => {
  const f = await front(createLiveTv({ base: 'http://127.0.0.1:1', log: { log() {} } }));
  try { const r = await call(f.port, '/api/tv/groups'); assert.equal(r.status, 502); } finally { await f.close(); }
});

test('the opening reads are kept a short while, tried twice, and a recent answer covers a Live TV app that does not answer', async () => {
  let n = 0; let down = false;
  const fetchImpl = async (url) => {
    n += 1;
    if (down) throw new Error('down');
    if (n === 1) return new Response('{}', { status: 502 });
    return new Response(JSON.stringify({ groups: [{ name: 'G' }], n }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const f = await front(createLiveTv({ base: 'http://tv', log: { log() {} }, fetchImpl }));
  try {
    const a = await call(f.port, '/api/tv/groups');
    assert.equal(a.status, 200); assert.equal(JSON.parse(a.body).n, 2, 'a 5xx is tried once more');
    const b = await call(f.port, '/api/tv/groups');
    assert.equal(JSON.parse(b.body).n, 2); assert.equal(n, 2, 'kept');
    down = true;
    const realNow = Date.now; Date.now = () => realNow() + 6 * 60e3;
    try { const c = await call(f.port, '/api/tv/groups'); assert.equal(c.status, 200); assert.equal(JSON.parse(c.body).n, 2, 'the recent answer when the app is down'); } finally { Date.now = realNow; }
    Date.now = () => realNow() + 40 * 60e3;
    try { assert.equal((await call(f.port, '/api/tv/groups')).status, 502); } finally { Date.now = realNow; }
  } finally { await f.close(); }
});
