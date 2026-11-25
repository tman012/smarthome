'use strict';
// The popup's idle library when the Spotify entity is idle (no Connect session, no BROWSE_MEDIA): his playlists come from the Web
// API (me/playlists, needs playlist-read-private), else from the integration's browse tree, else the popup is told to show a
// Connect row. A start from that state asks the Echo by name. Mock Home Assistant, mock Spotify; nothing real is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify, MOCK_DEVICES, spotifyId } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

async function stack({ mode = 'shell', web = 'connected', configured = true, noScope = false, audioOptions = null } = {}) {
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(makeStateFixtures()), mode) });
  const sp = await startMockSpotify();
  sp.behave.noPlaylistScope = noScope;
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'idle-')), 'spotify.json');
  if (web === 'connected') fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), info: (m) => logs.push(m) };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log, ...(audioOptions ? { audioOptions } : {}),
    ...(configured ? { spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl } } : {}),
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 400));
  const url = `http://127.0.0.1:${port}`;
  const get = async (p) => (await fetch(`${url}${p}`)).json();
  const post = async (p, body) => { const r = await fetch(`${url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  return { mock, sp, logs, get, post, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

test('idle entity, signed in with the playlist scope: his playlists come from the Web API, by key, with art through the server', async () => {
  const s = await stack();
  try {
    const lib = await s.get('/api/spotify/library');
    assert.deepEqual(lib.sections, [{ id: 'playlists', title: 'Playlists' }]);
    assert.equal(lib.connect, false);
    const pl = await s.get('/api/spotify/library/playlists');
    assert.deepEqual(pl.items.slice(0, 3).map((i) => i.title), ['Morning Run', 'Night Focus', 'Sam Midnight Followed']);
    assert.ok(pl.items.every((i) => /^[0-9a-f]{12}$/.test(i.key) && i.kind === 'playlist'));
    assert.ok(pl.items.every((i) => !i.thumb || /^\/api\/spotify\/thumb\/[0-9a-f]{12}$/.test(i.thumb)));
    assert.ok(!JSON.stringify(pl).includes('spotify:'), 'no uri leaves the server');
    assert.ok(s.sp.calls.some((c) => c.kind === 'me-playlists'));
    assert.equal(s.mock.browseCalls.length, 0, 'no Home Assistant browse needed');
  } finally { await s.close(); }
});

test('a token without playlist-read-private (403): no Web API playlists, and with nothing browsable the popup is told to show a Connect row', async () => {
  const s = await stack({ noScope: true });
  try {
    const lib = await s.get('/api/spotify/library');
    assert.deepEqual(lib.sections, []);
    assert.equal(lib.connect, true);
    assert.deepEqual((await s.get('/api/spotify/library/playlists')).items, []);
    assert.equal(s.sp.calls.filter((c) => c.kind === 'me-playlists').length, 1, 'asked once, then remembered');
    assert.ok(s.logs.some((l) => /playlists unavailable \(api_failed 403\)/.test(l)));
    assert.ok(!s.logs.join('\n').includes('refresh-') && !s.logs.join('\n').includes('access-'), 'no token in the log');
  } finally { await s.close(); }
});

test('a token without the scope but a browsable entity: the integration\'s own playlists, no Connect row', async () => {
  const s = await stack({ mode: 'playing', noScope: true });
  try {
    const lib = await s.get('/api/spotify/library');
    assert.ok(lib.sections.some((x) => x.id === 'playlists'));
    assert.equal(lib.connect, false);
    assert.deepEqual((await s.get('/api/spotify/library/playlists')).items.slice(0, 3).map((i) => i.title), ['Morning Run', 'Dinner Party', 'Rainy Day']);
  } finally { await s.close(); }
});

test('configured but not signed in, entity idle: a Connect row; not configured: nothing at all', async () => {
  const a = await stack({ web: 'off' });
  try {
    assert.deepEqual(await a.get('/api/spotify/library'), { ok: true, sections: [], connect: true });
    assert.equal(a.sp.calls.some((c) => c.kind === 'me-playlists'), false, 'no Spotify call without a sign-in');
  } finally { await a.close(); }
  const b = await stack({ web: 'off', configured: false });
  try {
    assert.deepEqual(await b.get('/api/spotify/library'), { ok: true, sections: [], connect: false });
  } finally { await b.close(); }
});

test('starting one of those playlists: a listed Echo is played by the exact URI with no Alexa; an unlisted one gets only "play Spotify", then fails fast with a stop; no title is ever spoken', async () => {
  const s = await stack({ audioOptions: { deviceWaitMs: 300, identityMs: 300 } });
  try {
    const pl = (await s.get('/api/spotify/library/playlists')).items;
    s.mock.setState('media_player.everywhere_2', { state: 'idle' });
    s.sp.behave.devices = MOCK_DEVICES;
    s.sp.behave.onPlay = ({ device }) => s.mock.setState('media_player.family_room_bosley_spotify', { state: 'playing', attributes: { source: device } });
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: pl[0].key, room: 'living_room' });
    assert.equal(r.status, 200);
    assert.equal(s.mock.calls.some((c) => c.domain === 'alexa_devices'), false, 'a listed device needs no Alexa');
    const put = s.sp.calls.find((c) => c.kind === 'play');
    assert.equal(put.body.context_uri, `spotify:playlist:${spotifyId('pMorning Run')}`);
    s.sp.behave.devices = [];
    s.mock.calls.length = 0;
    const f = await s.post('/api/audio', { action: 'spotify_play', item: pl[1].key, room: 'living_room' });
    assert.equal(f.status, 502);
    const texts = s.mock.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.data.text_command);
    assert.deepEqual(texts, ['play Spotify', 'stop']);
    assert.doesNotMatch(JSON.stringify(s.mock.calls), /Night Focus|Morning Run/);
    assert.equal((await s.post('/api/audio', { action: 'spotify_play', item: 'abcdefabcdef', room: 'living_room' })).status, 400, 'an unknown key is refused');
  } finally { await s.close(); }
});
