'use strict';
// The per-room device list behind the Home wall plate (lib/rooms.json) and the panel's default room (HOME_ROOM).
// A room with no entry gets the lights and fans of its Home Assistant area (see public/js/rooms.js). Nothing here touches
// Home Assistant: the file only names entities and labels, and what it returns to the page is validated first.
const fs = require('fs');
const path = require('path');

const KEY_RE = /^[a-z0-9_]{1,40}$/;
const ENTITY_RE = /^(light|fan)\.[a-z0-9_]{1,80}$/;
const SCENE_RE = /^scene\.[a-z0-9_]{1,80}$/;
const SPEEDS = ['off', 'low', 'medium', 'medium_high', 'high'];
const MAX_GANGS = 4;

const label = (s) => String(s == null ? '' : s).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);

// -> { [room]: { name?, switches?: [{ entity, label, dimmer?, speeds? }], scene? } } with everything unusable left out.
function cleanRooms(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, def] of Object.entries(raw)) {
    if (!KEY_RE.test(key) || !def || typeof def !== 'object' || Array.isArray(def)) continue;
    const room = {};
    if (typeof def.name === 'string' && label(def.name)) room.name = label(def.name);
    if (typeof def.scene === 'string' && SCENE_RE.test(def.scene)) room.scene = def.scene;
    if (Array.isArray(def.switches)) {
      const seen = new Set();
      room.switches = def.switches.filter((s) => s && typeof s === 'object' && typeof s.entity === 'string' && ENTITY_RE.test(s.entity) && !seen.has(s.entity) && seen.add(s.entity)).slice(0, MAX_GANGS).map((s) => {
        const g = { entity: s.entity };
        if (label(s.label)) g.label = label(s.label);
        if (s.dimmer === true) g.dimmer = true;
        if (Array.isArray(s.speeds)) { const sp = s.speeds.filter((x) => SPEEDS.includes(x)); if (sp.length >= 2) g.speeds = sp; }
        return g;
      });
    }
    out[key] = room;
  }
  return out;
}

function loadRooms(file = path.join(__dirname, 'rooms.json'), log = console) {
  try { return cleanRooms(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) {
    log.warn(`[rooms] ${path.basename(file)} unreadable (${e.code || 'parse error'}); rooms use their Home Assistant areas`);
    return {};
  }
}

// HOME_ROOM: a room key or name, short and plain. '' when unset or unusable.
const cleanHomeRoom = (v) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toLowerCase(); return /^[\p{L}\p{N} _’'-]{1,40}$/u.test(s) ? s : ''; };

module.exports = { cleanRooms, loadRooms, cleanHomeRoom, MAX_GANGS, SPEEDS };
