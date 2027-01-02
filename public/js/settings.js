// Desktop Settings: Rooms (Main and each room's list), Cameras, Climate, Idle, Weather, Media, Favorites, Buttons, and Reconnect Spotify.
// Rooms and cameras come from Home Assistant; Settings only arranges them. Auto-saves to the server.
import { FLOORS } from './room-rows.js';
import { isMainId, setMainLight } from './rooms.js';
import { roomMediaIds } from './room-media.js';
import { setOverlay, isWallTablet, voiceEnabled, setVoiceEnabled, voiceAlwaysOn, setVoiceAlwaysOn, voicePauseIdle, setVoicePauseIdle } from './panel-prefs.js';
import { customPhotoUrl, defaultPhotoUrl, setRoomImages } from './room-photos.js';
import { logoHtml, setAppLogos } from './app-logos.js';
import { applyAppBackground, loadAppBackground } from './app-background.js';
import { applyWeatherBackgrounds, loadWeatherBackgrounds } from './weather-backgrounds.js';
import { applyTheme, THEME_DEFAULTS, THEME_SWATCHES, themeFromSettings } from './theme.js';
import { initCalendarSettings, renderCalendarSettings } from './settings-calendar.js';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TITLES = { calendar: 'Calendar', rooms: 'Rooms', cameras: 'Cameras', climate: 'Climate', christmas: 'Christmas Lights', notifications: 'Notifications', wallpaper: 'Wallpaper', background: 'App Background', weatherbg: 'Weather Backgrounds', photos: 'Room Photos', logos: 'App Logos', theme: 'Theme', idle: 'Idle', weather: 'Weather', media: 'Media', voice: 'Voice', favorites: 'Favorites', buttons: 'Buttons', tvs: 'TVs', leaving: 'Leaving', panel: 'This Panel' };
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
const entSub = (id) => { const e = ent(id); const d = DOMAIN_LABEL[domainOf(id)] || domainOf(id).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()); return [d, e && e.area, ((catalog.christmas && catalog.christmas.away) || []).includes(id) ? 'Put away' : e && e.offline ? 'Offline' : ''].filter(Boolean).join(' · '); };

// The room's list in state, created from what the room shows today the first time it is edited.
function cfgOf(key) {
  if (!state || !key) return null;
  state.rooms.config = state.rooms.config || {};
  if (!state.rooms.config[key]) {
    const r = roomOf(key);
    const c = (r && r.config) || { main: { label: '', lights: [] }, items: [] };
    state.rooms.config[key] = { main: { label: c.main.label || '', lights: [...(c.main.lights || [])] }, items: (c.items || []).map((x) => ({ ...x })), ...(Array.isArray(c.media) ? { media: c.media.map((x) => ({ ...x })) } : {}), ...(c.floor ? { floor: c.floor } : {}), ...(c.temp ? { temp: c.temp } : {}), ...(Array.isArray(c.spots) ? { spots: c.spots.map((x) => ({ ...x })) } : {}), ...(Array.isArray(c.screen) ? { screen: c.screen.map((p) => [...p]) } : {}) };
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
  const mainSw = (id, on) => sw(on, ` data-main-on="${k}" data-eid="${esc(id)}" aria-label="${esc(entName(id))} on ${WHOLE_LABEL}"`);
  const lights = (c.main.lights || []).map((id) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-main-light="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(entSub(id))}</span></span>${mainSw(id, true)}<button type="button" class="icon-btn rm" data-remove="${k}" data-list="main" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('');
  const offMain = (c.items || []).filter((x) => isMainId(x.id)).map((x) => `<div class="row ent${ent(x.id) ? '' : ' missing'}" data-off-main="${esc(x.id)}"><span class="lab">${esc(x.name || entName(x.id))}<span class="sub">Has its own switch in the room</span></span>${mainSw(x.id, false)}</div>`).join('');
  const items = (c.items || []).map((it, i) => `<div class="row ent${ent(it.id) ? '' : ' missing'}" data-item="${esc(it.id)}"><span class="lab"><input class="txt iname" type="text" maxlength="40" value="${esc(it.name || '')}" placeholder="${esc(entName(it.id))}" data-item-name="${k}" data-eid="${esc(it.id)}" aria-label="${esc(entName(it.id))} name"><span class="sub">${esc(entSub(it.id))}</span></span>${moves('item', `${r.key}:${it.id}`, i, c.items.length)}<button type="button" class="icon-btn rm" data-remove="${k}" data-list="items" data-eid="${esc(it.id)}" aria-label="Remove ${esc(entName(it.id))}">${RM}</button></div>`).join('');
  const mediaIds = roomMediaIds(r.key, c.media);
  const media = mediaIds.map((id, i) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-media-item="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(entSub(id))}</span></span>${moves('media', `${r.key}:${id}`, i, mediaIds.length)}<button type="button" class="icon-btn rm" data-remove="${k}" data-list="media" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('');
  const floorOpts = [['', 'None'], ...FLOORS.map((f) => [f.key, f.label])].map(([v, l]) => `<option value="${v}"${(c.floor || '') === v ? ' selected' : ''}>${l}</option>`).join('');
  // v2.9.264: the room's own temperature sensor; without one the room shows its floor's reading
  const fl = FLOORS.find((f) => f.key === c.floor);
  const fallback = fl ? `Using the ${fl.label} temperature` : 'No sensor, and no floor chosen';
  const tempRow = c.temp
    ? `<div class="row ent${ent(c.temp) ? '' : ' missing'}" data-temp-item="${esc(c.temp)}"><span class="lab">${esc(entName(c.temp))}<span class="sub">${esc(entSub(c.temp))}</span></span><button type="button" class="icon-btn rm" data-remove="${k}" data-list="temp" data-eid="${esc(c.temp)}" aria-label="Remove ${esc(entName(c.temp))}">${RM}</button></div>`
    : `<div class="row"><span class="lab"><span class="sub">${esc(fallback)}</span></span></div>`;
  return `<div class="rcfg">
    <div class="grp floor-grp"><div class="row grp-head"><span class="glabel-static">Floor</span><select class="floor-sel" data-room-floor="${k}" aria-label="${esc(r.name)} floor">${floorOpts}</select></div></div>
    <div class="grp temp-grp"><div class="row grp-head"><span class="glabel-static">Temperature</span><button type="button" class="pill add" data-pick-open="${k}" data-list="temp">${PLUS}<span>${c.temp ? 'Change' : 'Add sensor'}</span></button></div>${tempRow}</div>
    <div class="grp main-grp"><div class="row grp-head"><input class="txt glabel" type="text" maxlength="40" value="${esc(c.main.label || '')}" placeholder="${WHOLE_LABEL}" data-main-label="${k}" aria-label="${esc(r.name)} ${WHOLE_LABEL} name"><button type="button" class="pill add" data-pick-open="${k}" data-list="main">${PLUS}<span>Add light</span></button></div><div class="row"><span class="lab"><span class="sub">The room’s main switch and slider control the lights turned on here. The others stay in the room with their own switch.</span></span></div>${lights}${offMain}</div>
    <div class="grp media-grp"><div class="row grp-head"><span class="glabel-static">Now Playing</span><button type="button" class="pill add" data-pick-open="${k}" data-list="media">${PLUS}<span>Add</span></button></div>${media}</div>
    <div class="grp items-grp"><div class="row grp-head"><span class="glabel-static">Devices</span><button type="button" class="pill add" data-pick-open="${k}" data-list="items">${PLUS}<span>Add</span></button></div>${items}</div>
  </div>`;
}

// v2.9.251: Rooms and Room Photos list each room collapsed (its name and a one-line summary); the arrow opens it. Every visit to Settings starts
// with all of them collapsed; a room stays open while it is being edited.
const openRooms = new Set(); // Rooms
const openPhotos = new Set(); // Room Photos
const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const expBtn = (attr, key, open, name) => `<button type="button" class="exp${open ? ' open' : ''}" ${attr}="${esc(key)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(name)}">${CHEV}</button>`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function roomSummary(r) {
  const c = viewCfg(r);
  const nl = (c.main.lights || []).length; const ni = (c.items || []).length;
  const fl = FLOORS.find((f) => f.key === c.floor);
  return [fl ? fl.label : '', c.temp ? 'own temp sensor' : '', plural(nl, 'light'), ni ? plural(ni, 'device') : ''].filter(Boolean).join(' · ');
}
function renderRooms() {
  const rooms = catalog.rooms || [];
  if (!rooms.length) return `<div class="card"><p class="empty">No rooms</p></div>`;
  return rooms.map((r, i) => {
    const placeholder = r.area || r.name;
    const open = openRooms.has(r.key);
    return `<section class="card room-card${r.hidden ? ' is-off' : ''}${open ? ' open' : ' shut'}" data-room="${esc(r.key)}"><div class="row room-head">${expBtn('data-room-exp', r.key, open, r.name)}<span class="lab room-lab"><input class="txt name" type="text" maxlength="40" value="${esc(r.custom || '')}" placeholder="${esc(placeholder)}" data-room-name="${esc(r.key)}" aria-label="${esc(placeholder)} name">${open ? '' : `<span class="sub room-sum" data-room-exp="${esc(r.key)}">${esc(roomSummary(r))}</span>`}</span>${moves('room', r.key, i, rooms.length)}${sw(!r.hidden, ` data-room-on="${esc(r.key)}" aria-label="${esc(r.name)}"`)}</div>${open ? renderRoomCfg(r) : ''}</section>`;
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
const isCamList = (list) => list === 'cam';
const picker = { key: '', list: 'items', q: '', filter: 'all', asset: '' };

function pickerMatches() {
  const all = (catalog && catalog.entities) || [];
  const leaving = picker.list === 'leaving';
  const camList = isCamList(picker.list);
  const c = state && state.rooms && state.rooms.config && state.rooms.config[picker.key];
  const r = roomOf(picker.key);
  const cur = c || (r && r.config) || { main: { lights: [] }, items: [] };
  const ownRows = new Set((cur.items || []).map((x) => x.id));
  const mediaList = picker.list === 'media';
  const tempList = picker.list === 'temp';
  const assetList = picker.list === 'asset';
  const asA = assetList ? assetOf(picker.key, picker.asset) : null;
  const have = new Set(camList ? camIds() : assetList ? (asA && asA.entity ? [asA.entity] : []) : tempList ? (cur.temp ? [cur.temp] : []) : leaving ? leavingList() : mediaList ? roomMediaIds(picker.key, cur.media) : picker.list === 'main' ? [...(cur.main.lights || []), ...ownRows] : [...ownRows]);
  const f = (leaving ? LEAVING_FILTERS : FILTERS).find((x) => x.key === picker.filter) || FILTERS[0];
  const allowed = camList ? new Set(['camera']) : tempList ? new Set(['sensor', 'climate']) : leaving ? LEAVING_DOMAINS : mediaList ? new Set(['media_player']) : picker.list === 'main' ? new Set(MAIN_FILTERS) : null;
  const words = picker.q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const e of all) {
    const d = e.domain;
    if (allowed && !allowed.has(d)) continue;
    if (tempList && d === 'sensor' && e.dc !== 'temperature') continue;
    if (f.d && !f.d.includes(d)) continue;
    if (f.key === 'other' && NAMED.has(d)) continue;
    if (f.key !== 'all' && !f.d && f.key !== 'other') continue;
    if (words.length) {
      const hay = `${e.name} ${e.id} ${e.area || ''} ${DOMAIN_LABEL[d] || d}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    out.push({ ...e, added: have.has(e.id), own: picker.list === 'main' && ownRows.has(e.id) });
    if (assetList && have.has(e.id)) out[out.length - 1].added = false; // the linked one can be picked again (a no-op), others replace it
    if (out.length >= 80) break;
  }
  return out;
}

function paintPicker(listOnly) {
  const host = $('#picker');
  if (!host) return;
  const rows = pickerMatches().map((e) => `<button type="button" class="pick-row${e.added ? ' added' : ''}" data-pick-add="${esc(e.id)}"${e.added ? ' disabled' : ''}><span class="lab">${esc(e.name)}<span class="sub">${esc(isCamList(picker.list) ? e.id : entSub(e.id))}</span></span><span class="pick-state">${e.own ? 'Own row' : e.added ? 'Added' : PLUS}</span></button>`).join('') || '<p class="empty">No matches</p>';
  if (listOnly) { const l = host.querySelector('[data-pick-list]'); if (l) { l.innerHTML = rows; return; } }
  const filters = (picker.list === 'media' || picker.list === 'temp' || isCamList(picker.list) ? [] : picker.list === 'leaving' ? LEAVING_FILTERS : picker.list === 'main' ? FILTERS.filter((f) => f.key === 'all' || MAIN_FILTERS.includes(f.key)) : FILTERS)
    .map((f) => `<button type="button" class="chip${picker.filter === f.key ? ' on' : ''}" data-pick-filter="${f.key}">${f.label}</button>`).join('');
  const r = roomOf(picker.key);
  const title = picker.list === 'cam' ? 'Cameras' : picker.list === 'asset' ? `${r ? r.name : ''} · ${(assetOf(picker.key, picker.asset) || {}).name || 'Asset'}` : picker.list === 'leaving' ? 'Leaving' : picker.list === 'temp' ? `${r ? r.name : ''} · Temperature` : picker.list === 'media' ? `${r ? r.name : ''} · Now Playing` : picker.list === 'main' ? `${r ? r.name : ''} · ${(viewCfg(r || { key: picker.key }).main.label) || WHOLE_LABEL}` : (r ? r.name : '');
  host.innerHTML = `<div class="picker-scrim"></div><div class="picker" role="dialog" aria-modal="true" aria-label="Add to ${esc(title)}">
    <div class="pick-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-pick-close aria-label="Close">${RM}</button></div>
    <div class="pick-search"><input class="txt find" type="search" autocomplete="off" spellcheck="false" maxlength="80" placeholder="Search" aria-label="Search entities" data-pick-q value="${esc(picker.q)}"></div>
    <div class="chips">${filters}</div>
    <div class="pick-list" data-pick-list>${rows}</div>
  </div>`;
  host.hidden = false;
}

function openPicker(key, list, asset = '') {
  picker.asset = asset; picker.key = key; picker.list = list === 'main' || list === 'leaving' || list === 'media' || list === 'asset' || list === 'temp' || isCamList(list) ? list : 'items'; picker.q = ''; picker.filter = 'all';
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
  if (isCamList(picker.list)) {
    const ids = camIds();
    if (!ent(id) || domainOf(id) !== 'camera' || ids.includes(id)) return false;
    setCamIds([...ids, id]);
    closePicker();
    paint();
    return true;
  }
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
  if (picker.list === 'asset') {
    const a = assetOf(picker.key, picker.asset);
    if (!a) return false;
    a.entity = id; if (!a.name) a.name = entName(id).slice(0, 40);
    queueSave(); closePicker(); paint();
    return true;
  }
  if (picker.list === 'temp') {
    if (!/^(sensor|climate)\./.test(id)) return false;
    c.temp = id; // one sensor per room: a new pick replaces it
  } else if (picker.list === 'media') {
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
// The app's cameras, picked from every camera entity Home Assistant has.
const CAMS_KEY = '_cameras';
const camIds = () => (catalog.cameras || []).filter((c) => c.on).map((c) => c.id);
function setCamIds(ids) {
  const all = new Map((catalog.cameras || []).map((c) => [c.id, c]));
  const on = ids.map((id) => ({ ...(all.get(id) || { id, name: entName(id) }), on: true }));
  catalog.cameras = [...on, ...[...all.values()].filter((c) => !ids.includes(c.id)).map((c) => ({ ...c, on: false }))];
  syncCamerasFromCatalog();
}
function renderCameras() {
  const ids = camIds();
  const rows = ids.map((id, i) => `<div class="row ent${ent(id) ? '' : ' missing'}" data-cam-item="${esc(id)}"><span class="lab">${esc(entName(id))}<span class="sub">${esc(id)}</span></span>${moves('cam', id, i, ids.length)}<button type="button" class="icon-btn rm" data-remove="${CAMS_KEY}" data-list="cam" data-eid="${esc(id)}" aria-label="Remove ${esc(entName(id))}">${RM}</button></div>`).join('') || '<p class="empty">No cameras</p>';
  return `<section class="card"><div class="rcfg"><div class="grp"><div class="row grp-head"><span class="glabel-static">Shown on the tablet and phone</span><button type="button" class="pill add" data-pick-open="${CAMS_KEY}" data-list="cam">${PLUS}<span>Add camera</span></button></div>${rows}</div></div></section>`;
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
  const up = x.up !== false;
  const say = xmasBusy ? (up ? 'Turning them off…' : 'Turning them on…') : xmasNote || (up ? 'Off turns them all off and takes them out of the rooms' : 'Put away. On puts each one back in its room and turns it on');
  const master = ents.length ? `<section class="card"><div class="row"><span class="lab">Christmas Lights<span class="sub" role="status">${esc(say)}</span></span><label class="sw"><input type="checkbox" role="switch" data-xmas-up aria-label="All Christmas lights"${up !== xmasBusy ? ' checked' : ''}${xmasBusy ? ' disabled' : ''}></label></div></section>` : '';
  const pre = x.presets || [];
  const n = pre.filter((p) => p.on).length;
  const presets = pre.length
    ? `<section class="card"><div class="row pre-head"><span class="lab">Outdoor Presets<span class="sub">${n} of ${pre.length} included</span></span><button type="button" class="pill" data-xall="1">All</button><button type="button" class="pill" data-xall="0">None</button></div><div class="pre-list">${pre.map((p, i) => `<div class="row"><span class="lab pre-name">${esc(p.option)}</span>${sw(!!p.on, ` data-xpre="${i}" aria-label="${esc(p.option)}"`)}</div>`).join('')}</div></section>`
    : `<section class="card"><p class="empty">No presets</p></section>`;
  return master + lights + presets;
}

// v2.9.323: the one switch for all of them (POST /api/christmas).
let xmasBusy = false;
let xmasNote = '';
async function switchXmas(on) {
  if (xmasBusy) return;
  xmasBusy = true; xmasNote = '';
  paint();
  try {
    clearTimeout(saveTimer);
    await save(); // an edit made just before goes first
    seq += 1;
    const res = await fetch('/api/christmas', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
    const j = await res.json().catch(() => null);
    if (j && j.ok) {
      state = j.settings; catalog = j.catalog;
      if (j.failed.length) xmasNote = `No answer from ${j.failed.join(', ')}`;
      flashSaved();
    } else xmasNote = (j && j.error) || 'Could not reach the server';
  } catch { xmasNote = 'Could not reach the server'; }
  xmasBusy = false;
  paint();
}

function setXmasEntity(id, patch) {
  const e = ((catalog.christmas && catalog.christmas.entities) || []).find((c) => c.id === id);
  if (!e) return false;
  Object.assign(e, patch);
  ensureXmas().entities[id] = { on: !!e.on, zone: e.zone === 'outdoor' ? 'outdoor' : 'indoor' };
  // one newly turned on joins its room, like the rest
  if (patch.on && e.place && catalog.christmas.up !== false) {
    const c = roomOf(e.place.key) && cfgOf(e.place.key);
    if (c && ![...c.main.lights, ...c.items.map((i) => i.id)].some((i) => e.place.parts.includes(i))) c.items.push({ ...e.place.item });
  }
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
  // v2.9.243: the Home screen: what the panel shows on start, after idle and from the clock: the Rooms list or one room, open full screen
  const homeOpts = [['', 'Rooms list'], ...(catalog.rooms || []).filter((r) => !r.hidden).map((r) => [r.key, r.name])]
    .map(([k, n]) => `<option value="${esc(k)}"${(state.idle.homeRoom || '') === k ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const home = `<section class="card"><h2>Home Screen</h2><div class="row"><span class="lab">Home screen<span class="sub">Shown on start, when idle, and from the clock</span></span><select data-idle-home aria-label="Home screen">${homeOpts}</select></div></section>`;
  return home + renderFullScreen() + `<section class="card"><div class="row"><span class="lab">Idle timeout</span><input class="num" type="number" min="10" max="600" step="1" value="${esc(state.idle.timeout)}" data-idle-timeout aria-label="Idle timeout in seconds"> <span class="unit">seconds</span></div><div class="row"><span class="lab">Show music when idle</span>${sw(!!state.idle.music, ' data-idle-music')}</div><div class="row"><span class="lab">Show live games when idle</span>${sw(state.idle.liveGames !== false, ' data-idle-live')}</div></section>`;
}

// v2.9.324: how long before a game or a Live TV program its Notify Me goes to the phone. Must match NOTIFY_MINUTES in lib/settings.js.
const NOTIFY_MINUTES = [0, 5, 10, 15, 30, 60];
function renderNotifications() {
  const n = state.notifications || {};
  const pick = (k, label, d) => `<div class="row"><span class="lab">${label}</span><select data-notify="${k}" aria-label="${label}">${NOTIFY_MINUTES.map((m) => `<option value="${m}"${m === (n[k] ?? d) ? ' selected' : ''}>${m === 0 ? 'When it starts' : m === 60 ? '1 hour before' : `${m} minutes before`}</option>`).join('')}</select></div>`;
  return `<section class="card"><h2>Notify Me</h2>${pick('games', 'Sports', 15)}${pick('shows', 'Live TV', 5)}<div class="row"><span class="lab">Phones<span class="sub">Each phone turns on Reminders in its own app, under Notifications. Reminders set on the wall tablet go to all of them.</span></span></div></section>`;
}

// v2.9.226: the full-screen Now Playing switches live on the Idle page (where they are looked for). They belong to the device in your
// hand: stored in this browser only, never in the house settings. Off, that screen never takes over, neither when playback starts nor
// when the panel goes idle. Music full screen is the Music page (sidebar kept) on its Now Playing view.
function renderFullScreen() {
  return `<section class="card"><h2>Full Screen Now Playing</h2><div class="row"><span class="lab">Movies &amp; TV full screen<span class="sub">When a movie or show starts, and when idle</span></span>${sw(state.idle.movieFull !== false, ' data-overlay="movie" aria-label="Movies and TV full screen"')}</div><div class="row"><span class="lab">Music full screen<span class="sub">Opens the Music page when music starts</span></span>${sw(state.idle.musicFull !== false, ' data-overlay="music" aria-label="Music full screen"')}</div></section>`;
}
const renderPanel = renderFullScreen;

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
    const lights = spotLights(r);
    const placed = new Set((viewCfg(r).spots || []).filter((sp) => lights.includes(sp.id)).map((sp) => sp.id)).size;
    const open = openPhotos.has(r.key) || spotRoom === r.key;
    const nAssets = ((viewCfg(r).assets) || []).length;
    const sum = [lights.length ? (placed ? `${placed} of ${lights.length} placed` : 'Nothing placed yet') : '', viewCfg(r).screen ? 'TV placed' : '', open ? '' : (customPhotoUrl(`${r.key}__off`) ? 'Lights-off photo' : ''), open || !nAssets ? '' : plural(nAssets, 'picture')].filter(Boolean).join(' · ') || 'Nothing placed';
    return `<div class="row photo-row${open ? ' open' : ' shut'}" data-photo-row="${esc(r.key)}">${expBtn('data-photo-exp', r.key, open, r.name)}<button type="button" class="rp-thumb" data-rp-pick="${esc(r.key)}" aria-label="Change photo for ${esc(r.name)}">`
      + `<span class="rp-img"${url ? ` style="background-image:url('${esc(url)}')"` : ''}></span><span class="rp-cam">${CAMERA}</span></button>`
      + `<span class="lab rp-lab" data-photo-exp="${esc(r.key)}">${esc(r.name)}<span class="sub">${esc(sum)}</span></span>${photoErr && photoErr.key === r.key ? `<span class="rp-err">${esc(photoErr.text)}</span>` : ''}`
      + `${open && url ? `<button type="button" class="pill${spotRoom === r.key ? ' on' : ''}" data-spot-open="${esc(r.key)}">${spotRoom === r.key ? 'Done' : 'Place lights, devices & TV'}</button>` : ''}`
      + `${open && custom ? `<button type="button" class="pill" data-rp-reset="${esc(r.key)}">Reset to default</button>` : ''}</div>`
      + (open ? offRow(r) : '') // v2.9.238: under every room (v2.9.251: when the room is open)
      + (open ? assetRows(r, url) : '') // v2.9.245
      + (spotRoom === r.key && url ? spotEditor(r, url, lights) : '');
  }).join('');
  return `<section class="card photos-card">${rows}<input type="file" accept="image/*" hidden data-rp-file><input type="file" accept="image/png,image/webp" hidden data-as-file></section>`;
}

// v2.9.232: Place lights. The room's photo shown whole; pick a light, then tap where it is in the picture. The panel's open room then shows a
// tap target there that turns the light on and off. Positions are fractions of the picture, saved with the room (rooms.config[key].spots).
let spotRoom = '';
let spotSel = '';
const SPOT_ID = /^(light|switch|fan|vacuum|cover)\./;
const isLamp = (id) => /^(light|switch)\./.test(id);
function spotLights(r) {
  const c = viewCfg(r);
  // v2.9.244: the room's devices too (the vacuum, fans, blinds): one place each, shown on the photo as a status chip that is their button
  const ids = [...(c.main && c.main.lights ? c.main.lights : []), ...((c.items || []).map((x) => x.id))].filter((id) => SPOT_ID.test(id));
  return [...new Set(ids)];
}
// v2.9.233: the room with its lights off, taken from the same spot as the photo above. With it (and lights placed), the panel's open room is
// drawn dark and each light that is on lights up its own part of the picture.
function offRow(r) {
  const k = `${r.key}__off`;
  const url = customPhotoUrl(k);
  return `<div class="row photo-row off-row" data-photo-row="${esc(k)}"><button type="button" class="rp-thumb" data-rp-pick="${esc(k)}" aria-label="${url ? 'Change' : 'Add'} the lights-off photo for ${esc(r.name)}">`
    + `<span class="rp-img"${url ? ` style="background-image:url('${esc(url)}')"` : ''}></span><span class="rp-cam">${CAMERA}</span></button>`
    + `<span class="lab">Lights off<span class="sub">${url ? 'Placed lights light up their part of the photo' : 'Optional: the same view with the lights off'}</span></span>`
    + `${photoErr && photoErr.key === k ? `<span class="rp-err">${esc(photoErr.text)}</span>` : ''}`
    + `${url ? `<button type="button" class="pill" data-rp-reset="${esc(k)}">Remove</button>` : ''}</div>`;
}
// v2.9.238: the TV's screen: pick "TV screen", then tap its four corners in order (top left, top right, bottom right, bottom left).
const TV = '__tv';
let tvDraft = [];
const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left'];
function spotEditor(r, url, lights) {
  const spots = (viewCfg(r).spots || []).filter((sp) => lights.includes(sp.id));
  const at = {}; const n = {};
  for (const sp of spots) { if (!at[sp.id]) at[sp.id] = sp; n[sp.id] = (n[sp.id] || 0) + 1; }
  const scr = viewCfg(r).screen;
  const assets = (viewCfg(r).assets || []);
  if (!spotSel || (spotSel !== TV && !lights.includes(spotSel) && !assets.some((a) => ASSET + a.id === spotSel) && spotSel !== ASSET + CAP)) spotSel = lights.find((id) => !at[id]) || (scr ? lights[0] : TV) || TV;
  if (spotSel !== TV) tvDraft = [];
  const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map((p) => `${p[0]},${p[1]}`).join(' ')}"/>`;
  const tvSvg = (scr || tvDraft.length) ? `<svg class="spot-tv" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">${scr && !tvDraft.length ? poly(scr, `tv-q${spotSel === TV ? ' sel' : ''}`) : ''}${tvDraft.length > 1 ? `<polyline class="tv-d" points="${tvDraft.map((p) => `${p[0]},${p[1]}`).join(' ')}"/>` : ''}</svg>${tvDraft.map((p, i) => `<span class="spot-c" style="left:${p[0] * 100}%;top:${p[1] * 100}%">${i + 1}</span>`).join('')}` : '';
  const tvChip = `<span class="spot-chip tv${spotSel === TV ? ' sel' : ''}${scr ? ' done' : ''}"><button type="button" data-spot-pick="${TV}">${scr ? '✓ ' : ''}TV screen</button>${scr ? `<button type="button" class="spot-x" data-spot-rm="${TV}" aria-label="Remove the TV screen">×</button>` : ''}</span>`;
  const help = spotSel === TV ? (scr && !tvDraft.length ? 'TV screen placed: what the room\'s TV plays shows there. To move it, tap its four corners again, starting top left.' : `Tap the TV screen's ${CORNERS[tvDraft.length]} corner (${tvDraft.length + 1} of 4). What the room's TV plays shows there.`)
    : isLamp(spotSel) ? 'Pick a light, then tap each place it shines in the photo (a row of pendants: tap every bulb). Tap a marker to take that place away.'
      : spotSel === ASSET + CAP ? 'The Now Playing caption (app and title). Drag it to move it; drag a corner to make it wider (more of the title shows; a long one scrolls) or taller; Text size sets the letters; the round handle on top (or Angle) to tilt it, and Turn to swing it. × puts it back under the TV.'
      : isAsset(spotSel) ? 'Drag the picture to move it. Drag a corner (or the Size slider) to size it, the round handle on top (or Angle) to tilt it, and Turn to swing it left or right like the furniture it sits on.'
      : 'Drag a box over it in the photo (the vacuum where it docks): a tap anywhere in that box runs it, and its status shows in the middle. Or just tap to place it. Draw again to change it.';
  const areas = spots.filter((sp) => !isLamp(sp.id) && sp.w > 0 && sp.h > 0).map((sp) => `<span class="spot-area${sp.id === spotSel ? ' sel' : ''}" style="left:${(sp.x - sp.w / 2) * 100}%;top:${(sp.y - sp.h / 2) * 100}%;width:${sp.w * 100}%;height:${sp.h * 100}%"></span>`).join('');
  const artPrev = assets.filter((a) => a.w > 0 && (a.hasOff || a.hasOn)).map((a) => { const sel = ASSET + a.id === spotSel; return `<span class="spot-art${sel ? ' sel' : ''}${a.show === false ? ' hid' : ''}" data-art="${esc(a.id)}" style="left:${(a.x - a.w / 2) * 100}%;top:${(a.y - a.h / 2) * 100}%;width:${a.w * 100}%;height:${a.h * 100}%;${artTf(a)}"><img src="${esc(assetUrl(a, a.hasOff ? 'off' : 'on'))}" alt="" draggable="false">${sel ? '<i class="art-h tl" data-art-h></i><i class="art-h tr" data-art-h></i><i class="art-h bl" data-art-h></i><i class="art-h br" data-art-h></i><i class="art-rot" data-art-rot aria-label="Rotate"></i>' : ''}</span>`; }).join('');
  const capC = viewCfg(r).cap; const capSel = spotSel === ASSET + CAP;
  const capPrev = scr && capC && capC.w > 0 ? `<span class="spot-art cap${capSel ? ' sel' : ''}" data-art="${CAP}" style="left:${(capC.x - capC.w / 2) * 100}%;top:${(capC.y - capC.h / 2) * 100}%;width:${capC.w * 100}%;height:${capC.h * 100}%;${artTf(capC)}"><span class="capi"><i></i><em>Plezy</em><s>·</s><b>Digger (2026)</b></span>${capSel ? '<i class="art-h tl" data-art-h></i><i class="art-h tr" data-art-h></i><i class="art-h bl" data-art-h></i><i class="art-h br" data-art-h></i><i class="art-rot" data-art-rot aria-label="Rotate"></i>' : ''}</span>` : '';
  const selA = capSel ? (capC ? { ...capC, id: CAP, name: 'TV caption' } : null) : isAsset(spotSel) ? assets.find((a) => ASSET + a.id === spotSel) : null;
  const artSize = selA && selA.w > 0 ? (capSel ? `<label class="spot-size"><span>Text size</span><input type="range" min="12" max="150" step="1" value="${Math.round(selA.h * 1000)}" data-cap-h="${esc(r.key)}" aria-label="Text size"></label>` : '') + (capSel ? '' : `<label class="spot-size"><span>Size · ${esc(selA.name || 'Asset')}</span><input type="range" min="3" max="90" step="1" value="${Math.round(selA.w * 100)}" data-art-size="${esc(r.key)}|${esc(selA.id)}" aria-label="Size"></label>`)
    + `<label class="spot-size"><span>Angle · <b data-art-rv>${Math.round(selA.rot || 0)}°</b></span><input type="range" min="-90" max="90" step="1" value="${Math.round(selA.rot || 0)}" data-art-rot-sl="${esc(r.key)}|${esc(selA.id)}" aria-label="Angle"></label>`
    + `<label class="spot-size"><span>Turn · <b data-art-tv>${Math.round(selA.turn || 0)}°</b></span><input type="range" min="-60" max="60" step="1" value="${Math.round(selA.turn || 0)}" data-art-turn-sl="${esc(r.key)}|${esc(selA.id)}" aria-label="Turn left or right"></label>` : '';
  const rings = artPrev + capPrev + areas + spots.filter((sp) => isLamp(sp.id)).map((sp) => `<span class="spot-ring${sp.id === spotSel ? ' sel' : ''}" style="left:${sp.x * 100}%;top:${sp.y * 100}%;width:${(sp.r || 0.1) * 200}%"></span>`).join('');
  const cur = isLamp(spotSel) ? at[spotSel] : null; // a device has no glow
  const size = cur ? `<label class="spot-size"><span>Glow size · ${esc(entName(spotSel))}</span><input type="range" min="3" max="30" step="1" value="${Math.round((cur.r || 0.1) * 100)}" data-spot-r="${esc(spotSel)}" aria-label="Glow size for ${esc(entName(spotSel))}"></label>`
    // v2.9.240: how much of the room this light lights (a ceiling light most of it, a small lamp a little)
    + `<label class="spot-size"><span>Room light · ${esc(entName(spotSel))}</span><input type="range" min="0" max="100" step="5" value="${Math.round((cur.f != null ? cur.f : 0.45) * 100)}" data-spot-f="${esc(spotSel)}" aria-label="How much ${esc(entName(spotSel))} lights the room"></label>` : '';
  // v2.9.239: a light may be in several places; the picked light's markers are buttons that take that place away
  const all = viewCfg(r).spots || [];
  const marks = spots.map((sp) => { const sel = sp.id === spotSel; const at2 = all.indexOf(sp); return sel
    ? `<button type="button" class="spot-mk sel" data-spot-del="${at2}" style="left:${sp.x * 100}%;top:${sp.y * 100}%" aria-label="Take this place away from ${esc(entName(sp.id))}"><i></i></button>`
    : `<span class="spot-mk" style="left:${sp.x * 100}%;top:${sp.y * 100}%" title="${esc(entName(sp.id))}"><i></i>${n[sp.id] > 1 ? '' : `<em>${esc(entName(sp.id))}</em>`}</span>`; }).join('');
  const artChips = assets.map((a) => `<span class="spot-chip art${ASSET + a.id === spotSel ? ' sel' : ''}${a.w > 0 ? ' done' : ''}"><button type="button" data-spot-pick="${esc(ASSET + a.id)}">${a.w > 0 ? '✓ ' : ''}${esc(a.name || 'Asset')}</button></span>`).join('');
  const capChip = scr ? `<span class="spot-chip art${capSel ? ' sel' : ''}${capC ? ' done' : ''}"><button type="button" data-cap-pick="${esc(r.key)}">${capC ? '✓ ' : ''}TV caption</button>${capC ? `<button type="button" class="spot-x" data-cap-rm="${esc(r.key)}" aria-label="Put the TV caption back under the TV">×</button>` : ''}</span>` : '';
  const chips = tvChip + capChip + artChips + lights.map((id) => `<span class="spot-chip${id === spotSel ? ' sel' : ''}${at[id] ? ' done' : ''}"><button type="button" data-spot-pick="${esc(id)}">${at[id] ? '✓ ' : ''}${esc(entName(id))}${n[id] > 1 ? ` ×${n[id]}` : ''}</button>${at[id] ? `<button type="button" class="spot-x" data-spot-rm="${esc(id)}" aria-label="Remove ${esc(entName(id))} from the photo (every place)">×</button>` : ''}</span>`).join('');
  return `<div class="spot-ed" data-spot-ed="${esc(r.key)}"><p class="spot-help">${help}</p>`
    + `<div class="spot-chips">${chips}</div>${spotSel === TV ? '' : size}${artSize}${devText(r, spotSel)}<div class="spot-pic${spotSel && spotSel !== TV && !isLamp(spotSel) ? ' draw' : ''}" data-spot-pic="${esc(r.key)}"><img src="${esc(url)}" alt="${esc(r.name)}" draggable="false">${rings}${marks}${tvSvg}</div></div>`;
}
function placeSpot(key, id, x, y, area = null) {
  const c = cfgOf(key); if (!c) return;
  // v2.9.239: each tap adds another place for the light (up to 16); they share one glow size
  const mine = (c.spots || []).filter((sp) => sp.id === id);
  if (!isLamp(id)) { const was = (c.spots || []).find((sp) => sp.id === id); c.spots = [...(c.spots || []).filter((sp) => sp.id !== id), { id, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), ...(area || {}), ...(was && was.t === false ? { t: false } : {}) }]; queueSave(); return; } // a device: one place, moved by a new tap
  if (mine.length >= 16) return;
  const old = mine[0];
  c.spots = [...(c.spots || []), { id, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), ...(old && old.r ? { r: old.r } : {}), ...(old && old.f != null ? { f: old.f } : {}) }];
  queueSave();
}
// The glow size slider: the ring on the photo follows while dragging; saved as it moves.
document.addEventListener('input', (e) => {
  const tf = e.target && e.target.closest && e.target.closest('[data-spot-f]');
  if (tf && spotRoom) {
    const c = cfgOf(spotRoom);
    for (const sp of (c && c.spots) || []) if (sp.id === tf.dataset.spotF) sp.f = Math.min(1, Math.max(0, Number(tf.value) / 100));
    queueSave();
    return;
  }
  const t = e.target && e.target.closest && e.target.closest('[data-spot-r]');
  if (!t || !spotRoom) return;
  const c = cfgOf(spotRoom); const mine = c ? (c.spots || []).filter((x) => x.id === t.dataset.spotR) : [];
  if (!mine.length) return;
  const rr = Math.min(0.3, Math.max(0.03, Number(t.value) / 100));
  for (const sp of mine) sp.r = rr; // every place of the light
  document.querySelectorAll('.spot-ring.sel').forEach((ring) => { ring.style.width = `${rr * 200}%`; });
  queueSave();
});
function removeSpot(key, id) {
  const c = cfgOf(key); if (!c) return;
  c.spots = (c.spots || []).filter((sp) => sp.id !== id);
  queueSave();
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
  return `${renderSpotify()}${renderWheel()}${renderMovieLibs()}<section class="card"><h2>Home rows</h2>${rowHtml}</section>${tvHtml ? `<section class="card"><h2>Play on TV</h2>${tvHtml}</section>` : ''}`;
}

// v2.9.258: the Plex movie libraries in the app: one switch each. A library switched off leaves Libraries, All Movies, search and the
// genre counts (state.media.hiddenLibs, by name).
let movieLibs = null; // [names] | 'loading' | 'err'
function loadMovieLibs() {
  if (movieLibs) return;
  movieLibs = 'loading';
  fetch('/api/luma/libraries', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json())
    .then((j) => { const l = ((j && j.libraries) || []).filter((x) => x && x.kind === 'movie').map((x) => x.name); movieLibs = l.length ? l : 'err'; })
    .catch(() => { movieLibs = 'err'; }).finally(() => { if (section === 'media') paint(); });
}
function renderMovieLibs() {
  loadMovieLibs();
  if (!Array.isArray(state.media.hiddenLibs)) state.media.hiddenLibs = [];
  const hid = new Set(state.media.hiddenLibs);
  let body;
  if (movieLibs === 'loading' || !movieLibs) body = '<p class="empty">Loading your Plex libraries…</p>';
  else if (movieLibs === 'err') body = '<p class="empty">Plex isn’t reachable, so the libraries can’t be listed right now.</p>';
  else body = movieLibs.map((n) => `<div class="row"><span class="lab">${esc(n)}</span>${sw(!hid.has(n), ` data-lib-on="${esc(n)}"`)}</div>`).join('');
  return `<section class="card"><h2>Movie libraries</h2><p class="hint">Libraries switched off don’t appear anywhere in Movies.</p>${body}</section>`;
}

// v2.9.246: the Christmas Movie Wheel: on or off (the banner on Media), the movies on it (from the Plex "Christmas Hits" library; none
// chosen means the classics), and Start over (the season's picks are cleared, so every movie is back on the wheel).
let wheelLib = null; // { items, defaults } | 'loading' | 'err'
const wheelCfg = () => { if (!state.xmasWheel || typeof state.xmasWheel !== 'object') state.xmasWheel = { on: true, movies: [] }; if (!Array.isArray(state.xmasWheel.movies)) state.xmasWheel.movies = []; return state.xmasWheel; };
function loadWheelLib() {
  if (wheelLib) return;
  wheelLib = 'loading';
  fetch('/api/xmas-wheel/library', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json()).then((j) => { wheelLib = j && j.ok ? j : 'err'; }).catch(() => { wheelLib = 'err'; }).finally(() => { if (section === 'media') paint(); });
}
function renderWheel() {
  const c = wheelCfg();
  const on = c.on !== false;
  const xm = c.xmasMode !== false;
  let list = '';
  if (on && xm) {
    loadWheelLib();
    if (wheelLib === 'loading' || !wheelLib) list = '<p class="empty">Loading Christmas Hits…</p>';
    else if (wheelLib === 'err' || !wheelLib.items.length) list = '<p class="empty">No movies found in the Plex library “Christmas Hits”</p>';
    else {
      const sel = new Set(c.movies.length ? c.movies : wheelLib.defaults);
      list = `<div class="row"><span class="lab">On the wheel<span class="sub">${sel.size} of ${wheelLib.items.length} movies${c.movies.length ? '' : ' · the classics'}</span></span>${c.movies.length ? '<button type="button" class="pill" data-wheel-classics>Use the classics</button>' : ''}</div>`
        + `<div class="xw-pickgrid">${wheelLib.items.map((m) => `<button type="button" class="xw-chip${sel.has(m.rk) ? ' on' : ''}" data-wheel-movie="${esc(m.rk)}" aria-pressed="${sel.has(m.rk)}">${esc(m.title)}${m.year ? `<i>${esc(String(m.year))}</i>` : ''}</button>`).join('')}</div>`;
    }
  }
  const look = c.look || 'auto';
  return `<section class="card"><h2>Movie Wheel</h2>
    <div class="row"><span class="lab">Show the wheel on Media<span class="sub">Movie Night all year: build a wheel by genre, year, actor and rating, and spin</span></span>${sw(on, ' data-wheel-on')}</div>
    ${on ? `<div class="row"><span class="lab">Look</span><select data-wheel-look aria-label="Look"><option value="auto"${look === 'auto' ? ' selected' : ''}>Automatic (Christmas for Christmas mode)</option><option value="cinema"${look === 'cinema' ? ' selected' : ''}>Cinema</option><option value="christmas"${look === 'christmas' ? ' selected' : ''}>Christmas</option></select></div>
    <div class="row"><span class="lab">Christmas mode<span class="sub">A spin a day until Christmas from the Christmas Hits library; the wheel opens on it in December</span></span>${sw(xm, ' data-wheel-xmas')}</div>` : ''}
    ${on && xm ? `<div class="row"><span class="lab">Take off movies we've watched<span class="sub">Watched in Plex since November 1</span></span>${sw(c.dropWatched !== false, ' data-wheel-drop="dropWatched"')}</div>
    <div class="row"><span class="lab">Take off the lowest on Rotten Tomatoes<span class="sub">The wheel keeps one movie for each day left until Christmas</span></span>${sw(c.dropLowRt !== false, ' data-wheel-drop="dropLowRt"')}</div>` : ''}
    ${list}
    ${on && xm ? '<div class="row"><span class="lab">Start over<span class="sub">Clear this season\'s picks, so every movie is back on the wheel</span></span><button type="button" class="pill" data-wheel-reset>Start over</button></div>' : ''}</section>`;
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
  const html = { rooms: renderRooms, cameras: renderCameras, christmas: renderChristmas, notifications: renderNotifications, wallpaper: renderWallpaper, background: renderBackground, weatherbg: renderWeatherBackgrounds, photos: renderPhotos, logos: renderLogos, theme: renderTheme, climate: renderClimate, idle: renderIdle, weather: renderWeather, media: renderMedia, voice: renderVoice, calendar: renderCalendarSettings, favorites: renderFavorites, buttons: renderButtons, tvs: renderTvs, leaving: renderLeaving, panel: renderPanel }[section]();
  page.innerHTML = html;
  $('#title').textContent = TITLES[section] || 'Settings';
  for (const a of $$('[data-nav]')) a.classList.toggle('on', a.dataset.nav === section);
  const weatherNav = $('[data-nav="weather"]');
  if (weatherNav) weatherNav.hidden = !((catalog.weather || []).length > 1);
  if (section === 'weather' && weatherNav && weatherNav.hidden) show('rooms');
  if (state) applyTheme(themeFromSettings(state));
}

function show(name) {
  if (name === 'panel') name = 'idle';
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
    // v2.9.264: the Temperature row says which floor it falls back to
    const card = floor.closest('.rcfg');
    const hint = card && !c.temp && card.querySelector('.temp-grp .row:not(.grp-head) .sub');
    if (hint) { const f = FLOORS.find((x) => x.key === c.floor); hint.textContent = f ? `Using the ${f.label} temperature` : 'No sensor, and no floor chosen'; }
    return true;
  }
  const mainOn = t.closest && t.closest('[data-main-on]');
  if (mainOn) {
    const c = cfgOf(mainOn.dataset.mainOn);
    if (!c) return false;
    setMainLight(c, mainOn.dataset.eid, mainOn.checked);
    paint();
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
  const libOn = t.closest && t.closest('[data-lib-on]');
  if (libOn) {
    const n = libOn.dataset.libOn;
    const rest = (state.media.hiddenLibs || []).filter((x) => x !== n);
    state.media.hiddenLibs = libOn.checked ? rest : [...rest, n];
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
  if (t.matches && t.matches('[data-idle-home]')) { state.idle.homeRoom = t.value || ''; return true; }
  const ovr = t.closest && t.closest('[data-overlay]');
  if (ovr) { state.idle[ovr.dataset.overlay === 'music' ? 'musicFull' : 'movieFull'] = !!ovr.checked; setOverlay(ovr.dataset.overlay, true); return true; } // saved for the house; this browser's old local copy is cleared
  if (t.matches && t.matches('[data-notify]')) { state.notifications = { ...state.notifications, [t.dataset.notify]: Number(t.value) }; return true; }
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
    setCamIds(moveItem(camIds().map((x) => ({ id: x })), id, 'id', dir).map((x) => x.id));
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
  if (isCamList(list)) { setCamIds(camIds().filter((x) => x !== id)); paint(); return true; }
  if (list === 'leaving') { state.leaving.entities = leavingList().filter((x) => x !== id); paint(); return true; }
  const c = cfgOf(key);
  if (!c) return false;
  if (list === 'temp') delete c.temp;
  else if (list === 'media') c.media = roomMediaIds(key, c.media).filter((x) => x !== id).map((x) => ({ id: x }));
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
  initCalendarSettings(paint);
  const hash = (location.hash || '#rooms').slice(1);
  show(hash);
}

document.addEventListener('click', (e) => {
  // v2.9.251: open or collapse a room (Rooms, Room Photos)
  const rx = e.target.closest && e.target.closest('[data-room-exp]');
  if (rx) { const k = rx.dataset.roomExp; if (openRooms.has(k)) openRooms.delete(k); else openRooms.add(k); paint(); return; }
  const px = e.target.closest && e.target.closest('[data-photo-exp]');
  if (px) { const k = px.dataset.photoExp; if (openPhotos.has(k) || spotRoom === k) { openPhotos.delete(k); if (spotRoom === k) { spotRoom = ''; spotSel = ''; } } else openPhotos.add(k); paint(); return; }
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
  const so = e.target.closest && e.target.closest('[data-spot-open]');
  if (so) { spotRoom = spotRoom === so.dataset.spotOpen ? '' : so.dataset.spotOpen; spotSel = ''; paint(); return; }
  const sk = e.target.closest && e.target.closest('[data-spot-pick]');
  if (sk) { spotSel = sk.dataset.spotPick; tvDraft = []; paint(); return; }
  const sr = e.target.closest && e.target.closest('[data-spot-rm]');
  if (sr && spotRoom && sr.dataset.spotRm === TV) { const c = cfgOf(spotRoom); if (c) { delete c.screen; queueSave(); } spotSel = TV; tvDraft = []; paint(); return; }
  if (sr && spotRoom) { removeSpot(spotRoom, sr.dataset.spotRm); spotSel = sr.dataset.spotRm; paint(); return; }
  const sdel = e.target.closest && e.target.closest('[data-spot-del]');
  if (sdel && spotRoom) { const c = cfgOf(spotRoom); const i = Number(sdel.dataset.spotDel); if (c && c.spots && c.spots[i]) { c.spots.splice(i, 1); queueSave(); } paint(); return; }
  const sp = e.target.closest && e.target.closest('[data-spot-pic]');
  if (sp && spotSel && spotSel !== TV && !isLamp(spotSel) && Date.now() - areaDrawn < 500) return; // that press drew the device's box
  if (sp && spotSel === TV) {
    const img = sp.querySelector('img'); const b = img.getBoundingClientRect();
    const clamp01 = (n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
    tvDraft.push([clamp01((e.clientX - b.left) / b.width), clamp01((e.clientY - b.top) / b.height)]);
    if (tvDraft.length === 4) {
      const c = cfgOf(sp.dataset.spotPic);
      if (c) { c.screen = tvDraft; queueSave(); }
      tvDraft = [];
    }
    paint();
    return;
  }
  if (sp && isAsset(spotSel)) {
    if (Date.now() - artDragged < 400) return;
    const img = sp.querySelector('img'); const b = img.getBoundingClientRect();
    const a = assetOf(sp.dataset.spotPic, spotSel.slice(ASSET.length));
    if (a) { a.x = clampF((e.clientX - b.left) / b.width); a.y = clampF((e.clientY - b.top) / b.height); if (!(a.w > 0)) fitAsset(a, 0.2, sp); queueSave(); }
    paint();
    return;
  }
  if (sp && spotSel) {
    const img = sp.querySelector('img'); const b = img.getBoundingClientRect();
    const key = sp.dataset.spotPic;
    placeSpot(key, spotSel, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height);
    paint(); // v2.9.239: the light stays picked, so its other places can be tapped in
    return;
  }
  if (capClick(e)) return;
  if (assetClick(e)) return;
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
  if (e.target && e.target.matches && e.target.matches('[data-as-file]')) { const f = e.target.files && e.target.files[0]; if (f && assetUp) uploadAsset(assetUp, f); return; }
  if (e.target && e.target.matches && e.target.matches('[data-rp-file]')) { const f = e.target.files && e.target.files[0]; if (f && photoKey) uploadPhoto(photoKey, f); return; }
  if (e.target && e.target.matches && e.target.matches('[data-xmas-up]')) { switchXmas(e.target.checked); return; }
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

// v2.9.244: a device's area: press on the photo and drag a box over it. Released, the box is saved (its middle is where the status shows);
// a press that barely moves is a plain tap (the click places it as before).
let areaDrawn = 0;
document.addEventListener('pointerdown', (e) => {
  const pic = e.target.closest && e.target.closest('[data-spot-pic]');
  if (!pic || !spotRoom || !spotSel || spotSel === TV || isLamp(spotSel) || isAsset(spotSel) || e.button) return;
  const img = pic.querySelector('img'); const b = img.getBoundingClientRect();
  const fx = (cx) => Math.min(1, Math.max(0, (cx - b.left) / b.width)); const fy = (cy) => Math.min(1, Math.max(0, (cy - b.top) / b.height));
  const x0 = fx(e.clientX); const y0 = fy(e.clientY);
  let box = null;
  e.preventDefault();
  try { pic.setPointerCapture(e.pointerId); } catch { /* optional */ }
  const move = (ev) => {
    const x1 = fx(ev.clientX); const y1 = fy(ev.clientY);
    if (!box && Math.abs(x1 - x0) < 0.02 && Math.abs(y1 - y0) < 0.02) return;
    if (!box) { box = document.createElement('span'); box.className = 'spot-area sel drawing'; pic.appendChild(box); }
    Object.assign(box.style, { left: `${Math.min(x0, x1) * 100}%`, top: `${Math.min(y0, y1) * 100}%`, width: `${Math.abs(x1 - x0) * 100}%`, height: `${Math.abs(y1 - y0) * 100}%` });
  };
  const up = (ev) => {
    pic.removeEventListener('pointermove', move); pic.removeEventListener('pointerup', up); pic.removeEventListener('pointercancel', up);
    if (!box) return; // a tap: the click handler places it
    const x1 = fx(ev.clientX); const y1 = fy(ev.clientY);
    const w = Math.abs(x1 - x0); const h = Math.abs(y1 - y0);
    areaDrawn = Date.now();
    if (w >= 0.02 && h >= 0.02 && isAsset(spotSel)) { const a = assetOf(pic.dataset.spotPic, spotSel.slice(ASSET.length)); if (a) { Object.assign(a, { x: clampF((x0 + x1) / 2), y: clampF((y0 + y1) / 2), w: clampF(w), h: clampF(h) }); queueSave(); } }
    else if (w >= 0.02 && h >= 0.02) placeSpot(pic.dataset.spotPic, spotSel, (x0 + x1) / 2, (y0 + y1) / 2, { w: Math.round(w * 10000) / 10000, h: Math.round(h * 10000) / 10000 });
    paint();
  };
  pic.addEventListener('pointermove', move); pic.addEventListener('pointerup', up); pic.addEventListener('pointercancel', up);
});

// ---- v2.9.245: room assets. A picture over the room's photo (a Christmas tree) with an "on" and an "off" version (PNG, so a see-through
// background stays see-through), tied to any Home Assistant entity: the panel shows the version that matches it, and a tap toggles it.
// "Show" keeps an asset but hides it (out of season). The pictures go to /api/room-assets; the rest is saved with the room.
const ASSET = 'asset:';
const CAP = '__cap'; // v2.9.245: the TV's Now Playing caption, placed like an asset
const SEARCH_ICO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const isAsset = (id) => typeof id === 'string' && id.startsWith(ASSET);
const clampF = (n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
let assetUp = null; // { key, id, side } while a file is being picked
let assetErr = null; // { id, text }
let assetBusy = '';
function assetOf(key, id) { if (id === CAP) { const r0 = roomOf(key); const c0 = r0 ? viewCfg(r0) : null; return c0 && c0.cap ? c0.cap : null; } const r = roomOf(key); const c = r ? viewCfg(r) : null; return c && c.assets ? c.assets.find((a) => a.id === id) || null : null; }
const assetUrl = (a, side) => `/api/room-assets/${encodeURIComponent(a.id)}-${side}?v=${encodeURIComponent(a.v || '0')}`;
function assetRows(r, url) {
  const list = viewCfg(r).assets || [];
  const k = esc(r.key);
  const rows = list.map((a) => {
    const thumb = (side, has) => `<button type="button" class="as-pic${has ? ' has' : ''}" data-as-up="${k}|${esc(a.id)}|${side}" aria-label="${has ? 'Change' : 'Add'} the ${side} picture for ${esc(a.name || 'this asset')}">${has ? `<img src="${esc(assetUrl(a, side))}" alt="">` : PLUS}<em>${side === 'on' ? 'On' : 'Off'}</em></button>`;
    const e2 = a.entity ? `<span class="as-ent-t">${esc(entName(a.entity))}<span class="sub">${esc(a.entity)}</span></span><span class="as-ent-c">Change</span>` : `${SEARCH_ICO}<span class="as-ent-t">Link a device</span>`;
    return `<div class="row as-row${a.show === false ? ' off' : ''}" data-as-row="${esc(a.id)}">${thumb('off', a.hasOff)}${thumb('on', a.hasOn)}`
      + `<span class="lab as-lab"><input class="txt as-name" type="text" maxlength="40" value="${esc(a.name || '')}" placeholder="Name" data-as-name="${k}|${esc(a.id)}" aria-label="Asset name">`
      + `${assetErr && assetErr.id === a.id ? `<span class="rp-err">${esc(assetErr.text)}</span>` : ''}${assetBusy === a.id ? '<span class="sub">Uploading…</span>' : ''}</span>`
      + `<label class="as-show"><input type="checkbox" data-as-show="${k}|${esc(a.id)}"${a.show === false ? '' : ' checked'}><span>Show</span></label>`
      + `${url ? `<button type="button" class="pill${spotRoom === r.key && spotSel === ASSET + a.id ? ' on' : ''}" data-as-place="${k}|${esc(a.id)}">${a.w > 0 ? 'Move' : 'Place'}</button>` : ''}`
      + `<button type="button" class="icon-btn" data-as-rm="${k}|${esc(a.id)}" aria-label="Remove ${esc(a.name || 'this asset')}">${RM}</button>`
      // the second line: its device, or (v2.9.245) another asset of the room it turns on and off with
      + `<div class="as-links">${a.follow ? '' : `<button type="button" class="as-ent${a.entity ? '' : ' none'}" data-as-ent="${k}|${esc(a.id)}">${e2}</button>`}`
      + (list.length > 1 ? `<label class="as-follow"><span>Turns on with</span><select data-as-follow="${k}|${esc(a.id)}"><option value="">Its own device</option>${list.filter((x) => x.id !== a.id && !x.follow).map((x) => `<option value="${esc(x.id)}"${a.follow === x.id ? ' selected' : ''}>${esc(x.name || 'Asset')}${x.entity ? '' : ' (no device yet)'}</option>`).join('')}</select></label>` : '')
      + '</div></div>';
  }).join('');
  return `<div class="as-block" data-as-block="${k}">${rows}<div class="row as-add-row"><span class="lab">Assets<span class="sub">Pictures over the photo (a Christmas tree, the receiver), on and off, tied to a light, a switch or a device like the receiver</span></span><button type="button" class="pill add" data-as-add="${k}">${PLUS}<span>Add asset</span></button></div></div>`;
}
function newAssetId() { const b = new Uint8Array(6); crypto.getRandomValues(b); return [...b].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 10).padEnd(8, '0'); }
function assetClick(e) {
  const t = e.target.closest && e.target.closest('[data-as-add], [data-as-up], [data-as-ent], [data-as-place], [data-as-rm]');
  if (!t) return false;
  const [key, id, side] = String(t.dataset.asAdd || t.dataset.asUp || t.dataset.asEnt || t.dataset.asPlace || t.dataset.asRm).split('|');
  if (t.dataset.asAdd != null) {
    const c = cfgOf(key); if (!c) return true;
    const a = { id: newAssetId(), name: '', entity: '', show: true };
    c.assets = [...(c.assets || []), a];
    queueSave(); paint();
    return true;
  }
  const a = assetOf(key, id); if (!a) return true;
  if (t.dataset.asUp != null) { assetUp = { key, id, side }; const f = $('[data-as-file]'); if (f) { f.value = ''; f.click(); } return true; }
  if (t.dataset.asEnt != null) { openPicker(key, 'asset', id); return true; }
  if (t.dataset.asPlace != null) { spotRoom = key; spotSel = ASSET + id; tvDraft = []; paint(); refitWhenReady(key, id, 0, false); const ed = $(`[data-spot-ed="${CSS.escape(key)}"]`); if (ed) ed.scrollIntoView({ block: 'center', behavior: 'smooth' }); return true; }
  if (t.dataset.asRm != null) {
    const c = cfgOf(key); if (!c) return true;
    c.assets = (c.assets || []).filter((x) => x.id !== id);
    if (spotSel === ASSET + id) spotSel = '';
    queueSave(); paint();
    fetch(`/api/room-assets/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    return true;
  }
  return true;
}
// A PNG or WebP is sent as it is (its see-through parts kept); anything else, or a very big picture, is redrawn as a PNG first.
async function assetBlob(file) {
  const okType = /^image\/(png|webp)$/.test(file.type);
  const bmp = await createImageBitmap(file);
  const big = Math.max(bmp.width, bmp.height) > 1600;
  if (okType && !big && file.size <= 6 * 1024 * 1024) { if (bmp.close) bmp.close(); return file; }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode');
  return blob;
}
async function uploadAsset({ key, id, side }, file) {
  assetErr = null; assetBusy = id; paint();
  let blob;
  try { blob = await assetBlob(file); } catch { assetBusy = ''; assetErr = { id, text: 'Unsupported image' }; paint(); return; }
  let res = null;
  try {
    const r = await fetch(`/api/room-assets/${encodeURIComponent(id)}-${side}`, { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': blob.type === 'image/webp' ? 'image/webp' : 'image/png' }, body: blob });
    if (r.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings#photos')}`); return; }
    res = await r.json().catch(() => null);
  } catch { res = null; }
  assetBusy = '';
  const a = assetOf(key, id);
  if (!res || !res.ok) { assetErr = { id, text: (res && res.error) || 'Upload failed' }; paint(); return; }
  if (a) { cfgOf(key); const a2 = assetOf(key, id); a2[side === 'on' ? 'hasOn' : 'hasOff'] = true; a2.v = Date.now().toString(36); queueSave(); if (res.w && res.h) refitWhenReady(key, id, res.w / res.h, !(a2.w > 0)); }
  paint();
}
document.addEventListener('input', (e) => {
  const n = e.target && e.target.dataset && e.target.dataset.asName;
  if (n == null) return;
  const [key, id] = n.split('|'); cfgOf(key); const a = assetOf(key, id);
  if (a) { a.name = e.target.value.slice(0, 40); queueSave(); }
});
document.addEventListener('change', (e) => {
  const n = e.target && e.target.dataset && e.target.dataset.asShow;
  if (n == null) return;
  const [key, id] = n.split('|'); cfgOf(key); const a = assetOf(key, id);
  if (a) { a.show = !!e.target.checked; queueSave(); paint(); }
});

// v2.9.245: moving and sizing an asset in the photo. Its box always has the picture's own shape (so the corners are the picture's corners):
// drag the picture to move it, drag a corner to size it (the opposite corner stays put), or use the Size slider.
let artDragged = 0;
function photoAspect(pic) { const i = pic && pic.querySelector('img'); return i && i.naturalWidth ? i.naturalWidth / i.naturalHeight : 16 / 9; }
function artAspect(a) { if (a.__ar) return a.__ar; const el = document.querySelector(`.spot-art[data-art="${CSS.escape(a.id)}"] img`) || document.querySelector(`[data-as-row="${CSS.escape(a.id)}"] .as-pic img`); return el && el.naturalWidth ? el.naturalWidth / el.naturalHeight : 0.6; }
// w: fraction of the photo's width; h follows from the picture's shape
function fitAsset(a, w, pic) {
  const ww = Math.min(0.95, Math.max(0.03, w));
  a.w = Math.round(ww * 10000) / 10000;
  a.h = Math.round(Math.min(1, ww * photoAspect(pic || document.querySelector('[data-spot-pic]')) / artAspect(a)) * 10000) / 10000;
  if (a.x == null) { a.x = 0.5; a.y = 0.5; }
}
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest && e.target.closest('.spot-art.sel');
  if (!el || e.button) return;
  const pic = el.closest('[data-spot-pic]'); if (!pic) return;
  const a = assetOf(pic.dataset.spotPic, el.dataset.art); if (!a) return;
  e.preventDefault(); e.stopPropagation();
  const b = pic.querySelector('img').getBoundingClientRect();
  const rotH = e.target.closest('[data-art-rot]');
  const handle = e.target.closest('[data-art-h]');
  const corner = handle ? ['tl', 'tr', 'bl', 'br'].find((c) => handle.classList.contains(c)) : '';
  const start = { x: e.clientX, y: e.clientY, ax: a.x, ay: a.y, w: a.w, h: a.h };
  const ratio = a.h / a.w; // keep the shape
  let moved = false;
  try { el.setPointerCapture(e.pointerId); } catch { /* optional */ }
  const draw = () => Object.assign(el.style, { left: `${(a.x - a.w / 2) * 100}%`, top: `${(a.y - a.h / 2) * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%`, transform: artTfV(a) });
  const move = (ev) => {
    const dx = (ev.clientX - start.x) / b.width; const dy = (ev.clientY - start.y) / b.height;
    if (!moved && Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) < 4) return;
    moved = true;
    if (rotH) {
      // the angle from the middle of the picture to the finger (straight up is 0)
      const cx = b.left + a.x * b.width; const cy = b.top + a.y * b.height;
      let deg = Math.atan2(ev.clientX - cx, cy - ev.clientY) * 180 / Math.PI;
      if (Math.abs(deg) < 3) deg = 0;
      a.rot = Math.round(Math.max(-90, Math.min(90, deg)));
      const sl = document.querySelector('[data-art-rot-sl]'); if (sl) sl.value = String(a.rot);
      const rv = document.querySelector('[data-art-rv]'); if (rv) rv.textContent = `${a.rot}°`;
    } else if (!corner) { a.x = clampF(start.ax + dx); a.y = clampF(start.ay + dy); }
    else if (el.dataset.art === CAP) {
      // the caption: width and height apart (wider shows more of the title; the height is the text size), along its own tilt
      const t = ((Number(a.rot) || 0) * Math.PI) / 180;
      const pxX = ev.clientX - start.x; const pxY = ev.clientY - start.y;
      const lx = (pxX * Math.cos(t) + pxY * Math.sin(t)) / b.width; const ly = (-pxX * Math.sin(t) + pxY * Math.cos(t)) / b.height;
      const sx = corner.includes('r') ? 1 : -1; const sy = corner.includes('b') ? 1 : -1;
      const w = Math.max(0.04, Math.min(0.95, start.w + sx * lx)); const h = Math.max(0.012, Math.min(0.3, start.h + sy * ly));
      // the opposite corner stays put (in the caption's own directions)
      const ex = (sx * (w - start.w)) / 2; const ey = (sy * (h - start.h)) / 2;
      a.w = Math.round(w * 10000) / 10000; a.h = Math.round(h * 10000) / 10000;
      a.x = clampF(start.ax + (ex * b.width * Math.cos(t) - ey * b.height * Math.sin(t)) / b.width);
      a.y = clampF(start.ay + (ex * b.width * Math.sin(t) + ey * b.height * Math.cos(t)) / b.height);
    } else if (a.rot || a.turn) {
      // angled: sized about its middle, by how far the finger is from it
      const cx = b.left + a.x * b.width; const cy = b.top + a.y * b.height;
      const d0 = Math.hypot(start.x - cx, start.y - cy) || 1; const d1 = Math.hypot(ev.clientX - cx, ev.clientY - cy);
      const w = Math.max(0.03, Math.min(0.95, start.w * d1 / d0));
      a.w = Math.round(w * 10000) / 10000; a.h = Math.round(Math.min(1, w * ratio) * 10000) / 10000;
    } else {
      // the opposite corner is fixed; the width follows the finger (the height keeps the shape)
      const sx = corner.includes('r') ? 1 : -1; const sy = corner.includes('b') ? 1 : -1;
      const fixX = start.ax - sx * start.w / 2; const fixY = start.ay - sy * start.h / 2;
      const wA = start.w + sx * dx; const wB = (start.h + sy * dy) / ratio; // from the sideways and the up-down part of the drag
      const w = Math.max(0.03, Math.min(0.95, Math.abs(wA - start.w) >= Math.abs(wB - start.w) ? wA : wB));
      const h = w * ratio;
      a.w = Math.round(w * 10000) / 10000; a.h = Math.round(Math.min(1, h) * 10000) / 10000;
      a.x = clampF(fixX + sx * a.w / 2); a.y = clampF(fixY + sy * a.h / 2);
    }
    draw();
    const sl = document.querySelector('[data-art-size]'); if (sl) sl.value = String(Math.round(a.w * 100));
  };
  const up = () => {
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
    if (moved) { artDragged = Date.now(); const k = pic.dataset.spotPic; cfgOf(k); const a2 = assetOf(k, el.dataset.art); if (a2 && a2 !== a) Object.assign(a2, { x: a.x, y: a.y, w: a.w, h: a.h, rot: a.rot, turn: a.turn }); queueSave(); }
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}, true);
document.addEventListener('input', (e) => {
  const n = e.target && e.target.dataset && e.target.dataset.artSize;
  if (n == null) return;
  const [key, id] = n.split('|'); cfgOf(key); const a = assetOf(key, id); if (!a) return;
  const ratio = a.h / a.w; const w = Math.min(0.95, Math.max(0.03, Number(e.target.value) / 100));
  a.w = Math.round(w * 10000) / 10000; a.h = Math.round(Math.min(1, w * ratio) * 10000) / 10000;
  const el = document.querySelector(`.spot-art[data-art="${CSS.escape(id)}"]`);
  if (el) Object.assign(el.style, { left: `${(a.x - a.w / 2) * 100}%`, top: `${(a.y - a.h / 2) * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%` });
  queueSave();
});

// Opens the photo editor on the asset; once the photo and the picture are loaded the box is given the picture's shape (keeping its width,
// or 25% of the photo in the middle when it was not placed yet), so the handles sit on the picture's corners.
function refitWhenReady(key, id, ar, center) {
  spotRoom = key; spotSel = ASSET + id; paint();
  let tries = 0;
  const go = () => {
    const pic = document.querySelector(`[data-spot-pic="${CSS.escape(key)}"]`); const pimg = pic && pic.querySelector('img');
    cfgOf(key); const a = assetOf(key, id); if (!a) return;
    let r = ar;
    if (!r) { const im = document.querySelector(`[data-as-row="${CSS.escape(id)}"] .as-pic img`); r = im && im.naturalWidth ? im.naturalWidth / im.naturalHeight : 0; }
    if (!pimg || !pimg.naturalWidth || !r) { if (++tries < 40) setTimeout(go, 100); return; }
    a.__ar = r;
    if (center || !(a.w > 0)) { a.x = 0.5; a.y = 0.55; fitAsset(a, 0.25, pic); }
    else { const want = a.w * (pimg.naturalWidth / pimg.naturalHeight) / r; if (Math.abs(want - a.h) > 0.005) fitAsset(a, a.w, pic); else return; }
    delete a.__ar; queueSave(); paint();
  };
  setTimeout(go, 50);
}

// v2.9.245: an asset's angle (in the photo's plane) and turn (left or right, in 3D), the same transform the panel uses
const artTfV = (a) => (a.rot || a.turn ? `perspective(900px) rotateY(${Number(a.turn) || 0}deg) rotate(${Number(a.rot) || 0}deg)` : '');
const artTf = (a) => (a.rot || a.turn ? `transform:${artTfV(a)}` : '');
document.addEventListener('input', (e) => {
  const d = e.target && e.target.dataset; if (!d) return;
  const n = d.artRotSl != null ? d.artRotSl : d.artTurnSl; if (n == null) return;
  const [key, id] = n.split('|'); cfgOf(key); const a = assetOf(key, id); if (!a) return;
  const v = Math.round(Number(e.target.value) || 0);
  if (d.artRotSl != null) { a.rot = v; const rv = document.querySelector('[data-art-rv]'); if (rv) rv.textContent = `${v}°`; }
  else { a.turn = v; const tv = document.querySelector('[data-art-tv]'); if (tv) tv.textContent = `${v}°`; }
  const el = document.querySelector(`.spot-art[data-art="${CSS.escape(id)}"]`); if (el) el.style.transform = artTfV(a);
  queueSave();
});

// v2.9.245: the TV caption: picked, it gets a box under the TV's screen (where the panel showed it) unless it has one
function capClick(e) {
  const t = e.target.closest && e.target.closest('[data-cap-pick], [data-cap-rm]');
  if (!t) return false;
  const key = t.dataset.capPick || t.dataset.capRm;
  const c = cfgOf(key); if (!c) return true;
  if (t.dataset.capRm != null) { delete c.cap; if (spotSel === ASSET + CAP) spotSel = ''; queueSave(); paint(); return true; }
  spotSel = ASSET + CAP; tvDraft = [];
  if (!c.cap && Array.isArray(c.screen) && c.screen.length === 4) {
    const [, , br, bl] = c.screen;
    const pic = document.querySelector(`[data-spot-pic="${CSS.escape(key)}"] > img`);
    const pa = pic && pic.naturalWidth ? pic.naturalWidth / pic.naturalHeight : 16 / 9;
    const w = Math.max(0.18, Math.min(0.5, Math.abs(br[0] - bl[0]) * 1.3)); const h = Math.round(0.05 * pa * 10000) / 10000;
    c.cap = { x: clampF((br[0] + bl[0]) / 2), y: clampF(Math.max(br[1], bl[1]) + 0.02 + h / 2), w: Math.round(w * 10000) / 10000, h };
    queueSave();
  }
  paint();
  return true;
}

document.addEventListener('input', (e) => {
  const key = e.target && e.target.dataset && e.target.dataset.capH;
  if (key == null) return;
  cfgOf(key); const a = assetOf(key, CAP); if (!a) return;
  a.h = Math.round(Math.max(0.012, Math.min(0.15, Number(e.target.value) / 1000)) * 10000) / 10000;
  const el = document.querySelector(`.spot-art[data-art="${CAP}"]`);
  if (el) Object.assign(el.style, { top: `${(a.y - a.h / 2) * 100}%`, height: `${a.h * 100}%` });
  queueSave();
});

// v2.9.245: a placed device's name and status on the photo (the vacuum's "Docked 83%") can be hidden: then only its tap area is there
// (the box drawn over it, or a small icon); a fan's long press still sets its speed.
function devText(r, id) {
  if (!id || id === TV || isLamp(id) || isAsset(id)) return '';
  const sp = (viewCfg(r).spots || []).find((x) => x.id === id);
  if (!sp) return '';
  return `<label class="spot-toggle"><input type="checkbox" data-spot-t="${esc(r.key)}|${esc(id)}"${sp.t === false ? '' : ' checked'}><span>Show name &amp; status on the photo</span><em>${sp.t === false ? (sp.w > 0 ? 'Hidden: a tap anywhere in its box' : 'Hidden: nothing shows; a tap where it was placed (drag a box over it for a bigger tap area)') : ''}</em></label>`;
}
document.addEventListener('change', (e) => {
  const n = e.target && e.target.dataset && e.target.dataset.spotT;
  if (n == null) return;
  const [key, id] = n.split('|'); const c = cfgOf(key); if (!c) return;
  const sp = (c.spots || []).find((x) => x.id === id); if (!sp) return;
  if (e.target.checked) delete sp.t; else sp.t = false;
  queueSave(); paint();
});

document.addEventListener('change', (e) => {
  const n = e.target && e.target.dataset && e.target.dataset.asFollow;
  if (n == null) return;
  const [key, id] = n.split('|'); cfgOf(key); const a = assetOf(key, id); if (!a) return;
  if (e.target.value) a.follow = e.target.value; else delete a.follow;
  // an asset others follow cannot follow one itself (no chains)
  if (a.follow) { const c = cfgOf(key); for (const x of c.assets || []) if (x.follow === a.id) delete x.follow; }
  queueSave(); paint();
});

document.addEventListener('change', (e) => {
  if (!e.target || !e.target.matches) return;
  if (e.target.matches('[data-wheel-drop]')) { wheelCfg()[e.target.dataset.wheelDrop] = e.target.checked; queueSave(); return; }
  if (e.target.matches('[data-wheel-look]')) { wheelCfg().look = e.target.value; queueSave(); return; }
  if (e.target.matches('[data-wheel-xmas]')) { wheelCfg().xmasMode = e.target.checked; queueSave(); paint(); return; }
  if (!e.target.matches('[data-wheel-on]')) return;
  wheelCfg().on = e.target.checked; queueSave(); paint();
});
document.addEventListener('click', async (e) => {
  const b = e.target && e.target.closest && e.target.closest('[data-wheel-movie], [data-wheel-classics], [data-wheel-reset]');
  if (!b) return;
  const c = wheelCfg();
  if (b.matches('[data-wheel-classics]')) { c.movies = []; queueSave(); paint(); return; }
  if (b.matches('[data-wheel-reset]')) {
    b.disabled = true;
    const r = await fetch('/api/xmas-wheel/reset', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((x) => x.json()).catch(() => null);
    b.textContent = r && r.ok ? 'Done' : 'Try again'; setTimeout(() => { b.disabled = false; b.textContent = 'Start over'; }, 1800);
    return;
  }
  if (!wheelLib || typeof wheelLib !== 'object') return;
  const sel = new Set(c.movies.length ? c.movies : wheelLib.defaults);
  const rk = b.dataset.wheelMovie;
  if (sel.has(rk)) sel.delete(rk); else sel.add(rk);
  // kept in the library's order
  c.movies = wheelLib.items.map((m) => m.rk).filter((x) => sel.has(x)).slice(0, 60);
  if (!c.movies.length) c.movies = [];
  queueSave(); paint();
});

// Voice Assistant (Home Assistant Assist): the wall tablet's switches (state.voice.tablet) and the Assist pipeline are house settings;
// any other browser keeps its own switches (panel-prefs.js).
let voicePipelines = null; // { pipelines, preferred } | 'loading' | 'err'
let voiceMicMsg = '';
function loadVoicePipelines() {
  if (voicePipelines) return;
  voicePipelines = 'loading';
  fetch('/api/assist/pipelines', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => r.json())
    .then((j) => { voicePipelines = j && j.ok ? j : 'err'; })
    .catch(() => { voicePipelines = 'err'; })
    .finally(() => { if (section === 'voice') paint(); });
}
function voiceCfg() {
  if (!state.voice || typeof state.voice !== 'object') state.voice = { pipeline: '' };
  if (typeof state.voice.pipeline !== 'string') state.voice.pipeline = '';
  if (!state.voice.tablet) state.voice.tablet = { on: false, always: false, pauseIdle: true };
  return state.voice;
}
function renderVoice() {
  loadVoicePipelines();
  const onTablet = isWallTablet();
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const hasMedia = typeof navigator !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const micHint = !secure
    ? 'Microphone requires HTTPS. Load SmartHome over HTTPS in Fully Kiosk Browser.'
    : !hasMedia
      ? 'This browser does not expose a microphone API.'
      : voiceMicMsg || (onTablet ? 'Saved in SmartHome, so it stays on if this tablet loses its browser data.' : 'Stored on this device only. Other tablets and phones stay unaffected.');

  const vc = voiceCfg();
  let pipeBody = '';
  let wakeHint = '';
  if (voicePipelines === 'loading' || !voicePipelines) {
    pipeBody = '<p class="empty">Loading Home Assistant Assist pipelines…</p>';
  } else if (voicePipelines === 'err' || !voicePipelines.pipelines.length) {
    pipeBody = '<p class="empty">Could not read Assist pipelines from Home Assistant.</p>';
  } else {
    const list = voicePipelines.pipelines;
    const pref = list.find((p) => p.id === voicePipelines.preferred);
    const chosen = list.find((p) => p.id === vc.pipeline) || pref || list[0];
    const opts = [
      `<option value=""${!vc.pipeline ? ' selected' : ''}>Default (${esc(pref ? pref.name : 'Home Assistant preferred')})</option>`,
      ...list.map((p) => `<option value="${esc(p.id)}"${vc.pipeline === p.id ? ' selected' : ''}>${esc(p.name)}${p.wakeWord ? ` · wake word${p.wakeWordId ? ` (${esc(p.wakeWordId)})` : ''}` : ' · tap-to-talk only'}</option>`),
    ].join('');
    pipeBody = `<div class="row"><span class="lab">Assist pipeline<span class="sub">Uses your Home Assistant STT, conversation agent, and TTS</span></span><select data-voice-pipeline aria-label="Assist pipeline">${opts}</select></div>`;
    if (chosen && !chosen.wakeWord) {
      wakeHint = `<p class="hint"><strong>${esc(chosen.name)}</strong> has no server-side wake word engine configured in Home Assistant yet. Tap-to-talk works right away; for hands-free always-listening, install the <strong>openWakeWord</strong> add-on in Home Assistant and select a wake word on this pipeline.</p>`;
    } else if (chosen && chosen.wakeWord) {
      wakeHint = `<p class="hint"><strong>${esc(chosen.name)}</strong> is ready for hands-free wake word${chosen.wakeWordId ? ` (${esc(chosen.wakeWordId)})` : ''} and tap-to-talk.</p>`;
    }
  }

  const switches = (v, attr, where) => `<div class="row"><span class="lab">Voice Assistant<span class="sub">Show the Jarvis microphone button in the top right of each room on ${where}</span></span>${sw(v.on, ` ${attr}="on" aria-label="Voice Assistant"`)}</div>
    ${v.on ? `<div class="row"><span class="lab">Always listening (wake word)<span class="sub">Continuously listen for your Home Assistant wake word on ${where}</span></span>${sw(v.always, ` ${attr}="always" aria-label="Always listening"`)}</div>` : ''}
    ${v.on && v.always ? `<div class="row"><span class="lab">Pause during screensaver<span class="sub">Pause the microphone while the screen or Fully Kiosk screensaver is active</span></span>${sw(v.pauseIdle, ` ${attr}="pauseIdle" aria-label="Pause during screensaver"`)}</div>` : ''}`;
  const tablet = switches(vc.tablet, 'data-voice-tablet', 'the wall tablet');

  return `${onTablet ? '' : `<section class="card"><h2>Wall Tablet</h2>${tablet}</section>`}
  <section class="card"><h2>${onTablet ? 'Wall Tablet' : 'This Device'}</h2>
    <p class="hint">${esc(micHint)}</p>
    ${onTablet ? tablet : switches({ on: voiceEnabled(), always: voiceAlwaysOn(), pauseIdle: voicePauseIdle() }, 'data-voice-local', 'this device')}
    <div class="row"><span class="lab">Microphone access<span class="sub">Grant permission and check mic availability on this device</span></span><button type="button" class="pill" data-voice-test${!secure || !hasMedia ? ' disabled' : ''}>Test microphone</button></div>
  </section>
  <section class="card"><h2>Home Assistant Pipeline</h2>${pipeBody}${wakeHint}</section>`;
}

document.addEventListener('change', (e) => {
  if (!e.target || !e.target.matches) return;
  const { voiceTablet, voiceLocal } = e.target.dataset;
  if (voiceTablet) { voiceCfg().tablet[voiceTablet] = e.target.checked; queueSave(); paint(); return; }
  if (voiceLocal) { ({ on: setVoiceEnabled, always: setVoiceAlwaysOn, pauseIdle: setVoicePauseIdle })[voiceLocal](e.target.checked); flashSaved(); paint(); return; }
  if (e.target.matches('[data-voice-pipeline]')) { voiceCfg().pipeline = e.target.value || ''; queueSave(); paint(); }
});
document.addEventListener('click', async (e) => {
  const b = e.target && e.target.closest && e.target.closest('[data-voice-test]');
  if (!b) return;
  b.disabled = true;
  voiceMicMsg = 'Requesting microphone permission…';
  paint();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    for (const tr of stream.getTracks()) tr.stop();
    voiceMicMsg = 'Microphone is ready on this device.';
  } catch (err) {
    voiceMicMsg = err && err.name === 'NotAllowedError'
      ? 'Microphone permission was denied. Allow microphone access in Fully Kiosk Browser settings.'
      : `Could not open microphone (${(err && err.name) || 'error'}).`;
  }
  paint();
});
