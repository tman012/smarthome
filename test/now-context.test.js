'use strict';
// Now Playing's album and the art tap follow the playback CONTEXT (context.uri from currently-playing): the album or playlist that
// was played, not the album Spotify files the playing track under. The context the app itself started is the fallback when
// currently-playing returns none, and it is dropped once the track is outside it. Mock Home Assistant and mock Spotify only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify, catalog } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const SPOT = 'media_player.family_room_bosley_spotify';
const TREASURY = 'The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)';
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const trackUri = (name) => { const h = crypto.createHash('sha1').update(`t${name}`).digest(); let out = ''; for (let i = 0; out.length < 22; i++) out += B62[h[i % h.length] % 62]; return `spotify:track:${out}`; };
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stack() {
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing') });
  const sp = await startMockSpotify();
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), info: (m) => logs.push(m) };
  let clock = Date.now();
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log,
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl, now: () => clock },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  await sleep(400);
  const url = `http://127.0.0.1:${port}`;
  const get = async (p) => (await fetch(`${url}${p}`)).json();
  const post = async (p, body) => (await fetch(`${url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify(body) })).status;
  const play = (track) => { mock.setState(SPOT, { state: 'playing', attributes: { media_title: track, media_artist: 'x', media_content_id: trackUri(track) } }); };
  const now = async () => { clock += 4000; return get('/api/spotify/now'); };
  const find = async (q, kind) => (await get(`/api/spotify/search?q=${encodeURIComponent(q)}`)).groups.flatMap((g) => g.items).find((i) => i.kind === kind);
  return { mock, sp, logs, get, post, play, now, find, async close() { await app.close(); await mock.close(); await sp.close(); } };
}

const TRACK = ['Midnight Drive', 'Neon Harbor'];

test('album context: Now Playing and the art tap name the album that was played, not the album the track is filed under', async () => {
  const s = await stack();
  try {
    s.play(TRACK[0]);
    s.sp.behave.playing = { track: TRACK, album: 'Midnight Atlas', context: { type: 'album', name: TREASURY } };
    const n = await s.now();
    assert.equal(n.context, 'album');
    assert.equal(n.album.title, TREASURY);
    assert.equal(n.playlist, null);
    const d = await s.get(`/api/spotify/detail/${n.album.key}`);
    assert.ok(d.ok && d.groups[0].items.length > 3, 'the art tap opens the played album');
    assert.ok(!JSON.stringify(n).includes('spotify:'), 'no uri leaves the server');
  } finally { await s.close(); }
});

test('playlist context: the playlist that was played, with the track\'s own album kept apart', async () => {
  const s = await stack();
  try {
    s.play(TRACK[0]);
    s.sp.behave.playing = { track: TRACK, album: 'Midnight Atlas', context: { type: 'playlist', name: 'Night Focus' } };
    const n = await s.now();
    assert.equal(n.context, 'playlist');
    assert.equal(n.playlist.title, 'Night Focus');
    assert.equal(n.album.title, 'Midnight Atlas');
  } finally { await s.close(); }
});

test('no context and nothing started here: the track\'s own album', async () => {
  const s = await stack();
  try {
    s.play(TRACK[0]);
    s.sp.behave.playing = { track: TRACK, album: 'Midnight Atlas', context: null };
    const n = await s.now();
    assert.equal(n.context, null);
    assert.equal(n.album.title, 'Midnight Atlas');
    assert.equal(n.playlist, null);
  } finally { await s.close(); }
});

test('app-started fallback: used when currently-playing has no context, dropped when the track is outside it', async () => {
  const s = await stack();
  try {
    const album = await s.find('time life', 'album');
    assert.equal(album.title, TREASURY);
    assert.equal(await s.post('/api/audio', { action: 'spotify_play', item: album.key }), 200);
    const inside = (await s.get(`/api/spotify/detail/${album.key}`)).groups[0].items.map((i) => i.title);
    const outside = catalog('', 50).tracks.items.map((t) => t.name).find((t) => !inside.includes(t));
    assert.ok(inside.length > 3 && outside);

    s.play(inside[1]);
    s.sp.behave.playing = { track: [inside[1], 'x'], album: TREASURY, context: null };
    let n = await s.now();
    assert.equal(n.context, 'album', 'no context from Spotify: the album this app started');
    assert.equal(n.album.title, TREASURY);

    s.play(outside);
    s.sp.behave.playing = { track: [outside, 'x'], album: 'Midnight Atlas', context: null };
    n = await s.now();
    assert.equal(n.context, null, 'a track outside it falls back to the track\'s own album');
    assert.equal(n.album.title, 'Midnight Atlas');

    s.play(inside[1]);
    n = await s.now();
    assert.equal(n.context, null, 'once dropped, it stays dropped');
  } finally { await s.close(); }
});

test('a playlist the app started is the fallback too, and a plain track start clears it', async () => {
  const s = await stack();
  try {
    const pl = await s.find('night focus', 'playlist');
    assert.equal(await s.post('/api/audio', { action: 'spotify_play', item: pl.key }), 200);
    const inside = (await s.get(`/api/spotify/detail/${pl.key}`)).groups[0].items.map((i) => i.title);
    s.play(inside[0]);
    s.sp.behave.playing = { track: [inside[0], 'x'], album: 'Midnight Atlas', context: null };
    let n = await s.now();
    assert.equal(n.context, 'playlist');
    assert.equal(n.playlist.title, 'Night Focus');

    const track = await s.find('midnight', 'track');
    assert.equal(await s.post('/api/audio', { action: 'spotify_play', item: track.key }), 200);
    s.play(inside[0]);
    n = await s.now();
    assert.equal(n.context, null);
    assert.equal(n.playlist, null);
  } finally { await s.close(); }
});

test('a stale item is never shown: when currently-playing says nothing is playing, the entity\'s old track and the context this app started give no album, playlist or track', async () => {
  const s = await stack();
  try {
    const album = await s.find('time life', 'album');
    assert.equal(await s.post('/api/audio', { action: 'spotify_play', item: album.key }), 200);
    const inside = (await s.get(`/api/spotify/detail/${album.key}`)).groups[0].items.map((i) => i.title);
    s.play(inside[1]);
    s.sp.behave.playing = null;
    s.sp.behave.nowPlayed = null;
    const n = await s.now();
    assert.deepEqual([n.track, n.album, n.playlist, n.context], [null, null, null, null]);
  } finally { await s.close(); }
});
