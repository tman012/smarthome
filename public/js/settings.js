// Desktop Settings: Rooms (with Whole Room), Cameras, Climate, Home Screen, Idle, Weather, Media, Favorites, Buttons, and Reconnect Spotify.
// Rooms and cameras come from Home Assistant; Settings only arranges them. Auto-saves to the server.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const TITLES = { rooms: 'Rooms', cameras: 'Cameras', climate: 'Climate', christmas: 'Christmas Lights', wallpaper: 'Wallpaper', home: 'Home Screen', idle: 'Idle', weather: 'Weather', media: 'Media', favorites: 'Favorites', buttons: 'Buttons', tvs: "TV's" };
const WHOLE_LABEL = 'Main';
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

function addOptions(r) {
  const have = new Set((r.entities || []).map((e) => e.id));
  const list = (catalog.addable || []).filter((e) => !have.has(e.id));
  if (!list.length) return '';
  const opt = list.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.area ? ` · ${esc(e.area)}` : ''}</option>`).join('');
  return `<div class="row add"><select data-add="${esc(r.key)}" aria-label="Add to ${esc(r.name)}"><option value="" selected>Add</option>${opt}</select></div>`;
}

function renderWhole(r) {
  const w = r.whole || { label: '', members: [] };
  if (!w.members || !w.members.length) return '';
  const rows = w.members.map((m) => `<div class="row"><span class="lab">${esc(m.name)}</span>${sw(!!m.on, ` data-whole-on="${esc(r.key)}" data-eid="${esc(m.id)}"`)}</div>`).join('');
  return `<div class="whole"><div class="row whole-head"><input class="txt" type="text" maxlength="40" value="${esc(w.label)}" placeholder="${WHOLE_LABEL}" data-whole-label="${esc(r.key)}" aria-label="${esc(r.name)} ${WHOLE_LABEL} name"></div>${rows}</div>`;
}

function renderRooms() {
  const rooms = catalog.rooms || [];
  if (!rooms.length) return `<div class="card"><p class="empty">No rooms</p></div>`;
  return rooms.map((r, i) => {
    const ents = (r.entities || []).map((e, ei) => `<div class="row${e.missing ? ' missing' : ''}" data-ent="${esc(e.id)}"><span class="lab">${esc(e.name)}</span>${e.added ? `<button type="button" class="icon-btn" data-remove="${esc(r.key)}" data-eid="${esc(e.id)}" aria-label="Remove ${esc(e.name)}">×</button>` : ''}${moves('ent', `${r.key}:${e.id}`, ei, r.entities.length)}${sw(!!e.on, ` data-ent-on="${esc(r.key)}" data-eid="${esc(e.id)}"`)}</div>`).join('');
    const placeholder = r.area || r.name;
    return `<section class="card${r.hidden ? ' is-off' : ''}" data-room="${esc(r.key)}"><div class="row room-head"><input class="txt name" type="text" maxlength="40" value="${esc(r.custom || '')}" placeholder="${esc(placeholder)}" data-room-name="${esc(r.key)}" aria-label="${esc(placeholder)} name">${moves('room', r.key, i, rooms.length)}${sw(!r.hidden, ` data-room-on="${esc(r.key)}" aria-label="${esc(r.name)}"`)}</div><div class="ents">${ents || '<p class="empty">No lights, switches or fans</p>'}${addOptions(r)}${renderWhole(r)}</div></section>`;
  }).join('');
}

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
  if (!list.length) return `<section class="card"><p class="empty">No TV's</p></section>`;
  const rooms = catalog.tvRooms || [];
  const main = list.filter((g) => !g.other);
  const other = list.filter((g) => g.other);
  const mainHtml = main.length ? `<section class="card" data-tv-main>${main.map((g) => tvRow(g, rooms)).join('')}</section>` : '';
  const otherHtml = other.length
    ? `<section class="card tv-other${tvOtherOpen ? ' open' : ''}"><button type="button" class="tv-other-btn" data-tv-other aria-expanded="${tvOtherOpen}"><span>Other devices (${other.length})</span><svg class="chev" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><div class="tv-other-list" data-tv-other-list${tvOtherOpen ? '' : ' hidden'}>${other.map((g) => tvRow(g, rooms)).join('')}</div></section>`
    : '';
  return mainHtml + otherHtml;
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
  const html = { rooms: renderRooms, cameras: renderCameras, christmas: renderChristmas, wallpaper: renderWallpaper, climate: renderClimate, home: renderHome, idle: renderIdle, weather: renderWeather, media: renderMedia, favorites: renderFavorites, buttons: renderButtons, tvs: renderTvs }[section]();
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

// Settings keeps every entity it has seen in a room's order (turned-off ones too), so only entities that are new to Home Assistant
// show on their own. Entries Home Assistant no longer reports are kept as they were.
function syncRoomOrderFromCatalog() {
  state.rooms.order = (catalog.rooms || []).map((r) => r.key);
  for (const r of catalog.rooms || []) {
    const block = state.rooms.entities[r.key] || { hidden: [], order: [] };
    const ids = (r.entities || []).map((e) => e.id);
    const present = new Set(ids);
    const gone = (block.order || []).filter((id) => !present.has(id));
    block.order = [...ids, ...gone];
    block.hidden = [...(r.entities || []).filter((e) => !e.on).map((e) => e.id), ...(block.hidden || []).filter((id) => !present.has(id))];
    state.rooms.entities[r.key] = block;
    r.hidden = (state.rooms.hidden || []).includes(r.key);
  }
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

// Whole Room: lights on the plate are members unless left out; anything else in the room is a member only when picked.
function syncWhole(r) {
  const block = state.rooms.entities[r.key] || { hidden: [], order: [] };
  const plate = new Set((r.entities || []).filter((e) => e.on && e.domain === 'light').map((e) => e.id));
  const members = (r.whole && r.whole.members) || [];
  const include = members.filter((m) => m.on && !plate.has(m.id)).map((m) => m.id);
  const exclude = members.filter((m) => !m.on && plate.has(m.id)).map((m) => m.id);
  const label = (r.whole && r.whole.label) || '';
  const whole = {};
  if (label) whole.label = label;
  if (include.length) whole.include = include;
  if (exclude.length) whole.exclude = exclude;
  if (Object.keys(whole).length) block.whole = whole; else delete block.whole;
  state.rooms.entities[r.key] = block;
}

const roomOf = (key) => (catalog.rooms || []).find((r) => r.key === key);

function applyDomChange(t) {
  if (!state || !catalog) return false;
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
  const wholeLabel = t.closest && t.closest('[data-whole-label]');
  if (wholeLabel) {
    const r = roomOf(wholeLabel.dataset.wholeLabel);
    if (!r) return false;
    r.whole = { ...(r.whole || { members: [] }), label: wholeLabel.value.replace(/\s+/g, ' ').trim().slice(0, 40) };
    syncWhole(r);
    return true;
  }
  const wholeOn = t.closest && t.closest('[data-whole-on]');
  if (wholeOn) {
    const r = roomOf(wholeOn.dataset.wholeOn);
    const m = r && r.whole && (r.whole.members || []).find((x) => x.id === wholeOn.dataset.eid);
    if (!m) return false;
    m.on = wholeOn.checked;
    syncWhole(r);
    return true;
  }
  const add = t.closest && t.closest('[data-add]');
  if (add) {
    const r = roomOf(add.dataset.add);
    const id = add.value;
    const cand = (catalog.addable || []).find((e) => e.id === id);
    if (!r || !cand) return false;
    const block = state.rooms.entities[r.key] || { hidden: [], order: [] };
    block.added = [...new Set([...(block.added || []), id])];
    block.hidden = (block.hidden || []).filter((x) => x !== id);
    state.rooms.entities[r.key] = block;
    r.entities = [...(r.entities || []), { id, name: cand.name, domain: id.split('.')[0], on: true, added: true }];
    syncRoomOrderFromCatalog();
    paint();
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
  const entOn = t.closest && t.closest('[data-ent-on]');
  if (entOn) {
    const key = entOn.dataset.entOn;
    const id = entOn.dataset.eid;
    const room = (catalog.rooms || []).find((r) => r.key === key);
    const ent = room && (room.entities || []).find((e) => e.id === id);
    if (ent) ent.on = entOn.checked;
    syncRoomOrderFromCatalog();
    if (room && ent && room.whole) {
      const m = (room.whole.members || []).find((x) => x.id === id);
      if (m && ent.domain === 'light') m.on = ent.on;
      syncWhole(room);
      paint();
    }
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
  if (t.matches && t.matches('[data-wp-on]')) { ensureWallpaper().on = !!t.checked; return true; }
  if (t.matches && t.matches('[data-wp-scrim]')) {
    ensureWallpaper().scrim = Math.min(90, Math.max(20, Math.round(Number(t.value) || 55)));
    const v = $('[data-wp-scrim-v]'); if (v) v.textContent = `${state.wallpaper.scrim}%`;
    return true;
  }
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

function removeAdded(key, id) {
  const r = roomOf(key);
  const block = state && state.rooms.entities[key];
  if (!r || !block) return false;
  block.added = (block.added || []).filter((x) => x !== id);
  if (!block.added.length) delete block.added;
  block.order = (block.order || []).filter((x) => x !== id);
  block.hidden = (block.hidden || []).filter((x) => x !== id);
  if (block.whole) {
    if (block.whole.include) block.whole.include = block.whole.include.filter((x) => x !== id);
    if (block.whole.exclude) block.whole.exclude = block.whole.exclude.filter((x) => x !== id);
  }
  r.entities = (r.entities || []).filter((e) => e.id !== id);
  if (r.whole) r.whole.members = (r.whole.members || []).filter((m) => m.id !== id);
  syncRoomOrderFromCatalog();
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
  const rm = e.target.closest && e.target.closest('[data-remove]');
  if (rm) { if (removeAdded(rm.dataset.remove, rm.dataset.eid)) queueSave(); }
});
document.addEventListener('change', (e) => { if (applyDomChange(e.target)) queueSave(); });
document.addEventListener('input', (e) => {
  if (e.target && e.target.matches && e.target.matches('[data-fav-q], [data-btn-q]')) { queueFind(e.target); return; }
  if (e.target && e.target.matches && e.target.matches('[data-interval], [data-idle-timeout], [data-wp-scrim], [data-btn-cooldown]')) {
    if (applyDomChange(e.target)) queueSave();
  }
});
window.addEventListener('hashchange', () => show((location.hash || '#rooms').slice(1)));

load().catch(() => {});
