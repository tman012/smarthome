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

module.exports = { LEAVING_SERVICES, LEAVING_DOMAINS, leavingPlan };
