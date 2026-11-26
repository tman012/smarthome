'use strict';
// Moving what is playing to another room, and the album behind the art. Mock Home Assistant and mock Spotify only.
//  - Connect to Connect (Family Room to Kitchen) is select_source and a verified transfer, nothing re-issued.
//  - A target that is not a Connect device (Everywhere) is re-issued by name through the Alexa route with the Denon prepared, after
//    the old device is stopped; an unavailable Everywhere entity, or a transfer that never plays, is a failure, not silence.
//  - /api/spotify/now gives the playing album (or the playlist it plays from) as keys the detail view opens.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startMockSpotify, spotifyId } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const SPOT = 'media_player.family_room_bosley_spotify';
const DOT = 'media_player.family_room_echo_dot';
const LIVING = 'media_player.family_room_echo';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const DENON = 'media_player.denon_avr_s760h';
const EVERY = 'media_player.everywhere_2';
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const trackUri = (name) => { const h = crypto.createHash('sha1').update(`t${name}`).digest(); let out = ''; for (let i = 0; out.length < 22; i++) out += B62[h[i % h.length] % 62]; return `spotify:track:${out}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

const ROOM_SOURCES = ['Living Room Echo', 'Family room Echo Dot', 'Kitchen Echo Show 10', 'Denon AVR-S760H'];

async function stack({ everywhere = true, issuerOnly = false, echoStartMs, spotifyPlays, sources = ROOM_SOURCES, paused = false, denon = 'on' } = {}) {
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing'), ...(echoStartMs !== undefined ? { echoStartMs } : {}), ...(issuerOnly ? { everywhereIssuerOnly: true } : {}), ...(spotifyPlays !== undefined ? { spotifyPlays } : {}) });
  const sp = await startMockSpotify();
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switch-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  // Everywhere is a device in the Web API list; a transfer to it starts the group the way Alexa's group does (all Echos, the issuer
  // alone, or nothing at all, per the options).
  sp.behave.devices = [['Everywhere', 'Speaker']];
  sp.behave.onPlay = ({ device }) => {
    if (device !== 'Everywhere' || echoStartMs === -1) return;
    const ids = issuerOnly ? [LIVING] : [LIVING, DOT, KITCHEN, 'media_player.office_show_2', 'media_player.study'];
    for (const id of ids) mock.setState(id, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', supported_features: 5644 | 16384 | 1 | 32 } });
    if (!issuerOnly) mock.setState(SPOT, { state: 'playing', attributes: { source: 'Everywhere' } });
  };
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), info: (m) => logs.push(m) };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log,
    audioOptions: { verifyMs: 700, retryMs: 40, receiverMs: 1500, windowMs: 3000, webVerifyMs: 1500, deviceWaitMs: 400, identityMs: 300 },
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  await sleep(400);
  if (everywhere) mock.setState(EVERY, { state: 'idle' });
  if (sources) mock.setState(SPOT, { attributes: { source_list: sources } });
  mock.setState(DOT, { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', supported_features: 5644 | 16384 | 1 | 32 } });
  mock.setState(SPOT, { state: paused ? 'paused' : 'playing', attributes: { source: 'Family room Echo Dot', media_title: 'Midnight City', media_artist: 'M83', media_content_id: trackUri('Midnight Drive') } });
  if (denon === 'off') mock.setState(DENON, { state: 'off', attributes: { source: undefined, volume_level: undefined } });
  await sleep(300);
  const url = `http://127.0.0.1:${port}`;
  const get = async (p) => (await fetch(`${url}${p}`)).json();
  const post = async (p, body) => { const r = await fetch(`${url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const names = () => s.mock.calls.map((c) => `${c.domain}.${c.service}`);
  const texts = () => s.mock.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.data.text_command);
  const s = { mock, sp, logs, get, post, names, texts, async close() { await app.close(); await mock.close(); await sp.close(); } };
  return s;
}

test('Family Room to Kitchen: select_source to the Kitchen Connect device and nothing re-issued; it answers playing once the target is the real source', async () => {
  const s = await stack();
  try {
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'kitchen' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, playing: true });
    assert.deepEqual(s.mock.calls.map((c) => `${c.domain}.${c.service}${c.data.source ? `:${c.data.source}` : ''}`), ['media_player.select_source:Kitchen Echo Show 10']);
    assert.equal(s.mock.states.get(SPOT).attributes.source, 'Kitchen Echo Show 10');
    assert.deepEqual(s.texts(), [], 'no Alexa command, no play_media: the playback itself moves');
  } finally { await s.close(); }
});

test('a transfer that never plays on the target answers Not playing (Failed in the UI) and the real state is untouched', async () => {
  const s = await stack({ paused: true, spotifyPlays: false });
  try {
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'kitchen' });
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'Not playing');
    assert.notEqual(s.mock.states.get(SPOT).state, 'playing');
    assert.equal(s.mock.states.get(KITCHEN).state === 'playing', false);
  } finally { await s.close(); }
});

test('Everywhere with its entity available: the old device is stopped first, the Denon is put on CBL/SAT, then the listed Everywhere device is transferred to; no title is ever spoken', async () => {
  const s = await stack({ denon: 'off' });
  try {
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 200);
    const names = s.names();
    const pause = names.indexOf('media_player.media_pause');
    const stop = s.texts().indexOf('stop');
    const turnOn = names.indexOf('media_player.turn_on');
    const source = s.mock.calls.findIndex((c) => c.service === 'select_source' && c.data.entity_id === DENON);
    assert.ok(pause >= 0 && stop >= 0, 'Spotify paused and the playing Echo stopped');
    assert.ok(turnOn >= 0 && source > turnOn, 'Denon on, then CBL/SAT');
    assert.equal(s.mock.calls.find((c) => c.service === 'select_source' && c.data.entity_id === DENON).data.source, 'CBL/SAT');
    assert.equal(s.mock.calls.some((c) => c.service === 'select_source' && c.data.entity_id === SPOT), false, 'a listed device is not asked for through the entity');
    assert.deepEqual(s.texts(), ['stop'], 'no wake and no title: the only Alexa text is the stop of the old device');
    assert.equal(s.sp.calls.filter((c) => c.kind === 'transfer').length, 1);
    await sleep(300);
    assert.equal(s.mock.states.get(KITCHEN).state, 'playing', 'the group really started');
  } finally { await s.close(); }
});

test('Everywhere when the Spotify entity does list it as a device: the same Play To transfer, with the Denon prepared, verified on the real state', async () => {
  const s = await stack({ sources: [...ROOM_SOURCES, 'Everywhere'], denon: 'off' });
  try {
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 200);
    assert.deepEqual(s.mock.calls.map((c) => `${c.service}:${c.data.source || ''}`), ['turn_on:', 'select_source:CBL/SAT', 'select_source:Everywhere']);
    assert.equal(s.mock.states.get(SPOT).attributes.source, 'Everywhere');
  } finally { await s.close(); }
});

test('Everywhere not in the device list: Alexa is asked to play the current playlist on Spotify everywhere, and the group starts', async () => {
  const s = await stack();
  try {
    s.sp.behave.devices = [];
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: { type: 'playlist', name: 'Night Focus' } };
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 200);
    assert.deepEqual(s.texts().filter((t) => t !== 'stop'), ['play Night Focus on Spotify everywhere']);
    assert.doesNotMatch(s.texts().join(' '), /Midnight Drive|Midnight Atlas|spotify:/);
    const playing = [LIVING, DOT, KITCHEN, 'media_player.office_show_2', 'media_player.study'].filter((id) => s.mock.states.get(id) && s.mock.states.get(id).state === 'playing');
    assert.ok(playing.length >= 2, playing.join());
  } finally { await s.close(); }
});

test('Everywhere with its entity unavailable: refused, nothing is called, the playback is left as it is', async () => {
  const s = await stack({ everywhere: false });
  try {
    assert.equal(s.mock.states.get(EVERY).state, 'unavailable');
    s.mock.calls.length = 0;
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 409);
    assert.equal(r.json.ok, false);
    assert.deepEqual(s.mock.calls, []);
    assert.equal(s.mock.states.get(SPOT).state, 'playing');
    assert.equal(s.mock.states.get(DOT).state, 'playing');
    const plain = await s.post('/api/audio', { action: 'play', room: 'everywhere' });
    assert.equal(plain.status, 409);
    assert.deepEqual(s.mock.calls, []);
  } finally { await s.close(); }
});

test('a Family Room that was already playing no longer counts as Everywhere starting: nothing new plays, so it fails (502) instead of answering ok', async () => {
  const s = await stack({ echoStartMs: -1 });
  try {
    assert.equal(s.mock.states.get(DOT).state, 'playing');
    s.mock.calls.length = 0;
    const t0 = Date.now();
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 502);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, 'Not playing');
    assert.ok(Date.now() - t0 >= 1400, 'it waited out the verify window, not 6 ms');
    assert.ok(s.mock.calls.some((c) => c.service === 'media_pause'), 'the Connect session was paused before the command');
    assert.ok(s.logs.some((l) => /spotify_play room=everywhere .*failed: not playing on the target/.test(l)));
    assert.ok(!s.logs.some((l) => /spotify_play room=everywhere .*playing_ms=\d/.test(l)));
  } finally { await s.close(); }
});

test('only the Echo that was asked starts: Failed, that Echo is stopped, and no other room is playing', async () => {
  const s = await stack({ issuerOnly: true });
  try {
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'Not playing');
    assert.ok(s.texts().includes('stop'), 'the failed start stops the Echo that was asked');
    for (const id of [DOT, KITCHEN, 'media_player.office_show_2', 'media_player.study']) assert.notEqual(s.mock.states.get(id).state, 'playing', id);
  } finally { await s.close(); }
});

test('a real multi-room start (more than the issuer) is the one thing that answers ok for Everywhere', async () => {
  const s = await stack();
  try {
    const r = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    assert.deepEqual(r.json, { ok: true, playing: true });
    const playing = [LIVING, DOT, KITCHEN, 'media_player.office_show_2', 'media_player.study'].filter((id) => s.mock.states.get(id).state === 'playing');
    assert.ok(playing.length >= 2, playing.join());
  } finally { await s.close(); }
});

test('the Everywhere entity reaching playing counts as success even when one Echo reports it', async () => {
  const s = await stack({ echoStartMs: -1 });
  try {
    const p = s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'everywhere' });
    await sleep(600);
    s.mock.setState(EVERY, { state: 'playing' });
    const r = await p;
    assert.deepEqual(r.json, { ok: true, playing: true });
  } finally { await s.close(); }
});

test('extra Alexa groups: a group the Spotify entity lists is a Connect transfer by its exact name; one that cannot be found fails fast', async () => {
  const s = await stack({ sources: ['Living Room Echo', 'Family room Echo Dot', 'Kitchen Echo Show 10', 'Everywhere', 'Downstairs Group'] });
  try {
    s.mock.calls.length = 0;
    const ok = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'group:Downstairs Group' });
    assert.equal(ok.status, 200);
    assert.deepEqual(s.mock.calls.map((c) => `${c.service}:${c.data.source || ''}`), ['select_source:Downstairs Group']);
    assert.equal(s.mock.calls.some((c) => c.data.entity_id === DENON), false, 'no Denon prep for a group that is not the Family Room');
    s.mock.calls.length = 0;
    const no = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'group:Upstairs Group' });
    assert.equal(no.status, 502, 'not listed anywhere: spoken command and a secondary wake, then a fast failure');
    const said = s.texts().filter((t) => t !== 'stop');
    assert.ok(said.length >= 1 && said.every((t) => /on Upstairs Group$/.test(t)), said.join('|'));
    const bad = await s.post('/api/audio', { action: 'spotify_play', item: 'current', room: 'group:<x>' });
    assert.equal(bad.status, 400);
  } finally { await s.close(); }
});

test('/api/spotify/now: the playing album as a key the detail view opens; its playlist when there is no album; nothing when nothing is known', async () => {
  const s = await stack();
  try {
    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: null };
    const a = await s.get('/api/spotify/now');
    assert.equal(a.album.title, 'Midnight Atlas');
    assert.equal(a.album.kind, 'album');
    assert.match(a.album.key, /^[0-9a-f]{12}$/);
    assert.equal(a.playlist, null);
    assert.ok(!JSON.stringify(a).includes('spotify:'), 'no uri leaves the server');
    const d = await s.get(`/api/spotify/detail/${a.album.key}`);
    assert.ok(d.ok && d.groups[0].items.length > 3, 'the album view has its tracks');

    s.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: null, context: { type: 'playlist', name: 'Night Focus' } };
    await sleep(3100);
    const b = await s.get('/api/spotify/now');
    assert.equal(b.album, null);
    assert.equal(b.playlist.title, 'Night Focus');
    assert.equal(b.playlist.kind, 'playlist');
    assert.ok((await s.get(`/api/spotify/detail/${b.playlist.key}`)).groups[0].items.length > 3);

    s.sp.behave.playing = null;
    s.mock.setState(SPOT, { attributes: { media_content_id: undefined } });
    await sleep(3100);
    const c = await s.get('/api/spotify/now');
    assert.deepEqual([c.album, c.playlist], [null, null]);
    assert.ok(!s.logs.join('\n').includes('refresh-') && !s.logs.join('\n').includes('access-'), 'no token in the log');
  } finally { await s.close(); }
});

test('/api/spotify/now without the currently-playing scope: the album comes from the playing track\'s own catalog entry', async () => {
  const s = await stack();
  try {
    s.sp.behave.noNowScope = true;
    s.mock.setState(SPOT, { attributes: { media_content_id: trackUri('Midnight Drive') } });
    await sleep(300);
    const a = await s.get('/api/spotify/now');
    assert.equal(a.album.title, 'Midnight Atlas');
    assert.equal(a.playlist, null);
    assert.ok(s.sp.calls.some((c) => c.kind === 'track'));
  } finally { await s.close(); }
});
