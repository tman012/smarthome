'use strict';
// v2.9.172: the Leaving button. Settings holds the list; this decides what turning each kind of entity "off" means and which of
// them need doing at all (a light that is already off is left alone). Nothing outside the saved list can be reached.

// domain -> the Home Assistant service that puts it away. Lights, switches, fans, toggles, media players (TVs) and remotes turn off,
// a cover closes, a lock locks.
const LEAVING_SERVICES = {
  light: 'turn_off', switch: 'turn_off', fan: 'turn_off', input_boolean: 'turn_off', media_player: 'turn_off', remote: 'turn_off',
  cover: 'close_cover', lock: 'lock',
};
const LEAVING_DOMAINS = Object.keys(LEAVING_SERVICES);
const DONE = {
  light: ['off'], switch: ['off'], fan: ['off'], input_boolean: ['off'], media_player: ['off', 'standby'], remote: ['off'],
  cover: ['closed', 'closing'], lock: ['locked', 'locking'],
};

const domainOf = (id) => String(id || '').split('.')[0];

// ids: the saved list; entities: the model's views by id. -> [{ domain, service, id }] to send, in list order.
function leavingPlan(ids, entities) {
  const out = [];
  const seen = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    const domain = domainOf(id);
    const service = LEAVING_SERVICES[domain];
    const v = entities && entities[id];
    if (!service || !v || seen.has(id)) continue;
    seen.add(id);
    const st = String(v.state);
    if (st === 'unavailable' || st === 'unknown') continue;
    if ((DONE[domain] || []).includes(st)) continue;
    out.push({ domain, service, id });
  }
  return out;
}


// The Leaving keypad code is stored as a scrypt hash (salt + hash, hex). The plaintext never
// lives in settings.json or goes out on the API; only a 4-digit string from Settings or the keypad
// is accepted, and only on the server.
const crypto = require('crypto');
const CODE_RE = /^\d{4}$/;
const SALT_RE = /^[0-9a-f]{32}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function validStored(rec) {
  return !!(rec && SALT_RE.test(rec.salt) && HASH_RE.test(rec.hash));
}

function hashLeavingCode(code) {
  if (!CODE_RE.test(String(code || ''))) return null;
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(code), salt, 32, SCRYPT);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyLeavingCode(code, stored) {
  const dummy = { salt: '00'.repeat(16), hash: '00'.repeat(32) };
  const rec = validStored(stored) ? stored : dummy;
  const okFormat = typeof code === 'string' && CODE_RE.test(code);
  const probe = okFormat ? code : '0000';
  let actual;
  try { actual = crypto.scryptSync(probe, Buffer.from(rec.salt, 'hex'), 32, SCRYPT); }
  catch { return false; }
  const expected = Buffer.from(rec.hash, 'hex');
  const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  return !!(validStored(stored) && okFormat && match);
}

function publicLeaving(leaving) {
  const src = leaving && typeof leaving === 'object' && !Array.isArray(leaving) ? leaving : {};
  const entities = Array.isArray(src.entities) ? src.entities.slice() : [];
  return { entities, codeSet: validStored(src) };
}

module.exports = { LEAVING_SERVICES, LEAVING_DOMAINS, leavingPlan, CODE_RE, hashLeavingCode, verifyLeavingCode, validStored, publicLeaving };

