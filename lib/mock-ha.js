'use strict';
// A tiny in-process fake Home Assistant: REST (services, camera_proxy, media_player_proxy) and the
// websocket protocol the server uses. Powers HA_MOCK=1 and the tests. It listens on loopback only.
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const { makeFixtures } = require('./fixtures');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let head;
  if (body.length < 126) head = Buffer.from([0x80 | opcode, body.length]);
  else if (body.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(body.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2); }
  return Buffer.concat([head, body]);
}

// -> { frames: [{opcode, payload}], rest: Buffer }
function decodeFrames(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off]; const b1 = buf[off + 1];
    let len = b1 & 0x7f; let p = off + 2;
    if (len === 126) { if (buf.length - p < 2) break; len = buf.readUInt16BE(p); p += 2; }
    else if (len === 127) { if (buf.length - p < 8) break; len = Number(buf.readBigUInt64BE(p)); p += 8; }
    const masked = (b1 & 0x80) !== 0;
    if (buf.length - p < (masked ? 4 : 0) + len) break;
    let mask = null;
    if (masked) { mask = buf.subarray(p, p + 4); p += 4; }
    const payload = Buffer.from(buf.subarray(p, p + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    frames.push({ opcode: b0 & 0x0f, payload });
    off = p + len;
  }
  return { frames, rest: buf.subarray(off) };
}

// HA's generic camera placeholder: a small 640x480 grayscale PNG, identical for every camera that has no still.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function placeholderPng() {
  const w = 640; const h = 480;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const ring = Math.abs(Math.hypot(x - w / 2, y - h / 2) - 90) < 3 ? 70 : 0;
      raw[y * (w + 1) + 1 + x] = 150 + ((x >> 5) + (y >> 5)) % 2 * 18 + ring;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const PLAYLIST = [
  ['Midnight City', 'M83'], ['Genesis', 'Grimes'], ['Dreams', 'Fleetwood Mac'], ['Electric Feel', 'MGMT'], ['Pink + White', 'Frank Ocean'],
];

const SPOTIFY_ID = 'media_player.family_room_bosley_spotify';
const spotThumb = (n) => `/api/media_player_proxy/${SPOTIFY_ID}?thumb=${n}`;
const spotItem = (id, title, n, { cls = 'playlist', type = `spotify://${cls}`, play = true } = {}) => ({ title, media_class: cls, media_content_id: `spotify:${cls}:${id}`, media_content_type: type, can_play: play, can_expand: true, thumbnail: spotThumb(n), children_media_class: 'track' });
const SPOTIFY_RECENT = ['Daily Mix 1', 'Discover Weekly', 'Release Radar', 'Chill Hits', 'Late Night Jazz', 'Focus Flow', 'Road Trip', 'Throwback 90s', 'Indie Mix', 'Sunday Morning'].map((t, i) => spotItem(`recent${i}`, t, i));
const SPOTIFY_LISTS = ['Morning Run', 'Dinner Party', 'Rainy Day', 'Late Night Jazz Piano', 'Cooking Together', 'Road Trip Classics'].map((t, i) => spotItem(`list${i}`, t, 20 + i));
const SPOTIFY_FEATURED = ['Today\'s Top Hits', 'RapCaviar'].map((t, i) => spotItem(`feat${i}`, t, 40 + i));
const SPOTIFY_ARTISTS = ['M83', 'Grimes', 'Fleetwood Mac', 'MGMT', 'Frank Ocean', 'Khruangbin', 'Tame Impala', 'Phoebe Bridgers'].map((t, i) => spotItem(`artist${i}`, t, 50 + i, { cls: 'artist' }));
const SPOTIFY_ALBUMS = ['Hurry Up, We\'re Dreaming', 'Visions', 'Rumours', 'Oracular Spectacular', 'Blonde', 'Con Todo El Mundo', 'Currents', 'Punisher', 'Random Access Memories', 'Midnights'].map((t, i) => spotItem(`album${i}`, t, 60 + i, { cls: 'album' }));
const SPOTIFY_SHOWS = ['The Daily', 'Radiolab', 'Hardcore History'].map((t, i) => spotItem(`show${i}`, t, 80 + i, { cls: 'podcast', type: 'spotify://show' }));
const spotFolder = (title, id, type, children) => ({ title, media_class: 'directory', media_content_id: id, media_content_type: type, can_play: false, can_expand: true, ...(children ? { children } : {}) });
const SPOTIFY_FOLDERS = [
  ['Featured Playlists', 'spotify:featured', 'spotify://featured_playlists', SPOTIFY_FEATURED],
  ['Playlists', 'spotify:playlists', 'spotify://current_user_playlists', SPOTIFY_LISTS],
  ['Artists', 'spotify:artists', 'spotify://current_user_followed_artists', SPOTIFY_ARTISTS],
  ['Albums', 'spotify:albums', 'spotify://current_user_saved_albums', SPOTIFY_ALBUMS],
  ['Podcasts', 'spotify:shows', 'spotify://current_user_saved_shows', SPOTIFY_SHOWS],
  ['Recently played', 'spotify:recent', 'spotify://current_user_recently_played', SPOTIFY_RECENT],
];
const SPOTIFY_ALL = [...SPOTIFY_RECENT, ...SPOTIFY_LISTS, ...SPOTIFY_FEATURED, ...SPOTIFY_ARTISTS, ...SPOTIFY_ALBUMS, ...SPOTIFY_SHOWS];
// What is inside an album, a playlist or an artist, as the Spotify integration's browse tree serves it: playable tracks that
// cannot be expanded; an artist also has albums.
const SPOT_TRACKS = ['Opening Night', 'Glass Rooms', 'Slow Burn', 'Paper Moons', 'Harbor Lights', 'Last Train Home', 'Afterglow', 'Quiet Hours'];
const spotTrack = (parent, n) => ({ title: SPOT_TRACKS[n % SPOT_TRACKS.length], media_class: 'track', media_content_id: `spotify:track:${parent}trk${n}0000`, media_content_type: 'spotify://track', can_play: true, can_expand: false, thumbnail: spotThumb(200 + n), children_media_class: null });
const spotInside = (item) => {
  const tracks = (count) => Array.from({ length: count }, (_, n) => spotTrack(item.media_content_id.split(':')[2], n));
  if (item.media_class === 'artist') return spotFolder(item.title, item.media_content_id, item.media_content_type, [...tracks(3), spotItem(`${item.media_content_id.split(':')[2]}alb0`, `${item.title} Live`, 90, { cls: 'album' }), spotItem(`${item.media_content_id.split(':')[2]}alb1`, `${item.title} Sessions`, 91, { cls: 'album' })]);
  if (item.media_class === 'album' || item.media_class === 'playlist') return spotFolder(item.title, item.media_content_id, item.media_content_type, tracks(item.media_class === 'album' ? 6 : 8));
  return null;
};
const SPOTIFY_TREE = {
  top: { ...spotFolder('Spotify', 'library', 'spotify://library'), children: SPOTIFY_FOLDERS.map(([t, id, type]) => spotFolder(t, id, type)) },
  ...Object.fromEntries(SPOTIFY_FOLDERS.map(([t, id, type, kids]) => [id, spotFolder(t, id, type, kids)])),
};

const hsToRgb = (h, s) => {
  const c = s / 100; const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = 1 - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255));
};

function cameraSvg(id, tick) {
  const seed = [...id].reduce((a, c) => a + c.charCodeAt(0), 0);
  const hue = 200 + (seed % 40);
  const drift = (tick % 20) * 3;
  const sky = `hsl(${hue} 35% 22%)`; const ground = `hsl(${hue - 40} 18% 14%)`;
  const scene = id.includes('garage')
    ? `<rect x="150" y="120" width="340" height="190" rx="6" fill="hsl(${hue} 15% 30%)"/><rect x="170" y="140" width="300" height="170" fill="hsl(${hue} 12% 20%)"/><rect x="${230 + drift}" y="235" width="170" height="52" rx="14" fill="hsl(${hue} 10% 38%)"/><circle cx="${262 + drift}" cy="290" r="14" fill="#0b0f18"/><circle cx="${370 + drift}" cy="290" r="14" fill="#0b0f18"/>`
    : id.includes('backyard')
      ? `<rect x="0" y="230" width="640" height="130" fill="hsl(130 25% 15%)"/><circle cx="${120 + drift}" cy="150" r="64" fill="hsl(140 28% 20%)"/><rect x="${112 + drift}" y="190" width="16" height="90" fill="#2a2018"/><circle cx="540" cy="70" r="22" fill="hsl(48 70% 78%)" opacity=".85"/>`
      : `<rect x="250" y="70" width="140" height="250" rx="8" fill="hsl(${hue + 20} 30% 28%)"/><rect x="262" y="82" width="116" height="226" fill="hsl(${hue + 20} 25% 20%)"/><circle cx="360" cy="200" r="7" fill="hsl(48 70% 70%)"/><rect x="${40 + drift * 4}" y="250" width="40" height="70" rx="18" fill="hsl(${hue} 10% 42%)" opacity=".7"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="${ground}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><rect y="300" width="640" height="60" fill="${ground}"/>${scene}</svg>`;
}

function artSvg(title) {
  const h = [...String(title)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 70% 55%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360} 65% 28%)"/></linearGradient></defs><rect width="300" height="300" fill="url(#a)"/><circle cx="210" cy="90" r="70" fill="hsl(${(h + 30) % 360} 80% 70%)" opacity=".55"/><circle cx="90" cy="220" r="90" fill="hsl(${(h + 200) % 360} 60% 20%)" opacity=".5"/></svg>`;
}


function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19) + `${sign}${hh}:${mm}`;
}

// A week of °F forecasts the Home screen can rotate through in tests and HA_MOCK=1.
function defaultForecasts(now = new Date()) {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  const hourly = [];
  for (let i = 0; i < 24; i++) {
    const t = new Date(start.getTime() + i * 3600000);
    const hour = t.getHours();
    const rainy = i % 6 === 2;
    const night = hour < 6 || hour >= 19;
    hourly.push({
      datetime: isoLocal(t),
      condition: rainy ? 'rainy' : night && (hour < 6 || hour >= 21) ? 'clear-night' : 'partlycloudy',
      temperature: 52 - Math.round(Math.cos(((hour - 15) / 24) * Math.PI * 2) * 8) - (i > 14 ? 1 : 0),
      precipitation_probability: rainy ? 40 : i % 5 === 0 ? 10 : 0,
    });
  }
  const day0 = new Date(start);
  day0.setHours(0, 0, 0, 0);
  const highs = [58, 54, 49, 61, 63, 57, 52];
  const lows = [42, 39, 36, 41, 44, 40, 37];
  const cond = ['partlycloudy', 'rainy', 'cloudy', 'sunny', 'sunny', 'partlycloudy', 'cloudy'];
  const chance = [10, 60, 20, 0, 0, 15, 20];
  const daily = highs.map((hi, i) => ({
    datetime: isoLocal(new Date(day0.getTime() + i * 86400000)),
    condition: cond[i],
    temperature: hi,
    templow: lows[i],
    precipitation_probability: chance[i],
  }));
  return { hourly, daily };
}

async function startMockHa(opts = {}) {
  const token = opts.token || 'mock-token';
  const fx = opts.fixtures || makeFixtures();
  const states = new Map(fx.states.map((s) => [s.entity_id, JSON.parse(JSON.stringify(s))]));
  const calls = [];
  const forecastCalls = [];
  const browseCalls = [];
  const searchCalls = [];
  const lastBrightness = new Map();
  const sockets = new Set();
  const subs = new Map();
  let tick = 0;
  const placeholder = placeholderPng();
  const camConfig = new Map(Object.entries(opts.cameras || {}));
  const hlsRequests = [];
  const webrtc = { offers: [], candidates: [], closed: [], clientConfigs: 0, sessions: new Map() };
  let sessionSeq = 0;
  // Per-camera behavior: stream types HA reports and what camera_proxy returns. Google Nest cameras default
  // to what the live system showed: WebRTC only, and HA's generic placeholder as the still.
  const camOf = (id) => {
    const set = camConfig.get(id);
    if (set) return { types: [], still: 'real', ...set };
    const st = states.get(id);
    const nest = st && st.attributes.brand === 'Google Nest';
    return nest ? { types: ['web_rtc'], still: 'placeholder' } : { types: [], still: 'real' };
  };
  const hlsToken = (id) => `mocktok${[...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 99991, 7)}`;

  const send = (sock, obj) => { if (!sock.destroyed) sock.write(encodeFrame(0x1, JSON.stringify(obj))); };

  function emitChange(entityId, oldState, newState) {
    for (const [sock, list] of subs) {
      for (const s of list) {
        if (s.type === 'state_changed') send(sock, { id: s.id, type: 'event', event: { event_type: 'state_changed', data: { entity_id: entityId, old_state: oldState, new_state: newState }, origin: 'LOCAL' } });
      }
    }
  }

  function setState(entityId, patch) {
    const old = states.get(entityId);
    if (!old) return null;
    const now = new Date().toISOString();
    const next = { ...old, state: patch.state !== undefined ? String(patch.state) : old.state, attributes: { ...old.attributes, ...(patch.attributes || {}) }, last_updated: now };
    // Alexa Media Player stamps the position time whenever playback starts or the track changes; a test that wants a stale
    // 'playing' Echo passes its own media_position_updated_at.
    if (entityId.startsWith('media_player.') && next.state === 'playing' && !(patch.attributes && 'media_position_updated_at' in patch.attributes)
      && (old.state !== 'playing' || (patch.attributes && patch.attributes.media_title !== undefined))) next.attributes.media_position_updated_at = now;
    for (const [k, v] of Object.entries(next.attributes)) if (v === undefined) delete next.attributes[k];
    if (next.state !== old.state) next.last_changed = now;
    states.set(entityId, next);
    emitChange(entityId, old, next);
    return next;
  }

  function emitRegistry(type, data = {}) {
    for (const [sock, list] of subs) for (const s of list) if (s.type === type) send(sock, { id: s.id, type: 'event', event: { event_type: type, data, origin: 'LOCAL' } });
  }

  // An entity that shows up while the server is running: the state_changed event HA sends (old_state null), and
  // optionally its registry entry plus entity_registry_updated (action create).
  function addEntity(entity, regEntry) {
    const now = new Date().toISOString();
    const st = { last_changed: now, last_updated: now, context: { id: 'x', parent_id: null, user_id: null }, ...entity, state: String(entity.state) };
    states.set(st.entity_id, st);
    if (regEntry) {
      fx.entities = [...(fx.entities || []).filter((e) => e.entity_id !== st.entity_id), regEntry];
      emitRegistry('entity_registry_updated', { action: 'create', entity_id: st.entity_id });
    }
    emitChange(st.entity_id, null, st);
    return st;
  }

  function removeEntity(entityId) {
    const old = states.get(entityId);
    if (!old) return;
    states.delete(entityId);
    emitChange(entityId, old, null);
  }

  const SUN = { day: 'above_horizon', night: 'below_horizon' };
  // Flips sun.sun like HA does at sunrise and sunset. 'day' | 'night' | an explicit state string | 'missing' drops the entity.
  function setSun(value) {
    if (value === 'missing') { removeEntity('sun.sun'); return; }
    const state = SUN[value] || value;
    if (states.has('sun.sun')) { setState('sun.sun', { state }); return; }
    addEntity({ entity_id: 'sun.sun', state, attributes: { friendly_name: 'Sun' } });
  }

  const lastSource = new Map();
  const NO_MEDIA = { media_title: undefined, media_artist: undefined, media_album_name: undefined, entity_picture: undefined };
  const ECHO_IDLE = 5644;
  const ECHO_PLAYING = ECHO_IDLE | 16384 | 1 | 32;
  const echos = () => [...states.values()].filter((s) => s.entity_id.startsWith('media_player.') && (Number(s.attributes.supported_features) & 5644) === 5644 && s.state !== 'unavailable' && !Array.isArray(s.attributes.source_list));
  let everywhere = new Set();

  // Echos start after HA_MOCK_ECHO_START_MS (default at once; negative: never), like a real Echo that takes a while to pick a transfer up.
  const echoMs = opts.echoStartMs !== undefined ? opts.echoStartMs : Number(process.env.HA_MOCK_ECHO_START_MS) || 0;
  const start = (list) => {
    if (echoMs < 0) return;
    if (echoMs > 0) { setTimeout(() => startNow(list), echoMs).unref(); return; }
    startNow(list);
  };
  const startNow = (list) => {
    for (const s of list) {
      setState(s.entity_id, { state: 'playing', attributes: { media_title: PLAYLIST[0][0], media_artist: PLAYLIST[0][1], media_album_name: 'Mock Album', entity_picture: `/api/media_player_proxy/${s.entity_id}?token=fixturetoken&cache=${++tick}`, supported_features: ECHO_PLAYING } });
    }
  };
  const stopIt = (list) => { for (const s of list) setState(s.entity_id, { state: 'idle', attributes: { ...NO_MEDIA, supported_features: ECHO_IDLE } }); };

  // alexa_devices.send_text_command: finds the Echo by HA device id (entity registry) and plays or stops like Alexa would.
  // 'play Spotify everywhere' / 'play … on Spotify everywhere' starts every live Echo; a device name starts that one; 'stop' stops it (and the whole group).
  function alexaService(service, d) {
    if (service !== 'send_text_command' || typeof d.device_id !== 'string' || typeof d.text_command !== 'string') return false;
    const reg = (fx.entities || []).find((e) => e.device_id === d.device_id);
    const src = reg && states.get(reg.entity_id);
    if (!src) return false;
    const cmd = d.text_command;
    let m;
    // 'play … on Spotify everywhere' (and 'play Spotify everywhere') starts the group.
    // 'play … on Spotify on Everywhere' is the phrasing Alexa treats as a provider name (issuer only).
    if (cmd === 'play Spotify everywhere' || /^play .+ on Spotify everywhere$/.test(cmd)) {
      everywhere = new Set(echos().map((s) => s.entity_id)); start(echos());
    }
    else if (cmd === 'play music on Everywhere' || /^play .+ on Spotify on Everywhere$/.test(cmd)) {
      if (opts.everywhereIssuerOnly || /^play .+ on Spotify on Everywhere$/.test(cmd)) { start([src]); return true; }
      everywhere = new Set(echos().map((s) => s.entity_id)); start(echos());
    }
    else if ((m = cmd.match(/^play (?:music|Spotify) on (.+)$/)) || (m = cmd.match(/^play .+ on Spotify on (.+)$/))) {
      const named = echos().find((s) => String(s.attributes.friendly_name).toLowerCase() === m[1].toLowerCase());
      if (!named) return false;
      start([named]);
    } else if (cmd === 'play music' || cmd === 'play Spotify' || /^play .+ on Spotify$/.test(cmd)) start([src]);
    else if (cmd === 'stop') {
      if (everywhere.has(src.entity_id)) { stopIt([...everywhere].map((i) => states.get(i)).filter(Boolean)); everywhere = new Set(); } else stopIt([src]);
    } else return false;
    return true;
  }

  function applyService(domain, service, d) {
    const id = d.entity_id; const cur = states.get(id);
    if (!cur) return false;
    const a = cur.attributes; const isOn = cur.state === 'on';
    const flip = (v) => (service === 'toggle' ? (isOn ? 'off' : 'on') : v);
    switch (domain) {
      case 'light': {
        if (Array.isArray(a.entity_id)) {
          const kidModes = (st) => (Array.isArray(st.attributes.supported_color_modes) ? st.attributes.supported_color_modes : []);
          const kids = a.entity_id.map((m) => states.get(m)).filter((m) => m && m.state !== 'unavailable');
          for (const k of kids) {
            const modes = kidModes(k);
            const mine = { entity_id: k.entity_id };
            if (d.brightness_pct !== undefined && modes.some((m) => m !== 'onoff')) mine.brightness_pct = d.brightness_pct;
            if (d.color_temp_kelvin !== undefined && modes.includes('color_temp')) mine.color_temp_kelvin = d.color_temp_kelvin;
            if (d.hs_color && modes.some((m) => m === 'hs' || m === 'xy')) mine.hs_color = d.hs_color;
            applyService('light', service, mine);
          }
          const on = kids.map((k) => states.get(k.entity_id)).filter((k) => k.state === 'on');
          const bri = on.map((k) => k.attributes.brightness).filter((b) => b !== undefined);
          setState(id, { state: on.length ? 'on' : 'off', attributes: { brightness: on.length && bri.length ? Math.round(bri.reduce((t, b) => t + b, 0) / bri.length) : undefined } });
          break;
        }
        const next = service === 'toggle' ? (isOn ? 'turn_off' : 'turn_on') : service;
        if (next === 'turn_off') {
          if (a.brightness) lastBrightness.set(id, a.brightness);
          setState(id, { state: 'off', attributes: { brightness: undefined, color_mode: null } });
          break;
        }
        const attrs = {};
        const modes = a.supported_color_modes || [];
        if (d.brightness_pct !== undefined) attrs.brightness = Math.max(1, Math.round(d.brightness_pct * 2.55));
        else if (!isOn && modes.some((m) => m !== 'onoff')) attrs.brightness = a.brightness || lastBrightness.get(id) || 255;
        if (d.color_temp_kelvin !== undefined) { attrs.color_mode = 'color_temp'; attrs.color_temp_kelvin = d.color_temp_kelvin; }
        else if (d.hs_color) { attrs.color_mode = 'hs'; attrs.hs_color = d.hs_color; attrs.rgb_color = hsToRgb(d.hs_color[0], d.hs_color[1]); }
        else if (!a.color_mode) attrs.color_mode = modes.includes('color_temp') ? 'color_temp' : modes.includes('hs') ? 'hs' : modes.includes('brightness') ? 'brightness' : 'onoff';
        setState(id, { state: 'on', attributes: attrs });
        break;
      }
      case 'switch': case 'input_boolean': case 'automation':
        setState(id, { state: flip(service === 'turn_on' ? 'on' : 'off') }); break;
      case 'fan':
        {
          const speed = (a.supported_features & 1) !== 0;
          if (service === 'set_percentage') setState(id, { state: d.percentage > 0 ? 'on' : 'off', attributes: { percentage: d.percentage, preset_mode: null } });
          else if (service === 'set_preset_mode') setState(id, { state: 'on', attributes: { preset_mode: d.preset_mode, ...(speed ? { percentage: undefined } : {}) } });
          else if (service === 'set_direction') setState(id, { attributes: { direction: d.direction } });
          else if (service === 'oscillate') setState(id, { attributes: { oscillating: d.oscillating } });
          else if (service === 'turn_on') setState(id, { state: 'on', attributes: { ...(speed ? { percentage: d.percentage !== undefined ? d.percentage : (a.percentage || 50) } : {}), ...(d.preset_mode ? { preset_mode: d.preset_mode } : {}) } });
          else setState(id, { state: 'off', attributes: speed ? { percentage: 0 } : {} });
        }
        break;
      case 'climate':
        if (service === 'set_preset_mode') setState(id, { attributes: { preset_mode: d.preset_mode } });
        else if (service === 'set_fan_mode') setState(id, { attributes: { fan_mode: d.fan_mode } });
        else if (service === 'set_hvac_mode') {
          const range = d.hvac_mode === 'heat_cool' || d.hvac_mode === 'auto';
          const base = a.temperature !== undefined ? a.temperature : a.target_temp_low;
          const ranged = range && (Number(a.supported_features) & 2) !== 0 && base !== undefined;
          const single = !range && a.temperature === undefined && a.target_temp_low !== undefined;
          setState(id, {
            state: d.hvac_mode,
            attributes: {
              hvac_action: d.hvac_mode === 'off' ? 'off' : 'idle',
              ...(ranged ? { target_temp_low: a.target_temp_low !== undefined ? a.target_temp_low : base - 3, target_temp_high: a.target_temp_high !== undefined ? a.target_temp_high : base + 3, temperature: undefined } : {}),
              ...(single ? { temperature: a.target_temp_low, target_temp_low: undefined, target_temp_high: undefined } : {}),
            },
          });
        }
        else setState(id, { state: d.hvac_mode || cur.state, attributes: { ...(d.temperature !== undefined ? { temperature: d.temperature } : {}), ...(d.target_temp_low !== undefined ? { target_temp_low: d.target_temp_low } : {}), ...(d.target_temp_high !== undefined ? { target_temp_high: d.target_temp_high } : {}) } });
        break;
      case 'cover':
        if (service === 'open_cover') setState(id, { state: 'open', attributes: { current_position: 100 } });
        else if (service === 'close_cover') setState(id, { state: 'closed', attributes: { current_position: 0 } });
        else if (service === 'set_cover_position') setState(id, { state: d.position > 0 ? 'open' : 'closed', attributes: { current_position: d.position } });
        break;
      case 'androidtv': // adb_command: a shell command on the TV; the mock records it (in calls) and does nothing else
        if (service !== 'adb_command' || typeof d.command !== 'string') return false;
        break;
      case 'remote':
        if (service === 'turn_on' && d.activity) setState(id, { state: 'on', attributes: { current_activity: d.activity } });
        else if (service === 'turn_on') setState(id, { state: 'on' });
        else if (service === 'turn_off') setState(id, { state: 'off', attributes: { current_activity: 'PowerOff' } });
        // Harmony: opts.harmonyStepDb makes VolumeUp/VolumeDown on the Denon move its level by that many dB per press, as the real hub does.
        else if (service === 'send_command' && d.device === 'Denon AV Receiver' && states.has('media_player.denon_avr_s760h')) {
          const den = states.get('media_player.denon_avr_s760h');
          if (d.command === 'Mute') setState('media_player.denon_avr_s760h', { attributes: { is_volume_muted: !den.attributes.is_volume_muted } });
          else if (opts.harmonyStepDb && (d.command === 'VolumeUp' || d.command === 'VolumeDown')) {
            const n = Math.max(1, Number(d.num_repeats) || 1);
            const lvl = (den.attributes.volume_level || 0) + (d.command === 'VolumeUp' ? 1 : -1) * n * opts.harmonyStepDb / 100;
            setState('media_player.denon_avr_s760h', { attributes: { volume_level: Math.round(Math.max(0, Math.min(0.8, lvl)) * 1000) / 1000 } });
          }
        }
        break;
      case 'lock':
        if (opts.codes && opts.codes[id] !== undefined && d.code !== opts.codes[id]) return false;
        setState(id, { state: service === 'lock' ? 'locked' : 'unlocked' }); break;
      case 'alarm_control_panel': {
        if (opts.codes && opts.codes[id] !== undefined && d.code !== opts.codes[id] && !(service !== 'alarm_disarm' && a.code_arm_required === false)) return false;
        const next = { alarm_arm_home: 'armed_home', alarm_arm_away: 'armed_away', alarm_arm_night: 'armed_night', alarm_disarm: 'disarmed' }[service];
        if (!next) return false;
        setState(id, { state: next });
        break;
      }
      case 'media_player': {
        // opts.spotifyPlays === false: the live failure where Spotify takes play_media and media_play but never plays.
        if (id === SPOTIFY_ID && opts.spotifyPlays === false && (service === 'media_play' || service === 'play_media')) break;
        if (id === SPOTIFY_ID && (service === 'media_play' || service === 'media_pause' || service === 'play_media')) {
          const dev = String(a.source || '').toLowerCase();
          const mine = dev === 'everywhere' ? echos() : echos().filter((e) => String(e.attributes.friendly_name).toLowerCase() === dev);
          queueMicrotask(() => { if (service === 'media_pause') stopIt(mine); else start(mine); });
        }
        if (service === 'media_play' || (service === 'media_play_pause' && cur.state !== 'playing')) setState(id, { state: 'playing' });
        else if (service === 'media_pause' || service === 'media_play_pause') setState(id, { state: 'paused' });
        else if (service === 'volume_set') setState(id, { attributes: { volume_level: d.volume_level } });
        else if (service === 'volume_mute') setState(id, { attributes: { is_volume_muted: d.is_volume_muted } });
        else if (service === 'media_seek') setState(id, { attributes: { media_position: d.seek_position, media_position_updated_at: new Date().toISOString() } });
        else if (service === 'shuffle_set') setState(id, { attributes: { shuffle: d.shuffle } });
        else if (service === 'repeat_set') setState(id, { attributes: { repeat: d.repeat } });
        else if (id === SPOTIFY_ID && service === 'select_source') {
          if (!Array.isArray(a.source_list) || !a.source_list.includes(d.source)) return false;
          const first = PLAYLIST[0];
          setState(id, { state: cur.state === 'idle' ? 'paused' : cur.state, attributes: { source: d.source, ...(a.media_title ? {} : { media_title: first[0], media_artist: first[1], media_album_name: 'Mock Album', entity_picture: `/api/media_player_proxy/${id}?token=fixturetoken&cache=${++tick}` }) } });
        } else if (id === SPOTIFY_ID && service === 'play_media') {
          const known = SPOTIFY_ALL.findIndex((i) => i.media_content_id === d.media_content_id && i.media_content_type === d.media_content_type);
          if (known < 0 && !/^spotify:(track|album|artist|playlist|show):[0-9A-Za-z]{10,40}$/.test(String(d.media_content_id))) return false;
          const n = PLAYLIST[Math.max(0, known) % PLAYLIST.length];
          setState(id, { state: 'playing', attributes: { media_title: n[0], media_artist: n[1], media_album_name: 'Mock Album', entity_picture: `/api/media_player_proxy/${id}?token=fixturetoken&cache=${++tick}` } });
        } else if (service === 'select_source') setState(id, { attributes: { source: d.source } });
        else if (service === 'select_sound_mode') setState(id, { attributes: { sound_mode: d.sound_mode } });
        else if (service === 'turn_on' && Array.isArray(a.source_list)) setState(id, { state: 'on', attributes: { source: a.source || lastSource.get(id) || a.source_list[0] } });
        else if (service === 'turn_off' && Array.isArray(a.source_list)) { if (a.source) lastSource.set(id, a.source); setState(id, { state: 'off', attributes: { source: undefined, volume_level: undefined } }); }
        else if (service === 'turn_on') setState(id, { state: 'idle' });
        else if (service === 'turn_off') setState(id, { state: 'off' });
        else if (service === 'media_stop') setState(id, { state: 'idle', attributes: { ...NO_MEDIA, supported_features: ECHO_IDLE } });
        else if (service === 'media_next_track' || service === 'media_previous_track') {
          const i = Math.max(0, PLAYLIST.findIndex((p) => p[0] === a.media_title));
          const n = PLAYLIST[(i + (service === 'media_next_track' ? 1 : PLAYLIST.length - 1)) % PLAYLIST.length];
          setState(id, { attributes: { media_title: n[0], media_artist: n[1], entity_picture: `/api/media_player_proxy/${id}?token=fixturetoken&cache=${++tick}` } });
        }
        break;
      }
      case 'scene': case 'button': case 'input_button': setState(id, { state: new Date().toISOString() }); break;
      case 'script': setState(id, { state: 'on' }); setTimeout(() => setState(id, { state: 'off' }), 600).unref(); break;
      case 'select': case 'input_select': setState(id, { state: d.option }); break;
      case 'number': case 'input_number': setState(id, { state: d.value }); break;
      default: return false;
    }
    return true;
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const auth = req.headers.authorization === `Bearer ${token}`;
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!auth) { json(401, { message: '401: Unauthorized' }); return; }
    if (opts.delayMs) { setTimeout(() => route(), opts.delayMs); } else route();
    function route() {
      let m;
      if (req.method === 'POST' && (m = u.pathname.match(/^\/api\/services\/([a-z_]+)\/([a-z_]+)$/))) {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          let d = {};
          try { d = JSON.parse(body || '{}'); } catch { json(400, { message: 'bad json' }); return; }
          calls.push({ domain: m[1], service: m[2], data: d });
          if (opts.failServices) { json(500, { message: `boom; auth was ${req.headers.authorization}` }); return; }
          if (m[1] === 'homeassistant' && m[2] === 'update_entity') { json(200, []); return; }
          if (m[1] === 'weather' && m[2] === 'get_forecasts') {
            calls.pop();
            forecastCalls.push({ domain: m[1], service: m[2], data: d });
            const type = d.type === 'daily' ? 'daily' : d.type === 'hourly' ? 'hourly' : null;
            const asked = Array.isArray(d.entity_id) ? d.entity_id[0] : d.entity_id;
            const wx = [...states.keys()].filter((id) => id.startsWith('weather.'));
            const entity = (asked && states.has(asked)) ? asked : wx[0];
            if (!type || !entity) { json(400, { message: 'unknown entity or service' }); return; }
            if (opts.failForecasts === true || (Array.isArray(opts.failForecasts) && opts.failForecasts.includes(type))) {
              json(400, { message: 'forecast unavailable' }); return;
            }
            const all = typeof opts.forecasts === 'function' ? opts.forecasts() : (opts.forecasts || defaultForecasts());
            const list = type === 'hourly' ? (all.hourly || []) : (all.daily || []);
            const want = u.searchParams.get('return_response');
            if (want === '' || want === 'true' || want === '1') {
              json(200, { changed_states: [], service_response: { [entity]: { forecast: list } } });
            } else json(200, []);
            return;
          }
          if (m[1] === 'alexa_devices') { if (!alexaService(m[2], d)) { json(400, { message: 'unknown device or service' }); return; } json(200, []); return; }
          if (!applyService(m[1], m[2], d)) { json(400, { message: 'unknown entity or service' }); return; }
          json(200, []);
        });
      } else if (req.method === 'GET' && (m = u.pathname.match(/^\/api\/states\/([a-z_]+\.[a-z0-9_]+)$/))) {
        const st = states.get(m[1]);
        if (st) json(200, st); else json(404, { message: 'Entity not found.' });
      } else if ((m = u.pathname.match(/^\/api\/camera_proxy\/(camera\.[a-z0-9_]+)$/)) && states.has(m[1])) {
        tick += 1;
        const cfg = camOf(m[1]);
        if (cfg.still === 'placeholder') { res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' }); res.end(placeholder); return; }
        if (cfg.still === 'same') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><!--${'x'.repeat(700)}--><rect width="640" height="360" fill="#345"/></svg>`); return; }
        if (cfg.still === 'error') { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('boom'); return; }
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
        res.end(cameraSvg(m[1], tick));
      } else if ((m = u.pathname.match(/^\/api\/hls\/(mocktok\d+)\/(.+)$/))) {
        const rest = m[2];
        hlsRequests.push({ token: m[1], path: rest + u.search });
        const tok = m[1];
        if (rest === 'master_playlist.m3u8') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
          res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n/api/hls/${tok}/playlist.m3u8\n`);
        } else if (rest === 'playlist.m3u8') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
          res.end('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-MAP:URI="init.mp4?sequence=1"\n#EXTINF:2.0,\nsegment/1.m4s\n#EXTINF:2.0,\nsegment/2.m4s\n');
        } else if (rest.startsWith('init.mp4') || /^segment\/\d+\.m4s$/.test(rest)) {
          res.writeHead(200, { 'Content-Type': 'video/mp4' });
          res.end(Buffer.from(`mock-mp4:${rest}`));
        } else json(404, { message: 'not found' });
      } else if ((m = u.pathname.match(/^\/api\/media_player_proxy\/(media_player\.[a-z0-9_]+)$/)) && states.has(m[1])) {
        const pf = opts.pngFrames && (opts.pngFrames[m[1]] || opts.pngFrames['*']);
        if (typeof pf === 'function') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(pf()); return; } // a TV's screen capture
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        const thumb = u.searchParams.get('thumb');
        res.end(artSvg(thumb !== null ? `thumb${thumb}` : states.get(m[1]).attributes.media_title || m[1]));
      } else json(404, { message: 'not found' });
    }
  });

  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/api/websocket')) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    subs.set(socket, []);
    let authed = false; let buf = Buffer.alloc(0);
    socket.on('close', () => { sockets.delete(socket); subs.delete(socket); });
    socket.on('error', () => {});
    send(socket, { type: 'auth_required', ha_version: 'mock' });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { frames, rest } = decodeFrames(buf);
      buf = Buffer.from(rest);
      for (const f of frames) {
        if (f.opcode === 0x8) { socket.end(encodeFrame(0x8, Buffer.alloc(0))); return; }
        if (f.opcode === 0x9) { socket.write(encodeFrame(0xa, f.payload)); continue; }
        if (f.opcode !== 0x1) continue;
        let msg; try { msg = JSON.parse(f.payload.toString()); } catch { continue; }
        if (!authed) {
          if (msg.type === 'auth' && msg.access_token === token) { authed = true; send(socket, { type: 'auth_ok', ha_version: 'mock' }); }
          else { send(socket, { type: 'auth_invalid', message: 'Invalid access token or password' }); socket.end(); }
          continue;
        }
        const ok = (result) => send(socket, { id: msg.id, type: 'result', success: true, result });
        if (opts.hangOn && opts.hangOn === msg.type) continue;
        switch (msg.type) {
          case 'ping': send(socket, { id: msg.id, type: 'pong' }); break;
          case 'subscribe_events': subs.get(socket).push({ id: msg.id, type: msg.event_type }); ok(null); break;
          case 'get_states': ok([...states.values()]); break;
          case 'get_config': ok(fx.config); break;
          case 'camera/capabilities': {
            if (opts.noCapabilities) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'unknown_command', message: 'Unknown command.' } }); break; }
            if (!states.has(msg.entity_id)) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'not_found', message: 'Entity not found' } }); break; }
            ok({ frontend_stream_types: camOf(msg.entity_id).types });
            break;
          }
          case 'camera/webrtc/get_client_config': {
            webrtc.clientConfigs += 1;
            const cfg = camOf(msg.entity_id);
            ok({ configuration: { iceServers: [{ urls: ['stun:stun.mock.test:3478'] }, { urls: ['turn:turn.mock.test:3478'], username: 'u', credential: 'c' }] }, getCandidatesUpfront: !!cfg.upfront, ...(cfg.dataChannel ? { dataChannel: cfg.dataChannel } : {}) });
            break;
          }
          case 'camera/webrtc/offer': {
            const cfg = camOf(msg.entity_id);
            if (!states.has(msg.entity_id) || !cfg.types.includes('web_rtc')) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'webrtc_offer_failed', message: 'Camera does not support WebRTC' } }); break; }
            const sessionId = `mocksess${++sessionSeq}`;
            const rec = { entity: msg.entity_id, offer: msg.offer, sessionId, subId: msg.id, socket };
            webrtc.offers.push(rec); webrtc.sessions.set(sessionId, rec);
            ok(null);
            const ev = (event) => send(socket, { id: msg.id, type: 'event', event });
            ev({ type: 'session', session_id: sessionId });
            if (!cfg.silent) {
              ev({ type: 'answer', answer: `v=0\r\no=mock-answer ${msg.entity_id}\r\n` });
              if (cfg.candidateString) ev({ type: 'candidate', candidate: 'candidate:1 1 udp 2130706431 192.0.2.10 50000 typ host' });
              else ev({ type: 'candidate', candidate: { candidate: 'candidate:1 1 udp 2130706431 192.0.2.10 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
              ev({ type: 'candidate', candidate: { candidate: '', sdp_mid: '0', sdp_m_line_index: 0 } });
            }
            if (cfg.expireMs) setTimeout(() => { if (webrtc.sessions.has(sessionId)) ev({ type: 'error', code: 'webrtc_offer_failed', message: 'Stream expired' }); }, cfg.expireMs).unref();
            break;
          }
          case 'camera/webrtc/candidate': {
            const rec = webrtc.sessions.get(msg.session_id);
            if (!rec) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'not_found', message: 'Unknown session' } }); break; }
            if (camOf(msg.entity_id).candidateString && typeof msg.candidate !== 'string') { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'invalid_format', message: 'expected str for dictionary value @ data[\'candidate\']' } }); break; }
            webrtc.candidates.push({ entity: msg.entity_id, sessionId: msg.session_id, candidate: msg.candidate });
            ok(null);
            break;
          }
          case 'camera/stream': {
            const cfg = camOf(msg.entity_id);
            if (!states.has(msg.entity_id) || !cfg.types.includes('hls') || msg.format !== 'hls') { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'start_stream_failed', message: 'Camera does not support HLS' } }); break; }
            ok({ url: `/api/hls/${hlsToken(msg.entity_id)}/master_playlist.m3u8` });
            break;
          }
          case 'unsubscribe_events': {
            const list = subs.get(socket) || [];
            const i = list.findIndex((x) => x.id === msg.subscription);
            if (i >= 0) list.splice(i, 1);
            for (const [sid, rec] of webrtc.sessions) if (rec.subId === msg.subscription && rec.socket === socket) { webrtc.sessions.delete(sid); webrtc.closed.push(sid); }
            ok(null);
            break;
          }
          case 'config/area_registry/list': ok(fx.areas); break;
          case 'config/device_registry/list': ok(fx.devices); break;
          case 'config/entity_registry/list': ok(fx.entities); break;
          case 'media_player/browse_media': {
            const st = states.get(msg.entity_id);
            if (msg.entity_id !== SPOTIFY_ID || !st || (Number(st.attributes.supported_features) & 131072) === 0) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'not_supported', message: 'Entity does not support browsing' } }); break; }
            const inside = SPOTIFY_ALL.find((i) => i.media_content_id === msg.media_content_id);
            const node = msg.media_content_id === undefined ? SPOTIFY_TREE.top : (SPOTIFY_TREE[msg.media_content_id] || (inside ? spotInside(inside) : null) || (/^spotify:(album|artist|playlist):/.test(String(msg.media_content_id)) ? spotInside({ media_class: msg.media_content_id.split(':')[1], media_content_id: msg.media_content_id, media_content_type: msg.media_content_type, title: 'Mock' }) : null));
            if (!node) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'browse_media_failed', message: 'Media not found' } }); break; }
            browseCalls.push({ entity_id: msg.entity_id, media_content_id: msg.media_content_id, media_content_type: msg.media_content_type });
            // opts.browseThumb(thumbnail, item) -> thumbnail: lets a test serve the thumbnails the way the real integration does.
            ok(opts.browseThumb && Array.isArray(node.children) ? { ...node, children: node.children.map((c) => ({ ...c, thumbnail: opts.browseThumb(c.thumbnail, c) })) } : node);
            break;
          }
          case 'media_player/search_media': {
            const st = states.get(msg.entity_id);
            if (msg.entity_id !== SPOTIFY_ID || !st || (Number(st.attributes.supported_features) & 1048576) === 0) { send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'not_supported', message: 'Entity does not support searching' } }); break; }
            const q = String(msg.search_query || '').toLowerCase();
            searchCalls.push({ entity_id: msg.entity_id, search_query: msg.search_query });
            ok({ result: SPOTIFY_ALL.filter((i) => i.title.toLowerCase().includes(q)) });
            break;
          }
          case 'config/entity_registry/get': {
            const e = (fx.entities || []).find((x) => x.entity_id === msg.entity_id);
            if (e) ok(e); else send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'not_found', message: 'Entity not found' } });
            break;
          }
          default: send(socket, { id: msg.id, type: 'result', success: false, error: { code: 'unknown_command', message: 'Unknown command.' } });
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(opts.port || 0, '127.0.0.1', resolve));
  const port = server.address().port;
  let simTimer = null;
  if (opts.simulate) {
    simTimer = setInterval(() => {
      for (const [id, s] of states) {
        if (s.attributes.device_class === 'temperature' && id.startsWith('sensor.') && Math.random() < 0.25) {
          setState(id, { state: (Number(s.state) + (Math.random() - 0.5) * 0.4).toFixed(1) });
        }
      }
    }, 6000);
    simTimer.unref();
  }

  return {
    url: `http://127.0.0.1:${port}`, port, token, calls, forecastCalls, browseCalls, searchCalls, states, fixtures: fx,
    setState, setSun, emitRegistry, addEntity, removeEntity, hlsRequests, webrtc,
    setCamera(id, cfg) { camConfig.set(id, cfg); },
    emitWebrtc(sessionId, event) { const r = webrtc.sessions.get(sessionId); if (r) send(r.socket, { id: r.subId, type: 'event', event }); },
    setRegistry(patch) { Object.assign(fx, patch); },
    dropConnections() { for (const s of sockets) s.destroy(); },
    socketCount: () => sockets.size,
    close() {
      clearInterval(simTimer);
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { startMockHa, encodeFrame, decodeFrames, placeholderPng, defaultForecasts };
