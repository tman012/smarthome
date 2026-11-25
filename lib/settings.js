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

const DEFAULTS = {
  version: 1,
  rooms: { order: [], hidden: [], entities: {} },
  home: {
    cards: CARD_IDS.map((id) => ({ id, on: true })),
    interval: 12,
    games: { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } },
  },
  idle: { timeout: 60, music: true, liveGames: true },
  weather: { entity: '' },
  media: { rows: { released: true, movies: true, shows: true } },
  playTo: { order: [], hidden: [] },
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

function cleanEntityBlock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { hidden: [], order: [] };
  return { hidden: uniq(raw.hidden, ENTITY_RE).slice(0, 80), order: uniq(raw.order, ENTITY_RE).slice(0, 80) };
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
  const homeIn = src.home && typeof src.home === 'object' ? src.home : {};
  const idleIn = src.idle && typeof src.idle === 'object' ? src.idle : {};
  const weatherIn = src.weather && typeof src.weather === 'object' ? src.weather : {};
  const mediaIn = src.media && typeof src.media === 'object' ? src.media : {};
  const rowsIn = mediaIn.rows && typeof mediaIn.rows === 'object' ? mediaIn.rows : {};
  const playIn = src.playTo && typeof src.playTo === 'object' ? src.playTo : {};
  const weather = typeof weatherIn.entity === 'string' && WEATHER_RE.test(weatherIn.entity) ? weatherIn.entity : '';
  return {
    version: 1,
    rooms: { order: uniq(roomsIn.order, ROOM_KEY).slice(0, 80), hidden: uniq(roomsIn.hidden, ROOM_KEY).slice(0, 80), entities },
    home: { cards: cleanCards(homeIn.cards), interval: clamp(homeIn.interval, 3, 120, 12), games: cleanGames(homeIn.games) },
    idle: { timeout: clamp(idleIn.timeout, 10, 600, 60), music: idleIn.music !== false, liveGames: idleIn.liveGames !== false },
    weather: { entity: weather },
    media: { rows: { released: rowsIn.released !== false, movies: rowsIn.movies !== false, shows: rowsIn.shows !== false } },
    playTo: { order: uniq(playIn.order, PLAY_RE).slice(0, 80), hidden: uniq(playIn.hidden, PLAY_RE).slice(0, 80) },
  };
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
    const next = clean(raw);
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
const isPlate = (v) => !!v && (v.domain === 'light' || v.domain === 'fan' || v.domain === 'switch') && !(v.attrs && v.attrs.group);

function areaKey(g) {
  if (!g || g.kind !== 'area' || typeof g.key !== 'string' || !g.key.startsWith('area:')) return '';
  return slug(g.key.slice(5));
}

function areaIds(group, entities) {
  const ids = group ? [...(group.ids || [])] : [];
  const lights = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'light');
  const fans = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'fan');
  const switches = ids.filter((id) => isPlate(entities[id]) && entities[id].domain === 'switch');
  return [...lights, ...fans, ...switches];
}

// Every light, fan and switch that can appear on a room's plate, with whether it is on the plate today.
function roomCatalog({ groups = [], entities = {}, rooms = {}, settings } = {}) {
  const st = (settings && settings.rooms) || { order: [], hidden: [], entities: {} };
  const seen = new Set();
  const out = [];
  const byKey = new Map();

  const add = (key, name, ids, defaultIds) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    const cfg = st.entities[key] || {};
    const hidden = new Set(cfg.hidden || []);
    const customized = !!(cfg.hidden && cfg.hidden.length) || !!(cfg.order && cfg.order.length);
    const all = [];
    const have = new Set();
    for (const id of ids) {
      if (!ENTITY_RE.test(id) || have.has(id)) continue;
      have.add(id);
      const v = entities[id];
      all.push({ id, name: (v && (v.full || v.name)) || humanize(id), domain: (v && v.domain) || id.split('.')[0] });
    }
    const defSet = (defaultIds && defaultIds.length ? defaultIds : ids.slice(0, 4)).filter((id) => have.has(id));
    let visible;
    if (customized && cfg.order && cfg.order.length) {
      visible = cfg.order.filter((id) => have.has(id) && !hidden.has(id));
    } else if (customized) {
      visible = defSet.filter((id) => !hidden.has(id));
    } else {
      visible = [...defSet];
    }
    const shown = new Set(visible.slice(0, 4));
    const room = {
      key,
      name: name || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      hidden: (st.hidden || []).includes(key),
      entities: all.map((e) => ({ ...e, on: shown.has(e.id) })),
    };
    out.push(room);
    byKey.set(key, room);
  };

  for (const g of groups) {
    if (!g || g.kind !== 'area') continue;
    const key = areaKey(g);
    if (!key) continue;
    const cfg = rooms[key] || {};
    const ids = areaIds(g, entities);
    const fromFile = (cfg.switches || []).map((s) => s.entity).filter((id) => ENTITY_RE.test(id));
    const union = [...fromFile];
    for (const id of ids) if (!union.includes(id)) union.push(id);
    if (!union.length) continue;
    const defaults = fromFile.length ? fromFile.slice(0, 4) : ids.filter((id) => entities[id] && entities[id].domain !== 'switch').slice(0, 4);
    add(key, cfg.name || g.name, union, defaults);
  }
  for (const [key, cfg] of Object.entries(rooms || {})) {
    if (seen.has(key) || !cfg || !Array.isArray(cfg.switches) || !cfg.switches.length) continue;
    const ids = cfg.switches.map((s) => s.entity).filter((id) => ENTITY_RE.test(id));
    add(key, cfg.name, ids, ids.slice(0, 4));
  }

  const order = st.order || [];
  if (order.length) {
    const rank = (r) => { const i = order.indexOf(r.key); return i < 0 ? order.length : i; };
    out.sort((a, b) => rank(a) - rank(b) || out.indexOf(a) - out.indexOf(b));
  }
  return out;
}

module.exports = {
  createSettings, clean, defaults, roomCatalog, CARD_IDS, DEFAULTS, ENTITY_RE, WEATHER_RE, ROOM_KEY,
};
