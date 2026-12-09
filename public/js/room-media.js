// v2.9.175: what is playing in a room. Pure helpers (no DOM, no network) shared by the open-room panel, the Rooms grid and the server's
// /api/rooms/now-playing summary. A room's players come from Settings > Rooms (config.media) or, when none are chosen, these defaults.
// Home Assistant states say what plays; the owner's Plex movie or episode (the app's existing 5 s poll) names it.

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

const VIDEO_TYPES = /^(movie|tvshow|tv_show|episode|video|channel|music_video)$/i;
const MUSIC_TYPES = /^(music|podcast|audiobook|audio)$/i;
export function kindOf(v) {
  const a = (v && v.attrs) || {};
  const typ = String(a.media_content_type || '');
  const dc = a.device_class;
  // A TV or cast entry is never music, even when the stream's type is "music" (a show's audio or theme).
  if (dc === 'tv' || VIDEO_TYPES.test(typ)) return 'video';
  if (/(^|[._ ])(tv|shield|googletv|chromecast|android_tv|smart_tv)/i.test(`${(v && v.id) || ''} ${(v && v.name) || ''}`)) return 'video';
  if (dc === 'speaker' || dc === 'receiver' || MUSIC_TYPES.test(typ)) return 'music';
  return 'music';
}

// Words shared by a speaker's title/artist and the room's show or movie: leftover "theme song" audio from the TV, not a second stream.
const STOP = /^(the|and|you|for|theme|song|soundtrack|score|from|feat|with|album|season|episode)$/;
const fold = (s) => String(s || '').toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export function titlesRelated(music, video) {
  const m = fold([music && music.title, music && music.sub, music && music.artist].filter(Boolean).join(' '));
  const v = fold([video && video.title, video && video.sub, video && video.show].filter(Boolean).join(' '));
  if (!m || !v) return false;
  if (m.includes(v) || v.includes(m)) return true;
  const words = (s) => s.split(' ').filter((w) => w.length > 2 && !STOP.test(w));
  const A = new Set(words(m));
  const hit = words(v).filter((w) => A.has(w));
  return hit.length >= 2 || (hit.length === 1 && hit[0].length >= 8);
}

// A speaker counts as music only while it is really playing (or just paused from the strip). Alexa often leaves a paused
// "Recommendations from Spotify" title, or keeps saying playing, long after nothing is heard.
const MUSIC_LIVE_S = 60;
export function musicEligible(c, { hold = null, now = Date.now(), video = null } = {}) {
  if (!c || c.kind !== 'music') return false;
  if (c.state === 'paused' && !(hold && hold.id === c.id && hold.until > now)) return false;
  if (c.state !== 'playing' && c.state !== 'paused') return false;
  const age = c.a && typeof c.a.age === 'number' ? c.a.age : null;
  if (c.state === 'playing' && age != null && age > MUSIC_LIVE_S) return false;
  if (video && titlesRelated({ title: c.title, artist: (c.a && (c.a.media_artist || c.a.media_album_name)) || '' }, video)) return false;
  return true;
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

// v2.9.192: a title that is a file name or a placeholder, never something to show on a card: no spaces and an underscore or an extension.
export const isFileTitle = (t) => {
  const v = String(t || '').trim();
  if (!v) return false;
  if (/^unknown\b/i.test(v)) return true;
  return !/\s/.test(v) && (/_/.test(v) || /\.[a-z0-9]{2,4}$/i.test(v));
};
// The device as a person reads it: the NVIDIA SHIELD is "Shield TV".
const deviceLabel = (d) => (/^shield$/i.test(d) ? 'Shield TV' : d);

const first = (s) => text(s, 200).split(',')[0].trim();

// The owner's Plex session for this room: an episode first, else the movie. A session names its room by the player (or the TV name typed in
// Settings), so "Living Room" also matches a player called "Living Room TV".
const sameRoom = (x, roomKey, roomName) => {
  // The server resolves a session's TV to a room key the way the TV cards do; that wins. With none, the player's name is compared.
  if (x && x.roomKey) return x.roomKey === roomKey;
  const sessionRoom = x && x.room;
  const a = String(sessionRoom || '').trim().toLowerCase();
  const b = String(roomName || '').trim().toLowerCase();
  return !!a && !!b && (a === b || a.startsWith(`${b} `));
};
const PLEXISH = /plex|plezy/i;
const plexFor = (roomKey, roomName, movie, episodes) => {
  const live = (x) => x && typeof x === 'object' && sameRoom(x, roomKey, roomName);
  const eps = (Array.isArray(episodes) ? episodes : []).filter(live);
  const ep = eps.find((x) => x.state === 'playing') || eps[0];
  if (ep) return { kind: 'episode', state: ep.state === 'playing' ? 'playing' : 'paused', show: text(ep.show, 120), season: Number.isFinite(ep.season) ? ep.season : null, episode: Number.isFinite(ep.episode) ? ep.episode : null, title: text(ep.title, 160), art: safeArt(ep.art) };
  if (live(movie)) return { kind: 'movie', state: movie.state === 'playing' ? 'playing' : 'paused', title: text(movie.title, 200), year: Number.isFinite(movie.year) && movie.year > 1800 ? movie.year : null, art: safeArt(movie.poster) || (typeof movie.backdrop === 'string' && movie.backdrop.startsWith('/api/luma/img/plex?') ? safeArt(movie.backdrop) : '') };
  return null;
};
const epLine = (p) => [p.season != null && p.episode != null ? `S${p.season} E${p.episode}` : '', p.title].filter(Boolean).join(' \u00b7 ');

// -> { id, kind, state, title, sub, art, app, device, also? } or null: the room's main item. When a video and a song play at once, the video is the
// main item and `also` is the song ({ id, kind: 'music', state, title, sub, art, app, device }). `movie` and `episodes` are the app's Plex sessions
// ({ title, state, room, ... }): a TV show reads as the show with "S5 E2 · episode"; a movie as its title and year.
// `hold` ({ id, until }) keeps a player the user just paused from the strip on screen for 90 s so it can be resumed.
export function nowPlayingFor({ ids, entities, roomKey = '', roomName = '', movie = null, episodes = null, hold = null, now = Date.now() }) {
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
  // Plex says what the room's TV is playing even when Home Assistant has no state for it.
  const px = plexFor(roomKey, roomName, movie, episodes);
  if (px && px.state === 'playing' && !found.some((c) => c.kind === 'video' && c.state === 'playing')) {
    const vid = (ids || []).find((id) => ents[id] && kindOf(ents[id]) === 'video') || '';
    found.push({ id: vid, v: vid ? ents[vid] : null, a: (vid && ents[vid].attrs) || {}, kind: 'video', state: 'playing', title: '', app: 'Plex' });
  }
  const foundLive = found.filter((c) => c.kind !== 'music' || musicEligible(c, { hold, now, video: null }));
  found.length = 0;
  found.push(...foundLive);
  if (!found.length) return null;
  const rank = (c) => (c.state === 'playing' ? 0 : 2) + (c.kind === 'video' ? 0 : 1);
  found.sort((x, y) => rank(x) - rank(y));
  const describe = (c) => {
    let title = c.title;
    let art = c.a.scr ? '' : safeArt(c.a.art);
    if (c.kind === 'video') {
      const plexNow = px && (px.state === 'playing' || PLEXISH.test(c.app)) ? px : null;
      let sub = '';
      const device = deviceName(ids || [], ents, roomName);
      if (plexNow && plexNow.kind === 'episode') {
        title = plexNow.show || plexNow.title || title;
        sub = plexNow.show ? epLine(plexNow) : '';
        art = plexNow.art || art;
      } else if (plexNow) {
        title = plexNow.title || title;
        sub = plexNow.year ? String(plexNow.year) : '';
        art = plexNow.art || art;
      }
      if (!art && c.a.scr) art = safeArt(c.a.art);
      // The TV's screen capture lives on its ADB entity, which is idle or on while the Remote entry is the one playing.
      if (!art) for (const id of ids || []) { const x = ents[id]; if (x && x.attrs && x.attrs.scr && /^(on|idle|playing|paused|buffering)$/.test(x.state) && kindOf(x) === 'video') { art = safeArt(x.attrs.art); if (art) break; } }
      // v2.9.192: the card never shows a file name. With no library title for it, the app's name stands in.
      if (!title || isFileTitle(title)) title = c.app || 'Playing';
      if (!plexNow) sub = [device, c.app && c.app !== title ? c.app : ''].filter(Boolean).join(' \u00b7 ');
      // The Rooms card's second line: "Playing \u00b7 Shield TV". It names the player, never a person.
      const line = [c.state === 'paused' ? 'Paused' : 'Playing', deviceLabel(device)].filter(Boolean).join(' \u00b7 ');
      return { id: c.id, kind: 'video', state: c.state, title, sub, line, art, app: c.app, device };
    }
    const musicSub = first(c.a.media_artist) || (c.app && c.app !== title ? c.app : '');
    return { id: c.id, kind: 'music', state: c.state, title: title || c.app || 'Playing', sub: musicSub, line: musicSub, art, app: c.app, device: '' };
  };
  const main = found[0];
  const out = describe(main);
  const other = found.find((c) => c.kind !== main.kind && c.state === 'playing' && (c.kind !== 'music' || musicEligible(c, { hold, now, video: out })));
  if (other && main.state === 'playing') out.also = describe(other);
  return out;
}

// Every room's summary for the Rooms grid: { [roomKey]: summary } with only rooms that have something playing.
export function roomsNowPlaying({ rooms, entities, movie = null, episodes = null, hold = null, now = Date.now() }) {
  const out = {};
  for (const r of rooms || []) {
    if (!r || !r.key) continue;
    const s = nowPlayingFor({ ids: roomMediaIds(r.key, r.config && r.config.media), entities, roomKey: r.key, roomName: r.name || '', movie, episodes, hold: hold && hold.room === r.key ? hold : null, now });
    if (s) out[r.key] = s;
  }
  return out;
}
