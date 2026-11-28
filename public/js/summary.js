// What the header pills and the pill lists show, as pure functions of the entity views (no DOM).
import { CLIMATE_PILLS, MEDIA_EXCLUDE, AUDIO_ROOMS, AUDIO_SPOTIFY } from './layout.js';

const MODE_NAME = { heat: 'Heat', cool: 'Cool', heat_cool: 'Auto', auto: 'Auto', fan_only: 'Fan', dry: 'Dry' };

const num = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Math.round(Number(n)));
const norm = (x) => String(x || '').toLowerCase().replace(/[_\s]+/g, ' ').trim();

export const isGroup = (v) => !!(v.attrs && v.attrs.group);

// The climate entity behind a pill: the configured id, else a climate entity whose id or name contains a match word.
export function findClimate(entities, cfg, taken = []) {
  const ok = (id) => entities[id] && entities[id].domain === 'climate' && !taken.includes(id);
  if (cfg.id && ok(cfg.id)) return cfg.id;
  const words = cfg.match.map(norm);
  return Object.keys(entities).find((id) => ok(id) && words.some((w) => norm(id.split('.')[1]).includes(w) || norm(entities[id].name).includes(w))) || null;
}

// The thermostat pills show only the current temperature, '71°'; the setpoint and mode live in the popup. '' without one.
export function climateText(v) {
  const cur = num(v.attrs && v.attrs.current_temperature);
  return cur === null ? '' : `${cur}°`;
}

// Home only: the thermostat's Home Assistant name under the temperature. Trim a trailing
// "Thermostat" if the friendly name includes it; leave the Climate page alone.
export function climateName(v) {
  const raw = String((v && (v.full || v.name)) || '').trim();
  if (!raw) return '';
  const trimmed = raw.replace(/\s+thermostat$/i, '').trim();
  return trimmed || raw;
}

// The Home hub Climate tile: each visible thermostat's current temperature and the tile's mode
// (from an active heating or cooling action, else a shared HVAC mode). No network of its own.
export function climateGlance(entities) {
  const taken = [];
  const items = [];
  for (const cfg of CLIMATE_PILLS) {
    const id = findClimate(entities || {}, cfg, taken);
    if (!id) continue;
    taken.push(id);
    const v = entities[id];
    const temp = climateText(v);
    if (!temp) continue;
    items.push({ id, name: cfg.name || climateName(v), temp, state: v.state, action: (v.attrs && v.attrs.hvac_action) || '' });
  }
  const actions = items.map((it) => it.action);
  let mode = 'off';
  if (actions.includes('cooling')) mode = 'cool';
  else if (actions.includes('heating')) mode = 'heat';
  else {
    const states = items.map((it) => it.state);
    if (states.includes('cool')) mode = 'cool';
    else if (states.includes('heat')) mode = 'heat';
    else if (states.some((s) => s === 'heat_cool' || s === 'auto')) mode = 'auto';
    else if (states.includes('fan_only')) mode = 'fan';
    else if (states.includes('dry')) mode = 'dry';
    else if (states[0]) mode = states[0];
  }
  return { items, mode: items.length ? mode : '' };
}

const ofDomain = (entities, domain) => Object.values(entities).filter((v) => v.domain === domain && !isGroup(v));

// Lights or fans: the ones that are on, leaving out groups that duplicate their members and anything unavailable.
export const switchables = (entities, domain) => ofDomain(entities, domain).filter((v) => v.state !== 'unavailable');
export const onList = (entities, domain) => switchables(entities, domain).filter((v) => v.state === 'on');

// Spotify with a session reports the track a Connect device is playing; when that device is listed with the same title, only the device counts.
const title = (v) => (v && v.attrs && typeof v.attrs.media_title === 'string' ? v.attrs.media_title : '');
const active = (v) => v.state === 'playing' || v.state === 'paused';
const mirrored = (entities, v) => v.id === AUDIO_SPOTIFY && active(v) && !!title(v)
  && Object.values(entities).some((o) => o.id !== v.id && o.domain === 'media_player' && !MEDIA_EXCLUDE.test(o.id) && active(o) && title(o) === title(v));

// Every non-Plex media player that is reachable.
export const players = (entities) => Object.values(entities).filter((v) => v.domain === 'media_player' && !MEDIA_EXCLUDE.test(v.id) && v.state !== 'unavailable' && !mirrored(entities, v));
export const playingList = (entities) => players(entities).filter((v) => v.state === 'playing');
// What the Speakers & TVs list shows: playing and paused players.
export const listablePlayers = (entities) => players(entities).filter(active);

// Music. The live rooms are the Echos that are not unavailable.
export const liveRooms = (entities) => AUDIO_ROOMS.filter((r) => entities[r.entity] && entities[r.entity].state !== 'unavailable' && entities[r.entity].state !== 'unknown');

// 'Playing' when any live Echo or Spotify is playing; otherwise 'Idle'. The receiver is not a signal: it is left on CBL/SAT after a stop.
export function audioPlaying(entities) {
  if (liveRooms(entities).some((r) => entities[r.entity].state === 'playing')) return true;
  const sp = entities[AUDIO_SPOTIFY];
  return !!sp && sp.state === 'playing';
}

// The title of one player, 'Title · Artist'.
export const nowText = (v) => {
  const a = v.attrs || {};
  const title = typeof a.media_title === 'string' ? a.media_title.trim() : '';
  if (!title) return '';
  const artist = typeof a.media_artist === 'string' ? a.media_artist.trim() : '';
  return artist ? `${title} · ${artist}` : title;
};

const alive = (v) => !!v && v.state !== 'unavailable' && v.state !== 'unknown';
const capsOf = (v) => (v && v.attrs && v.attrs.caps) || {};

// What the Lights pill and popup show, over the group the server resolved (`lights`: { group, members }: the group entity when
// there is one, and the lights it lists). `n` counts member lights that are on; the slider is the average brightness of the
// members that are on (0 when none); a color row exists when any member supports it.
export function lightsState(entities, lights = { group: null, members: [] }) {
  const group = lights.group && entities[lights.group] ? lights.group : null;
  const members = (lights.members || []).filter((m) => entities[m]);
  const live = members.map((m) => entities[m]).filter(alive);
  const onM = live.filter((v) => v.state === 'on');
  const g = group ? entities[group] : null;
  const srcs = [...(alive(g) ? [g] : []), ...live];
  const dim = srcs.some((v) => capsOf(v).dim);
  const dimmable = onM.filter((v) => capsOf(v).dim);
  const avg = dimmable.length ? Math.round(dimmable.reduce((t, v) => t + Math.round((Number(v.attrs.brightness == null ? 255 : v.attrs.brightness) / 255) * 100), 0) / dimmable.length) : 100;
  const lead = alive(g) && g.state === 'on' ? g : onM.find((v) => v.attrs.color_mode === 'color_temp' || v.attrs.color_mode === 'hs') || onM[0] || null;
  const ctSrc = srcs.filter((v) => capsOf(v).ct);
  const lo = ctSrc.map((v) => Number(v.attrs.minK)).filter(Boolean);
  const hi = ctSrc.map((v) => Number(v.attrs.maxK)).filter(Boolean);
  const a = lead ? lead.attrs : {};
  const on = alive(g) ? g.state === 'on' : onM.length > 0;
  const bri = alive(g) && g.state === 'on' && g.attrs.brightness != null ? Math.round((Number(g.attrs.brightness) / 255) * 100) : avg;
  return {
    exists: live.length > 0 || alive(g), unavailable: !live.length && !alive(g),
    group, ids: members, liveIds: live.map((v) => v.id), n: onM.length, listed: members.length > 0, on,
    pct: on ? bri : 0, dim, ct: ctSrc.length > 0, color: srcs.some((v) => capsOf(v).color),
    range: { minK: lo.length ? Math.min(...lo) : undefined, maxK: hi.length ? Math.max(...hi) : undefined },
    kelvin: a.color_mode === 'color_temp' ? a.color_temp_kelvin : undefined,
    hs: a.color_mode === 'hs' ? a.hs_color : undefined,
  };
}

// The Security popup's devices: every lock and alarm panel Home Assistant has (not unavailable-hidden: an unavailable one shows
// disabled), in id order.
export const locksOf = (entities) => Object.values(entities).filter((v) => v.domain === 'lock').sort((a, b) => a.id.localeCompare(b.id));
export const alarmsOf = (entities) => Object.values(entities).filter((v) => v.domain === 'alarm_control_panel').sort((a, b) => a.id.localeCompare(b.id));

const ALARM_TEXT = { disarmed: 'Disarmed', armed_home: 'Armed Home', armed_away: 'Armed Away', armed_night: 'Armed Night', armed_vacation: 'Armed Vacation', armed_custom_bypass: 'Armed', arming: 'Arming', pending: 'Pending', disarming: 'Disarming', triggered: 'Triggered' };
const LOCK_TEXT = { locked: 'Locked', unlocked: 'Unlocked', locking: 'Locking', unlocking: 'Unlocking', jammed: 'Jammed', open: 'Open', opening: 'Opening' };
// The Security pill's one line: the alarm's state when there is an alarm, else the locks (all locked, or how many are not), else the cameras.
export function securitySummary(locks, alarms, cams) {
  const live = (list) => list.filter(alive);
  const al = live(alarms)[0];
  if (al) return alarmText(al);
  const lk = live(locks);
  if (lk.length) { const open = lk.filter((v) => v.state !== 'locked').length; return open ? `${open} Unlocked` : 'Locked'; }
  return `${cams} ${cams === 1 ? 'Camera' : 'Cameras'}`;
}

export const alarmText = (v) => ALARM_TEXT[v.state] || (alive(v) ? v.state : 'Unavailable');
export const lockText = (v) => LOCK_TEXT[v.state] || (alive(v) ? v.state : 'Unavailable');

// The header pills, in this order and no others.
export const PILLS = [
  { key: 'main', ic: 'thermostat', color: '#FF9F0A', name: 'Main Floor', climate: 0 },
  { key: 'second', ic: 'thermostat', color: '#FF9F0A', name: 'Second Floor', climate: 1 },
  { key: 'lights', ic: 'lightbulb', color: '#FFCC00', name: 'Lights' },
  { key: 'audio', ic: 'speaker', color: '#BF5AF2', name: 'Music' },
  { key: 'security', ic: 'lock', color: '#30D158', name: 'Security' },
];

// -> { [key]: { value, hidden, id? } } for every pill. A pill with nothing real behind it is hidden.
export function pillStates(entities, cams = [], lights = { group: null, members: [] }) {
  const out = {};
  const taken = [];
  CLIMATE_PILLS.forEach((cfg, i) => {
    const id = findClimate(entities, cfg, taken);
    const key = PILLS.find((p) => p.climate === i).key;
    if (id) taken.push(id);
    const value = id ? climateText(entities[id]) : '';
    const dead = id && !value && (entities[id].state === 'unavailable' || entities[id].state === 'unknown');
    out[key] = id && !dead ? { id, value, hidden: false } : { value: '', hidden: true };
  });
  const lt = lightsState(entities, lights);
  out.lights = { value: lt.listed ? (lt.n ? `${lt.n} On` : 'Off') : (lt.on ? 'On' : 'Off'), hidden: !lt.exists };
  out.audio = { value: audioPlaying(entities) ? 'Playing' : 'Idle', hidden: liveRooms(entities).length === 0 };
  const locks = locksOf(entities);
  const alarms = alarmsOf(entities);
  out.security = { value: securitySummary(locks, alarms, cams.length), hidden: !cams.length && !locks.length && !alarms.length };
  return out;
}
