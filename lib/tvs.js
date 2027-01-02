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
  ['media_player.living_room_tv', 'media_player.living_room_tv_2', 'media_player.living_room_tv_3', 'media_player.googletv4916'],
  // The Master Bedroom TV: the Android TV Remote entry named "Master Bedroom TV" (`media_player.chromecast`, with `remote.chromecast`; Home Assistant files it
  // under Foyer) and the ADB entry in the Master Bedroom area. One device: the remote's keys, the ADB app launches.
  ['media_player.chromecast', 'media_player.android_tv_192_168_1_168', 'media_player.smart_tv'],
  // The Basement TV (named Backyard): its Android TV Remote entry, ADB screen capture, and Cast entry (v2.9.130).
  ['media_player.basement_backyard', 'media_player.basement_basement_tv', 'media_player.googletv8764'],
];
// Settings > TV's shows one row per group above, by these names (v2.9.128).
const GROUP_LABELS = ['Family Room SHIELD', 'Foyer SHIELD', 'Living Room TV', 'Master Bedroom TV', 'Basement TV'];
const GROUP_ORDER = [0, 3, 2, 4, 1];
const LABELS = { 'media_player.office_tv': 'Office Chromecast', 'media_player.googletv3056': 'JMGO Projector' };
// The Android TV Remote entity of a media_player, when its id is not the media_player's own name (`media_player.living_room_tv_3` is on `remote.living_room_tv`).
const REMOTES = { 'media_player.living_room_tv_3': 'remote.living_room_tv' };
const remoteFor = (m) => REMOTES[m] || m.replace(/^media_player\./, 'remote.');
const groupMembers = (id) => DEVICE_GROUPS.find((x) => x.includes(id)) || [id];
const deviceKey = (t) => {
  const g = DEVICE_GROUPS.findIndex((x) => x.includes(t.id));
  if (g >= 0) return `g${g}`;
  if (t && t.groupKey) return t.groupKey;
  return t.dev ? `d:${t.dev}` : `e:${t.id}`;
};
// The Foyer SHIELD's three entries are one TV in the Foyer by default; Settings can still move or clear any of them.
const FIXED_ROOM = new Map([['media_player.shield', 'foyer'], ['media_player.android_tv_192_168_1_220', 'foyer'], ['media_player.christmas_shield', 'foyer'], ['media_player.living_room_tv_3', 'living_room'], ['media_player.googletv4916', 'living_room'], ['media_player.chromecast', 'master_bedroom'], ['media_player.android_tv_192_168_1_168', 'master_bedroom']]);
// Rooms a TV can be in that Settings > Rooms may not list (no lights there).
const EXTRA_ROOMS = [{ key: 'master_bedroom', name: 'Master Bedroom' }, { key: 'backyard', name: 'Backyard' }];

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const safeArt = (p) => (typeof p === 'string' && /^\/api\/(media\/media_player\.[a-z0-9_]{1,80}|luma\/img\/plex)(\?[A-Za-z0-9%._~=&+-]{0,400})?$/.test(p) ? p : '');

// TV's not in daily use: Settings > TV's lists them under Other devices until a room is saved for them; they keep their default room (v2.9.128).
const UNUSED = new Set(['media_player.office_tv']);

function defaultRoom({ id, name, area }) {
  if (FIXED_ROOM.has(id)) return FIXED_ROOM.get(id);
  for (const [re, key] of NAME_RULES) if (re.test(name || '')) return key;
  if (area && area !== 'spare_bedroom') return area;
  return '';
}

// Name-only identity used to fold a Plex client onto a physical TV (e.g. a client still named
// "Backyard" belongs with the Basement TV group) without letting that stale name pick the room.
function aliasRoom(t) {
  if (!t) return '';
  if (FIXED_ROOM.has(t.id)) return FIXED_ROOM.get(t.id);
  const name = t.def || t.name || '';
  for (const [re, key] of NAME_RULES) if (re.test(name)) return key;
  return '';
}

function haAreaOf(t) {
  const area = t && t.area;
  return area && area !== 'spare_bedroom' && ROOM_KEY.test(area) ? area : '';
}

// Canonical room for one physical TV: Settings override, else the live HA area of the grouped
// HA entities (winning over a stale "Backyard" name), else name rules when no area is set.
function groupRoom(settings, members) {
  const savedMap = (settings && settings.tvs && settings.tvs.rooms) || {};
  const ids = [];
  for (const m of members || []) {
    for (const id of groupMembers(m.id)) if (!ids.includes(id)) ids.push(id);
    if (m.id && !ids.includes(m.id)) ids.push(m.id);
  }
  let none = false;
  for (const id of ids) {
    const saved = savedMap[id];
    if (saved === NONE) none = true;
    else if (saved && ROOM_KEY.test(saved)) return saved;
  }
  if (none) return '';
  for (const id of ids) if (FIXED_ROOM.has(id)) return FIXED_ROOM.get(id);
  const areas = (members || []).map(haAreaOf).filter(Boolean);
  if (areas.length) {
    const counts = new Map();
    for (const a of areas) counts.set(a, (counts.get(a) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  for (const m of members || []) {
    const r = defaultRoom({ id: m.id, name: m.def || m.name, area: '' });
    if (r) return r;
  }
  return '';
}

// Assign every entry the group's canonical room, and stamp Plex clients that belong to a
// physical TV with that TV's deviceKey so cards() emits one card per device.
function assignRooms(settings, entries) {
  const list = entries || [];
  const groups = new Map();
  const order = [];
  const put = (key, t) => {
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push(t);
  };
  for (const t of list) if (t.source !== 'Plex') put(deviceKey(t), t);
  const byAlias = new Map();
  for (const key of order) {
    const lead = groups.get(key)[0];
    const a = aliasRoom(lead);
    if (a && !byAlias.has(a)) byAlias.set(a, key);
  }
  for (const t of list) {
    if (t.source !== 'Plex') continue;
    const a = aliasRoom(t);
    put((a && byAlias.get(a)) || `p:${t.id}`, t);
  }
  for (const key of order) {
    const members = groups.get(key);
    const room = groupRoom(settings, members);
    for (const t of members) {
      t.room = room;
      if (/^g\d+$/.test(key)) t.groupKey = key;
    }
  }
  return list;
}

// The room a TV is in: Settings, else the group's live HA area, else its name. Pass the full
// roster as the third argument so every entity of one physical TV (and a newly seen Plex
// client of that TV) shares one room. No Settings edit is needed when the HA area changes
// (basement now, backyard in the summer).
function roomOf(settings, t, roster) {
  if (roster && roster.length) {
    assignRooms(settings, roster);
    return t.room || '';
  }
  return groupRoom(settings, [t]);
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
  'ar.tvplayer.tv': 'Live TV', tiviglass: 'Live TV', tivimate: 'Live TV',
};
const appName = (raw) => {
  const s = clean(raw, 60);
  if (!s) return '';
  const hit = APPS[s.toLowerCase()];
  if (hit) return hit;
  if (/^tivi[ -]?(glass|mate)$/i.test(s)) return 'Live TV';
  return /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(s) ? '' : s;
};
const appBadge = (app) => (app === 'YouTube' ? 'yt' : app === 'Plex' ? 'px' : app === 'VLC' ? 'vlc' : app === 'NostalgiaTV' ? 'nt' : app === 'Live TV' ? 'tv' : '');

const haState = (s) => (s === 'playing' || s === 'buffering' ? 'playing' : s === 'paused' ? 'paused' : s === 'unavailable' ? 'unavailable' : '');

// Apps that keep the TV 'on' while playing (they rarely report 'playing').
const IPTV_APPS = new Set(['NostalgiaTV', 'Live TV']);

function haEntry(e, area) {
  const a = e.attrs || {};
  const app = appName(a.app_name || a.app_id || a.source);
  const title = clean(a.media_title, 120);
  // Android TV Remote reports 'on' + the app for TiviGlass, with no media_title.
  // An ADB entity in an IPTV app reports 'idle' (no media session) where the Android TV Remote entry reports 'on'.
  const liveOn = (e.state === 'on' && (IPTV_APPS.has(app) || (!!title && !!app))) || (e.state === 'idle' && IPTV_APPS.has(app));
  const state = liveOn ? 'playing' : haState(e.state);
  const play = state === 'playing' || state === 'paused'
    ? {
      title: title || (IPTV_APPS.has(app) ? app : ''), sub: clean(a.media_artist || a.media_album_name, 120), app,
      pos: Number.isFinite(a.pos) ? a.pos : 0, dur: Number.isFinite(a.dur) ? a.dur : 0, art: safeArt(a.art), scr: !!a.scr,
    }
    : null;
  // The TV's screen capture, kept on the entry whatever its state: an ADB entity that is idle or on (not off, asleep or gone) still has a
  // current capture, and the room's card takes it when another entity of the same TV is the one that is playing.
  const shot = a.scr && /^(on|idle|playing|paused|buffering)$/.test(e.state) ? safeArt(a.art) : '';
  return { id: e.id, source: 'Home Assistant', def: e.name || e.id, area: area || '', state, play, dev: e.dev || '', shot };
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
        if (!c.title && p.title) { c.title = p.title; c.sub = p.sub || ''; c.pos = p.pos || 0; c.dur = p.dur || 0; if (p.media) c.media = p.media; }
        if (p.art && !p.scr && !c.art) c.art = p.art;
        if (p.art && p.scr && !c.screen) c.screen = p.art;
        if (!c.app && p.app) c.app = p.app;
      }
      if (!c.screen) { // a capture from the same TV's other entity (idle or on while the Remote entry is the one playing)
        const t = (entries || []).find((x) => x.room === room && x.shot && deviceKey(x) === c.dev);
        if (t) c.screen = t.shot;
      }
      if (!c.title) c.title = c.app;
      c.ab = appBadge(c.app);
    }
    out.push({ ...c, _i: order.has(room) ? order.get(room) : 999 });
  }
  const grp = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : 2);
  out.sort((a, b) => grp(a.state) - grp(b.state) || a._i - b._i);
  // One card per physical TV: if two rooms would show the same device, keep the first (already ranked).
  const seen = new Set();
  const uniq = [];
  for (const c of out) {
    if (c.dev && seen.has(c.dev)) continue;
    if (c.dev) seen.add(c.dev);
    uniq.push(c);
  }
  return uniq.map(({ _i, ...c }) => c);
}

// Settings > TV's: one row per physical TV. Home Assistant entries join by DEVICE_GROUPS (else by their Home Assistant device); a Plex
// client joins the TV whose own default room it shares (by its name), else it is a row of its own. A row with no room is an Other device.
// -> [{ key, ids, def, name, room, state, other }]
function settingsRows(entries, settings) {
  const names = (settings && settings.tvs && settings.tvs.names) || {};
  const saved = (settings && settings.tvs && settings.tvs.rooms) || {};
  const groups = new Map();
  const order = [];
  const put = (key, t) => {
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push(t);
  };
  const list = entries || [];
  for (const t of list) if (t.source !== 'Plex') put(deviceKey(t), t);
  const pos = (id) => { const g = DEVICE_GROUPS.find((x) => x.includes(id)); return g ? g.indexOf(id) : 0; };
  for (const key of order) groups.get(key).sort((a, b) => pos(a.id) - pos(b.id));
  const byRoom = new Map();
  for (const key of order) {
    const lead = groups.get(key)[0];
    const d = defaultRoom({ id: lead.id, name: lead.def, area: lead.area });
    if (d && !byRoom.has(d)) byRoom.set(d, key);
  }
  for (const t of list) {
    if (t.source !== 'Plex') continue;
    const d = defaultRoom({ id: t.id, name: t.def, area: '' });
    put((d && byRoom.get(d)) || `p:${t.id}`, t);
  }
  const rows = order.map((key, i) => {
    const members = groups.get(key);
    const lead = members[0];
    const gi = /^g\d+$/.test(key) ? Number(key.slice(1)) : -1;
    const best = members.slice().sort((a, b) => rank(a.state) - rank(b.state))[0];
    const named = members.find((t) => names[t.id]);
    return {
      key, ids: members.map((t) => t.id), def: GROUP_LABELS[gi] || LABELS[lead.id] || lead.def || lead.id, o: gi >= 0 ? GROUP_ORDER.indexOf(gi) : 99, name: named ? names[named.id] : '',
      room: lead.room || '', unused: members.every((t) => UNUSED.has(t.id) && !saved[t.id]), state: members.every((t) => t.state === 'unavailable') ? 'unavailable' : (best.state === 'unavailable' ? '' : best.state), i,
    };
  });
  rows.sort((a, b) => a.o - b.o || a.i - b.i);
  return rows.map(({ i, o, unused, ...r }) => ({ ...r, other: !r.room || unused }));
}

module.exports = { settingsRows, GROUP_LABELS, UNUSED, realTitle, deviceKey, DEVICE_GROUPS, groupMembers, remoteFor, ROOM_KEY, NONE, EXTRA_ROOMS, defaultRoom, roomOf, assignRooms, groupRoom, aliasRoom, roomChoices, isHaTv, haEntry, plexEntry, cards, rank, slug, appName };
