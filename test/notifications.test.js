'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createNotifications, itemId } = require('../lib/notifications');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');

const nowSec = Math.floor(Date.now() / 1000);
const movie = (rk, title, agoSec, year = '2026') => ({
  kind: 'movie', rk: String(rk), title, sub: year, poster: `/api/luma/img/plex?rk=${rk}`, addedAt: nowSec - agoSec,
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sh-notes-'));
}

test('seed takes up to 3 Newly Released movies from the last 48 hours', () => {
  const dir = tmpDir();
  const n = createNotifications({ dataDir: dir, log: { log() {}, warn() {}, error() {} } });
  const added = n.addReleased([
    movie(11, 'Way of the Warrior Kid', 3600),
    movie(22, 'Clayface', 7200),
    movie(33, 'Older Hit', 60 * 60 * 49),
    movie(44, 'Fresh Three', 100),
    movie(55, 'Fresh Four', 50),
  ], Date.now(), { seed: true });
  assert.equal(added, 3);
  const items = n.list();
  assert.equal(items.length, 3);
  assert.ok(items.every((it) => it.type === 'released' && it.tag === 'Newly Released' && it.read === false));
  assert.ok(!items.some((it) => it.id === 'released:33'), 'older than 48h is not seeded');
  assert.equal(items[0].id, 'released:55');
  assert.equal(n.unreadCount(), 3);
});

test('later refreshes add only new IDs and never re-add a read or seen movie', () => {
  const dir = tmpDir();
  const n = createNotifications({ dataDir: dir, log: { log() {}, warn() {}, error() {} } });
  n.addReleased([movie(11, 'Way of the Warrior Kid', 3600)], Date.now(), { seed: true });
  assert.equal(n.unreadCount(), 1);
  n.markRead('released:11');
  assert.equal(n.unreadCount(), 0);
  const again = n.addReleased([movie(11, 'Way of the Warrior Kid', 3600), movie(22, 'Clayface', 100)], Date.now());
  assert.equal(again, 1);
  const items = n.list();
  assert.equal(items.length, 2);
  assert.equal(items.find((it) => it.id === 'released:11').read, true);
  assert.equal(items.find((it) => it.id === 'released:22').read, false);
  assert.equal(n.addReleased([movie(11, 'Way of the Warrior Kid', 3600), movie(22, 'Clayface', 100)], Date.now()), 0);
});

test('the store survives a restart via notifications.json', () => {
  const dir = tmpDir();
  const a = createNotifications({ dataDir: dir, log: { log() {}, warn() {}, error() {} } });
  a.addReleased([movie(11, 'Way of the Warrior Kid', 3600)], Date.now(), { seed: true });
  a.markRead('released:11');
  const b = createNotifications({ dataDir: dir, log: { log() {}, warn() {}, error() {} } });
  const items = b.list();
  assert.equal(items.length, 1);
  assert.equal(items[0].read, true);
  assert.equal(b.addReleased([movie(11, 'Way of the Warrior Kid', 3600)], Date.now()), 0);
  assert.ok(fs.existsSync(path.join(dir, 'notifications.json')));
});

test('item ids and the released action point at the Plex rating key', () => {
  assert.equal(itemId('released', '12345'), 'released:12345');
  const dir = tmpDir();
  const n = createNotifications({ dataDir: dir, log: { log() {}, warn() {}, error() {} } });
  n.addReleased([movie(987, 'A Title', 10)], Date.now(), { seed: true });
  const it = n.list()[0];
  assert.deepEqual(it.action, { kind: 'movie', rk: '987' });
  assert.ok(it.art.includes('987'));
});

test('GET /api/notifications and POST /api/notifications/read mark one or all', async () => {
  const dir = tmpDir();
  const plex = {
    releasedMovies: async () => [movie(11, 'Way of the Warrior Kid', 3600), movie(22, 'Clayface', 1800)],
  };
  const mock = await startMockHa({ simulate: false });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir: dir, plex,
    log: { log() {}, warn() {}, error() {} }, seedSettings: false,
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const get = (p) => new Promise((resolve, reject) => {
    http.get(base + p, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
    }).on('error', reject);
  });
  const post = (p, body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
    });
    req.on('error', reject);
    req.end(data);
  });
  try {
    const first = await get('/api/notifications');
    assert.equal(first.status, 200);
    assert.equal(first.json.ok, true);
    assert.equal(first.json.unread, 2);
    assert.equal(first.json.items.length, 2);
    assert.ok(first.json.items.every((it) => it.type === 'released' && it.read === false));
    const one = await post('/api/notifications/read', { id: first.json.items[0].id });
    assert.equal(one.status, 200);
    assert.equal(one.json.marked, 1);
    assert.equal(one.json.unread, 1);
    const all = await post('/api/notifications/read', { all: true });
    assert.equal(all.status, 200);
    assert.equal(all.json.unread, 0);
    assert.deepEqual(all.json.items, []);
    const again = await get('/api/notifications');
    assert.equal(again.json.unread, 0);
  } finally {
    await app.close();
    await mock.close();
  }
});

after(() => {});
