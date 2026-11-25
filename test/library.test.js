'use strict';
// The Spotify library for the audio popup, server side: sections matched from the browse tree (the user's own playlists, not the
// featured ones), items as opaque keys and titles, thumbnails by key, search through media_player.search_media when the
// integration advertises it and a server-side filter of the library when not, and play from any tile.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSpotify, cleanQuery, SPOTIFY } = require('../lib/spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');
const { startStack, waitFor } = require('./helpers');

const lan = { Host: '192.168.1.62:5091' };
async function stack(search, mode = 'paused') {
  const s = await startStack({ mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), mode, { search }) } });
  await waitFor(() => s.app.model.has(SPOTIFY));
  return { s, get: (path) => s.req({ path, headers: lan }), post: (path, body) => s.req({ method: 'POST', path, headers: lan, body }) };
}

test('sections come from the browse tree in a fixed order; featured lists are not the user\'s playlists', async () => {
  const { s, get } = await stack(false);
  try {
    const r = await get('/api/spotify/library');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.sections, [
      { id: 'playlists', title: 'Playlists' }, { id: 'recent', title: 'Recently Played' }, { id: 'artists', title: 'Artists' },
      { id: 'albums', title: 'Albums' }, { id: 'podcasts', title: 'Podcasts' },
    ]);
    assert.equal(r.headers['cache-control'], 'no-store');
    const pl = (await get('/api/spotify/library/playlists')).json.items.map((i) => i.title);
    assert.deepEqual(pl.slice(0, 3), ['Morning Run', 'Dinner Party', 'Rainy Day']);
    assert.equal(pl.some((t) => /top hits|rapcaviar/i.test(t)), false, 'featured playlists are passed over');
    const recent = (await get('/api/spotify/library/recent')).json.items;
    assert.equal(recent[0].title, 'Daily Mix 1');
    const artists = (await get('/api/spotify/library/artists')).json.items;
    assert.deepEqual([artists[0].title, artists[0].kind], ['M83', 'artist']);
    assert.equal((await get('/api/spotify/library/albums')).json.items[0].kind, 'album');
    assert.equal((await get('/api/spotify/library/podcasts')).json.items[0].kind, 'podcast');
    assert.deepEqual((await get('/api/spotify/library/nope')).json.items, []);
    assert.equal((await get('/api/spotify/library/Bad_Id')).status, 404);
  } finally { await s.close(); }
});

test('items are opaque: keys, titles, kinds and thumbnail routes only; nothing from Home Assistant or Spotify leaks', async () => {
  const { s, get } = await stack(false);
  try {
    const bodies = [await get('/api/spotify/library'), await get('/api/spotify/library/playlists'), await get('/api/spotify/library/artists'), await get('/api/spotify/search?q=jazz')];
    for (const b of bodies) {
      const text = b.text;
      for (const bad of [s.token, 'spotify:', 'spotify://', 'media_content', 'entity_picture', 'media_player_proxy', 'i.scdn.co', 'fixturetoken', '127.0.0.1']) assert.equal(text.includes(bad), false, `${bad} in ${text.slice(0, 120)}`);
    }
    const it = (await get('/api/spotify/library/playlists')).json.items[0];
    assert.deepEqual(Object.keys(it).sort(), ['key', 'kind', 'thumb', 'title']);
    assert.match(it.key, /^[0-9a-f]{12}$/);
    assert.equal(it.thumb, `/api/spotify/thumb/${it.key}`);
    const img = await get(it.thumb);
    assert.equal(img.status, 200);
    assert.match(img.headers['content-type'], /^image\//);
    assert.equal((await get('/api/spotify/thumb/000000000000')).status, 404);
  } finally { await s.close(); }
});

test('without BROWSE_MEDIA there is no library and no search', async () => {
  const { s, get } = await stack(false);
  try {
    s.mock.setState(SPOTIFY, { attributes: { supported_features: 2048 } });
    await waitFor(() => Number(s.app.ha.states.get(SPOTIFY).attributes.supported_features) === 2048);
    assert.deepEqual((await get('/api/spotify/library')).json.sections, []);
    assert.deepEqual((await get('/api/spotify/search?q=jazz')).json.items, []);
  } finally { await s.close(); }
});

test('search filters the library on the server when SEARCH_MEDIA is not advertised', async () => {
  const { s, get } = await stack(false);
  try {
    const r = await get('/api/spotify/search?q=late%20jazz');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items.map((i) => i.title).sort(), ['Late Night Jazz', 'Late Night Jazz Piano']);
    assert.deepEqual(s.mock.searchCalls, [], 'search_media was never called');
    assert.deepEqual((await get('/api/spotify/search?q=m83')).json.items.map((i) => [i.title, i.kind]), [['M83', 'artist']]);
    assert.deepEqual((await get('/api/spotify/search?q=zzzz')).json.items, []);
    assert.deepEqual((await get('/api/spotify/search?q=j')).json.items, [], 'one character is not a search');
    assert.deepEqual((await get('/api/spotify/search')).json.items, []);
  } finally { await s.close(); }
});

test('search uses media_player.search_media when it is advertised, with a cleaned query', async () => {
  const { s, get } = await stack(true);
  try {
    const r = await get(`/api/spotify/search?q=${encodeURIComponent('  blon<\u0007>de  ')}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items.map((i) => i.title), ['Blonde']);
    assert.deepEqual(s.mock.searchCalls, [{ entity_id: SPOTIFY, search_query: 'blonde' }]);
    const long = await get(`/api/spotify/search?q=${'a'.repeat(200)}`);
    assert.equal(long.status, 200);
    assert.equal(s.mock.searchCalls.at(-1).search_query.length, 60);
  } finally { await s.close(); }
});

test('if search_media fails the library is filtered instead; cleanQuery strips markup and control characters', async () => {
  const lib = [{ title: 'Alpha Mix', media_content_id: 'a', media_content_type: 't', can_play: true, media_class: 'playlist' }, { title: 'Beta', media_content_id: 'b', media_content_type: 't', can_play: true, media_class: 'album' }];
  const ha = {
    states: new Map([[SPOTIFY, { state: 'paused', attributes: { supported_features: 131072 | 1048576 | 512 } }]]),
    async command(m) {
      if (m.type === 'media_player/search_media') throw new Error('boom');
      if (m.media_content_id === undefined) return { children: [{ title: 'Playlists', can_expand: true, can_play: false, media_content_id: 'pl', media_content_type: 'x' }] };
      return { children: lib };
    },
    redact: (x) => x,
  };
  const warns = [];
  const sp = createSpotify({ ha, log: { warn: (m) => warns.push(m) } });
  const r = await sp.search('alpha');
  assert.deepEqual(r.items.map((i) => i.title), ['Alpha Mix']);
  assert.equal(r.via, 'library');
  assert.ok(warns.some((w) => /search failed/.test(w)));
  assert.equal(cleanQuery('  a\u0000b <script>  c '), 'ab script c');
  assert.equal(cleanQuery(null), '');
});

test('tapping a tile plays it on the picked room through the existing start path; search results play too; unknown keys are refused', async () => {
  const { s, get, post } = await stack(true);
  try {
    const album = (await get('/api/spotify/library/albums')).json.items[2];
    s.mock.calls.length = 0;
    const r = await post('/api/audio', { action: 'spotify_play', item: album.key, room: 'living_room' });
    assert.equal(r.status, 200);
    const mine = s.mock.calls.filter((c) => c.domain !== 'alexa_devices');
    assert.deepEqual(mine.map((c) => `${c.domain}.${c.service}`), ['media_player.select_source', 'media_player.play_media']);
    assert.deepEqual(mine[1].data, { entity_id: SPOTIFY, media_content_id: 'spotify:album:album2', media_content_type: 'spotify://album' });
    assert.equal(s.mock.calls.some((c) => c.domain === 'alexa_devices'), false, 'no Alexa kick once the transfer and play_media went through');

    await waitFor(() => !s.app.audio.transferActive());
    const found = (await get('/api/spotify/search?q=khruangbin')).json.items[0];
    s.mock.calls.length = 0;
    assert.equal((await post('/api/audio', { action: 'spotify_play', item: found.key })).status, 200);
    assert.deepEqual(s.mock.calls.map((c) => c.service), ['play_media']);
    assert.equal(s.mock.calls[0].data.media_content_id, 'spotify:artist:artist5');
    assert.equal((await post('/api/audio', { action: 'spotify_play', item: 'abcdefabcdef', room: 'kitchen' })).status, 400);
  } finally { await s.close(); }
});
