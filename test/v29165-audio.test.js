'use strict';
// v2.9.165 server side: SmartHome's Music playback does not need Home Assistant's Spotify entity.
// The entity may be unavailable, unknown or absent; a room start goes through the Web API and the room's Echo, Stop falls to the
// Echo, and nothing asks Home Assistant to update (poll) the entity. Without the Web API player the old rules still hold.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify } = require('../lib/mock-spotify');
const { webDevices } = require('./helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('../lib/state-fixture');
const { SCOPES } = require('../lib/spotify-web');

const SPOT = 'media_player.family_room_bosley_spotify';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

async function stack({ entity = 'unavailable', web = true, plays = true } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  let fixtures = withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES });
  if (entity === 'missing') fixtures = { ...fixtures, states: fixtures.states.filter((s) => s.entity_id !== SPOT), entities: (fixtures.entities || []).filter((x) => x.entity_id !== SPOT) };
  const mock = await startMockHa({ simulate: false, fixtures });
  const sp = await startMockSpotify();
  sp.behave.scope = SCOPES.join(' ');
  webDevices(sp, mock, { echo: true, entity: null, plays });
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v29165a-'));
  const tokenFile = path.join(dir, 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope: SCOPES.join(' ') }), { mode: 0o600 });
  const logs = [];
  const log = (m) => logs.push(String(m));
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', dataDir: dir, log: { log, warn: log, error: log }, musicOptions: { wakeWaitMs: 300, wakePollMs: 50, verifyMs: 10 },
    ...(web ? { spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl } } : {}),
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  for (let i = 0; i < 150 && !app.ha.states.get(KITCHEN); i++) await sleep(30);
  if (entity === 'unavailable') {
    for (let i = 0; i < 150 && !app.ha.states.get(SPOT); i++) await sleep(30);
    mock.setState(SPOT, { state: 'unavailable' });
    for (let i = 0; i < 150 && app.ha.states.get(SPOT).state !== 'unavailable'; i++) await sleep(30);
  }
  const url = `http://127.0.0.1:${port}`;
  const get = async (p) => { const r = await fetch(url + p); return { status: r.status, json: await r.json().catch(() => null) }; };
  const post = async (body) => { const r = await fetch(url + '/api/audio', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  return { mock, sp, app, logs, get, post, async close() { await app.close(); await mock.close(); await sp.close(); } };
}
const playlistKey = async (s) => { const r = await s.get('/api/spotify/library/playlists'); assert.ok(r.json.items.length > 1); return r.json.items.find((i) => i.title === 'Morning Run').key; };

for (const entity of ['unavailable', 'missing']) {
  test(`spotify_play to a room works through the Web API while the HA Spotify entity is ${entity}; stop reaches the Echo; HA is never asked to update the entity`, async () => {
    const s = await stack({ entity });
    try {
      const st = await s.get('/api/spotify/status');
      assert.deepEqual([st.status, st.json.connected, st.json.player], [200, true, true], 'status: connected and playback-ready');
      assert.deepEqual((await s.get('/api/spotify/web')).json, st.json, 'the older status route says the same');
      const key = await playlistKey(s);
      s.mock.calls.length = 0;
      const r = await s.post({ action: 'spotify_play', item: key, room: 'kitchen' });
      assert.deepEqual([r.status, r.json && r.json.ok], [200, true], JSON.stringify(r.json));
      assert.ok(s.sp.calls.some((c) => c.kind === 'play'), 'Spotify was told to play on the room device');
      assert.equal(s.app.ha.states.get(KITCHEN).state, 'playing');
      assert.equal(JSON.stringify(s.mock.calls).includes(SPOT), false, 'no Home Assistant call names the Spotify entity');
      assert.equal(s.mock.calls.some((c) => c.service === 'update_entity'), false);
      s.mock.calls.length = 0;
      const stop = await s.post({ action: 'stop', room: 'kitchen' });
      assert.deepEqual([stop.status, stop.json && stop.json.ok], [200, true]);
      assert.ok(s.mock.calls.length > 0, 'the Echo was told to stop (a dead Spotify entity cannot say it already stopped)');
      assert.equal(JSON.stringify(s.mock.calls).includes(SPOT), false);
    } finally { await s.close(); }
  });
}

test('with HA\'s Spotify entity unavailable and a room the Web API cannot list (the Alexa wake path), nothing asks HA to update the entity', async () => {
  const s = await stack({ entity: 'unavailable', plays: false });
  try {
    s.sp.behave.devices = [];
    const key = await playlistKey(s);
    s.mock.calls.length = 0;
    const r = await s.post({ action: 'spotify_play', item: key, room: 'kitchen' });
    assert.ok([200, 502, 504, 409].includes(r.status), `answered ${r.status}`);
    assert.equal(s.mock.calls.some((c) => c.service === 'update_entity'), false, 'no update_entity (it makes HA poll Spotify)');
    assert.equal(JSON.stringify(s.mock.calls).includes(SPOT), false);
  } finally { await s.close(); }
});

test('without SmartHome\'s Web API player the unavailable entity still fails the start with 409 (unchanged), and status says player:false', async () => {
  const s = await stack({ entity: 'unavailable', web: false });
  try {
    assert.equal((await s.get('/api/spotify/status')).json.player, false);
    assert.equal((await s.get('/api/spotify/status')).json.connected, false);
    const lib = await s.get('/api/spotify/library/playlists');
    const key = lib.json.items[0] && lib.json.items[0].key;
    if (!key) return; // the integration's browse tree is empty while the entity is down: there is nothing to start
    const r = await s.post({ action: 'spotify_play', item: key, room: 'kitchen' });
    assert.equal(r.status, 409);
  } finally { await s.close(); }
});
