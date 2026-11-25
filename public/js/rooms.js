import { ROOM_DOMAINS } from './layout.js';

// Rooms found in Home Assistant with the entities that belong in a room view, minus anything in `shown`.
// The side panel will use this; Home itself ends at Kitchen.
export function discoverRooms(groups, entities, shown = new Set()) {
  const out = [];
  for (const g of groups) {
    if (g.key === 'area:kitchen') continue;
    const ids = g.ids.filter((id) => {
      const v = entities[id];
      return !shown.has(id) && v && ROOM_DOMAINS.has(v.domain) && !(v.domain === 'media_player' && v.state === 'unavailable');
    });
    if (!ids.length) continue;
    out.push({ key: g.key, name: g.name, ids });
  }
  return out;
}

// ---- Home: the room on the wall plate -------------------------------------------------------------------------------------

export const MAX_GANGS = 4;
export const DEFAULT_ROOM = 'kitchen';

export const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const isSwitchable = (v, domain) => !!v && v.domain === domain && !(v.attrs && v.attrs.group) && !v.hidden;

// The default plate for a Home Assistant area: its lights (dimmers marked), then its fans.
function areaSwitches(group, entities) {
  const ids = group ? [...group.ids] : [];
  const lights = ids.filter((id) => isSwitchable(entities[id], 'light'));
  const fans = ids.filter((id) => isSwitchable(entities[id], 'fan'));
  return [...lights, ...fans].map((id) => ({ entity: id }));
}

function areaAll(group, entities) {
  const ids = group ? [...group.ids] : [];
  const lights = ids.filter((id) => isSwitchable(entities[id], 'light'));
  const fans = ids.filter((id) => isSwitchable(entities[id], 'fan'));
  const switches = ids.filter((id) => isSwitchable(entities[id], 'switch'));
  return [...lights, ...fans, ...switches];
}

function customized(block) {
  return !!(block && ((block.hidden && block.hidden.length) || (block.order && block.order.length)));
}

function switchesFor(key, group, cfg, entities, st) {
  const block = (st.entities && st.entities[key]) || {};
  const fallback = (cfg.switches && cfg.switches.length ? cfg.switches : areaSwitches(group, entities));
  if (!customized(block)) return fallback.slice(0, MAX_GANGS);
  const fromFile = cfg.switches || [];
  const byId = new Map(fromFile.map((s) => [s.entity, s]));
  const known = new Set([...fromFile.map((s) => s.entity), ...areaAll(group, entities)]);
  const hide = new Set(block.hidden || []);
  let visible;
  if (block.order && block.order.length) {
    visible = block.order.filter((id) => known.has(id) && !hide.has(id));
  } else {
    visible = fallback.map((s) => s.entity).filter((id) => !hide.has(id));
  }
  return visible.slice(0, MAX_GANGS).map((id) => byId.get(id) || { entity: id });
}

const areaKey = (g) => slug(g.key.slice(5));

// Every room a panel can show: each Home Assistant area that has something for the plate, plus each room named in rooms.json.
// -> [{ key, name, switches, scene }]: the rooms named in rooms.json first, in file order, then the other areas in Home Assistant's order.
export function roomChoices({ groups = [], entities = {}, rooms = {}, settings } = {}) {
  const st = (settings && settings.rooms) || { order: [], hidden: [], entities: {} };
  const hiddenRooms = new Set(st.hidden || []);
  const out = []; const seen = new Set();
  for (const g of groups) {
    if (g.kind !== 'area') continue;
    const key = areaKey(g);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (hiddenRooms.has(key)) continue;
    const cfg = rooms[key] || {};
    const switches = switchesFor(key, g, cfg, entities, st);
    if (!switches.length) continue;
    out.push({ key, name: cfg.name || g.name, area: g.name, switches, scene: cfg.scene || null });
  }
  for (const [key, cfg] of Object.entries(rooms)) {
    if (seen.has(key) || !cfg.switches || !cfg.switches.length) continue;
    seen.add(key);
    if (hiddenRooms.has(key)) continue;
    const switches = switchesFor(key, null, cfg, entities, st);
    if (!switches.length) continue;
    out.push({ key, name: cfg.name || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), switches, scene: cfg.scene || null });
  }
  const order = (st.order && st.order.length) ? st.order : Object.keys(rooms);
  const rank = (r) => { const i = order.indexOf(r.key); return i < 0 ? order.length : i; };
  return out.map((r, i) => [r, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

const find = (choices, want) => {
  const w = slug(want);
  return w ? choices.find((c) => c.key === w || slug(c.name) === w) || null : null;
};

// The room Home shows: ?room=, then the choice saved on this panel, then HOME_ROOM from the server, then Kitchen. A name that
// matches no room is skipped, so a stale saved choice never leaves the plate empty. -> the choice, or null with no rooms at all.
export function resolveRoom({ query, saved, homeRoom, choices }) {
  for (const want of [query, saved, homeRoom, DEFAULT_ROOM]) { const hit = find(choices, want); if (hit) return hit; }
  return choices[0] || null;
}

// A paddle label is Home Assistant's own name for the entity. When it starts with the room's name as a whole word, that word is
// dropped ("Kitchen Island Lights" on the Kitchen panel reads "Island Lights"); any other name is shown exactly.
export function stripRoom(name, ...rooms) {
  const n = String(name == null ? '' : name).trim();
  for (const r of rooms) {
    const p = String(r || '').trim().toLowerCase();
    if (p && n.length > p.length + 1 && n.toLowerCase().startsWith(`${p} `)) return n.slice(p.length + 1).trim();
  }
  return n;
}

const humanize = (id) => id.split('.')[1].replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// The gangs of one room, ready to draw: { id, kind: 'light'|'fan', label, dimmer, speeds }. A gang whose entity Home Assistant
// does not have still gets a (faded) paddle, so a wrong id in rooms.json shows up instead of disappearing.
export function gangsOf(room, entities) {
  if (!room) return [];
  return room.switches.slice(0, MAX_GANGS).map((s) => {
    const v = entities[s.entity] || null;
    const kind = s.entity.startsWith('fan.') ? 'fan' : s.entity.startsWith('switch.') ? 'switch' : 'light';
    const caps = (v && v.attrs && v.attrs.caps) || {};
    return {
      id: s.entity, kind, label: s.label || stripRoom((v && (v.full || v.name)) || humanize(s.entity), room.name, room.area),
      dimmer: kind === 'light' && (s.dimmer === true || !!caps.dim),
      speeds: kind === 'fan' ? s.speeds || null : null,
    };
  });
}

export const WHOLE_ROOM_ID = 'whole_room';

// The gangs drawn on a room's plate: Whole Room first when the room has at least one enabled light, then the room's
// own switches. Whole Room controls only those lights (never fans or switches).
export function plateGangs(room, entities) {
  const gangs = gangsOf(room, entities);
  const lights = gangs.filter((g) => g.kind === 'light');
  if (!lights.length) return gangs;
  return [{
    id: WHOLE_ROOM_ID,
    kind: 'light',
    label: 'Whole Room',
    dimmer: lights.some((g) => g.dimmer),
    speeds: null,
    whole: true,
    members: lights.map((g) => g.id),
  }, ...gangs];
}
