import { ROOM_DOMAINS } from './layout.js';
import { awayIds } from './xmas-model.js';

// v2.9.250: a light's place on the photo counts only while the light is in the room (Main or its own row). One taken out of the room
// kept its place and went on lighting the photo, though Settings no longer showed it (the Living Room's WLED strip on the chandelier).
const inRoom = (saved, id) => ((saved.main && saved.main.lights) || []).includes(id) || (saved.items || []).some((x) => x && x.id === id);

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

// A plate holds up to eight switches (plus Whole Room). Before Settings were seeded (v2.9.83) it held four.
export const MAX_GANGS = 8;
const LEGACY_GANGS = 4;
export const DEFAULT_ROOM = 'kitchen';
export const WHOLE_LABEL = 'Main';

export const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const isSwitchable = (v, domain) => !!v && v.domain === domain && !(v.attrs && v.attrs.group) && !v.hidden;

// The default plate for a Home Assistant area: its lights (dimmers marked), then its fans.
function areaSwitches(group, entities) {
  const ids = group ? [...group.ids] : [];
  const lights = ids.filter((id) => isSwitchable(entities[id], 'light'));
  const fans = ids.filter((id) => isSwitchable(entities[id], 'fan'));
  return [...lights, ...fans].map((id) => ({ entity: id }));
}

// Everything in an area that can be a paddle: its lights, then fans, then switches (never groups or entities Home Assistant hides).
export function plateEligible(group, entities) {
  const ids = group ? [...group.ids] : [];
  const lights = ids.filter((id) => isSwitchable(entities[id], 'light'));
  const fans = ids.filter((id) => isSwitchable(entities[id], 'fan'));
  const switches = ids.filter((id) => isSwitchable(entities[id], 'switch'));
  return [...lights, ...fans, ...switches];
}
const areaAll = plateEligible;

// Seeded rooms: the area's paddles plus the ones added to the room in Settings. -> ids
export function roomPool(group, block, entities) {
  const ids = plateEligible(group, entities);
  for (const id of (block && block.added) || []) if (!ids.includes(id)) ids.push(id);
  return ids;
}

// The pool in Settings order; anything Settings has never seen (new in Home Assistant) follows, in Home Assistant's order.
export function orderedPool(pool, block) {
  const inPool = new Set(pool);
  const order = ((block && block.order) || []).filter((id) => inPool.has(id));
  const seen = new Set(order);
  return [...order, ...pool.filter((id) => !seen.has(id))];
}

function customized(block) {
  return !!(block && ((block.hidden && block.hidden.length) || (block.order && block.order.length)));
}

// Before v2.9.83: rooms.json first, the area's lights and fans otherwise, at most four.
function legacySwitches(key, group, cfg, entities, st) {
  const block = (st.entities && st.entities[key]) || {};
  const fallback = (cfg.switches && cfg.switches.length ? cfg.switches : areaSwitches(group, entities));
  if (!customized(block)) return fallback.slice(0, LEGACY_GANGS);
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
  return visible.slice(0, LEGACY_GANGS).map((id) => byId.get(id) || { entity: id });
}

// Seeded: the room's pool in Settings order minus what Settings turned off. New entities show.
function seededSwitches(key, group, cfg, entities, st) {
  const block = (st.entities && st.entities[key]) || {};
  const byId = new Map((cfg.switches || []).map((s) => [s.entity, s]));
  const hide = new Set(block.hidden || []);
  return orderedPool(roomPool(group, block, entities), block).filter((id) => !hide.has(id)).slice(0, MAX_GANGS).map((id) => byId.get(id) || { entity: id });
}

const kindOf = (id) => (id.startsWith('fan.') ? 'fan' : id.startsWith('switch.') ? 'switch' : 'light');

// Whole Room: the room's paddled lights by default; Settings can leave some out or add other lights and switches of the room.
export function wholeOf(block, switches, pool) {
  const w = (block && block.whole) || {};
  const shown = switches.map((s) => s.entity).filter((id) => kindOf(id) === 'light');
  const ex = new Set(w.exclude || []);
  const ok = new Set((pool || []).filter((id) => kindOf(id) !== 'fan'));
  const members = shown.filter((id) => !ex.has(id));
  for (const id of w.include || []) if (ok.has(id) && !ex.has(id) && !members.includes(id)) members.push(id);
  return { label: w.label || WHOLE_LABEL, members };
}

// ---- v2.9.171: the Rooms panel list ------------------------------------------------------------------------------------------
// Each room shows Main (its lights together) and then a list of any Home Assistant entities, each with an optional name. Saved in
// settings.rooms.config once seeded (settings.rooms.v3). A room Settings has no list for yet gets the same default the seed writes:
// Main over the room's Main lights of before, then its fans, then the robot vacuum in its area (the vacuum itself, never the dock).
const MAIN_RE = /^(light|switch)\.[a-z0-9_]+$/;
export const isMainId = (id) => MAIN_RE.test(String(id || ''));
// Puts a light on a room's Main or takes it off. Off Main it stays in the room, in its list, with its own switch.
export function setMainLight(c, id, on) {
  c.main = c.main || { label: '', lights: [] };
  c.main.lights = (c.main.lights || []).filter((x) => x !== id);
  c.items = c.items || [];
  if (on) { c.items = c.items.filter((x) => x.id !== id); c.main.lights.push(id); } else if (!c.items.some((x) => x.id === id)) c.items.push({ id });
  return c;
}
const isMainLabel = (s) => String(s || '').trim().toLowerCase() === WHOLE_LABEL.toLowerCase();

export function defaultRoomConfig(room, group, entities = {}) {
  const lights = (((room && room.whole && room.whole.members) || [])).filter(isMainId);
  const label = room && room.whole && room.whole.label && !isMainLabel(room.whole.label) ? room.whole.label : '';
  const fans = ((room && room.switches) || []).map((s) => s.entity).filter((id) => String(id).startsWith('fan.'));
  const vacs = ((group && group.ids) || []).filter((id) => String(id).startsWith('vacuum.') && entities[id] && !entities[id].hidden);
  const items = [];
  for (const id of [...fans, ...vacs]) if (!items.some((x) => x.id === id)) items.push({ id });
  return { main: { label, lights }, items };
}

const configFor = (st, key) => (st && st.v3 === true && st.config && st.config[key]) || null;

const areaKey = (g) => slug(g.key.slice(5));
const titled = (key) => key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Every room a panel can show: each Home Assistant area (also one with no lights, fans or switches: its page can still hold a TV), plus each room named in rooms.json
// (or, once seeded, each room that only has added entities).
// -> [{ key, name, area?, switches, scene, whole }], in Settings order, else rooms.json first, then Home Assistant's order.
export function roomChoices({ groups = [], entities = {}, rooms = {}, settings } = {}) {
  const st = (settings && settings.rooms) || { order: [], hidden: [], entities: {} };
  const seeded = st.seeded === true;
  const names = st.names || {};
  const pick = seeded ? seededSwitches : legacySwitches;
  const hiddenRooms = new Set(st.hidden || []);
  const away = awayIds(entities, (settings && settings.christmas) || {}); // v2.9.323: Christmas lights put away are in no room
  const out = []; const seen = new Set();
  const push = (key, name, area, group, cfg) => {
    const block = (st.entities && st.entities[key]) || {};
    const switches = pick(key, group, cfg, entities, st);
    const pool = seeded ? roomPool(group, block, entities) : [...new Set([...(cfg.switches || []).map((s) => s.entity), ...areaAll(group, entities)])];
    const areaIcon = (group && group.icon) || '';
    const room = { key, name: names[key] || cfg.name || name, ...(area ? { area } : {}), ...(areaIcon ? { areaIcon } : {}), switches, scene: cfg.scene || null, whole: wholeOf(block, switches, pool) };
    const saved = configFor(st, key);
    room.config = saved
      ? { main: { label: (saved.main && saved.main.label) || '', lights: ((saved.main && saved.main.lights) || []).filter(isMainId) }, items: (saved.items || []).filter((x) => x && x.id), ...(Array.isArray(saved.media) ? { media: saved.media.filter((x) => x && x.id) } : {}), ...(saved.floor ? { floor: saved.floor } : {}), ...(saved.temp ? { temp: saved.temp } : {}), ...(Array.isArray(saved.spots) ? { spots: saved.spots.filter((x) => x && x.id && inRoom(saved, x.id)) } : {}), ...(Array.isArray(saved.screen) && saved.screen.length === 4 ? { screen: saved.screen } : {}), ...(Array.isArray(saved.assets) ? { assets: saved.assets.filter((x) => x && x.id) } : {}), ...(saved.cap && typeof saved.cap === 'object' ? { cap: saved.cap } : {}) }
      : defaultRoomConfig(room, group, entities);
    if (away.size) {
      const c = room.config;
      const here = (x) => !away.has(x.id);
      room.switches = room.switches.filter((s) => !away.has(s.entity));
      c.main.lights = c.main.lights.filter((id) => !away.has(id));
      c.items = c.items.filter(here);
      if (c.spots) c.spots = c.spots.filter(here);
      if (c.assets) c.assets = c.assets.filter((a) => !away.has(a.entity));
    }
    // A light (or switch) that has its own row in Devices is never also part of Main: Main turns on and off the rest.
    const own = new Set(room.config.items.map((x) => x.id));
    room.config.main.lights = room.config.main.lights.filter((id) => !own.has(id));
    room.whole = { label: room.config.main.label || WHOLE_LABEL, members: room.config.main.lights.slice() };
    out.push(room);
  };
  for (const g of groups) {
    if (g.kind !== 'area') continue;
    const key = areaKey(g);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (hiddenRooms.has(key)) continue;
    push(key, g.name, g.name, g, rooms[key] || {});
  }
  if (seeded) {
    for (const [key, block] of Object.entries(st.entities || {})) {
      if (seen.has(key) || !block || !block.added || !block.added.length) continue;
      seen.add(key);
      if (hiddenRooms.has(key)) continue;
      push(key, titled(key), '', null, rooms[key] || {});
    }
  } else {
    for (const [key, cfg] of Object.entries(rooms)) {
      if (seen.has(key) || !cfg.switches || !cfg.switches.length) continue;
      seen.add(key);
      if (hiddenRooms.has(key)) continue;
      push(key, titled(key), '', null, cfg);
    }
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

// The gangs drawn on a room's plate: Main (the room's whole-room group, by default every light on the plate) and the room's fans.
// Individual lights are on the All Lights popup, not the plate. Main never controls fans. A room with no Main members keeps its
// own switches so its plate is never empty.
export function plateGangs(room, entities) {
  const gangs = gangsOf(room, entities);
  const members = room && room.whole ? room.whole.members : gangs.filter((g) => g.kind === 'light').map((g) => g.id);
  if (!members.length) return gangs;
  const dim = (id) => { const g = gangs.find((x) => x.id === id); const v = entities && entities[id]; return (g && g.kind === 'light' && g.dimmer) || !!(id.startsWith('light.') && v && v.attrs && v.attrs.caps && v.attrs.caps.dim); };
  return [{
    id: WHOLE_ROOM_ID,
    kind: 'light',
    label: (room && room.whole && room.whole.label) || WHOLE_LABEL,
    dimmer: members.some(dim),
    speeds: null,
    whole: true,
    members,
  }, ...gangs.filter((g) => g.kind === 'fan')];
}
