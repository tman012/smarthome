'use strict';
// Library editing through the Spotify Web API: create/rename/delete a playlist, add and remove a track, Liked Songs,
// follow an artist, and a token that lacks the write scopes leaves those actions closed without starting a new sign-in.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startStack, waitFor, PIN, REMOTE_HOST } = require('./helpers');
const { startMockSpotify } = require('../lib/mock-spotify');
const { SCOPES, EDIT_SCOPE_LIST } = require('../lib/spotify-web');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const REDIRECT = 'https://smarthome.tflixapp.com/auth/spotify';
const LAN = { Host: '192.168.1.62:5091', Origin: 'http://192.168.1.62:5091' };
const SPOTIFY = 'media_player.family_room_bosley_spotify';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-edit-')), 'data', 'spotify.json');

const ALL_CAPS = { playlistModify: true, libraryModify: true, libraryRead: true, followModify: true, followRead: true };
const NONE_CAPS = { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };

async function setup({ scope = SCOPES.join(' '), connected = true } = {}) {
  const tokenFile = tmpFile();
  const sp = await startMockSpotify();
  sp.behave.scope = scope;
  if (connected) {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope }), { mode: 0o600 });
  }
  const s = await startStack({
    mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing') },
    spotifyWeb: { clientId: sp.clientId, redirectUri: REDIRECT, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const get = (p, headers = LAN) => s.req({ path: p, headers });
  const post = (p, body, headers = LAN) => s.req({ method: 'POST', path: p, headers, body });
  return { sp, s, get, post, tokenFile, async close() { await s.close(); await sp.close(); } };
}

const keyOf = (list, title) => {
  const it = (list || []).find((x) => x.title === title);
  assert.ok(it, `missing ${title}`);
  return it;
};

test('a token with the edit scopes can create, rename and delete a playlist, add and remove a track, and save a song', async () => {
  const t = await setup();
  try {
    const web = (await t.get('/api/spotify/web')).json;
    assert.equal(web.connected, true);
    assert.deepEqual(web.caps, ALL_CAPS);
    assert.deepEqual(web.need, []);

    const created = await t.post('/api/spotify/edit', { action: 'create-playlist', name: 'SmartHome Test 2928' });
    assert.equal(created.status, 200);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.item.title, 'SmartHome Test 2928');
    assert.equal(created.json.item.owned, true);
    const playlist = created.json.item.key;

    const lib = (await t.get('/api/spotify/library/playlists')).json;
    assert.equal((lib.items || []).some((x) => x.key === playlist && x.title === 'SmartHome Test 2928'), true);

    const renamed = await t.post('/api/spotify/edit', { action: 'rename-playlist', key: playlist, name: 'SmartHome Test 2928b' });
    assert.equal(renamed.json.ok, true);
    const lib2 = (await t.get('/api/spotify/library/playlists')).json;
    assert.equal(keyOf(lib2.items, 'SmartHome Test 2928b').key, playlist);

    const tracks = (await t.get('/api/spotify/search?q=Midnight')).json;
    const song = tracks.groups.flatMap((g) => g.items).find((x) => x.kind === 'track');
    assert.ok(song, 'a catalog track');
    const add = await t.post('/api/spotify/edit', { action: 'add-to-playlist', key: song.key, playlist });
    assert.equal(add.json.ok, true);
    const rm = await t.post('/api/spotify/edit', { action: 'remove-from-playlist', key: song.key, playlist });
    assert.equal(rm.json.ok, true);

    const like = await t.post('/api/spotify/edit', { action: 'save', key: song.key });
    assert.equal(like.json.ok, true);
    const saved = (await t.get(`/api/spotify/saved?keys=${song.key}`)).json;
    assert.equal(saved.saved[song.key], true);
    const unlike = await t.post('/api/spotify/edit', { action: 'unsave', key: song.key });
    assert.equal(unlike.json.ok, true);

    const artist = tracks.groups.flatMap((g) => g.items).find((x) => x.kind === 'artist');
    if (artist) {
      assert.equal((await t.post('/api/spotify/edit', { action: 'follow', key: artist.key })).json.ok, true);
      assert.equal((await t.post('/api/spotify/edit', { action: 'unfollow', key: artist.key })).json.ok, true);
    }

    const gone = await t.post('/api/spotify/edit', { action: 'delete-playlist', key: playlist });
    assert.equal(gone.json.ok, true);
    const lib3 = (await t.get('/api/spotify/library/playlists')).json;
    assert.equal((lib3.items || []).some((x) => x.key === playlist), false);

    assert.ok(t.sp.calls.some((c) => c.kind === 'create-playlist'));
    assert.ok(t.sp.calls.some((c) => c.kind === 'unfollow-playlist'));
  } finally { await t.close(); }
});

test('a token without the write scopes reports exactly what re-authorization would add and does not start a new sign-in', async () => {
  const t = await setup({ scope: 'playlist-read-private playlist-read-collaborative user-read-currently-playing user-read-playback-state user-modify-playback-state' });
  try {
    const web = (await t.get('/api/spotify/web')).json;
    assert.equal(web.connected, true);
    assert.deepEqual(web.caps, NONE_CAPS);
    assert.deepEqual(web.need, EDIT_SCOPE_LIST);

    const created = await t.post('/api/spotify/edit', { action: 'create-playlist', name: 'Should Not Exist' });
    assert.equal(created.status, 403);
    assert.equal(created.json.error, 'scope');
    assert.deepEqual(created.json.need, EDIT_SCOPE_LIST);

    const connectCalls = t.sp.calls.filter((c) => c.kind === 'authorize');
    assert.equal(connectCalls.length, 0, 'missing write scopes do not start a new sign-in');
    assert.equal(t.sp.extras.length, 0, 'no playlist was created');

    const playlists = (await t.get('/api/spotify/library/playlists')).json;
    assert.ok(Array.isArray(playlists.items), 'playlist reads still work');
  } finally { await t.close(); }
});
