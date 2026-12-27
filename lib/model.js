'use strict';
// Turns raw Home Assistant states + registries into the compact, client-safe model:
// areas (with a domain fallback) -> groups of entity ids, and one small view per entity.
const crypto = require('crypto');

// System-ish domains that are never useful as dashboard tiles.
const SYSTEM_DOMAINS = new Set([
  'conversation', 'tts', 'stt', 'wake_word', 'ai_task', 'zone', 'event', 'todo', 'calendar', 'update', 'tag', 'image',
  'assist_satellite', 'notify', 'persistent_notification',
]);

const DOMAIN_ORDER = [
  'light', 'switch', 'input_boolean', 'fan', 'climate', 'cover', 'lock', 'media_player', 'camera',
  'scene', 'script', 'automation', 'button', 'input_button', 'select', 'input_select', 'number', 'input_number',
  'sensor', 'binary_sensor',
];
const domainRank = (d) => { const i = DOMAIN_ORDER.indexOf(d); return i < 0 ? DOMAIN_ORDER.length : i; };

const DOMAIN_LABELS = {
  light: 'Lights', switch: 'Switches', input_boolean: 'Toggles', fan: 'Fans', climate: 'Climate', cover: 'Covers',
  lock: 'Locks', media_player: 'Media', camera: 'Cameras', scene: 'Scenes', script: 'Scripts', automation: 'Automations',
  button: 'Buttons', input_button: 'Buttons', select: 'Selectors', input_select: 'Selectors', number: 'Numbers',
  input_number: 'Numbers', sensor: 'Sensors', binary_sensor: 'Binary Sensors', person: 'People',
  device_tracker: 'Trackers', weather: 'Weather', sun: 'Sun', vacuum: 'Vacuums', humidifier: 'Humidifiers',
  water_heater: 'Water Heaters', alarm_control_panel: 'Alarms', siren: 'Sirens', valve: 'Valves', remote: 'Remotes',
  lawn_mower: 'Lawn Mowers', counter: 'Counters', timer: 'Timers', input_text: 'Text', input_datetime: 'Dates',
  text: 'Text', schedule: 'Schedules',
};
const GROUP_ALIAS = { input_select: 'select', input_number: 'number', input_button: 'button' };
const groupDomain = (d) => GROUP_ALIAS[d] || d;
const titleCase = (s) => s.replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
const domainLabel = (d) => DOMAIN_LABELS[d] || titleCase(d);

const pick = (src, keys) => {
  const out = {};
  for (const k of keys) if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
  return out;
};

const hasBit = (features, bit) => ((Number(features) || 0) & bit) !== 0;

const COLOR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);
const kelvin = (mireds) => (Number(mireds) > 0 ? Math.round(1e6 / Number(mireds)) : undefined);

const shortHash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 8);

function lightView(a) {
  const modes = Array.isArray(a.supported_color_modes) ? a.supported_color_modes : [];
  const out = pick(a, ['brightness', 'color_mode', 'hs_color', 'color_temp_kelvin']);
  out.modes = modes;
  const minK = a.min_color_temp_kelvin || kelvin(a.max_mireds) || 2000;
  const maxK = a.max_color_temp_kelvin || kelvin(a.min_mireds) || 6500;
  out.minK = minK; out.maxK = maxK;
  if (out.color_temp_kelvin === undefined && a.color_temp) out.color_temp_kelvin = kelvin(a.color_temp);
  out.caps = {
    dim: modes.some((m) => m !== 'onoff'),
    color: modes.some((m) => COLOR_MODES.has(m)),
    ct: modes.includes('color_temp'),
  };
  return out;
}

function climateView(a, features) {
  const out = pick(a, [
    'hvac_modes', 'hvac_action', 'current_temperature', 'temperature', 'target_temp_high', 'target_temp_low',
    'min_temp', 'max_temp', 'target_temp_step', 'current_humidity', 'preset_mode', 'preset_modes', 'fan_mode', 'fan_modes',
  ]);
  out.caps = {
    target: hasBit(features, 1) || a.temperature !== undefined,
    range: hasBit(features, 2) || a.target_temp_high !== undefined,
  };
  return out;
}

function coverView(a, features) {
  const out = pick(a, ['current_position', 'device_class']);
  const known = a.supported_features !== undefined;
  out.caps = {
    open: !known || hasBit(features, 1),
    close: !known || hasBit(features, 2),
    position: hasBit(features, 4) || (!known && a.current_position !== undefined),
    stop: hasBit(features, 8),
  };
  return out;
}

function mediaView(id, a, features, playing, paused = false) {
  const out = pick(a, [
    'media_title', 'media_artist', 'media_album_name', 'volume_level', 'is_volume_muted', 'source', 'source_list',
    'app_name', 'app_id', 'device_class', 'group_members', 'sound_mode', 'sound_mode_list',
  ]);
  const pic = a.entity_picture_local || a.entity_picture;
  if (pic) out.art = `/api/media/${id}?v=${shortHash(pic)}`;
  if (pic && a.hdmi_input !== undefined) out.scr = true; // the Android TV (ADB) integration's picture is a capture of the screen, not cover art
  out.caps = {
    pause: hasBit(features, 1) || hasBit(features, 16384),
    pauseBit: hasBit(features, 1),
    playBit: hasBit(features, 16384),
    prev: hasBit(features, 16),
    next: hasBit(features, 32),
    volume: hasBit(features, 4),
    mute: hasBit(features, 8),
    source: hasBit(features, 2048) && Array.isArray(a.source_list) && a.source_list.length > 0,
    power: hasBit(features, 128) || hasBit(features, 256),
  };
  // v2.9.245: a receiver's sound modes (Stereo, Dolby Surround, ...)
  if (hasBit(features, 65536) && Array.isArray(a.sound_mode_list) && a.sound_mode_list.length) out.caps.soundMode = true;
  if (hasBit(features, 131072)) out.caps.browse = true;
  if (hasBit(features, 512)) out.caps.playMedia = true;
  if (hasBit(features, 2)) out.caps.seek = true;
  if (hasBit(features, 32768)) out.caps.shuffle = true;
  if (hasBit(features, 262144)) out.caps.repeat = true;
  // Progress: `pos` is where the track is right now (the integration's position moved on by the time since it was written, while
  // playing), `dur` its length, both whole seconds. The page counts forward from the moment the event arrives.
  const dur = Number(a.media_duration);
  if (Number.isFinite(dur) && dur > 0 && dur < 86400) out.dur = Math.round(dur);
  const raw = Number(a.media_position);
  if (out.dur && Number.isFinite(raw) && raw >= 0) {
    const at = Date.parse(a.media_position_updated_at);
    const ahead = playing && Number.isFinite(at) ? Math.max(0, (Date.now() - at) / 1000) : 0;
    out.pos = Math.min(out.dur, Math.round(raw + ahead));
  }
  // Alexa Media Player can keep saying 'playing' with an old title long after the Echo went quiet. What is really live shows in
  // the position: `upd` is when the integration last wrote it (epoch ms), `age` how long ago that was in seconds, `rp` the raw position.
  // v2.9.186: a paused player carries its stamp too, so a pause by hand keeps the player (and its Play button) up for a minute
  // instead of closing it at once; a leftover paused title with an old stamp is still not music (age).
  if (playing || paused) {
    const upd = Date.parse(a.media_position_updated_at);
    if (Number.isFinite(upd)) { out.upd = upd; out.age = Math.max(0, Math.round((Date.now() - upd) / 1000)); }
    if (playing && Number.isFinite(raw) && raw >= 0) out.rp = raw;
  }
  if (typeof a.shuffle === 'boolean') out.shuffle = a.shuffle;
  if (a.repeat === 'off' || a.repeat === 'all' || a.repeat === 'one') out.repeat = a.repeat;
  return out;
}

function fanView(a, features) {
  const out = pick(a, ['percentage', 'percentage_step', 'oscillating', 'preset_mode']);
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes.map(text).filter(Boolean).slice(0, 12) : [];
  if (presets.length) out.preset_modes = presets;
  if (a.direction === 'forward' || a.direction === 'reverse') out.direction = a.direction;
  out.caps = { speed: hasBit(features, 1), oscillate: hasBit(features, 2) };
  if (hasBit(features, 4)) out.caps.direction = true;
  if (hasBit(features, 8) && presets.length) out.caps.preset = true;
  return out;
}

// Arm modes come from HA's AlarmControlPanelEntityFeature bits (1 home, 2 away, 4 night). code_format says a code is wanted, and
// code_arm_required (true unless HA says otherwise) says arming needs it too. The code itself is never in a state.
function alarmView(a, features) {
  const known = a.supported_features !== undefined;
  const out = { caps: { home: !known || hasBit(features, 1), away: !known || hasBit(features, 2), night: known && hasBit(features, 4) } };
  if (a.code_format) out.code_format = String(a.code_format).toLowerCase() === 'number' ? 'number' : 'text';
  if (a.code_arm_required === false) out.code_arm_required = false;
  return out;
}

const CAMERA_STREAM = 2;
const CAMERA_ON_OFF = 1;

// Capability attributes only. access_token and entity_picture carry HA's per-entity secret and are never copied.
const text = (v) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60) : '');

function cameraView(id, a, features) {
  const out = { cam: `/api/camera/${id}`, features: Number(features) || 0 };
  const brand = text(a.brand); const model = text(a.model_name || a.model); const fst = text(a.frontend_stream_type);
  if (brand) out.brand = brand;
  if (model) out.model = model;
  if (fst) out.fst = fst;
  out.caps = { stream: hasBit(features, CAMERA_STREAM), onoff: hasBit(features, CAMERA_ON_OFF) };
  return out;
}

// A light or fan whose entity_id attribute lists members is a group; the flag lets the UI leave it out of counts.
const withGroup = (out, a) => {
  if (Array.isArray(a.entity_id) && a.entity_id.length) { out.group = true; out.members = a.entity_id.filter((m) => typeof m === 'string').slice(0, 40); }
  return out;
};

function viewAttrs(id, domain, a, state) {
  const features = a.supported_features;
  switch (domain) {
    case 'light': return withGroup(lightView(a), a);
    case 'climate': return climateView(a, features);
    case 'cover': return coverView(a, features);
    case 'media_player': return mediaView(id, a, features, state === 'playing', state === 'paused');
    case 'fan': return withGroup(fanView(a, features), a);
    case 'lock': return { ...pick(a, ['device_class']), ...(a.code_format ? { code_format: 'text' } : {}) };
    case 'alarm_control_panel': return alarmView(a, features);
    case 'sensor': return pick(a, ['unit_of_measurement', 'device_class']);
    case 'binary_sensor': return pick(a, ['device_class']);
    case 'camera': return cameraView(id, a, features);
    case 'select': case 'input_select': return pick(a, ['options']);
    case 'number': case 'input_number': return pick(a, ['min', 'max', 'step', 'unit_of_measurement', 'mode']);
    case 'weather': return pick(a, ['temperature', 'temperature_unit', 'humidity', 'apparent_temperature', 'dew_point', 'pressure', 'pressure_unit',
      'wind_speed', 'wind_speed_unit', 'wind_bearing', 'wind_gust_speed', 'uv_index', 'visibility', 'visibility_unit', 'cloud_coverage', 'precipitation_unit']);
    case 'sun': return pick(a, ['next_rising', 'next_setting']);
    case 'vacuum': {
      const out = pick(a, ['status', 'fan_speed']);
      if (Number.isFinite(Number(a.battery_level))) out.battery = Math.round(Number(a.battery_level));
      if (Number.isFinite(Number(features))) out.features = Number(features);
      return out;
    }
    case 'person': case 'device_tracker': return pick(a, ['source_type']);
    case 'switch': case 'input_boolean': return pick(a, ['device_class']);
    case 'automation': case 'script': {
      const out = pick(a, ['device_class', 'mode']);
      if (Number.isFinite(Number(a.current))) out.current = Number(a.current);
      if (typeof a.last_triggered === 'string' && a.last_triggered) out.last_triggered = a.last_triggered;
      return out;
    }
    default: return pick(a, ['unit_of_measurement', 'device_class']);
  }
}

function areaPrefixStrip(name, areaName) {
  if (!areaName) return name;
  const p = areaName.toLowerCase() + ' ';
  if (name.toLowerCase().startsWith(p) && name.length > p.length) return name.slice(p.length).trim();
  return name;
}

// reg: entity registry entry or undefined; returns a view, or null when the entity is never shown
function makeView(state, reg, devicesById, areasById, mainOf) {
  const id = state.entity_id;
  const domain = id.split('.')[0];
  if (SYSTEM_DOMAINS.has(domain)) return null;
  if (reg && reg.disabled_by) return null;
  const a = state.attributes || {};
  const hidden = !!(reg && (reg.hidden_by || reg.entity_category));
  let areaId = (reg && reg.area_id) || null;
  if (!areaId && reg && reg.device_id && devicesById.has(reg.device_id)) areaId = devicesById.get(reg.device_id).area_id || null;
  if (areaId && !areasById.has(areaId)) areaId = null;
  const areaName = areaId ? areasById.get(areaId).name : null;
  const rawName = a.friendly_name || (reg && (reg.name || reg.original_name)) || id.split('.')[1].replace(/_/g, ' ');
  const view = {
    id,
    domain,
    name: areaPrefixStrip(String(rawName), areaName),
    state: String(state.state),
    attrs: viewAttrs(id, domain, a, String(state.state)),
  };
  if (domain === 'media_player' && reg && reg.device_id) view.dev = reg.device_id; // lets the TV cards tell two entities of one device from two devices
  if ((domain === 'light' || domain === 'fan' || domain === 'climate') && view.name !== String(rawName)) view.full = String(rawName);
  // Plugs keep the area-stripped name everywhere else; the Christmas Lights room shows Home Assistant's whole name.
  else if (domain === 'switch' && view.name !== String(rawName)) view.fname = String(rawName);
  else if ((domain === 'automation' || domain === 'script') && view.name !== String(rawName)) view.full = String(rawName);
  if (hidden) view.hidden = true;
  // Kasa (TP-Link) plugs: the Christmas Lights room lists them as controller power switches (public/js/xmas-model.js).
  if (domain === 'switch' && reg && reg.platform === 'tplink') view.plat = 'tplink';
  // WLED controller with a Main light (the master for all its segments): the Christmas Lights room uses it for power and on/off.
  if (domain === 'light' && reg && reg.platform === 'wled' && mainOf) {
    // A controller's own light (not its Main or a Segment n light): the Christmas Lights room discovers every WLED controller by this.
    if (reg.original_name !== 'Main' && !/^Segment \d+$/.test(String(reg.original_name || ''))) view.plat = 'wled';
    const m = mainOf(reg, 'Main');
    if (m && m !== id) view.main = m;
    const pr = mainOf(reg, 'Preset', 'select');
    if (pr) view.preset = pr;
  }
  return { view, areaId };
}

// Entity registry: a WLED device's own sibling entity by its original name ("Main" light, "Preset" select), found by device,
// never by entity id (HA numbers and renames ids: the Left Roof's Main is light.office_main, the Office's light.office_office_main).
function mainFinder(entities) {
  let by = null;
  return (reg, label = 'Main', domain = 'light') => {
    if (!reg.device_id || (reg.original_name || reg.name) === label) return '';
    if (!by) {
      by = new Map();
      for (const e of entities || []) if (e.platform === 'wled' && e.device_id && !e.disabled_by) by.set(`${e.device_id}|${e.original_name}|${String(e.entity_id).split('.')[0]}`, e.entity_id);
    }
    return by.get(`${reg.device_id}|${label}|${domain}`) || '';
  };
}

function sortIds(ids, views) {
  return ids.sort((x, y) => {
    const a = views[x]; const b = views[y];
    return domainRank(a.domain) - domainRank(b.domain)
      || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
  });
}

// input: { states: [...], areas: [...], devices: [...], entities: [...] (registry), config?: {...} }
function buildModel(input) {
  const areasById = new Map((input.areas || []).map((x) => [x.area_id, x]));
  const devicesById = new Map((input.devices || []).map((x) => [x.id, x]));
  const regById = new Map((input.entities || []).map((x) => [x.entity_id, x]));
  const views = {};
  const areaOf = {};
  const mainOf = mainFinder(input.entities);
  for (const st of input.states || []) {
    const made = makeView(st, regById.get(st.entity_id), devicesById, areasById, mainOf);
    if (!made) continue;
    views[st.entity_id] = made.view;
    areaOf[st.entity_id] = made.areaId;
  }
  const byGroup = new Map();
  for (const id of Object.keys(views)) {
    const areaId = areaOf[id];
    const gd = groupDomain(views[id].domain);
    const key = areaId ? `area:${areaId}` : `domain:${gd}`;
    if (!byGroup.has(key)) {
      byGroup.set(key, areaId
        ? { key, kind: 'area', name: areasById.get(areaId).name, ...(areasById.get(areaId).icon ? { icon: areasById.get(areaId).icon } : {}), ids: [], hiddenIds: [] }
        : { key, kind: 'domain', name: domainLabel(gd), domain: gd, ids: [], hiddenIds: [] });
    }
    byGroup.get(key)[views[id].hidden ? 'hiddenIds' : 'ids'].push(id);
  }
  // Every Home Assistant area is a room, also one with nothing in it yet or only a TV (v2.9.116): an area no entity is filed under still gets its (empty) group.
  for (const a of input.areas || []) {
    const key = `area:${a.area_id}`;
    if (a && a.area_id && !byGroup.has(key)) byGroup.set(key, { key, kind: 'area', name: a.name || a.area_id, ...(a.icon ? { icon: a.icon } : {}), ids: [], hiddenIds: [] });
  }
  const groups = [...byGroup.values()];
  for (const g of groups) { sortIds(g.ids, views); sortIds(g.hiddenIds, views); }
  groups.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'area' ? -1 : 1;
    if (a.kind === 'area') return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    return domainRank(a.domain) - domainRank(b.domain) || a.name.localeCompare(b.name);
  });
  return { groups, entities: views };
}

// Holds the live inputs and the last built model; reports what changed on each state event.
class Model {
  constructor() {
    this.states = new Map();
    this.registry = { areas: [], devices: [], entities: [] };
    this.config = {};
    this.built = { groups: [], entities: {} };
    this.json = new Map();
  }

  rebuild() {
    this.built = buildModel({ states: [...this.states.values()], ...this.registry });
    this.json = new Map(Object.entries(this.built.entities).map(([id, v]) => [id, JSON.stringify(v)]));
    return this.built;
  }

  setRegistries(reg) { this.registry = { ...this.registry, ...reg }; }
  setConfig(cfg) { this.config = cfg || {}; }
  setStates(list) { this.states = new Map(list.map((s) => [s.entity_id, s])); }

  // -> { type: 'none' } | { type: 'update', view } | { type: 'rebuild' }
  applyChange(entityId, newState) {
    if (!newState) {
      if (this.states.delete(entityId) && this.json.has(entityId)) { this.rebuild(); return { type: 'rebuild' }; }
      return { type: 'none' };
    }
    const isNew = !this.states.has(entityId);
    this.states.set(entityId, newState);
    if (isNew) {
      this.rebuild();
      return this.json.has(entityId) ? { type: 'rebuild' } : { type: 'none' };
    }
    if (!this.json.has(entityId)) return { type: 'none' };
    const regById = new Map(this.registry.entities.map((x) => [x.entity_id, x]));
    const devicesById = new Map(this.registry.devices.map((x) => [x.id, x]));
    const areasById = new Map(this.registry.areas.map((x) => [x.area_id, x]));
    const made = makeView(newState, regById.get(entityId), devicesById, areasById, mainFinder(this.registry.entities));
    if (!made) return { type: 'none' };
    const js = JSON.stringify(made.view);
    if (js === this.json.get(entityId)) return { type: 'none' };
    this.json.set(entityId, js);
    this.built.entities[entityId] = made.view;
    return { type: 'update', view: made.view };
  }

  has(entityId) { return Object.prototype.hasOwnProperty.call(this.built.entities, entityId); }

  snapshot() {
    const cfg = this.config || {};
    return {
      groups: this.built.groups,
      entities: this.built.entities,
      config: { tempUnit: (cfg.unit_system && cfg.unit_system.temperature) || '°F' },
    };
  }
}

module.exports = { Model, buildModel, makeView, domainLabel, SYSTEM_DOMAINS };
