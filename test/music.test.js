'use strict';
// v2.9.219: the Music controller (lib/music.js) on fake Spotify and Home Assistant: the exact item always starts by uri, Alexa only
// ever hears the fixed wake phrase, transport goes through Spotify Connect with the Echo as fallback, and the Denon is capped.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMusic, parsePlay, parseControl, parseVolume, parseMove } = require('../lib/music');
const { createSpotifyWeb } = require('../lib/spotify-web');

const silent = { log() {}, warn() {}, info() {} };
const PL = 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M';
const TR = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';
const AL = 'spotify:album:1DFixLWuPkv3KT3TnV35m3';

function fakeHa(states = {}) {
  const calls = [];
  const st = new Map(Object.entries({
    'media_player.kitchen_kitchen_echo_show_10': { state: 'idle', attributes: { friendly_name: 'Kitchen Echo Show 10', volume_level: 0.5 } },
    'media_player.family_room_echo_dot': { state: 'idle', attributes: { friendly_name: 'Family room Echo Dot' } },
    'media_player.denon_avr_s760h': { state: 'on', attributes: { source: 'CBL/SAT', volume_level: 0.4 } },
    ...states,
  }));
  return {
    calls, states: st,
    registries: { entities: [{ entity_id: 'media_player.kitchen_kitchen_echo_show_10', device_id: 'dev-kitchen' }, { entity_id: 'media_player.family_room_echo_dot', device_id: 'dev-fr' }] },
    callService: async (domain, service, data) => { calls.push({ domain, service, data }); },
    command: async () => ({}),
  };
}
function fakeWeb({ devices = [], appearAfter = Infinity, player = null, fail = {} } = {}) {
  const calls = [];
  let listed = 0;
  return {
    calls,
    playerReady: () => true, coolingDown: () => false, status: () => ({ connected: true, player: true }),
    devices: async () => { calls.push(['devices']); listed += 1; return listed > appearAfter ? [{ id: 'kitchen0001', name: 'Kitchen Echo Show 10' }] : devices; },
    play: async (id, what) => { calls.push(['play', id, what]); if (fail.play) throw Object.assign(new Error('x'), { status: fail.play }); },
    transfer: async (id, go) => { calls.push(['transfer', id, go]); },
    control: async (cmd, value, dev) => { calls.push(['control', cmd, value, dev]); if (fail.control) throw Object.assign(new Error('x'), { status: fail.control }); },
    player: async () => (typeof player === 'function' ? player(calls) : player),
    peek: () => null, contextInfo: async () => null,
  };
}
const snap = (over = {}) => ({ active: true, playing: true, pos: 1000, at: Date.now(), shuffle: false, repeat: 'off', device: { id: 'kitchen0001', name: 'Kitchen Echo Show 10', volume: 50 }, item: { uri: TR, title: 'Song', sub: 'Artist', album: 'Album', albumUri: AL, art: '', dur: 200000 }, ctx: { uri: PL, type: 'playlist' }, ...over });

test('a listed Echo plays the exact playlist by uri; Alexa is never asked', async () => {
  const ha = fakeHa();
  const web = fakeWeb({ devices: [{ id: 'kitchen0001', name: 'Kitchen Echo Show 10' }], player: snap({ item: { ...snap().item } }) });
  const m = createMusic({ ha, web, log: silent, verifyMs: 1 });
  const r = await m.play({ room: 'kitchen', uri: PL });
  assert.equal(r.ok, true);
  const play = web.calls.find((c) => c[0] === 'play');
  assert.deepEqual(play.slice(1), ['kitchen0001', { contextUri: PL }]);
  assert.equal(ha.calls.filter((c) => c.domain === 'alexa_devices').length, 0);
});

test('a song inside a playlist starts the playlist at that song', async () => {
  const web = fakeWeb({ devices: [{ id: 'kitchen0001', name: 'Kitchen Echo Show 10' }], player: snap() });
  const m = createMusic({ ha: fakeHa(), web, log: silent, verifyMs: 1 });
  await m.play({ room: 'kitchen', uri: TR, ctx: PL });
  assert.deepEqual(web.calls.find((c) => c[0] === 'play')[2], { contextUri: PL, offsetUri: TR });
});

test('an Echo Spotify does not list is woken with only the fixed Liked Songs phrase (never "play Spotify", which Alexa plays as the song "Spotify"), then gets the exact item', async () => {
  const ha = fakeHa();
  const web = fakeWeb({ devices: [], appearAfter: 3, player: () => null });
  const m = createMusic({ ha, web, log: silent, verifyMs: 1, wakePollMs: 1, wakeWaitMs: 2000 });
  web.player = async () => (web.calls.some((c) => c[0] === 'play') ? snap({ ctx: { uri: AL, type: 'album' } }) : null);
  const r = await m.play({ room: 'kitchen', uri: AL });
  assert.equal(r.ok, true);
  const said = ha.calls.filter((c) => c.domain === 'alexa_devices');
  assert.equal(said.length, 1);
  assert.deepEqual(said[0].data, { device_id: 'dev-kitchen', text_command: 'play my liked songs on Spotify' });
  assert.deepEqual(web.calls.find((c) => c[0] === 'play').slice(1), ['kitchen0001', { contextUri: AL }]);
});

test('an Echo Spotify reports only as the active player (missing from the device list) gets the exact item, with no wake', async () => {
  const ha = fakeHa({ 'media_player.family_room_echo_dot': { state: 'paused', attributes: { friendly_name: 'Family room Echo Dot' } } });
  const fr = { id: 'b1e2c3d4-aaaa-bbbb-cccc-1234567890ab_amzn_1', name: 'Family room Echo Dot', volume: 92 };
  const web = fakeWeb({ devices: [] });
  web.player = async () => snap({ device: fr, ctx: web.calls.some((c) => c[0] === 'play') ? { uri: PL, type: 'playlist' } : null });
  const m = createMusic({ ha, web, log: silent, verifyMs: 1, wakePollMs: 1, wakeWaitMs: 50 });
  const r = await m.play({ room: 'family_room', uri: PL });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(ha.calls.filter((c) => c.domain === 'alexa_devices').length, 0, 'no wake');
  assert.deepEqual(web.calls.find((c) => c[0] === 'play').slice(1), [fr.id, { contextUri: PL }]);
});

test('Spotify device ids with dashes and underscores (Echo ids such as …_amzn_1) are listed, not dropped', async () => {
  const http = require('http');
  const id = 'b1e2c3d4-aaaa-bbbb-cccc-1234567890ab_amzn_1';
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/api/token')) return res.end(JSON.stringify({ access_token: 'a', expires_in: 3600, scope: 'user-read-playback-state user-modify-playback-state', refresh_token: 'r' }));
    if (req.url.startsWith('/v1/me/player/devices')) return res.end(JSON.stringify({ devices: [{ id, name: 'Family room Echo Dot', is_active: true, is_restricted: false, volume_percent: 40 }, { id: 'abc', name: 'Bad', is_restricted: false }] }));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-dev-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'r', scope: 'user-read-playback-state user-modify-playback-state' }));
  const logs = [];
  const web = createSpotifyWeb({ clientId: 'c', redirectUri: 'http://x/cb', tokenFile, accountsUrl: base, apiUrl: base, log: { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) } });
  try {
    const list = await web.devices();
    assert.deepEqual(list.map((d) => d.id), [id]);
    assert.ok(logs.some((l) => /device dropped name="Bad" why=id-shape len=3/.test(l)));
    assert.ok(!logs.some((l) => l.includes(id)), 'ids are never logged');
  } finally { srv.close(); }
});

test('a start that landed on the wrong item is replayed once', async () => {
  let n = 0;
  const web = fakeWeb({ devices: [{ id: 'kitchen0001', name: 'Kitchen Echo Show 10' }], player: () => { n += 1; return n === 1 ? snap({ ctx: null, item: { ...snap().item, uri: 'spotify:track:0000000000000000000000' } }) : snap(); } });
  const m = createMusic({ ha: fakeHa(), web, log: silent, verifyMs: 1 });
  const r = await m.play({ room: 'kitchen', uri: PL });
  assert.equal(r.ok, true);
  assert.equal(web.calls.filter((c) => c[0] === 'play').length, 2);
});

test('a speaker that never comes online fails with a clear message', async () => {
  const web = fakeWeb({ devices: [] });
  const m = createMusic({ ha: fakeHa(), web, log: silent, wakePollMs: 1, wakeWaitMs: 20 });
  const r = await m.play({ room: 'kitchen', uri: PL });
  assert.equal(r.ok, false);
  assert.equal(r.error, "Kitchen didn't respond");
  assert.equal(web.calls.filter((c) => c[0] === 'play').length, 0);
});

test('next goes to Spotify Connect; previous past 4 s restarts the song', async () => {
  const web = fakeWeb({ player: snap({ pos: 30000 }) });
  const m = createMusic({ ha: fakeHa(), web, log: silent });
  assert.equal((await m.control({ cmd: 'next' })).ok, true);
  assert.deepEqual(web.calls.filter((c) => c[0] === 'control')[0].slice(1, 3), ['next', undefined]);
  await m.control({ cmd: 'previous' });
  assert.deepEqual(web.calls.filter((c) => c[0] === 'control')[1].slice(1, 3), ['seek', 0]);
});

test('when Spotify cannot take a command, the playing room\'s Echo gets it through Home Assistant', async () => {
  const ha = fakeHa();
  const web = fakeWeb({ player: snap(), fail: { control: 404 } });
  const m = createMusic({ ha, web, log: silent });
  const r = await m.control({ cmd: 'next' });
  assert.equal(r.ok, true);
  assert.deepEqual(ha.calls.at(-1), { domain: 'media_player', service: 'media_next_track', data: { entity_id: 'media_player.kitchen_kitchen_echo_show_10' } });
});

test('Family Room volume moves the Denon, never above 0 dB; other rooms move their Echo', async () => {
  const ha = fakeHa();
  const m = createMusic({ ha, web: fakeWeb(), log: silent });
  await m.volume({ room: 'family_room', level: 0.95 });
  assert.deepEqual(ha.calls.at(-1).data, { entity_id: 'media_player.denon_avr_s760h', volume_level: 0.8 });
  await m.volume({ room: 'kitchen', level: 0.33 });
  assert.deepEqual(ha.calls.at(-1).data, { entity_id: 'media_player.kitchen_kitchen_echo_show_10', volume_level: 0.33 });
});

test('the player maps the Connect device back to its room', async () => {
  const m = createMusic({ ha: fakeHa(), web: fakeWeb({ player: snap({ device: { id: 'fr00000001', name: 'Family room Echo Dot', volume: 40 } }) }), log: silent });
  const p = await m.player({ fresh: true });
  assert.equal(p.room, 'family_room');
  assert.equal(p.item.uri, TR);
});

test('request bodies are exact: unknown keys, rooms and uris are refused', () => {
  assert.deepEqual(parsePlay({ room: 'kitchen', uri: PL }), { room: 'kitchen', uri: PL });
  assert.equal(parsePlay({ room: 'kitchen', uri: PL, text: 'play x' }), null);
  assert.equal(parsePlay({ room: 'garage', uri: PL }), null);
  assert.equal(parsePlay({ room: 'kitchen', uri: 'spotify:track:../../x' }), null);
  assert.equal(parseControl({ cmd: 'next', value: 3 }), null);
  assert.deepEqual(parseControl({ cmd: 'seek', value: 12000 }), { cmd: 'seek', value: 12000 });
  assert.equal(parseControl({ cmd: 'repeat', value: 'all' }), null);
  assert.equal(parseVolume({ room: 'everywhere', level: 0.2 }), null);
  assert.equal(parseVolume({ room: 'kitchen', level: 2 }), null);
  assert.deepEqual(parseMove({ room: 'everywhere' }), { room: 'everywhere' });
});

test('playback calls are never held by the 30-second cap (the old start polled itself into a block)', async () => {
  let n = 0;
  const fetchImpl = async (url) => {
    n += 1;
    if (String(url).includes('/api/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'a', expires_in: 3600 }) };
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ devices: [] }) };
  };
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-'));
  fs.writeFileSync(path.join(dir, 'spotify.json'), JSON.stringify({ refresh_token: 'r', scope: 'user-read-playback-state user-modify-playback-state' }));
  const web = createSpotifyWeb({ clientId: 'c', redirectUri: 'http://x/cb', tokenFile: path.join(dir, 'spotify.json'), stateFile: '', fetchImpl, log: silent, budget: { s30: 2 } });
  for (let i = 0; i < 6; i += 1) await web.devices();
  await web.control('next');
  assert.ok(n >= 7);
  await assert.rejects(() => web.search('abc'), (e) => e.code === 'budget');
});

test('v2.9.221: Recently Played is the three playlists played last: starts from here first, then playlists Spotify\'s recent tracks came from; remembered across restarts', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const historyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-hist-')), 'music-recent.json');
  const P = (n) => `spotify:playlist:${String(n).repeat(22).slice(0, 22)}`;
  const saved = [1, 2, 3].map((n) => ({ id: P(n), kind: 'playlist', title: `Saved ${n}`, sub: '', thumb: '' }));
  const recent = [{ id: TR, kind: 'track', title: 'A song', sub: 'X', thumb: '', from: P(7) }, { id: P(2), kind: 'playlist', title: 'Saved 2', sub: '', thumb: '' }];
  const web = fakeWeb({ devices: [{ id: 'kitchen0001', name: 'Kitchen Echo Show 10' }], player: snap({ ctx: { uri: P(3), type: 'playlist' } }) });
  web.status = () => ({ connected: true, player: true });
  web.peek = (id) => ({ at: Date.now(), fresh: true, items: id === 'playlists' ? saved : id === 'recent' ? recent : [] });
  web.contextInfo = async (u) => (u === P(7) ? { uri: u, kind: 'playlist', title: 'Not Saved', sub: '12345678', thumb: '' } : null);
  const m = createMusic({ ha: fakeHa(), web, log: silent, verifyMs: 1, historyFile });
  let h = await m.home();
  assert.deepEqual(h.sections.lately.map((x) => x.title), ['Not Saved', 'Saved 2']);
  assert.equal(h.sections.lately[0].sub, '', 'a numeric owner id is never shown');
  web.player = async () => snap({ ctx: { uri: P(3), type: 'playlist' } });
  await m.play({ room: 'kitchen', uri: TR, ctx: P(3) });
  h = await m.home();
  assert.deepEqual(h.sections.lately.map((x) => x.title), ['Saved 3', 'Not Saved', 'Saved 2']);
  const again = createMusic({ ha: fakeHa(), web, log: silent, historyFile });
  assert.equal((await again.home()).sections.lately[0].title, 'Saved 3', 'kept in data/music-recent.json');
});

test('v2.9.221: an artist page whose album request Spotify refuses with 400 (page limit) steps down to a form it accepts, and remembers it', async () => {
  const http = require('http'); const fs = require('fs'); const os = require('os'); const path = require('path');
  const seen = [];
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/api/token')) return res.end(JSON.stringify({ access_token: 'a', expires_in: 3600, scope: 'user-read-playback-state user-modify-playback-state', refresh_token: 'r' }));
    if (req.url.includes('/albums')) {
      const lim = new URL(req.url, 'http://x').searchParams.get('limit');
      seen.push(lim);
      if (lim === '20') { res.statusCode = 400; return res.end(JSON.stringify({ error: { status: 400, message: 'Invalid limit' } })); }
      return res.end(JSON.stringify({ items: [{ uri: 'spotify:album:1DFixLWuPkv3KT3TnV35m3', name: 'Killin\' Time', artists: [{ name: 'Clint Black' }], images: [], album_type: 'album', release_date: '1989' }] }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-ar-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'r' }));
  const web = createSpotifyWeb({ clientId: 'c', redirectUri: 'http://x/cb', tokenFile, accountsUrl: base, apiUrl: base, log: silent });
  try {
    const g = await web.detail('artist', 'spotify:artist:6ZjFtWeHP9XN7FeKSUe80S');
    assert.deepEqual(g.map((x) => [x.kind, x.items.length]), [['album', 1]]);
    await web.detail('artist', 'spotify:artist:0000000000000000000000');
    assert.deepEqual(seen, ['20', '10', '10'], 'the working form is used straight away next time');
  } finally { srv.close(); }
});
