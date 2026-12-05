'use strict';
// Panel settings stored as JSON in the data volume. Missing or unreadable files use the same
// defaults the panel already had, so nothing changes until someone edits them.
const fs = require('fs');
const path = require('path');

const CARD_IDS = ['temp', 'hourly', 'daily', 'avail', 'game1', 'game2'];
const GAME_SLOTS = ['game1', 'game2'];
const GAME_DEFAULTS = { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } };
const TEAM_ID_RE = /^\d{1,8}$/;
const ROOM_KEY = /^[a-z0-9_]{1,40}$/;
const ENTITY_RE = /^(light|switch|fan)\.[a-z0-9_]{1,80}$/;
const WEATHER_RE = /^weather\.[a-z0-9_]{1,80}$/;
const PLAY_RE = /^[\w-]{1,40}$/;
const CAMERA_RE = /^camera\.[a-z0-9_]{1,80}$/;
const CLIMATE_RE = /^climate\.[a-z0-9_]{1,80}$/;
const CLIMATE_KEYS = ['main', 'second'];
// A TV's stable id: a Plex client (plex:<clientIdentifier>) or a Home Assistant media_player.
const TV_RE = /^(plex:[A-Za-z0-9._-]{1,80}|media_player\.[a-z0-9_]{1,80})$/;
const BUTTON_ID_RE = /^[a-z0-9_]{1,40}$/;
const DEVICE_ID_RE = /^[a-f0-9]{32}$/i;
const IEEE_RE = /^([0-9a-f]{2}:){7}[0-9a-f]{2}$/i;
const BUTTON_ACTIONS = new Set(['shuffle_random_season']);
const BUTTON_PRESS = new Set(['short', 'double', 'long']);
// Phase 1 default: the Blues Zigbee button shuffles a random season of Blue's Clues & You!
// on the Living Room TV. Room and show stay here so Settings can change them later.
const DEFAULT_BUTTONS = {
  dryRun: false,
  items: [
    {
      id: 'blues',
      name: 'Blues',
      deviceId: '58b3aa6c36f39b54baf9e9a4b9054ce3',
      deviceIeee: 'a4:c1:38:91:9c:0d:44:e0',
      press: 'short',
      room: 'Living Room',
      show: "Blue's Clues & You!",
      action: 'shuffle_random_season',
      cooldownSeconds: 1800,
      enabled: true,
    },
  ],
};

const MAX_GANGS = 8;
const LEGACY_GANGS = 4;
// v2.9.171: each room's Rooms panel list. Main (the room's lights together) plus any Home Assistant entity, each with an optional name.
const CFG_ENTITY_RE = /^[a-z_]{1,40}\.[a-z0-9_]{1,120}$/;
const MAIN_RE = /^(light|switch)\.[a-z0-9_]{1,120}$/;
const MAX_ROOM_ITEMS = 24;
const MAX_MAIN_LIGHTS = 60;
const WHOLE_LABEL = 'Main';

const DEFAULTS = {
  version: 2,
  rooms: { order: [], hidden: [], entities: {}, names: {}, seeded: false, v3: false, config: {} },
  cameras: { order: [], hidden: [], seeded: false },
  climate: { main: { id: '', name: '' }, second: { id: '', name: '' } },
  home: {
    cards: CARD_IDS.map((id) => ({ id, on: true })),
    interval: 12,
    games: { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } },
  },
  idle: { timeout: 60, music: true, liveGames: true },
  weather: { entity: '' },
  media: { rows: { released: true, movies: true, shows: true } },
  playTo: { order: [], hidden: [] },
  tvs: { names: {}, rooms: {} },
  christmas: { entities: {}, presets: { exclude: [] } },
  wallpaper: { on: true, scrim: 55 },
  buttons: DEFAULT_BUTTONS,
  favorites: { items: [] },
  leaving: { entities: [] },
  theme: { selector: { color: '#8EC4F0', fill: 28, outline: true, glow: false } },
};

const clamp = (n, lo, hi, d) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d;
};

const uniq = (list, re) => {
  const out = [];
  const seen = new Set();
  for (const x of list || []) {
    const s = String(x || '');
    if (!re.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
};

// A name typed in Settings: plain text, one line, at most 40 characters. '' means use Home Assistant's.
const cleanName = (v) => String(v == null ? '' : v).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);

function cleanEntityBlock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { hidden: [], order: [] };
  const out = { hidden: uniq(raw.hidden, ENTITY_RE).slice(0, 120), order: uniq(raw.order, ENTITY_RE).slice(0, 120) };
  const added = uniq(raw.added, ENTITY_RE).slice(0, 40);
  if (added.length) out.added = added;
  const w = raw.whole && typeof raw.whole === 'object' && !Array.isArray(raw.whole) ? raw.whole : null;
  if (w) {
    const whole = {};
    const label = cleanName(w.label);
    if (label) whole.label = label;
    const include = uniq(w.include, ENTITY_RE).filter((id) => !id.startsWith('fan.')).slice(0, 80);
    const exclude = uniq(w.exclude, ENTITY_RE).slice(0, 80);
    if (include.length) whole.include = include;
    if (exclude.length) whole.exclude = exclude;
    if (Object.keys(whole).length) out.whole = whole;
  }
  return out;
}

const FLOOR_KEYS = ['main', 'upstairs', 'basement'];
const MAX_LEAVING = 100;
const MAX_ROOM_MEDIA = 12;
const { LEAVING_DOMAINS, CODE_RE, hashLeavingCode, validStored, publicLeaving } = require('./leaving');

// The Leaving button's list: any entity Home Assistant has whose kind can be put away (see lib/leaving.js).
// The keypad code is stored as salt+hash only. A 4-digit `code` on a save replaces it; otherwise a
// previous hash is kept. Hashes coming from the client are ignored (only a load from disk may keep them).
function cleanLeaving(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = [];
  for (const id of Array.isArray(src.entities) ? src.entities : []) {
    const s = String(id || '');
    if (!CFG_ENTITY_RE.test(s) || !LEAVING_DOMAINS.includes(s.split('.')[0]) || out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX_LEAVING) break;
  }
  const rec = { entities: out };
  if (Object.prototype.hasOwnProperty.call(src, '_prev')) {
    const hashed = hashLeavingCode(src.code);
    if (hashed) Object.assign(rec, hashed);
    else if (validStored(src._prev)) { rec.salt = src._prev.salt; rec.hash = src._prev.hash; }
  } else if (validStored(src)) {
    rec.salt = src.salt;
    rec.hash = src.hash;
  }
  return rec;
}

// Settings as the client may see them: the Leaving hash never leaves the server, only whether a code is set.
function publicSettings(st) {
  if (!st || typeof st !== 'object') return st;
  return { ...st, leaving: publicLeaving(st.leaving) };
}

function cleanRoomConfig(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, c] of Object.entries(raw)) {
    if (!ROOM_KEY.test(key) || !c || typeof c !== 'object' || Array.isArray(c)) continue;
    const m = c.main && typeof c.main === 'object' && !Array.isArray(c.main) ? c.main : {};
    const items = [];
    const seen = new Set();
    for (const it of Array.isArray(c.items) ? c.items : []) {
      const id = it && typeof it === 'object' ? String(it.id || '') : '';
      if (!CFG_ENTITY_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      const name = cleanName(it.name);
      items.push(name ? { id, name } : { id });
      if (items.length >= MAX_ROOM_ITEMS) break;
    }
    // A light with its own row in Devices is not also in Main.
    const ownIds = new Set(items.map((x) => x.id));
    // The room's media players (what the Now Playing strip looks at). Absent means the built-in defaults for the room; an array, even empty, is kept.
    const media = Array.isArray(c.media)
      ? [...new Set(c.media.map((x) => (x && typeof x === 'object' ? String(x.id || '') : String(x || ''))).filter((id) => /^media_player\.[a-z0-9_]{1,80}$/.test(id)))].slice(0, MAX_ROOM_MEDIA).map((id) => ({ id }))
      : null;
    out[key] = { main: { label: cleanName(m.label), lights: uniq(m.lights, MAIN_RE).filter((id) => !ownIds.has(id)).slice(0, MAX_MAIN_LIGHTS) }, items, ...(media ? { media } : {}), ...(FLOOR_KEYS.includes(c.floor) ? { floor: c.floor } : {}) };
    if (Object.keys(out).length >= 80) break;
  }
  return out;
}

function cleanNames(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!ROOM_KEY.test(k)) continue;
    const n = cleanName(v);
    if (n) out[k] = n;
    if (Object.keys(out).length >= 80) break;
  }
  return out;
}

function cleanTvs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const names = {};
  const inn = src.names && typeof src.names === 'object' && !Array.isArray(src.names) ? src.names : {};
  for (const [k, v] of Object.entries(inn)) {
    if (!TV_RE.test(k)) continue;
    const n = cleanName(v);
    if (n) names[k] = n;
    if (Object.keys(names).length >= 120) break;
  }
  const rooms = {};
  const inr = src.rooms && typeof src.rooms === 'object' && !Array.isArray(src.rooms) ? src.rooms : {};
  for (const [k, v] of Object.entries(inr)) {
    if (!TV_RE.test(k)) continue;
    const r = typeof v === 'string' ? v.trim() : '';
    if (r === 'none' || /^[a-z0-9_]{1,40}$/.test(r)) rooms[k] = r;
    if (Object.keys(rooms).length >= 120) break;
  }
  return { names, rooms };
}

function cleanClimate(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const k of CLIMATE_KEYS) {
    const c = src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) ? src[k] : {};
    out[k] = { id: typeof c.id === 'string' && CLIMATE_RE.test(c.id) ? c.id : '', name: cleanName(c.name) };
  }
  return out;
}

function cleanCards(raw) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(raw)) {
    for (const c of raw) {
      const id = c && typeof c === 'object' ? String(c.id || '') : String(c || '');
      if (!CARD_IDS.includes(id) || seen.has(id)) continue;
      seen.add(id);
      const on = c && typeof c === 'object' ? c.on !== false : true;
      out.push({ id, on });
    }
  }
  for (const id of CARD_IDS) if (!seen.has(id)) out.push({ id, on: true });
  return out;
}


function cleanGames(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const slot of GAME_SLOTS) {
    const d = GAME_DEFAULTS[slot];
    const g = src[slot] && typeof src[slot] === 'object' && !Array.isArray(src[slot]) ? src[slot] : {};
    const league = g.league === 'cfb' || g.league === 'nfl' ? g.league : d.league;
    const team = TEAM_ID_RE.test(String(g.team == null ? '' : g.team)) ? String(g.team) : d.team;
    out[slot] = { league, team };
  }
  return out;
}


function cleanButtons(raw, { fallbackDefault = false } = {}) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fallbackDefault
      ? { dryRun: false, items: DEFAULT_BUTTONS.items.map((x) => ({ ...x })) }
      : { dryRun: false, items: [] };
  }
  const items = [];
  const seen = new Set();
  for (const it of Array.isArray(raw.items) ? raw.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    const id = String(it.id || '').toLowerCase();
    if (!BUTTON_ID_RE.test(id) || seen.has(id)) continue;
    const deviceId = typeof it.deviceId === 'string' && DEVICE_ID_RE.test(it.deviceId) ? it.deviceId.toLowerCase() : '';
    const deviceIeee = typeof it.deviceIeee === 'string' && IEEE_RE.test(it.deviceIeee) ? it.deviceIeee.toLowerCase() : '';
    if (!deviceId && !deviceIeee) continue;
    const name = cleanName(it.name) || id;
    const room = String(it.room == null ? '' : it.room).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const show = String(it.show == null ? '' : it.show).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const rkRaw = it.rk == null ? '' : String(it.rk);
    const rk = /^\d{1,9}$/.test(rkRaw) ? rkRaw : '';
    const action = BUTTON_ACTIONS.has(it.action) ? it.action : 'shuffle_random_season';
    const press = BUTTON_PRESS.has(it.press) ? it.press : 'short';
    const enabled = it.enabled !== false;
    // stored in seconds; the Settings page edits minutes. cooldownMinutes is accepted too. Default 30 minutes.
    const okNum = (v) => v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
    const cooldownSeconds = okNum(it.cooldownSeconds) ? clamp(Math.round(Number(it.cooldownSeconds)), 0, 86400, 1800)
      : okNum(it.cooldownMinutes) ? clamp(Math.round(Number(it.cooldownMinutes) * 60), 0, 86400, 1800) : 1800;
    seen.add(id);
    items.push({ id, name, deviceId, deviceIeee, press, room, show, ...(rk ? { rk } : {}), action, cooldownSeconds, enabled });
    if (items.length >= 20) break;
  }
  return { dryRun: raw.dryRun === true, items };
}

// Favorite TV shows for Video Home: the Plex rating key and the title it had when it was added (the poster and year come from Plex).
const MAX_FAVORITES = 60;
const cleanTitle = (v, n) => String(v == null ? '' : v).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n);
function cleanFavorites(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const items = [];
  const seen = new Set();
  for (const it of Array.isArray(src.items) ? src.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    const rk = it.rk == null ? '' : String(it.rk);
    if (!/^\d{1,9}$/.test(rk) || seen.has(rk)) continue;
    const title = cleanTitle(it.title, 200);
    if (!title) continue;
    seen.add(rk);
    items.push({ rk, title });
    if (items.length >= MAX_FAVORITES) break;
  }
  return { items };
}

// v2.9.184: the selected sidebar nav highlight. Must match public/js/theme.js.
const THEME_HEX = /^#([0-9a-fA-F]{6})$/;
const THEME_SELECTOR_DEFAULT = { color: '#8EC4F0', fill: 28, outline: true, glow: false };
function cleanTheme(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sel = src.selector && typeof src.selector === 'object' && !Array.isArray(src.selector) ? src.selector : src;
  const m = THEME_HEX.exec(String(sel.color || ''));
  const fillN = Number(sel.fill);
  return {
    selector: {
      color: m ? `#${m[1].toUpperCase()}` : THEME_SELECTOR_DEFAULT.color,
      fill: Number.isFinite(fillN) ? Math.min(100, Math.max(0, Math.round(fillN))) : THEME_SELECTOR_DEFAULT.fill,
      outline: sel.outline !== false,
      glow: sel.glow === true,
    },
  };
}

function clean(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const roomsIn = src.rooms && typeof src.rooms === 'object' && !Array.isArray(src.rooms) ? src.rooms : {};
  const entities = {};
  const entSrc = roomsIn.entities && typeof roomsIn.entities === 'object' && !Array.isArray(roomsIn.entities) ? roomsIn.entities : {};
  for (const [key, block] of Object.entries(entSrc)) {
    if (!ROOM_KEY.test(key)) continue;
    entities[key] = cleanEntityBlock(block);
    if (Object.keys(entities).length >= 80) break;
  }
  const camIn = src.cameras && typeof src.cameras === 'object' && !Array.isArray(src.cameras) ? src.cameras : {};
  const homeIn = src.home && typeof src.home === 'object' ? src.home : {};
  const idleIn = src.idle && typeof src.idle === 'object' ? src.idle : {};
  const weatherIn = src.weather && typeof src.weather === 'object' ? src.weather : {};
  const mediaIn = src.media && typeof src.media === 'object' ? src.media : {};
  const rowsIn = mediaIn.rows && typeof mediaIn.rows === 'object' ? mediaIn.rows : {};
  const playIn = src.playTo && typeof src.playTo === 'object' ? src.playTo : {};
  const weather = typeof weatherIn.entity === 'string' && WEATHER_RE.test(weatherIn.entity) ? weatherIn.entity : '';
  return {
    version: 2,
    rooms: {
      order: uniq(roomsIn.order, ROOM_KEY).slice(0, 80), hidden: uniq(roomsIn.hidden, ROOM_KEY).slice(0, 80), entities,
      names: cleanNames(roomsIn.names), seeded: roomsIn.seeded === true,
      v3: roomsIn.v3 === true, config: cleanRoomConfig(roomsIn.config),
    },
    cameras: { order: uniq(camIn.order, CAMERA_RE).slice(0, 80), hidden: uniq(camIn.hidden, CAMERA_RE).slice(0, 80), seeded: camIn.seeded === true },
    climate: cleanClimate(src.climate),
    home: { cards: cleanCards(homeIn.cards), interval: clamp(homeIn.interval, 3, 120, 12), games: cleanGames(homeIn.games) },
    idle: { timeout: clamp(idleIn.timeout, 10, 600, 60), music: idleIn.music !== false, liveGames: idleIn.liveGames !== false },
    weather: { entity: weather },
    media: { rows: { released: rowsIn.released !== false, movies: rowsIn.movies !== false, shows: rowsIn.shows !== false } },
    playTo: { order: uniq(playIn.order, PLAY_RE).slice(0, 80), hidden: uniq(playIn.hidden, PLAY_RE).slice(0, 80) },
    tvs: cleanTvs(src.tvs),
    christmas: cleanChristmas(src.christmas),
    wallpaper: cleanWallpaper(src.wallpaper),
    buttons: cleanButtons(src.buttons, { fallbackDefault: !Object.prototype.hasOwnProperty.call(src, 'buttons') }),
    favorites: cleanFavorites(src.favorites),
    leaving: cleanLeaving(src.leaving),
    theme: cleanTheme(src.theme),
  };
}

// Home wallpaper: the seasonal Unsplash photo on or off, and how dark the scrim over it is (20 to 90 percent). The API key is not here.
function cleanWallpaper(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { on: src.on !== false, scrim: clamp(src.scrim, 20, 90, 55) };
}

// Christmas Lights: per-entity enable and Indoor/Outdoor (that also decides which switches the section's master button
// controls), and the Outdoor presets left out of the picker. Must match cleanChristmas in public/js/xmas-model.js.
// Preset names are kept exactly as Home Assistant spells them (spaces included).
const XMAS_ENTITY_RE = /^(light|switch)\.[a-z0-9_]{1,80}$/;
const XMAS_ZONES = ['indoor', 'outdoor'];
function cleanChristmas(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const ents = src.entities && typeof src.entities === 'object' && !Array.isArray(src.entities) ? src.entities : {};
  const entities = {};
  for (const [id, e] of Object.entries(ents)) {
    if (!XMAS_ENTITY_RE.test(id) || !e || typeof e !== 'object' || Array.isArray(e)) continue;
    const o = {};
    if (typeof e.on === 'boolean') o.on = e.on;
    if (XMAS_ZONES.includes(e.zone)) o.zone = e.zone;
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

function defaults() {
  return clean(DEFAULTS);
}

function createSettings(opts = {}) {
  const log = opts.log || console;
  const dataDir = path.resolve(opts.dataDir || path.join(__dirname, '..', 'data'));
  const file = path.join(dataDir, 'settings.json');
  const bak = path.join(dataDir, 'settings.json.bak');
  const tmp = path.join(dataDir, 'settings.json.tmp');
  let current = defaults();
  let loaded = false;

  function warn(msg) {
    try { (log.warn || log.log).call(log, `[settings] ${msg}`); } catch { /* a log bug must not break a request */ }
  }

  function readFile() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      current = clean(raw);
      loaded = true;
    } catch (e) {
      if (e && e.code !== 'ENOENT') warn(`settings.json unreadable (${e.code || 'parse error'}); using defaults`);
      current = defaults();
      loaded = true;
    }
    return current;
  }

  function get() {
    if (!loaded) readFile();
    return current;
  }

  function save(raw) {
    const prev = loaded ? current : (readFile(), current);
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
    if (input.leaving && typeof input.leaving === 'object' && !Array.isArray(input.leaving)) {
      input.leaving = { ...input.leaving, _prev: (prev && prev.leaving) || {} };
    } else if (input.leaving === undefined && prev && prev.leaving) {
      input.leaving = { ...prev.leaving, _prev: prev.leaving };
    }
    const next = clean(input);
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) { warn(`could not create data dir (${e.code || e.message})`); }
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, bak);
    } catch (e) { warn(`could not back up settings.json (${e.code || e.message})`); }
    const body = `${JSON.stringify(next, null, 2)}\n`;
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* some platforms ignore */ }
    current = next;
    loaded = true;
    return current;
  }

  return { get, save, file, defaults: defaults() };
}

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const humanize = (id) => String(id.split('.')[1] || id).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const isPlate = (v) => !!v && (v.domain === 'light' || v.domain === 'fan' || v.domain === 'switch') && !(v.attrs && v.attrs.group) && !v.hidden;
const titled = (key) => key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const nameOf = (entities, id) => { const v = entities[id]; return (v && (v.full || v.name)) || humanize(id); };

function areaKey(g) {
  if (!g || g.kind !== 'area' || typeof g.key !== 'string' || !g.key.startsWith('area:')) return '';
  return slug(g.key.slice(5));
}

// Must match plateEligible in public/js/rooms.js: lights, then fans, then switches; no groups, nothing Home Assistant hides.
function areaIds(group, entities) {
  const ids = group ? [...(group.ids || [])] : [];
  const lights = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'light');
  const fans = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'fan');
  const switches = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'switch');
  return [...lights, ...fans, ...switches];
}

// Must match orderedPool in public/js/rooms.js.
function orderedPool(pool, block) {
  const inPool = new Set(pool);
  const order = ((block && block.order) || []).filter((id) => inPool.has(id));
  const seen = new Set(order);
  return [...order, ...pool.filter((id) => !seen.has(id))];
}

const kindOf = (id) => id.split('.')[0];

// Every light, fan and switch that can appear on a room's plate, with whether it is on the plate today, plus the room's Whole Room
// (its name and which lights and switches it controls).
function roomCatalog({ groups = [], entities = {}, rooms = {}, settings } = {}) {
  const st = (settings && settings.rooms) || { order: [], hidden: [], entities: {} };
  const seeded = st.seeded === true;
  const names = st.names || {};
  const seen = new Set();
  const out = [];

  const finish = (key, haName, area, all, visible, block) => {
    const cap = seeded ? MAX_GANGS : LEGACY_GANGS;
    const shown = new Set(visible.slice(0, cap));
    const added = new Set(block.added || []);
    const w = block.whole || {};
    const ex = new Set(w.exclude || []);
    const inc = new Set(w.include || []);
    const wholeIds = all.filter((id) => kindOf(id) !== 'fan');
    const room = {
      key,
      name: names[key] || haName,
      area: area || '',
      custom: names[key] || '',
      hidden: (st.hidden || []).includes(key),
      entities: all.map((id) => ({ id, name: nameOf(entities, id), domain: kindOf(id), on: shown.has(id), ...(added.has(id) ? { added: true } : {}), ...(entities[id] ? {} : { missing: true }) })),
      whole: {
        label: w.label || '',
        members: wholeIds.map((id) => ({ id, name: nameOf(entities, id), on: !ex.has(id) && ((shown.has(id) && kindOf(id) === 'light') || inc.has(id)) })),
      },
    };
    out.push(room);
  };

  for (const g of groups) {
    if (!g || g.kind !== 'area') continue;
    const key = areaKey(g);
    if (!key || seen.has(key)) continue;
    const cfg = rooms[key] || {};
    const block = (st.entities && st.entities[key]) || {};
    const ids = areaIds(g, entities);
    if (seeded) {
      const pool = [...ids];
      for (const id of block.added || []) if (!pool.includes(id)) pool.push(id);
      seen.add(key);
      const all = orderedPool(pool, block);
      const hide = new Set(block.hidden || []);
      finish(key, cfg.name || g.name, g.name, all, all.filter((id) => !hide.has(id)), block);
      continue;
    }
    const fromFile = (cfg.switches || []).map((s) => s.entity).filter((id) => ENTITY_RE.test(id));
    const union = [...fromFile];
    for (const id of ids) if (!union.includes(id)) union.push(id);
    seen.add(key);
    const defaults = fromFile.length ? fromFile.slice(0, 4) : ids.filter((id) => entities[id] && entities[id].domain !== 'switch').slice(0, 4);
    legacy(key, cfg.name || g.name, g.name, union, defaults, block);
  }
  if (seeded) {
    for (const [key, block] of Object.entries(st.entities || {})) {
      if (seen.has(key) || !block || !block.added || !block.added.length) continue;
      seen.add(key);
      const cfg = rooms[key] || {};
      const all = orderedPool([...block.added], block);
      const hide = new Set(block.hidden || []);
      finish(key, cfg.name || titled(key), '', all, all.filter((id) => !hide.has(id)), block);
    }
  } else {
    for (const [key, cfg] of Object.entries(rooms || {})) {
      if (seen.has(key) || !cfg || !Array.isArray(cfg.switches) || !cfg.switches.length) continue;
      seen.add(key);
      const ids = cfg.switches.map((s) => s.entity).filter((id) => ENTITY_RE.test(id));
      legacy(key, cfg.name || titled(key), '', ids, ids.slice(0, 4), (st.entities && st.entities[key]) || {});
    }
  }

  function legacy(key, haName, area, ids, defaultIds, cfgBlock) {
    const hidden = new Set(cfgBlock.hidden || []);
    const customized = !!(cfgBlock.hidden && cfgBlock.hidden.length) || !!(cfgBlock.order && cfgBlock.order.length);
    const all = [];
    const have = new Set();
    for (const id of ids) { if (!ENTITY_RE.test(id) || have.has(id)) continue; have.add(id); all.push(id); }
    const defSet = (defaultIds && defaultIds.length ? defaultIds : ids.slice(0, 4)).filter((id) => have.has(id));
    let visible;
    if (customized && cfgBlock.order && cfgBlock.order.length) visible = cfgBlock.order.filter((id) => have.has(id) && !hidden.has(id));
    else if (customized) visible = defSet.filter((id) => !hidden.has(id));
    else visible = [...defSet];
    finish(key, haName, area, all, visible, cfgBlock);
  }

  const order = st.order || [];
  if (order.length) {
    const pos = new Map(out.map((r, i) => [r, i]));
    const rank = (r) => { const i = order.indexOf(r.key); return i < 0 ? order.length : i; };
    out.sort((a, b) => rank(a) - rank(b) || pos.get(a) - pos.get(b));
  }
  return out;
}

// Lights, fans and switches anywhere in Home Assistant that a room can add (groups and hidden entities left out).
function plateCandidates(entities = {}, groups = []) {
  const areaOf = new Map();
  for (const g of groups) if (g && g.kind === 'area') for (const id of g.ids || []) areaOf.set(id, g.name);
  return Object.keys(entities).filter((id) => ENTITY_RE.test(id) && isPlate(entities[id]))
    .map((id) => ({ id, name: nameOf(entities, id), area: areaOf.get(id) || '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

// Every camera Home Assistant shows, in Settings order once seeded (new ones last), with whether the Cameras popup shows it.
function cameraCatalog(entities = {}, settings, fallbackIds = []) {
  const c = (settings && settings.cameras) || { order: [], hidden: [], seeded: false };
  const all = Object.keys(entities).filter((id) => CAMERA_RE.test(id) && entities[id] && entities[id].domain === 'camera' && !entities[id].hidden).sort();
  const name = (id) => { const v = entities[id]; return (v && (v.full || v.name)) || humanize(id); };
  if (!c.seeded) {
    const on = new Set(fallbackIds);
    const list = [...fallbackIds.filter((id) => all.includes(id)), ...all.filter((id) => !on.has(id))];
    return list.map((id) => ({ id, name: name(id), on: on.has(id) }));
  }
  const hide = new Set(c.hidden || []);
  return orderedPool(all, c).map((id) => ({ id, name: name(id), on: !hide.has(id) }));
}

function climateCatalog(entities = {}) {
  return Object.keys(entities).filter((id) => CLIMATE_RE.test(id) && entities[id] && entities[id].domain === 'climate')
    .map((id) => ({ id, name: (entities[id].full || entities[id].name || humanize(id)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = {
  createSettings, TV_RE, clean, defaults, roomCatalog, plateCandidates, cameraCatalog, climateCatalog, areaIds, orderedPool,
  CARD_IDS, DEFAULTS, ENTITY_RE, cleanRoomConfig, cleanLeaving, publicSettings, FLOOR_KEYS, CFG_ENTITY_RE, MAIN_RE, WEATHER_RE, ROOM_KEY, CAMERA_RE, MAX_GANGS, WHOLE_LABEL, cleanChristmas, cleanButtons, DEFAULT_BUTTONS, cleanFavorites, cleanTheme,
};
