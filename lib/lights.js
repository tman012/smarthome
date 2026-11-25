'use strict';
// The Lights group behind POST /api/lights (the Lights pill). Which lights it controls, in order:
//   1. LIGHTS_GROUP_ENTITY, when it names an existing light.* entity;
//   2. a whole-house light group found in Home Assistant: a light.* whose entity_id attribute lists several lights and whose id
//      or name says all, house, home or whole (a room's group, named for its room, is never picked);
//   3. the Kitchen light group: a light.* group that is plainly the Kitchen's (id or name says kitchen, every member a Kitchen
//      light), else a virtual group of exactly the members below (config, not discovery).
// Lights only, light.turn_on and light.turn_off only; the client sends an action and a number, never an entity id.
const KITCHEN_LIGHTS = ['light.kitchen_table_light', 'light.kitchen_island_lights'];

const DEAD = new Set(['unavailable', 'unknown']);
const fail = (status, error) => ({ ok: false, status, error });
const GOOD = { ok: true };

const says = (id, st) => /kitchen/i.test(id) || /kitchen/i.test(String((st && st.attributes && st.attributes.friendly_name) || ''));
const members = (st) => (st && st.attributes && Array.isArray(st.attributes.entity_id) ? st.attributes.entity_id.filter((m) => typeof m === 'string') : []);
const modes = (st) => (st && st.attributes && Array.isArray(st.attributes.supported_color_modes) ? st.attributes.supported_color_modes : []);
const dims = (st) => modes(st).some((m) => m !== 'onoff' && m !== 'unknown');
const temps = (st) => modes(st).includes('color_temp');
const colors = (st) => modes(st).some((m) => ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(m));

const WHOLE_HOME = /\b(all|house|home|whole)\b/i;
const words = (s) => String(s || '').replace(/[_\s]+/g, ' ');
const lightsIn = (st) => members(st).filter((m) => m.startsWith('light.'));

// A group's members as far as Home Assistant lists them; the group entity itself is what gets controlled.
const asGroup = (get, id) => ({ group: id, members: lightsIn(get(id)).filter((m) => get(m)) });

// A whole-house group: several lights listed, and a name that means the whole house. Room groups never qualify.
function detectWholeHome(get, ids) {
  const found = ids.filter((id) => id.startsWith('light.')).filter((id) => {
    const st = get(id);
    return lightsIn(st).length >= 2 && (WHOLE_HOME.test(words(id.slice(6))) || WHOLE_HOME.test(words(st.attributes && st.attributes.friendly_name)));
  });
  found.sort((a, b) => lightsIn(get(b)).length - lightsIn(get(a)).length || a.localeCompare(b));
  return found[0] || null;
}

// -> { group: entity id | null, members: ids, source } from raw HA states (a Map or an object keyed by id).
// source: 'env' | 'detected' | 'kitchen' | 'virtual'.
function resolveLights(states, { lights = KITCHEN_LIGHTS, groupEntity = '' } = {}) {
  const get = (id) => (states instanceof Map ? states.get(id) : states[id]);
  const ids = states instanceof Map ? [...states.keys()] : Object.keys(states);
  const env = String(groupEntity || '').trim();
  if (/^light\.[a-z0-9_]+$/.test(env) && get(env)) return { ...asGroup(get, env), source: 'env' };
  const whole = detectWholeHome(get, ids);
  if (whole) return { ...asGroup(get, whole), source: 'detected' };
  return resolveKitchen(states, lights);
}

function resolveKitchen(states, lights = KITCHEN_LIGHTS) {
  const get = (id) => (states instanceof Map ? states.get(id) : states[id]);
  const ids = states instanceof Map ? [...states.keys()] : Object.keys(states);
  for (const id of ids.filter((i) => i.startsWith('light.')).sort()) {
    const st = get(id);
    const list = members(st);
    if (!list.length || !says(id, st)) continue;
    if (list.every((m) => m.startsWith('light.') && says(m, get(m)))) return { group: id, members: list.filter((m) => get(m)), source: 'kitchen' };
  }
  return { group: null, members: lights.filter((m) => get(m)), source: 'virtual' };
}

// Checks an /api/lights body. -> a clean request, or null.
function parseLights(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort().join();
  const int = (v, lo, hi) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  switch (body.action) {
    case 'power': return keys === 'action,on' && typeof body.on === 'boolean' ? { action: 'power', on: body.on } : null;
    case 'brightness': return keys === 'action,pct' && int(body.pct, 1, 100) ? { action: 'brightness', pct: body.pct } : null;
    case 'color_temp': return keys === 'action,kelvin' && int(body.kelvin, 1000, 12000) ? { action: 'color_temp', kelvin: body.kelvin } : null;
    case 'color':
      return keys === 'action,hs' && Array.isArray(body.hs) && body.hs.length === 2 && typeof body.hs[0] === 'number' && typeof body.hs[1] === 'number'
        && body.hs[0] >= 0 && body.hs[0] <= 360 && body.hs[1] >= 0 && body.hs[1] <= 100 ? { action: 'color', hs: [Math.round(body.hs[0]), Math.round(body.hs[1])] } : null;
    default: return null;
  }
}

function createLights({ ha, log = console, lights = KITCHEN_LIGHTS, groupEntity = '' } = {}) {
  const svc = (service, data) => ha.callService('light', service, data);
  const env = String(groupEntity || '').trim();
  if (env && !/^light\.[a-z0-9_]+$/.test(env)) log.warn('[lights] LIGHTS_GROUP_ENTITY is not a light entity id; ignoring it');
  let warned = false;
  const resolve = () => {
    const r = resolveLights(ha.states, { lights, groupEntity: env });
    if (env && r.source !== 'env' && /^light\.[a-z0-9_]+$/.test(env) && !warned) { warned = true; log.warn(`[lights] LIGHTS_GROUP_ENTITY ${env} does not exist in Home Assistant; using ${r.source === 'detected' ? 'the detected house group' : 'the Kitchen group'}`); }
    return r;
  };

  async function handle(req) {
    const { group, members: list } = resolve();
    const live = list.filter((m) => !DEAD.has((ha.states.get(m) || {}).state));
    if (!group && !live.length) return fail(409, 'Unavailable');
    if (group && DEAD.has((ha.states.get(group) || {}).state) && !live.length) return fail(409, 'Unavailable');
    try {
      if (req.action === 'power') {
        if (group) await svc(req.on ? 'turn_on' : 'turn_off', { entity_id: group });
        else await Promise.all(live.map((m) => svc(req.on ? 'turn_on' : 'turn_off', { entity_id: m })));
        return GOOD;
      }
      const need = { brightness: dims, color_temp: temps, color: colors }[req.action];
      const data = { brightness: { brightness_pct: req.pct }, color_temp: { color_temp_kelvin: req.kelvin }, color: { hs_color: req.hs } }[req.action];
      if (group) {
        const st = ha.states.get(group);
        if (!need(st) && !live.some((m) => need(ha.states.get(m)))) return fail(409, 'Not supported');
        await svc('turn_on', { entity_id: group, ...data });
        return GOOD;
      }
      const targets = live.filter((m) => need(ha.states.get(m)));
      if (!targets.length) return fail(409, 'Not supported');
      await Promise.all(targets.map((m) => svc('turn_on', { entity_id: m, ...data })));
      return GOOD;
    } catch (e) {
      log.warn(`[lights] ${req.action} failed: ${ha.redact ? ha.redact(e.message) : e.message}`);
      return fail(e.status === 503 ? 503 : 502, 'Home Assistant request failed');
    }
  }

  return { handle, resolve };
}

module.exports = { createLights, parseLights, resolveLights, resolveKitchen, KITCHEN_LIGHTS };
