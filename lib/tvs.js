'use strict';
// TV's (v2.9.105): which room each TV is in and what each room's TV is showing. Pure functions; app.js feeds them the Plex clients
// (plex.tvs()) and the Home Assistant media_players. A room shows one TV: the one that is playing, else paused, else any.
const ROOM_KEY = /^[a-z0-9_]{1,40}$/;
const NONE = 'none';

// The rooms a TV defaults to. A TV's own name decides first; otherwise the Home Assistant area it is filed under.
const NAME_RULES = [
  [/master bedroom|smart tv/i, 'master_bedroom'],
  [/shield|family room/i, 'family_room'],
  [/living room/i, 'living_room'],
  [/office/i, 'office'],
  [/backyard/i, 'backyard'],
];
// Entities of one physical device that Home Assistant files as separate devices (no shared device id). The Family Room SHIELD is the
// one Taylor's remote already drives: its ADB screen capture, Android TV Remote and Cast entries. A picture or a title is never taken from an
// entity outside the card's own device, whatever room it is in.
const DEVICE_GROUPS = [
  ['media_player.android_tv_192_168_1_126', 'media_player.family_room_shield', 'media_player.shield_2'],
  // The Foyer SHIELD, which also drives the holiday projector (Taylor, Nov 29 2026): its Cast entry (the VLC title), the ADB screen
  // capture, and the Android TV Remote entry; the remote.* entity of any member is the group's remote (groupMembers).
  ['media_player.shield', 'media_player.android_tv_192_168_1_220', 'media_player.christmas_shield'],
  // The Living Room TCL: its Cast entries and the Android TV Remote entries Taylor added (Nov 29 2026).
  ['media_player.living_room_tv', 'media_player.living_room_tv_2', 'media_player.living_room_tv_3'],
  // The Master Bedroom TV: the Android TV Remote entry named "Master Bedroom TV" (`media_player.chromecast`, with `remote.chromecast`; Home Assistant files it
  // under Foyer) and the ADB entry in the Master Bedroom area. One device: the remote's keys, the ADB app launches.
  ['media_player.chromecast', 'media_player.android_tv_192_168_1_168'],
];
// The Android TV Remote entity of a media_player, when its id is not the media_player's own name (`media_player.living_room_tv_3` is on `remote.living_room_tv`).
const REMOTES = { 'media_player.living_room_tv_3': 'remote.living_room_tv' };
const remoteFor = (m) => REMOTES[m] || m.replace(/^media_player\./, 'remote.');
const groupMembers = (id) => DEVICE_GROUPS.find((x) => x.includes(id)) || [id];
const deviceKey = (t) => {
  const g = DEVICE_GROUPS.findIndex((x) => x.includes(t.id));
  if (g >= 0) return `g${g}`;
  return t.dev ? `d:${t.dev}` : `e:${t.id}`;
};
// The Foyer SHIELD's three entries are one TV in the Foyer by default; Settings can still move or clear any of them.
const FIXED_ROOM = new Map([['media_player.shield', 'foyer'], ['media_player.android_tv_192_168_1_220', 'foyer'], ['media_player.christmas_shield', 'foyer'], ['media_player.living_room_tv_3', 'living_room'], ['media_player.chromecast', 'master_bedroom'], ['media_player.android_tv_192_168_1_168', 'master_bedroom']]);
// Rooms a TV can be in that Settings > Rooms may not list (no lights there).
const EXTRA_ROOMS = [{ key: 'master_bedroom', name: 'Master Bedroom' }, { key: 'backyard', name: 'Backyard' }];

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const safeArt = (p) => (typeof p === 'string' && /^\/api\/(media\/media_player\.[a-z0-9_]{1,80}|luma\/img\/plex)(\?[A-Za-z0-9%._~=&+-]{0,400})?$/.test(p) ? p : '');

function defaultRoom({ id, name, area }) {
  if (FIXED_ROOM.has(id)) return FIXED_ROOM.get(id);
  for (const [re, key] of NAME_RULES) if (re.test(name || '')) return key;
  if (area && area !== 'spare_bedroom') return area;
  return '';
}

// The room a TV is in: what Settings saved ('none' leaves it out of every room), else the default.
function roomOf(settings, t) {
  const saved = settings && settings.tvs && settings.tvs.rooms && settings.tvs.rooms[t.id];
  if (saved === NONE) return '';
  if (saved && ROOM_KEY.test(saved)) return saved;
  return defaultRoom({ id: t.id, name: t.def, area: t.area });
}

function roomChoices(catalogRooms) {
  const out = (catalogRooms || []).filter((r) => r && ROOM_KEY.test(r.key)).map((r) => ({ key: r.key, name: String(r.name || r.key) }));
  for (const x of EXTRA_ROOMS) if (!out.some((r) => r.key === x.key)) out.push(x);
  return out;
}

const isHaTv = (e) => !!e && e.domain === 'media_player' && !/^media_player\.plex_/.test(e.id)
  && !!e.attrs && (e.attrs.device_class === 'tv' || (!e.attrs.device_class && /(^|[._ ])(tv|shield|googletv)/i.test(`${e.id} ${e.name}`)));

const APPS = {
  'com.google.android.youtube.tv': 'YouTube', 'com.google.android.youtube': 'YouTube', youtube: 'YouTube',
  'com.plexapp.android': 'Plex', plex: 'Plex', 'org.videolan.vlc': 'VLC', vlc: 'VLC', 'com.netflix.ninja': 'Netflix',
  'com.amazon.amazonvideo.livingroom': 'Prime Video', 'com.disney.disneyplus': 'Disney+', 'com.hulu.livingroomplus': 'Hulu',
  'com.tiviglass.iptv': 'Live TV', 'com.nostalgiatv': 'NostalgiaTV',
};
const appName = (raw) => {
  const s = clean(raw, 60);
  if (!s) return '';
  const hit = APPS[s.toLowerCase()];
  if (hit) return hit;
  return /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(s) ? '' : s;
};
const appBadge = (app) => (app === 'YouTube' ? 'yt' : app === 'Plex' ? 'px' : app === 'VLC' ? 'vlc' : app === 'NostalgiaTV' ? 'nt' : app === 'Live TV' ? 'tv' : '');

const haState = (s) => (s === 'playing' || s === 'buffering' ? 'playing' : s === 'paused' ? 'paused' : s === 'unavailable' ? 'unavailable' : '');

function haEntry(e, area) {
  const a = e.attrs || {};
  const state = haState(e.state);
  const play = state === 'playing' || state === 'paused'
    ? {
      title: clean(a.media_title, 120), sub: clean(a.media_artist || a.media_album_name, 120), app: appName(a.app_name),
      pos: Number.isFinite(a.pos) ? a.pos : 0, dur: Number.isFinite(a.dur) ? a.dur : 0, art: safeArt(a.art), scr: !!a.scr,
    }
    : null;
  return { id: e.id, source: 'Home Assistant', def: e.name || e.id, area: area || '', state, play, dev: e.dev || '' };
}
const plexEntry = (t) => ({
  id: t.id, source: 'Plex', def: t.name, area: '', state: t.state === 'playing' || t.state === 'paused' ? t.state : '',
  play: t.play ? { ...t.play, app: 'Plex', art: safeArt(t.play.art) } : null,
});

const rank = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : s === 'unavailable' ? 3 : 2);

// A title that is a file name or a placeholder, never a library title: no spaces and an underscore or an extension, or "Unknown ...".
const realTitle = (t) => {
  const s = String(t || '').trim();
  if (s.length < 2 || /^unknown\b/i.test(s)) return false;
  if (!/\s/.test(s) && (/_/.test(s) || /\.[a-z0-9]{2,4}$/i.test(s))) return false;
  return true;
};

// One card per room that has a TV: playing, then paused, then off; rooms in Settings order inside each group. A room's card fills
// what the best TV lacks (a title, art, a length) only from another entity of the same physical device in the same state (the SHIELD
// shows up in Home Assistant three times: the title, the Cast entry, the screen capture), never from another device that shares the room.
// art: the Plex session picture or the player's own cover art; screen: the same device's screen capture, kept apart so it ranks below
// a library picture; dev: the device the card is from (the server keeps its last good capture by it).
function cards({ entries, rooms }) {
  const order = new Map((rooms || []).map((r, i) => [r.key, i]));
  const names = new Map((rooms || []).map((r) => [r.key, r.name]));
  const by = new Map();
  for (const t of entries || []) {
    if (!t.room) continue;
    if (!by.has(t.room)) by.set(t.room, []);
    by.get(t.room).push(t);
  }
  const out = [];
  for (const [room, list] of by) {
    const sorted = list.slice().sort((a, b) => rank(a.state) - rank(b.state) || (a.source === 'Plex' ? 0 : 1) - (b.source === 'Plex' ? 0 : 1));
    const best = sorted[0];
    const live = best.state === 'playing' || best.state === 'paused';
    const c = { room, name: names.get(room) || room.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '), state: live ? best.state : 'off', app: '', ab: '', title: '', sub: '', pos: 0, dur: 0, art: '', screen: '', dev: deviceKey(best) };
    if (live) {
      const same = sorted.filter((t) => t.state === best.state && t.play && deviceKey(t) === c.dev);
      for (const t of same) {
        const p = t.play;
        if (!c.title && p.title) { c.title = p.title; c.sub = p.sub || ''; c.pos = p.pos || 0; c.dur = p.dur || 0; }
        if (p.art && !p.scr && !c.art) c.art = p.art;
        if (p.art && p.scr && !c.screen) c.screen = p.art;
        if (!c.app && p.app) c.app = p.app;
      }
      if (!c.title) c.title = c.app;
      c.ab = appBadge(c.app);
    }
    out.push({ ...c, _i: order.has(room) ? order.get(room) : 999 });
  }
  const grp = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : 2);
  out.sort((a, b) => grp(a.state) - grp(b.state) || a._i - b._i);
  return out.map(({ _i, ...c }) => c);
}

module.exports = { realTitle, deviceKey, DEVICE_GROUPS, groupMembers, remoteFor, ROOM_KEY, NONE, EXTRA_ROOMS, defaultRoom, roomOf, roomChoices, isHaTv, haEntry, plexEntry, cards, rank, slug, appName };
