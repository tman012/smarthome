// v2.9.175: what is playing in a room. Pure helpers (no DOM, no network) shared by the open-room panel, the Rooms grid and the server's
// /api/rooms/now-playing summary. A room's players come from Settings > Rooms (config.media) or, when none are chosen, these defaults.
// Only Home Assistant states are read; the Plex movie (the app's existing 5 s poll) only fills in a title Home Assistant leaves empty.

export const DEFAULT_MEDIA = {
  family_room: ['media_player.family_room_shield', 'media_player.android_tv_192_168_1_126', 'media_player.shield_2', 'media_player.family_room_echo_dot', 'media_player.denon_avr_s760h'],
  kitchen: ['media_player.kitchen_kitchen_echo_show_10'],
  living_room: ['media_player.family_room_echo', 'media_player.living_room_tv', 'media_player.living_room_tv_2', 'media_player.living_room_tv_3', 'media_player.googletv4916'],
  office: ['media_player.office_show_2'],
  basement: ['media_player.study', 'media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'],
  foyer: ['media_player.shield', 'media_player.android_tv_192_168_1_220', 'media_player.christmas_shield'],
  master_bedroom: ['media_player.chromecast', 'media_player.android_tv_192_168_1_168', 'media_player.smart_tv'],
};

export const MEDIA_ID_RE = /^media_player\.[a-z0-9_]{1,80}$/;

// The ids to look at for a room: the list saved in Settings, else the defaults for that room key, else none.
export function roomMediaIds(key, saved) {
  // A saved list, even an empty one (Settings emptied it on purpose), is the room's list; only a room with none saved uses the defaults.
  if (Array.isArray(saved)) return [...new Set(saved.map((x) => (x && typeof x === 'object' ? x.id : x)).filter((id) => typeof id === 'string' && MEDIA_ID_RE.test(id)))];
  return (DEFAULT_MEDIA[key] || []).slice();
}

const APPS = {
  'com.edde746.plezy': 'Plezy', 'com.plexapp.android': 'Plex', plex: 'Plex', 'com.google.android.youtube.tv': 'YouTube', 'com.google.android.youtube': 'YouTube', youtube: 'YouTube',
  'com.netflix.ninja': 'Netflix', 'com.amazon.amazonvideo.livingroom': 'Prime Video', 'com.disney.disneyplus': 'Disney+', 'com.hulu.livingroomplus': 'Hulu',
  'org.videolan.vlc': 'VLC', 'com.tiviglass.iptv': 'Live TV', 'ar.tvplayer.tv': 'Live TV', tiviglass: 'Live TV', tivimate: 'Live TV',
};
const LIVE_APPS = new Set(['Live TV']);
const text = (v, n = 120) => (typeof v === 'string' ? v.replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const appOf = (a) => {
  const raw = text(a.app_name || a.app_id || a.source, 60);
  if (!raw) return '';
  const hit = APPS[raw.toLowerCase()];
  if (hit) return hit;
  if (/^tivi[ -]?(glass|mate)$/i.test(raw)) return 'Live TV';
  return /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(raw) ? '' : raw;
};
const safeArt = (p) => (typeof p === 'string' && /^\/api\/(media\/media_player\.[a-z0-9_]{1,80}|luma\/img\/plex)(\?[A-Za-z0-9%._~=&+-]{0,400})?$/.test(p) ? p : '');

export function kindOf(v) {
  const a = (v && v.attrs) || {};
  const dc = a.device_class;
  if (dc === 'tv') return 'video';
  if (dc === 'speaker' || dc === 'receiver') return 'music';
  if (/(^|[._ ])(tv|shield|googletv|chromecast|android_tv|smart_tv)/i.test(`${(v && v.id) || ''} ${(v && v.name) || ''}`)) return 'video';
  return 'music';
}

// A device's own name for the secondary line: "SHIELD", not "Android TV 192.168.1.126" or a bare "TV".
function deviceName(ids, ents, roomName) {
  const bad = /^android tv \d|^tv$|^googletv\d|^smart tv$/i;
  for (const id of ids) {
    const v = ents[id];
    if (!v || kindOf(v) !== 'video' || !v.name || bad.test(v.name)) continue;
    const n = text(v.name, 40);
    if (/shield/i.test(n)) return 'SHIELD';
    return roomName && n.toLowerCase().startsWith(`${roomName.toLowerCase()} `) && n.length > roomName.length + 1 ? n.slice(roomName.length + 1) : n;
  }
  return '';
}

const first = (s) => text(s, 200).split(',')[0].trim();

// -> { id, kind, state, title, sub, art, app, device } or null. `movie` is the app's Plex session ({ title, state, room, backdrop }) if any.
// `hold` ({ id, until }) keeps a player the user just paused from the strip on screen for 90 s so it can be resumed.
export function nowPlayingFor({ ids, entities, roomName = '', movie = null, hold = null, now = Date.now() }) {
  const ents = entities || {};
  const found = [];
  for (const id of ids || []) {
    const v = ents[id];
    if (!v) continue;
    const a = v.attrs || {};
    const kind = kindOf(v);
    const app = appOf(a);
    const title = text(a.media_title);
    let state = v.state === 'playing' || v.state === 'buffering' ? 'playing' : v.state === 'paused' ? 'paused' : '';
    // Android TV Remote keeps a TV 'on' with the app and title while it plays.
    if (!state && kind === 'video' && v.state === 'on' && (LIVE_APPS.has(app) || (title && app))) state = 'playing';
    if (!state) continue;
    // Paused is only ever shown for a player just paused from the strip (so it can be resumed); a stale paused state shows nothing.
    if (state === 'paused' && !(hold && hold.id === id && hold.until > now)) continue;
    found.push({ id, v, a, kind, state, title, app });
  }
  if (!found.length) return null;
  const rank = (c) => (c.state === 'playing' ? 0 : 2) + (c.kind === 'video' ? 0 : 1);
  found.sort((x, y) => rank(x) - rank(y));
  const c = found[0];
  const roomMovie = movie && c.kind === 'video' && roomName && String(movie.room || '').toLowerCase() === roomName.toLowerCase() ? movie : null;
  let title = c.title;
  let art = c.a.scr ? '' : safeArt(c.a.art);
  if (c.kind === 'video') {
    if (!title && roomMovie) title = text(roomMovie.title);
    if (roomMovie && typeof roomMovie.backdrop === 'string' && roomMovie.backdrop.startsWith('/api/luma/img/plex?')) art = safeArt(roomMovie.backdrop) || art;
    if (!art && c.a.scr) art = safeArt(c.a.art);
    // The TV's screen capture lives on its ADB entity, which is idle or on while the Remote entry is the one playing.
    if (!art) for (const id of ids || []) { const x = ents[id]; if (x && x.attrs && x.attrs.scr && /^(on|idle|playing|paused|buffering)$/.test(x.state) && kindOf(x) === 'video') { art = safeArt(x.attrs.art); if (art) break; } }
    if (!title) title = c.app || 'Playing';
    const device = deviceName(ids, ents, roomName);
    const sub = [device, c.app && c.app !== title ? c.app : ''].filter(Boolean).join(' · ');
    return { id: c.id, kind: 'video', state: c.state, title, sub, art, app: c.app, device };
  }
  return { id: c.id, kind: 'music', state: c.state, title: title || c.app || 'Playing', sub: first(c.a.media_artist) || (c.app && c.app !== title ? c.app : ''), art, app: c.app, device: '' };
}

// Every room's summary for the Rooms grid: { [roomKey]: summary } with only rooms that have something playing.
export function roomsNowPlaying({ rooms, entities, movie = null, hold = null, now = Date.now() }) {
  const out = {};
  for (const r of rooms || []) {
    if (!r || !r.key) continue;
    const s = nowPlayingFor({ ids: roomMediaIds(r.key, r.config && r.config.media), entities, roomName: r.name || '', movie, hold: hold && hold.room === r.key ? hold : null, now });
    if (s) out[r.key] = s;
  }
  return out;
}
