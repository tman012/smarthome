'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

function load() {
  const handlers = {};
  const cached = [];
  const fetched = [];
  const store = new Map();
  const ctx = {
    URL, Promise, Map,
    self: { location: { origin: 'https://smarthome.tflixapp.com' }, addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: {
      open: async () => ({ put: async (k, v) => { cached.push(typeof k === 'string' ? k : k.url); store.set(k, v); } }),
      match: async (k) => store.get(k),
      keys: async () => [], delete: async () => true,
    },
    fetch: async (req) => { fetched.push(typeof req === 'string' ? req : req.url); return { ok: true, redirected: false, clone() { return this; } }; },
  };
  ctx.self.caches = ctx.caches;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return { handlers, cached, fetched };
}

function dispatch(h, url, { method = 'GET', mode = 'cors' } = {}) {
  let responded = false;
  h.fetch({ request: { url, method, mode }, respondWith: (p) => { responded = true; h.last = p; } });
  return responded;
}

test('the service worker never intercepts or caches API, SSE, camera or media requests', async () => {
  const { handlers, cached, fetched } = load();
  const origin = 'https://smarthome.tflixapp.com';
  for (const p of ['/api/state', '/api/events', '/api/health', '/api/camera/camera.garage?t=1', '/api/media/media_player.x?v=1', '/api/me', '/api/service']) {
    assert.equal(dispatch(handlers, origin + p), false, p);
    assert.equal(dispatch(handlers, origin + p, { mode: 'navigate' }), false, `${p} (navigate)`);
  }
  assert.equal(dispatch(handlers, origin + '/api/service', { method: 'POST' }), false);
  assert.deepEqual(cached, []);
  assert.deepEqual(fetched, []);
});

test('the service worker does not intercept the desktop Settings page', async () => {
  const { handlers, cached, fetched } = load();
  const origin = 'https://smarthome.tflixapp.com';
  for (const p of ['/settings', '/settings.html']) {
    assert.equal(dispatch(handlers, origin + p), false, p);
    assert.equal(dispatch(handlers, origin + p, { mode: 'navigate' }), false, `${p} (navigate)`);
  }
  assert.deepEqual(cached, []);
  assert.deepEqual(fetched, []);
});

test('the shell is cached; cross-origin requests are ignored', async () => {
  const { handlers, cached } = load();
  assert.equal(dispatch(handlers, 'https://smarthome.tflixapp.com/js/app.js'), true);
  await handlers.last;
  await new Promise((r) => setImmediate(r));
  assert.ok(cached.includes('/js/app.js'));
  assert.equal(dispatch(handlers, 'https://example.com/js/app.js'), false);
  assert.equal(dispatch(handlers, 'https://smarthome.tflixapp.com/js/unknown.js'), false);
});

test('every module the app imports is in the precache list', () => {
  const dir = path.join(__dirname, '..', 'public');
  const listed = JSON.parse(src.match(/const SHELL = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(dir, 'js'))) {
    const rel = '/' + path.relative(dir, f).split(path.sep).join('/');
    if (rel === '/js/pin.js' || rel === '/js/settings.js' || rel === '/js/settings-calendar.js') continue; // the Settings page's own
    assert.ok(listed.includes(rel), `${rel} missing from SHELL`);
  }
  for (const rel of listed) assert.ok(fs.existsSync(path.join(dir, rel === '/' ? 'index.html' : rel)), `${rel} does not exist`);
});

test('manifest is installable: icons exist, standalone display', () => {
  const dir = path.join(__dirname, '..', 'public');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  const sizes = m.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(dir, i.src)), i.src);
});

test('the cache version moved past v1 so installed clients refresh', () => {
  const v = src.match(/const VERSION = '([^']+)'/)[1];
  assert.notEqual(v, 'smarthome-shell-v1');
  assert.match(v, /^smarthome-shell-v\d+$/);
  assert.ok(Number(v.split('-v')[1]) >= 2);
});

test('the service worker has no code path that stores API responses', () => {
  assert.ok(/pathname\.startsWith\('\/api\/'\)\) return/.test(src));
  assert.ok(!/\/api\//.test(src.replace(/pathname\.startsWith\('\/api\/'\)/, '')), 'no other /api/ reference');
});

test('the design assets ship, and the mock camera images do not', () => {
  const dir = path.join(__dirname, '..', 'public');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(dir).map((f) => path.relative(dir, f).split(path.sep).join('/'));
  assert.ok(files.includes('img/wallpaper-blur.jpg'));
  assert.ok(files.includes('fonts/MSR.woff2'));
  assert.ok(fs.statSync(path.join(dir, 'fonts', 'MSR.woff2')).size < 200 * 1024, 'icon font is subset');
  assert.deepEqual(files.filter((f) => /mock-cam|wallpaper-raw/i.test(f)), []);
  const jpgs = [
    'img/rooms/basement.jpg', 'img/rooms/family-room.jpg', 'img/rooms/foyer.jpg',
    'img/rooms/kids-bedroom.jpg', 'img/rooms/kitchen.jpg', 'img/rooms/living-room.jpg',
    'img/rooms/master-bedroom.jpg', 'img/rooms/nursery.jpg', 'img/rooms/office.jpg',
    'img/wallpaper-blur.jpg', 'img/weather/current-sky-bg.jpg',
    // v2.9.182 weather skies: seven conditions, day and night, full size and small
    'img/sky/clear-day.jpg', 'img/sky/clear-day-sm.jpg', 'img/sky/clear-night.jpg', 'img/sky/clear-night-sm.jpg', 'img/sky/partly-day.jpg', 'img/sky/partly-day-sm.jpg', 'img/sky/partly-night.jpg', 'img/sky/partly-night-sm.jpg', 'img/sky/cloudy-day.jpg', 'img/sky/cloudy-day-sm.jpg', 'img/sky/cloudy-night.jpg', 'img/sky/cloudy-night-sm.jpg', 'img/sky/rain-day.jpg', 'img/sky/rain-day-sm.jpg', 'img/sky/rain-night.jpg', 'img/sky/rain-night-sm.jpg', 'img/sky/snow-day.jpg', 'img/sky/snow-day-sm.jpg', 'img/sky/snow-night.jpg', 'img/sky/snow-night-sm.jpg', 'img/sky/storm-day.jpg', 'img/sky/storm-day-sm.jpg', 'img/sky/storm-night.jpg', 'img/sky/storm-night-sm.jpg', 'img/sky/fog-day.jpg', 'img/sky/fog-day-sm.jpg', 'img/sky/fog-night.jpg', 'img/sky/fog-night-sm.jpg',
    // v2.9.145 Media hub card artwork
    'img/media/music.jpg', 'img/media/movies.jpg', 'img/media/shows.jpg', 'img/media/livetv.jpg', 'img/media/sports.jpg',
    // v2.9.148 More hub card artwork
    'img/more/tvs.jpg', 'img/more/printer.jpg', 'img/more/rooms.jpg', 'img/more/christmas.jpg',
    // v2.9.167 More hub Weather card artwork
    'img/more/weather.jpg',
  ];
  assert.deepEqual(files.filter((f) => /\.(jpe?g)$/i.test(f)).sort(), jpgs.slice().sort());
  const weatherIcons = [
    'clear-day', 'clear-night', 'cloudy', 'cloudy-night', 'partly-cloudy-day', 'partly-cloudy-night',
    'rain', 'rainy-night', 'pouring', 'snow', 'snowy-rainy', 'thunderstorm', 'fog', 'wind',
  ];
  for (const name of weatherIcons) {
    assert.ok(files.includes(`img/weather/${name}.png`), `weather icon ${name}.png should ship`);
  }
});

// ---- v2.9.275: Luma's notifications on the phone ----
function pushSw(windows = []) {
  const on = {}; const shown = []; const opened = []; const links = new Map();
  const ctx = {
    URL, Promise, Map, Date, setTimeout: (f) => setTimeout(f, 5), MessageChannel: class { constructor() { this.port1 = {}; this.port2 = { postMessage: () => this.port1.onmessage() }; } },
    Response: class { constructor(b) { this.b = b; } },
    self: { location: { origin: 'https://h.test', href: 'https://h.test/sw.js' }, addEventListener: (t, fn) => { on[t] = fn; },
      registration: { showNotification: async (t, o) => { shown.push([t, o]); } }, clients: { matchAll: async () => windows, openWindow: async (u) => { opened.push(u); } } },
    caches: { open: async () => ({ put: async (k, v) => { links.set(k, JSON.parse(v.b)); } }) },
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const fire = async (type, e) => { let p; on[type]({ ...e, waitUntil: (x) => { p = x; } }); await p; };
  return { shown, opened, links, push: (d) => fire('push', { data: d === undefined ? null : { json: () => (typeof d === 'string' ? JSON.parse(d) : d) } }), click: (data) => fire('notificationclick', { notification: { data, close() {} } }) };
}

test('a push always shows a notification, with Luma\u2019s link as the phone app opens it', async () => {
  const w = pushSw();
  await w.push({ title: 'A Show added!', body: 'Tap', tag: 'tv-A Show', url: '/?modal=tv&tmdb=1399&season=2&episode=1' });
  await w.push({ title: 'A Film added!', url: '/?modal=movie&tmdb=603' });
  await w.push({ title: 'Import failed', tag: 'import-failed-abc', url: '/' });
  await w.push({ title: 'Odd', url: '/?modal=movie&tmdb=javascript' });
  await w.push('not json');
  await w.push();
  assert.deepEqual(JSON.parse(JSON.stringify(w.shown.map(([t, o]) => [t, o.data]))), [['A Show added!', { kind: 'show', tmdb: '1399' }], ['A Film added!', { kind: 'movie', tmdb: '603' }],
    ['Import failed', { page: 'activity' }], ['Odd', {}], ['SmartHome', {}], ['SmartHome', {}]]);
});

test('a tapped notification leaves its link, then brings the phone app forward or opens it; the tablet page is left alone', async () => {
  const win = (path, answers) => ({ url: `https://h.test${path}`, focused: 0, async focus() { this.focused++; }, postMessage(m, [port]) { if (answers) port.postMessage(1); } });
  const awake = win('/mobile#home', true); const tablet = win('/', true); const asleep = win('/mobile', false);
  let w = pushSw([tablet, awake]);
  await w.click({ kind: 'movie', tmdb: '603' });
  assert.equal(w.links.get('/link').tmdb, '603');
  assert.deepEqual([awake.focused, tablet.focused, w.opened.length], [1, 0, 0]);
  w = pushSw([asleep]);
  await w.click({});
  assert.deepEqual([asleep.focused, w.opened], [1, ['/mobile']]);
  w = pushSw([tablet]);
  await w.click({});
  assert.deepEqual([tablet.focused, w.opened], [0, ['/mobile']]);
});
