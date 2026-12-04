'use strict';
// v2.9.83: rooms and cameras come from Home Assistant and are arranged in Settings. The first time the server sees Home
// Assistant's areas it writes down what every room and the Cameras popup show today, so nothing on the panel changes:
//   rooms: each room's paddles in today's order, everything else in the room turned off, rooms.json's extra entities kept as
//          entities added to the room (Kitchen's Table Light and fan are in no area in Home Assistant);
//   cameras: today's four, in order; the other cameras turned off.
// After that, anything new in Home Assistant (a light added to an area, a new camera) shows on its own and can be turned off in
// Settings. Pure: the caller passes the client modules (public/js/rooms.js and layout.js) so the rules are the panel's own.
const { areaIds } = require('./settings');

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

function seedRooms(st, built, rooms, R) {
  const groups = built.groups || [];
  const entities = built.entities || {};
  const legacy = { ...st.rooms, hidden: [], seeded: false };
  const today = new Map(R.roomChoices({ groups, entities, rooms, settings: { rooms: legacy } }).map((r) => [r.key, r.switches.map((s) => s.entity)]));
  const blocks = {};
  const names = { ...(st.rooms.names || {}) };
  const seen = new Set();
  const make = (key, inArea, fromFile) => {
    const pool = [...inArea];
    for (const id of fromFile) if (!pool.includes(id)) pool.push(id);
    const shown = today.get(key) || [];
    const prev = st.rooms.entities[key] || {};
    const block = {
      order: [...shown, ...pool.filter((id) => !shown.includes(id))],
      hidden: pool.filter((id) => !shown.includes(id)),
    };
    const added = fromFile.filter((id) => !inArea.includes(id));
    if (added.length) block.added = added;
    if (prev.whole) block.whole = prev.whole;
    if (pool.length) blocks[key] = block;
  };
  for (const g of groups) {
    if (!g || g.kind !== 'area' || !String(g.key || '').startsWith('area:')) continue;
    const key = slug(g.key.slice(5));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const cfg = rooms[key] || {};
    if (cfg.name && !names[key]) names[key] = cfg.name;
    make(key, areaIds(g, entities), (cfg.switches || []).map((s) => s.entity));
  }
  for (const [key, cfg] of Object.entries(rooms || {})) {
    if (seen.has(key) || !cfg || !Array.isArray(cfg.switches) || !cfg.switches.length) continue;
    seen.add(key);
    if (cfg.name && !names[key]) names[key] = cfg.name;
    make(key, [], cfg.switches.map((s) => s.entity));
  }
  // An area with nothing in it at all starts turned off (v2.9.116).
  const hidden = [...(st.rooms.hidden || [])];
  for (const g of groups) {
    if (!g || g.kind !== 'area' || !String(g.key || '').startsWith('area:') || (g.ids || []).length || (g.hiddenIds || []).length) continue;
    const key = slug(g.key.slice(5));
    if (key && !hidden.includes(key)) hidden.push(key);
  }
  return { ...st.rooms, hidden, entities: { ...st.rooms.entities, ...blocks }, names, seeded: true };
}

function seedCameras(st, built, L) {
  const entities = built.entities || {};
  const shown = L.pickCameras(L.CAMERAS, entities);
  const all = Object.keys(entities).filter((id) => entities[id] && entities[id].domain === 'camera' && !entities[id].hidden).sort();
  const rest = all.filter((id) => !shown.includes(id));
  return { order: [...shown, ...rest], hidden: rest, seeded: true };
}

// v2.9.116: every Home Assistant area is a room. An area Settings has not seen yet (not in the saved room order) is added to the end of the
// order; one with nothing in it at all (no entity of any kind) starts turned off, so the sidebar does not fill with empty rooms. Nothing already
// saved changes, and a room Taylor turns on later stays on (it is in the order from then on). -> the new rooms block, or null.
function adoptAreas(st, built) {
  const rooms = st.rooms;
  if (!rooms || rooms.seeded !== true || !(rooms.order || []).length) return null; // no saved order: rooms follow Home Assistant's order already
  const known = new Set(rooms.order || []);
  const add = []; const hide = [];
  const seen = new Set();
  for (const g of built.groups || []) {
    if (!g || g.kind !== 'area' || !String(g.key || '').startsWith('area:')) continue;
    const key = slug(g.key.slice(5));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (known.has(key)) continue;
    add.push(key);
    if (!(g.ids || []).length && !(g.hiddenIds || []).length) hide.push(key);
  }
  if (!add.length) return null;
  return { ...rooms, order: [...(rooms.order || []), ...add], hidden: [...(rooms.hidden || []), ...hide.filter((k) => !(rooms.hidden || []).includes(k))] };
}

// v2.9.171: the Rooms panel lists (settings.rooms.config), written once from what each room shows today so nothing is lost: Main over the
// room's Main lights, then its fans, then the robot vacuum in its area. Individual lights are not listed. Rooms turned off get a list too.
// Anything already in rooms.config is kept as it is. -> the new rooms block.
function seedRoomsV3(roomsBlock, built, rooms, R) {
  const groups = built.groups || [];
  const entities = built.entities || {};
  const probe = { ...roomsBlock, hidden: [], v3: false, config: {} };
  const config = { ...(roomsBlock.config || {}) };
  for (const r of R.roomChoices({ groups, entities, rooms, settings: { rooms: probe } })) {
    if (config[r.key]) continue;
    const c = r.config || { main: { label: '', lights: [] }, items: [] };
    config[r.key] = { main: { label: c.main.label || '', lights: [...c.main.lights] }, items: c.items.map((x) => ({ id: x.id })) };
  }
  return { ...roomsBlock, config, v3: true };
}

// -> the settings with rooms and cameras seeded (whichever were not), or null when there is nothing to do yet.
function seedSettings(st, built, rooms, R, L) {
  const hasAreas = (built.groups || []).some((g) => g && g.kind === 'area');
  if (!hasAreas) return null;
  const needRooms = !(st.rooms && st.rooms.seeded);
  const needCams = !(st.cameras && st.cameras.seeded);
  const adopted = !needRooms ? adoptAreas(st, built) : null;
  const needV3 = !(st.rooms && st.rooms.v3 === true) && Object.keys(built.entities || {}).length > 0;
  if (!needRooms && !needCams && !adopted && !needV3) return null;
  let roomsBlock = needRooms ? seedRooms(st, built, rooms, R) : (adopted || st.rooms);
  if (needV3) roomsBlock = seedRoomsV3(roomsBlock, built, rooms, R);
  return {
    ...st,
    rooms: roomsBlock,
    cameras: needCams ? seedCameras(st, built, L) : st.cameras,
  };
}

module.exports = { seedSettings, seedRooms, seedRoomsV3, seedCameras, adoptAreas };
