'use strict';
// The playlist filter hides only playlists Spotify itself owns (owner.id === 'spotify'), in search and in the idle list. Playlists he
// owns, collaborates on, or follows from other users stay, and a group emptied by the filter is left out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startStack, waitFor } = require('./helpers');
const { startMockSpotify } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const LAN = { Host: '192.168.1.62:5091' };
const SPOTIFY = 'media_player.family_room_bosley_spotify';

async function setup() {
  const sp = await startMockSpotify();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'so-test-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const s = await startStack({
    mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing') },
    spotifyWeb: { clientId: sp.clientId, redirectUri: 'https://smarthome.tflixapp.com/api/spotify/callback', tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const get = (p) => s.req({ path: p, headers: LAN });
  const search = async (q) => (await get(`/api/spotify/search?q=${encodeURIComponent(q)}`)).json;
  const playlists = async (q) => { const g = (await search(q)).groups.find((x) => x.kind === 'playlist'); return g ? g.items.map((i) => i.title).sort() : null; };
  return { sp, s, get, search, playlists, async close() { await s.close(); await sp.close(); } };
}

test('search: only Spotify-owned playlists are hidden; his own, collaborative and followed ones from other users stay', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await t.playlists('midnight'), ['Midnight Road Trip', 'Sam Midnight Followed'], 'Midnight Drive Mix (Spotify) goes; the collaborative and the followed one stay');
    assert.deepEqual(await t.playlists('night focus'), ['Night Focus'], 'his own');
    assert.deepEqual(await t.playlists('morning'), ['Morning Run']);
    assert.deepEqual(await t.playlists('treasury'), ['Time Life Treasury of Christmas'], 'a playlist he follows that another user made');
  } finally { await t.close(); }
});

test('a search whose only playlists are Spotify-owned has no Playlists group at all: no empty group, no text', async () => {
  const t = await setup();
  try {
    const r = await t.search('dinner');
    assert.equal(r.groups.some((g) => g.kind === 'playlist'), false);
    assert.doesNotMatch(JSON.stringify(r), /Dinner Party/);
    const all = await t.search('jazz');
    assert.equal(all.groups.some((g) => g.kind === 'playlist'), false, 'Late Night Jazz Piano is Spotify\'s');
  } finally { await t.close(); }
});

test('the idle playlist list: the 8 the API returns are cut to the 5 not owned by Spotify, followed ones included', async () => {
  const t = await setup();
  try {
    const lib = await t.get('/api/spotify/library');
    assert.equal(lib.status, 200);
    assert.ok(lib.json.sections.some((x) => x.id === 'playlists'));
    assert.equal(lib.json.connect, false);
    const list = await t.get('/api/spotify/library/playlists');
    assert.deepEqual(list.json.items.map((i) => i.title).sort(), ['Midnight Road Trip', 'Morning Run', 'Night Focus', 'Sam Midnight Followed', 'Time Life Treasury of Christmas']);
    assert.doesNotMatch(JSON.stringify(list.json), /Midnight Drive Mix|Dinner Party|Late Night Jazz/);
    assert.ok(t.sp.calls.some((c) => c.kind === 'me-playlists'));
  } finally { await t.close(); }
});

test('the filter needs no GET /me: it is never called, and a failing /me changes nothing', async () => {
  const t = await setup();
  try {
    t.sp.behave.meStatus = 500;
    await t.playlists('midnight'); await t.get('/api/spotify/library/playlists'); await t.playlists('treasury');
    assert.equal(t.sp.calls.filter((c) => c.kind === 'me').length, 0);
    assert.deepEqual(await t.playlists('treasury'), ['Time Life Treasury of Christmas']);
    assert.doesNotMatch(JSON.stringify(t.s.logs), /access-/);
  } finally { await t.close(); }
});
