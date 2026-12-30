'use strict';
// v2.9.315: a room's A/V section and Add a TV. Luma is a fake here: no TV is contacted.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { PIN, SECRET, REMOTE_HOST } = require('./helpers');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };
const HOUSE = '203.0.113.7';

let rooms; let sent; let answer; let allow;
async function lumaFetch(url, o = {}) {
  const u = new URL(url); const p = u.pathname; const m = o.method || 'GET';
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
  const body = o.body ? JSON.parse(o.body) : undefined;
  if (m !== 'GET') { sent.push([m, p, body]); if (!allow) return json({ error: 'Sign in first' }, 401); }
  if (p === '/api/settings/rooms') return json({ rooms });
  if (p === '/api/rooms' && m === 'POST') { rooms.push({ id: 'new1', name: body.name, devices: [] }); return json({ rooms }, 201); }
  if (p === '/api/rooms/new1/connect') { if (answer.ok) rooms.find((r) => r.id === 'new1').devices = [{ id: 'd', host: body.player.host, services: [{ id: 's', type: 'plex' }] }]; return json(answer); }
  if (p === '/api/rooms/new1' && m === 'DELETE') { rooms = rooms.filter((r) => r.id !== 'new1'); return json({ rooms }); }
  if (p === '/api/rooms/new1' && m === 'PUT') return json({ rooms });
  if (p === '/api/rooms/options/ha') return json({ entities: [{ id: 'scene.tv_on', name: 'TV On' }] });
  if (p === '/api/rooms/options/harmony') return json({ ok: true, activities: ['Watch TV'], devices: ['Receiver'] });
  return json({}, 404);
}
let mock; let app; let base; let browser; let page; const errors = [];
before(async () => {
  mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, log: quiet, pin: PIN, secret: SECRET, hosts: [REMOTE_HOST],
    houseFetch: async () => new Response(`fl=1\nip=${HOUSE}\nts=1\n`), luma: createLuma({ base: 'http://luma.test', key: 'k', log: quiet, fetchImpl: lumaFetch, plex: null }) });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => { if (browser) await browser.close(); await app.close(); await mock.close(); });
beforeEach(() => { rooms = [{ id: 'r1', name: 'Living Room', devices: [{ id: 'd1', host: '192.168.1.9', services: [{ id: 's1', type: 'plex' }] }] }]; sent = []; answer = { ok: true, state: 'connected' }; allow = true; });

const post = async (path, body, headers = {}) => { const r = await fetch(`${base}/api/luma/tvsetup${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
const TV = { room: 'Office', type: 'android', host: '192.168.1.50' };

test('a TV that connects: the room is made with its name here, then connected', async () => {
  assert.deepEqual(await post('/connect', TV), [200, { ok: true, id: 'new1' }]);
  assert.deepEqual(sent, [['POST', '/api/rooms', { name: 'Office' }], ['POST', '/api/rooms/new1/connect', { port: 5555, player: { host: '192.168.1.50', platform: 'android_tv', name: 'Office TV' } }]]);
  sent = [];
  assert.equal((await post('/connect', TV))[0], 409, 'a room with a TV is left alone');
  assert.deepEqual(sent, []);
});

test('a TV that does not connect says why and leaves no empty room; Luma refusing says so', async () => {
  answer = { ok: false, state: 'unauthorized', hint: 'unauthorized' };
  const [st, j] = await post('/connect', TV);
  assert.equal(st, 502); assert.match(j.error, /Allow on the TV/);
  assert.deepEqual(rooms.map((r) => r.id), ['r1']);
  allow = false;
  assert.match((await post('/connect', TV))[1].error, /Luma didn’t allow that/);
});

test('pairing, Roku and Kodi send what Luma expects; bad input never reaches it', async () => {
  await post('/connect', { ...TV, pairPort: '37000', code: '482 913', port: '41000' });
  assert.deepEqual(sent.at(-1)[2], { port: 41000, player: { host: '192.168.1.50', platform: 'android_tv', name: 'Office TV' }, pair_port: 37000, pair_code: '482913' });
  rooms.pop(); await post('/connect', { ...TV, type: 'roku' });
  assert.deepEqual(sent.at(-1)[2], { port: 8060, player: { host: '192.168.1.50', platform: 'roku' } });
  rooms.pop(); await post('/connect', { ...TV, type: 'kodi', user: 'u', pass: 'p' });
  assert.deepEqual([sent.at(-1)[2].service, sent.at(-1)[2].port, sent.at(-1)[2].kodi_password], ['kodi', 8080, 'p']);
  sent = [];
  for (const b of [{ host: '8.8.8.8' }, { host: '192.168.1.999' }, { host: 'tv.example' }, { type: 'constructor' }, { room: '' }, { port: '99999' }, { code: '12' }]) assert.equal((await post('/connect', { ...TV, ...b }))[0], 400, JSON.stringify(b));
  assert.equal((await post('/power', { id: '../x', wake: 'homeassistant', scene: 'scene.a' }))[0], 400);
  assert.equal((await post('/power', { id: 'new1', wake: 'homeassistant', scene: 'light.a' }))[0], 400);
  assert.deepEqual(sent, []);
});

test('through the public address: only from the house, and only with the PIN', async () => {
  const http = require('http');
  const ask = (ip, cookie, path = '/connect') => new Promise((ok, bad) => {
    const r = http.request(`${base}/api/luma/tvsetup${path}`, { method: path === '/connect' ? 'POST' : 'GET', headers: { Host: REMOTE_HOST, Origin: `https://${REMOTE_HOST}`, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => ok([res.statusCode, JSON.parse(t), res.headers])); });
    r.on('error', bad); r.end(path === '/connect' ? JSON.stringify(TV) : undefined);
  });
  assert.equal((await ask(HOUSE))[0], 401);
  const cookie = await new Promise((ok) => { const r = http.request(`${base}/api/pin/login`, { method: 'POST', headers: { Host: REMOTE_HOST, Origin: `https://${REMOTE_HOST}`, 'Content-Type': 'application/json', 'CF-Connecting-IP': HOUSE } }, (res) => { res.resume(); ok(res.headers['set-cookie'][0].split(';')[0]); }); r.end(JSON.stringify({ pin: PIN })); });
  assert.equal((await ask('198.51.100.9', cookie))[0], 403);
  assert.equal((await ask('198.51.100.9', cookie, '/start?room=office'))[1].home, false);
  assert.deepEqual(sent, [], 'nothing reached Luma');
  assert.equal((await ask(HOUSE, cookie))[0], 200);
});

const room = async (key) => { await page.goto(`${base}/mobile#home`); await page.waitForFunction(() => window.__shMobile, null, { timeout: 30000 }); await page.evaluate((k) => window.__shMobile.go('smarthome', 'room', { key: k }), key); };
test('on the phone: every room has A/V; + walks through the steps, and the room then has its TV', { skip }, async () => {
  const tvs = [{ room: 'living_room', name: 'Living Room', state: 'playing', app: 'Plex', title: 'A Film', sub: '', pos: 0, dur: 0, art: '' }];
  await page.route('**/api/tvs', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, rooms: tvs }) }));
  await room('living_room');
  await page.waitForSelector('[data-room-tv="living_room"]');
  assert.match(await page.locator('[data-room-tv]').innerText(), /TV\s+A Film$/);
  assert.equal(await page.locator('[data-add-tv]').count(), 0, 'it has one');
  await room('office');
  await page.click('[data-add-tv]');
  await page.click('[data-ts="android"]');
  assert.match(await page.locator('.ts-steps').innerText(), /Wireless debugging/);
  await page.click('.ts-go');
  await page.fill('[name="host"]', '192.168.1.50');
  answer = { ok: false, hint: 'unreachable' };
  await page.click('.ts-go');
  await page.waitForFunction(() => /Couldn’t reach the TV/.test(document.querySelector('.ts-err').textContent));
  assert.equal(await page.inputValue('[name="host"]'), '192.168.1.50', 'kept, to try again');
  answer = { ok: true };
  await page.click('.ts-go');
  await page.click('[data-ts="harmony"]');
  await page.fill('[name="hub"]', '192.168.1.60');
  await page.click('.ts-go');
  await page.selectOption('[name="activity"]', 'Watch TV');
  assert.deepEqual(sent.at(-1), ['PUT', '/api/rooms/new1', { harmony_hub: '192.168.1.60', wake: 'adb' }], 'still turns on by itself until Done');
  await page.click('.ts-go');
  await page.waitForFunction(() => !document.querySelector('.ts'));
  assert.deepEqual(sent.at(-1)[2], { wake: 'harmony', harmony_hub: '192.168.1.60', harmony_activity: 'Watch TV', harmony_volume_device: '', harmony_nav_device: '' });
  await page.waitForFunction(() => !document.querySelector('[data-add-tv]') && /Ready to play/.test(document.querySelector('.rm-tv').textContent));
  assert.deepEqual(errors, []);
});
