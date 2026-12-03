'use strict';
// A stand-in for accounts.spotify.com and api.spotify.com, for tests and HA_MOCK=1. It checks what the real services check
// (PKCE verifier against the challenge, single-use codes, redirect_uri, bearer tokens that expire) and records every request
// so tests can assert what was and was not sent. It mirrors the February 2026 Development Mode API: playlist contents live at
// /playlists/{id}/items (entries are `item`) and only for playlists the user owns or collaborates on (403 for the rest), there
// is no artist top-tracks and no /playlists/{id}/tracks (404), and search takes at most 10 per type (400 above). Nothing here
// ever reaches the network.
const http = require('http');
const crypto = require('crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const spotifyId = (s) => { const h = crypto.createHash('sha1').update(String(s)).digest(); let out = ''; for (let i = 0; out.length < 22; i++) out += B62[h[i % h.length] % 62]; return out; };
const SPOT = 'media_player.family_room_bosley_spotify';
// Artwork URLs. By default the Home Assistant media proxy; with behave.cdnArt, Spotify's own CDN hosts the way the real Web API returns
// them (playlists from mosaic.scdn.co, covers from i.scdn.co). Nothing here is ever fetched from the network by a test.
let liveBehave = null;
const cdnUrl = (n, w) => (n % 3 === 0 ? `https://mosaic.scdn.co/${w}/ab67616d${String(n).padStart(8, '0')}` : `https://i.scdn.co/image/ab67616d0000${w === 640 ? 'b273' : w === 300 ? '1e02' : '4851'}${String(n).padStart(8, '0')}`);
const art = (n) => (liveBehave && liveBehave.cdnArt
  ? [{ url: cdnUrl(n, 640), width: 640, height: 640 }, { url: cdnUrl(n, 300), width: 300, height: 300 }, { url: cdnUrl(n, 64), width: 64, height: 64 }]
  : [{ url: `/api/media_player_proxy/${SPOT}?thumb=${n}`, width: 640, height: 640 }, { url: `/api/media_player_proxy/${SPOT}?thumb=${n}`, width: 300, height: 300 }, { url: `/api/media_player_proxy/${SPOT}?thumb=${n}`, width: 64, height: 64 }]);

const TRACKS = [['Midnight Drive', 'Neon Harbor'], ['Midnight Hours', 'Static Bloom'], ['Night Swimming Again', 'Glass Orchard'], ['Neon Nights', 'Neon Harbor'], ['City After Midnight', 'The Paper Lanterns'], ['Slow Lights', 'Static Bloom'], ['Harbor Lights', 'Glass Orchard'], ['Morning Run', 'Copper Fields'], ['Golden Hour Radio', 'Copper Fields'], ['Quiet Engines', 'The Paper Lanterns']];
const ALBUMS = [['Midnight Atlas', 'Neon Harbor'], ['Night Garden', 'Glass Orchard'], ['After Hours Radio', 'Static Bloom'], ['Copper Skies', 'Copper Fields'], ['Lanterns', 'The Paper Lanterns'], ['The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)', 'Various Artists']];
const ARTISTS = ['Neon Harbor', 'Static Bloom', 'Glass Orchard', 'Copper Fields', 'The Paper Lanterns', 'Night Owls Collective'];
// [title, owner display name, collaborative]. Bosley is the signed-in user (id ME_ID); Spotify's and Sam's are not his.
const PLAYLISTS = [['Midnight Drive Mix', 'Spotify'], ['Night Focus', 'Bosley'], ['Late Night Jazz Piano', 'Spotify'], ['Morning Run', 'Bosley'], ['Dinner Party', 'Spotify'], ['Sam Midnight Followed', 'Sam'], ['Midnight Road Trip', 'Sam', true], ['Time Life Treasury of Christmas', 'Time Life']];
const ME_ID = 'mock-me';
const MOCK_DEVICES = [['Living Room Echo', 'Echo'], ['Kitchen Echo Show 10', 'Echo'], ['Office Echo Show 8', 'Echo'], ['Basement Echo Dot', 'Echo'], ['Family room Echo Dot', 'Echo'], ['Everywhere', 'Speaker']];
const ownerOf = (name) => ({ id: name === 'Bosley' ? ME_ID : String(name).toLowerCase(), display_name: name });
const playlistObj = (pl, imgs) => ({ uri: `spotify:playlist:${spotifyId(`p${pl[0]}`)}`, name: pl[0], owner: ownerOf(pl[1]), collaborative: pl[2] === true, images: imgs });
const mineOnly = (pl) => pl[1] === 'Bosley' || pl[2] === true;
const SHOWS = [['Midnight Radio Hour', 'Harbor Audio'], ['The Night Shift', 'Lantern Media'], ['Morning Briefing', 'Copper Press']];

const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
const matches = (q, ...parts) => { const hay = parts.join(' ').toLowerCase(); return words(q).every((w) => hay.includes(w)); };

function catalog(q, limit) {
  const take = (list) => list.slice(0, limit);
  let n = 0;
  const tracks = take(TRACKS.filter(([t, a]) => matches(q, t, a))).map(([t, a]) => ({ id: spotifyId(`t${t}`), uri: `spotify:track:${spotifyId(`t${t}`)}`, name: t, artists: [{ name: a }], album: { images: art(100 + n++) } }));
  const albums = take(ALBUMS.filter(([t, a]) => matches(q, t, a))).map(([t, a]) => ({ uri: `spotify:album:${spotifyId(`a${t}`)}`, name: t, artists: [{ name: a }], images: art(110 + n++) }));
  const artists = take(ARTISTS.filter((a) => matches(q, a))).map((a) => ({ uri: `spotify:artist:${spotifyId(`r${a}`)}`, name: a, images: art(120 + n++) }));
  const playlists = take(PLAYLISTS.filter(([t, o]) => matches(q, t, o))).map((pl) => playlistObj(pl, art(130 + n++)));
  const shows = take(SHOWS.filter(([t, p]) => matches(q, t, p))).map(([t, p]) => ({ uri: `spotify:show:${spotifyId(`s${t}`)}`, name: t, publisher: p, images: art(140 + n++) }));
  // The real API returns null entries in playlists and shows now and then.
  if (playlists.length) playlists.splice(1, 0, null);
  if (shows.length) shows.unshift(null);
  return { tracks: { items: tracks }, albums: { items: albums }, artists: { items: artists }, playlists: { items: playlists }, shows: { items: shows } };
}

// Inside an album, playlist or artist. The catalog's ids are hashes of the names, so the lookup goes by id.
function inside(kind, id) {
  const byId = (prefix, list, pick) => list.find((x) => spotifyId(`${prefix}${pick(x)}`) === id);
  const trackRow = (t, a, n) => ({ id: spotifyId(`t${t}`), uri: `spotify:track:${spotifyId(`t${t}`)}`, name: t, artists: [{ name: a }], album: { images: art(150 + n) }, track_number: n + 1, duration_ms: 150000 + n * 23000 });
  const pool = (seed) => TRACKS.map((_, i) => TRACKS[(i + seed) % TRACKS.length]);
  if (kind === 'album') {
    const al = byId('a', ALBUMS, (x) => x[0]);
    if (!al) return null;
    const seed = ALBUMS.indexOf(al);
    return { items: pool(seed).slice(0, 7).map(([t, a], n) => ({ ...trackRow(t, al[1], n), album: undefined })) };
  }
  if (kind === 'playlist') {
    const pl = byId('p', PLAYLISTS, (x) => x[0]);
    if (!pl) return null;
    const seed = PLAYLISTS.indexOf(pl) + 2;
    const entries = pool(seed).slice(0, 9).map(([t, a], n) => { const al = ALBUMS[(seed + n) % ALBUMS.length]; return { item: { ...trackRow(t, a, n), album: { id: spotifyId(`a${al[0]}`), uri: `spotify:album:${spotifyId(`a${al[0]}`)}`, name: al[0], artists: [{ name: al[1] }], images: art(150 + n) } } }; });
    // The real API returns null items, local files and episodes inside playlists.
    entries.splice(2, 0, { item: null }, { item: { uri: 'spotify:local:::Home Demo:180', name: 'Home Demo', artists: [] } });
    return { items: entries };
  }
  const ar = byId('r', ARTISTS, (x) => x);
  if (!ar) return null;
  return {
    albums: { items: ALBUMS.filter(([, a]) => a === ar).concat(ALBUMS.slice(0, 2)).map(([t, a]) => ({ uri: `spotify:album:${spotifyId(`a${t}`)}`, name: t, artists: [{ name: a }], images: art(160) })) },
  };
}

async function startMockSpotify({ clientId = 'mock-client-id', port = 0, expiresIn = 3600, rotate = false } = {}) {
  const codes = new Map();
  const refreshes = new Set();
  const accesses = new Map();
  const calls = [];
  const behave = {
    limit429: 0, retryAfter: 1, failToken: 0, expire: false, failDetail: false, noPlaylistScope: false, noNowScope: false, playing: null,
    noPlayerScope: false, meId: '', meStatus: 0, collabOff: false, playStatus: 0, itemsMetadataOnly: false, requireTransfer: false, onPlay: null,
    // No Connect devices are listed unless a test sets them (MOCK_DEVICES is the usual set): the room start then takes the Home Assistant path.
    devices: [],
    active: '', plays: [], transfers: [], me: 0, nowPlayed: null,
    scope: null, noLibraryScope: false, noFollowScope: false, noModifyScope: false, cdnArt: false,
  };
  liveBehave = behave;
  const extras = [];
  const savedTracks = new Set();
  const savedAlbums = new Set();
  const followedArtists = new Set();
  const unfollowed = new Set();
  const deviceId = (name) => spotifyId(`dev${name}`);
  let seq = 0;
  let base = '';

  const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c).toString('utf8'))); });
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body, (k, v) => (k === 'collaborative' && behave.collabOff ? false : v))); };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/authorize') {
      const q = u.searchParams;
      calls.push({ kind: 'authorize', query: Object.fromEntries(q) });
      if (q.get('client_id') !== clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') || !q.get('redirect_uri')) { res.writeHead(400); res.end('bad authorize'); return; }
      const code = `code-${++seq}`;
      codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri'), used: false, scope: q.get('scope') || '' });
      const back = new URL(q.get('redirect_uri'));
      back.searchParams.set('code', code); back.searchParams.set('state', q.get('state'));
      res.writeHead(302, { Location: back.href }); res.end();
      return;
    }
    if (req.method === 'POST' && u.pathname === '/api/token') {
      const body = new URLSearchParams(await readBody(req));
      calls.push({ kind: 'token', body: Object.fromEntries(body), contentType: req.headers['content-type'], auth: req.headers.authorization || null });
      if (behave.failToken > 0) { behave.failToken -= 1; json(res, 503, { error: 'server_error' }); return; }
      if (body.get('client_id') !== clientId) { json(res, 400, { error: 'invalid_client' }); return; }
      if (body.get('grant_type') === 'authorization_code') {
        const c = codes.get(body.get('code'));
        const ok = c && !c.used && c.redirect === body.get('redirect_uri') && body.get('code_verifier') && b64url(crypto.createHash('sha256').update(body.get('code_verifier')).digest()) === c.challenge;
        if (c) c.used = true;
        if (!ok) { json(res, 400, { error: 'invalid_grant', error_description: 'bad code' }); return; }
        const refresh = `refresh-${++seq}`;
        const access = `access-${++seq}`;
        refreshes.add(refresh); accesses.set(access, Date.now() + expiresIn * 1000);
        json(res, 200, { access_token: access, token_type: 'Bearer', expires_in: expiresIn, refresh_token: refresh, scope: behave.scope != null ? behave.scope : (c.scope || '') });
        return;
      }
      if (body.get('grant_type') === 'refresh_token') {
        const r = body.get('refresh_token');
        if (!refreshes.has(r)) { json(res, 400, { error: 'invalid_grant', error_description: 'Refresh token revoked' }); return; }
        const access = `access-${++seq}`;
        accesses.set(access, Date.now() + expiresIn * 1000);
        const out = { access_token: access, token_type: 'Bearer', expires_in: expiresIn, scope: behave.scope != null ? behave.scope : '' };
        if (rotate) { refreshes.delete(r); out.refresh_token = `refresh-${++seq}`; refreshes.add(out.refresh_token); }
        json(res, 200, out);
        return;
      }
      json(res, 400, { error: 'unsupported_grant_type' });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/search') {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      calls.push({ kind: 'search', query: Object.fromEntries(u.searchParams), bearer });
      const until = accesses.get(bearer);
      if (!until || until <= Date.now() || behave.expire) { behave.expire = false; accesses.delete(bearer); json(res, 401, { error: { status: 401, message: 'The access token expired' } }); return; }
      if (behave.limit429 > 0) { behave.limit429 -= 1; json(res, 429, { error: { status: 429, message: 'API rate limit exceeded' } }, { 'Retry-After': String(behave.retryAfter) }); return; }
      if (u.searchParams.get('limit') !== null && !(Number(u.searchParams.get('limit')) >= 1 && Number(u.searchParams.get('limit')) <= 10)) { json(res, 400, { error: { status: 400, message: 'Invalid limit' } }); return; }
      const limit = Number(u.searchParams.get('limit')) || 5;
      json(res, 200, catalog(u.searchParams.get('q'), limit));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/playlists') {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      calls.push({ kind: 'me-playlists', query: Object.fromEntries(u.searchParams), bearer });
      const until = accesses.get(bearer);
      if (!until || until <= Date.now() || behave.expire) { behave.expire = false; accesses.delete(bearer); json(res, 401, { error: { status: 401, message: 'The access token expired' } }); return; }
      if (behave.limit429 > 0) { behave.limit429 -= 1; json(res, 429, { error: { status: 429, message: 'API rate limit exceeded' } }, { 'Retry-After': String(behave.retryAfter) }); return; }
      if (behave.noPlaylistScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      // Like the real thing, the list holds what he owns and also what he follows: editorial and other people's playlists.
      const mine = ['Morning Run', 'Dinner Party', 'Night Focus', 'Midnight Drive Mix', 'Late Night Jazz Piano', 'Sam Midnight Followed', 'Midnight Road Trip', 'Time Life Treasury of Christmas']
        .map((t, i) => playlistObj(PLAYLISTS.find((x) => x[0] === t), art(140 + i)))
        .filter((x) => x && !unfollowed.has(x.uri));
      const created = extras.filter((x) => !unfollowed.has(x.uri)).map((x, i) => ({ uri: x.uri, name: x.name, owner: ownerOf('Bosley'), collaborative: false, images: art(200 + i) }));
      const items = created.concat(mine);
      items.splice(Math.min(1, items.length), 0, null);
      json(res, 200, { items, total: items.length });
      return;
    }
    const authed = () => {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const until = accesses.get(bearer);
      if (!until || until <= Date.now() || behave.expire) { behave.expire = false; accesses.delete(bearer); json(res, 401, { error: { status: 401, message: 'The access token expired' } }); return null; }
      return bearer;
    };
    const albumOf = (title) => { const al = ALBUMS.find((x) => x[0] === title); return al ? { uri: `spotify:album:${spotifyId(`a${al[0]}`)}`, name: al[0], artists: [{ name: al[1] }], images: art(160) } : undefined; };
    if (req.method === 'GET' && u.pathname === '/v1/me/player/currently-playing') {
      calls.push({ kind: 'now', query: Object.fromEntries(u.searchParams) });
      if (!authed()) return;
      if (behave.noNowScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      const p = behave.playing;
      // What the last play PUT started, as the real player reports it: the track (the offset, the first uri, or a context's first
      // song) with its context.
      if (!p && behave.nowPlayed) {
        const n = behave.nowPlayed;
        const uri = (n.offset && n.offset.uri) || (Array.isArray(n.uris) && n.uris[0]) || `spotify:track:${spotifyId(`t${TRACKS[0][0]}`)}`;
        const tr = TRACKS.find(([t]) => `spotify:track:${spotifyId(`t${t}`)}` === uri) || TRACKS[0];
        const ctx = n.context_uri ? { type: n.context_uri.split(':')[1], uri: n.context_uri } : null;
        json(res, 200, { is_playing: true, currently_playing_type: 'track', item: { type: 'track', uri: `spotify:track:${spotifyId(`t${tr[0]}`)}`, name: tr[0], artists: [{ name: tr[1] }], album: albumOf(ALBUMS[0][0]) }, context: ctx });
        return;
      }
      if (!p) { res.writeHead(204); res.end(); return; }
      const ctx = p.context ? { type: p.context.type, uri: `spotify:${p.context.type}:${spotifyId(`${p.context.type === 'playlist' ? 'p' : 'a'}${p.context.name}`)}` } : null;
      if (p.episode) { json(res, 200, { is_playing: true, currently_playing_type: 'episode', item: { type: 'episode', uri: `spotify:episode:${spotifyId('e1')}`, name: 'Episode', show: { uri: `spotify:show:${spotifyId('sMorning Briefing')}` } }, context: ctx }); return; }
      json(res, 200, { is_playing: true, currently_playing_type: 'track', item: { type: 'track', uri: `spotify:track:${spotifyId(`t${p.track[0]}`)}`, name: p.track[0], artists: [{ name: p.track[1] }], ...(p.album ? { album: albumOf(p.album) } : { album: { name: 'Local', images: [] } }) }, context: ctx });
      return;
    }
    const trk = /^\/v1\/tracks\/([0-9A-Za-z]{10,40})$/.exec(u.pathname);
    if (req.method === 'GET' && trk) {
      calls.push({ kind: 'track', id: trk[1], query: Object.fromEntries(u.searchParams) });
      if (!authed()) return;
      const t = TRACKS.find(([n]) => spotifyId(`t${n}`) === trk[1]);
      if (!t) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      json(res, 200, { uri: `spotify:track:${trk[1]}`, name: t[0], artists: [{ name: t[1] }], album: albumOf(behave.trackAlbum || ALBUMS[0][0]) });
      return;
    }
    const alr = /^\/v1\/albums\/([0-9A-Za-z]{10,40})$/.exec(u.pathname);
    if (req.method === 'GET' && alr) {
      calls.push({ kind: 'album', id: alr[1], query: Object.fromEntries(u.searchParams) });
      if (!authed()) return;
      const al = ALBUMS.find(([n]) => spotifyId(`a${n}`) === alr[1]);
      if (!al) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      json(res, 200, { uri: `spotify:album:${alr[1]}`, name: al[0], artists: [{ name: al[1] }], images: art(160) });
      return;
    }
    const shr = /^\/v1\/shows\/([0-9A-Za-z]{10,40})\/episodes$/.exec(u.pathname);
    if (req.method === 'GET' && shr) {
      calls.push({ kind: 'detail', what: 'shows/episodes', id: shr[1], query: Object.fromEntries(u.searchParams) });
      if (!authed()) return;
      const sh = SHOWS.find(([n]) => spotifyId(`s${n}`) === shr[1]);
      if (!sh) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      json(res, 200, { items: [null, 1, 2, 3, 4].map((n) => (n ? { uri: `spotify:episode:${spotifyId(`e${sh[0]}${n}`)}`, name: `${sh[0]}: Episode ${n}`, release_date: `2026-11-0${n}`, images: art(180 + n) } : null)) });
      return;
    }
    const plr = /^\/v1\/playlists\/([0-9A-Za-z]{10,40})$/.exec(u.pathname);
    if (req.method === 'GET' && plr) {
      calls.push({ kind: 'playlist', id: plr[1], query: Object.fromEntries(u.searchParams) });
      if (!authed()) return;
      const pl = PLAYLISTS.find(([n]) => spotifyId(`p${n}`) === plr[1]);
      if (!pl) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      json(res, 200, { name: pl[0], images: art(170), owner: ownerOf(pl[1]), collaborative: pl[2] === true });
      return;
    }
    const d = /^\/v1\/(albums|playlists|artists)\/([0-9A-Za-z]{10,40})\/(tracks|items|top-tracks|albums)$/.exec(u.pathname);
    if (req.method === 'GET' && d) {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const kind = { albums: 'album', playlists: 'playlist', artists: 'artist' }[d[1]];
      calls.push({ kind: 'detail', what: `${d[1]}/${d[3]}`, id: d[2], query: Object.fromEntries(u.searchParams), bearer });
      const until = accesses.get(bearer);
      if (!until || until <= Date.now() || behave.expire) { behave.expire = false; accesses.delete(bearer); json(res, 401, { error: { status: 401, message: 'The access token expired' } }); return; }
      if (behave.failDetail) { json(res, 500, { error: { status: 500, message: 'Server error' } }); return; }
      const valid = (kind === 'album' && d[3] === 'tracks') || (kind === 'playlist' && d[3] === 'items') || (kind === 'artist' && d[3] === 'albums');
      if (!valid) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      const body = inside(kind, d[2]);
      if (!body) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      if (kind === 'playlist') {
        const pl = PLAYLISTS.find(([n]) => spotifyId(`p${n}`) === d[2]);
        if (!mineOnly(pl)) { json(res, 403, { error: { status: 403, message: 'Forbidden' } }); return; }
        if (behave.itemsMetadataOnly) { json(res, 200, { href: 'x' }); return; }
      }
      if (d[3] === 'albums' && kind === 'artist') json(res, 200, body.albums);
      else json(res, 200, body);
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me') {
      calls.push({ kind: 'me' });
      if (!authed()) return;
      if (behave.meStatus) { json(res, behave.meStatus, { error: { status: behave.meStatus, message: 'Failed' } }); return; }
      json(res, 200, { id: behave.meId || ME_ID, display_name: 'Bosley' });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/player/devices') {
      calls.push({ kind: 'devices' });
      if (!authed()) return;
      if (behave.noPlayerScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, { devices: behave.devices.map(([name, type]) => ({ id: deviceId(name), name, type, is_active: behave.active === name, is_restricted: false, volume_percent: 40 })) });
      return;
    }
    if (req.method === 'PUT' && (u.pathname === '/v1/me/player/play' || u.pathname === '/v1/me/player')) {
      const raw = await readBody(req);
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = null; }
      const transfer = u.pathname === '/v1/me/player';
      const target = transfer ? (body && Array.isArray(body.device_ids) ? body.device_ids[0] : '') : u.searchParams.get('device_id');
      const call = { kind: transfer ? 'transfer' : 'play', device: target, body, contentType: req.headers['content-type'] };
      calls.push(call);
      if (!authed()) return;
      if (!body) { json(res, 400, { error: { status: 400, message: 'Malformed body' } }); return; }
      if (behave.noPlayerScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      const dev = behave.devices.find(([name]) => deviceId(name) === target);
      if (!dev) { json(res, 404, { error: { status: 404, message: 'Device not found', reason: 'NO_ACTIVE_DEVICE' } }); return; }
      if (behave.playStatus) { json(res, behave.playStatus, { error: { status: behave.playStatus, message: 'Failed' } }); return; }
      // A device that is listed but not active needs a transfer first, as the real API does for a sleeping Echo.
      if (!transfer && behave.requireTransfer && behave.active !== dev[0]) { json(res, 404, { error: { status: 404, message: 'Device not found', reason: 'NO_ACTIVE_DEVICE' } }); return; }
      if (transfer || behave.requireTransfer) behave.active = dev[0];
      (transfer ? behave.transfers : behave.plays).push({ device: dev[0], body });
      if (!transfer) behave.nowPlayed = body;
      if (behave.onPlay) behave.onPlay({ device: dev[0], body, transfer });
      res.writeHead(204); res.end();
      return;
    }
    const wantIds = () => String(u.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const extraById = (id) => extras.find((x) => x.id === id);
    const playlistById = (id) => extraById(id) || PLAYLISTS.find((x) => spotifyId(`p${x[0]}`) === id);

    // v2.9.39: the library rails without a playing session.
    if (req.method === 'GET' && u.pathname === '/v1/me/player/recently-played') {
      calls.push({ kind: 'recent' });
      if (!authed()) return;
      const items = TRACKS.slice(0, 8).map(([t, a], i) => ({ track: { id: spotifyId(`t${t}`), uri: `spotify:track:${spotifyId(`t${t}`)}`, name: t, artists: [{ name: a }], album: { uri: `spotify:album:${spotifyId(`a${ALBUMS[i % ALBUMS.length][0]}`)}`, name: ALBUMS[i % ALBUMS.length][0], artists: [{ name: a }], images: art(160 + i) } }, context: i % 3 === 0 ? { type: 'album', uri: `spotify:album:${spotifyId(`a${ALBUMS[i % ALBUMS.length][0]}`)}` } : null }));
      json(res, 200, { items });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/albums') {
      calls.push({ kind: 'my-albums' });
      if (!authed()) return;
      if (behave.noLibraryScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, { items: ALBUMS.map(([t, a], i) => ({ album: { uri: `spotify:album:${spotifyId(`a${t}`)}`, name: t, artists: [{ name: a }], images: art(170 + i) } })) });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/following' && u.searchParams.get('type') === 'artist') {
      calls.push({ kind: 'my-artists' });
      if (!authed()) return;
      if (behave.noFollowScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, { artists: { items: ARTISTS.map((a, i) => ({ uri: `spotify:artist:${spotifyId(`r${a}`)}`, name: a, images: art(180 + i) })) } });
      return;
    }
    if (req.method === 'GET' && /^\/v1\/tracks\/[0-9A-Za-z]+$/.test(u.pathname)) {
      calls.push({ kind: 'track' });
      if (!authed()) return;
      const id = u.pathname.split('/').pop();
      const i = TRACKS.findIndex(([t]) => spotifyId(`t${t}`) === id);
      if (i < 0) { json(res, 404, { error: { status: 404, message: 'Not found' } }); return; }
      const al = ALBUMS[i % ALBUMS.length];
      json(res, 200, { uri: `spotify:track:${id}`, name: TRACKS[i][0], album: { uri: `spotify:album:${spotifyId(`a${al[0]}`)}`, name: al[0], artists: [{ name: al[1] }], images: art(190 + i) } });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/tracks/contains') {
      if (!authed()) return;
      if (behave.noLibraryScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, wantIds().map((id) => savedTracks.has(id)));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/albums/contains') {
      if (!authed()) return;
      if (behave.noLibraryScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, wantIds().map((id) => savedAlbums.has(id)));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/v1/me/following/contains') {
      if (!authed()) return;
      if (behave.noFollowScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      json(res, 200, wantIds().map((id) => followedArtists.has(id)));
      return;
    }
    if ((req.method === 'PUT' || req.method === 'DELETE') && u.pathname === '/v1/me/tracks') {
      calls.push({ kind: 'lib-tracks', method: req.method, ids: wantIds() });
      if (!authed()) return;
      if (behave.noLibraryScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      for (const id of wantIds()) { if (req.method === 'PUT') savedTracks.add(id); else savedTracks.delete(id); }
      res.writeHead(200); res.end();
      return;
    }
    if ((req.method === 'PUT' || req.method === 'DELETE') && u.pathname === '/v1/me/albums') {
      calls.push({ kind: 'lib-albums', method: req.method, ids: wantIds() });
      if (!authed()) return;
      if (behave.noLibraryScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      for (const id of wantIds()) { if (req.method === 'PUT') savedAlbums.add(id); else savedAlbums.delete(id); }
      res.writeHead(200); res.end();
      return;
    }
    if ((req.method === 'PUT' || req.method === 'DELETE') && u.pathname === '/v1/me/following') {
      calls.push({ kind: 'follow-artists', method: req.method, ids: wantIds() });
      if (!authed()) return;
      if (behave.noFollowScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      for (const id of wantIds()) { if (req.method === 'PUT') followedArtists.add(id); else followedArtists.delete(id); }
      res.writeHead(204); res.end();
      return;
    }
    if (req.method === 'POST' && u.pathname === '/v1/me/playlists') {
      const raw = await readBody(req);
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = null; }
      calls.push({ kind: 'create-playlist', body });
      if (!authed()) return;
      if (behave.noModifyScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      const name = body && typeof body.name === 'string' ? body.name : '';
      if (!name) { json(res, 400, { error: { status: 400, message: 'Missing name' } }); return; }
      const id = spotifyId(`px${name}${++seq}`);
      const uri = `spotify:playlist:${id}`;
      extras.unshift({ id, uri, name, tracks: [] });
      json(res, 201, { uri, name, owner: ownerOf('Bosley'), collaborative: false, images: [] });
      return;
    }
    const plEdit = /^\/v1\/playlists\/([0-9A-Za-z]{10,40})$/.exec(u.pathname);
    if (plEdit && req.method === 'PUT') {
      const raw = await readBody(req);
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = null; }
      calls.push({ kind: 'rename-playlist', id: plEdit[1], body });
      if (!authed()) return;
      if (behave.noModifyScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      const hit = extraById(plEdit[1]);
      if (hit && body && typeof body.name === 'string' && body.name) hit.name = body.name;
      res.writeHead(200); res.end();
      return;
    }
    const plFol = /^\/v1\/playlists\/([0-9A-Za-z]{10,40})\/followers$/.exec(u.pathname);
    if (plFol && (req.method === 'PUT' || req.method === 'DELETE')) {
      calls.push({ kind: req.method === 'PUT' ? 'follow-playlist' : 'unfollow-playlist', id: plFol[1] });
      if (!authed()) return;
      if (behave.noModifyScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      if (req.method === 'DELETE') {
        unfollowed.add(`spotify:playlist:${plFol[1]}`);
        const ix = extras.findIndex((x) => x.id === plFol[1]);
        if (ix >= 0) extras.splice(ix, 1);
      } else unfollowed.delete(`spotify:playlist:${plFol[1]}`);
      res.writeHead(200); res.end();
      return;
    }
    const plItems = /^\/v1\/playlists\/([0-9A-Za-z]{10,40})\/items$/.exec(u.pathname);
    if (plItems && (req.method === 'POST' || req.method === 'DELETE')) {
      const raw = await readBody(req);
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = null; }
      calls.push({ kind: req.method === 'POST' ? 'add-items' : 'remove-items', id: plItems[1], body });
      if (!authed()) return;
      if (behave.noModifyScope) { json(res, 403, { error: { status: 403, message: 'Insufficient client scope' } }); return; }
      const hit = extraById(plItems[1]);
      if (req.method === 'POST' && hit && body && Array.isArray(body.uris)) hit.tracks.push(...body.uris);
      if (req.method === 'DELETE' && hit && body && Array.isArray(body.tracks)) {
        const drop = new Set(body.tracks.map((x) => x && x.uri));
        hit.tracks = hit.tracks.filter((u) => !drop.has(u));
      }
      json(res, 200, { snapshot_id: 'snap' });
      return;
    }

    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  return {
    url: base, accountsUrl: base, apiUrl: base, clientId, calls, behave, extras, savedTracks, savedAlbums, followedArtists,
    // What the browser does at the authorize URL: -> the redirect_uri URL carrying code and state, or null.
    async authorize(authUrl) {
      const res = await fetch(authUrl, { redirect: 'manual' });
      return res.status === 302 ? res.headers.get('location') : null;
    },
    issueRefresh() { const r = `refresh-${++seq}`; refreshes.add(r); return r; },
    revokeRefresh() { refreshes.clear(); },
    expireAccess() { for (const k of accesses.keys()) accesses.set(k, 0); },
    refreshTokens: () => [...refreshes],
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

module.exports = { startMockSpotify, catalog, spotifyId, ME_ID, MOCK_DEVICES };
