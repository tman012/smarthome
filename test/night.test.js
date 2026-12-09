'use strict';
// Night mode on the server: the page is served with the current mode already in <html>, sun.sun drives it,
// changes reach clients over the existing event stream, and a missing sun.sun means day.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { startStack, sse, waitFor, REMOTE_HOST } = require('./helpers');
const { makeFixtures } = require('../lib/fixtures');

const lan = { Host: '192.168.1.62:5091' };
const modeOf = (html) => (html.match(/<html[^>]*\sdata-mode="(day|night)"/) || [])[1];
const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('the page is served with the mode of sun.sun already on <html>', async () => {
  for (const [sun, want] of [['below_horizon', 'night'], ['above_horizon', 'day']]) {
    const s = await startStack({ mockOptions: {} });
    try {
      s.mock.setSun(sun);
      await waitFor(async () => (await s.req({ path: '/api/state', headers: lan })).json.mode === want);
      for (const p of ['/', '/index.html']) {
        const r = await s.req({ path: p, headers: lan });
        assert.equal(r.status, 200);
        assert.equal(modeOf(r.text), want, `${p} with ${sun}`);
        const B = (await s.req({ path: '/api/health', headers: lan })).json.build;
        assert.equal(r.text.replace(/ data-mode="(day|night)"/, ''), index.replace('<html lang="en">', `<html lang="en" data-build="${B}">`)
          .replace('href="/css/app-bg.css"', `href="/v/${B}/css/app-bg.css"`).replace('href="/css/app.css"', `href="/v/${B}/css/app.css"`).replace('href="/css/control-panel.css"', `href="/v/${B}/css/control-panel.css"`).replace('href="/css/idle-stack.css"', `href="/v/${B}/css/idle-stack.css"`).replace('src="/js/app.js"', `src="/v/${B}/js/app.js"`));
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.equal(r.headers.etag, undefined);
        assert.match(r.headers['content-type'], /^text\/html/);
        assert.equal(Number(r.headers['content-length']), r.buf.length);
      }
      const head = await s.req({ method: 'HEAD', path: '/', headers: lan });
      assert.equal(head.status, 200);
      assert.equal(head.text, '');
    } finally { await s.close(); }
  }
});

test('the first page of a fresh server start with a night sun is already night', async () => {
  const s = await startStack({ waitReady: false, mockOptions: {} });
  try {
    s.mock.setSun('night');
    await waitFor(() => s.app.ha.connected);
    assert.equal(modeOf((await s.req({ path: '/', headers: lan })).text), 'night');
  } finally { await s.close(); }
});

test('sun.sun that is missing, unavailable or unknown means day', async () => {
  const s = await startStack();
  try {
    s.mock.setSun('night');
    await waitFor(async () => modeOf((await s.req({ path: '/', headers: lan })).text) === 'night');
    s.mock.setSun('missing');
    await waitFor(async () => modeOf((await s.req({ path: '/', headers: lan })).text) === 'day');
    assert.equal((await s.req({ path: '/api/state', headers: lan })).json.mode, 'day');
    for (const v of ['night', 'unavailable', 'night', 'unknown']) {
      s.mock.setSun(v);
      const want = v === 'night' ? 'night' : 'day';
      await waitFor(async () => modeOf((await s.req({ path: '/', headers: lan })).text) === want);
    }
  } finally { await s.close(); }
});

test('a Home Assistant that never had sun.sun serves day and stays day', async () => {
  const fx = makeFixtures();
  fx.states = fx.states.filter((x) => x.entity_id !== 'sun.sun');
  const s = await startStack({ mockOptions: { fixtures: fx } });
  try {
    const st = (await s.req({ path: '/api/state', headers: lan })).json;
    assert.equal(st.mode, 'day');
    assert.ok(!st.entities['sun.sun']);
    assert.equal(modeOf((await s.req({ path: '/', headers: lan })).text), 'day');
    s.mock.setState('light.kitchen_island_lights', { state: 'on' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(modeOf((await s.req({ path: '/', headers: lan })).text), 'day');
  } finally { await s.close(); }
});

test('a mode change reaches connected clients once, and attribute-only sun updates stay quiet', async () => {
  const s = await startStack();
  try {
    s.mock.setSun('day');
    await waitFor(async () => (await s.req({ path: '/api/state', headers: lan })).json.mode === 'day');
    const seen = sse(s.port, { headers: lan, timeoutMs: 1500 });
    await new Promise((r) => setTimeout(r, 150));
    s.mock.setState('sun.sun', { attributes: { elevation: 12 } });
    s.mock.setSun('night');
    s.mock.setState('sun.sun', { attributes: { elevation: -4 } });
    s.mock.setSun('night');
    const out = await seen;
    const snap = out.events.find((e) => e.event === 'snapshot');
    assert.equal(snap.data.mode, 'day');
    assert.deepEqual(out.events.filter((e) => e.event === 'mode').map((e) => e.data), [{ mode: 'night' }]);

    const back = sse(s.port, { headers: lan, until: (e) => e.some((x) => x.event === 'mode') });
    await new Promise((r) => setTimeout(r, 150));
    s.mock.setSun('day');
    assert.deepEqual((await back).events.filter((e) => e.event === 'mode').map((e) => e.data), [{ mode: 'day' }]);

    const late = await sse(s.port, { headers: lan, timeoutMs: 300 });
    assert.equal(late.events.find((e) => e.event === 'snapshot').data.mode, 'day');
    assert.ok(!JSON.stringify(late.events).includes(s.token));
  } finally { await s.close(); }
});

test('the mode follows Home Assistant across a reconnect', async () => {
  const s = await startStack();
  try {
    s.mock.setSun('night');
    await waitFor(async () => (await s.req({ path: '/api/state', headers: lan })).json.mode === 'night');
    s.mock.dropConnections();
    await waitFor(() => !s.app.ha.connected, 2000).catch(() => {});
    await waitFor(() => s.app.ha.connected);
    assert.equal((await s.req({ path: '/api/state', headers: lan })).json.mode, 'night');
    assert.equal(modeOf((await s.req({ path: '/', headers: lan })).text), 'night');
  } finally { await s.close(); }
});

test('the remote page is gated as before and carries the mode only after sign-in', async () => {
  const s = await startStack();
  try {
    s.mock.setSun('night');
    await waitFor(async () => (await s.req({ path: '/api/state', headers: lan })).json.mode === 'night');
    const r = await s.req({ path: '/', headers: { Host: REMOTE_HOST } });
    assert.notEqual(r.status, 200);
    assert.equal(modeOf(r.text), undefined);
  } finally { await s.close(); }
});

test('the client store keeps the mode from snapshots and mode events', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'store.js'), 'utf8');
  assert.match(src, /store\.mode = s\.mode === 'night' \? 'night' : 'day'/);
  assert.match(src, /addEventListener\('mode'/);
});

function dom({ reduced = false, mode } = {}) {
  const timers = [];
  const classes = new Set();
  const root = { dataset: mode ? { mode } : {}, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  const env = {
    document: { documentElement: root },
    matchMedia: () => ({ matches: reduced }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  };
  return { env, root, classes, timers };
}

async function loadMode() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'mode.js'), 'utf8').replace(/export /g, '');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${src}\nthis.applyMode = applyMode;`, ctx);
  return ctx;
}

test('applying a mode swaps at once: no fade class, no timer, same under reduced motion', async () => {
  const { applyMode } = await loadMode();

  const a = dom({ mode: 'day' });
  applyMode('night', a.env);
  assert.equal(a.root.dataset.mode, 'night');
  assert.ok(!a.classes.has('mode-fade'));
  assert.equal(a.timers.length, 0);
  applyMode('night', a.env);
  assert.equal(a.root.dataset.mode, 'night');

  const r = dom({ mode: 'day', reduced: true });
  applyMode('night', r.env);
  assert.equal(r.root.dataset.mode, 'night');
  assert.equal(r.timers.length, 0);

  const f = dom();
  applyMode('night', f.env);
  assert.equal(f.root.dataset.mode, 'night');

  const u = dom({ mode: 'night' });
  applyMode('anything', u.env);
  assert.equal(u.root.dataset.mode, 'day');
});

test('the service worker never keeps a mode in the cached page, and the cache version moved', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.ok(Number(src.match(/const VERSION = 'smarthome-shell-v(\d+)'/)[1]) >= 5);
  const handlers = {}; const store = new Map();
  const origin = 'https://smarthome.tflixapp.com';
  const served = `<!DOCTYPE html>\n<html lang="en" data-mode="night"><head></head></html>`;
  const ctx = {
    URL, Promise, Map, Response, Headers,
    self: { location: { origin }, addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: { open: async () => ({ put: async (k, v) => { store.set(typeof k === 'string' ? k : k.url, v); } }), match: async (k) => store.get(k), keys: async () => [], delete: async () => true },
    fetch: async (req) => {
      const u = typeof req === 'string' ? req : req.url;
      const p = u.startsWith('http') ? new URL(u).pathname : u;
      return p === '/' || p === '/index.html'
        ? new Response(served, { headers: { 'Content-Type': 'text/html', 'Content-Length': String(served.length), 'Cache-Control': 'no-store' } })
        : new Response('x', { headers: { 'Content-Type': 'text/javascript' } });
    },
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);

  await new Promise((resolve) => handlers.install({ waitUntil: (p) => p.then(resolve) }));
  for (const p of ['/', '/index.html']) {
    const text = await store.get(p).text();
    assert.ok(!/data-mode/.test(text), `${p} cached without a mode`);
    assert.match(text, /<html lang="en">/);
  }
  assert.equal(await store.get('/js/app.js').text(), 'x');

  store.clear();
  let response;
  handlers.fetch({ request: { url: origin + '/', method: 'GET', mode: 'navigate' }, respondWith: (p) => { response = p; } });
  const res = await response;
  assert.match(await res.text(), /data-mode="night"/, 'the page the browser gets keeps the live mode');
  await waitFor(() => store.get('/'));
  assert.ok(!/data-mode/.test(await store.get('/').text()));
});

test('v2.9.11: the CSS and modules are served under this build only; other builds are gone', async () => {
  const s = await startStack({ mockOptions: {} });
  try {
    const B = (await s.req({ path: '/api/health', headers: lan })).json.build;
    assert.match(B, /^\d+\.\d+\.\d+-[0-9a-f]{8}$/);
    const css = await s.req({ path: `/v/${B}/css/app.css`, headers: lan });
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /^text\/css/);
    assert.equal(css.headers['cache-control'], 'private, max-age=31536000, immutable');
    assert.equal(css.text, (await s.req({ path: '/css/app.css', headers: lan })).text);
    const js = await s.req({ path: `/v/${B}/js/media.js`, headers: lan });
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /^text\/javascript/);
    for (const p of ['/v/0.0.1/css/app.css', `/v/${B}/fonts/Inter-Bold.woff2`, `/v/${B}/../server.js`, `/v/${B}/js/../../package.json`]) {
      const r = await s.req({ path: p, headers: lan });
      assert.equal(r.status, 404, p);
    }
    assert.equal((await s.req({ path: '/api/health', headers: lan })).json.build, B);
  } finally { await s.close(); }
});
