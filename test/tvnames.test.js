'use strict';
// TV names (v2.9.104): Settings > TVs saves a name per TV by its stable id; the Plex Now Playing room, the Home Assistant media_player
// name and the Settings list use it, and each falls back to the TV's own name. No playback or device calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { clean } = require('../lib/settings');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, movieSession } = require('./mock-plex');

const SMART = 'ac6bb0189a1e8331-com-plexapp-android';
const req = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : '';
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(Buffer.concat(c).toString()); } catch { return null; } })() }));
  });
  r.on('error', reject); r.end(data);
});

async function stack(plexOpts) {
  const plex = await startMockPlex(plexOpts);
  const fx = withLiveShape(makeStateFixtures());
  const st = (entity_id, state, attributes) => fx.entities.push({ entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' }) && fx.states.push({ entity_id, state, attributes, last_changed: '2026-11-20T23:54:00+00:00', last_updated: '2026-11-20T23:54:00+00:00', context: { id: entity_id } });
  st('media_player.chromecast', 'on', { friendly_name: 'Master Bedroom TV', device_class: 'tv' });
  st('media_player.plex_corbin93_plex_for_android_tv_living_room', 'paused', { friendly_name: 'Plex (corbin93 - Living Room)', device_class: 'tv' });
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const quiet = { log() {}, warn() {}, error() {} };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tv-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  for (let i = 0; i < 100; i += 1) {
    const ents = (await req(port, 'GET', '/api/state')).json;
    if (ents && ents.entities && ents.entities['media_player.chromecast']) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { plex, port, dataDir, async close() { await app.close(); await mock.close(); await plex.close(); } };
}
const playing = () => movieSession({ Player: { title: 'Smart TV', device: 'Smart TV', platform: 'Android', machineIdentifier: SMART, state: 'playing' } });
const plexOpts = () => ({
  sessions: [playing()],
});

test('settings keep a TV name by stable id; junk ids, empty names and markup are dropped', () => {
  const s = clean({ tvs: { names: { [`plex:${SMART}`]: '  Master  Bedroom <b>TV</b> ', 'media_player.chromecast': 'Den', 'light.x': 'No', 'plex:': 'No', 'plex:ok': '' } } });
  assert.deepEqual(s.tvs, { rooms: {}, names: { [`plex:${SMART}`]: 'Master Bedroom bTV/b', 'media_player.chromecast': 'Den' } });
  assert.deepEqual(clean({}).tvs, { names: {}, rooms: {} });
});

test('the playing TV is in the Settings list under its own name, and the Now Playing room follows the saved name', async () => {
  const s = await stack(plexOpts());
  try {
    s.plex.state.accounts = [{ id: 1, name: 'tbosley02' }];
    s.plex.state.devices = [
      { id: 30, name: 'Smart TV', platform: 'Android', clientIdentifier: SMART },
      { id: 137, name: 'Master Bedroom TV', platform: 'Android', clientIdentifier: '4c90c14baaf3beb8-com-plexapp-android' },
      { id: 5, name: 'iPhone', platform: 'iOS', clientIdentifier: 'AAAA-1111' },
    ];
    s.plex.state.history = [{ deviceID: 30, viewedAt: 3 }, { deviceID: 137, viewedAt: 2 }, { deviceID: 5, viewedAt: 1 }];
    let r = await req(s.port, 'GET', '/api/settings');
    const tvs = r.json.catalog.tvs;
    assert.equal(tvs[0].id, `plex:${SMART}`);
    assert.equal(tvs[0].def, 'Smart TV');
    assert.equal(tvs[0].state, 'playing');
    assert.equal(tvs[0].name, '');
    assert.ok(tvs.some((t) => t.id === 'plex:4c90c14baaf3beb8-com-plexapp-android' && t.def === 'Master Bedroom TV' && t.state === ''), 'a past TV is listed');
    assert.ok(!tvs.some((t) => /AAAA/.test(t.id)), 'a phone is not a TV');
    assert.ok(tvs.some((t) => t.id === 'media_player.chromecast' && t.source === 'Home Assistant'));
    assert.ok(!tvs.some((t) => /^media_player\.plex_/.test(t.id)));
    assert.equal((await req(s.port, 'GET', '/api/plex/now')).json.now.room, 'Smart TV');
    const next = { ...r.json.settings, tvs: { names: { [`plex:${SMART}`]: 'Master Bedroom' } } };
    r = await req(s.port, 'POST', '/api/settings', next);
    assert.equal(r.status, 200);
    assert.equal(r.json.catalog.tvs[0].name, 'Master Bedroom');
    assert.equal((await req(s.port, 'GET', '/api/plex/now')).json.now.room, 'Master Bedroom');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'settings.json'), 'utf8')).tvs.names[`plex:${SMART}`], 'Master Bedroom');
    // an older page that does not send tvs keeps the names
    const old = { ...r.json.settings }; delete old.tvs;
    r = await req(s.port, 'POST', '/api/settings', old);
    assert.equal(r.json.settings.tvs.names[`plex:${SMART}`], 'Master Bedroom');
    // clearing the name falls back to the player's own
    r = await req(s.port, 'POST', '/api/settings', { ...r.json.settings, tvs: { names: {} } });
    assert.equal((await req(s.port, 'GET', '/api/plex/now')).json.now.room, 'Smart TV');
  } finally { await s.close(); }
});

test('a Home Assistant TV takes the saved name in the state the pages read', async () => {
  const s = await stack(plexOpts());
  try {
    const before = (await req(s.port, 'GET', '/api/state')).json.entities['media_player.chromecast'];
    assert.ok(before);
    const cur = (await req(s.port, 'GET', '/api/settings')).json.settings;
    await req(s.port, 'POST', '/api/settings', { ...cur, tvs: { names: { 'media_player.chromecast': 'Guest Room' } } });
    assert.equal((await req(s.port, 'GET', '/api/state')).json.entities['media_player.chromecast'].name, 'Guest Room');
  } finally { await s.close(); }
});
