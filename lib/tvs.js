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
// The two Spare Bedroom Shields drive the holiday projector, not a TV: they default to no room.
const NO_ROOM = new Set(['media_player.christmas_shield', 'media_player.android_tv_192_168_1_220']);
// Rooms a TV can be in that Settings > Rooms may not list (no lights there).
const EXTRA_ROOMS = [{ key: 'master_bedroom', name: 'Master Bedroom' }, { key: 'backyard', name: 'Backyard' }];

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const safeArt = (p) => (typeof p === 'string' && /^\/api\/(media\/media_player\.[a-z0-9_]{1,80}|luma\/img\/plex)(\?[A-Za-z0-9%._~=&+-]{0,400})?$/.test(p) ? p : '');

function defaultRoom({ id, name, area }) {
  if (NO_ROOM.has(id)) return '';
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
  'com.tiviglass.iptv': 'Live TV',
};
const appName = (raw) => {
  const s = clean(raw, 60);
  if (!s) return '';
  const hit = APPS[s.toLowerCase()];
  if (hit) return hit;
  return /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(s) ? '' : s;
};
const appBadge = (app) => (app === 'YouTube' ? 'yt' : app === 'Plex' ? 'px' : '');

const haState = (s) => (s === 'playing' || s === 'buffering' ? 'playing' : s === 'paused' ? 'paused' : s === 'unavailable' ? 'unavailable' : '');

function haEntry(e, area) {
  const a = e.attrs || {};
  const state = haState(e.state);
  const play = state === 'playing' || state === 'paused'
    ? {
      title: clean(a.media_title, 120), sub: clean(a.media_artist || a.media_album_name, 120), app: appName(a.app_name),
      pos: Number.isFinite(a.pos) ? a.pos : 0, dur: Number.isFinite(a.dur) ? a.dur : 0, art: safeArt(a.art),
    }
    : null;
  return { id: e.id, source: 'Home Assistant', def: e.name || e.id, area: area || '', state, play };
}
const plexEntry = (t) => ({
  id: t.id, source: 'Plex', def: t.name, area: '', state: t.state === 'playing' || t.state === 'paused' ? t.state : '',
  play: t.play ? { ...t.play, app: 'Plex', art: safeArt(t.play.art) } : null,
});

const rank = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : s === 'unavailable' ? 3 : 2);

// One card per room that has a TV: playing, then paused, then off; rooms in Settings order inside each group. A room's card fills
// what the best TV lacks (a title, art, a length) from another TV of that room in the same state: the SHIELD shows up in
// Home Assistant twice, once with the title and once with the picture.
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
    const c = { room, name: names.get(room) || room.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '), state: live ? best.state : 'off', app: '', ab: '', title: '', sub: '', pos: 0, dur: 0, art: '' };
    if (live) {
      const same = sorted.filter((t) => t.state === best.state && t.play);
      for (const t of same) {
        const p = t.play;
        if (!c.title && p.title) { c.title = p.title; c.sub = p.sub || ''; c.pos = p.pos || 0; c.dur = p.dur || 0; }
        if (!c.art && p.art) c.art = p.art;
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

module.exports = { ROOM_KEY, NONE, EXTRA_ROOMS, defaultRoom, roomOf, roomChoices, isHaTv, haEntry, plexEntry, cards, rank, slug, appName };
