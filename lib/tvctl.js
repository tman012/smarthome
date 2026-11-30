'use strict';
// TV's remote (v2.9.107): what each room's TV can be told to do, and the one fixed command each tap becomes. A tap is a room, an action
// and maybe a number; nothing the browser sends reaches Home Assistant or Plex as typed. Every Home Assistant call is built here from
// fixed entities and command names, and checked again (guard) against the entities and commands that room's profile allows.
//
// The Family Room is the living-room rig: Harmony (remote.harmony_hub) turns it on and off and is the volume for the Denon receiver
// (Harmony keeps the Denon's own commands), and everything else goes to the SHIELD itself (Android TV remote keys). Any other room is
// whatever its TV advertises: a Home Assistant TV by its media_player features, a Plex-only TV through the Plex server's player
// commands (the way Luma does it). A control group a TV does not have is not shown.
const TVS = require('./tvs');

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
const VOL_MAX = 0.8; // 0 dB (the receiver's level for 0 dB), the loudest the volume-up button goes
const HARMONY_VOL = { vol_up: 'VolumeUp', vol_down: 'VolumeDown', mute: 'Mute' };
const VOL_KEYS = { vol_up: 'VOLUME_UP', vol_down: 'VOLUME_DOWN', mute: 'VOLUME_MUTE' }; // sent through an Android TV remote entity
const KEYS = { up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', ok: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU' };
const PLEX_CMD = { play: 'play', pause: 'pause', seek_back: 'stepBack', seek_fwd: 'stepForward' };
const ACTIONS = new Set(['power', 'vol_up', 'vol_down', 'mute', 'play_pause', 'prev', 'next', 'seek_back', 'seek_fwd', 'app', ...Object.keys(KEYS)]);

// The only Home Assistant services a TV tap can reach.
const SERVICES = new Set([
  'remote.send_command', 'remote.turn_on', 'remote.turn_off',
  'androidtv.adb_command', // only the fixed `am start` of an app in FAMILY.apps (see guard)
  'media_player.turn_on', 'media_player.turn_off', 'media_player.media_play', 'media_player.media_pause',
  'media_player.media_next_track', 'media_player.media_previous_track',
  'media_player.volume_set', 'media_player.volume_up', 'media_player.volume_down', 'media_player.volume_mute',
]);
const KEY_SET = new Set([...Object.values(KEYS), ...Object.values(VOL_KEYS)]);
const HARMONY_CMDS = new Set(Object.values(HARMONY_VOL));

const F = { PAUSE: 1, VOLUME_SET: 4, VOLUME_MUTE: 8, PREVIOUS: 16, NEXT: 32, TURN_ON: 128, TURN_OFF: 256, STEP: 1024, PLAY: 16384 };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const feat = (s) => num(s && s.attributes && s.attributes.supported_features) || 0;
const has = (f, bit) => (f & bit) !== 0;
const isOn = (s) => !!s && !['off', 'unavailable', 'unknown', 'standby'].includes(s.state);
const live = (t) => t.state === 'playing' || t.state === 'paused';
const rank = (s) => (s === 'playing' ? 0 : s === 'paused' ? 1 : s === 'unavailable' ? 3 : 2);

const EMPTY = { power: false, on: false, vol: '', level: 0, mute: false, muted: false, dpad: false, pp: false, playing: false, prev: false, next: false, seek: false, apps: FAMILY.apps.map(({ k, name, ab }) => ({ k, name, ab })), unavailable: false };

function familyProfile(st) {
  const shield = st(FAMILY.transport) || st(FAMILY.cast);
  const denon = st(FAMILY.denon);
  const rem = st(FAMILY.remote);
  const level = num(denon && denon.attributes && denon.attributes.volume_level);
  const caps = {
    ...EMPTY,
    power: true, on: isOn(shield) || isOn(denon),
    vol: 'level', level: level == null ? 0 : level, mute: true, muted: !!(denon && denon.attributes && denon.attributes.is_volume_muted),
    dpad: !!rem && rem.state !== 'unavailable',
    pp: !!st(FAMILY.transport), playing: !!shield && shield.state === 'playing', prev: !!st(FAMILY.transport), next: !!st(FAMILY.transport),
    apps: FAMILY.apps.map(({ k, name, ab }) => ({ k, name, ab })),
  };
  const entities = new Set([FAMILY.harmony, FAMILY.remote, FAMILY.transport]);
  return { kind: 'harmony', caps, entities, ctl: { family: true } };
}

// One Home Assistant TV by its features. A TV can be several Home Assistant entities of one device (the Foyer SHIELD: Cast, ADB, Android TV
// Remote; lib/tvs.js groups them): power and volume go to the entry that has a live Android TV remote, play/pause to the one that is playing,
// the D-pad to that remote, and an app tile to the remote (a link) or the ADB entry (an `am start`).
const isRemoteUp = (r) => !!r && r.state === 'on' && !!r.attributes && Object.prototype.hasOwnProperty.call(r.attributes, 'current_activity');
const remoteOf = (m) => TVS.remoteFor(m);
function haCaps(id, st) {
  if (!st(id)) return null;
  const members = TVS.groupMembers(id).filter((m) => st(m));
  if (!members.includes(id)) members.unshift(id);
  // Power and volume go to the entry with a live Android TV remote; with the TV off (its remote down but its entry still there) to that entry
  // still, which is the one that can wake it; a Cast entry is unavailable then.
  const avail = (m) => st(m) && st(m).state !== 'unavailable';
  const ctl = members.find((m) => avail(m) && isRemoteUp(st(remoteOf(m)))) || members.find((m) => avail(m) && st(remoteOf(m))) || id;
  const remId = isRemoteUp(st(remoteOf(ctl))) ? remoteOf(ctl) : '';
  const adb = members.find((m) => /^media_player\.android_tv_\d/.test(m)) || '';
  const live = members.filter((m) => ['playing', 'paused'].includes(st(m).state));
  const transport = live.find((m) => m === adb) || live[0] || ctl;
  const s = st(ctl);
  const f = feat(s);
  const tf = feat(st(transport));
  const vol = has(f, F.VOLUME_SET) ? 'level' : has(f, F.STEP) ? 'step' : '';
  const level = num(s.attributes.volume_level);
  return {
    caps: {
      ...EMPTY,
      power: has(f, F.TURN_ON) || has(f, F.TURN_OFF), on: isOn(s) || st(transport).state === 'playing',
      vol, level: level == null ? 0 : level, mute: has(f, F.VOLUME_MUTE) && vol !== '', muted: !!s.attributes.is_volume_muted,
      dpad: !!remId, pp: has(tf, F.PAUSE) || has(tf, F.PLAY), playing: st(transport).state === 'playing',
      prev: has(tf, F.PREVIOUS), next: has(tf, F.NEXT), unavailable: members.every((m) => st(m).state === 'unavailable'),
    },
    ctl, transport, remote: remId, adb,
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
    const entities = new Set(comp ? [comp.ctl, comp.transport, ...(comp.remote ? [comp.remote] : []), ...(comp.adb ? [comp.adb] : [])] : []);
    return { room, kind: 'plex', caps, entities, ctl: { plex: best.id.replace(/^plex:/, ''), ha: comp ? comp.ctl : '', transport: comp ? comp.transport : '', remote: comp ? comp.remote : '', adb: comp ? comp.adb : '' } };
  }
  if (hc) {
    const caps = hc.caps;
    const entities = new Set([hc.ctl, hc.transport, ...(hc.remote ? [hc.remote] : []), ...(hc.adb ? [hc.adb] : [])]);
    return { room, kind: 'ha', caps, entities, ctl: { ha: hc.ctl, transport: hc.transport, remote: hc.remote, adb: hc.adb } };
  }
  return { room, kind: 'none', caps: { ...EMPTY }, entities: new Set(), ctl: {} };
}

const clampInt = (v, lo, hi, d = 1) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// -> null (not allowed for this TV), or { calls: [{ domain, service, data }], plex: { client, cmd }, noop }.
function plan(prof, action, value) {
  if (!prof || !ACTIONS.has(action)) return null;
  const c = prof.caps;
  const x = prof.ctl;
  if (c.unavailable) return null;
  const call = (domain, service, data) => ({ domain, service, data });
  const out = (...calls) => ({ calls });
  const fam = !!x.family;
  const target = fam ? FAMILY.transport : (x.transport || x.ha);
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
        return out(call('remote', 'send_command', { entity_id: FAMILY.harmony, device: FAMILY.volDevice, command: HARMONY_VOL[action], num_repeats: n, delay_secs: 0.1 }));
      }
      if (c.dpad && x.remote) return out(call('remote', 'send_command', { entity_id: x.remote, command: VOL_KEYS[action], num_repeats: n, delay_secs: 0.1 }));
      if (c.vol === 'step') return out(...Array.from({ length: n }, () => call('media_player', up ? 'volume_up' : 'volume_down', { entity_id: x.ha })));
      return out(call('media_player', 'volume_set', { entity_id: x.ha, volume_level: Math.round(Math.max(0, Math.min(1, c.level + (up ? 1 : -1) * 0.02 * n)) * 100) / 100 }));
    }
    case 'mute':
      if (!c.mute) return null;
      if (fam) return out(call('remote', 'send_command', { entity_id: FAMILY.harmony, device: FAMILY.volDevice, command: HARMONY_VOL.mute }));
      if (c.dpad && x.remote) return out(call('remote', 'send_command', { entity_id: x.remote, command: VOL_KEYS.mute }));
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
      const app = FAMILY.apps.find((a) => a.k === value);
      if (!app) return null;
      if (fam) {
        if (app.adb) return out(call('androidtv', 'adb_command', { entity_id: FAMILY.transport, command: app.adb }));
        return out(call('remote', 'turn_on', { entity_id: FAMILY.remote, activity: app.activity }));
      }
      // Another SHIELD or Android TV: the same link through its Android TV remote, the same `am start` through its ADB entry; nothing without either.
      if (app.adb) return x.adb ? out(call('androidtv', 'adb_command', { entity_id: x.adb, command: app.adb })) : null;
      return x.remote ? out(call('remote', 'turn_on', { entity_id: x.remote, activity: app.activity })) : null;
    }
    default: {
      const key = KEYS[action];
      if (!key) return null;
      if (c.dpad && (fam || x.remote)) return out(call('remote', 'send_command', { entity_id: fam ? FAMILY.remote : x.remote, command: key, num_repeats: clampInt(value, 1, 3) }));
      // A TV with no Android TV remote (a Cast TV, a Plex-only TV) keeps the button and sends the closest thing it can do: up and down are
      // the volume, left and right the previous and next (or the Plex step back and forward), OK is play and pause. Back, Home and Menu have no
      // equivalent there.
      const near = { up: 'vol_up', down: 'vol_down', left: prof.kind === 'plex' ? 'seek_back' : 'prev', right: prof.kind === 'plex' ? 'seek_fwd' : 'next', ok: 'play_pause' }[action];
      return near ? plan(prof, near, value) : null;
    }
  }
}

// Every control of the remote this TV can do now: the action names, and `app:<key>` for each app tile. The page draws the same remote for
// every room and dims what is not in this list.
function okActions(prof) {
  const out = [];
  for (const a of ACTIONS) {
    if (a === 'app') continue;
    if (plan(prof, a)) out.push(a);
  }
  for (const app of FAMILY.apps) if (plan(prof, 'app', app.k)) out.push(`app:${app.k}`);
  return out;
}

// The second look: a call that is not one of the fixed shapes never goes out, whatever built it.
function guard(prof, c) {
  if (!c || !SERVICES.has(`${c.domain}.${c.service}`) || !c.data || typeof c.data.entity_id !== 'string') return false;
  const id = c.data.entity_id;
  if (!prof.entities.has(id)) return false;
  const d = c.data;
  if (c.domain === 'androidtv') return (id === FAMILY.transport || (!!prof.ctl && id === prof.ctl.adb)) && Object.keys(d).length === 2 && FAMILY.apps.some((a) => a.adb && a.adb === d.command);
  if (c.domain === 'remote' && c.service === 'send_command') {
    if (id === FAMILY.harmony) return d.device === FAMILY.volDevice && HARMONY_CMDS.has(d.command);
    return id.startsWith('remote.') && KEY_SET.has(d.command) && d.device === undefined;
  }
  if (c.domain === 'remote' && c.service === 'turn_on') {
    if (id === FAMILY.harmony) return d.activity === FAMILY.activity;
    return (id === FAMILY.remote || (!!prof.ctl && id === prof.ctl.remote)) && Object.keys(d).length === 2 && FAMILY.apps.some((a) => a.activity && a.activity === d.activity);
  }
  if (c.domain === 'remote' && c.service === 'turn_off') return id === FAMILY.harmony && Object.keys(d).length === 1;
  return id.startsWith('media_player.');
}

module.exports = { FAMILY, KEYS, ACTIONS, VOL_MAX, SERVICES, profile, plan, guard, okActions, isOn };
