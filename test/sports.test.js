'use strict';
// Sports: Game Day under /gd/. A fake Game Day only; nothing real is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures } = require('../lib/state-fixture');
const { rewrite } = require('../lib/sports');

test('root paths in Game Day files move onto /gd/; remote URLs and regexes stay', () => {
  assert.equal(rewrite("fetch('/api/week?offset=1')"), "fetch('/gd/api/week?offset=1')");
  assert.equal(rewrite('<link href="/styles.css?v=1"><script src="/app.js?v=1">'), '<link href="/gd/styles.css?v=1"><script src="/gd/app.js?v=1">');
  assert.equal(rewrite('url("/fonts/G.woff2")'), 'url("/gd/fonts/G.woff2")');
  assert.equal(rewrite('{"url":"/watch/abcdef0123/index.m3u8","logo":"/watch/logo/abcdef0123"}'), '{"url":"/gd/watch/abcdef0123/index.m3u8","logo":"/gd/watch/logo/abcdef0123"}');
  assert.equal(rewrite("location.replace('/pin')"), "location.replace('/gd/pin')");
  assert.equal(rewrite("'https://a.espncdn.com/i/teamlogos/x.png'"), "'https://a.espncdn.com/i/teamlogos/x.png'");
  assert.equal(rewrite("/^\\/api\\//.test(p) && '/i/teamlogos/'"), "/^\\/api\\//.test(p) && '/i/teamlogos/'");
});

test('/gd/ proxies Game Day as a LAN owner: no cookies or Cloudflare headers upstream, none back', async () => {
  const seen = [];
  const fetchImpl = async (url, o = {}) => {
    seen.push({ url, headers: o.headers || {}, method: o.method });
    const u = new URL(url);
    if (u.pathname === '/') return new Response('<html><head><link href="/styles.css"></head><body><script src="/app.js"></script></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'gd_session=x' } });
    if (u.pathname === '/api/week') return new Response('{"games":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/pin') return new Response('', { status: 302, headers: { location: '/' } });
    return new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } });
  };
  const mock = await startMockHa({ simulate: false, fixtures: makeStateFixtures() });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, sports: require('../lib/sports').createSports({ base: 'http://gd.test', fetchImpl, log: { warn() {} } }) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  try {
    let r = await fetch(`${base}/gd`, { redirect: 'manual' });
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/gd/');
    r = await fetch(`${base}/gd/`, { headers: { 'cf-ray': 'x' }, redirect: 'manual' });
    assert.equal(r.status, 302); assert.match(r.headers.get('location'), /^\/pin\.html/);
    r = await fetch(`${base}/gd/`, { headers: { cookie: 'sh_session=secret', 'x-forwarded-for': '1.2.3.4' } });
    const html = await r.text();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.match(html, /href="\/gd\/styles\.css"/); assert.match(html, /src="\/gd\/app\.js"/); assert.match(html, /id="sh-embed"/);
    const up = seen[seen.length - 1];
    assert.equal(up.url, 'http://gd.test/');
    for (const k of Object.keys(up.headers)) assert.ok(!/cookie|cf-|forwarded|host/i.test(k), k);
    r = await fetch(`${base}/gd/pin`, { redirect: 'manual' });
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/gd/');
    r = await fetch(`${base}/gd/api/week`);
    assert.deepEqual(await r.json(), { games: [] });
    r = await fetch(`${base}/gd/sw.js`);
    assert.equal(r.status, 404);
    r = await fetch(`${base}/gd/api/rooms/fam/watch`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    r = await fetch(`${base}/gd/../server.js`);
    assert.notEqual(r.status, 200);
    r = await fetch(`${base}/`);
    assert.match(r.headers.get('content-security-policy'), /frame-src 'self'/);
  } finally { await app.close(); await mock.close(); }
});
