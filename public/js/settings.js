// Desktop Settings: Rooms, Home Screen, Idle, Weather, Media, and Reconnect Spotify. Auto-saves to the server.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TITLES = { rooms: 'Rooms', home: 'Home Screen', idle: 'Idle', weather: 'Weather', media: 'Media' };
let spotify = { configured: false, connected: false, need: [] };
const CARD_LABEL = { temp: 'Indoor temperature', hourly: 'Hourly forecast', daily: 'Five-day forecast', avail: 'Now Available' };
const GAME_SLOTS = ['game1', 'game2'];
const GAME_DEFAULTS = { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } };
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
function moves(kind, id, i, n) {
  return `<span class="moves"><button type="button" data-move="${kind}" data-id="${esc(id)}" data-dir="-1" aria-label="Move up"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" data-move="${kind}" data-id="${esc(id)}" data-dir="1" aria-label="Move down"${i === n - 1 ? ' disabled' : ''}>↓</button></span>`;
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

function renderRooms() {
  const rooms = catalog.rooms || [];
  if (!rooms.length) return `<div class="card"><p class="empty">No rooms</p></div>`;
  return rooms.map((r, i) => {
    const ents = (r.entities || []).map((e, ei) => `<div class="row" data-ent="${esc(e.id)}"><span class="lab">${esc(e.name)}</span>${moves('ent', `${r.key}:${e.id}`, ei, r.entities.length)}${sw(!!e.on, ` data-ent-on="${esc(r.key)}" data-eid="${esc(e.id)}"`)}</div>`).join('');
    return `<section class="card${r.hidden ? ' is-off' : ''}" data-room="${esc(r.key)}"><div class="row room-head"><span class="lab">${esc(r.name)}</span>${moves('room', r.key, i, rooms.length)}${sw(!r.hidden, ` data-room-on="${esc(r.key)}" aria-label="${esc(r.name)}"`)}</div><div class="ents">${ents || '<p class="empty">No lights, switches or fans</p>'}</div></section>`;
  }).join('');
}


function ensureGames() {
  if (!state.home.games || typeof state.home.games !== 'object') state.home.games = {};
  for (const slot of GAME_SLOTS) {
    const d = GAME_DEFAULTS[slot];
    const g = state.home.games[slot] && typeof state.home.games[slot] === 'object' ? state.home.games[slot] : {};
    const league = g.league === 'cfb' || g.league === 'nfl' ? g.league : d.league;
    const team = String(g.team || d.team);
    state.home.games[slot] = { league, team };
  }
}

function teamLabel(slot) {
  const g = state.home.games && state.home.games[slot];
  if (!g) return slot === 'game1' ? 'Ravens' : 'Terps';
  const list = (catalog && catalog.games && catalog.games[g.league]) || [];
  const t = list.find((x) => String(x.id) === String(g.team));
  if (t) return t.short || t.name;
  if (g.league === 'nfl' && String(g.team) === '33') return 'Ravens';
  if (g.league === 'cfb' && String(g.team) === '120') return 'Terps';
  return String(g.team || (slot === 'game1' ? 'Ravens' : 'Terps'));
}

function cardLabel(c) {
  if (c.id === 'game1' || c.id === 'game2') return teamLabel(c.id);
  return CARD_LABEL[c.id] || c.id;
}

function teamOptions(league, selected) {
  const list = (catalog && catalog.games && catalog.games[league]) || [];
  const have = list.some((t) => String(t.id) === String(selected));
  const extra = !have && selected ? `<option value="${esc(selected)}" selected>${esc(selected)}</option>` : '';
  return extra + list.map((t) => `<option value="${esc(t.id)}"${String(t.id) === String(selected) ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
}

function renderGamePicks() {
  ensureGames();
  const rows = GAME_SLOTS.map((slot) => {
    const g = state.home.games[slot];
    return `<div class="row game-pick"><span class="lab">${esc(teamLabel(slot))}</span><select data-game-league="${esc(slot)}" aria-label="${esc(teamLabel(slot))} league"><option value="nfl"${g.league === 'nfl' ? ' selected' : ''}>NFL</option><option value="cfb"${g.league === 'cfb' ? ' selected' : ''}>College Football</option></select><select data-game-team="${esc(slot)}" aria-label="${esc(teamLabel(slot))} team">${teamOptions(g.league, g.team)}</select></div>`;
  }).join('');
  return `<section class="card"><h2>Teams</h2>${rows}</section>`;
}

function renderHome() {
  const cards = state.home.cards;
  ensureGames();
  const rows = cards.map((c, i) => `<div class="row"><span class="lab">${esc(cardLabel(c))}</span>${moves('card', c.id, i, cards.length)}${sw(!!c.on, ` data-card-on="${esc(c.id)}"`)}</div>`).join('');
  return `<section class="card"><h2>Cards</h2>${rows}</section>${renderGamePicks()}<section class="card"><div class="row"><span class="lab">Rotation interval</span><input class="num" type="number" min="3" max="120" step="1" value="${esc(state.home.interval)}" data-interval aria-label="Rotation interval in seconds"> <span class="unit">seconds</span></div></section>`;
}

function renderIdle() {
  return `<section class="card"><div class="row"><span class="lab">Idle timeout</span><input class="num" type="number" min="10" max="600" step="1" value="${esc(state.idle.timeout)}" data-idle-timeout aria-label="Idle timeout in seconds"> <span class="unit">seconds</span></div><div class="row"><span class="lab">Show music when idle</span>${sw(!!state.idle.music, ' data-idle-music')}</div><div class="row"><span class="lab">Show live games when idle</span>${sw(state.idle.liveGames !== false, ' data-idle-live')}</div></section>`;
}

function renderWeather() {
  const list = catalog.weather || [];
  if (list.length < 2) return `<section class="card"><p class="empty">One weather entity</p></section>`;
  const cur = state.weather.entity || (list[0] && list[0].id) || '';
  const opts = list.map((w) => `<option value="${esc(w.id)}"${w.id === cur ? ' selected' : ''}>${esc(w.name || w.id)}</option>`).join('');
  return `<section class="card"><div class="row"><span class="lab">Weather</span><select data-weather aria-label="Weather">${opts}</select></div></section>`;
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
  const html = { rooms: renderRooms, home: renderHome, idle: renderIdle, weather: renderWeather, media: renderMedia }[section]();
  page.innerHTML = html;
  $('#title').textContent = TITLES[section] || 'Settings';
  for (const a of $$('[data-nav]')) a.classList.toggle('on', a.dataset.nav === section);
  const weatherNav = $('[data-nav="weather"]');
  if (weatherNav) weatherNav.hidden = !((catalog.weather || []).length > 1);
  if (section === 'weather' && weatherNav && weatherNav.hidden) show('rooms');
}

function show(name) {
  if (!TITLES[name] || (name === 'weather' && !((catalog.weather || []).length > 1))) name = 'rooms';
  section = name;
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  paint();
}

function syncRoomOrderFromCatalog() {
  state.rooms.order = (catalog.rooms || []).map((r) => r.key);
  for (const r of catalog.rooms || []) {
    const block = state.rooms.entities[r.key] || { hidden: [], order: [] };
    block.order = (r.entities || []).map((e) => e.id);
    block.hidden = (r.entities || []).filter((e) => !e.on).map((e) => e.id);
    state.rooms.entities[r.key] = block;
    r.hidden = (state.rooms.hidden || []).includes(r.key);
  }
}

function applyDomChange(t) {
  if (!state || !catalog) return false;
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
  const entOn = t.closest && t.closest('[data-ent-on]');
  if (entOn) {
    const key = entOn.dataset.entOn;
    const id = entOn.dataset.eid;
    const room = (catalog.rooms || []).find((r) => r.key === key);
    const ent = room && (room.entities || []).find((e) => e.id === id);
    if (ent) ent.on = entOn.checked;
    syncRoomOrderFromCatalog();
    return true;
  }
  const cardOn = t.closest && t.closest('[data-card-on]');
  if (cardOn) {
    const c = state.home.cards.find((x) => x.id === cardOn.dataset.cardOn);
    if (c) c.on = cardOn.checked;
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
  if (music) { state.idle.music = music.checked; return true; }
  const live = t.closest && t.closest('[data-idle-live]');
  if (live) { state.idle.liveGames = live.checked; return true; }
  const interval = t.closest && t.closest('[data-interval]');
  if (interval) { state.home.interval = interval.value; return true; }
  const idleTo = t.closest && t.closest('[data-idle-timeout]');
  if (idleTo) { state.idle.timeout = idleTo.value; return true; }
  const weather = t.closest && t.closest('[data-weather]');
  if (weather) { state.weather.entity = weather.value; return true; }
  const leagueEl = t.closest && t.closest('[data-game-league]');
  if (leagueEl) {
    ensureGames();
    const slot = leagueEl.dataset.gameLeague;
    const next = leagueEl.value === 'cfb' ? 'cfb' : 'nfl';
    const prev = state.home.games[slot] || GAME_DEFAULTS[slot];
    const list = (catalog.games && catalog.games[next]) || [];
    let team = prev.league === next ? String(prev.team) : '';
    if (!list.some((x) => String(x.id) === team)) team = list[0] ? String(list[0].id) : GAME_DEFAULTS[slot].team;
    state.home.games[slot] = { league: next, team };
    paint();
    return true;
  }
  const teamEl = t.closest && t.closest('[data-game-team]');
  if (teamEl) {
    ensureGames();
    const slot = teamEl.dataset.gameTeam;
    const cur = state.home.games[slot] || { ...GAME_DEFAULTS[slot] };
    cur.team = String(teamEl.value);
    state.home.games[slot] = cur;
    paint();
    return true;
  }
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
  if (kind === 'card') {
    state.home.cards = moveItem(state.home.cards, id, 'id', dir);
    paint();
    return true;
  }
  if (kind === 'play') {
    catalog.playTo = moveItem(catalog.playTo, id, 'id', dir);
    state.playTo.order = catalog.playTo.map((r) => r.id);
    paint();
    return true;
  }
  if (kind === 'ent') {
    const [key, eid] = id.split(':');
    const room = (catalog.rooms || []).find((r) => r.key === key);
    if (!room) return false;
    room.entities = moveItem(room.entities, eid, 'id', dir);
    syncRoomOrderFromCatalog();
    paint();
    return true;
  }
  return false;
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
  catalog = j.catalog || { rooms: [], weather: [], playTo: [], games: { nfl: [], cfb: [] } };
  if (!catalog.games) catalog.games = { nfl: [], cfb: [] };
  await loadSpotify();
  const hash = (location.hash || '#rooms').slice(1);
  show(hash);
  loadTeams();
}

async function loadTeams() {
  try {
    const res = await fetch('/api/games/teams', { credentials: 'same-origin', cache: 'no-store' });
    const j = await res.json();
    if (!catalog) catalog = {};
    if (j && j.ok) catalog.games = { nfl: j.nfl || [], cfb: j.cfb || [] };
  } catch {
    if (catalog && !catalog.games) catalog.games = { nfl: [], cfb: [] };
  }
  if (section === 'home') paint();
}

document.addEventListener('click', (e) => {
  const nav = e.target.closest && e.target.closest('[data-nav]');
  if (nav) { e.preventDefault(); show(nav.dataset.nav); return; }
  const rec = e.target.closest && e.target.closest('[data-spotify-reconnect]');
  if (rec) { e.preventDefault(); reconnectSpotify(rec); return; }
  const mv = e.target.closest && e.target.closest('[data-move]');
  if (mv) { if (applyMove(mv)) queueSave(); }
});
document.addEventListener('change', (e) => { if (applyDomChange(e.target)) queueSave(); });
document.addEventListener('input', (e) => {
  if (e.target && e.target.matches && e.target.matches('[data-interval], [data-idle-timeout]')) {
    if (applyDomChange(e.target)) queueSave();
  }
});
window.addEventListener('hashchange', () => show((location.hash || '#rooms').slice(1)));

load().catch(() => {});
