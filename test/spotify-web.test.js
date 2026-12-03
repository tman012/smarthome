'use strict';
// Spotify Web API catalog search against a mocked accounts/API server and a mocked Home Assistant: the PKCE sign-in, state
// handling, refresh, the 0600 token file, rate limits, the library fallback, and that no token ever reaches a client or a log.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { startStack, waitFor, PIN, REMOTE_HOST } = require('./helpers');
const { startMockSpotify, MOCK_DEVICES } = require('../lib/mock-spotify');
const { createSpotifyWeb, SCOPES, EDIT_SCOPE_LIST } = require('../lib/spotify-web');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const REDIRECT = 'https://smarthome.tflixapp.com/api/spotify/callback';
const LAN = { Host: '192.168.1.62:5091' };
const SPOTIFY = 'media_player.family_room_bosley_spotify';
const quiet = { log() {}, warn() {}, error() {} };

const NONE_CAPS = { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };
const ALL_CAPS = { playlistModify: true, libraryModify: true, libraryRead: true, followModify: true, followRead: true };
const webOff = (configured) => ({ ok: true, configured, connected: false, playlists: false, player: false, caps: { ...NONE_CAPS }, need: [] });
const webOn = (caps, need) => ({ ok: true, configured: true, connected: true, playlists: true, player: true, caps: { ...NONE_CAPS, ...caps }, need });

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-test-')), 'data', 'spotify.json');
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function setup({ connected = false, tokenFile = tmpFile(), mockOptions, redirectUri = REDIRECT, spotifyMode = 'playing', now, webOpts = {} } = {}) {
  const sp = await startMockSpotify(mockOptions);
  if (connected) { fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 }); }
  const s = await startStack({
    mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), spotifyMode) },
    spotifyWeb: { clientId: sp.clientId, redirectUri, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl, ...(now ? { now } : {}), ...webOpts },
  });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const get = (p, headers = LAN) => s.req({ path: p, headers });
  const post = (p, body, headers = LAN) => s.req({ method: 'POST', path: p, headers, body });
  // The browser's trip: our connect URL, Spotify's authorize, then back to the callback on the app.
  async function signIn(headers = LAN) {
    const c = await post('/api/spotify/connect', {}, headers);
    const back = await sp.authorize(c.json.url);
    const u = new URL(back);
    return { connect: c, back: u, res: await get(u.pathname + u.search, headers) };
  }
  return { sp, s, get, post, signIn, tokenFile, async close() { await s.close(); await sp.close(); } };
}

test('PKCE sign-in: authorize URL carries client_id, redirect_uri, S256 challenge and state; the exchange sends the verifier and no secret; the playlist and currently-playing scopes are asked', async () => {
  const t = await setup();
  try {
    assert.deepEqual((await t.get('/api/spotify/web')).json, webOff(true));
    const { connect, back, res } = await t.signIn();
    assert.equal(connect.status, 200);
    const a = t.sp.calls.find((c) => c.kind === 'authorize').query;
    assert.equal(a.client_id, 'mock-client-id');
    assert.equal(a.redirect_uri, REDIRECT);
    assert.equal(a.response_type, 'code');
    assert.equal(a.code_challenge_method, 'S256');
    assert.equal(a.scope, SCOPES.join(' '), 'the authorize URL asks for the current read, playback and library-edit scopes');
    assert.equal(a.show_dialog, undefined, 'a first Connect does not force the consent screen');
    assert.deepEqual(SCOPES, ['playlist-read-private', 'playlist-read-collaborative', 'user-read-currently-playing', 'user-read-playback-state', 'user-modify-playback-state', 'playlist-modify-public', 'playlist-modify-private', 'user-library-read', 'user-library-modify', 'user-follow-read', 'user-follow-modify', 'user-read-recently-played']);
    assert.ok(a.state.length >= 30 && a.code_challenge.length === 43);
    assert.equal(back.searchParams.get('state'), a.state);

    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/?spotify=connected');
    const tok = t.sp.calls.find((c) => c.kind === 'token');
    assert.equal(tok.body.grant_type, 'authorization_code');
    assert.equal(tok.body.redirect_uri, REDIRECT);
    assert.equal(tok.body.client_id, 'mock-client-id');
    assert.equal(b64url(crypto.createHash('sha256').update(tok.body.code_verifier).digest()), a.code_challenge, 'the verifier hashes to the challenge sent earlier');
    assert.ok(tok.body.code_verifier.length >= 43 && tok.body.code_verifier.length <= 128);
    assert.equal(tok.body.client_secret, undefined);
    assert.equal(tok.auth, null, 'no client secret in an Authorization header either');
    assert.deepEqual((await t.get('/api/spotify/web')).json, webOn(ALL_CAPS, []));
  } finally { await t.close(); }
});

test('the callback path follows SPOTIFY_REDIRECT_URI', async () => {
  const t = await setup({ redirectUri: 'https://smarthome.tflixapp.com/auth/spotify' });
  try {
    const { res } = await t.signIn();
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/?spotify=connected');
    assert.equal((await t.get('/api/spotify/callback?code=x&state=y')).status, 404, 'the default path is not also open');
  } finally { await t.close(); }
});

test('a state that does not match is rejected without any token exchange; a used or expired state cannot be replayed', async () => {
  const t = await setup();
  try {
    const c = await t.post('/api/spotify/connect', {});
    const back = new URL(await t.sp.authorize(c.json.url));
    const forged = await t.get(`${back.pathname}?code=${back.searchParams.get('code')}&state=not-the-state`);
    assert.equal(forged.status, 302);
    assert.equal(forged.headers.location, '/?spotify=error');
    const none = await t.get(`${back.pathname}?code=${back.searchParams.get('code')}`);
    assert.equal(none.headers.location, '/?spotify=error');
    assert.equal(t.sp.calls.filter((x) => x.kind === 'token').length, 0, 'Spotify was never asked to exchange');
    assert.equal((await t.get('/api/spotify/web')).json.connected, false);
    assert.equal(fs.existsSync(t.tokenFile), false);

    const ok = await t.get(back.pathname + back.search);
    assert.equal(ok.headers.location, '/?spotify=connected');
    const replay = await t.get(back.pathname + back.search);
    assert.equal(replay.headers.location, '/?spotify=error', 'the state is single use');
    assert.equal(t.sp.calls.filter((x) => x.kind === 'token').length, 1);

    const denied = await t.post('/api/spotify/connect', {});
    const st = new URL(denied.json.url).searchParams.get('state');
    assert.equal((await t.get(`/api/spotify/callback?error=access_denied&state=${st}`)).headers.location, '/?spotify=error');
    assert.equal((await t.get(`/api/spotify/callback?code=late&state=${st}`)).headers.location, '/?spotify=error', 'a denied attempt also uses the state up');
  } finally { await t.close(); }
});

test('state and verifier expire after a short TTL and the pending list is bounded', async () => {
  let clock = 1000000;
  const sp = await startMockSpotify();
  try {
    const w = createSpotifyWeb({ clientId: sp.clientId, redirectUri: REDIRECT, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl, log: quiet, now: () => clock });
    const url = new URL(w.start());
    const back = new URL(await sp.authorize(url.href));
    clock += 10 * 60 * 1000 + 1;
    await assert.rejects(() => w.callback(back.searchParams), (e) => e.code === 'bad_state');
    assert.equal(w.connected(), false);
    assert.equal(sp.calls.filter((x) => x.kind === 'token').length, 0);

    const first = new URL(w.start()).searchParams.get('state');
    for (let i = 0; i < 12; i++) w.start();
    await assert.rejects(() => w.callback(new URLSearchParams({ code: 'c', state: first })), (e) => e.code === 'bad_state', 'the oldest pending state was dropped');
  } finally { await sp.close(); }
});

test('the refresh token is stored server-side with mode 0600 and survives a restart; the access token is never written', async () => {
  const t = await setup();
  const file = t.tokenFile;
  try {
    await t.signIn();
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0, 'the directory is private too');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(Object.keys(stored).every((k) => ['refresh_token', 'saved', 'scope', 'user_id'].includes(k)));
    assert.equal('access_token' in stored, false, 'the access token is never written');
    assert.equal(typeof stored.refresh_token, 'string');
    assert.equal(typeof stored.scope, 'string');
    assert.equal(stored.refresh_token, t.sp.refreshTokens()[0]);
    assert.equal(fs.readdirSync(path.dirname(file)).length, 1, 'no temp file left behind');
    const again = createSpotifyWeb({ clientId: t.sp.clientId, redirectUri: REDIRECT, tokenFile: file, accountsUrl: t.sp.accountsUrl, apiUrl: t.sp.apiUrl, log: quiet });
    assert.equal(again.connected(), true, 'a new process is signed in from the file alone');
    assert.equal((await again.search('midnight')).length > 0, true);
  } finally { await t.close(); }

  const t2 = await setup({ connected: true, tokenFile: file });
  try { assert.equal((await t2.get('/api/spotify/web')).json.connected, true, 'the app starts signed in'); } finally { await t2.close(); }
});

test('a token file that cannot be written leaves the session working in memory, with a warning that names no secret', async () => {
  const sp = await startMockSpotify();
  const warns = [];
  try {
    const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-ro-')), 'file');
    fs.writeFileSync(blocker, 'x');
    const w = createSpotifyWeb({ clientId: sp.clientId, redirectUri: REDIRECT, tokenFile: path.join(blocker, 'spotify.json'), accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl, log: { ...quiet, warn: (m) => warns.push(m) } });
    const back = new URL(await sp.authorize(w.start()));
    await w.callback(back.searchParams);
    assert.equal(w.connected(), true);
    assert.equal((await w.search('night')).length > 0, true);
    assert.ok(warns.some((m) => /lost on restart/.test(m)));
    for (const m of warns) assert.doesNotMatch(m, /refresh-|access-|code-/);
  } finally { await sp.close(); }
});

test('catalog search: grouped tracks, albums, artists, playlists and podcasts with artwork through the server; null entries skipped; keys opaque', async () => {
  const t = await setup({ connected: true });
  try {
    const r = await t.get('/api/spotify/search?q=night');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'catalog');
    assert.deepEqual(r.json.groups.map((g) => g.title), ['Songs', 'Albums', 'Artists', 'Playlists', 'Podcasts']);
    assert.deepEqual(r.json.groups.map((g) => g.kind), ['track', 'album', 'artist', 'playlist', 'podcast']);
    for (const g of r.json.groups) {
      assert.ok(g.items.length > 0 && g.items.length <= 8, g.title);
      for (const it of g.items) {
        assert.match(it.key, /^[0-9a-f]{12}$/);
        assert.match(it.thumb, /^\/api\/spotify\/thumb\/[0-9a-f]{12}$/);
        assert.deepEqual(Object.keys(it).sort(), ['key', 'kind', 'sub', 'thumb', 'title', 'owned', 'collab', 'album', 'albumTitle', 'num', 'dur'].filter((k) => it[k] !== undefined).sort());
      }
    }
    const track = r.json.groups[0].items[0];
    assert.ok(track.sub, 'songs carry their artist');
    const q = t.sp.calls.find((c) => c.kind === 'search');
    assert.equal(q.query.type, 'track,album,artist,playlist,show');
    assert.equal(q.query.market, 'US');
    assert.ok(Number(q.query.limit) <= 10);

    const art = await t.s.req({ path: track.thumb, headers: LAN });
    assert.equal(art.status, 200);
    assert.match(art.headers['content-type'], /^image\//);
    const body = JSON.stringify(r.json);
    assert.doesNotMatch(body, /spotify:|scdn|access-|refresh-|Bearer/);
    assert.equal((await t.get('/api/spotify/search?q=zzzqqq')).json.groups.length, 0);
    assert.equal((await t.get('/api/spotify/search?q=n')).json.source, 'library', 'one letter: no catalog call');
    assert.equal(t.sp.calls.filter((c) => c.kind === 'search').length, 2);
  } finally { await t.close(); }
});

test('a catalog result plays by its exact URI on the listed device: a track by uris, an album and a show as the context; unknown keys are refused', async () => {
  const t = await setup({ connected: true });
  try {
    t.sp.behave.devices = MOCK_DEVICES;
    t.sp.behave.onPlay = ({ device }) => t.s.mock.setState(SPOTIFY, { state: 'playing', attributes: { source: device } });
    const r = await t.get('/api/spotify/search?q=midnight');
    const track = r.json.groups[0].items[0];
    const album = r.json.groups.find((g) => g.kind === 'album').items[0];
    const show = r.json.groups.find((g) => g.kind === 'podcast').items[0];
    t.s.mock.calls.length = 0;
    const p = await t.post('/api/audio', { action: 'spotify_play', item: track.key, room: 'living_room' });
    assert.equal(p.status, 200);
    const plays = () => t.sp.calls.filter((c) => c.kind === 'play').map((c) => c.body);
    assert.match(plays()[0].uris[0], /^spotify:track:[0-9A-Za-z]{22}$/);
    assert.equal(t.s.mock.calls.some((c) => c.domain === 'alexa_devices' || c.service === 'play_media'), false);
    for (const [it, type] of [[album, 'album'], [show, 'show']]) {
      assert.equal((await t.post('/api/audio', { action: 'spotify_play', item: it.key, room: 'living_room' })).status, 200);
      assert.match(plays().at(-1).context_uri, new RegExp(`^spotify:${type}:`));
    }
    assert.equal((await t.post('/api/audio', { action: 'spotify_play', item: 'aaaaaaaaaaaa', room: 'living_room' })).status, 400);
    assert.equal((await t.post('/api/audio', { action: 'spotify_play', item: 'spotify:track:abcdefghijklmnopqrstuv', room: 'living_room' })).status, 400, 'a raw URI from a client is not a key');
  } finally { await t.close(); }
});

test('an expired access token is refreshed before the call, and a 401 refreshes once and retries once; a rotated refresh token is stored', async () => {
  const t = await setup({ connected: true, mockOptions: { rotate: true } });
  try {
    const first = await t.get('/api/spotify/search?q=night');
    assert.equal(first.json.source, 'catalog');
    const refreshesAfterFirst = t.sp.calls.filter((c) => c.kind === 'token' && c.body.grant_type === 'refresh_token');
    assert.equal(refreshesAfterFirst.length, 1, 'no access token yet: one refresh');
    const file = JSON.parse(fs.readFileSync(t.tokenFile, 'utf8'));
    assert.equal(file.refresh_token, t.sp.refreshTokens()[0], 'the rotated token replaced the old one on disk');
    assert.equal(refreshesAfterFirst[0].body.client_secret, undefined);

    t.sp.behave.expire = true;
    const second = await t.get('/api/spotify/search?q=midnight');
    assert.equal(second.json.source, 'catalog');
    const searches = t.sp.calls.filter((c) => c.kind === 'search');
    assert.equal(searches.length, 3, 'the 401 and its single retry');
    assert.notEqual(searches[1].bearer, searches[2].bearer, 'retried with a fresh token');
    assert.equal(t.sp.calls.filter((c) => c.kind === 'token').length, 2);

    t.sp.expireAccess();
    assert.equal((await t.get('/api/spotify/search?q=neon')).json.source, 'catalog');
    assert.equal(t.sp.calls.filter((c) => c.kind === 'token').length, 3);
  } finally { await t.close(); }
});

test('a revoked refresh token disconnects: the file is removed, the status says so, and search falls back to the library', async () => {
  const t = await setup({ connected: true });
  try {
    t.sp.revokeRefresh();
    const r = await t.get('/api/spotify/search?q=daily');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'library');
    assert.deepEqual((await t.get('/api/spotify/web')).json, webOff(true));
    assert.equal(fs.existsSync(t.tokenFile), false);
    const before = t.sp.calls.length;
    await t.get('/api/spotify/search?q=daily');
    assert.equal(t.sp.calls.length, before, 'signed out: Spotify is not called');
  } finally { await t.close(); }
});

test('429: a short Retry-After is waited out once; a long one falls back to the library and pauses catalog calls', async () => {
  const t = await setup({ connected: true });
  try {
    t.sp.behave.limit429 = 1; t.sp.behave.retryAfter = 1;
    const t0 = Date.now();
    const r = await t.get('/api/spotify/search?q=night');
    assert.equal(r.json.source, 'catalog');
    assert.ok(Date.now() - t0 >= 900, 'waited the Retry-After');
    assert.equal(t.sp.calls.filter((c) => c.kind === 'search').length, 2);

    t.sp.behave.limit429 = 50; t.sp.behave.retryAfter = 30;
    const n = t.sp.calls.length;
    const limited = await t.get('/api/spotify/search?q=neon');
    assert.equal(limited.status, 200);
    assert.equal(limited.json.source, 'library');
    assert.equal(t.sp.calls.length, n + 1, 'one attempt, no retry for a long wait');
    const again = await t.get('/api/spotify/search?q=harbor');
    assert.equal(again.json.source, 'library');
    assert.equal(t.sp.calls.length, n + 1, 'cooling down: no call at all');
    assert.equal((await t.get('/api/spotify/web')).json.connected, true, 'still signed in');
  } finally { await t.close(); }
});

const lib = (t, id) => t.get(`/api/spotify/library/${id}`);
const spCalls = (t, ...kinds) => t.sp.calls.filter((c) => kinds.includes(c.kind)).length;

test('v2.9.82: nothing polls. A signed-in SmartHome that nobody uses makes no Spotify call at all, however long it runs', async () => {
  const t = await setup({ connected: true });
  try {
    await new Promise((r) => setTimeout(r, 6000));
    assert.equal(t.sp.calls.filter((c) => c.kind !== 'authorize').length, 0, 'no token refresh, no playlists, no library, nothing');
  } finally { await t.close(); }
});

test('v2.9.82: the first open fills the lists once (several rails asking at the same moment share the call); later opens cost nothing', async () => {
  const t = await setup({ connected: true });
  try {
    await t.signIn();
    t.sp.calls.length = 0;
    const rs = await Promise.all([lib(t, 'playlists'), lib(t, 'playlists'), t.get('/api/spotify/library'), lib(t, 'playlists')]);
    assert.ok(rs[0].json.items.length > 0);
    assert.equal(spCalls(t, 'me-playlists'), 1, 'one playlists call for four asks');
    for (let i = 0; i < 5; i++) { await lib(t, 'playlists'); await lib(t, 'recent'); await lib(t, 'artists'); await lib(t, 'albums'); }
    assert.equal(spCalls(t, 'me-playlists'), 1);
    assert.equal(spCalls(t, 'recent'), 1);
    assert.equal(spCalls(t, 'my-artists'), 1);
    assert.equal(spCalls(t, 'my-albums'), 1);
  } finally { await t.close(); }
});

test('v2.9.82: the lists are kept on disk (outside the sign-in file) and shown at once after a restart without asking Spotify', async () => {
  const tokenFile = tmpFile();
  const t1 = await setup({ connected: true, tokenFile });
  let first;
  try { first = (await lib(t1, 'playlists')).json.items.map((i) => i.title); assert.ok(first.length > 0); } finally { await t1.close(); }
  const stateFile = path.join(path.dirname(tokenFile), 'spotify-cache.json');
  assert.ok(fs.existsSync(stateFile));
  assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600);
  const raw = fs.readFileSync(stateFile, 'utf8');
  const refresh = JSON.parse(fs.readFileSync(tokenFile, 'utf8')).refresh_token;
  assert.equal(raw.includes(refresh), false, 'no token in the cache file');
  const t2 = await setup({ connected: true, tokenFile });
  try {
    const again = (await lib(t2, 'playlists')).json.items.map((i) => i.title);
    assert.deepEqual(again, first);
    assert.equal(t2.sp.calls.filter((c) => c.kind !== 'authorize').length, 0, 'after the restart nothing was asked of Spotify');
  } finally { await t2.close(); }
});

test('v2.9.82: a stored list older than its TTL is refreshed once when Music is opened; and if Spotify cannot answer, the old list stays', async () => {
  let clock = Date.now();
  const t = await setup({ connected: true, now: () => clock });
  try {
    const first = (await lib(t, 'playlists')).json.items.length;
    clock += 7 * 3600e3;
    await lib(t, 'playlists');
    assert.equal(spCalls(t, 'me-playlists'), 1, 'seven hours: still fresh');
    clock += 2 * 3600e3;
    await lib(t, 'playlists');
    assert.equal(spCalls(t, 'me-playlists'), 2, 'past eight hours: one refresh');
    clock += 9 * 3600e3;
    t.sp.behave.limit429 = 50; t.sp.behave.retryAfter = 600;
    const limited = await lib(t, 'playlists');
    assert.equal(limited.json.items.length, first, 'the last good list is shown');
  } finally { await t.close(); }
});

test('v2.9.82: a long Retry-After is honored in full (no cap), kept across a restart, and nothing is asked of Spotify until it ends', async () => {
  let clock = Date.now();
  const tokenFile = tmpFile();
  const t1 = await setup({ connected: true, tokenFile, now: () => clock });
  try {
    t1.sp.behave.limit429 = 50; t1.sp.behave.retryAfter = 44000;
    await lib(t1, 'playlists');
    assert.equal(spCalls(t1, 'me-playlists'), 1);
    clock += 3 * 3600e3;
    await lib(t1, 'playlists'); await t1.get('/api/spotify/search?q=night');
    assert.equal(spCalls(t1, 'me-playlists', 'search'), 1, 'three hours later it is still not probed');
    assert.ok(t1.s.logs.some((l) => /rate limited retry_after=44000s/.test(l)));
  } finally { await t1.close(); }
  const state = JSON.parse(fs.readFileSync(path.join(path.dirname(tokenFile), 'spotify-cache.json'), 'utf8'));
  assert.ok(state.cooldownUntil > clock + 9 * 3600e3, 'the block is on disk');
  const t2 = await setup({ connected: true, tokenFile, now: () => clock });
  try {
    await lib(t2, 'playlists'); await lib(t2, 'recent'); await t2.get('/api/spotify/search?q=night');
    assert.equal(t2.sp.calls.filter((c) => c.kind !== 'authorize').length, 0, 'after a restart the block still holds');
    clock += 10 * 3600e3;
    t2.sp.behave.limit429 = 0;
    assert.ok((await lib(t2, 'playlists')).json.items.length > 0, 'after the block ends the next open asks again');
  } finally { await t2.close(); }
});

test('v2.9.82: a global budget caps calls per 30 seconds across every endpoint; the extra ones are never sent and Music falls back', async () => {
  const t = await setup({ connected: true, webOpts: { budget: { s30: 3, hour: 100, day: 100 } } });
  try {
    const sources = [];
    for (const q of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) sources.push((await t.get(`/api/spotify/search?q=${q}`)).json.source);
    assert.deepEqual(sources, ['catalog', 'catalog', 'catalog', 'library', 'library']);
    assert.equal(spCalls(t, 'search'), 3);
    assert.ok(t.s.logs.some((l) => /budget hold/.test(l)));
    const u = (await t.get('/api/spotify/usage')).json;
    assert.equal(u.ok, true);
    assert.equal(u.window.s30, 3);
    assert.ok(Object.values(u.hours).some((h) => h.total === 3 && h.blocked >= 2));
  } finally { await t.close(); }
});

test('v2.9.82: the hourly cap holds too, and the counters and one-line call logs carry no id, query or token', async () => {
  let clock = Date.now();
  const t = await setup({ connected: true, now: () => clock, webOpts: { budget: { s30: 100, hour: 4, day: 100 } } });
  try {
    for (const q of ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']) { await t.get(`/api/spotify/search?q=${q}`); clock += 60e3; }
    assert.equal(spCalls(t, 'search'), 4, 'four in the hour, then held');
    clock += 3600e3;
    await t.get('/api/spotify/search?q=golf');
    assert.equal(spCalls(t, 'search'), 5, 'a new hour has room again');
    const calls = t.s.logs.filter((l) => /\[spotify-web\] call /.test(l));
    assert.ok(calls.length >= 5);
    for (const l of calls) { assert.match(l, /call GET \/v1\/search status=200 ms=\d+ 30s=\d+\/\d+ 1h=\d+\/4 24h=\d+\/\d+/); assert.equal(/alpha|bravo|golf|Bearer/.test(l), false); }
    const u = (await t.get('/api/spotify/usage')).json;
    assert.equal(JSON.stringify(u).includes('Bearer'), false);
  } finally { await t.close(); }
});

test('v2.9.82: an edit makes the next open refresh the playlists (and only then)', async () => {
  const t = await setup({ connected: true });
  try {
    await t.signIn();
    t.sp.calls.length = 0;
    await lib(t, 'playlists');
    assert.equal(spCalls(t, 'me-playlists'), 1);
    const created = await t.post('/api/spotify/edit', { action: 'create-playlist', name: 'Budget Test' });
    assert.equal(created.status, 200);
    const n = spCalls(t, 'me-playlists');
    await lib(t, 'playlists');
    assert.equal(spCalls(t, 'me-playlists'), n + 1, 'refreshed after the edit');
    await lib(t, 'playlists');
    assert.equal(spCalls(t, 'me-playlists'), n + 1, 'then quiet again');
  } finally { await t.close(); }
});

test('v2.9.82: search results, details and the playing item are remembered, so repeating them does not call again', async () => {
  const t = await setup({ connected: true });
  try {
    await t.get('/api/spotify/search?q=night'); await t.get('/api/spotify/search?q=Night');
    assert.equal(spCalls(t, 'search'), 1);
  } finally { await t.close(); }
});

test('no client id: no sign-in, no Spotify calls, and search is the v2.7 library filter', async () => {
  const s = await startStack({ mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing', { search: true }) } });
  try {
    await waitFor(() => s.app.model.has(SPOTIFY));
    assert.deepEqual((await s.req({ path: '/api/spotify/web', headers: LAN })).json, webOff(false));
    assert.equal((await s.req({ method: 'POST', path: '/api/spotify/connect', headers: LAN, body: {} })).status, 404);
    assert.equal((await s.req({ path: '/api/spotify/callback?code=a&state=b', headers: LAN })).status, 404);
    const r = await s.req({ path: '/api/spotify/search?q=daily', headers: LAN });
    assert.equal(r.json.source, 'library');
    assert.ok(r.json.items.length > 0);
    assert.equal(r.json.groups, undefined);
  } finally { await s.close(); }
});

test('connect is a same-origin POST; the callback and connect stay behind the PIN gate for remote traffic', async () => {
  const t = await setup();
  try {
    assert.equal((await t.post('/api/spotify/connect', {}, { ...LAN, Origin: 'https://evil.example' })).status, 403);
    const remote = { Host: REMOTE_HOST, 'CF-Connecting-IP': '203.0.113.9' };
    const before = t.sp.calls.length;
    assert.equal((await t.post('/api/spotify/connect', {}, { ...remote, Origin: `https://${REMOTE_HOST}` })).status, 401);
    assert.equal((await t.get('/api/spotify/callback?code=a&state=b', remote)).status, 401);
    assert.equal((await t.get('/api/spotify/web', remote)).status, 401);
    assert.equal(t.sp.calls.length, before);

    const login = await t.s.req({ method: 'POST', path: '/api/pin/login', headers: { ...remote, Origin: `https://${REMOTE_HOST}` }, body: { pin: PIN } });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'][0]).split(';')[0];
    assert.match(String(login.headers['set-cookie'][0]), /SameSite=Lax/i, 'the PIN cookie rides the top-level redirect back from Spotify');
    const authed = { ...remote, Cookie: cookie, Origin: `https://${REMOTE_HOST}` };
    const c = await t.post('/api/spotify/connect', {}, authed);
    assert.equal(c.status, 200);
    const back = new URL(await t.sp.authorize(c.json.url));
    const cb = await t.get(back.pathname + back.search, { ...remote, Cookie: cookie });
    assert.equal(cb.headers.location, '/?spotify=connected');
  } finally { await t.close(); }
});

test('no token, code, verifier or state appears in any response, header or log line', async () => {
  const t = await setup();
  try {
    const seen = [];
    const keep = (r) => { seen.push(r.text, JSON.stringify(r.headers)); return r; };
    const c = keep(await t.post('/api/spotify/connect', {}));
    const authUrl = new URL(c.json.url);
    const state = authUrl.searchParams.get('state');
    const back = new URL(await t.sp.authorize(c.json.url));
    const code = back.searchParams.get('code');
    keep(await t.get(back.pathname + back.search));
    keep(await t.get('/api/spotify/web'));
    keep(await t.get('/api/spotify/search?q=night'));
    keep(await t.get('/api/spotify/search?q=night'));
    keep(await t.get('/api/state'));
    const tok = t.sp.calls.filter((x) => x.kind === 'token');
    const secrets = [...t.sp.refreshTokens(), ...t.sp.calls.filter((x) => x.kind === 'search').map((x) => x.bearer), code, tok[0].body.code_verifier];
    const out = [...seen, ...t.s.logs];
    for (const secret of secrets) { assert.ok(secret && secret.length > 5); for (const chunk of out) assert.equal(chunk.includes(secret), false, `leaked ${secret.slice(0, 6)}…`); }
    for (const chunk of [...seen.slice(2), ...t.s.logs]) assert.equal(chunk.includes(state), false, 'the state only travels in the authorize URL');
    assert.equal(t.s.logs.some((l) => /query|night/.test(l) && /search/.test(l) && /night/.test(l)), false, 'searches are logged by length, not text');
    assert.ok(t.s.logs.some((l) => /\[spotify-web\] search len=5/.test(l)));
  } finally { await t.close(); }
});

test('reconnect asks for every current scope, shows the consent screen, and returns to Settings', async () => {
  const t = await setup({ connected: true });
  try {
    const before = JSON.parse(fs.readFileSync(t.tokenFile, 'utf8'));
    assert.equal(typeof before.refresh_token, 'string');
    assert.equal('access_token' in before, false);
    const c = await t.post('/api/spotify/connect', { reconnect: true, next: '/settings#media' });
    assert.equal(c.status, 200);
    const a = new URL(c.json.url).searchParams;
    assert.equal(a.get('scope'), SCOPES.join(' '));
    assert.equal(a.get('show_dialog'), 'true');
    assert.equal(a.get('redirect_uri'), REDIRECT);
    const back = new URL(await t.sp.authorize(c.json.url));
    const res = await t.get(back.pathname + back.search);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/settings?spotify=connected#media');
    const stored = JSON.parse(fs.readFileSync(t.tokenFile, 'utf8'));
    assert.equal(typeof stored.refresh_token, 'string');
    assert.equal('access_token' in stored, false);
    assert.equal(fs.statSync(t.tokenFile).mode & 0o777, 0o600);
    assert.ok(String(stored.scope || '').includes('playlist-modify-private'));
    const web = (await t.get('/api/spotify/web')).json;
    assert.equal(web.connected, true);
    assert.deepEqual(web.need, []);
    assert.equal(web.caps.playlistModify, true);
  } finally { await t.close(); }
});

test('a denied reconnect leaves the existing sign-in in place and returns to Settings', async () => {
  const t = await setup({ connected: true });
  try {
    const prev = JSON.parse(fs.readFileSync(t.tokenFile, 'utf8')).refresh_token;
    const c = await t.post('/api/spotify/connect', { reconnect: true, next: '/settings#media' });
    const state = new URL(c.json.url).searchParams.get('state');
    const res = await t.get(`/api/spotify/callback?error=access_denied&state=${encodeURIComponent(state)}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/settings?spotify=error#media');
    assert.equal((await t.get('/api/spotify/web')).json.connected, true);
    const stored = JSON.parse(fs.readFileSync(t.tokenFile, 'utf8'));
    assert.equal(stored.refresh_token, prev);
    assert.equal('access_token' in stored, false);
  } finally { await t.close(); }
});

test('a return path that is not Settings is ignored', async () => {
  const t = await setup();
  try {
    const c = await t.post('/api/spotify/connect', { reconnect: true, next: 'https://example.com/phish' });
    const a = new URL(c.json.url).searchParams;
    assert.equal(a.get('show_dialog'), 'true');
    const back = new URL(await t.sp.authorize(c.json.url));
    const res = await t.get(back.pathname + back.search);
    assert.equal(res.headers.location, '/?spotify=connected');
  } finally { await t.close(); }
});
