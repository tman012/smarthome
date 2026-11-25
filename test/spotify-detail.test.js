'use strict';
// The inside of an album, playlist or artist: Web API calls from the server only (the token never reaches a client), the Home
// Assistant browse tree when there is no sign-in, and playback of a track in context through the unchanged Spotify path.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startStack, waitFor } = require('./helpers');
const { startMockSpotify } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');
const { spotifyId, MOCK_DEVICES } = require('../lib/mock-spotify');

const LAN = { Host: '192.168.1.62:5091' };
const SPOTIFY = 'media_player.family_room_bosley_spotify';

async function setup({ connected = true, devices = [] } = {}) {
  const sp = await startMockSpotify();
  sp.behave.devices = devices;
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-test-')), 'spotify.json');
  if (connected) fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const s = await startStack({
    mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'playing') },
    spotifyWeb: { clientId: sp.clientId, redirectUri: 'https://smarthome.tflixapp.com/api/spotify/callback', tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  await waitFor(() => s.app.model.has(SPOTIFY));
  const get = (p) => s.req({ path: p, headers: LAN });
  const post = (p, body) => s.req({ method: 'POST', path: p, headers: LAN, body });
  const find = async (q, kind) => (await get(`/api/spotify/search?q=${encodeURIComponent(q)}`)).json.groups.find((g) => g.kind === kind).items[0];
  return { sp, s, get, post, find, async close() { await s.close(); await sp.close(); } };
}
const details = (t) => t.sp.calls.filter((c) => c.kind === 'detail');

test('an album: its tracks from the Web API, in order, with the album art; nothing from Spotify but keys and titles reaches the client', async () => {
  const t = await setup();
  try {
    const album = await t.find('midnight atlas', 'album');
    const r = await t.get(`/api/spotify/detail/${album.key}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'catalog');
    assert.deepEqual(r.json.groups.map((g) => [g.kind, g.title]), [['track', 'Tracks']]);
    const tracks = r.json.groups[0].items;
    assert.equal(tracks.length, 7);
    for (const it of tracks) {
      assert.match(it.key, /^[0-9a-f]{12}$/);
      assert.ok(it.title && it.sub, 'a title and an artist');
      assert.match(it.thumb, /^\/api\/spotify\/thumb\/[0-9a-f]{12}$/, 'art through the server');
    }
    assert.equal(new Set(tracks.map((x) => x.key)).size, 7);
    assert.deepEqual(details(t).map((c) => c.what), ['albums/tracks']);
    assert.match(details(t)[0].bearer, /^access-/, 'the server called with its own token');
    assert.doesNotMatch(JSON.stringify(r.json), /spotify:|scdn|access-|refresh-|Bearer|\/v1\//);
    assert.equal((await t.s.req({ path: tracks[0].thumb, headers: LAN })).status, 200);
  } finally { await t.close(); }
});

test('a playlist he owns: tracks only from /items; the nulls, local files and episodes the real API puts in playlists are skipped', async () => {
  const t = await setup();
  try {
    const list = await t.find('night focus', 'playlist');
    const r = await t.get(`/api/spotify/detail/${list.key}`);
    assert.equal(r.json.source, 'catalog');
    assert.equal(r.json.groups[0].items.length, 9);
    assert.equal(r.json.groups[0].items.some((i) => /Home Demo/.test(i.title)), false);
    assert.deepEqual(details(t).map((c) => c.what), ['playlists/items']);
  } finally { await t.close(); }
});

test('an artist: its albums and singles from the Web API (no top tracks, that endpoint is gone); an album in it opens as an album', async () => {
  const t = await setup();
  try {
    const artist = await t.find('neon harbor', 'artist');
    const r = await t.get(`/api/spotify/detail/${artist.key}`);
    assert.deepEqual(r.json.groups.map((g) => [g.kind, g.title]), [['album', 'Albums']]);
    assert.ok(r.json.groups[0].items.length >= 1);
    assert.deepEqual(details(t).map((c) => c.what), ['artists/albums']);
    const q = details(t)[0].query;
    assert.equal(q.market, 'US');
    assert.equal(q.include_groups, 'album,single');
    const inner = r.json.groups[0].items[0];
    const again = await t.get(`/api/spotify/detail/${inner.key}`);
    assert.equal(again.status, 200);
    assert.equal(again.json.groups[0].title, 'Tracks');
  } finally { await t.close(); }
});

test('a playlist he does not own (editorial or another user), a playlist Spotify sends without items and a failed read: 200 with no groups, never an error or the picker', async () => {
  const t = await setup();
  try {
    const sam = await t.s.app.audio.spotify.adopt([{ kind: 'playlist', title: 'x', items: [{ id: `spotify:playlist:${spotifyId('pSam Midnight Followed')}`, type: 'spotify://playlist', title: 'Sam Midnight Followed', sub: 'Sam', kind: 'playlist' }] }])[0].items[0];
    const logs = t.s.logs;
    const r = await t.get(`/api/spotify/detail/${sam.key}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.groups, []);
    assert.ok(logs.some((l) => /api_failed status=403 GET \/v1\/playlists\/:id\/items/.test(l)), 'the status is logged');
    t.sp.behave.itemsMetadataOnly = true;
    const own = await t.find('night focus', 'playlist');
    const r2 = await t.get(`/api/spotify/detail/${own.key}`);
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json.groups, []);
    t.sp.behave.itemsMetadataOnly = false;
    t.sp.behave.failDetail = true;
    const album = await t.find('midnight atlas', 'album');
    const r3 = await t.get(`/api/spotify/detail/${album.key}`);
    assert.equal(r3.status, 200);
    assert.equal(r3.json.source, 'library');
    assert.ok(logs.some((l) => /detail fell back to the library \(api_failed 500\)/.test(l)), 'the status is on the fallback line');
  } finally { await t.close(); }
});

test('the removed endpoints are never called: no /tracks on a playlist, no top-tracks, no batch fetch, search limit at most 10', async () => {
  const t = await setup();
  try {
    for (const q of ['night focus', 'neon harbor', 'midnight atlas']) {
      const it = await t.find(q, q === 'night focus' ? 'playlist' : q === 'neon harbor' ? 'artist' : 'album');
      await t.get(`/api/spotify/detail/${it.key}`);
    }
    const whats = details(t).map((c) => c.what);
    assert.deepEqual(whats.sort(), ['albums/tracks', 'artists/albums', 'playlists/items']);
    for (const c of t.sp.calls.filter((x) => x.kind === 'search')) assert.ok(Number(c.query.limit) <= 10, `limit ${c.query.limit}`);
  } finally { await t.close(); }
});

const listed = (t) => {
  t.sp.behave.devices = MOCK_DEVICES;
  t.sp.behave.onPlay = ({ device }) => t.s.mock.setState(SPOTIFY, { state: 'playing', attributes: { source: device } });
};
const puts = (t) => t.sp.calls.filter((c) => c.kind === 'play');

test('tapping a track in an album plays that track in the album context; Play All plays the album itself; both are one exact PUT on the listed device, with no Alexa', async () => {
  const t = await setup();
  try {
    listed(t);
    const album = await t.find('midnight atlas', 'album');
    const tracks = (await t.get(`/api/spotify/detail/${album.key}`)).json.groups[0].items;
    t.s.mock.calls.length = 0;
    const one = await t.post('/api/audio', { action: 'spotify_play', item: tracks[3].key, room: 'living_room' });
    assert.equal(one.status, 200);
    assert.equal(one.json.playing, true, 'the server confirmed it is playing before answering');
    const put = puts(t)[0].body;
    assert.match(put.context_uri, /^spotify:album:/);
    assert.match(put.offset.uri, /^spotify:track:/);
    assert.equal(put.uris, undefined);
    assert.equal(t.s.mock.calls.some((c) => c.domain === 'alexa_devices'), false, 'no kick');

    await waitFor(() => !t.s.app.audio.transferActive());
    assert.equal((await t.post('/api/audio', { action: 'spotify_play', item: album.key, room: 'living_room' })).status, 200);
    const all = puts(t)[1].body;
    assert.match(all.context_uri, /^spotify:album:/);
    assert.equal(all.offset, undefined, 'Play All is the album, no offset');
  } finally { await t.close(); }
});

test('the same song in an album and in a playlist has two keys, each remembering its own context', async () => {
  const t = await setup();
  try {
    listed(t);
    const album = await t.find('midnight atlas', 'album');
    const list = await t.find('night focus', 'playlist');
    const a = (await t.get(`/api/spotify/detail/${album.key}`)).json.groups[0].items;
    const p = (await t.get(`/api/spotify/detail/${list.key}`)).json.groups[0].items;
    const titles = a.map((x) => x.title).filter((x) => p.some((y) => y.title === x));
    assert.ok(titles.length > 0, 'the fixtures share songs');
    const ka = a.find((x) => x.title === titles[0]).key;
    const kp = p.find((x) => x.title === titles[0]).key;
    assert.notEqual(ka, kp);
    const ctx = async (key) => { const n = puts(t).length; await t.post('/api/audio', { action: 'spotify_play', item: key, room: 'living_room' }); await waitFor(() => !t.s.app.audio.transferActive()); return puts(t)[n].body.context_uri; };
    assert.match(await ctx(ka), /^spotify:album:/);
    assert.match(await ctx(kp), /^spotify:playlist:/);
  } finally { await t.close(); }
});

test('a followed playlist Spotify will not list (403 on /items): header and Play All, and Play All starts its context through the entity\'s Connect source when the Web API lists only Web Player', async () => {
  const t = await setup();
  try {
    t.sp.behave.devices = [['Web Player (Chrome)', 'Computer']];
    const key = (await t.find('treasury', 'playlist')).key;
    const d = await t.get(`/api/spotify/detail/${key}`);
    assert.equal(d.status, 200);
    assert.deepEqual(d.json.groups, []);
    assert.ok(t.s.logs.some((l) => /api_failed status=403 GET \/v1\/playlists\/:id\/items/.test(l)));
    t.sp.behave.playing = { track: ['Midnight Drive', 'Neon Harbor'], album: 'Midnight Atlas', context: { type: 'playlist', name: 'Time Life Treasury of Christmas' } };
    t.s.mock.calls.length = 0;
    const r = await t.post('/api/audio', { action: 'spotify_play', item: key, room: 'living_room' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const ha = t.s.mock.calls.filter((c) => c.domain === 'media_player' && c.service !== 'volume_set');
    assert.deepEqual(ha.map((c) => c.service).slice(0, 2), ['select_source', 'play_media']);
    assert.equal(ha[0].data.source, 'Living Room Echo');
    assert.equal(ha[1].data.media_content_id, `spotify:playlist:${spotifyId('pTime Life Treasury of Christmas')}`);
    assert.equal(ha[1].data.media_content_type, 'spotify://playlist');
    assert.equal(t.sp.calls.some((c) => c.kind === 'play'), false, 'nothing was PUT: the Web API never lists the Echo');
    assert.equal(t.s.mock.calls.some((c) => c.domain === 'alexa_devices'), false);
  } finally { await t.close(); }
});

test('without a Web API sign-in the detail comes from the integration browse tree; the Web API is never called', async () => {
  const t = await setup({ connected: false });
  try {
    const albums = (await t.get('/api/spotify/library/albums')).json.items;
    const r = await t.get(`/api/spotify/detail/${albums[2].key}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'library');
    assert.deepEqual(r.json.groups.map((g) => [g.kind, g.title]), [['track', 'Tracks']]);
    assert.equal(r.json.groups[0].items.length, 6);
    assert.ok(t.s.mock.browseCalls.some((c) => c.media_content_id === 'spotify:album:album2'), 'browsed the album');
    assert.equal(t.sp.calls.length, 0, 'no Spotify call at all');
    const artists = (await t.get('/api/spotify/library/artists')).json.items;
    const ar = (await t.get(`/api/spotify/detail/${artists[0].key}`)).json;
    assert.deepEqual(ar.groups.map((g) => [g.kind, g.title]), [['track', 'Top Songs'], ['album', 'Albums']]);
    t.s.mock.calls.length = 0;
    const song = r.json.groups[0].items[1].title;
    const later = setInterval(() => t.s.mock.setState(SPOTIFY, { attributes: { media_title: song } }), 30);
    const pr = await t.post('/api/audio', { action: 'spotify_play', item: r.json.groups[0].items[1].key, room: 'living_room' });
    clearInterval(later);
    assert.equal(pr.status, 200);
    assert.equal(t.s.mock.calls.find((c) => c.service === 'play_media').data.extra.context_uri, 'spotify:album:album2');
  } finally { await t.close(); }
});

test('a Web API failure falls back to the browse tree instead of an empty view', async () => {
  const t = await setup();
  try {
    const album = await t.find('midnight atlas', 'album');
    t.sp.behave.failDetail = true;
    const r = await t.get(`/api/spotify/detail/${album.key}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'library');
    assert.ok(r.json.groups[0].items.length > 0);
  } finally { await t.close(); }
});

test('songs, unknown and malformed keys have no detail; a show has one, its episodes', async () => {
  const t = await setup();
  try {
    const song = await t.find('midnight drive', 'track');
    const show = await t.find('midnight radio', 'podcast');
    for (const key of [song.key, 'aaaaaaaaaaaa', 'not-a-key', '../../etc/passwd']) assert.equal((await t.get(`/api/spotify/detail/${encodeURIComponent(key)}`)).status, 404, key);
    assert.equal(details(t).length, 0);
    const r = await t.get(`/api/spotify/detail/${show.key}`);
    assert.equal(r.status, 200);
    assert.ok(r.json.groups[0].items.length > 0 && r.json.groups[0].items.every((i) => i.kind === 'track'));
  } finally { await t.close(); }
});

test('the detail route sits behind the PIN gate', async () => {
  const t = await setup();
  try {
    const album = await t.find('midnight atlas', 'album');
    const r = await t.s.req({ path: `/api/spotify/detail/${album.key}`, headers: { Host: 'smarthome.tflixapp.com' } });
    assert.equal(r.status, 401);
  } finally { await t.close(); }
});
