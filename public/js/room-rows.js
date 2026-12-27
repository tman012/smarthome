// v2.9.171: the Rooms panel's list rows beyond lights and fans. Pure helpers (no DOM, no Home Assistant calls) so the
// panel and the tests share them: what kind of control an entity gets, a robot vacuum's status and buttons, and the
// plain value text for read-only rows.

const DOMAIN_KIND = {
  light: 'light', switch: 'switch', input_boolean: 'switch', fan: 'fan', vacuum: 'vacuum', cover: 'cover',
  media_player: 'media', climate: 'climate', scene: 'run', script: 'run', button: 'run', input_button: 'run', lock: 'lock',
};

export const rowKind = (id) => DOMAIN_KIND[String(id || '').split('.')[0]] || 'value';

// Home Assistant's vacuum features: PAUSE 4, STOP 8, RETURN_HOME 16, START 8192. A vacuum that reports none is assumed to have them all.
const F_PAUSE = 4; const F_RETURN = 16; const F_START = 8192;

const VAC_LABEL = { cleaning: 'Cleaning', docked: 'Docked', returning: 'Returning', paused: 'Paused', idle: 'Idle', error: 'Error', unavailable: 'Unavailable', unknown: 'Unavailable' };

// Battery: the vacuum's own battery_level when Home Assistant still sends one, else its battery sensor (sensor.<vacuum>_battery).
export function vacuumBattery(id, v, ents = {}) {
  const own = v && v.attrs && Number(v.attrs.battery);
  if (Number.isFinite(own) && own >= 0) return Math.round(Math.min(100, own));
  const obj = String(id || '').split('.')[1] || '';
  const s = ents[`sensor.${obj}_battery`];
  const n = s ? Number(s.state) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(Math.min(100, n)) : null;
}

export function vacuumView(id, v, ents = {}) {
  const state = v ? String(v.state || 'unknown') : 'unavailable';
  const label = VAC_LABEL[state] || (state.charAt(0).toUpperCase() + state.slice(1).replace(/_/g, ' '));
  const battery = v ? vacuumBattery(id, v, ents) : null;
  const f = v && v.attrs && Number.isFinite(Number(v.attrs.features)) && Number(v.attrs.features) > 0 ? Number(v.attrs.features) : -1;
  const has = (bit) => f < 0 || (f & bit) === bit;
  const live = !!v && state !== 'unavailable' && state !== 'unknown';
  const cleaning = state === 'cleaning';
  return {
    state,
    label,
    battery,
    status: battery != null && live ? `${label} · ${battery}%` : label,
    cleaning,
    error: state === 'error',
    // One main button: Pause while it cleans, Start otherwise.
    primary: cleaning ? (has(F_PAUSE) ? 'pause' : null) : (has(F_START) ? 'start' : null),
    canPrimary: live,
    canDock: live && has(F_RETURN) && state !== 'docked' && state !== 'returning',
  };
}

export const VACUUM_SERVICES = { start: 'start', pause: 'pause', dock: 'return_to_base' };
export const VACUUM_OPTIMISTIC = { start: 'cleaning', pause: 'paused', dock: 'returning' };

const titled = (s) => String(s || '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

function numText(state, unit) {
  const n = Number(state);
  if (state === '' || state == null || !Number.isFinite(n)) return `${titled(state)}${unit ? ` ${unit}` : ''}`;
  const r = Math.abs(n) >= 100 || Number.isInteger(n) ? Math.round(n) : Math.round(n * 10) / 10;
  if (!unit) return String(r);
  return unit === '%' || unit === '°F' || unit === '°C' ? `${r}${unit === '%' ? '%' : '°'}` : `${r} ${unit}`;
}

const BINARY = {
  door: ['Open', 'Closed'], window: ['Open', 'Closed'], opening: ['Open', 'Closed'], garage_door: ['Open', 'Closed'],
  motion: ['Motion', 'Clear'], occupancy: ['Occupied', 'Clear'], presence: ['Home', 'Away'], moisture: ['Wet', 'Dry'],
  battery_charging: ['Charging', 'Not charging'], connectivity: ['Connected', 'Disconnected'], problem: ['Problem', 'OK'], running: ['Running', 'Off'],
  lock: ['Unlocked', 'Locked'], smoke: ['Smoke', 'Clear'], plug: ['Plugged in', 'Unplugged'],
};

// The text a read-only row shows: a sensor's value with its unit, a binary sensor in words, anything else by its state.
export function valueText(v) {
  if (!v) return 'Unavailable';
  const st = String(v.state);
  if (st === 'unavailable' || st === 'unknown') return 'Unavailable';
  const a = v.attrs || {};
  if (v.domain === 'binary_sensor') {
    const pair = BINARY[a.device_class] || ['On', 'Off'];
    return st === 'on' ? pair[0] : pair[1];
  }
  if (v.domain === 'lock') return st === 'locked' ? 'Locked' : st === 'unlocked' ? 'Unlocked' : titled(st);
  if (v.domain === 'sensor' || v.domain === 'number' || v.domain === 'input_number') return numText(st, a.unit_of_measurement);
  if (v.domain === 'person' || v.domain === 'device_tracker') return st === 'home' ? 'Home' : st === 'not_home' ? 'Away' : titled(st);
  return titled(st);
}

export function climateText(v) {
  if (!v) return 'Unavailable';
  const a = v.attrs || {};
  const mode = String(v.state || '');
  if (mode === 'unavailable' || mode === 'unknown') return 'Unavailable';
  const t = Number(a.temperature != null ? a.temperature : a.target);
  const cur = Number(a.current_temperature != null ? a.current_temperature : a.current);
  const parts = [titled(mode === 'heat_cool' ? 'Heat/Cool' : mode)];
  if (Number.isFinite(t)) parts.push(`${Math.round(t)}°`);
  else if (Number.isFinite(cur)) parts.push(`${Math.round(cur)}°`);
  return parts.join(' · ');
}

export function mediaText(v) {
  if (!v) return 'Unavailable';
  const st = String(v.state || '');
  const a = v.attrs || {};
  const title = a.title || a.media_title || '';
  if (st === 'playing') return title ? `Playing · ${title}` : 'Playing';
  if (st === 'paused') return title ? `Paused · ${title}` : 'Paused';
  if (st === 'off' || st === 'standby') return 'Off';
  if (st === 'unavailable' || st === 'unknown') return 'Unavailable';
  return titled(st);
}

export function coverText(v) {
  if (!v) return 'Unavailable';
  const st = String(v.state || '');
  const pos = v.attrs && Number(v.attrs.position != null ? v.attrs.position : v.attrs.current_position);
  if (st === 'open' && Number.isFinite(pos) && pos > 0 && pos < 100) return `Open · ${Math.round(pos)}%`;
  return titled(st);
}

// v2.9.172: the floor a room is on. Each floor reads one thermostat's (or sensor's) temperature, shown in the middle of the open room's photo.
export const FLOORS = [
  { key: 'main', label: 'Main Floor', entity: 'climate.main_floor' },
  { key: 'upstairs', label: 'Upstairs', entity: 'climate.upstairs' },
  { key: 'basement', label: 'Basement', entity: 'sensor.basement_sensor_temperature' },
];

// -> { label, text } with the whole-degree reading, or null when the room has no floor or the reading is missing, unknown or unavailable.
export function floorTemp(key, ents = {}) {
  const f = FLOORS.find((x) => x.key === key);
  const v = f && ents[f.entity];
  if (!v) return null;
  const raw = v.domain === 'climate' || String(f.entity).startsWith('climate.') ? (v.attrs || {}).current_temperature : v.state;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= -100 || n >= 200) return null;
  return { label: f.label, text: String(Math.round(n)) };
}

// v2.9.264: the temperature an open room shows: its own sensor (Settings > Rooms > Temperature, a Sonoff in the room), else its floor's.
// A sensor that is unavailable or reads nothing falls back to the floor too. -> { label, text, own } or null.
export function roomTemp(cfg, ents = {}, roomName = '') {
  const c = cfg || {};
  const id = typeof c.temp === 'string' ? c.temp : '';
  const v = id && ents[id];
  if (v) {
    const raw = id.startsWith('climate.') ? (v.attrs || {}).current_temperature : v.state;
    const n = raw === null || raw === undefined || raw === '' || typeof raw === 'boolean' ? NaN : Number(raw);
    if (Number.isFinite(n) && n > -100 && n < 200) return { label: roomName || 'Room', text: String(Math.round(n)), own: true };
  }
  const ft = floorTemp(c.floor, ents);
  return ft ? { ...ft, own: false } : null;
}
