// Christmas Lights: which entities the room shows, Indoor or Outdoor, and the Outdoor preset list. Pure: no DOM and no store,
// so the panel, the server's Settings catalog and the tests share it. Nothing here talks to Home Assistant.

export const XMAS_KEY = 'christmas_lights';
export const XMAS_NAME = 'Christmas Lights';
export const PRESET_ENTITY = 'select.garage_preset';
export const PRIMARY = 'light.garage';
export const SPEED_ENTITY = 'number.garage_speed';
export const INTENSITY_ENTITY = 'number.garage_intensity';
export const ZONES = ['indoor', 'outdoor'];
export const PROJECTOR_SWITCH = 'switch.holliday_projector';
export const PROJECTOR_SHOW_NAME = 'Christmas Projector - Start Show';

export const isProjectorSwitch = (id) => id === PROJECTOR_SWITCH;

function entityTitle(v) {
  return String((v && (v.full || v.fname || v.name)) || '').trim();
}

// The Holiday Projector button starts this Home Assistant automation (or script), found by its friendly name.
export function projectorShow(entities = {}) {
  for (const [id, v] of Object.entries(entities || {})) {
    if (!(id.startsWith('automation.') || id.startsWith('script.'))) continue;
    if (entityTitle(v) === PROJECTOR_SHOW_NAME) return { id, domain: id.split('.')[0] };
  }
  return null;
}

export function projectorShowRunning(show, entities = {}) {
  if (!show || !entities[show.id]) return false;
  const v = entities[show.id];
  if (show.domain === 'script') return v.state === 'on';
  return Number(v.attrs && v.attrs.current) > 0;
}

export function projectorShowCall(show) {
  if (!show) return null;
  if (show.domain === 'script') return { id: show.id, domain: 'script', service: 'turn_on', data: {} };
  if (show.domain === 'automation') return { id: show.id, domain: 'automation', service: 'trigger', data: { skip_condition: true } };
  return null;
}

// Service calls to start the show. If a single-mode automation is already running, Home Assistant
// silently drops a new trigger, so cancel that run (turn_off, then turn_on) before triggering.
// A disabled automation (state off) is left alone and this returns [].
export function projectorStartJobs(entities = {}) {
  const show = projectorShow(entities);
  const trigger = projectorShowCall(show);
  if (!show || !trigger) return [];
  const v = entities[show.id];
  if (show.domain === 'automation' && v && v.state === 'off') return [];
  if (!projectorShowRunning(show, entities)) return [trigger];
  if (show.domain === 'automation') {
    return [
      { id: show.id, domain: 'automation', service: 'turn_off', data: {} },
      { id: show.id, domain: 'automation', service: 'turn_on', data: {} },
      trigger,
    ];
  }
  if (show.domain === 'script') {
    return [
      { id: show.id, domain: 'script', service: 'turn_off', data: {} },
      trigger,
    ];
  }
  return [trigger];
}

// Chip tap: start the Christmas Projector show when the plug is off; turn the plug off when it is already on, like the other switch chips.
export function projectorAction(entities = {}) {
  const v = entities[PROJECTOR_SWITCH];
  if (v && v.state === 'on') return { id: PROJECTOR_SWITCH, domain: 'switch', service: 'turn_off', data: {} };
  return projectorShowCall(projectorShow(entities));
}

// Outdoor/Indoor master: turning on starts the Christmas Projector show instead of flipping the plug; turning off still
// turns the projector plug off. The plug's on/off is unchanged and still counts toward the master's "any on" glow.
export function masterAction(id, turningOn, entities = {}) {
  if (isProjectorSwitch(id) && turningOn) return projectorShowCall(projectorShow(entities));
  const domain = String(id || '').startsWith('switch.') ? 'switch' : 'light';
  return { id, domain, service: turningOn ? 'turn_on' : 'turn_off', data: {} };
}

// From the read-only inventory of Nov 28, 2026. `on` is the default before Settings says otherwise.
// Unavailable controllers and the plug named "Unknown" start off.
// `power` marks a Kasa plug that powers a WLED controller (the controller's entity id). Evidence from the Nov 28, 2026 read-only
// pass: the schedule automation switches these plugs together with the controllers, the five plugs were off while exactly those
// five controllers were unavailable, and the area or name matches. Deck: the Deck Watchdog power-cycles Deck 1 and Deck 2 to
// re-sync the Deck controller. Garage, both roofs, the wreath, Front Door, Mantel, TV Christmas Lights and Cabinet Light have no
// Kasa plug in Home Assistant, so they have no switch here.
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
  { id: 'switch.deck_lights', zone: 'outdoor', on: true, kind: 'plug', power: 'light.deck' },
  { id: 'switch.deck_1', zone: 'outdoor', on: true, kind: 'plug', power: 'light.deck' },
  { id: 'switch.deck_2', zone: 'outdoor', on: true, kind: 'plug', power: 'light.deck' },
  { id: 'switch.family_room_tree', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.tv_stand', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.christmas_topper_mantel', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.living_room_christmas_lights', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.holliday_projector', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.foyer_rail', zone: 'indoor', on: true, kind: 'plug' },
  { id: 'switch.office_christmas_lights', zone: 'indoor', on: true, kind: 'plug', power: 'light.office_4' },
  { id: 'switch.living_room_windows', zone: 'indoor', on: true, kind: 'plug', power: 'light.living_room_2' },
  { id: 'switch.spare_bedroom_windows', zone: 'indoor', on: true, kind: 'plug', power: 'light.spare_bedroom' },
  { id: 'switch.mikey_room', zone: 'indoor', on: true, kind: 'plug', power: 'light.mikey_s_room' },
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
    const ctl = c.power ? entities[c.power] : null;
    out.push({ id: c.id, name: nameOf(v, c.id), kind: c.kind, available: v.state !== 'unavailable', defZone: c.zone, defOn: c.on, ...(c.power ? { power: c.power, powers: ctl ? nameOf(ctl, c.power) : '' } : {}), ...(v.main ? { main: v.main } : {}) });
  }
  // Discovery, not a list: every WLED controller (integration wled: its own light, whose Main light is its master) and every Kasa
  // (tplink) switch Home Assistant has, plus any other light or plug whose name reads like holiday lights. Whatever the inventory
  // above does not know is offered in Settings and starts disabled, so it is not in the room until someone enables it.
  for (const [id, v] of Object.entries(entities)) {
    if (BY_ID.has(id) || !ENTITY_RE.test(id) || isGroup(v) || v.hidden) continue;
    const wled = v.plat === 'wled' && id.startsWith('light.');
    const kasa = v.plat === 'tplink' && id.startsWith('switch.');
    if (!wled && (PART_RE.test(id) || (!kasa && !HOLIDAY_RE.test(`${id} ${nameOf(v, id)}`)))) continue;
    out.push({ id, name: nameOf(v, id), kind: wled ? 'wled' : id.startsWith('light.') ? 'light' : 'plug', available: v.state !== 'unavailable', defZone: 'indoor', defOn: false, ...(v.main ? { main: v.main } : {}) });
  }
  // The name the room and Settings both show is the switch's own name (the Home Assistant friendly name).
  // Nothing is appended — no hardcoded " Power" suffix.
  for (const c of out) c.label = c.name;
  return out;
}

// Settings for one entity, with the inventory default filling in what Settings never saved.
export function choiceFor(cand, cfg) {
  const e = (cfg && cfg.entities && cfg.entities[cand.id]) || {};
  return { on: typeof e.on === 'boolean' ? e.on : cand.defOn, zone: ZONES.includes(e.zone) ? e.zone : cand.defZone };
}

// Switches the Outdoor or Indoor icon button toggles: every switch (and, indoors, every non-controller light tile)
// that is enabled for that section in Settings. Newly enabled ones are included automatically. Never WLED controllers.
export const isPlug = (c) => !!(c && (c.kind === 'plug' || c.power || String(c.id || '').startsWith('switch.')));
export function buttonSwitches(entities = {}, cfg = {}, zone = 'outdoor') {
  const lay = roomLayout(entities, cfg);
  if (zone === 'indoor') return [...lay.inSw, ...lay.indoor].filter((c) => c.kind !== 'wled');
  return lay.outSw.slice();
}

// What the room shows, in the inventory order. Kasa plugs that power a WLED controller go to their section's Switches row, and so
// does any other plug set to Outdoor; a WLED controller is a chip (Outdoor) or a tile (Indoor), an Indoor plug is a tile, never both.
// -> { outdoor: [cand], indoor: [cand], outSw: [cand], inSw: [cand] }
export function roomLayout(entities = {}, cfg = {}) {
  const lay = { outdoor: [], indoor: [], outSw: [], inSw: [] };
  for (const c of candidatesFrom(entities)) {
    const ch = choiceFor(c, cfg);
    if (!ch.on) continue;
    const out = ch.zone === 'outdoor';
    // Controllers (WLED) are chips outdoors and tiles indoors; Kasa power plugs, and any other plug outdoors, are the Switches row.
    if (c.power || (out && c.kind === 'plug')) (out ? lay.outSw : lay.inSw).push(c);
    else (out ? lay.outdoor : lay.indoor).push(c);
  }
  return lay;
}

export const hasRoom = (entities, cfg) => { const l = roomLayout(entities, cfg); return l.outdoor.length + l.indoor.length + l.outSw.length + l.inSw.length > 0; };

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

// The name in the Outdoor preset pill. When the Garage is off, this is '' ("Select Preset" in the UI). When it is on, the
// source of truth is the Garage controller itself: a WLED preset or playlist name from the live websocket, or, if no preset
// is active (ps and pl are -1), the last pick made on this panel, or the current effect name. A pick on this panel shows
// immediately until a newer WLED state arrives. Home Assistant's select is only a fallback when WLED has not spoken yet.
export function activePreset(state, options, picked = '', extra = {}) {
  const opts = uniqueOptions(options);
  const raw = typeof state === 'string' ? state : '';
  const missing = !raw.trim() || raw === 'unknown' || raw === 'unavailable';
  const garageOn = extra && typeof extra === 'object' && 'garageOn' in extra ? extra.garageOn : null;
  if (garageOn === false) return '';
  const wled = extra && typeof extra === 'object' ? extra.wled : null;
  const pickedAt = (extra && Number(extra.pickedAt)) || 0;
  const wledAt = (wled && Number(wled.at)) || 0;
  const wledName = wled && typeof wled.name === 'string' && wled.name.trim() ? wled.name : '';
  const ps = wled ? Number(wled.ps) : NaN;
  const pl = wled ? Number(wled.pl) : NaN;
  const hasId = (Number.isFinite(pl) && pl >= 0) || (Number.isFinite(ps) && ps >= 0);
  const pickOk = !!(picked && opts.includes(picked));
  if (garageOn === true) {
    if (pickOk && pickedAt && pickedAt >= wledAt) return picked;
    if (hasId && wledName) return wledName;
    if (pickOk) return picked;
    if (wledName) return wledName;
    if (!missing) return raw;
    return '';
  }
  if (!missing) return raw;
  if (picked && opts.includes(picked) && (state === 'unknown' || state === '' || state == null)) return picked;
  return '';
}

export const pctOf255 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round((n / 255) * 100))) : 0; };
export const to255 = (pct) => Math.max(0, Math.min(255, Math.round((Number(pct) || 0) * 2.55)));
export const briPct = (v) => (v && v.state === 'on' ? Math.max(1, pctOf255(v.attrs && v.attrs.brightness != null ? v.attrs.brightness : 255)) : 0);
export const dims = (v) => !!(v && v.domain === 'light' && v.attrs && v.attrs.caps && v.attrs.caps.dim);

// A WLED controller with several segments has a separate Main light (entity registry: the device's light named "Main"; the model
// carries it as `main`) that is the real power and master brightness for every segment. The light named for the controller is
// segment 0 and stays on while the strip is off. When the Main light is reachable it is the entity that says on or off and that the
// room controls; a controller whose Main is gone or unavailable uses its own light. Switches and other entities are their own.
export function masterOf(id, entities = {}) {
  const v = entities[id];
  if (!v || !v.main) return id;
  const m = entities[v.main];
  return m && m.domain === 'light' && m.state !== 'unavailable' ? v.main : id;
}

// The preset a controller is on right now, from its own Preset select (the model carries it as `preset`). '' when Home Assistant
// says unknown, unavailable or nothing: the chip then shows no line.
export function presetOf(id, entities = {}) {
  const v = entities[id];
  const s = v && v.preset ? entities[v.preset] : null;
  const st = s && typeof s.state === 'string' ? s.state.trim() : '';
  return st && st !== 'unknown' && st !== 'unavailable' && st !== 'none' ? st : '';
}

// Outdoor brightness: Garage when it is shown and on, else the brightest shown outdoor light that is on. 0 when all are off.
export function outdoorBrightness(ids, entities = {}, primary = PRIMARY) {
  const lights = ids.filter((id) => dims(entities[id]));
  const g = lights.includes(primary) ? entities[primary] : null;
  if (g && g.state === 'on') return briPct(g);
  return lights.reduce((m, id) => Math.max(m, briPct(entities[id])), 0);
}

// The Switches row's All On: lit only when every switch that can be reached is on; a tap turns them all on, or all off when they are.
export const reachable = (ids, entities = {}) => ids.filter((id) => entities[id] && entities[id].state !== 'unavailable');
export const allOn = (ids, entities = {}) => { const r = reachable(ids, entities); return r.length > 0 && r.every((id) => entities[id].state === 'on'); };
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


// ---- v2.9.323: up for the season, or put away -------------------------------------------------------------------------------
// One switch in Settings > Christmas Lights. Away (`up: false`): every light and plug enabled there is off, in no room, and the
// Christmas Lights page is gone. A room's saved list keeps them, so they come back where they were.
export const isUp = (cfg) => !(cfg && cfg.up === false);
const enabled = (entities, cfg) => candidatesFrom(entities).filter((c) => choiceFor(c, cfg).on);

// A candidate and, for a WLED controller, its Main and Segment lights.
function partsOf(c, entities) {
  const out = [c.id];
  if (c.main) for (const [id, v] of Object.entries(entities)) if (id !== c.id && id.startsWith('light.') && (id === c.main || v.main === c.main)) out.push(id);
  return out;
}

const NONE = new Set();
export function awayIds(entities = {}, cfg = {}) {
  return isUp(cfg) ? NONE : new Set(enabled(entities, cfg).flatMap((c) => partsOf(c, entities)));
}

// Where a candidate goes: the room of its Home Assistant area. null without an area, and for a controller with its own power plug
// (the plug is the one in the room). -> { key, item, parts }
export function placeOf(c, entities = {}, groups = []) {
  if (c.kind === 'wled' && CANDIDATES.some((p) => p.power === c.id && entities[p.id])) return null;
  const g = groups.find((x) => x && x.kind === 'area' && (x.ids || []).includes(c.id));
  if (!g) return null;
  const key = String(g.key).slice(5).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const main = c.main && entities[c.main] ? c.main : '';
  return { key, item: main ? { id: main, name: c.name.slice(0, 40) } : { id: c.id }, parts: partsOf(c, entities) };
}

export const listedIn = (rc, parts) => [...((rc.main && rc.main.lights) || []), ...(rc.items || []).map((x) => x.id)].some((id) => parts.includes(id));

// The rooms' saved lists with every enabled Christmas light in its room; one already listed there stays as it is.
export function placeInRooms(config = {}, entities = {}, groups = [], cfg = {}) {
  const out = { ...config };
  for (const c of enabled(entities, cfg)) {
    const p = placeOf(c, entities, groups);
    const rc = p && out[p.key];
    if (!rc || listedIn(rc, p.parts)) continue;
    out[p.key] = { ...rc, items: [...(rc.items || []), p.item] };
  }
  return out;
}

// The service calls that turn every enabled Christmas light on or off. Each entry is a list run in order (the projector's show can
// take three). `wait`: the ones Home Assistant cannot reach yet, such as a controller whose plug was just turned on.
export function seasonJobs(entities = {}, cfg = {}, on = true) {
  const jobs = []; const wait = [];
  for (const c of enabled(entities, cfg)) {
    const id = masterOf(c.id, entities);
    const st = entities[id].state;
    if (st === 'unavailable') { wait.push(c.id); continue; }
    if (st === (on ? 'on' : 'off')) continue;
    const show = on && isProjectorSwitch(id) ? projectorStartJobs(entities) : [];
    jobs.push(show.length ? show : [{ id, domain: id.split('.')[0], service: on ? 'turn_on' : 'turn_off', data: {} }]);
  }
  return { jobs, wait };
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
  return { entities, presets: { exclude }, ...(src.up === false ? { up: false } : {}) };
}
