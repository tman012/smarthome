'use strict';
// "All Off" on the Lights and Fans lists: the one place that decides which entities a bulk turn-off may touch.
const BULK_DOMAINS = new Set(['light', 'fan', 'switch']);

const domainOf = (id) => id.split('.')[0];

// -> [{ domain, ids }] of the entities currently on that `scope` turns off. entities: the model's views by id.
function bulkTargets(scope, entities) {
  let ids;
  if (scope === 'lights' || scope === 'fans') {
    const domain = scope === 'lights' ? 'light' : 'fan';
    ids = Object.keys(entities).filter((id) => domainOf(id) === domain && !(entities[id].attrs && entities[id].attrs.group));
  } else return null;
  const on = ids.filter((id) => entities[id] && entities[id].state === 'on');
  const out = [];
  for (const id of on) {
    const domain = domainOf(id);
    let g = out.find((x) => x.domain === domain);
    if (!g) { g = { domain, ids: [] }; out.push(g); }
    g.ids.push(id);
  }
  return out;
}

module.exports = { BULK_DOMAINS, bulkTargets };
