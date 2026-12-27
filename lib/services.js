'use strict';
// Allowlist for POST /api/service. The UI can only call the domains/services listed here, on a
// single entity, with a fixed set of typed data fields. Everything else is rejected before it
// reaches Home Assistant.

const num = (min, max) => ({ t: 'num', min, max });
const str = (max = 120) => ({ t: 'str', max });
const bool = () => ({ t: 'bool' });
const pair = (a, b) => ({ t: 'pair', a, b });
const oneOf = (...values) => ({ t: 'enum', values });

const ENTITY_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/;

const onOff = (extra = {}) => ({
  turn_on: extra.turn_on || {},
  turn_off: extra.turn_off || {},
  toggle: {},
});

const ALLOWED = {
  light: onOff({
    turn_on: {
      brightness_pct: num(1, 100),
      color_temp_kelvin: num(1000, 12000),
      hs_color: pair(num(0, 360), num(0, 100)),
      transition: num(0, 300),
    },
    turn_off: { transition: num(0, 300) },
  }),
  switch: onOff(),
  input_boolean: onOff(),
  automation: { turn_on: {}, turn_off: {}, trigger: { skip_condition: bool() } },
  climate: {
    set_temperature: {
      temperature: num(-50, 150),
      target_temp_low: num(-50, 150),
      target_temp_high: num(-50, 150),
    },
    set_hvac_mode: { hvac_mode: str(24) },
    set_preset_mode: { preset_mode: str(24) },
    set_fan_mode: { fan_mode: str(24) },
  },
  cover: {
    open_cover: {},
    close_cover: {},
    stop_cover: {},
    set_cover_position: { position: num(0, 100) },
  },
  lock: { lock: {}, unlock: {} },
  media_player: {
    media_play_pause: {},
    media_play: {},
    media_pause: {},
    media_next_track: {},
    media_previous_track: {},
    volume_set: { volume_level: num(0, 1) },
    volume_mute: { is_volume_muted: bool() },
    select_source: { source: str(120) },
    select_sound_mode: { sound_mode: str(80) }, // v2.9.245: a receiver asset's sound modes
    turn_on: {},
    turn_off: {},
  },
  fan: {
    turn_on: { percentage: num(0, 100), preset_mode: str(40) },
    turn_off: {},
    set_percentage: { percentage: num(0, 100) },
    set_preset_mode: { preset_mode: str(40) },
    oscillate: { oscillating: bool() },
    set_direction: { direction: oneOf('forward', 'reverse') },
  },
  // v2.9.171: the Rooms panel's robot vacuum row (Start, Pause, Return to dock).
  vacuum: { start: {}, pause: {}, stop: {}, return_to_base: {} },
  scene: { turn_on: {} },
  script: { turn_on: {} },
  button: { press: {} },
  input_button: { press: {} },
  select: { select_option: { option: str(120) } },
  input_select: { select_option: { option: str(120) } },
  number: { set_value: { value: num(-1e6, 1e6) } },
  input_number: { set_value: { value: num(-1e6, 1e6) } },
};

function checkField(spec, v) {
  switch (spec.t) {
    case 'num': return typeof v === 'number' && Number.isFinite(v) && v >= spec.min && v <= spec.max;
    case 'str': return typeof v === 'string' && v.length > 0 && v.length <= spec.max;
    case 'bool': return typeof v === 'boolean';
    case 'enum': return spec.values.includes(v);
    case 'pair': return Array.isArray(v) && v.length === 2 && checkField(spec.a, v[0]) && checkField(spec.b, v[1]);
    default: return false;
  }
}

const fail = (status, error) => ({ ok: false, status, error });

// -> { ok: true, domain, service, entityId, payload } | { ok: false, status, error }
function validateServiceCall(body, isKnownEntity) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Invalid request');
  const { domain, service, entity_id: entityId } = body;
  const data = body.data === undefined ? {} : body.data;
  const extraTop = Object.keys(body).filter((k) => !['domain', 'service', 'entity_id', 'data'].includes(k));
  if (extraTop.length) return fail(400, 'Invalid request');
  if (typeof domain !== 'string' || typeof service !== 'string') return fail(400, 'Invalid request');
  if (!Object.prototype.hasOwnProperty.call(ALLOWED, domain)) return fail(403, 'Service not allowed');
  const services = ALLOWED[domain];
  if (!Object.prototype.hasOwnProperty.call(services, service)) return fail(403, 'Service not allowed');
  if (typeof entityId !== 'string' || !ENTITY_RE.test(entityId) || entityId.split('.')[0] !== domain) {
    return fail(400, 'Invalid entity');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'Invalid data');
  const fields = services[service];
  for (const [k, v] of Object.entries(data)) {
    if (!Object.prototype.hasOwnProperty.call(fields, k) || !checkField(fields[k], v)) return fail(400, 'Invalid data');
  }
  if (typeof isKnownEntity === 'function' && !isKnownEntity(entityId)) return fail(404, 'Unknown entity');
  return { ok: true, domain, service, entityId, payload: { ...data, entity_id: entityId } };
}

module.exports = { ALLOWED, validateServiceCall };
