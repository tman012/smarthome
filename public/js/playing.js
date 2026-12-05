// What is playing and the Now Playing session. Pure helpers over the entity map, plus one small state machine that decides
// whether Now Playing should come up on its own: when audio starts playing, or when something is started from Music.
import { AUDIO_ROOMS, AUDIO_SPOTIFY, AUDIO_DENON, AUDIO_EVERYWHERE, AUDIO_EVERYWHERE_ENTITIES, audioEverywhereEntity } from './layout.js';
import { liveRooms } from './summary.js';
import { audioPostResult } from './store.js';

const dead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';
const titled = (v) => !dead(v) && (v.state === 'playing' || v.state === 'paused') && typeof v.attrs.media_title === 'string' && v.attrs.media_title.trim() !== '';

// Alexa Media Player keeps saying 'playing' with the last title long after an Echo went quiet, so an Echo's 'playing' is believed
// only while its position is live: the integration wrote the position within LIVE_MS (the server sends that as `age` seconds at the
// time of the event), or the state, position or title changed within the last LIVE_MS as seen here. The first sight of an Echo that
// reports no position time at all proves nothing. The Spotify entity needs no such proof: it is itself the player.
const LIVE_MS = 60000;
const seen = new Map();
let recheck = Infinity;
function moving(v) {
  const a = v.attrs || {};
  const t = performance.now();
  const sig = [v.state, a.upd === undefined ? '' : a.upd, a.rp === undefined ? '' : a.rp, a.media_title || ''].join('|');
  let s = seen.get(v.id);
  if (!s || s.sig !== sig) {
    const known = typeof a.upd === 'number' && typeof a.age === 'number';
    s = { sig, until: t + (known ? Math.max(0, LIVE_MS - a.age * 1000) : s ? LIVE_MS : 0) };
    seen.set(v.id, s);
  }
  if (s.until > t) recheck = Math.min(recheck, s.until - t);
  return s.until > t;
}
// A finished track still reported as 'playing' (v2.9.146). When a Spotify Connect session on an Echo runs out, Spotify's
// cloud (and so the Spotify entity, re-polled every ~30 s) can keep saying is_playing with the position parked on the very
// end: "Christmas In My Home Town" at 2:05 / 2:05 for half an hour, which kept Now Playing up on the wall tablet. A 'playing'
// entity with a duration is treated as finished when its raw position has sat at the end of the same track for END_MS
// (a real track change takes a second or two), or when its last written position, moved on by the time since, is more than
// PAST_S past the end. Streams with no duration (radio) and anything paused are never touched.
const END_MS = 20000;
const PAST_S = 45;
const ends = new Map();
export function ended(v, t = performance.now()) {
  if (!v || v.state !== 'playing') return false;
  const a = v.attrs || {};
  const dur = a.dur; const rp = a.rp;
  if (!(typeof dur === 'number' && dur > 0 && typeof rp === 'number')) { ends.delete(v.id); return false; }
  const age = typeof a.age === 'number' && a.age >= 0 ? a.age : 0;
  const track = `${a.media_title || ''}|${a.media_artist || ''}|${dur}`;
  let s = ends.get(v.id);
  if (!s || s.track !== track || s.upd !== a.upd || s.rp !== rp) {
    // How long it has sat at the end: carried over while the same track stays parked there; otherwise from when the position
    // was written (age). The very first sight of a player (a page load, a wake) already parked at the end is a finished
    // track at once: a real session is seen mid-track first, and then gets the full END_MS for the next track to arrive.
    const atEnd = rp >= dur - 1;
    const since = !s ? t - END_MS - age * 1000 : s.track === track && s.atEnd && atEnd ? s.since : t - age * 1000;
    s = { track, upd: a.upd, rp, atEnd, since, seenAt: t - age * 1000 };
    ends.set(v.id, s);
  }
  if (s.atEnd) {
    const left = END_MS - (t - s.since);
    if (left > 0) { recheck = Math.min(recheck, left); return false; }
    return true;
  }
  const past = rp + (t - s.seenAt) / 1000 - dur;
  if (past > PAST_S) return true;
  recheck = Math.min(recheck, (PAST_S - past) * 1000 + 50);
  return false;
}
// What a finished-but-'playing' entity is shown as: paused on its last track, so Music still names it but nothing treats
// it as live (Now Playing is not raised or held, idle goes home).
const settled = (v) => (ended(v) ? { ...v, state: 'paused', ended: true } : v);

// An Echo that can be listed as playing or paused. Playing: only with a live position that is not parked at the end.
// Paused: only when the integration wrote the position recently (a leftover Alexa title with no stamp, or one written
// long ago, is not music — even if the page has seen this Echo before).
const pausedLive = (v) => {
  const a = v.attrs || {};
  return typeof a.upd === 'number' && typeof a.age === 'number' && a.age * 1000 < LIVE_MS;
};
const believed = (v) => titled(v) && (v.state === 'paused' ? pausedLive(v) : (moving(v) && !ended(v)));

// Does the Spotify entity's current Connect device name this room's Echo?
const onEcho = (sp, r) => { const src = String(sp.attrs.source || '').toLowerCase(); return !!src && src.includes(r.short.toLowerCase()); };

// The device the Now Playing views follow. An Echo that is playing is the truth about what is heard in its room: the Spotify entity
// stands in for it only while it is itself playing on that Echo (its Connect source names the room); a Spotify entity that is idle,
// paused or playing somewhere else never replaces what the Echo reports, so a stale session cannot show up here. With no Echo
// playing: Spotify when it has something, else a paused Echo whose position is live (a leftover Alexa title is not).
// v2.9.186: when the Echos play together (Everywhere), Alexa only obeys pause, play, next and previous sent to the Everywhere group
// itself: the same command sent to one member is accepted by Home Assistant and does nothing, so the buttons seemed dead.
export const isEverywhere = (id) => AUDIO_EVERYWHERE_ENTITIES.includes(id);
const sameSong = (a, b) => !!a && !!b && a.attrs.media_title === b.attrs.media_title && (a.attrs.media_artist || '') === (b.attrs.media_artist || '');
function groupFor(e, members, state) {
  const g = e[audioEverywhereEntity(e)];
  if (!g || !titled(g) || g.state !== state || members.length < 2 || !members.every((m) => sameSong(g, m))) return null;
  if (state === 'paused') return pausedLive(g) ? g : null;
  const gs = settled(g);
  return gs.state === 'playing' ? gs : null;
}

export function nowDevice(e) {
  const sp0 = e[AUDIO_SPOTIFY];
  const sp = sp0 ? settled(sp0) : sp0;
  const rooms = liveRooms(e);
  const echos = rooms.map((r) => e[r.entity]).filter(believed).map(settled);
  const heard = rooms.filter((r) => believed(e[r.entity]) && e[r.entity].state === 'playing');
  if (heard.length) {
    // A source that names no single room (Everywhere, a group) covers the Echos only when several of them are playing.
    // v2.9.165: the Spotify entity may be absent altogether (the Home Assistant integration disabled): the Echo is then the device.
    if (sp && !dead(sp)) {
      const covers = heard.some((r) => onEcho(sp, r)) || (!!String(sp.attrs.source || '').trim() && !rooms.some((r) => onEcho(sp, r)) && heard.length > 1);
      if (titled(sp) && sp.state === 'playing' && covers) return sp;
    }
    return groupFor(e, heard.map((r) => e[r.entity]), 'playing') || e[heard[0].entity];
  }
  const all = [...(titled(sp) ? [sp] : []), ...echos];
  const pick = all.find((v) => v.state === 'playing') || all[0] || null;
  if (pick && pick.id !== AUDIO_SPOTIFY && pick.state === 'paused') return groupFor(e, echos.filter((v) => v.state === 'paused'), 'paused') || pick;
  return pick;
}

// The rooms whose Echo is playing, as short labels. Everywhere when every live room is.
export function roomsText(e, dev) {
  const live = liveRooms(e);
  const on = live.filter((r) => e[r.entity].state === 'playing');
  if (dev && isEverywhere(dev.id)) return 'Everywhere';
  if (dev && dev.id !== AUDIO_SPOTIFY) { const r = AUDIO_ROOMS.find((x) => x.entity === dev.id); return r ? r.short : ''; }
  if (on.length > 1 && on.length === live.length) return 'Everywhere';
  if (on.length) return on.map((r) => r.short).join(', ');
  const src = dev && dev.attrs && typeof dev.attrs.source === 'string' ? dev.attrs.source.trim() : '';
  return src;
}

// The entity whose volume the overlay's slider moves: the one Echo that is playing. With several rooms, volume lives in Music.
export function volumeTarget(e, dev) {
  if (!dev || isEverywhere(dev.id)) return null;
  if (dev.id !== AUDIO_SPOTIFY) return dev.attrs.caps && dev.attrs.caps.volume ? dev.id : null;
  const on = liveRooms(e).filter((r) => e[r.entity].state === 'playing');
  return on.length === 1 && e[on[0].entity].attrs.caps && e[on[0].entity].attrs.caps.volume ? on[0].entity : null;
}

// Where a volume slider really writes. The Family Room Echo Dot feeds the Denon, so with that room alone as the target the
// slider drives the receiver's own volume_level and leaves the Echo's alone; every other target (any other room, or several
// rooms such as Everywhere) is passed through untouched. The slider is disabled, with nothing to call, while the Denon is off or
// unavailable: it is never switched on from here.
const RECEIVER_ROOM = AUDIO_ROOMS.find((r) => r.receiver).entity;
const RECEIVER_DOWN = new Set(['off', 'unavailable', 'unknown']);
export function volumeRoute(e, ids) {
  if (ids.length !== 1 || ids[0] !== RECEIVER_ROOM) return { ids, disabled: false };
  const d = e[AUDIO_DENON];
  const usable = !!d && !RECEIVER_DOWN.has(d.state) && typeof d.attrs.volume_level === 'number';
  return { ids: usable ? [AUDIO_DENON] : [], disabled: !usable };
}

// The volume stepper on a room's row in the picker. A room moves its own Echo (0 to 10), the Family Room moves the Denon in dB
// (disabled while the Denon is off or unavailable), and Everywhere and groups have no volume control at all.
// -> { ids, disabled, hidden, level } with level 0-100 or null.
export function rowVolume(e, key) {
  const can = (id) => !!e[id] && !!e[id].attrs.caps && !!e[id].attrs.caps.volume;
  const avg = (ids) => (ids.length ? Math.round((ids.reduce((n, id) => n + Number(e[id].attrs.volume_level || 0), 0) / ids.length) * 100) : null);
  const gone = { ids: [], disabled: true, hidden: true, level: null };
  const room = AUDIO_ROOMS.find((r) => r.id === key);
  if (!room || !e[room.entity]) return gone;
  if (!room.receiver && !can(room.entity)) return gone;
  const route = volumeRoute(e, [room.entity]);
  return { ids: route.ids, disabled: route.disabled || !route.ids.length, hidden: false, level: avg(route.ids) };
}

// The speakers a playback can be moved or started on: Everywhere, every live room, then any extra Alexa group the Spotify entity
// lists as a Connect device (a name with 'group' in it, or the name of a media_player that declares members). Only what exists is
// listed. [id, label, { off }]: Everywhere is off while its entity exists and is unavailable.
export function groupsOf(e) {
  const sp = e[AUDIO_SPOTIFY];
  const list = !dead(sp) && Array.isArray(sp.attrs.source_list) ? sp.attrs.source_list : [];
  const declared = new Set(Object.values(e).filter((v) => v.domain === 'media_player' && Array.isArray(v.attrs.group_members) && v.attrs.group_members.length > 1).map((v) => String(v.name || '').toLowerCase()));
  return list.filter((n) => typeof n === 'string' && n && !/echo|denon|^everywhere$/i.test(n) && (/\bgroup\b/i.test(n) || declared.has(n.toLowerCase())));
}

export function roomList(e) {
  const live = liveRooms(e);
  if (!live.length) return [];
  const evId = audioEverywhereEntity(e);
  const down = dead(e[evId]) && !!e[evId];
  return [[AUDIO_EVERYWHERE, 'Everywhere', ...(down ? [{ off: true }] : [])], ...live.map((r) => [r.id, r.short]), ...groupsOf(e).map((n) => [`group:${n}`, n])];
}

// The room that is really playing: every live Echo is Everywhere; one Echo is that room; with Spotify playing on a Connect device
// that no Echo shows yet, the device named by its source. Anything else (several rooms, nothing) marks no room.
export function activeRoom(e, dev) {
  const live = liveRooms(e);
  const on = live.filter((r) => e[r.entity].state === 'playing');
  if (on.length > 1 && on.length === live.length) return AUDIO_EVERYWHERE;
  if (on.length === 1) return on[0].id;
  if (on.length === 0 && dev && dev.id === AUDIO_SPOTIFY) {
    const src = String(dev.attrs.source || '').trim().toLowerCase();
    if (!src) return null;
    if (src === 'everywhere') return AUDIO_EVERYWHERE;
    const hit = live.find((r) => src.includes(r.short.toLowerCase()));
    if (hit) return hit.id;
    const grp = groupsOf(e).find((n) => n.toLowerCase() === src);
    return grp ? `group:${grp}` : null;
  }
  return null;
}

// A start counts as playing when the target Echo (any Echo for Everywhere) reports playing. An Echo that was already playing when
// the start began is not evidence until it has been seen not playing, so the device being moved away from never reads as the target.
export function watchStart(e, room, ms) {
  const stale = new Set(AUDIO_ROOMS.filter((r) => e[r.entity] && e[r.entity].state === 'playing').map((r) => r.entity));
  const until = Date.now() + ms;
  const many = room === AUDIO_EVERYWHERE;
  const rooms = many ? AUDIO_ROOMS : AUDIO_ROOMS.filter((r) => r.id === room);
  const ev0 = e[audioEverywhereEntity(e)];
  let everyStale = !!ev0 && ev0.state === 'playing';
  return {
    until,
    state(now) {
      let n = 0;
      for (const r of rooms) {
        const v = now[r.entity];
        if (!v || v.state !== 'playing') stale.delete(r.entity);
        else if (!stale.has(r.entity)) n++;
      }
      const ev = now[audioEverywhereEntity(now)];
      if (!ev || ev.state !== 'playing') everyStale = false;
      const ok = many ? n >= 2 || (!!ev && ev.state === 'playing' && !everyStale) : n > 0;
      return ok ? 'playing' : Date.now() >= until ? 'failed' : 'waiting';
    },
  };
}

// The one call that starts or moves playback on a room: a key the server returned, or 'current' for what is playing now.
// Play To, the room picker and Now Playing all go through here, and the server routes it (Connect transfer, or the Alexa route
// with the Denon prepared).
export function playItemOn(key, room) {
  startSession();
  return audioPostResult({ action: 'spotify_play', item: key, room });
}

const GRACE_MS = 8000;
// `live` is a playback session: it begins when audio starts playing and ends once nothing has played for GRACE_MS, so a pause
// between tracks or a short pause by hand does not start a new one. `start` is true on the one call that begins a session.
const sess = { live: false, lostAt: 0, open: false, start: false };

// -> { dev, playing, start, grace, recheck } for the current entities. `grace` is the ms left before a stopped session is over; `recheck`
// the ms until an Echo's last proof of playing runs out (0 when none), so the page looks again then.
export function observe(e, now = Date.now()) {
  recheck = Infinity;
  const dev = nowDevice(e);
  const playing = !!dev && dev.state === 'playing';
  let grace = 0;
  let start = false;
  if (playing) {
    sess.lostAt = 0;
    if (!sess.live) { sess.live = true; start = true; }
  } else if (sess.live) {
    if (!sess.lostAt) sess.lostAt = now;
    if (now - sess.lostAt >= GRACE_MS) { sess.live = false; sess.lostAt = 0; } else grace = GRACE_MS - (now - sess.lostAt);
  }
  if (sess.start) { start = true; sess.start = false; }
  return { dev, playing, start, grace, recheck: Number.isFinite(recheck) ? recheck : 0 };
}

// Something was just started from Music or the room picker: Now Playing comes up for it once nothing else is open.
export const startSession = () => { sess.start = true; };
// Open Now Playing now, for a tap that asks for it (the card in Music).
export const reopenNow = () => { sess.open = true; };
export const takeOpen = () => { const o = sess.open; sess.open = false; return o; };
