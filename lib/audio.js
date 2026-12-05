'use strict';
// Music. The only way the UI reaches the Echos' text commands: the client sends an action and a room id,
// never text. Every command string is built here from fixed templates and the allowlisted device names below.

const { createSpotify, matchSource, norm, SPOTIFY, SBIT, TRANSPORT_SPOTIFY, has: hasBit, alive: isAlive } = require('./spotify');

const EVERYWHERE = 'everywhere';

// id, entity, name (what Alexa calls the device), receiver (feeds the Denon). Must match AUDIO_ROOMS in public/js/layout.js.
const ROOMS = [
  { id: 'living_room', entity: 'media_player.family_room_echo', name: 'Living Room Echo' },
  { id: 'kitchen', entity: 'media_player.kitchen_kitchen_echo_show_10', name: 'Kitchen Echo Show 10' },
  { id: 'office', entity: 'media_player.office_show_2', name: 'Office Echo Show 8' },
  { id: 'basement', entity: 'media_player.study', name: 'Basement Echo Dot' },
  { id: 'family_room', entity: 'media_player.family_room_echo_dot', name: 'Family room Echo Dot', receiver: true },
];

// The Spotify Connect source_list name for each Echo, as the live integration lists them. Primary mapping; a normalized
// name match is only the fallback.
const CONNECT = {
  'media_player.family_room_echo_dot': 'Family room Echo Dot',
  'media_player.family_room_echo': 'Living Room Echo',
  'media_player.kitchen_kitchen_echo_show_10': 'Kitchen Echo Show 10',
  'media_player.office_show_2': 'Office Echo Show 8',
  'media_player.study': 'Basement Echo Dot',
};

// The device that issues the Everywhere text command: the first of these that is live.
const ISSUERS = ROOMS.map((r) => r.entity);

const DENON = 'media_player.denon_avr_s760h';
// The Alexa 'Everywhere' group as Home Assistant exposes it. When it exists and is unavailable the group cannot be played to.
// HA has used both media_player.everywhere and media_player.everywhere_2; the one present in state is used.
const EVERYWHERE_ENTITIES = ['media_player.everywhere', 'media_player.everywhere_2'];
const EVERYWHERE_ENTITY = EVERYWHERE_ENTITIES[0];
// An extra Alexa multi-room group: a Spotify Connect device the entity lists, addressed as group:<its exact name>.
const GROUP_RE = /^group:([\p{L}\p{N} .,'&+-]{1,60})$/u;
const DENON_SOURCE = 'CBL/SAT';
// Where Stop hands the receiver back to (the TV and consoles), named exactly as its source_list has it.
const DENON_REST = 'Game';
// v2.9.42: a pause that moves the Denon to Game also sets Movie and a default volume. The denonavr integration maps HA's 0..1
// level to dB as level*100 - 80 (async_set_volume_level). v2.9.49: that default is -40 dB (0.40), was -30 dB (0.50).
const DENON_PAUSE_MODE = 'Movie';
const DENON_PAUSE_DB = -40;
const denonLevel = (db) => Math.round((db + 80)) / 100;
// v2.9.79: the volume steppers move the receiver in 1 dB steps (levels in thousandths: a half dB is 0.005) and never above 0 dB.
const DENON_MAX_LEVEL = 0.8;
const SELECT_SOUND_MODE_BIT = 65536;
const VOLUME_SET_BIT = 4;
// How long a start waits for the receiver to report on and on CBL/SAT before playing anyway.
const RECEIVER_MS = 10000;
const REMOTE_RE = /^remote\.[a-z0-9_]+$/;
const VOLUME_ENTITIES = [...ROOMS.map((r) => r.entity), DENON];

// media_player supported_features bits.
const BIT = { pause: 1, seek: 2, prev: 16, next: 32, play: 16384, shuffle: 32768, repeat: 262144 };
const REPEATS = ['off', 'all', 'one'];
const TRANSPORT = {
  play: { service: 'media_play', need: BIT.play },
  pause: { service: 'media_pause', need: BIT.pause },
  play_pause: { service: 'media_play_pause', need: BIT.play | BIT.pause },
  next: { service: 'media_next_track', need: BIT.next },
  previous: { service: 'media_previous_track', need: BIT.prev },
};

const TEXT = { stop: 'stop', everywhere: 'play Spotify everywhere', kick: 'play Spotify' };
const playText = (room) => (room ? `play music on ${room.name}` : TEXT.everywhere);

// A title the server itself got from the catalog, made short enough to say: parentheticals and brackets dropped, an ampersand
// read as 'and', everything but letters, digits, spaces and apostrophes removed, at most 60 characters ending on a whole word.
const cleanTitle = (t) => {
  let x = String(t || '').replace(/[\u2018\u2019]/g, "'").replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (x.length > 60) { x = x.slice(0, 60); const i = x.lastIndexOf(' '); if (i >= 30) x = x.slice(0, i); }
  return x.trim();
};
const sameTitle = (a, b) => {
  const x = norm(cleanTitle(a));
  const y = norm(cleanTitle(b));
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

// A catalog item as Alexa should hear it: the cleaned title, and 'by <artist>' for a track or album (not a bare numeric owner id).
function spokenPlay(it) {
  const title = cleanTitle(it && it.title);
  if (!title) return '';
  const kind = it.kind || '';
  const sub = cleanTitle(it && it.sub);
  const by = ((kind === 'track' || kind === 'album') && sub && !/^\d{6,}$/.test(sub)) ? ` by ${sub}` : '';
  return `play ${title}${by} on Spotify`;
}
// The working phrases (live, 26 Nov 2026): 'play <item> on Spotify everywhere' starts the Everywhere group;
// 'on Everywhere' is parsed as a music provider and only the issuer starts. A room is 'on <device name>'.
function spokenTarget(it, room, groupName) {
  const base = spokenPlay(it);
  if (!base) return '';
  if (groupName && norm(groupName) !== 'everywhere') return `${base} on ${groupName}`;
  if (!room) return `${base} everywhere`;
  return `${base} on ${room.name}`;
}
function wakeCommand(room, groupName) {
  if (groupName && norm(groupName) !== 'everywhere') return `play Spotify on ${groupName}`;
  if (!room) return TEXT.everywhere;
  return `play Spotify on ${room.name}`;
}

const roomOf = (id) => (id === EVERYWHERE ? null : ROOMS.find((r) => r.id === id));
const fail = (status, error) => ({ ok: false, status, error });
const GOOD = { ok: true };
const DEAD = new Set(['unavailable', 'unknown']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const playable = (entity) => entity === SPOTIFY || ISSUERS.includes(entity);

// Checks an /api/audio body. -> a clean request, or null. Keys are exact so nothing free-form can ride along.
function parseAudio(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort().join();
  switch (body.action) {
    case 'play':
      return keys === 'action,room' && typeof body.room === 'string' && (body.room === EVERYWHERE || roomOf(body.room)) ? { action: 'play', room: body.room } : null;
    case 'stop':
      if (keys === 'action') return { action: 'stop', room: EVERYWHERE };
      return keys === 'action,room' && typeof body.room === 'string' && (body.room === EVERYWHERE || roomOf(body.room)) ? { action: 'stop', room: body.room } : null;
    case 'spotify_play':
      if (keys !== 'action,item' && keys !== 'action,item,room') return null;
      if (typeof body.item !== 'string' || !/^([0-9a-f]{12}|current)$/.test(body.item)) return null;
      if (keys === 'action,item') return body.item === 'current' ? null : { action: 'spotify_play', item: body.item, room: null };
      return typeof body.room === 'string' && (body.room === EVERYWHERE || roomOf(body.room) || GROUP_RE.test(body.room)) ? { action: 'spotify_play', item: body.item, room: body.room } : null;
    case 'volume':
      return keys === 'action,entity,level' && VOLUME_ENTITIES.includes(body.entity) && typeof body.level === 'number' && Number.isFinite(body.level) && body.level >= 0 && body.level <= 1
        ? { action: 'volume', entity: body.entity, level: Math.round((body.entity === DENON ? Math.min(body.level, DENON_MAX_LEVEL) : body.level) * 1000) / 1000 } : null;
    case 'transport': {
      if (keys !== 'action,command,entity' || typeof body.command !== 'string') return null;
      const table = body.entity === SPOTIFY ? TRANSPORT_SPOTIFY : (ISSUERS.includes(body.entity) || EVERYWHERE_ENTITIES.includes(body.entity)) ? TRANSPORT : null; // v2.9.186: the Everywhere group is a transport target
      return table && Object.prototype.hasOwnProperty.call(table, body.command) ? { action: 'transport', entity: body.entity, command: body.command } : null;
    }
    case 'seek':
      return keys === 'action,entity,position' && playable(body.entity) && typeof body.position === 'number' && Number.isFinite(body.position) && body.position >= 0 && body.position <= 86400
        ? { action: 'seek', entity: body.entity, position: Math.round(body.position) } : null;
    case 'shuffle':
      return keys === 'action,entity,shuffle' && playable(body.entity) && typeof body.shuffle === 'boolean' ? { action: 'shuffle', entity: body.entity, shuffle: body.shuffle } : null;
    case 'repeat':
      return keys === 'action,entity,repeat' && playable(body.entity) && REPEATS.includes(body.repeat) ? { action: 'repeat', entity: body.entity, repeat: body.repeat } : null;
    default: return null;
  }
}

// WINDOW_MS: how long a start may take before the app gives up on it. KICK_RETRY_MS: when the target Echo has still not reported
// playing, the Alexa text command is sent once more (never again).
const WINDOW_MS = 30000;
const KICK_RETRY_MS = 6000;
// How long a Connect start waits for the target to report playing before it sends media_play once, and again after that.
const VERIFY_MS = 4000;
// How long a start through the Web API (device listed, play accepted) or through an Alexa text command waits for the target to
// report playing before it fails. Short on purpose: a start that cannot happen must say so, not hang for the whole window.
const WEB_VERIFY_MS = 8000;
// After an Alexa text command, how long the device list and Echo states are watched. A spoken start on a single
// Echo took about 11s live; 8s was not enough.
const DEVICE_WAIT_MS = 15000;
const SOURCE_WAIT_MS = 5000;
// While a start waits on Home Assistant's Spotify entity, how often it is asked to refresh itself and re-read over REST.
const REFRESH_MS = 1500;
const IDENTITY_MS = 6000;
const TEXT_VERIFY_MS = 12000;

// harmony: { entity, activity } from HARMONY_REMOTE_ENTITY and HARMONY_AUDIO_ACTIVITY, or null for the direct path.
function createAudio({ ha, log = console, nowContext = null, onContext = null, issuers = ISSUERS, retries = 10, retryMs = 300, windowMs = WINDOW_MS, kickRetryMs = KICK_RETRY_MS, verifyMs = VERIFY_MS, webVerifyMs = WEB_VERIFY_MS, textVerifyMs = TEXT_VERIFY_MS, deviceWaitMs = DEVICE_WAIT_MS, refreshMs = REFRESH_MS, sourceWaitMs = SOURCE_WAIT_MS, identityMs = IDENTITY_MS, receiverMs = RECEIVER_MS, webPlayer = null, harmony = null, now = Date.now } = {}) {
  const order = issuers.filter((e) => ISSUERS.includes(e));
  const hm = harmony && REMOTE_RE.test(String(harmony.entity || '')) && typeof harmony.activity === 'string' && harmony.activity.trim() ? { entity: harmony.entity, activity: harmony.activity.trim().slice(0, 80) } : null;
  let session = { target: null, via: null };
  const spotify = createSpotify({ ha, log });
  if (typeof ha.on === 'function') ha.on('state', (ev) => { if (xfer && !xfer.done && ev && xfer.entities.has(ev.entity_id)) check(); });
  let chain = Promise.resolve();
  const inflight = new Map();

  const stateOf = (id) => ha.states.get(id);
  const everywhereId = () => EVERYWHERE_ENTITIES.find((id) => stateOf(id)) || EVERYWHERE_ENTITY;
  const live = (id) => { const s = stateOf(id); return !!s && !DEAD.has(s.state); };
  const issuer = () => order.find(live) || null;
  const svc = (domain, service, data) => ha.callService(domain, service, data);

  // The HA device id behind an entity, from the entity registry the server already holds, else asked over the websocket.
  async function deviceId(entity) {
    const reg = ((ha.registries && ha.registries.entities) || []).find((e) => e.entity_id === entity);
    if (reg && reg.device_id) return reg.device_id;
    try {
      const r = await ha.command({ type: 'config/entity_registry/get', entity_id: entity });
      return (r && r.device_id) || null;
    } catch { return null; }
  }

  async function text(entity, command) {
    const id = await deviceId(entity);
    if (!id) throw Object.assign(new Error('no device'), { status: 502 });
    await svc('alexa_devices', 'send_text_command', { device_id: id, text_command: command });
  }

  async function until(pred, tries, id = DENON) {
    for (let i = 0; i < tries; i++) {
      if (pred(stateOf(id))) return true;
      await sleep(retryMs);
    }
    return pred(stateOf(id));
  }

  const scrub = (x) => (ha.redact ? ha.redact(String(x)) : String(x));
  const failed = (what, e) => log.warn(`[audio] ${what}: ${scrub(e.message)}`);
  // One line per action. Entity ids, call names and millisecond counts only: no tokens, device ids or text commands.
  const line = (msg) => (log.info || log.log || (() => {})).call(log, `[audio] ${scrub(msg)}`);

  // A start (Play, or a playlist or recent on a room) opens a transfer window that closes when its target Echo reports playing,
  // or after windowMs. While it is open nothing may pause: Spotify (and the Echo) can report playing before the target Echo
  // does, so that state is stale and a pause sent now would stop the transfer that is under way.
  let xfer = null;
  // What makes a start 'playing': one of its target Echos reports playing, or the Spotify entity reports playing on that Echo's
  // Connect device in a state that came in after the start began. Spotify's state from before the start (a previous session left
  // playing, or paused on another device) is never evidence, and neither is the Spotify entity playing on some other device.
  // An Echo that was already playing when the start began is not evidence until it has been seen not playing: the device being
  // moved away from must not read as the target.
  // Everywhere (no single room) needs more than one Echo newly playing, or the Everywhere entity itself newly playing: the Echo
  // that was asked (the issuer) starting alone is not Everywhere.
  const freshPlaying = (w) => [...w.entities].filter((e) => {
    if ((stateOf(e) || {}).state !== 'playing') { w.stale.delete(e); return false; }
    return !w.stale.has(e);
  });
  function everywherePlaying(w) {
    const s = stateOf(everywhereId());
    if (!s || s.state !== 'playing') { w.everyStale = false; return false; }
    return !w.everyStale;
  }
  const echoPlaying = (w) => (w.multi ? everywherePlaying(w) || freshPlaying(w).length >= 2 : freshPlaying(w).length > 0);
  function connectPlaying(w) {
    const st = spotify.state();
    return !!w.connect && isAlive(st) && st !== w.base && st.state === 'playing' && st.attributes.source === w.connect;
  }
  const playingHow = (w) => (echoPlaying(w) ? 'echo' : connectPlaying(w) ? 'spotify' : null);
  const playingIn = (w) => !!playingHow(w);
  function settle(w, how) {
    if (w.done) return;
    w.done = true;
    clearTimeout(w.expire); clearTimeout(w.retryTimer);
    line(`${w.action} room=${w.room} target=${w.target || 'none'} ${how === 'playing' ? `playing_ms=${now() - w.t0}${w.via === 'spotify' ? ` via=spotify calls=${w.calls.join('+')}` : ''}${w.receiver && !w.receiverLogged ? w.receiver : ''}` : how === 'timeout' ? `timeout after ${now() - w.t0}ms` : how}`);
  }
  function check() {
    const w = xfer;
    if (!w || w.done) return null;
    const how = playingHow(w);
    if (how) { w.via = how; settle(w, 'playing'); }
    else if (now() - w.t0 >= windowMs) settle(w, 'timeout');
    return w.done ? null : w;
  }
  const transferActive = () => !!check();
  function openWindow(action, room, target) {
    if (xfer && !xfer.done) settle(xfer, 'superseded');
    const entities = new Set(room ? [room.entity] : ROOMS.map((r) => r.entity));
    const w = { action, room: room ? room.id : EVERYWHERE, target, entities, t0: now(), calls: [], done: false, retried: false, base: spotify.state(), connect: null, via: null, multi: !room, everyStale: (stateOf(everywhereId()) || {}).state === 'playing', stale: new Set([...entities].filter((e) => (stateOf(e) || {}).state === 'playing')) };
    w.expire = setTimeout(check, windowMs + 50);
    if (w.expire.unref) w.expire.unref();
    xfer = w;
    return w;
  }
  const call = async (w, label, fn) => { w.calls.push(label); return fn(); };
  const step = (w, name, t, extra = '') => line(`${w.action} room=${w.room} target=${w.target || 'none'} step=${name} ms=${now() - t} at_ms=${now() - w.t0}${extra}`);
  // Waits up to ms for the start to show as playing (see playingHow). -> 'echo', 'spotify' or null.
  async function verify(w, name, ms) {
    const t = now();
    for (;;) {
      const how = playingHow(w);
      if (how) { step(w, name, t, ` result=playing via=${how}`); return how; }
      if (now() - t >= ms) { const st = spotify.state(); step(w, name, t, ` result=not_playing spotify=${st ? st.state : 'none'} source=${st && st.attributes.source ? 'set' : 'none'}`); return null; }
      await sleep(Math.max(1, Math.min(retryMs, ms - (now() - t))));
    }
  }
  const ackLine = (w, extra = '') => { w.receiverLogged = true; line(`${w.action} room=${w.room} target=${w.target || 'none'} calls=${w.calls.join('+')}${w.receiver || ''} ack_ms=${now() - w.t0} playing_ms=pending${extra}`); };
  // The Alexa text command that wakes a single Echo, in parallel with the transfer. Best effort: its failure never fails the start.
  function kick(w, room, command) {
    if (!room || !w.target) return Promise.resolve();
    return call(w, 'text', () => text(w.target, command)).catch((e) => failed('kick failed', e));
  }
  // Once, kickRetryMs after the start: if the target Echo is still not playing, send the same command again.
  function retryOnce(w, room, command) {
    if (!room || !w.target) return;
    w.retryTimer = setTimeout(() => {
      if (xfer !== w || w.done || w.retried || playingIn(w)) return;
      w.retried = true;
      line(`${w.action} room=${w.room} target=${w.target} retry=text after ${now() - w.t0}ms`);
      text(w.target, command).catch((e) => failed('retry failed', e));
    }, kickRetryMs);
    if (w.retryTimer.unref) w.retryTimer.unref();
  }

  // The Spotify Connect device that stands for a room, or null when Spotify is not active or has no such device.
  // Everywhere maps only to a source named Everywhere; an Echo maps by the explicit CONNECT name, then by a normalized match.
  function connectFor(room) {
    const st = spotify.state();
    if (!isAlive(st)) return null;
    const list = st.attributes.source_list;
    if (!Array.isArray(list)) return null;
    if (!room) return list.find((x) => typeof x === 'string' && norm(x) === 'everywhere') || null;
    if (list.includes(CONNECT[room.entity])) return CONNECT[room.entity];
    return matchSource(list, [room.name, (stateOf(room.entity) || { attributes: {} }).attributes.friendly_name]);
  }

  async function transfer(source) {
    const st = spotify.state();
    if (!isAlive(st) || !Array.isArray(st.attributes.source_list) || !st.attributes.source_list.includes(source)) throw Object.assign(new Error('source not offered'), { status: 409 });
    await svc('media_player', 'select_source', { entity_id: SPOTIFY, source });
  }

  // Before playback on the Family Room Echo Dot or Everywhere: the receiver on and on CBL/SAT (exactly), waiting for HA to report
  // both for up to receiverMs. It never fails the start: whatever happens here, playback goes ahead. Nothing in this file turns
  // the receiver off, and it is never put back on a previous source.
  async function prepareReceiver(w) {
    const t0 = now();
    const path = hm ? 'harmony' : 'direct';
    let result = 'ready';
    // One deadline for the whole preparation; a source other than CBL/SAT (Game, for one) is never ready.
    const deadline = t0 + receiverMs;
    let spins = Math.max(1, Math.ceil(receiverMs / Math.max(1, retryMs))) * 3;
    const poll = async (pred) => {
      while (now() < deadline && spins-- > 0) { if (pred(stateOf(DENON))) return true; await sleep(retryMs); }
      return pred(stateOf(DENON));
    };
    const isOn = (s) => !!s && s.state !== 'off' && !DEAD.has(s.state);
    const ready = (s) => isOn(s) && s.attributes.source === DENON_SOURCE;
    try {
      let harmonyFailed = false;
      let skipped = false;
      if (hm) {
        const rs = stateOf(hm.entity);
        if (rs && rs.attributes && rs.attributes.current_activity === hm.activity) { skipped = true; result = 'activity-already-on'; }
        else {
          try { await call(w, 'harmony', () => svc('remote', 'turn_on', { entity_id: hm.entity, activity: hm.activity })); } catch (e) { harmonyFailed = true; failed('harmony turn_on failed', e); }
        }
      }
      const dn0 = stateOf(DENON);
      if (!dn0 || DEAD.has(dn0.state)) result = 'receiver-unavailable';
      else if (ready(dn0)) result = skipped ? result : 'already-ready';
      else {
        if (dn0.state === 'off' && (!hm || harmonyFailed || skipped)) await call(w, 'receiver_on', () => svc('media_player', 'turn_on', { entity_id: DENON }));
        let ok = await poll(isOn);
        if (ok) {
          await poll((s) => typeof (s && s.attributes.source) === 'string' && s.attributes.source !== '' || !isOn(s));
          const cur = stateOf(DENON);
          const list = cur && cur.attributes.source_list;
          if (isOn(cur) && cur.attributes.source !== DENON_SOURCE) {
            if (Array.isArray(list) && list.includes(DENON_SOURCE)) await call(w, 'receiver_source', () => svc('media_player', 'select_source', { entity_id: DENON, source: DENON_SOURCE }));
            else result = 'no-cbl-sat-input';
          }
          if (result !== 'no-cbl-sat-input') ok = await poll(ready);
        }
        if (result !== 'no-cbl-sat-input') result = ok ? 'ready' : 'timeout';
      }
    } catch (e) {
      result = 'error';
      failed('receiver prep failed', e);
    }
    const fin = stateOf(DENON);
    w.receiver = ` receiver=${path} receiver_result=${result} receiver_ms=${now() - t0} receiver_input=${fin && typeof fin.attributes.source === 'string' ? cleanTitle(fin.attributes.source).replace(/ /g, '_') || 'none' : 'none'}`;
  }

  // After a start has played: if the Denon has since moved off CBL/SAT, put it back once.
  async function holdReceiver(w) {
    if (!w.receiver) return;
    const s = stateOf(DENON);
    if (!s || DEAD.has(s.state) || s.state === 'off' || s.attributes.source === DENON_SOURCE) return;
    const list = s.attributes.source_list;
    if (!Array.isArray(list) || !list.includes(DENON_SOURCE)) return;
    try { await call(w, 'receiver_reselect', () => svc('media_player', 'select_source', { entity_id: DENON, source: DENON_SOURCE })); line(`${w.action} room=${w.room} receiver_recheck=reselected`); } catch (e) { failed('receiver reselect failed', e); }
  }

  async function play(roomId) {
    const room = roomOf(roomId);
    if (roomId !== EVERYWHERE && !room) return fail(400, 'Invalid request');
    if (roomId === EVERYWHERE && everywhereDown()) return fail(409, 'Unavailable');
    const source = connectFor(room);
    const target = room ? (live(room.entity) ? room.entity : null) : issuer();
    if (!target && !source) return fail(409, 'Unavailable');
    const w = openWindow('play', room, target);
    if (!room || room.receiver) await prepareReceiver(w);
    if (source) {
      try {
        await Promise.all([call(w, 'select_source', () => transfer(source)), kick(w, room, TEXT.kick)]);
        await until((s) => !!s && s.state !== 'idle', Math.min(retries, 3), SPOTIFY);
        const cur = spotify.state();
        if (cur && cur.state !== 'playing' && hasBit(cur, SBIT.play)) await call(w, 'media_play', () => svc('media_player', 'media_play', { entity_id: SPOTIFY }));
      } catch (e) {
        failed('spotify play failed', e);
        settle(w, 'failed');
        return fail(e.status === 409 ? 409 : e.status === 503 ? 503 : 502, e.status === 409 ? 'Unavailable' : 'Home Assistant request failed');
      }
      retryOnce(w, room, TEXT.kick);
    } else {
      try { await call(w, 'text', () => text(target, playText(room))); } catch (e) {
        failed('play failed', e);
        settle(w, 'failed');
        return fail(e.status === 503 ? 503 : 502, 'Home Assistant request failed');
      }
      retryOnce(w, room, playText(room));
    }
    session = { target, via: source ? 'spotify' : null, fed: !!w.receiver };
    ackLine(w);
    check();
    return GOOD;
  }

  async function stop(roomId) {
    if (transferActive()) { line('stop blocked: a start is in progress'); return fail(409, 'Starting'); }
    const t0 = now(); const calls = [];
    const was = session.target; const fed = session.fed;
    const room = roomOf(roomId);
    const sp = spotify.state();
    const spPlaying = isAlive(sp) && sp.state === 'playing' && hasBit(sp, SBIT.pause);
    const viaSpotify = session.via === 'spotify' || (!session.target && spPlaying);
    let done = false;
    if (viaSpotify) {
      // v2.9.165: only a live Spotify entity that is not playing means "already stopped"; a dead or missing one says nothing, so the
      // room's Echo is told to stop below.
      if (!spPlaying) done = isAlive(sp);
      else {
        try { calls.push('media_pause'); await svc('media_player', 'media_pause', { entity_id: SPOTIFY }); done = true; } catch (e) { failed('spotify pause failed', e); }
      }
    }
    if (!done) {
      const started = session.target && live(session.target) ? session.target : null;
      const target = started || (room ? (live(room.entity) ? room.entity : null) : null) || issuer();
      if (!target) return fail(409, 'Unavailable');
      try {
        try { calls.push('text'); await text(target, TEXT.stop); } catch (e) {
          calls.push('media_stop');
          await svc('media_player', 'media_stop', { entity_id: target });
          failed('stop by media_stop after', e);
        }
      } catch (e) {
        failed('stop failed', e);
        return fail(502, 'Home Assistant request failed');
      }
    }
    session = { target: null, via: null };
    // The receiver back to Game, but only after music that fed it (the Family Room or Everywhere, not another room alone), and
    // only while it is on and still on CBL/SAT, so it never fights the TV.
    // fed: the start this server made prepared the receiver; with no start known, a named room other than the receiver is skipped.
    const other = fed === false || (fed === undefined && room && !room.receiver);
    const rest = other ? 'other_room' : await restReceiver(calls);
    line(`stop room=${roomId} target=${was || (viaSpotify ? SPOTIFY : 'none')} calls=${calls.join('+') || 'none'} receiver=${rest} ack_ms=${now() - t0}`);
    return GOOD;
  }

  async function restReceiver(calls, { pause = false } = {}) {
    const s = stateOf(DENON);
    if (!s || DEAD.has(s.state) || s.state === 'off') return 'off';
    if (s.attributes.source !== DENON_SOURCE) return 'not_cbl';
    const list = Array.isArray(s.attributes.source_list) ? s.attributes.source_list : [];
    const name = list.includes(DENON_REST) ? DENON_REST : list.find((x) => typeof x === 'string' && x.trim().toLowerCase() === DENON_REST.toLowerCase());
    if (!name) return 'no_game';
    try { calls.push('receiver_game'); await svc('media_player', 'select_source', { entity_id: DENON, source: name }); } catch (e) { failed('receiver to Game failed', e); return 'failed'; }
    if (pause) await pauseScene(s.attributes, calls);
    return 'game';
  }

  // Only after a pause actually moved the Denon to Game: Movie sound mode (its exact name in sound_mode_list) and -40 dB.
  async function pauseScene(a, calls) {
    const f = Number(a.supported_features) || 0;
    const modes = Array.isArray(a.sound_mode_list) ? a.sound_mode_list : [];
    const mode = modes.find((x) => typeof x === 'string' && x.trim().toLowerCase() === DENON_PAUSE_MODE.toLowerCase());
    if (mode && (f & SELECT_SOUND_MODE_BIT)) {
      try { calls.push('receiver_movie'); await svc('media_player', 'select_sound_mode', { entity_id: DENON, sound_mode: mode }); } catch (e) { failed('receiver sound mode failed', e); }
    }
    if (f & VOLUME_SET_BIT) {
      try { calls.push('receiver_volume'); await svc('media_player', 'volume_set', { entity_id: DENON, volume_level: denonLevel(DENON_PAUSE_DB) }); } catch (e) { failed('receiver volume failed', e); }
    }
  }

  async function volume(entity, level) {
    try { await svc('media_player', 'volume_set', { entity_id: entity, volume_level: level }); } catch { return fail(502, 'Home Assistant request failed'); }
    return GOOD;
  }

  // Previous is always offered: past the first few seconds, or where there is no previous track, it restarts the song.
  async function previous(entity) {
    const s = stateOf(entity);
    if (!s || DEAD.has(s.state)) return fail(409, 'Unavailable');
    const a = s.attributes || {};
    const f = Number(a.supported_features);
    const at = Date.parse(a.media_position_updated_at || '');
    const pos = (Number(a.media_position) || 0) + (s.state === 'playing' && Number.isFinite(at) ? Math.max(0, (now() - at) / 1000) : 0);
    const canSeek = !!(f & BIT.seek);
    const restart = async () => { try { await svc('media_player', 'media_seek', { entity_id: entity, seek_position: 0 }); } catch { return fail(502, 'Home Assistant request failed'); } line(`transport target=${entity} calls=media_seek restart`); return GOOD; };
    if (canSeek && (pos > 3 || !(f & BIT.prev))) return restart();
    if (!(f & BIT.prev)) return fail(409, 'Not supported');
    try { await svc('media_player', 'media_previous_track', { entity_id: entity }); } catch { return canSeek ? restart() : fail(502, 'Home Assistant request failed'); }
    line(`transport target=${entity} calls=media_previous_track`);
    return GOOD;
  }

  // Whether music on this entity comes out of the Denon: the Family Room Echo Dot, Everywhere, or Spotify on either of them.
  function feedsReceiver(entity) {
    const fed = ROOMS.filter((r) => r.receiver);
    if (EVERYWHERE_ENTITIES.includes(entity) || fed.some((r) => r.entity === entity)) return true;
    if (entity !== SPOTIFY) return false;
    const st = spotify.state();
    const src = st && st.attributes && st.attributes.source;
    if (typeof src === 'string' && src.trim()) {
      if (norm(src) === 'everywhere') return true;
      return fed.some((r) => src === CONNECT[r.entity] || !!matchSource([src], [r.name, (stateOf(r.entity) || { attributes: {} }).attributes.friendly_name]));
    }
    return !!session.fed;
  }
  // Every resume or play into the Denon puts it on and on CBL/SAT first, not only a fresh start from the popup.
  async function readyReceiverFor(entity, action) {
    if (!feedsReceiver(entity)) return false;
    const w = { action, room: 'receiver', target: entity, calls: [], t0: now(), done: true };
    await prepareReceiver(w);
    line(`${action} target=${entity} calls=${w.calls.join('+') || 'none'}${w.receiver || ''}`);
    return true;
  }

  // v2.9.39: a pause of music that comes out of the Denon (Family Room or Everywhere) hands the receiver back to Game, the same
  // rule as Stop: only while it is on and still on CBL/SAT, and only by the exact name in its source_list.
  async function restAfterPause(entity) {
    if (!feedsReceiver(entity)) return 'other_room';
    const calls = [];
    const rest = await restReceiver(calls, { pause: true });
    line(`pause target=${entity} calls=${calls.join('+') || 'none'} receiver=${rest}`);
    return rest;
  }

  async function transport(entity, command) {
    if (command === 'previous') return previous(entity);
    const t = (entity === SPOTIFY ? TRANSPORT_SPOTIFY : TRANSPORT)[command];
    const s = stateOf(entity);
    if (!s || DEAD.has(s.state)) return fail(409, 'Unavailable');
    if (!(Number(s.attributes.supported_features) & t.need)) return fail(409, 'Not supported');
    if ((t.service === 'media_pause' || t.service === 'media_play_pause') && transferActive()) { line(`transport ${command} target=${entity} blocked: a start is in progress`); return fail(409, 'Starting'); }
    if (t.service === 'media_play' || (t.service === 'media_play_pause' && s.state !== 'playing')) await readyReceiverFor(entity, 'resume');
    const pausing = t.service === 'media_pause' || (t.service === 'media_play_pause' && s.state === 'playing');
    const t0 = now();
    try { await svc('media_player', t.service, { entity_id: entity }); } catch { return fail(502, 'Home Assistant request failed'); }
    line(`transport target=${entity} calls=${t.service} ack_ms=${now() - t0}`);
    if (pausing) await restAfterPause(entity);
    return GOOD;
  }

  // Seek, shuffle and repeat go to the one entity the Now Playing view follows, only when it advertises the feature.
  async function setting(entity, need, service, data) {
    const s = stateOf(entity);
    if (!s || DEAD.has(s.state)) return fail(409, 'Unavailable');
    if (!(Number(s.attributes.supported_features) & need)) return fail(409, 'Not supported');
    try { await svc('media_player', service, { entity_id: entity, ...data }); } catch { return fail(502, 'Home Assistant request failed'); }
    return GOOD;
  }
  const seek = (entity, position) => setting(entity, BIT.seek, 'media_seek', { seek_position: position });
  const shuffle = (entity, on) => setting(entity, BIT.shuffle, 'shuffle_set', { shuffle: on });
  const repeat = (entity, mode) => setting(entity, BIT.repeat, 'repeat_set', { repeat: mode });

  // A track from inside an album or playlist also carries that context and its own position, for integrations that can start a
  // context at a track; the track itself is what plays otherwise.
  const playData = (it) => ({ entity_id: SPOTIFY, media_content_id: it.id, media_content_type: it.type, ...(it.context ? { extra: { context_uri: it.context, offset: { uri: it.id } } } : {}) });

  // A playlist or recent item from the last browse. The ids come from the tracked result, never from the client.
  const groupSource = (name) => {
    const st = spotify.state();
    if (!isAlive(st) || !Array.isArray(st.attributes.source_list)) return null;
    return st.attributes.source_list.includes(name) ? name : null;
  };
  const everywhereDown = () => { const s = stateOf(everywhereId()); return !!s && DEAD.has(s.state); };

  // The device being moved away from stops first: Spotify is paused and any Echo that is playing is told to stop.
  async function pauseOld(w) {
    const sp = spotify.state();
    const jobs = [];
    if (isAlive(sp) && sp.state === 'playing' && hasBit(sp, SBIT.pause)) jobs.push(call(w, 'pause_old', () => svc('media_player', 'media_pause', { entity_id: SPOTIFY })));
    for (const r of ROOMS) if ((stateOf(r.entity) || {}).state === 'playing') jobs.push(call(w, 'stop_old', () => text(r.entity, TEXT.stop)));
    const done = await Promise.allSettled(jobs);
    for (const d of done) if (d.status === 'rejected') failed('stopping the old device failed', d.reason);
  }

  // An item from the popup (a key this server returned), or 'current': what is playing now, named by its playlist, album or track.
  async function itemFor(key) {
    if (key !== 'current') return spotify.item(key);
    let title = '';
    try { const c = nowContext ? await nowContext() : null; title = c && c.title; } catch { /* the entity's title is used */ }
    const st = spotify.state();
    if (!title && isAlive(st) && typeof st.attributes.media_title === 'string') title = st.attributes.media_title;
    return title ? { current: true, title, kind: 'track' } : null;
  }

  // The Web API Connect path. A room's device is looked up by name in GET /me/player/devices; playback then starts on it with one
  // PUT (an album or playlist as a context, a track from inside one at its offset, else the track or episode itself).
  const webCooling = () => !!webPlayer && typeof webPlayer.coolingDown === 'function' && webPlayer.coolingDown();
  // v2.9.166: a cooldown (a 429) means the Web API cannot list devices or transfer, so it is not ready to follow up a wake.
  const webReady = () => !!webPlayer && typeof webPlayer.playerReady === 'function' && webPlayer.playerReady() && !webCooling();
  // Home Assistant's Spotify entity can start the exact item after a wake only while it is actually there (not missing,
  // unavailable or unknown). An idle entity may still grow a Connect session once Alexa starts Spotify.
  const haCanTransfer = () => isAlive(spotify.state());
  const nameList = (list) => list.map((d) => cleanTitle(d.name).replace(/ /g, '_')).join(',') || 'none';
  function pickDevice(list, room, groupName) {
    const names = list.map((d) => d.name);
    let name = null;
    if (groupName) name = names.includes(groupName) ? groupName : null;
    else if (!room) name = names.find((n) => norm(n) === 'everywhere') || null;
    else if (names.includes(CONNECT[room.entity])) name = CONNECT[room.entity];
    else name = matchSource(names, [room.name, (stateOf(room.entity) || { attributes: {} }).attributes.friendly_name]);
    return name ? list.find((d) => d.name === name) : null;
  }
  async function webDevice(w, room, groupName, label = 'web_devices') {
    const t = now();
    let list;
    try { list = await webPlayer.devices(); } catch (e) {
      const status = (e && e.status) || 0;
      if (status === 429) w.webError = 429;
      step(w, label, t, ` result=error status=${status}`);
      return null;
    }
    const dev = pickDevice(list, room, groupName);
    step(w, label, t, ` listed=${list.length} found=${dev ? 'yes' : 'no'} names=${nameList(list)}`);
    return dev || null;
  }
  const webWhat = (it) => {
    if (it.kind === 'track' || String(it.type).endsWith('://episode')) return it.context ? { contextUri: it.context, offsetUri: it.id } : { uris: [it.id] };
    return { contextUri: it.id };
  };
  // -> true when Spotify accepted the start. A device that is listed but not active is transferred to first, once.
  async function webStart(w, it, dev) {
    w.connect = dev.name;
    const go = () => (it.current ? webPlayer.transfer(dev.id, true) : webPlayer.play(dev.id, webWhat(it)));
    let t = now();
    try {
      await call(w, 'web_play', go);
      step(w, 'web_play', t, ' status=ok');
      return true;
    } catch (e) {
      const status = (e && e.status) || 0;
      if (status === 429) w.webError = 429;
      step(w, 'web_play', t, ` status=${status}`);
      if (!e || e.status !== 404) return false;
    }
    t = now();
    try {
      await call(w, 'web_transfer', () => webPlayer.transfer(dev.id, false));
      await sleep(Math.max(1, retryMs));
      await call(w, 'web_play', go);
      step(w, 'web_play_after_transfer', t, ' status=ok');
      return true;
    } catch (e) {
      const status = (e && e.status) || 0;
      if (status === 429) w.webError = 429;
      step(w, 'web_play_after_transfer', t, ` status=${status}`);
      return false;
    }
  }

  // Is what plays the item that was asked for? 'match', 'wrong' (something else is playing), 'none' (readable, but nothing that can be
  // identified plays yet) or 'unknown' (nothing can be read at all). The Web API's currently-playing answers first (the song's uri or
  // title; for an album or playlist its context); with nothing playing there, the room Echo's own media_title answers for a song.
  async function identity(it, room) {
    if (!it || it.current || typeof it.id !== 'string') return 'unknown';
    const song = it.kind === 'track' || String(it.type).endsWith('://episode');
    const readable = webReady() && typeof webPlayer.current === 'function';
    let cur = null;
    if (readable) { try { cur = await webPlayer.current(); } catch { cur = null; } }
    if (cur && cur.playing && cur.uri) {
      if (song) return cur.uri === it.id || sameTitle(cur.title, it.title) ? 'match' : 'wrong';
      if (cur.context) return cur.context === it.id ? 'match' : 'wrong';
      if (it.kind === 'album' && cur.albumUri) return cur.albumUri === it.id ? 'match' : 'wrong';
      return 'none';
    }
    const sp = spotify.state();
    const sa = isAlive(sp) && sp.state === 'playing' ? sp.attributes : null;
    if (sa) {
      const mid = typeof sa.media_content_id === 'string' ? sa.media_content_id : '';
      if (mid && (mid === it.id || (it.context && mid === it.context))) return 'match';
      if (song && typeof sa.media_title === 'string' && sa.media_title.trim()) return sameTitle(sa.media_title, it.title) ? 'match' : 'wrong';
    }
    const e = room ? stateOf(room.entity) : null;
    const title = e && e.attributes && typeof e.attributes.media_title === 'string' ? e.attributes.media_title : '';
    if (song && title) return sameTitle(title, it.title) ? 'match' : 'wrong';
    return cur ? 'none' : 'unknown';
  }
  // A start counts only when currently-playing says it is the requested item, waiting up to identityMs for that to show. Only when
  // nothing can be read at all (no scope, no Web API) is the start accepted unconfirmed.
  async function confirm(w, it, room) {
    const t = now();
    let r = await identity(it, room);
    while ((r === 'wrong' || r === 'none') && now() - t < identityMs) { await sleep(Math.max(1, retryMs)); r = await identity(it, room); }
    if (it && !it.current) step(w, 'identity', t, ` result=${r}`);
    return r === 'match' || r === 'unknown';
  }

  // An Alexa text command on one Echo. The words are built here from a fixed template plus a cleaned catalog title and an allowlisted device name.
  const wakeEcho = (w, who, command = TEXT.kick) => (who ? call(w, 'text', () => text(who, command)) : Promise.resolve());
  // Music that really is the requested item is never stopped: before a start is failed, the Spotify entity (on that Echo's Connect
  // device) or the Echo itself must not be playing the item.
  const playingNow = (w) => {
    const st = spotify.state();
    if (w.connect && isAlive(st) && st.state === 'playing' && st.attributes.source === w.connect) return true;
    return [...w.entities].some((e) => (stateOf(e) || {}).state === 'playing');
  };
  // A start that did not end on the requested item: the room's Echo is told to stop, then the start has failed.
  async function failStop(w, who, why, it = null, room = null) {
    if (it && !it.current && playingNow(w) && (await identity(it, room)) === 'match') {
      line(`${w.action} room=${w.room} rescued=yes why=${cleanTitle(why).replace(/ /g, '_')}`);
      w.via = w.via || 'spotify';
      settle(w, 'playing');
      return { ok: true, playing: true };
    }
    settle(w, `failed: ${why} after ${now() - w.t0}ms`);
    if (who) { try { await call(w, 'stop_failed', () => text(who, TEXT.stop)); line(`${w.action} room=${w.room} stopped=yes`); } catch (e) { failed('stop after a failed start failed', e); } }
    return fail(502, 'Not playing');
  }
  // The Spotify entity's own source list names the Echo: select it by the CONNECT name (also when the entity is idle). Best effort.
  async function selectName(w, name) {
    if (!name) return;
    const t = now();
    try { await call(w, 'select_source', () => svc('media_player', 'select_source', { entity_id: SPOTIFY, source: name })); step(w, 'select_source', t, ' status=ok'); } catch (e) { step(w, 'select_source', t, ` status=${(e && e.status) || 0}`); }
  }
  // The device list watched about every retryMs for up to `wait` ms until the room's device appears. One summary line.
  async function pollDevice(w, room, groupName, wait) {
    const t = now();
    let list = [];
    let dev = null;
    let polls = 0;
    for (;;) {
      polls += 1;
      try { list = await webPlayer.devices(); dev = pickDevice(list, room, groupName); } catch { list = []; dev = null; }
      if (dev || now() - t >= wait) break;
      await sleep(Math.max(1, Math.min(retryMs, wait - (now() - t))));
    }
    step(w, 'web_devices_after_wake', t, ` polls=${polls} listed=${list.length} found=${dev ? 'yes' : 'no'} names=${nameList(list)}`);
    return dev;
  }
  const deviceName = (room, groupName) => {
    if (groupName) return groupName;
    if (!room) return 'Everywhere';
    const st = spotify.state();
    const list = isAlive(st) && Array.isArray(st.attributes.source_list) ? st.attributes.source_list : [];
    return list.includes(CONNECT[room.entity]) || !list.length ? CONNECT[room.entity] : matchSource(list, [room.name, (stateOf(room.entity) || { attributes: {} }).attributes.friendly_name]) || CONNECT[room.entity];
  };

  async function spotifyPlay(key, roomId) {
    const r = await spotifyStart(key, roomId);
    if (r && r.ok && key !== 'current' && onContext) {
      const it = spotify.item(key);
      const album = it && (it.kind === 'album' || it.kind === 'playlist') ? it.id : '';
      onContext(album || (it && it.kind === 'track' && it.context) || '');
    }
    return r;
  }

  // Home Assistant's Spotify integration polls Spotify only now and then, so what is tracked from the websocket can be old (the
  // Echo missing from source_list, features not yet set). Ask it to update, then read the entity over REST; the answer is kept as
  // the tracked state. Best effort, and never logged beyond the outcome.
  async function freshSpotify() {
    let via = '';
    // v2.9.165: a dead or missing entity is not asked to update: that only makes Home Assistant poll Spotify again (the 429s).
    if (!isAlive(spotify.state())) return 'skipped';
    try { await svc('homeassistant', 'update_entity', { entity_id: SPOTIFY }); via += 'update'; } catch { via += 'no_update'; }
    if (typeof ha.refreshState === 'function') {
      try { via += (await ha.refreshState(SPOTIFY)) ? '+rest' : '+rest_missing'; } catch { via += '+rest_failed'; }
    }
    return via;
  }
  // One log line: the Spotify entity's state, feature bits, source_list length, current source and the chosen source. No ids or secrets.
  function showSpotify(w, name, chosen, via = '') {
    const st = spotify.state();
    const a = st ? st.attributes : {};
    const f = Number(a.supported_features) || 0;
    const list = Array.isArray(a.source_list) ? a.source_list.length : 'none';
    const nm = (x) => (typeof x === 'string' && x.trim() ? cleanTitle(x).replace(/ /g, '_') : 'none');
    line(`${w.action} room=${w.room} target=${w.target || 'none'} step=${name} spotify=${st ? st.state : 'missing'} features=${f} select=${f & SBIT.select ? 'yes' : 'no'} play_media=${f & SBIT.playMedia ? 'yes' : 'no'} list=${list} source=${nm(a.source)} chosen=${nm(chosen)}${via}`);
  }

  async function spotifyStart(key, roomId) {
    const it = await itemFor(key);
    if (!it) return fail(key === 'current' ? 409 : 400, key === 'current' ? 'Unavailable' : 'Invalid request');
    const st = spotify.state();
    // v2.9.165: Home Assistant's Spotify entity is optional. A room start goes through SmartHome's own Web API (devices, transfer, play)
    // and the room's Echo, so an entity that is unavailable, unknown or not there at all (the integration disabled) no longer fails it.
    // Without the Web API player, or for a start with no room, the entity is still what plays.
    const entityUp = isAlive(st);
    if (!entityUp && !(roomId && webReady())) {
      // v2.9.166: a cooldown is a 429, not a generic unavailable. Nothing is sent to Alexa.
      if (roomId && webCooling()) return fail(429, 'Spotify rate limited — try again later');
      return fail(409, 'Unavailable');
    }
    // An idle Spotify entity (no Connect session) advertises no PLAY_MEDIA.
    const textOnly = entityUp && !hasBit(st, SBIT.playMedia);
    if (textOnly && !roomId) return fail(409, 'Not supported');
    const groupName = typeof roomId === 'string' && GROUP_RE.test(roomId) ? roomId.slice(6) : null;
    const room = roomId && !groupName ? roomOf(roomId) : null;
    if (roomId && roomId !== EVERYWHERE && !groupName && !room) return fail(400, 'Invalid request');
    if (roomId === EVERYWHERE && everywhereDown()) return fail(409, 'Unavailable');
    // The room's Connect source as the Spotify entity lists it. Only the list matters: the entity's feature bits change with its
    // session (an idle or just-woken one may not show them yet) and Home Assistant itself refuses what it cannot do.
    const sourceNow = () => (!roomId ? null : groupName ? groupSource(groupName) : connectFor(room));
    let source = sourceNow();
    // Moving what is already playing to a Connect device the entity lists is its own transfer; everything else starts on the exact item.
    let canWeb = !!roomId && webReady() && !(it.current && source);
    const target = roomId ? (room ? (live(room.entity) ? room.entity : null) : groupName ? null : issuer()) : null;
    const w = roomId ? openWindow('spotify_play', room, target) : { action: 'spotify_play', room: 'none', target: null, calls: [], t0: now(), done: true };
    if (groupName) w.room = 'group';
    const stopWho = target || (groupName || !room ? issuer() : null);
    if (roomId && !source && !canWeb && !stopWho) { settle(w, 'failed: no way to reach the room'); return fail(409, 'Unavailable'); }
    // The receiver first, for the Family Room and Everywhere: on and exactly CBL/SAT (selected, polled, rechecked) before anything plays.
    if (roomId && !groupName && (!room || room.receiver)) await prepareReceiver(w);
    else if (!roomId && feedsReceiver(SPOTIFY)) await prepareReceiver(w);
    if (roomId) { source = sourceNow(); showSpotify(w, 'spotify_state', source); canWeb = webReady() && !(it.current && source); }
    const done = async (how) => {
      w.via = how;
      await holdReceiver(w);
      settle(w, 'playing');
      session = { target: room ? room.entity : groupName ? null : issuer(), via: 'spotify', fed: !!w.receiver };
      return { ok: true, playing: true };
    };
    const viaWeb = async (dev) => {
      if (!room) await pauseOld(w);
      if (!(await webStart(w, it, dev))) return failStop(w, stopWho, 'Spotify refused the start', it, room);
      const how = await verify(w, 'verify', webVerifyMs);
      if (!how) return failStop(w, stopWho, 'not playing on the target', it, room);
      if (!(await confirm(w, it, room))) return failStop(w, stopWho, 'wrong item playing', it, room);
      return done(how);
    };
    // The Home Assistant Connect source: select it, wait until the Spotify entity's source is that device, play the exact item, and
    // accept only the entity playing on it (or the Echo playing) with the item confirmed.
    const viaSource = async (src) => {
      w.connect = src;
      let t = now();
      await call(w, 'select_source', () => transfer(src));
      step(w, 'select_source', t);
      t = now();
      const set = await until((x) => !!x && x.attributes.source === src, Math.max(1, Math.ceil(sourceWaitMs / Math.max(1, retryMs))), SPOTIFY);
      step(w, 'source_wait', t, ` result=${set ? 'set' : 'timeout'}`);
      t = now();
      if (!it.current) await call(w, 'play_media', () => svc('media_player', 'play_media', playData(it)));
      step(w, 'play_media', t);
      let how = await verify(w, 'verify', Math.min(verifyMs, textVerifyMs));
      const cur = spotify.state();
      if (!how && isAlive(cur) && hasBit(cur, SBIT.play)) {
        t = now();
        await call(w, 'media_play', () => svc('media_player', 'media_play', { entity_id: SPOTIFY }));
        step(w, 'media_play', t);
        how = await verify(w, 'verify_after_media_play', Math.max(verifyMs, textVerifyMs - verifyMs));
      }
      if (!how) return failStop(w, stopWho, 'not playing on the target', it, room);
      if (!(await confirm(w, it, room))) return failStop(w, stopWho, 'wrong item playing', it, room);
      return done(how);
    };
    // The Echo is playing (the wake started something) before Spotify lists it: that Echo is the session. The entity is refreshed once
    // more for its source; the exact item is then started at once, on the source when it is listed, else on the Echo's own Connect
    // session, and nothing the wake played is waited out or stopped unless the item never plays.
    const viaEcho = async () => {
      let src = sourceNow();
      if (!src) { await freshSpotify(); src = sourceNow(); }
      line(`${w.action} room=${w.room} target=${w.target || 'none'} step=echo_session source=${src ? 'listed' : 'unlisted'}`);
      if (src) return viaSource(src);
      const t = now();
      if (!it.current) await call(w, 'play_media', () => svc('media_player', 'play_media', playData(it)));
      step(w, 'play_media', t);
      const how = await verify(w, 'verify', textVerifyMs);
      if (!how) return failStop(w, stopWho, 'not playing on the target', it, room);
      if (!(await confirm(w, it, room))) return failStop(w, stopWho, 'wrong item playing', it, room);
      return done(how);
    };
    let sourceFailed = false;
    let dev = null;
    try {
      dev = canWeb ? await webDevice(w, room, groupName) : null;
      // A 429 means the player cannot transfer after a wake, even if playerReady() is still true.
      if (w.webError === 429 || webCooling()) canWeb = false;
      if (dev) return await viaWeb(dev);
      if (source) return await viaSource(source);
    } catch (e) {
      // An idle Spotify entity often still lists Everywhere, but select_source never attaches and play_media is rejected
      // with 400. Fall back to the Alexa wake, then start the exact item once a session exists.
      if (!roomId) {
        failed('spotify play failed', e);
        settle(w, 'failed');
        return fail(e.status === 409 ? 409 : 502, e.status === 409 ? 'Unavailable' : 'Home Assistant request failed');
      }
      failed('spotify play failed', e);
      line(`${w.action} room=${w.room} target=${w.target || 'none'} step=source_failed fallback=wake`);
      sourceFailed = true;
      source = null;
      canWeb = webReady();
    }
    try {
      if (roomId) {
        if (!sourceFailed) {
          // Not listed by the tracked state, which may be old: refresh the entity once and look again before anything is said to Alexa.
          const via = await freshSpotify();
          source = sourceNow();
          showSpotify(w, 'spotify_refresh', source, ` via=${via}`);
          if (source) return await viaSource(source);
        }
        // Neither the Web API nor the entity offers the room, or a listed source already failed: ask Alexa to play the
        // exact item on Spotify on the target (Everywhere as the word 'everywhere', a room by its device name). If that
        // starts the item, we are done. If it only wakes a session, the exact item is started on the source or device
        // that appears. If nothing happens, a shorter 'play Spotify …' wake is tried next.
        await pauseOld(w);
        const usable = (name) => {
          if (!name) return null;
          if (!sourceFailed) return name;
          const st = spotify.state();
          // A name that was already in source_list is not enough: the first try already failed on that listing.
          // Wait until the session is attached (the source is that device) or the entity can play_media.
          return isAlive(st) && (st.attributes.source === name || hasBit(st, SBIT.playMedia)) ? name : null;
        };
        const waitSession = async (label) => {
          const t = now();
          let src = null;
          let echo = false;
          let foundDev = null;
          let polls = 0;
          let asked = now();
          for (;;) {
            polls += 1;
            src = usable(sourceNow());
            if (!src && canWeb) { try { foundDev = pickDevice(await webPlayer.devices(), room, groupName); } catch { foundDev = null; } }
            // Everywhere is the group entity or two or more Echos, not the issuer starting alone.
            echo = !src && !foundDev && echoPlaying(w);
            if (src || foundDev || echo || now() - t >= deviceWaitMs) break;
            if (now() - asked >= refreshMs) { await freshSpotify(); asked = now(); continue; }
            await sleep(Math.max(1, Math.min(retryMs, deviceWaitMs - (now() - t))));
          }
          step(w, label, t, ` polls=${polls} found=${src ? 'source' : foundDev ? 'device' : echo ? 'echo' : 'no'}`);
          return { src, dev: foundDev, echo };
        };
        const afterSession = async (found) => {
          if (found.src) return viaSource(found.src);
          if (found.dev) return viaWeb(found.dev);
          if (found.echo) {
            if (await confirm(w, it, room)) return done(playingHow(w) || 'echo');
            return viaEcho();
          }
          return null;
        };
        const speak = spokenTarget(it, room, groupName);
        const kick = wakeCommand(room, groupName);
        // v2.9.166: the generic "play Spotify on <room>" / "play Spotify everywhere" wake only helps when we can then
        // transfer the chosen item (the Web API still lists devices, or the HA Spotify entity can select_source / play_media).
        // After a 429, or with no entity and no player, that wake starts a random song and can never be corrected.
        const canFollowUp = () => (canWeb && w.webError !== 429 && !webCooling()) || haCanTransfer();
        const refuseFollowUp = async (why) => {
          const limited = w.webError === 429 || webCooling();
          settle(w, limited ? `failed: rate limited${why ? ` ${why}` : ''}` : `failed: ${why || 'no way to transfer the item'}`);
          if (stopWho && playingNow(w)) {
            try { await call(w, 'stop_failed', () => text(stopWho, TEXT.stop)); line(`${w.action} room=${w.room} stopped=yes`); } catch (e) { failed('stop after a failed start failed', e); }
          }
          return fail(limited ? 429 : 409, limited ? 'Spotify rate limited — try again later' : 'Unavailable');
        };
        if (speak) {
          await wakeEcho(w, stopWho, speak).catch((e) => failed('wake failed', e));
          const started = await afterSession(await waitSession('speak_wait'));
          if (started) return await started;
        } else if (!canFollowUp()) {
          return await refuseFollowUp('no spoken command');
        }
        if (kick && kick !== speak) {
          if (!canFollowUp()) return await refuseFollowUp('after speak');
          await wakeEcho(w, stopWho, kick).catch((e) => failed('wake failed', e));
          const started = await afterSession(await waitSession('wake_wait'));
          if (started) return await started;
        }
        if (!canFollowUp()) return await refuseFollowUp('device not reachable');
        return await failStop(w, stopWho, 'device not reachable');
      }
      await call(w, 'play_media', () => svc('media_player', 'play_media', playData(it)));
    } catch (e) {
      failed('spotify play failed', e);
      settle(w, 'failed');
      return fail(e.status === 409 ? 409 : 502, e.status === 409 ? 'Unavailable' : 'Home Assistant request failed');
    }
    session = { target: session.target, via: 'spotify', fed: session.fed };
    line(`spotify_play room=none target=${SPOTIFY} calls=play_media`);
    return GOOD;
  }

  // Play and Stop run one at a time; the same request while it is running joins it instead of starting another.
  function run(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = chain.catch(() => {}).then(fn).catch((e) => fail(502, e && e.message ? 'Home Assistant request failed' : 'Failed')).finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
    chain = p;
    inflight.set(key, p);
    return p;
  }

  function handle(req) {
    switch (req.action) {
      case 'play': return run(`play:${req.room}`, () => play(req.room));
      case 'stop': return run('stop', () => stop(req.room));
      case 'spotify_play': return run(`spotify:${req.item}:${req.room}`, () => spotifyPlay(req.item, req.room));
      case 'volume': return volume(req.entity, req.level);
      case 'transport': return transport(req.entity, req.command);
      case 'seek': return seek(req.entity, req.position);
      case 'shuffle': return shuffle(req.entity, req.shuffle);
      case 'repeat': return repeat(req.entity, req.repeat);
      default: return Promise.resolve(fail(400, 'Invalid request'));
    }
  }

  return { handle, play, stop, volume, transport, seek, shuffle, repeat, spotify, issuer, transferActive, feedsReceiver, readyReceiverFor, restAfterPause };
}

module.exports = { createAudio, WEB_VERIFY_MS, TEXT_VERIFY_MS, EVERYWHERE_ENTITY, EVERYWHERE_ENTITIES, GROUP_RE, WINDOW_MS, KICK_RETRY_MS, VERIFY_MS, sameTitle, DEVICE_WAIT_MS, IDENTITY_MS, SPOTIFY, CONNECT, cleanTitle, spokenPlay, spokenTarget, wakeCommand, parseAudio, ROOMS, ISSUERS, DENON, DENON_SOURCE, DENON_REST, RECEIVER_MS, VOLUME_ENTITIES, EVERYWHERE, TEXT, TRANSPORT, BIT };
