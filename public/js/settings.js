// Desktop Settings: Rooms (Main and each room's list), Cameras, Climate, Idle, Weather, Media, Favorites, Buttons, and Reconnect Spotify.
// Rooms and cameras come from Home Assistant; Settings only arranges them. Auto-saves to the server.
import { FLOORS } from './room-rows.js';
import { roomMediaIds } from './room-media.js';
import { overlayOn, setOverlay } from './panel-prefs.js';
import { customPhotoUrl, defaultPhotoUrl, setRoomImages } from './room-photos.js';
import { logoHtml, setAppLogos } from './app-logos.js';
import { applyAppBackground, loadAppBackground } from './app-background.js';
import { applyWeatherBackgrounds, loadWeatherBackgrounds } from './weather-backgrounds.js';
import { applyTheme, THEME_DEFAULTS, THEME_SWATCHES, themeFromSettings } from './theme.js';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TITLES = { rooms: 'Rooms', cameras: 'Cameras', climate: 'Climate', christmas: 'Christmas Lights', wallpaper: 'Wallpaper', background: 'App Background', weatherbg: 'Weather Backgrounds', photos: 'Room Photos', logos: 'App Logos', theme: 'Theme', idle: 'Idle', weather: 'Weather', media: 'Media', favorites: 'Favorites', buttons: 'Buttons', tvs: 'TVs', leaving: 'Leaving', panel: 'This Panel' };
const WHOLE_LABEL = 'Main';
let spotify = { configured: false, connected: false, need: [] };
const ROW_LABEL = { released: 'Recently Released', movies: 'Recently Added Movies', shows: 'Recently Added TV' };

let state = null;
let catalog = null;
let section = 'rooms';
let saveTimer = 0;
let savedTimer = 0;
let seq = 0;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sw(checked, attrs) {
  return `<label class="sw"><input type="checkbox" role="switch"${checked ? ' checked' : ''}${attrs}></label>`;
}
const CHEV_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 14l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEV_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 10l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function moves(kind, id, i, n) {
  return `<span class="moves"><button type="button" data-move="${kind}" data-id="${esc(id)}" data-dir="-1" aria-label="Move up"${i === 0 ? ' disabled' : ''}>${CHEV_UP}</button><button type="button" data-move="${kind}" data-id="${esc(id)}" data-dir="1" aria-label="Move down"${i === n - 1 ? ' disabled' : ''}>${CHEV_DOWN}</button></span>`;
}

function moveItem(list, id, key, dir) {
  const i = list.findIndex((x) => (typeof x === 'object' ? x[key] : x) === id);
  const j = i + Number(dir);
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(i, 1);
  next.splice(j, 0, item);
  return next;
}

// v2.9.171: Rooms. Each room has Main (the lights it turns on and off together) and a list of any Home Assistant entities, each with
// its own name, in any order. Saved in settings.rooms.config.
const DOMAIN_LABEL = { light: 'Light', switch: 'Switch', fan: 'Fan', vacuum: 'Vacuum', cover: 'Cover', media_player: 'Media', climate: 'Climate', sensor: 'Sensor', binary_sensor: 'Sensor', scene: 'Scene', script: 'Script', button: 'Button', lock: 'Lock', input_boolean: 'Toggle', camera: 'Camera', select: 'Select', number: 'Number' };
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'light', label: 'Lights', d: ['light'] },
  { key: 'switch', label: 'Switches', d: ['switch', 'input_boolean'] },
  { key: 'fan', label: 'Fans', d: ['fan'] },
  { key: 'vacuum', label: 'Vacuums', d: ['vacuum'] },
  { key: 'cover', label: 'Covers', d: ['cover'] },
  { key: 'media_player', label: 'Media', d: ['media_player'] },
  { key: 'climate', label: 'Climate', d: ['climate'] },
  { key: 'sensor', label: 'Sensors', d: ['sensor', 'binary_sensor'] },
  { key: 'other', label: 'Other' },
];
const MAIN_FILTERS = ['light', 'switch'];
const NAMED = new Set(FILTERS.flatMap((f) => f.d || []));
const RM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

let entIndex = null;
let entIndexFor = null;
function ent(id) {
  const list = (catalog && catalog.entities) || [];
  if (entIndexFor !== list) { entIndex = new Map(list.map((e) => [e.id, e])); entIndexFor = list; }
  return entIndex.get(id) || null;
}
const domainOf = (id) => String(id || '').split('.')[0];
const entName = (id) => { const e = ent(id); return (e && e.name) || id; };
const entSub = (id) => { const e = ent(id); const d = DOMAIN_LABEL[domainOf(id)] || domainOf(id).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()); return e && e.area ? `${d} · ${e.area}` : d; };

// The room's list in state, created from what the room shows today the first time it is edited.
function cfgOf(key) {
  if (!state || !key) return null;
  state.rooms.config = state.rooms.config || {};
  if (!state.rooms.config[key]) {
    const r = roomOf(key);
    const c = (r && r.config) || { main: { label: '', lights: [] }, items: [] };
    state.rooms.config[key] = { main: { label: c.main.label || '', lights: [...(c.main.lights || [])] }, items: (c.items || []).map((x) => ({ ...x })), ...(Array.isArray(c.media) ? { media: c.media.map((x) => ({ ...x })) } : {}), ...(c.floor ? { floor: c.floor } : {}) };
  }
  state.rooms.v3 = true;
  const c = state.rooms.config[key];
  c.main = c.main || { label: '', lights: [] };
  c.main.lights = c.main.lights || [];
  c.items = c.items || [];
  return c;
}
const viewCfg = (r) => (state && state.rooms && state.rooms.config && state.rooms.config[r.key]) || r.config || { main: { label: '', lights: [] }, items: [] };

function renderRoomCfg(r) {
  const c = viewCfg(r);
  const k = esc(r.key);
  const lights = (c.main.lights || []).map((id) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-main-light="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(entSub(id))}</span></span><button type="button" class="icon-btn rm" data-remove="${k}" data-list="main" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('');
  const items = (c.items || []).map((it, i) => `<div class="row ent${ent(it.id) ? '' : ' missing'}" data-item="${esc(it.id)}"><span class="lab"><input class="txt iname" type="text" maxlength="40" value="${esc(it.name || '')}" placeholder="${esc(entName(it.id))}" data-item-name="${k}" data-eid="${esc(it.id)}" aria-label="${esc(entName(it.id))} name"><span class="sub">${esc(entSub(it.id))}</span></span>${moves('item', `${r.key}:${it.id}`, i, c.items.length)}<button type="button" class="icon-btn rm" data-remove="${k}" data-list="items" data-eid="${esc(it.id)}" aria-label="Remove ${esc(entName(it.id))}">${RM}</button></div>`).join('');
  const mediaIds = roomMediaIds(r.key, c.media);
  const media = mediaIds.map((id, i) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-media-item="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(entSub(id))}</span></span>${moves('media', `${r.key}:${id}`, i, mediaIds.length)}<button type="button" class="icon-btn rm" data-remove="${k}" data-list="media" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('');
  const floorOpts = [['', 'None'], ...FLOORS.map((f) => [f.key, f.label])].map(([v, l]) => `<option value="${v}"${(c.floor || '') === v ? ' selected' : ''}>${l}</option>`).join('');
  return `<div class="rcfg">
    <div class="grp floor-grp"><div class="row grp-head"><span class="glabel-static">Floor</span><select class="floor-sel" data-room-floor="${k}" aria-label="${esc(r.name)} floor">${floorOpts}</select></div></div>
    <div class="grp main-grp"><div class="row grp-head"><input class="txt glabel" type="text" maxlength="40" value="${esc(c.main.label || '')}" placeholder="${WHOLE_LABEL}" data-main-label="${k}" aria-label="${esc(r.name)} ${WHOLE_LABEL} name"><button type="button" class="pill add" data-pick-open="${k}" data-list="main">${PLUS}<span>Add light</span></button></div>${lights}</div>
    <div class="grp media-grp"><div class="row grp-head"><span class="glabel-static">Now Playing</span><button type="button" class="pill add" data-pick-open="${k}" data-list="media">${PLUS}<span>Add</span></button></div>${media}</div>
    <div class="grp items-grp"><div class="row grp-head"><span class="glabel-static">Devices</span><button type="button" class="pill add" data-pick-open="${k}" data-list="items">${PLUS}<span>Add</span></button></div>${items}</div>
  </div>`;
}

function renderRooms() {
  const rooms = catalog.rooms || [];
  if (!rooms.length) return `<div class="card"><p class="empty">No rooms</p></div>`;
  return rooms.map((r, i) => {
    const placeholder = r.area || r.name;
    return `<section class="card room-card${r.hidden ? ' is-off' : ''}" data-room="${esc(r.key)}"><div class="row room-head"><input class="txt name" type="text" maxlength="40" value="${esc(r.custom || '')}" placeholder="${esc(placeholder)}" data-room-name="${esc(r.key)}" aria-label="${esc(placeholder)} name">${moves('room', r.key, i, rooms.length)}${sw(!r.hidden, ` data-room-on="${esc(r.key)}" aria-label="${esc(r.name)}"`)}</div>${renderRoomCfg(r)}</section>`;
  }).join('');
}

// ---- Leaving: the entities the sidebar's Leaving button puts away (lights, switches, fans, TVs and other media players, covers, locks) ----
const LEAVING_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'light', label: 'Lights', d: ['light'] },
  { key: 'switch', label: 'Switches', d: ['switch', 'input_boolean'] },
  { key: 'fan', label: 'Fans', d: ['fan'] },
  { key: 'media_player', label: 'Media', d: ['media_player', 'remote'] },
  { key: 'cover', label: 'Covers', d: ['cover'] },
  { key: 'lock', label: 'Locks', d: ['lock'] },
];
const LEAVING_DOMAINS = new Set(LEAVING_FILTERS.flatMap((f) => f.d || []));
const LEAVING_KEY = '__leaving';
function leavingList() {
  if (!state.leaving || typeof state.leaving !== 'object') state.leaving = { entities: [] };
  if (!Array.isArray(state.leaving.entities)) state.leaving.entities = [];
  return state.leaving.entities;
}
function renderLeaving() {
  const ids = leavingList();
  const rows = ids.map((id, i) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-leaving-item="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(entSub(id))}</span></span>${moves('leaving', id, i, ids.length)}<button type="button" class="icon-btn rm" data-remove="${LEAVING_KEY}" data-list="leaving" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('');
  const set = !!(state.leaving && state.leaving.codeSet);
  const code = `<div class="row leave-code"><span class="lab">Code</span><input type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" autocapitalize="off" spellcheck="false" data-leaving-code placeholder="${set ? '••••' : ''}" value=""></div>`;
  return `<section class="card leaving-card"><div class="rcfg"><div class="grp">${code}<div class="row grp-head"><span class="glabel-static">Turn off</span><button type="button" class="pill add" data-pick-open="${LEAVING_KEY}" data-list="leaving">${PLUS}<span>Add</span></button></div>${rows}</div></div></section>`;
}

// ---- the entity picker: search everything Home Assistant has, narrowed by kind --------------------------------------------------
const picker = { key: '', list: 'items', q: '', filter: 'all' };

function pickerMatches() {
  const all = (catalog && catalog.entities) || [];
  const leaving = picker.list === 'leaving';
  const c = state && state.rooms && state.rooms.config && state.rooms.config[picker.key];
  const r = roomOf(picker.key);
  const cur = c || (r && r.config) || { main: { lights: [] }, items: [] };
  const ownRows = new Set((cur.items || []).map((x) => x.id));
  const mediaList = picker.list === 'media';
  const have = new Set(leaving ? leavingList() : mediaList ? roomMediaIds(picker.key, cur.media) : picker.list === 'main' ? [...(cur.main.lights || []), ...ownRows] : [...ownRows]);
  const f = (leaving ? LEAVING_FILTERS : FILTERS).find((x) => x.key === picker.filter) || FILTERS[0];
  const allowed = leaving ? LEAVING_DOMAINS : mediaList ? new Set(['media_player']) : picker.list === 'main' ? new Set(MAIN_FILTERS) : null;
  const words = picker.q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const e of all) {
    const d = e.domain;
    if (allowed && !allowed.has(d)) continue;
    if (f.d && !f.d.includes(d)) continue;
    if (f.key === 'other' && NAMED.has(d)) continue;
    if (f.key !== 'all' && !f.d && f.key !== 'other') continue;
    if (words.length) {
      const hay = `${e.name} ${e.id} ${e.area || ''} ${DOMAIN_LABEL[d] || d}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    out.push({ ...e, added: have.has(e.id), own: picker.list === 'main' && ownRows.has(e.id) });
    if (out.length >= 80) break;
  }
  return out;
}

function paintPicker(listOnly) {
  const host = $('#picker');
  if (!host) return;
  const rows = pickerMatches().map((e) => `<button type="button" class="pick-row${e.added ? ' added' : ''}" data-pick-add="${esc(e.id)}"${e.added ? ' disabled' : ''}><span class="lab">${esc(e.name)}<span class="sub">${esc(entSub(e.id))}</span></span><span class="pick-state">${e.own ? 'Own row' : e.added ? 'Added' : PLUS}</span></button>`).join('') || '<p class="empty">No matches</p>';
  if (listOnly) { const l = host.querySelector('[data-pick-list]'); if (l) { l.innerHTML = rows; return; } }
  const filters = (picker.list === 'media' ? [] : picker.list === 'leaving' ? LEAVING_FILTERS : picker.list === 'main' ? FILTERS.filter((f) => f.key === 'all' || MAIN_FILTERS.includes(f.key)) : FILTERS)
    .map((f) => `<button type="button" class="chip${picker.filter === f.key ? ' on' : ''}" data-pick-filter="${f.key}">${f.label}</button>`).join('');
  const r = roomOf(picker.key);
  const title = picker.list === 'leaving' ? 'Leaving' : picker.list === 'media' ? `${r ? r.name : ''} · Now Playing` : picker.list === 'main' ? `${r ? r.name : ''} · ${(viewCfg(r || { key: picker.key }).main.label) || WHOLE_LABEL}` : (r ? r.name : '');
  host.innerHTML = `<div class="picker-scrim"></div><div class="picker" role="dialog" aria-modal="true" aria-label="Add to ${esc(title)}">
    <div class="pick-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-pick-close aria-label="Close">${RM}</button></div>
    <div class="pick-search"><input class="txt find" type="search" autocomplete="off" spellcheck="false" maxlength="80" placeholder="Search" aria-label="Search entities" data-pick-q value="${esc(picker.q)}"></div>
    <div class="chips">${filters}</div>
    <div class="pick-list" data-pick-list>${rows}</div>
  </div>`;
  host.hidden = false;
}

function openPicker(key, list) {
  picker.key = key; picker.list = list === 'main' || list === 'leaving' || list === 'media' ? list : 'items'; picker.q = ''; picker.filter = 'all';
  let host = $('#picker');
  if (!host) { host = document.createElement('div'); host.id = 'picker'; host.className = 'picker-host'; document.body.appendChild(host); }
  paintPicker();
  const q = host.querySelector('[data-pick-q]');
  if (q) q.focus();
}

function closePicker() {
  const host = $('#picker');
  if (host) { host.hidden = true; host.innerHTML = ''; }
  picker.key = '';
}

function pickAdd(id) {
  if (picker.list === 'leaving') {
    const l = leavingList();
    if (!ent(id) || !LEAVING_DOMAINS.has(domainOf(id)) || l.includes(id)) return false;
    l.push(id);
    closePicker();
    paint();
    return true;
  }
  const c = cfgOf(picker.key);
  if (!c || !ent(id)) return false;
  if (picker.list === 'media') {
    if (!/^media_player\./.test(id)) return false;
    const have = roomMediaIds(picker.key, c.media);
    if (have.includes(id)) return false;
    c.media = [...have, id].map((x) => ({ id: x }));
  } else if (picker.list === 'main') {
    if (!/^(light|switch)\./.test(id) || c.main.lights.includes(id)) return false;
    c.main.lights.push(id);
  } else {
    if (c.items.some((x) => x.id === id)) return false;
    c.items.push({ id });
    // A light with its own row leaves Main, so Main never moves it.
    c.main.lights = c.main.lights.filter((x) => x !== id);
  }
  closePicker();
  paint();
  return true;
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picker.key) closePicker(); });
function renderCameras() {
  const cams = catalog.cameras || [];
  if (!cams.length) return `<section class="card"><p class="empty">No cameras</p></section>`;
  const rows = cams.map((c, i) => `<div class="row"><span class="lab">${esc(c.name)}</span>${moves('cam', c.id, i, cams.length)}${sw(!!c.on, ` data-cam-on="${esc(c.id)}"`)}</div>`).join('');
  return `<section class="card">${rows}</section>`;
}

// Christmas Lights: each candidate light or plug with Indoor/Outdoor and a switch, then every live Outdoor preset with a switch.
function ensureXmas() {
  if (!state.christmas || typeof state.christmas !== 'object') state.christmas = { entities: {}, presets: { exclude: [] } };
  if (!state.christmas.entities || typeof state.christmas.entities !== 'object') state.christmas.entities = {};
  if (!state.christmas.presets || !Array.isArray(state.christmas.presets.exclude)) state.christmas.presets = { exclude: [] };
  return state.christmas;
}

function xmasRow(e) {
  const zone = (z, label) => `<button type="button" class="seg-b${e.zone === z ? ' on' : ''}" data-xzone="${z}" data-id="${esc(e.id)}" aria-pressed="${e.zone === z}">${label}</button>`;
  const sub = [e.id, e.powers ? `Powers ${e.powers}` : '', e.main ? `Main ${e.main}` : '', e.available ? '' : 'Unavailable'].filter(Boolean).join(' · ');
  return `<div class="row${e.on ? '' : ' is-off'}"><span class="lab">${esc(e.name)}<span class="sub">${esc(sub)}</span></span><span class="seg" role="group" aria-label="${esc(e.name)} location">${zone('indoor', 'Indoor')}${zone('outdoor', 'Outdoor')}</span>${sw(!!e.on, ` data-xon="${esc(e.id)}" aria-label="${esc(e.name)}"`)}</div>`;
}

function renderChristmas() {
  const x = catalog.christmas || { entities: [], presets: [] };
  const ents = x.entities || [];
  // Exactly what the room can show, grouped by where it shows: controllers first, then switches (Kasa plugs), then other plugs.
  const rank = (e) => (e.kind === 'wled' || (e.id.startsWith('light.') && !e.power) ? 0 : e.power ? 1 : 2);
  const zoneList = (z) => ents.filter((e) => e.zone === z).sort((a, b) => rank(a) - rank(b));
  const group = (title, list, gap) => (list.length ? `<h2${gap ? ' class="h2-gap"' : ''}>${title}</h2>${list.map(xmasRow).join('')}` : '');
  const outd = zoneList('outdoor');
  const ind = zoneList('indoor');
  const lights = ents.length
    ? `<section class="card">${group('Outdoor', outd, false)}${group('Indoor', ind, outd.length > 0)}</section>`
    : `<section class="card"><p class="empty">No Christmas lights</p></section>`;
  const pre = x.presets || [];
  const n = pre.filter((p) => p.on).length;
  const presets = pre.length
    ? `<section class="card"><div class="row pre-head"><span class="lab">Outdoor Presets<span class="sub">${n} of ${pre.length} included</span></span><button type="button" class="pill" data-xall="1">All</button><button type="button" class="pill" data-xall="0">None</button></div><div class="pre-list">${pre.map((p, i) => `<div class="row"><span class="lab pre-name">${esc(p.option)}</span>${sw(!!p.on, ` data-xpre="${i}" aria-label="${esc(p.option)}"`)}</div>`).join('')}</div></section>`
    : `<section class="card"><p class="empty">No presets</p></section>`;
  return lights + presets;
}

function setXmasEntity(id, patch) {
  const e = ((catalog.christmas && catalog.christmas.entities) || []).find((c) => c.id === id);
  if (!e) return false;
  Object.assign(e, patch);
  ensureXmas().entities[id] = { on: !!e.on, zone: e.zone === 'outdoor' ? 'outdoor' : 'indoor' };
  paint();
  return true;
}

function syncXmasPresets() {
  ensureXmas().presets = { exclude: ((catalog.christmas && catalog.christmas.presets) || []).filter((p) => !p.on).map((p) => p.option) };
}

function renderClimate() {
  const cl = catalog.climate || { pills: [], defaults: {}, entities: [] };
  const list = cl.entities || [];
  const rows = (cl.pills || []).map((p) => {
    const cur = (state.climate && state.climate[p.key]) || { id: '', name: '' };
    const def = (cl.defaults && cl.defaults[p.key]) || '';
    const opts = `<option value=""${cur.id ? '' : ' selected'}>Automatic</option>${list.map((e) => `<option value="${esc(e.id)}"${e.id === cur.id ? ' selected' : ''}>${esc(e.name)}</option>`).join('')}`;
    return `<div class="row"><input class="txt name" type="text" maxlength="40" value="${esc(cur.name)}" placeholder="${esc(def)}" data-climate-name="${esc(p.key)}" aria-label="${esc(def)} name"><select data-climate-id="${esc(p.key)}" aria-label="${esc(def)} thermostat">${opts}</select></div>`;
  }).join('');
  return `<section class="card">${rows}</section>`;
}

// TV's (v2.9.128): one row per physical TV; a name or room set here goes to every entry of that TV. TV's in no room sit under Other devices.
let tvOtherOpen = false;
const tvGroupOf = (key) => (catalog.tvGroups || []).find((g) => g.key === key);

function tvRow(g, rooms) {
  const STATE = { playing: 'Playing', paused: 'Paused', unavailable: 'Unavailable' };
  const sel = g.room || 'none';
  const opts = [{ key: 'none', name: 'Not shown' }, ...rooms];
  if (!opts.some((r) => r.key === sel)) opts.push({ key: sel, name: sel });
  const options = opts.map((r) => `<option value="${esc(r.key)}"${r.key === sel ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
  return `<div class="row" data-tv-row="${esc(g.key)}"><input class="txt name" type="text" maxlength="40" value="${esc(g.name || '')}" placeholder="${esc(g.def)}" data-tv-name="${esc(g.key)}" aria-label="${esc(g.def)} name"><select data-tv-room="${esc(g.key)}" aria-label="${esc(g.def)} room">${options}</select><span class="lab tv-meta">${esc(STATE[g.state] || '')}</span></div>`;
}

function renderTvs() {
  const list = catalog.tvGroups || [];
  if (!list.length) return `<section class="card"><p class="empty">No TVs</p></section>`;
  const rooms = catalog.tvRooms || [];
  const main = list.filter((g) => !g.other);
  const other = list.filter((g) => g.other);
  const mainHtml = main.length ? `<section class="card" data-tv-main>${main.map((g) => tvRow(g, rooms)).join('')}</section>` : '';
  const otherHtml = other.length
    ? `<section class="card tv-other${tvOtherOpen ? ' open' : ''}"><button type="button" class="tv-other-btn" data-tv-other aria-expanded="${tvOtherOpen}"><span>Other devices (${other.length})</span><svg class="chev" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><div class="tv-other-list" data-tv-other-list${tvOtherOpen ? '' : ' hidden'}>${other.map((g) => tvRow(g, rooms)).join('')}</div></section>`
    : '';
  return mainHtml + otherHtml;
}

function renderIdle() {
  return `<section class="card"><div class="row"><span class="lab">Idle timeout</span><input class="num" type="number" min="10" max="600" step="1" value="${esc(state.idle.timeout)}" data-idle-timeout aria-label="Idle timeout in seconds"> <span class="unit">seconds</span></div><div class="row"><span class="lab">Show music when idle</span>${sw(!!state.idle.music, ' data-idle-music')}</div><div class="row"><span class="lab">Show live games when idle</span>${sw(state.idle.liveGames !== false, ' data-idle-live')}</div></section>`;
}

// This Panel: choices that belong to the device in your hand. Stored in this browser only, never in the house settings.
function renderPanel() {
  return `<section class="card"><h2>Full Screen Now Playing</h2><div class="row"><span class="lab">Movies &amp; TV</span>${sw(overlayOn('movie'), ' data-overlay="movie" aria-label="Movies and TV full screen"')}</div><div class="row"><span class="lab">Music</span>${sw(overlayOn('music'), ' data-overlay="music" aria-label="Music full screen"')}</div></section>`;
}

function renderWeather() {
  const list = catalog.weather || [];
  if (list.length < 2) return `<section class="card"><p class="empty">One weather entity</p></section>`;
  const cur = state.weather.entity || (list[0] && list[0].id) || '';
  const opts = list.map((w) => `<option value="${esc(w.id)}"${w.id === cur ? ' selected' : ''}>${esc(w.name || w.id)}</option>`).join('');
  return `<section class="card"><div class="row"><span class="lab">Weather</span><select data-weather aria-label="Weather">${opts}</select></div></section>`;
}

// Wallpaper: the seasonal Unsplash photo behind Home (on or off, scrim strength) and the Unsplash access key. The key is never sent
// back in full: the server gives a masked form, and the field stays empty until a new key is pasted.
function ensureWallpaper() {
  const w = state.wallpaper && typeof state.wallpaper === 'object' ? state.wallpaper : {};
  state.wallpaper = { on: w.on !== false, scrim: Number.isFinite(Number(w.scrim)) ? Math.min(90, Math.max(20, Math.round(Number(w.scrim)))) : 55 };
  return state.wallpaper;
}

function renderWallpaper() {
  const w = ensureWallpaper();
  const k = catalog.wallpaper || { hasKey: false, masked: '' };
  return `<section class="card"><div class="row"><span class="lab">Seasonal wallpaper</span>${sw(w.on, ' data-wp-on aria-label="Seasonal wallpaper"')}</div><div class="row"><span class="lab">Scrim</span><input class="rng" type="range" min="20" max="90" step="5" value="${w.scrim}" data-wp-scrim aria-label="Scrim strength"> <span class="unit" data-wp-scrim-v>${w.scrim}%</span></div></section>`
    + `<section class="card"><h2>Unsplash</h2><div class="row"><span class="lab">API Key</span><input class="txt key" type="password" autocomplete="off" spellcheck="false" maxlength="120" value="" placeholder="${esc(k.hasKey ? k.masked : 'Access Key')}" data-wp-key aria-label="Unsplash access key"><button type="button" class="pill" data-wp-save>Save</button><button type="button" class="pill" data-wp-test>Test</button><span class="unit" data-wp-msg aria-live="polite"></span></div></section>`;
}

// v2.9.192: Room Photos. Each room's tile photo with a way to replace it. A picked image is shrunk to a tablet-sized JPEG here, then
// sent to /api/room-images/<room>; the files live on the server (data/room-images), not in settings.
const CAMERA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l1.6-2h6.8L17 8h3v11H4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="13.5" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
let roomImages = {};
let photoErr = '';
const photoOf = (r) => customPhotoUrl(r.key) || defaultPhotoUrl(r);

function renderPhotos() {
  const rooms = (catalog.rooms || []).filter((r) => !r.hidden);
  if (!rooms.length) return `<div class="card"><p class="empty">No rooms</p></div>`;
  const rows = rooms.map((r) => {
    const url = photoOf(r);
    const custom = !!roomImages[r.key];
    return `<div class="row photo-row" data-photo-row="${esc(r.key)}"><button type="button" class="rp-thumb" data-rp-pick="${esc(r.key)}" aria-label="Change photo for ${esc(r.name)}">`
      + `<span class="rp-img"${url ? ` style="background-image:url('${esc(url)}')"` : ''}></span><span class="rp-cam">${CAMERA}</span></button>`
      + `<span class="lab">${esc(r.name)}</span>${photoErr && photoErr.key === r.key ? `<span class="rp-err">${esc(photoErr.text)}</span>` : ''}`
      + `${custom ? `<button type="button" class="pill" data-rp-reset="${esc(r.key)}">Reset to default</button>` : ''}</div>`;
  }).join('');
  return `<section class="card photos-card">${rows}<input type="file" accept="image/*" hidden data-rp-file></section>`;
}

async function shrinkToJpeg(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) throw new Error('encode');
  return blob;
}

async function photoRequest(key, method, body) {
  try {
    const res = await fetch(`/api/room-images/${encodeURIComponent(key)}`, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'image/jpeg' } : {}, body });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#photos')}`); return null; }
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function uploadPhoto(key, file) {
  photoErr = '';
  let blob;
  try { blob = await shrinkToJpeg(file); } catch { photoErr = { key, text: 'Unsupported image' }; paint(); return; }
  const row = $(`[data-photo-row="${CSS.escape(key)}"]`);
  if (row) row.classList.add('busy');
  const j = await photoRequest(key, 'PUT', blob);
  if (j && j.ok) { roomImages = j.images || {}; setRoomImages(roomImages); flashSaved(); } else photoErr = { key, text: j && j.error ? j.error : 'Upload failed' };
  paint();
}

async function resetPhoto(key) {
  photoErr = '';
  const j = await photoRequest(key, 'DELETE');
  if (j && j.ok) { roomImages = j.images || {}; setRoomImages(roomImages); flashSaved(); } else photoErr = { key, text: 'Upload failed' };
  paint();
}

async function loadRoomPhotos() {
  try {
    const res = await fetch('/api/room-images', { credentials: 'same-origin', cache: 'no-store' });
    const j = res.ok ? await res.json() : null;
    roomImages = j && j.ok && j.images ? j.images : {};
  } catch { roomImages = {}; }
  setRoomImages(roomImages);
}
let photoKey = '';

// v2.9.196: App Background. The picture behind every page of the panel (not Weather's skies, not the idle wallpaper). A picked image is shrunk
// here to at most 2560 px on the long side and sent as a JPEG; the file lives on the server (data/app-background). No picture set means
// the default blue gradient, shown in the thumbnail.
let appBg = { custom: false, url: '' };
let appBgErr = '';
let appBgBusy = false;

function renderBackground() {
  const thumb = appBg.custom && appBg.url ? ` style="background-image:url('${esc(appBg.url)}')"` : '';
  return `<section class="card photos-card"><div class="row photo-row${appBgBusy ? ' busy' : ''}" data-bg-row><button type="button" class="rp-thumb ab-thumb" data-ab-pick aria-label="Change app background">`
    + `<span class="rp-img${appBg.custom ? '' : ' ab-default'}"${thumb}></span><span class="rp-cam">${CAMERA}</span></button>`
    + `<span class="lab">App Background</span>${appBgErr ? `<span class="rp-err">${esc(appBgErr)}</span>` : ''}`
    + `${appBg.custom ? '<button type="button" class="pill" data-ab-reset>Reset to default</button>' : ''}</div>`
    + `<input type="file" accept="image/jpeg,image/png,image/webp" hidden data-ab-file></section>`;
}

async function shrinkBackground(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d');
  g.fillStyle = '#0B1829'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.86));
  if (!blob) throw new Error('encode');
  return blob;
}

async function appBgRequest(method, body) {
  try {
    const res = await fetch('/api/app-background', { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'image/jpeg' } : {}, body });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#background')}`); return null; }
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function uploadBackground(file) {
  appBgErr = '';
  let blob;
  try { blob = await shrinkBackground(file); } catch { appBgErr = 'Unsupported image'; paint(); return; }
  appBgBusy = true; paint();
  const j = await appBgRequest('PUT', blob);
  appBgBusy = false;
  if (j && j.ok) { appBg = { custom: !!j.custom, url: j.url || '' }; applyAppBackground(appBg.custom ? appBg.url : ''); flashSaved(); } else appBgErr = j && j.error ? j.error : 'Upload failed';
  paint();
}

async function resetBackground() {
  appBgErr = '';
  const j = await appBgRequest('DELETE');
  if (j && j.ok) { appBg = { custom: false, url: '' }; applyAppBackground(''); flashSaved(); } else appBgErr = 'Upload failed';
  paint();
}

async function loadBackground() {
  const j = await loadAppBackground();
  appBg = j && j.ok ? { custom: !!j.custom, url: j.url || '' } : { custom: false, url: '' };
}

// v2.9.216: Weather Backgrounds. One picture per sky the Weather screen tells apart (seven conditions, each by day and by night). A slot with no
// picture shows the built-in sky in its thumbnail and on the Weather screen. A picked image is shrunk like the App Background (at most 2560 px
// on the long side, sent as a JPEG); the files live on the server (data/weather-backgrounds).
const WX_BG = [['clear', 'Clear'], ['partly', 'Partly Cloudy'], ['cloudy', 'Cloudy'], ['rain', 'Rain'], ['snow', 'Snow'], ['storm', 'Thunderstorm'], ['fog', 'Fog']];
let wxBg = {};
let wxBgErr = { slot: '', text: '' };
let wxBgBusy = '';
let wxBgSlot = '';

function wxBgCell(kind, label, tod) {
  const slot = `${kind}-${tod}`;
  const url = wxBg[slot];
  const img = url || `/img/sky/${slot}-sm.jpg`;
  return `<div class="wb-cell${wxBgBusy === slot ? ' busy' : ''}" data-wb-cell="${slot}"><button type="button" class="rp-thumb wb-thumb" data-wb-pick="${slot}" aria-label="Change ${esc(label)} ${tod} background">`
    + `<span class="rp-img" style="background-image:url('${esc(img)}')"></span><span class="wb-tag">${tod === 'day' ? 'Day' : 'Night'}</span><span class="rp-cam">${CAMERA}</span></button>`
    + `<div class="wb-under">${url ? `<button type="button" class="pill" data-wb-reset="${slot}">Reset to default</button>` : ''}</div></div>`;
}

function renderWeatherBackgrounds() {
  const rows = WX_BG.map(([kind, label]) => `<div class="row photo-row wb-row" data-wb-row="${kind}"><span class="lab">${esc(label)}</span>`
    + `${wxBgErr.slot && wxBgErr.slot.startsWith(`${kind}-`) ? `<span class="rp-err">${esc(wxBgErr.text)}</span>` : ''}`
    + `<div class="wb-cells">${wxBgCell(kind, label, 'day')}${wxBgCell(kind, label, 'night')}</div></div>`).join('');
  return `<section class="card photos-card">${rows}<input type="file" accept="image/jpeg,image/png,image/webp" hidden data-wb-file></section>`;
}

async function wxBgRequest(slot, method, body) {
  try {
    const res = await fetch(`/api/weather-backgrounds/${encodeURIComponent(slot)}`, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'image/jpeg' } : {}, body });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#weatherbg')}`); return null; }
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function uploadWxBackground(slot, file) {
  wxBgErr = { slot: '', text: '' };
  let blob;
  try { blob = await shrinkBackground(file); } catch { wxBgErr = { slot, text: 'Unsupported image' }; paint(); return; }
  wxBgBusy = slot; paint();
  const j = await wxBgRequest(slot, 'PUT', blob);
  wxBgBusy = '';
  if (j && j.ok) { wxBg = { ...wxBg, [slot]: j.url }; applyWeatherBackgrounds(wxBg); flashSaved(); } else wxBgErr = { slot, text: j && j.error ? j.error : 'Upload failed' };
  paint();
}

async function resetWxBackground(slot) {
  wxBgErr = { slot: '', text: '' };
  const j = await wxBgRequest(slot, 'DELETE');
  if (j && j.ok) { const next = { ...wxBg }; delete next[slot]; wxBg = next; applyWeatherBackgrounds(wxBg); flashSaved(); } else wxBgErr = { slot, text: 'Upload failed' };
  paint();
}

async function loadWxBackgrounds() {
  const j = await loadWeatherBackgrounds();
  wxBg = {};
  if (j && j.ok) for (const [slot, c] of Object.entries(j.custom || {})) if (c && c.url) wxBg[slot] = c.url;
}

// v2.9.195: App Logos. The logo shown before the app name on the Home tile's playing line. A picked PNG, JPEG or WebP is sent as it is
// (transparency kept); the files live on the server (data/app-logos).
let appLogoState = { logos: {}, apps: [] };
let logoErr = '';
let logoKey = '';
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

function renderLogos() {
  const apps = appLogoState.apps.length ? appLogoState.apps : [];
  if (!apps.length) return `<div class="card"><p class="empty">No apps</p></div>`;
  const rows = apps.map((a) => {
    const custom = !!appLogoState.logos[a.key];
    return `<div class="row photo-row logo-row" data-logo-row="${esc(a.key)}"><button type="button" class="rp-thumb al-thumb" data-al-pick="${esc(a.key)}" aria-label="Change logo for ${esc(a.name)}">`
      + `${logoHtml(a.key, 'al-img')}<span class="rp-cam">${CAMERA}</span></button>`
      + `<span class="lab">${esc(a.name)}</span>${logoErr && logoErr.key === a.key ? `<span class="rp-err">${esc(logoErr.text)}</span>` : ''}`
      + `${custom ? `<button type="button" class="pill" data-al-reset="${esc(a.key)}">Reset to default</button>` : ''}</div>`;
  }).join('');
  return `<section class="card photos-card">${rows}<input type="file" accept="image/png,image/jpeg,image/webp" hidden data-al-file></section>`;
}

async function logoRequest(key, method, body) {
  try {
    const res = await fetch(`/api/app-logos/${encodeURIComponent(key)}`, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': body.type || 'application/octet-stream' } : {}, body });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#logos')}`); return null; }
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function uploadLogo(key, file) {
  logoErr = '';
  if (!LOGO_TYPES.includes(file.type)) { logoErr = { key, text: 'Use a PNG, JPEG or WebP image' }; paint(); return; }
  const row = $(`[data-logo-row="${CSS.escape(key)}"]`);
  if (row) row.classList.add('busy');
  const j = await logoRequest(key, 'PUT', file);
  if (j && j.ok) { appLogoState.logos = j.logos || {}; setAppLogos(appLogoState.logos); flashSaved(); } else logoErr = { key, text: j && j.error ? j.error : 'Upload failed' };
  paint();
}

async function resetLogo(key) {
  logoErr = '';
  const j = await logoRequest(key, 'DELETE');
  if (j && j.ok) { appLogoState.logos = j.logos || {}; setAppLogos(appLogoState.logos); flashSaved(); } else logoErr = { key, text: 'Upload failed' };
  paint();
}

async function loadAppLogos() {
  try {
    const res = await fetch('/api/app-logos', { credentials: 'same-origin', cache: 'no-store' });
    const j = res.ok ? await res.json() : null;
    if (j && j.ok) { appLogoState = { logos: j.logos || {}, apps: Array.isArray(j.apps) ? j.apps : [] }; setAppLogos(appLogoState.logos); }
  } catch { /* keep */ }
}


function ensureTheme() {
  const sel = themeFromSettings(state);
  state.theme = { selector: sel };
  return sel;
}

function setTheme(partial) {
  const next = { ...ensureTheme(), ...partial };
  state.theme = { selector: next };
  applyTheme(next);
  syncThemeDom(next);
  return true;
}

function syncThemeDom(sel) {
  const t = sel || ensureTheme();
  for (const b of $$('[data-theme-color]')) b.classList.toggle('on', b.dataset.themeColor.toUpperCase() === t.color);
  const custom = $('[data-theme-custom]');
  if (custom) {
    custom.value = t.color;
    const lab = custom.closest('.swatch');
    if (lab) {
      lab.style.setProperty('--sw', t.color);
      lab.classList.toggle('on', !THEME_SWATCHES.some((s) => s.color.toUpperCase() === t.color));
    }
  }
  const fill = $('[data-theme-fill]');
  if (fill) fill.value = String(t.fill);
  const fillV = $('[data-theme-fill-v]');
  if (fillV) fillV.textContent = `${t.fill}%`;
  const outline = $('[data-theme-outline]');
  if (outline) outline.checked = t.outline;
  const glow = $('[data-theme-glow]');
  if (glow) glow.checked = t.glow;
}

function renderTheme() {
  const t = ensureTheme();
  const swatches = THEME_SWATCHES.map((s) => {
    const on = s.color.toUpperCase() === t.color ? ' on' : '';
    return `<button type="button" class="swatch${on}" style="--sw: ${s.color}" data-theme-color="${s.color}" aria-label="${s.name}" aria-pressed="${s.color.toUpperCase() === t.color}"></button>`;
  }).join('');
  const customOn = THEME_SWATCHES.some((s) => s.color.toUpperCase() === t.color) ? '' : ' on';
  return `<section class="card theme-card">`
    + `<div class="theme-preview" aria-hidden="true"><div class="theme-preview-rail"><span class="theme-pill on">Rooms</span><span class="theme-pill">Weather</span></div></div>`
    + `<div class="row"><span class="lab">Color</span><div class="swatches">${swatches}<label class="swatch custom${customOn}" style="--sw: ${t.color}"><input type="color" value="${t.color}" data-theme-custom aria-label="Custom color"></label></div></div>`
    + `<div class="row"><span class="lab">Fill</span><input class="rng" type="range" min="0" max="100" step="1" value="${t.fill}" data-theme-fill aria-label="Fill"><span class="unit" data-theme-fill-v>${t.fill}%</span></div>`
    + `<div class="row"><span class="lab">Outline</span>${sw(t.outline, ' data-theme-outline aria-label="Outline"')}</div>`
    + `<div class="row"><span class="lab">Glow</span>${sw(t.glow, ' data-theme-glow aria-label="Glow"')}</div>`
    + `<div class="row"><button type="button" class="pill" data-theme-reset>Reset to default</button></div>`
    + `</section>`;
}

async function wallpaperPost(url, key) {
  try {
    const res = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#wallpaper')}`); return null; }
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function wallpaperAction(kind, btn) {
  const input = $('[data-wp-key]'); const msg = $('[data-wp-msg]');
  const typed = input ? input.value.trim() : '';
  if (btn.disabled) return;
  btn.disabled = true;
  if (msg) msg.textContent = '';
  if (kind === 'test') {
    const j = await wallpaperPost('/api/wallpaper/test', typed);
    if (msg) msg.textContent = j && j.message ? j.message : 'Unreachable';
  } else if (typed) {
    const j = await wallpaperPost('/api/wallpaper/key', typed);
    if (j && j.ok) { catalog.wallpaper = { hasKey: j.hasKey, masked: j.masked, source: j.source }; paint(); const m2 = $('[data-wp-msg]'); if (m2) m2.textContent = 'Saved'; return; }
    if (msg) msg.textContent = 'Invalid key';
  }
  btn.disabled = false;
}

function renderSpotify() {
  if (!spotify.configured) return '';
  return `<section class="card"><button type="button" class="row act" data-spotify-reconnect>Reconnect Spotify</button></section>`;
}

function renderMedia() {
  const rows = state.media.rows;
  const rowHtml = Object.keys(ROW_LABEL).map((k) => `<div class="row"><span class="lab">${esc(ROW_LABEL[k])}</span>${sw(rows[k] !== false, ` data-row-on="${k}"`)}</div>`).join('');
  const tvs = catalog.playTo || [];
  const tvHtml = tvs.length ? tvs.map((r, i) => `<div class="row"><span class="lab">${esc(r.name)}</span>${moves('play', r.id, i, tvs.length)}${sw(!r.hidden, ` data-play-on="${esc(r.id)}"`)}</div>`).join('') : '';
  return `${renderSpotify()}<section class="card"><h2>Home rows</h2>${rowHtml}</section>${tvHtml ? `<section class="card"><h2>Play on TV</h2>${tvHtml}</section>` : ''}`;
}

// Favorites: TV shows from the Plex library for the Favorites pill in Video Home.
function favItems() {
  if (!state.favorites || !Array.isArray(state.favorites.items)) state.favorites = { items: [] };
  return state.favorites.items;
}
function renderFavorites() {
  const favs = favItems();
  const list = favs.length
    ? favs.map((f, i) => `<div class="row"><span class="lab">${esc(f.title)}</span>${moves('fav', f.rk, i, favs.length)}<button type="button" class="pill" data-fav-rm="${esc(f.rk)}">Remove</button></div>`).join('')
    : '<p class="empty">No favorites</p>';
  return `<section class="card"><div class="row"><input class="txt find" type="search" autocomplete="off" spellcheck="false" maxlength="100" placeholder="Search TV shows" aria-label="Search TV shows" data-fav-q></div><div class="finds" data-fav-results></div></section><section class="card"><h2>Favorites</h2>${list}</section>`;
}

// Buttons: the Zigbee buttons in settings.buttons. Room, show and cooldown are read on every press, so a change applies at once.
function roomChoices(cur) {
  const rooms = (catalog.playTo || []).map((r) => ({ id: r.id, name: r.name }));
  const hit = rooms.find((r) => r.name === cur || r.id === cur);
  const opts = rooms.map((r) => `<option value="${esc(r.name)}"${hit && hit.id === r.id ? ' selected' : ''}>${esc(r.name)}</option>`);
  if (!hit && cur) opts.unshift(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`);
  return opts.join('');
}
function renderButtons() {
  const items = (state.buttons && Array.isArray(state.buttons.items)) ? state.buttons.items : [];
  if (!items.length) return '<section class="card"><p class="empty">No buttons</p></section>';
  return items.map((b) => `<section class="card" data-btn="${esc(b.id)}"><h2>${esc(b.name || b.id)}</h2>`
    + `<div class="row"><span class="lab">Room</span><select data-btn-room="${esc(b.id)}" aria-label="Room">${roomChoices(b.room)}</select></div>`
    + `<div class="row"><span class="lab">Show<span class="sub">${esc(b.show || '')}</span></span><button type="button" class="pill" data-btn-show="${esc(b.id)}">Change</button></div>`
    + `<div class="row" data-btn-find="${esc(b.id)}" hidden><input class="txt find" type="search" autocomplete="off" spellcheck="false" maxlength="100" placeholder="Search TV shows" aria-label="Search TV shows" data-btn-q="${esc(b.id)}"></div><div class="finds" data-btn-results="${esc(b.id)}"></div>`
    + `<div class="row"><span class="lab">Cooldown</span><input class="num" type="number" min="0" max="1440" step="1" inputmode="numeric" value="${esc(String(Math.round((b.cooldownSeconds == null ? 1800 : b.cooldownSeconds) / 60)))}" data-btn-cooldown="${esc(b.id)}" aria-label="Cooldown in minutes"> <span class="unit">minutes</span></div>`
    + '</section>').join('');
}
function buttonOf(id) {
  return ((state.buttons && state.buttons.items) || []).find((b) => b.id === id) || null;
}

// The show search for both pickers: Plex TV shows only. A newer query replaces an older one's results.
const findSeq = {};
let findTimer = 0;
async function runFind(input) {
  const fav = input.hasAttribute('data-fav-q');
  const id = fav ? 'fav' : input.dataset.btnQ;
  const box = fav ? $('[data-fav-results]') : $(`[data-btn-results="${CSS.escape(id)}"]`);
  if (!box) return;
  const q = input.value.trim();
  const my = (findSeq[id] = (findSeq[id] || 0) + 1);
  if (!q) { box.innerHTML = ''; return; }
  let items = null;
  try {
    const res = await fetch(`/api/favorites/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', cache: 'no-store' });
    const j = await res.json().catch(() => null);
    items = res.ok && j && Array.isArray(j.items) ? j.items : null;
  } catch { items = null; }
  if (my !== findSeq[id] || !box.isConnected) return;
  if (!items) { box.innerHTML = '<p class="empty">Plex is not reachable</p>'; return; }
  if (!items.length) { box.innerHTML = '<p class="empty">No shows found</p>'; return; }
  const have = new Set(favItems().map((f) => f.rk));
  box.innerHTML = items.map((x) => {
    const lab = `<span class="lab">${esc(x.title)}${x.sub ? `<span class="sub">${esc(x.sub)}</span>` : ''}</span>`;
    if (fav) {
      return have.has(x.rk)
        ? `<div class="row">${lab}<button type="button" class="pill" disabled>Added</button></div>`
        : `<div class="row">${lab}<button type="button" class="pill" data-fav-add="${esc(x.rk)}" data-title="${esc(x.title)}">Add</button></div>`;
    }
    return `<div class="row">${lab}<button type="button" class="pill" data-btn-pick="${esc(id)}" data-rk="${esc(x.rk)}" data-title="${esc(x.title)}">Choose</button></div>`;
  }).join('');
}
function queueFind(input) {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => runFind(input), 250);
}

async function reconnectSpotify(btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await fetch('/api/spotify/connect', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconnect: true, next: '/settings#media' }),
    });
    if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#media')}`); return; }
    if (!res.ok) { btn.disabled = false; return; }
    const body = await res.json().catch(() => null);
    const url = body && typeof body.url === 'string' ? body.url : '';
    if (/^https:\/\//.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) { location.assign(url); return; }
  } catch { /* stay on the page */ }
  btn.disabled = false;
}

async function loadSpotify() {
  try {
    const res = await fetch('/api/spotify/web', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) return;
    const j = await res.json().catch(() => null);
    spotify = {
      configured: !!(j && j.configured),
      connected: !!(j && j.connected),
      need: j && Array.isArray(j.need) ? j.need : [],
    };
  } catch { /* leave the last known status */ }
}

function paint() {
  const page = $('#page');
  const html = { rooms: renderRooms, cameras: renderCameras, christmas: renderChristmas, wallpaper: renderWallpaper, background: renderBackground, weatherbg: renderWeatherBackgrounds, photos: renderPhotos, logos: renderLogos, theme: renderTheme, climate: renderClimate, idle: renderIdle, weather: renderWeather, media: renderMedia, favorites: renderFavorites, buttons: renderButtons, tvs: renderTvs, leaving: renderLeaving, panel: renderPanel }[section]();
  page.innerHTML = html;
  $('#title').textContent = TITLES[section] || 'Settings';
  for (const a of $$('[data-nav]')) a.classList.toggle('on', a.dataset.nav === section);
  const weatherNav = $('[data-nav="weather"]');
  if (weatherNav) weatherNav.hidden = !((catalog.weather || []).length > 1);
  if (section === 'weather' && weatherNav && weatherNav.hidden) show('rooms');
  if (state) applyTheme(themeFromSettings(state));
}

function show(name) {
  if (!TITLES[name] || (name === 'weather' && !((catalog.weather || []).length > 1))) name = 'rooms';
  section = name;
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  paint();
}

function syncCamerasFromCatalog() {
  const cams = catalog.cameras || [];
  const present = new Set(cams.map((c) => c.id));
  const prev = state.cameras || { order: [], hidden: [], seeded: false };
  state.cameras = {
    order: [...cams.map((c) => c.id), ...(prev.order || []).filter((id) => !present.has(id))],
    hidden: [...cams.filter((c) => !c.on).map((c) => c.id), ...(prev.hidden || []).filter((id) => !present.has(id))],
    seeded: true,
  };
}

const roomOf = (key) => (catalog.rooms || []).find((r) => r.key === key);

function applyDomChange(t) {
  if (!state || !catalog) return false;
  if (t.matches && t.matches('[data-leaving-code]')) {
    const v = String(t.value || '').replace(/\D/g, '').slice(0, 4);
    if (t.value !== v) t.value = v;
    if (!state.leaving || typeof state.leaving !== 'object') state.leaving = { entities: [] };
    if (v.length === 4) { state.leaving.code = v; return true; }
    delete state.leaving.code;
    return false;
  }
  if (t.matches && t.matches('[data-btn-room]')) {
    const b = buttonOf(t.dataset.btnRoom);
    if (!b || !t.value) return false;
    b.room = t.value;
    return true;
  }
  if (t.matches && t.matches('[data-btn-cooldown]')) {
    const b = buttonOf(t.dataset.btnCooldown);
    const n = Math.round(Number(t.value));
    if (!b || t.value === '' || !Number.isFinite(n) || n < 0) return false;
    b.cooldownSeconds = Math.min(1440, n) * 60; // minutes on the page, seconds in settings
    return true;
  }
  if (t.matches && t.matches('[data-xon]')) return setXmasEntity(t.dataset.xon, { on: !!t.checked });
  if (t.matches && t.matches('[data-xpre]')) {
    const p = ((catalog.christmas && catalog.christmas.presets) || [])[Number(t.dataset.xpre)];
    if (!p) return false;
    p.on = !!t.checked;
    syncXmasPresets();
    paint();
    return true;
  }
  const roomName = t.closest && t.closest('[data-room-name]');
  if (roomName) {
    const key = roomName.dataset.roomName;
    const v = roomName.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    const names = { ...(state.rooms.names || {}) };
    if (v) names[key] = v; else delete names[key];
    state.rooms.names = names;
    const r = roomOf(key);
    if (r) { r.custom = v; r.name = v || r.area || r.name; }
    return true;
  }
  const floor = t.closest && t.closest('[data-room-floor]');
  if (floor) {
    const c = cfgOf(floor.dataset.roomFloor);
    if (!c) return false;
    if (floor.value) c.floor = floor.value; else delete c.floor;
    return true;
  }
  const mainLabel = t.closest && t.closest('[data-main-label]');
  if (mainLabel) {
    const c = cfgOf(mainLabel.dataset.mainLabel);
    if (!c) return false;
    c.main.label = mainLabel.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    return true;
  }
  const itemName = t.closest && t.closest('[data-item-name]');
  if (itemName) {
    const c = cfgOf(itemName.dataset.itemName);
    const it = c && c.items.find((x) => x.id === itemName.dataset.eid);
    if (!it) return false;
    const v = itemName.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (v) it.name = v; else delete it.name;
    return true;
  }
  const camOn = t.closest && t.closest('[data-cam-on]');
  if (camOn) {
    const c = (catalog.cameras || []).find((x) => x.id === camOn.dataset.camOn);
    if (c) c.on = camOn.checked;
    syncCamerasFromCatalog();
    return true;
  }
  const tvName = t.closest && t.closest('[data-tv-name]');
  if (tvName) {
    const g = tvGroupOf(tvName.dataset.tvName);
    if (!g) return false;
    const names = { ...((state.tvs && state.tvs.names) || {}) };
    const v = tvName.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    for (const id of g.ids) { if (v) names[id] = v; else delete names[id]; }
    state.tvs = { ...state.tvs, names };
    g.name = v;
    return true;
  }
  const tvRoom = t.closest && t.closest('[data-tv-room]');
  if (tvRoom) {
    const g = tvGroupOf(tvRoom.dataset.tvRoom);
    if (!g) return false;
    const rooms = { ...((state.tvs && state.tvs.rooms) || {}) };
    for (const id of g.ids) rooms[id] = tvRoom.value;
    state.tvs = { ...state.tvs, rooms };
    g.room = tvRoom.value === 'none' ? '' : tvRoom.value;
    return true;
  }
  const climateName = t.closest && t.closest('[data-climate-name]');
  if (climateName) {
    const k = climateName.dataset.climateName;
    state.climate = state.climate || {};
    state.climate[k] = { ...(state.climate[k] || { id: '' }), name: climateName.value.replace(/\s+/g, ' ').trim().slice(0, 40) };
    return true;
  }
  const climateId = t.closest && t.closest('[data-climate-id]');
  if (climateId) {
    const k = climateId.dataset.climateId;
    state.climate = state.climate || {};
    state.climate[k] = { ...(state.climate[k] || { name: '' }), id: climateId.value };
    return true;
  }
  const roomOn = t.closest && t.closest('[data-room-on]');
  if (roomOn) {
    const key = roomOn.dataset.roomOn;
    const on = roomOn.checked;
    const hidden = new Set(state.rooms.hidden || []);
    if (on) hidden.delete(key); else hidden.add(key);
    state.rooms.hidden = [...hidden];
    const row = (catalog.rooms || []).find((r) => r.key === key);
    if (row) row.hidden = !on;
    const card = roomOn.closest('[data-room]');
    if (card) card.classList.toggle('is-off', !on);
    return true;
  }
  const rowOn = t.closest && t.closest('[data-row-on]');
  if (rowOn) {
    state.media.rows[rowOn.dataset.rowOn] = rowOn.checked;
    return true;
  }
  const playOn = t.closest && t.closest('[data-play-on]');
  if (playOn) {
    const id = playOn.dataset.playOn;
    const hidden = new Set(state.playTo.hidden || []);
    if (playOn.checked) hidden.delete(id); else hidden.add(id);
    state.playTo.hidden = [...hidden];
    const row = (catalog.playTo || []).find((r) => r.id === id);
    if (row) row.hidden = !playOn.checked;
    return true;
  }
  const music = t.closest && t.closest('[data-idle-music]');
  if (t.matches && t.matches('[data-wp-on]')) { ensureWallpaper().on = !!t.checked; return true; }
  if (t.matches && t.matches('[data-wp-scrim]')) {
    ensureWallpaper().scrim = Math.min(90, Math.max(20, Math.round(Number(t.value) || 55)));
    const v = $('[data-wp-scrim-v]'); if (v) v.textContent = `${state.wallpaper.scrim}%`;
    return true;
  }
  if (music) { state.idle.music = music.checked; return true; }
  const live = t.closest && t.closest('[data-idle-live]');
  if (live) { state.idle.liveGames = live.checked; return true; }
  const idleTo = t.closest && t.closest('[data-idle-timeout]');
  if (idleTo) { state.idle.timeout = idleTo.value; return true; }
  const weather = t.closest && t.closest('[data-weather]');
  if (weather) { state.weather.entity = weather.value; return true; }
  if (t.matches && t.matches('[data-theme-fill]')) {
    return setTheme({ fill: Math.min(100, Math.max(0, Math.round(Number(t.value) || 0))) });
  }
  if (t.matches && t.matches('[data-theme-custom]')) {
    const v = String(t.value || '').toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(v)) return false;
    return setTheme({ color: v });
  }
  const outline = t.closest && t.closest('[data-theme-outline]');
  if (outline) return setTheme({ outline: !!outline.checked });
  const glow = t.closest && t.closest('[data-theme-glow]');
  if (glow) return setTheme({ glow: !!glow.checked });
  return false;
}

function applyMove(btn) {
  const kind = btn.dataset.move;
  const dir = Number(btn.dataset.dir);
  const id = btn.dataset.id;
  if (kind === 'room') {
    catalog.rooms = moveItem(catalog.rooms, id, 'key', dir);
    state.rooms.order = catalog.rooms.map((r) => r.key);
    paint();
    return true;
  }
  if (kind === 'play') {
    catalog.playTo = moveItem(catalog.playTo, id, 'id', dir);
    state.playTo.order = catalog.playTo.map((r) => r.id);
    paint();
    return true;
  }
  if (kind === 'fav') {
    state.favorites.items = moveItem(favItems(), id, 'rk', dir);
    paint();
    return true;
  }
  if (kind === 'cam') {
    catalog.cameras = moveItem(catalog.cameras || [], id, 'id', dir);
    syncCamerasFromCatalog();
    paint();
    return true;
  }
  if (kind === 'leaving') {
    state.leaving.entities = moveItem(leavingList(), id, 'id', dir);
    paint();
    return true;
  }
  if (kind === 'media') {
    const i = id.indexOf(':');
    const c = cfgOf(id.slice(0, i));
    if (!c) return false;
    c.media = moveItem(roomMediaIds(id.slice(0, i), c.media).map((x) => ({ id: x })), id.slice(i + 1), 'id', dir);
    paint();
    return true;
  }
  if (kind === 'item') {
    const i = id.indexOf(':');
    const c = cfgOf(id.slice(0, i));
    if (!c) return false;
    c.items = moveItem(c.items, id.slice(i + 1), 'id', dir);
    paint();
    return true;
  }
  return false;
}

function removeFrom(key, id, list) {
  if (list === 'leaving') { state.leaving.entities = leavingList().filter((x) => x !== id); paint(); return true; }
  const c = cfgOf(key);
  if (!c) return false;
  if (list === 'media') c.media = roomMediaIds(key, c.media).filter((x) => x !== id).map((x) => ({ id: x }));
  else if (list === 'main') c.main.lights = c.main.lights.filter((x) => x !== id);
  else c.items = c.items.filter((x) => x.id !== id);
  paint();
  return true;
}

function flashSaved() {
  const el = $('#saved');
  el.hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { el.hidden = true; }, 1600);
}

async function save() {
  if (!state) return;
  const my = ++seq;
  try {
    const res = await fetch('/api/settings', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
    const j = await res.json().catch(() => null);
    if (my !== seq) return;
    if (res.ok && j && j.ok && j.settings) {
      state = j.settings;
      if (j.catalog) catalog = j.catalog;
      const inp = document.querySelector('[data-leaving-code]');
      if (inp && state.leaving && state.leaving.codeSet) { inp.value = ''; inp.placeholder = '••••'; }
      flashSaved();
    }
  } catch { /* keep the last saved copy */ }
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 280);
}

async function load() {
  const res = await fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' });
  if (res.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings')}`); return; }
  const j = await res.json();
  if (!j || !j.ok) return;
  state = j.settings;
  catalog = j.catalog || { rooms: [], weather: [], playTo: [] };
  applyTheme(themeFromSettings(state));
  await loadSpotify();
  await loadRoomPhotos();
  await loadAppLogos();
  await loadBackground();
  await loadWxBackgrounds();
  const hash = (location.hash || '#rooms').slice(1);
  show(hash);
}

document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('[data-ab-pick]')) { const f = $('[data-ab-file]'); if (f) { f.value = ''; f.click(); } return; }
  if (e.target.closest && e.target.closest('[data-ab-reset]')) { resetBackground(); return; }
  const wbp = e.target.closest && e.target.closest('[data-wb-pick]');
  if (wbp) { wxBgSlot = wbp.dataset.wbPick; const f = $('[data-wb-file]'); if (f) { f.value = ''; f.click(); } return; }
  const wbr = e.target.closest && e.target.closest('[data-wb-reset]');
  if (wbr) { resetWxBackground(wbr.dataset.wbReset); return; }
  const alp = e.target.closest && e.target.closest('[data-al-pick]');
  if (alp) { logoKey = alp.dataset.alPick; const f = $('[data-al-file]'); if (f) { f.value = ''; f.click(); } return; }
  const alr = e.target.closest && e.target.closest('[data-al-reset]');
  if (alr) { resetLogo(alr.dataset.alReset); return; }
  const rpp = e.target.closest && e.target.closest('[data-rp-pick]');
  if (rpp) { photoKey = rpp.dataset.rpPick; const f = $('[data-rp-file]'); if (f) { f.value = ''; f.click(); } return; }
  const rpr = e.target.closest && e.target.closest('[data-rp-reset]');
  if (rpr) { resetPhoto(rpr.dataset.rpReset); return; }
  const nav = e.target.closest && e.target.closest('[data-nav]');
  if (nav) { e.preventDefault(); show(nav.dataset.nav); return; }
  const tsw = e.target.closest && e.target.closest('[data-theme-color]');
  if (tsw && state) { setTheme({ color: tsw.dataset.themeColor }); queueSave(); return; }
  const trs = e.target.closest && e.target.closest('[data-theme-reset]');
  if (trs && state) { setTheme({ ...THEME_DEFAULTS }); queueSave(); return; }
  const wps = e.target.closest && e.target.closest('[data-wp-save], [data-wp-test]');
  if (wps) { e.preventDefault(); wallpaperAction(wps.matches('[data-wp-test]') ? 'test' : 'save', wps); return; }
  const rec = e.target.closest && e.target.closest('[data-spotify-reconnect]');
  if (rec) { e.preventDefault(); reconnectSpotify(rec); return; }
  const mv = e.target.closest && e.target.closest('[data-move]');
  if (mv) { if (applyMove(mv)) queueSave(); return; }
  const xz = e.target.closest && e.target.closest('[data-xzone]');
  if (xz) { if (setXmasEntity(xz.dataset.id, { zone: xz.dataset.xzone })) queueSave(); return; }
  const xa = e.target.closest && e.target.closest('[data-xall]');
  if (xa && catalog && catalog.christmas) {
    for (const p of catalog.christmas.presets || []) p.on = xa.dataset.xall === '1';
    syncXmasPresets(); paint(); queueSave(); return;
  }
  const fadd = e.target.closest && e.target.closest('[data-fav-add]');
  if (fadd && state) {
    const items = favItems();
    const rk = fadd.dataset.favAdd;
    if (!items.some((f) => f.rk === rk)) items.push({ rk, title: fadd.dataset.title || '' });
    fadd.outerHTML = '<button type="button" class="pill" disabled>Added</button>';
    const q = $('[data-fav-q]');
    const results = $('[data-fav-results]');
    const keep = results ? results.innerHTML : '';
    paint();
    const q2 = $('[data-fav-q]');
    if (q && q2) q2.value = q.value;
    const r2 = $('[data-fav-results]');
    if (r2) r2.innerHTML = keep;
    queueSave();
    return;
  }
  const frm = e.target.closest && e.target.closest('[data-fav-rm]');
  if (frm && state) {
    state.favorites.items = favItems().filter((f) => f.rk !== frm.dataset.favRm);
    paint(); queueSave(); return;
  }
  const tvo = e.target.closest && e.target.closest('[data-tv-other]');
  if (tvo) {
    tvOtherOpen = !tvOtherOpen;
    tvo.setAttribute('aria-expanded', String(tvOtherOpen));
    const card = tvo.closest('.tv-other');
    if (card) card.classList.toggle('open', tvOtherOpen);
    const listEl = $('[data-tv-other-list]');
    if (listEl) listEl.hidden = !tvOtherOpen;
    return;
  }
  const bshow = e.target.closest && e.target.closest('[data-btn-show]');
  if (bshow) {
    const row = $(`[data-btn-find="${CSS.escape(bshow.dataset.btnShow)}"]`);
    if (row) { row.hidden = !row.hidden; if (!row.hidden) { const inp = row.querySelector('input'); if (inp) inp.focus(); } }
    return;
  }
  const bpick = e.target.closest && e.target.closest('[data-btn-pick]');
  if (bpick && state) {
    const b = buttonOf(bpick.dataset.btnPick);
    if (!b) return;
    b.show = bpick.dataset.title || b.show;
    b.rk = bpick.dataset.rk;
    paint(); queueSave(); return;
  }
  const pk = e.target.closest && e.target.closest('[data-pick-add]');
  if (pk) { if (pickAdd(pk.dataset.pickAdd)) queueSave(); return; }
  const pf = e.target.closest && e.target.closest('[data-pick-filter]');
  if (pf) { picker.filter = pf.dataset.pickFilter; paintPicker(); return; }
  if (e.target.closest && (e.target.closest('[data-pick-close]') || e.target.matches('.picker-scrim'))) { closePicker(); return; }
  const op = e.target.closest && e.target.closest('[data-pick-open]');
  if (op) { openPicker(op.dataset.pickOpen, op.dataset.list); return; }
  const rm = e.target.closest && e.target.closest('[data-remove]');
  if (rm) { if (removeFrom(rm.dataset.remove, rm.dataset.eid, rm.dataset.list)) queueSave(); }
});
document.addEventListener('change', (e) => {
  if (e.target && e.target.matches && e.target.matches('[data-ab-file]')) { const f = e.target.files && e.target.files[0]; if (f) uploadBackground(f); return; }
  if (e.target && e.target.matches && e.target.matches('[data-wb-file]')) { const f = e.target.files && e.target.files[0]; if (f && wxBgSlot) uploadWxBackground(wxBgSlot, f); return; }
  if (e.target && e.target.matches && e.target.matches('[data-al-file]')) { const f = e.target.files && e.target.files[0]; if (f && logoKey) uploadLogo(logoKey, f); return; }
  if (e.target && e.target.matches && e.target.matches('[data-rp-file]')) { const f = e.target.files && e.target.files[0]; if (f && photoKey) uploadPhoto(photoKey, f); return; }
  const ov = e.target.closest && e.target.closest('[data-overlay]');
  if (ov) { if (setOverlay(ov.dataset.overlay, ov.checked)) flashSaved(); return; }
  if (applyDomChange(e.target)) queueSave();
});
document.addEventListener('input', (e) => {
  if (e.target && e.target.matches && e.target.matches('[data-fav-q], [data-btn-q]')) { queueFind(e.target); return; }
  if (e.target && e.target.matches && e.target.matches('[data-pick-q]')) { picker.q = e.target.value; paintPicker(true); return; }
  if (e.target && e.target.matches && e.target.matches('[data-idle-timeout], [data-wp-scrim], [data-theme-fill], [data-theme-custom], [data-btn-cooldown], [data-item-name], [data-main-label], [data-leaving-code]')) {
    if (applyDomChange(e.target)) queueSave();
  }
});
window.addEventListener('hashchange', () => show((location.hash || '#rooms').slice(1)));

load().catch(() => {});
