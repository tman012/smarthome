'use strict';
// The Security popup's controls behind POST /api/security: lock or unlock a lock.* entity, arm or disarm an
// alarm_control_panel.* entity. The client names the entity; it must be a lock or alarm Home Assistant already has. A code, when
// the device wants one, is passed to Home Assistant in that one service call and nowhere else: it is not stored, not logged, not
// echoed in a response, and an error from Home Assistant is never repeated to the client.

const DEAD = new Set(['unavailable', 'unknown']);
const fail = (status, error) => ({ ok: false, status, error });

const SERVICE = {
  lock: ['lock', 'lock'],
  unlock: ['lock', 'unlock'],
  arm_home: ['alarm_control_panel', 'alarm_arm_home'],
  arm_away: ['alarm_control_panel', 'alarm_arm_away'],
  arm_night: ['alarm_control_panel', 'alarm_arm_night'],
  disarm: ['alarm_control_panel', 'alarm_disarm'],
};
const ENTITY = /^(lock|alarm_control_panel)\.[a-z0-9_]+$/;
const CODE = /^[\x21-\x7e]{1,16}$/;

// Checks an /api/security body. -> a clean request, or null.
function parseSecurity(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.some((k) => !['action', 'entity', 'code'].includes(k))) return null;
  const svc = Object.prototype.hasOwnProperty.call(SERVICE, body.action) ? SERVICE[body.action] : null;
  if (!svc || typeof body.entity !== 'string' || !ENTITY.test(body.entity) || body.entity.split('.')[0] !== svc[0]) return null;
  if (body.code !== undefined && (typeof body.code !== 'string' || !CODE.test(body.code))) return null;
  return { action: body.action, entity: body.entity, ...(body.code !== undefined ? { code: body.code } : {}) };
}

function createSecurity({ ha, log = console } = {}) {
  async function handle(req) {
    const st = ha.states.get(req.entity);
    if (!st) return fail(404, 'Not found');
    if (DEAD.has(st.state)) return fail(409, 'Unavailable');
    const [domain, service] = SERVICE[req.action];
    try {
      await ha.callService(domain, service, { entity_id: req.entity, ...(req.code !== undefined ? { code: req.code } : {}) });
      return { ok: true };
    } catch (e) {
      log.warn(`[security] ${req.action} on ${req.entity} was not accepted (${e && e.status ? e.status : 'error'})`);
      return fail(e && e.status === 503 ? 503 : 502, 'Home Assistant request failed');
    }
  }
  return { handle };
}

module.exports = { createSecurity, parseSecurity };
