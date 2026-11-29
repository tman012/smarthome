'use strict';
// TV's remote (v2.9.107): what each room's TV can be told to do, and the one fixed command each tap becomes. A tap is a room, an action
// and maybe a number; nothing the browser sends reaches Home Assistant or Plex as typed. Every Home Assistant call is built here from
// fixed entities and command names, and checked again (guard) against the entities and commands that room's profile allows.
//
// The Family Room is the living-room rig: Harmony (remote.harmony_hub) turns it on and off and is the volume for the Denon receiver
// (Harmony keeps the Denon's own commands), and everything else goes to the SHIELD itself (Android TV remote keys). Any other room is
// whatever its TV advertises: a Home Assistant TV by its media_player features, a Plex-only TV through the Plex server's player
// commands (the way Luma does it). A control group a TV does not have is not shown.
// The receiver's volume in dB to the half dB it keeps (the same rule as the browser's volstep.js): level * 100 - 80.
const dbOf = (level) => Math.round((level * 100 - 80) * 2) / 2;

const FAMILY = {
  room: 'family_room',
  harmony: 'remote.harmony_hub', activity: 'SHIELD TV', volDevice: 'Denon AV Receiver',
  denon: 'media_player.denon_avr_s760h',
  remote: 'remote.family_room_shield',
  transport: 'media_player.android_tv_192_168_1_126',
  cast: 'media_player.shield_2',
  // Confirmed from the SHIELD's source list (Home Assistant, androidtv): YouTube, NostalgiaTV and the IPTV app. Plex's app is not in that
  // list, so it is not offered.
  // How each one starts: the Android TV Remote integration's `remote.turn_on` activity is an app LINK (an intent URI), not a package name, so a
  // bare package id is accepted and nothing launches (v2.9.107's two broken buttons). YouTube has a link the SHIELD resolves to its app
  // (`cmd package resolve-activity -a VIEW -d https://www.youtube.com` -> com.google.android.youtube.tv), so it keeps the link. The other two
  // have no link: they start through the SHIELD's ADB entity (androidtv.adb_command) with `am start` on the launcher activity the SHIELD
  // itself resolves for the LEANBACK_LAUNCHER category (`cmd package resolve-activity --brief`: <package>/.MainActivity for both).
  apps: [
    { k: 'youtube', name: 'YouTube', ab: 'yt', activity: 'https://www.youtube.com' },
    { k: 'nostalgia', name: 'NostalgiaTV', ab: 'nt', adb: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity' },
    { k: 'livetv', name: 'Live TV', ab: 'tv', adb: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.tiviglass.iptv/.MainActivity' },
  ],
};
const VOL_MAX = 0.8; // 0 dB, the loudest the app lets the receiver go
const HARMONY_VOL = { vol_up: 'VolumeUp', vol_down: 'VolumeDown', mute: 'Mute' };
const KEYS = { up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', ok: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU' };
const PLEX_CMD = { play: 'play', pause: 'pause', seek_back: 'stepBack', seek_fwd: 'stepForward' };
const ACTIONS = new Set(['power', 'vol_up', 'vol_down', 'vol_set', 'mute', 'play_pause', 'prev', 'next', 'seek_back', 'seek_fwd', 'app', ...Object.keys(KEYS)]);

// The only Home Assistant services a TV tap can reach.
const SERVICES = new Set([
  'remote.send_command', 'remote.turn_on', 'remote.turn_off',
  'androidtv.adb_command', // only the fixed `am start` of an app in FAMILY.apps (see guard)
  'media_player.turn_on', 'media_player.turn_off', 'media_player.media_play', 'media_player.media_pause',
  'media_player.media_next_track', 'media_player.media_previous_track',
  'media_player.volume_set', 'media_player.volume_up', 'media_player.volume_down', 'media_player.volume_mute',
]);
const KEY_SET = new Set(Object.values(KEYS));
const HARMONY_CMDS = new Set(Object.values(HARMONY_VOL));

const F = { PAUSE: 1, VOLUME_SET: 4, VOLUME_MUTE: 8, PREVIOUS: 16, NEXT: 32, TURN_ON: 128, TURN_OFF: 256, STEP: 1024, PLAY: 16384 };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const feat = (s) => num(s && s.attributes && s.attributes.supported_features) || 0;
const has = (f, bit) => (f & bit) !== 0;
const isOn = (s) => !!s && !['off', 'unavailable', 'unknown', 'standby'].includes(s.state);
const live = (t) => t.state === 'playing' || t.state === 'paused';
const rank = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : s === 'unavailable' ? 3 : 2);

const EMPTY = { power: false, on: false, vol: '', level: 0, db: null, mute: false, muted: false, dpad: false, pp: false, playing: false, prev: false, next: false, seek: false, apps: [], unavailable: false };

function familyProfile(st) {
  const shield = st(FAMILY.transport) || st(FAMILY.cast);
  const denon = st(FAMILY.denon);
  const rem = st(FAMILY.remote);
  const level = num(denon && denon.attributes && denon.attributes.volume_level);
  const caps = {
    ...EMPTY,
    power: true, on: isOn(shield) || isOn(denon),
    vol: 'level', level: level == null ? 0 : level, db: level == null ? null : dbOf(level), mute: true, muted: !!(denon && denon.attributes && denon.attributes.is_volume_muted),
    dpad: !!rem && rem.state !== 'unavailable',
    pp: !!st(FAMILY.transport), playing: !!shield && shield.state === 'playing', prev: !!st(FAMILY.transport), next: !!st(FAMILY.transport),
    apps: FAMILY.apps.map(({ k, name, ab }) => ({ k, name, ab })),
  };
  const entities = new Set([FAMILY.harmony, FAMILY.remote, FAMILY.transport]);
  return { kind: 'harmony', caps, entities, ctl: { family: true } };
}

// One Home Assistant TV by its features. Its D-pad is the Android TV remote entity of the same name, when there is one and it is up.
function haCaps(id, st) {
  const s = st(id);
  if (!s) return null;
  const f = feat(s);
  const vol = has(f, F.VOLUME_SET) ? 'level' : has(f, F.STEP) ? 'step' : '';
  const level = num(s.attributes.volume_level);
  const remId = id.replace(/^media_player\./, 'remote.');
  const rem = st(remId);
  const dpad = !!rem && rem.state === 'on' && rem.attributes && Object.prototype.hasOwnProperty.call(rem.attributes, 'current_activity');
  return {
    caps: {
      ...EMPTY,
      power: has(f, F.TURN_ON) || has(f, F.TURN_OFF), on: isOn(s),
      vol, level: level == null ? 0 : level, db: null, mute: has(f, F.VOLUME_MUTE) && vol !== '', muted: !!s.attributes.is_volume_muted,
      dpad, pp: has(f, F.PAUSE) || has(f, F.PLAY), playing: s.state === 'playing',
      prev: has(f, F.PREVIOUS), next: has(f, F.NEXT), unavailable: s.state === 'unavailable',
    },
    remote: dpad ? remId : '',
    f,
  };
}
const score = (id, st) => {
  const s = st(id);
  if (!s) return -1;
  const f = feat(s);
  return (s.state === 'unavailable' ? 0 : 16) + (has(f, F.VOLUME_SET) ? 4 : 0) + (has(f, F.STEP) ? 2 : 0) + (has(f, F.TURN_ON) ? 1 : 0) + (has(f, F.PAUSE) ? 1 : 0) + (s.state === 'playing' ? 1 : 0);
};

// entries: this room's TVs from the roster ({ id, source: 'Plex' | 'Home Assistant', state }). st(id): the raw Home Assistant state.
function profile(room, entries, st) {
  if (room === FAMILY.room && (st(FAMILY.transport) || st(FAMILY.denon))) return { room, ...familyProfile(st) };
  const list = (entries || []).slice().sort((a, b) => rank(a.state) - rank(b.state) || (a.source === 'Plex' ? 0 : 1) - (b.source === 'Plex' ? 0 : 1));
  const best = list[0];
  if (!best) return { room, kind: 'none', caps: { ...EMPTY }, entities: new Set(), ctl: {} };
  const ha = list.filter((t) => t.source !== 'Plex').sort((a, b) => score(b.id, st) - score(a.id, st))[0];
  const hc = ha ? haCaps(ha.id, st) : null;
  const plexLive = best.source === 'Plex' && live(best);
  if (plexLive) {
    const comp = ha && hc && !hc.caps.unavailable ? hc : null; // its TV's own power and volume, when Home Assistant has the TV
    const caps = { ...EMPTY, ...(comp ? { ...comp.caps, pp: false, playing: false, prev: false, next: false } : {}), on: true, pp: true, playing: best.state === 'playing', seek: true };
    const entities = new Set(comp ? [ha.id, ...(comp.remote ? [comp.remote] : [])] : []);
    return { room, kind: 'plex', caps, entities, ctl: { plex: best.id.replace(/^plex:/, ''), ha: comp ? ha.id : '', remote: comp ? comp.remote : '' } };
  }
  if (hc) {
    const caps = hc.caps;
    const entities = new Set([ha.id, ...(hc.remote ? [hc.remote] : [])]);
    return { room, kind: 'ha', caps, entities, ctl: { ha: ha.id, remote: hc.remote } };
  }
  return { room, kind: 'none', caps: { ...EMPTY }, entities: new Set(), ctl: {} };
}

const clampInt = (v, lo, hi, d = 1) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// -> null (not allowed for this TV), or { calls: [{ domain, service, data }], plex: { client, cmd }, volTo, noop }.
function plan(prof, action, value) {
  if (!prof || !ACTIONS.has(action)) return null;
  const c = prof.caps;
  const x = prof.ctl;
  if (c.unavailable) return null;
  const call = (domain, service, data) => ({ domain, service, data });
  const out = (...calls) => ({ calls });
  const fam = !!x.family;
  const target = fam ? FAMILY.transport : x.ha;
  switch (action) {
    case 'power': {
      if (!c.power) return null;
      const on = value === 'on' ? true : value === 'off' ? false : !c.on;
      if (fam) return on ? out(call('remote', 'turn_on', { entity_id: FAMILY.harmony, activity: FAMILY.activity })) : out(call('remote', 'turn_off', { entity_id: FAMILY.harmony }));
      return out(call('media_player', on ? 'turn_on' : 'turn_off', { entity_id: x.ha }));
    }
    case 'vol_up': case 'vol_down': {
      if (!c.vol) return null;
      const n = clampInt(value, 1, 5);
      const up = action === 'vol_up';
      if (fam) {
        if (up && c.level >= VOL_MAX) return { calls: [], noop: true };
        return { volStop: true, calls: [call('remote', 'send_command', { entity_id: FAMILY.harmony, device: FAMILY.volDevice, command: HARMONY_VOL[action], num_repeats: n, delay_secs: 0.1 })] };
      }
      if (c.vol === 'step') return out(...Array.from({ length: n }, () => call('media_player', up ? 'volume_up' : 'volume_down', { entity_id: x.ha })));
      return out(call('media_player', 'volume_set', { entity_id: x.ha, volume_level: Math.round(Math.max(0, Math.min(1, c.level + (up ? 1 : -1) * 0.02 * n)) * 100) / 100 }));
    }
    case 'vol_set': {
      if (c.vol !== 'level') return null;
      const v = Number(value);
      if (!Number.isFinite(v)) return null;
      if (fam) return { calls: [], volTo: Math.round(Math.max(0, Math.min(VOL_MAX, v)) * 1000) / 1000 };
      return out(call('media_player', 'volume_set', { entity_id: x.ha, volume_level: Math.round(Math.max(0, Math.min(1, v)) * 100) / 100 }));
    }
    case 'mute':
      if (!c.mute) return null;
      if (fam) return out(call('remote', 'send_command', { entity_id: FAMILY.harmony, device: FAMILY.volDevice, command: HARMONY_VOL.mute }));
      return out(call('media_player', 'volume_mute', { entity_id: x.ha, is_volume_muted: !c.muted }));
    case 'play_pause':
      if (!c.pp) return null;
      if (prof.kind === 'plex') return { calls: [], plex: { client: x.plex, cmd: c.playing ? PLEX_CMD.pause : PLEX_CMD.play } };
      return out(call('media_player', c.playing ? 'media_pause' : 'media_play', { entity_id: target }));
    case 'prev': case 'next':
      if (!(action === 'prev' ? c.prev : c.next) || prof.kind === 'plex') return null;
      return out(call('media_player', action === 'prev' ? 'media_previous_track' : 'media_next_track', { entity_id: target }));
    case 'seek_back': case 'seek_fwd':
      if (!c.seek || prof.kind !== 'plex') return null;
      return { calls: [], plex: { client: x.plex, cmd: PLEX_CMD[action] } };
    case 'app': {
      if (!fam) return null;
      const app = FAMILY.apps.find((a) => a.k === value);
      if (!app) return null;
      if (app.adb) return out(call('androidtv', 'adb_command', { entity_id: FAMILY.transport, command: app.adb }));
      return out(call('remote', 'turn_on', { entity_id: FAMILY.remote, activity: app.activity }));
    }
    default: {
      const key = KEYS[action];
      if (!key || !c.dpad) return null;
      return out(call('remote', 'send_command', { entity_id: fam ? FAMILY.remote : x.remote, command: key, num_repeats: clampInt(value, 1, 3) }));
    }
  }
}

// The second look: a call that is not one of the fixed shapes never goes out, whatever built it.
function guard(prof, c) {
  if (!c || !SERVICES.has(`${c.domain}.${c.service}`) || !c.data || typeof c.data.entity_id !== 'string') return false;
  const id = c.data.entity_id;
  if (!prof.entities.has(id)) return false;
  const d = c.data;
  if (c.domain === 'androidtv') return id === FAMILY.transport && Object.keys(d).length === 2 && FAMILY.apps.some((a) => a.adb && a.adb === d.command);
  if (c.domain === 'remote' && c.service === 'send_command') {
    if (id === FAMILY.harmony) return d.device === FAMILY.volDevice && HARMONY_CMDS.has(d.command);
    return id.startsWith('remote.') && KEY_SET.has(d.command) && d.device === undefined;
  }
  if (c.domain === 'remote' && c.service === 'turn_on') {
    if (id === FAMILY.harmony) return d.activity === FAMILY.activity;
    return id === FAMILY.remote && FAMILY.apps.some((a) => a.activity && a.activity === d.activity);
  }
  if (c.domain === 'remote' && c.service === 'turn_off') return id === FAMILY.harmony && Object.keys(d).length === 1;
  return id.startsWith('media_player.');
}

// The Denon's level to a target, by Harmony volume steps: send a batch, wait for the receiver's own reading to move, learn how far one step
// goes, and send the next batch for what is left. A newer request (isCurrent() false) ends the run. Stops at half a dB from the target.
async function runVolume({ callHa, st, target, isCurrent, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const level = () => num((st(FAMILY.denon) || { attributes: {} }).attributes.volume_level);
  let stepDb = 0.5;
  let stuck = 0;
  for (let round = 0; round < 16 && isCurrent(); round += 1) {
    const cur = level();
    if (cur == null) return 'no reading';
    const diff = (target - cur) * 100;
    if (Math.abs(diff) < 0.75) return 'done';
    const up = diff > 0;
    const n = Math.max(1, Math.min(10, Math.floor(Math.abs(diff) / stepDb)));
    try {
      await callHa('remote', 'send_command', { entity_id: FAMILY.harmony, device: FAMILY.volDevice, command: up ? 'VolumeUp' : 'VolumeDown', num_repeats: n, delay_secs: 0.1 });
    } catch (e) { log(`volume step failed: ${e && e.message ? 'error' : 'unknown'}`); return 'failed'; }
    let moved = false;
    for (let i = 0; i < 25 && isCurrent(); i += 1) {
      await sleep(100);
      const now = level();
      if (now != null && Math.abs(now - cur) > 0.0004) { moved = true; await sleep(250); break; }
    }
    const after = level();
    if (moved && after != null) {
      const per = (Math.abs(after - cur) * 100) / n;
      if (per > 0.1 && per < 5) stepDb = per;
      stuck = 0;
    } else { stuck += 1; if (stuck >= 2) return 'no change'; }
  }
  return isCurrent() ? 'rounds' : 'superseded';
}

module.exports = { FAMILY, KEYS, ACTIONS, VOL_MAX, SERVICES, profile, plan, guard, runVolume, dbOf, isOn };
