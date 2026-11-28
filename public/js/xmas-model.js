// Christmas Lights: which entities the room shows, Indoor or Outdoor, and the Outdoor preset list. Pure: no DOM and no store,
// so the panel, the server's Settings catalog and the tests share it. Nothing here talks to Home Assistant.

export const XMAS_KEY = 'christmas_lights';
export const XMAS_NAME = 'Christmas Lights';
export const PRESET_ENTITY = 'select.garage_preset';
export const PRIMARY = 'light.garage';
export const SPEED_ENTITY = 'number.garage_speed';
export const INTENSITY_ENTITY = 'number.garage_intensity';
export const ZONES = ['indoor', 'outdoor'];

// From the read-only inventory of Nov 28, 2026. `on` is the default before Settings says otherwise.
// Unavailable controllers and the plug named "Unknown" start off.
export const CANDIDATES = [
  { id: 'light.garage', zone: 'outdoor', on: true, kind: 'wled' },
  { id: 'light.office', zone: 'outdoor', on: true, kind: 'wled' },
  { id: 'light.right_roof', zone: 'outdoor', on: true, kind: 'wled' },
  { id: 'light.foyer', zone: 'outdoor', on: true, kind: 'wled' },
  { id: 'light.front_door', zone: 'outdoor', on: true, kind: 'wled' },
  { id: 'light.deck', zone: 'outdoor', on: false, kind: 'wled' },
  { id: 'light.family_room_tv_christmas_lights', zone: 'indoor', on: true, kind: 'wled' },
  { id: 'light.family_room_mantel', zone: 'indoor', on: true, kind: 'wled' },
  { id: 'light.deck_2', zone: 'indoor', on: true, kind: 'wled' },
  { id: 'light.office_4', zone: 'indoor', on: false, kind: 'wled' },
  { id: 'light.living_room_2', zone: 'indoor', on: false, kind: 'wled' },
  { id: 'light.mikey_s_room', zone: 'indoor', on: false, kind: 'wled' },
  { id: 'light.spare_bedroom', zone: 'indoor', on: false, kind: 'wled' },
  { id: 'switch.deck_lights', zone: 'outdoor', on: true, kind: 'plug' },
  { id: 'switch.deck_1', zone: 'outdoor', on: true, kind: 'plug' },
  { id: 'switch.deck_2', zone: 'outdoor', on: true, kind: 'plug' },
  { id: 'switch.family_room_tree', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.tv_stand', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.christmas_topper_mantel', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.living_room_christmas_lights', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.holliday_projector', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.foyer_rail', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.office_christmas_lights', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.living_room_windows', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.spare_bedroom_windows', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.mikey_room', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.foyer_foyer_christmas_tree', zone: 'outdoor', on: false, kind: 'plug' },
];
const BY_ID = new Map(CANDIDATES.map((c) => [c.id, c]));

const ENTITY_RE = /^(light|switch)\.[a-z0-9_]{1,80}$/;
const HOLIDAY_RE = /christmas|xmas|holiday|holliday|wreath|garland/i;
// Plug status LEDs, WLED option switches and WLED segment lights are parts of a controller, not lights of their own.
const PART_RE = /_(led|nightlight|sync_send|sync_receive|reverse|freeze|segment_\d+|main)(_\d+)?$/;

const nameOf = (v, id) => String((v && (v.full || v.fname || v.name)) || id.split('.')[1].replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())).trim();
const isGroup = (v) => !!(v && v.attrs && v.attrs.group);

// Every entity Settings offers: the inventory list (present in Home Assistant), then any other light or plug whose name or id
// reads like holiday lights (off by default). -> [{ id, name, kind, available, defZone, defOn }]
export function candidatesFrom(entities = {}) {
  const out = [];
  for (const c of CANDIDATES) {
    const v = entities[c.id];
    if (!v) continue;
    out.push({ id: c.id, name: nameOf(v, c.id), kind: c.kind, available: v.state !== 'unavailable', defZone: c.zone, defOn: c.on });
  }
  for (const [id, v] of Object.entries(entities)) {
    if (BY_ID.has(id) || !ENTITY_RE.test(id) || PART_RE.test(id) || isGroup(v) || v.hidden) continue;
    if (!HOLIDAY_RE.test(`${id} ${nameOf(v, id)}`)) continue;
    out.push({ id, name: nameOf(v, id), kind: id.startsWith('light.') ? 'light' : 'plug', available: v.state !== 'unavailable', defZone: 'indoor', defOn: false });
  }
  return out;
}

// Settings for one entity, with the inventory default filling in what Settings never saved.
export function choiceFor(cand, cfg) {
  const e = (cfg && cfg.entities && cfg.entities[cand.id]) || {};
  return { on: typeof e.on === 'boolean' ? e.on : cand.defOn, zone: ZONES.includes(e.zone) ? e.zone : cand.defZone };
}

// What the room shows, in the inventory order. -> { outdoor: [cand], indoor: [cand] }
export function roomLayout(entities = {}, cfg = {}) {
  const outdoor = []; const indoor = [];
  for (const c of candidatesFrom(entities)) {
    const ch = choiceFor(c, cfg);
    if (!ch.on) continue;
    (ch.zone === 'outdoor' ? outdoor : indoor).push(c);
  }
  return { outdoor, indoor };
}

export const hasRoom = (entities, cfg) => { const l = roomLayout(entities, cfg); return l.outdoor.length + l.indoor.length > 0; };

// Home Assistant picks an option by its text, so two options with the same text are one choice. Order is Home Assistant's.
export function uniqueOptions(options) {
  const out = []; const seen = new Set();
  for (const o of Array.isArray(options) ? options : []) {
    if (typeof o !== 'string' || !o.length || seen.has(o)) continue;
    seen.add(o); out.push(o);
  }
  return out;
}

// The picker: live options minus the ones Settings left out. Strings are exact (a trailing space stays).
export function includedPresets(options, cfg = {}) {
  const ex = new Set((cfg && cfg.presets && cfg.presets.exclude) || []);
  return uniqueOptions(options).filter((o) => !ex.has(o));
}

// The highlighted preset: what Home Assistant reports when it is one of the options; else the last pick on this panel while
// Home Assistant still says unknown. '' means no highlight.
export function activePreset(state, options, picked = '') {
  const opts = uniqueOptions(options);
  if (typeof state === 'string' && opts.includes(state)) return state;
  if (picked && opts.includes(picked) && (state === 'unknown' || state === '' || state == null)) return picked;
  return '';
}

export const pctOf255 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round((n / 255) * 100))) : 0; };
export const to255 = (pct) => Math.max(0, Math.min(255, Math.round((Number(pct) || 0) * 2.55)));
export const briPct = (v) => (v && v.state === 'on' ? Math.max(1, pctOf255(v.attrs && v.attrs.brightness != null ? v.attrs.brightness : 255)) : 0);
export const dims = (v) => !!(v && v.domain === 'light' && v.attrs && v.attrs.caps && v.attrs.caps.dim);

// Outdoor brightness: Garage when it is shown and on, else the brightest shown outdoor light that is on. 0 when all are off.
export function outdoorBrightness(ids, entities = {}) {
  const lights = ids.filter((id) => dims(entities[id]));
  const g = lights.includes(PRIMARY) ? entities[PRIMARY] : null;
  if (g && g.state === 'on') return briPct(g);
  return lights.reduce((m, id) => Math.max(m, briPct(entities[id])), 0);
}

export const anyOn = (ids, entities = {}) => ids.some((id) => entities[id] && entities[id].state === 'on');

// Controller chips: drop a repeated device prefix shared with another shown name
// ("Deck Lights Deck 1" next to "Deck Lights" reads "Deck 1").
export function chipLabel(name, names = []) {
  const n = String(name == null ? '' : name).trim();
  let out = n;
  for (const raw of names) {
    const prefix = String(raw == null ? '' : raw).trim();
    if (!prefix || prefix === n || n.length <= prefix.length + 1 || !n.startsWith(prefix + ' ')) continue;
    const rest = n.slice(prefix.length + 1).trim();
    if (rest && rest.length < out.length) out = rest;
  }
  return out;
}


// Settings cleaning for the `christmas` block (mirrored in lib/settings.js).
export function cleanChristmas(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const ents = src.entities && typeof src.entities === 'object' && !Array.isArray(src.entities) ? src.entities : {};
  const entities = {};
  for (const [id, e] of Object.entries(ents)) {
    if (!ENTITY_RE.test(id) || !e || typeof e !== 'object' || Array.isArray(e)) continue;
    const o = {};
    if (typeof e.on === 'boolean') o.on = e.on;
    if (ZONES.includes(e.zone)) o.zone = e.zone;
    if (Object.keys(o).length) entities[id] = o;
    if (Object.keys(entities).length >= 120) break;
  }
  const pr = src.presets && typeof src.presets === 'object' && !Array.isArray(src.presets) ? src.presets : {};
  const exclude = [];
  for (const s of Array.isArray(pr.exclude) ? pr.exclude : []) {
    if (typeof s !== 'string' || !s.length || s.length > 120 || /[\p{Cc}]/u.test(s) || exclude.includes(s)) continue;
    exclude.push(s);
    if (exclude.length >= 300) break;
  }
  return { entities, presets: { exclude } };
}
