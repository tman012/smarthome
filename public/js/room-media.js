import { appKeyFor } from './app-logos.js';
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
  'org.videolan.vlc': 'VLC', 'com.nostalgiatv': 'NostalgiaTV', nostalgiatv: 'NostalgiaTV', 'com.tiviglass.iptv': 'Live TV', 'ar.tvplayer.tv': 'Live TV', tiviglass: 'Live TV', tivimate: 'Live TV',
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
const safeArt = (p) => (typeof p === 'string' && /^\/api\/(media\/media_player\.[a-z0-9_]{1,80}|luma\/img\/plex|ytthumb)(\?[A-Za-z0-9%._~=&+-]{0,400})?$/.test(p) ? p : '');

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
// v2.9.193: also a title with spaces that ends in a video extension, or a dotted release name ("Movie.Name.2019.1080p.mkv").
const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|wmv|webm|mpg|mpeg|ts|m2ts|flv|iso)$/i;
export const isFileTitle = (t) => {
  const v = String(t || '').trim();
  if (!v) return false;
  if (/^unknown\b/i.test(v)) return true;
  if (VIDEO_EXT.test(v)) return true;
  return !/\s/.test(v) && (/_/.test(v) || /\.[a-z0-9]{2,4}$/i.test(v) || (v.match(/\./g) || []).length >= 2);
};

// v2.9.193: a file name as a person would read it: no extension, underscores/dots as spaces, CamelCase split, codec / resolution / quality
// / platform tokens dropped. "SV_SpecialDelivery_Win_Standard_H" -> "Special Delivery". '' when nothing readable is left.
const NOISE = new Set(['2160p', '1080p', '1080i', '720p', '576p', '480p', '4k', 'uhd', 'hd', 'sd', 'fhd', 'hdr', 'hdr10', 'hdr10plus', 'dv', 'dovi', 'sdr', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'xvid', 'divx', 'aac', 'ac3', 'eac3', 'dts', 'dtshd', 'truehd', 'atmos', 'ddp', 'dd', 'flac', 'mp3', '10bit', '8bit', 'bluray', 'blu', 'ray', 'bdrip', 'brrip', 'webrip', 'webdl', 'web', 'dl', 'hdtv', 'dvdrip', 'dvd', 'remux', 'amzn', 'nf', 'dsnp', 'hulu', 'proper', 'repack', 'extended', 'unrated', 'internal', 'standard', 'std', 'win', 'windows', 'mac', 'final', 'master', 'mastered', 'encode', 'encoded', 'h', 'sv']);
export function cleanFileTitle(raw) {
  let v = text(raw, 200).replace(VIDEO_EXT, '').replace(/\.(mp3|m4a|flac|wav|aac|ogg)$/i, '');
  if (!v || /^unknown\b/i.test(v)) return '';
  const hadSep = /[_.]/.test(v);
  v = v.replace(/[_.]+/g, ' ').replace(/\s+-\s+|\s+/g, ' ').trim();
  // A leading 2-3 letter all-caps prefix on a CamelCase name is a studio / series code ("SV SpecialDelivery").
  v = v.replace(/^[A-Z]{2,3}(?=\s[A-Z][a-z]+[A-Z])/, '').trim();
  v = v.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const words = v.split(' ').filter(Boolean);
  // Cut at the first quality token once a title word has been seen (a year may sit right before it); trailing noise goes too.
  const out = [];
  for (const w of words) {
    const k = w.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (NOISE.has(k) && out.length) break;
    if (/^(19|20)\d\d$/.test(w) && out.length && words.indexOf(w) < words.length - 1 && NOISE.has((words[words.indexOf(w) + 1] || '').toLowerCase().replace(/[^a-z0-9]/g, ''))) { out.push(`(${w})`); break; }
    if (NOISE.has(k)) continue;
    out.push(w);
  }
  while (out.length > 1 && (/^[A-Za-z]$/.test(out[out.length - 1]) || NOISE.has(out[out.length - 1].toLowerCase()))) out.pop();
  let r = out.join(' ').trim();
  if (hadSep && r && r === r.toLowerCase()) r = r.replace(/\b[a-z]/g, (m) => m.toUpperCase());
  return r.length >= 3 ? r.slice(0, 120) : '';
}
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
// v2.9.208: the app that opened a Plex session, from its player product: "Plezy" stays Plezy, any other Plex player is Plex.
const plexApp = (v) => { const t = text(v, 60); return /plezy/i.test(t) ? 'Plezy' : /plex/i.test(t) ? 'Plex' : t; };
const plexFor = (roomKey, roomName, movie, episodes) => {
  const live = (x) => x && typeof x === 'object' && sameRoom(x, roomKey, roomName);
  const eps = (Array.isArray(episodes) ? episodes : []).filter(live);
  const ep = eps.find((x) => x.state === 'playing') || eps[0];
  if (ep) return { kind: 'episode', app: plexApp(ep.app), state: ep.state === 'playing' ? 'playing' : 'paused', show: text(ep.show, 120), season: Number.isFinite(ep.season) ? ep.season : null, episode: Number.isFinite(ep.episode) ? ep.episode : null, title: text(ep.title, 160), art: safeArt(ep.art) };
  if (live(movie)) return { kind: 'movie', app: plexApp(movie.app), state: movie.state === 'playing' ? 'playing' : 'paused', wide: typeof movie.backdrop === 'string' && movie.backdrop.startsWith('/api/luma/img/plex?') ? safeArt(movie.backdrop) : '', title: text(movie.title, 200), year: Number.isFinite(movie.year) && movie.year > 1800 ? movie.year : null, art: safeArt(movie.poster) || (typeof movie.backdrop === 'string' && movie.backdrop.startsWith('/api/luma/img/plex?') ? safeArt(movie.backdrop) : '') };
  return null;
};
// v2.9.208: the Home tile's line text after the app: a show reads "Show · S2E5 · Episode name", a movie its title.
const epCode = (p) => (p.season != null && p.episode != null ? `S${p.season}E${p.episode}` : '');
const epLineTitle = (p) => [p.show, epCode(p), p.title].filter(Boolean).join(' \u00b7 ');
const epLine = (p) => [p.season != null && p.episode != null ? `S${p.season} E${p.episode}` : '', p.title].filter(Boolean).join(' \u00b7 ');

// v2.9.193: the title for a room's main video player. Order: a real HA media_title from any playing video player of the room (the main
// one first), then a file name cleaned into words, else ''. Receivers and speakers are not candidates (a Denon's "Game" is a source, not a title).
const PLACEHOLDER = /^(on|off|idle|playing|paused|home|unknown|youtube|netflix|plex|vlc|live tv|android tv|shield|game)$/i;
function bestTitle(main, found) {
  const cands = [main, ...found.filter((x) => x !== main && x.kind === 'video' && x.state === main.state)];
  const same = (t, c) => { const k = String(t).toLowerCase(); return k === String(c.app || '').toLowerCase() || k === String(text(c.a && c.a.source, 60)).toLowerCase(); };
  for (const c of cands) if (c.title && !isFileTitle(c.title) && !PLACEHOLDER.test(c.title) && !same(c.title, c)) return c.title;
  for (const c of cands) { const n = c.title && isFileTitle(c.title) ? cleanFileTitle(c.title) : ''; if (n && !PLACEHOLDER.test(n)) return n; }
  return '';
}

// v2.9.208: a YouTube video's channel: Cast reports it as the artist (often with trailing spaces). Taken from the player that has the title.
const channelOf = (main, found, title) => {
  const cands = [main, ...found.filter((x) => x !== main && x.kind === 'video')];
  const pick = (c) => text(c.a && (c.a.media_channel || c.a.media_artist), 80);
  const bad = (n) => !n || n.toLowerCase() === String(title).toLowerCase() || PLACEHOLDER.test(n);
  for (const c of cands) { const n = pick(c); if (c.title === title && !bad(n)) return n; }
  for (const c of cands) { const n = pick(c); if (!bad(n)) return n; }
  return '';
};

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
    const tvApp = vid ? appOf((ents[vid].attrs) || {}) : '';
    found.push({ id: vid, v: vid ? ents[vid] : null, a: (vid && ents[vid].attrs) || {}, kind: 'video', state: 'playing', title: '', app: PLEXISH.test(tvApp) ? tvApp : 'Plex' });
  }
  const foundLive = found.filter((c) => c.kind !== 'music' || musicEligible(c, { hold, now, video: null }));
  found.length = 0;
  found.push(...foundLive);
  if (!found.length) return null;
  const rank = (c) => (c.state === 'playing' ? 0 : 2) + (c.kind === 'video' ? 0 : 1);
  // v2.9.266: one TV is often several Home Assistant entries (ADB, Android TV Remote, Cast) that disagree on the app: ADB can still name
  // TiviGlass while the Cast entry plays a YouTube video with its title. Among video players in the same state, the one reporting a real
  // title is the main one (its app is what plays), as the TV page does.
  const titled = (c) => (c.kind === 'video' && c.title && !isFileTitle(c.title) && !PLACEHOLDER.test(c.title) ? 0 : 1);
  found.sort((x, y) => rank(x) - rank(y) || titled(x) - titled(y));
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
      // v2.9.193: with no Plex title, the best title across all of the room's playing video players (YouTube's lives on the Cast entry while
      // the Android TV Remote entry only knows the app), then a file name made readable, and only then the app's name.
      if (!plexNow) title = bestTitle(c, found) || c.app || 'Playing';
      else if (!title || isFileTitle(title)) title = bestTitle(c, found) || c.app || 'Playing';
      if (!plexNow) sub = [device, c.app && c.app !== title ? c.app : ''].filter(Boolean).join(' \u00b7 ');
      // The Rooms card's second line: "Playing \u00b7 Shield TV". It names the player, never a person.
      const line = [c.state === 'paused' ? 'Paused' : 'Playing', deviceLabel(device)].filter(Boolean).join(' \u00b7 ');
      // v2.9.195: the app named in front of the title on the Home tile, and its logo key. A Plex library title means Plex.
      // v2.9.208: the app that is really playing: the Plex session's player (Plezy or Plex), else the TV's own app name.
      const appLabel = plexNow ? (plexNow.app || (PLEXISH.test(c.app) ? c.app : 'Plex')) : c.app;
      // The Home tile's text after the app: a Plex show reads "Show \u00b7 S2E5 \u00b7 Episode name"; a YouTube video "Channel \u00b7 Title".
      let lineTitle = '';
      if (plexNow && plexNow.kind === 'episode' && plexNow.show) lineTitle = epLineTitle(plexNow);
      else if (plexNow && plexNow.kind === 'movie' && plexNow.year && title) lineTitle = `${title} (${plexNow.year})`; // v2.9.231: "Plezy · Clayface (2026)"
      else if (!plexNow && /^youtube( tv)?$/i.test(c.app || '') && title) { const ch = channelOf(c, found, title); if (ch) lineTitle = `${ch} \u00b7 ${title}`; }
      // v2.9.242: YouTube on the SHIELD gives no picture: the video's thumbnail, looked up by its title and channel (lib/app.js /api/ytthumb)
      if (!art && !plexNow && /^youtube( tv)?$/i.test(c.app || '') && title && title !== c.app) {
        const q = encodeURIComponent(`${title} ${channelOf(c, found, title)}`.trim().slice(0, 100)).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
        art = safeArt(`/api/ytthumb?q=${q}`);
      }
      return { id: c.id, kind: 'video', state: c.state, title, sub, line, art, ...(plexNow && plexNow.wide ? { wide: plexNow.wide } : {}), app: c.app, appLabel, appKey: appKeyFor(appLabel, c.a && c.a.app_id), device, ...(lineTitle ? { lineTitle } : {}) };
    }
    const musicSub = first(c.a.media_artist) || (c.app && c.app !== title ? c.app : '');
    return { id: c.id, kind: 'music', state: c.state, title: title || c.app || 'Playing', sub: musicSub, line: musicSub, art, app: c.app, appLabel: c.app, appKey: appKeyFor(c.app, c.a && c.a.app_id), device: '' };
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
