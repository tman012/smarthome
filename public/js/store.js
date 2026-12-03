import { applyClimateSettings } from './layout.js';
export const store = {
  entities: {},
  groups: [],
  config: { tempUnit: '°F' },
  lights: { group: null, members: [] },
  ha: { connected: false, mock: false },
  link: 'connecting',
  ready: false,
  mode: 'day',
  settings: null,
  games: null,
};

const listeners = new Set();
const overlays = new Map();
const timers = new Map();
const OVERLAY_TTL = 20000;

export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = (type, id) => { for (const fn of listeners) fn(type, id); };

// Server truth merged with any optimistic overlay for that entity.
export function get(id) {
  const base = store.entities[id];
  if (!base) return null;
  const ov = overlays.get(id);
  if (!ov) return base;
  return {
    ...base,
    state: ov.state !== undefined ? ov.state : base.state,
    attrs: { ...base.attrs, ...ov.attrs },
    pending: true,
  };
}

export function withOverlays() {
  if (!overlays.size) return store.entities;
  const out = { ...store.entities };
  for (const id of overlays.keys()) { const v = get(id); if (v) out[id] = v; }
  return out;
}

function dropOverlay(id) {
  const ov = overlays.get(id);
  if (!ov) return;
  clearTimeout(ov.timer);
  overlays.delete(id);
  notify('entity', id);
}

// Keep the overlay until Home Assistant reports the state we asked for. A stale echo (the light
// still "on" while a turn_off is in flight) must not snap the paddle back.
function stateMatches(base, ov) {
  return !!(ov && ov.state !== undefined && base && base.state === ov.state);
}

function finish(id, ok) {
  const ov = overlays.get(id);
  if (!ov) return;
  ov.calls -= 1;
  if (ov.calls > 0) return;
  if (!ok) { dropOverlay(id); return; }
  if (stateMatches(store.entities[id], ov)) { dropOverlay(id); return; }
  if (ov.state === undefined && ov.gotEvent) { dropOverlay(id); return; }
  ov.sent = true;
  clearTimeout(ov.timer);
  ov.timer = setTimeout(() => dropOverlay(id), OVERLAY_TTL);
}

export { post as servicePost };
async function post(body) {
  try {
    const res = await fetch('/api/service', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    });
    if (res.status === 401) { location.replace('/pin.html'); return false; }
    return res.ok;
  } catch { return false; }
}

// Music: an action and room ids in, no text. -> true when the server accepted it.
// -> { ok, playing }: playing is true when the server itself confirmed the target is playing before it answered.
export async function audioPostResult(body) {
  try {
    const res = await fetch('/api/audio', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    });
    if (res.status === 401) { location.replace('/pin.html'); return { ok: false, playing: false }; }
    let j = null;
    try { j = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, playing: res.ok && !!j && j.playing === true };
  } catch { return { ok: false, playing: false }; }
}

export async function audioPost(body) { return (await audioPostResult(body)).ok; }

// What is playing, as keys the popup can open: { track, album, playlist } with null for what the server does not know.
export async function spotifyNow() {
  const body = await getJson('/api/spotify/now');
  const one = (x) => (x && validItem(x) ? x : null);
  const context = body && (body.context === 'album' || body.context === 'playlist') ? body.context : null;
  return body ? { track: one(body.track), album: one(body.album), playlist: one(body.playlist), context } : { track: null, album: null, playlist: null, context: null };
}

// The Spotify playlists and recents the server browsed: [{ key, title, thumb? }], empty when there is nothing to show.
export async function spotifyItems() {
  try {
    const res = await fetch('/api/spotify/browse', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) { location.replace('/pin.html'); return []; }
    if (!res.ok) return [];
    const body = await res.json();
    return Array.isArray(body.items) ? body.items.filter(validItem) : [];
  } catch { return []; }
}

const validItem = (i) => i && typeof i.key === 'string' && typeof i.title === 'string';

async function getJson(path, signal) {
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal });
    if (res.status === 401) { location.replace('/pin.html'); return null; }
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// The library sections the integration has: [{ id, title }].
export async function spotifySections() {
  const body = await getJson('/api/spotify/library');
  const sections = body && Array.isArray(body.sections) ? body.sections.filter((s) => s && typeof s.id === 'string' && typeof s.title === 'string') : [];
  return { sections, connect: !!body && body.connect === true };
}

// One section's tiles, or a search: [{ key, title, kind, thumb? }]. `null` means the request failed.
export async function spotifySection(id) {
  const body = await getJson(`/api/spotify/library/${encodeURIComponent(id)}`);
  return body && Array.isArray(body.items) ? body.items.filter(validItem) : null;
}

// -> { source: 'catalog' | 'library', items, groups } or null when the request failed. Catalog results come in groups
// ([{ kind, title, items }]); a library search is a flat list.
export async function spotifySearch(q, signal) {
  const body = await getJson(`/api/spotify/search?q=${encodeURIComponent(q)}`, signal);
  if (!body) return null;
  const groups = Array.isArray(body.groups)
    ? body.groups.filter((g) => g && typeof g.title === 'string' && Array.isArray(g.items)).map((g) => ({ kind: g.kind, title: g.title, items: g.items.filter(validItem) })).filter((g) => g.items.length)
    : [];
  return { source: body.source === 'catalog' ? 'catalog' : 'library', items: Array.isArray(body.items) ? body.items.filter(validItem) : [], groups };
}

// v2.9.39: a song's album item, or null.
export async function spotifyAlbumOf(key) {
  const body = await getJson(`/api/spotify/album-of/${encodeURIComponent(key)}`);
  return body && body.item && validItem(body.item) ? body.item : null;
}

// The inside of an album, playlist, artist or show: [{ kind, title, items }] (tracks, and for an artist its albums). An empty list
// when Spotify gives no contents or the read failed: the page is then the header and Play.
export async function spotifyDetail(key, signal) {
  const body = await getJson(`/api/spotify/detail/${encodeURIComponent(key)}`, signal);
  if (!body || !Array.isArray(body.groups)) return [];
  return body.groups.filter((g) => g && typeof g.title === 'string' && Array.isArray(g.items)).map((g) => ({ kind: g.kind, title: g.title, items: g.items.filter(validItem) })).filter((g) => g.items.length);
}

const emptyCaps = { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };
const capsOf = (c) => (!c || typeof c !== 'object' ? { ...emptyCaps } : {
  playlistModify: c.playlistModify === true, libraryModify: c.libraryModify === true, libraryRead: c.libraryRead === true,
  followModify: c.followModify === true, followRead: c.followRead === true,
});

// Whether the Spotify Web API sign-in is set up and done, and which library-edit actions the current token allows.
export async function spotifyWebStatus() {
  const body = await getJson('/api/spotify/web');
  return body ? {
    configured: body.configured === true, connected: body.connected === true, playlists: body.playlists === true, player: body.player === true,
    caps: capsOf(body.caps), need: Array.isArray(body.need) ? body.need.filter((s) => typeof s === 'string') : [],
  } : null;
}

export async function spotifySaved(keys) {
  const ks = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && /^[0-9a-f]{12}$/.test(k)).slice(0, 50);
  if (!ks.length) return {};
  const body = await getJson(`/api/spotify/saved?keys=${ks.join(',')}`);
  return body && body.saved && typeof body.saved === 'object' ? body.saved : {};
}

export async function spotifyEdit(payload) {
  try {
    const res = await fetch('/api/spotify/edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) { location.replace('/pin.html'); return { ok: false, status: 401 }; }
    let body = null;
    try { body = await res.json(); } catch { /* no body */ }
    return {
      ok: res.ok && !!body && body.ok === true, status: res.status,
      error: body && typeof body.error === 'string' ? body.error : '',
      item: body && validItem(body.item) ? body.item : null,
      need: body && Array.isArray(body.need) ? body.need.filter((s) => typeof s === 'string') : [],
    };
  } catch { return { ok: false, status: 0 }; }
}

// Starts the sign-in: the Spotify authorize URL to go to, or null.
// `reconnect` forces Spotify's consent screen so new scopes can be granted; `next` is /settings (or /settings#media).
export async function spotifyConnect(opts = {}) {
  try {
    const payload = {};
    if (opts.reconnect) payload.reconnect = true;
    if (opts.next === '/settings' || opts.next === '/settings#media') payload.next = opts.next;
    const res = await fetch('/api/spotify/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) { location.replace('/pin.html'); return null; }
    if (!res.ok) return null;
    const body = await res.json();
    const url = body && typeof body.url === 'string' ? body.url : '';
    return /^https:\/\//.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
  } catch { return null; }
}

// Turns off every entity in `ids` through the server's bulk endpoint (`scope` decides what it may touch), showing them off at once.
export async function bulkOff(scope, ids) {
  for (const id of ids) {
    const ov = overlays.get(id) || { state: undefined, attrs: {}, calls: 0, sent: false, gotEvent: false, timer: null };
    overlays.set(id, ov);
    ov.state = 'off'; ov.calls += 1; ov.sent = false; ov.gotEvent = false;
    clearTimeout(ov.timer);
    notify('entity', id);
  }
  let ok = false;
  try {
    const res = await fetch('/api/off', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope }), credentials: 'same-origin', cache: 'no-store',
    });
    if (res.status === 401) { location.replace('/pin.html'); return false; }
    ok = res.ok;
  } catch { ok = false; }
  for (const id of ids) finish(id, ok);
  return ok;
}

// Applies `optimistic` ({state?, attrs?}) at once and sends the service call.
// mode: 'now' (default) | 'throttle' (send latest value every `delay` ms) | 'debounce' (send after quiet)
export function call(id, domain, service, data, optimistic = {}, { mode = 'now', delay = 0, send } = {}) {
  let ov = overlays.get(id);
  if (!ov) { ov = { state: undefined, attrs: {}, calls: 0, sent: false, gotEvent: false, timer: null }; overlays.set(id, ov); }
  if (optimistic.state !== undefined) ov.state = optimistic.state;
  if (optimistic.attrs) Object.assign(ov.attrs, optimistic.attrs);
  ov.sent = false; ov.gotEvent = false;
  clearTimeout(ov.timer);
  const key = `${id}|${service}`;
  const rec = timers.get(key);
  if (rec && mode === 'throttle') { rec.data = data; notify('entity', id); return; }
  if (rec && mode === 'debounce') { clearTimeout(rec.t); timers.delete(key); ov.calls -= 1; }
  ov.calls += 1;
  const r = { data, t: null };
  timers.set(key, r);
  const fire = async () => {
    timers.delete(key);
    const ok = send ? await send(r.data) : await post({ domain, service, entity_id: id, ...(r.data && Object.keys(r.data).length ? { data: r.data } : {}) });
    finish(id, ok);
    return ok;
  };
  notify('entity', id);
  if (mode === 'now' || delay <= 0) return fire();
  r.t = setTimeout(fire, delay);
}

// Drops the throttled or debounced calls for `id` that have not been sent yet, so a value dragged past zero cannot land after the off.
export function cancelPending(id) {
  for (const [key, r] of [...timers]) {
    if (!key.startsWith(`${id}|`) || r.t === null) continue;
    clearTimeout(r.t);
    timers.delete(key);
    const ov = overlays.get(id);
    if (ov) ov.calls = Math.max(0, ov.calls - 1);
  }
}

// One request that changes several entities (a group): each shows its own optimistic value at once, the request is sent once.
// `optimistic(id)` -> { state?, attrs? } or null to leave that entity alone; `send(data)` -> true when accepted.
export function callMulti(ids, optimistic, key, data, send, { mode = 'now', delay = 0 } = {}) {
  const touched = [];
  for (const id of ids) {
    const o = optimistic(id);
    if (!o) continue;
    let ov = overlays.get(id);
    if (!ov) { ov = { state: undefined, attrs: {}, calls: 0, sent: false, gotEvent: false, timer: null }; overlays.set(id, ov); }
    if (o.state !== undefined) ov.state = o.state;
    if (o.attrs) Object.assign(ov.attrs, o.attrs);
    ov.sent = false; ov.gotEvent = false;
    clearTimeout(ov.timer);
    touched.push(id);
  }
  const tkey = `multi|${key}`;
  const rec = timers.get(tkey);
  if (rec && mode === 'throttle') { rec.data = data; for (const id of touched) notify('entity', id); return; }
  for (const id of touched) overlays.get(id).calls += 1;
  const r = { data, t: null, ids: touched };
  timers.set(tkey, r);
  const fire = async () => {
    timers.delete(tkey);
    const ok = await send(r.data);
    for (const id of r.ids) finish(id, ok);
  };
  if (mode === 'now' || delay <= 0) fire(); else r.t = setTimeout(fire, delay);
  for (const id of touched) notify('entity', id);
}

// The Lights group endpoint: an action and a number, never an entity id. -> true when the server accepted it.
export async function lightsPost(body) {
  try {
    const res = await fetch('/api/lights', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    });
    if (res.status === 401) { location.replace('/pin.html'); return false; }
    return res.ok;
  } catch { return false; }
}

// Lock, unlock, arm or disarm one entity. The code, when there is one, travels in this one request and is not kept anywhere.
// -> true when the server accepted it.
export async function securityPost(body) {
  try {
    const res = await fetch('/api/security', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    });
    if (res.status === 401) { location.replace('/pin.html'); return false; }
    return res.ok;
  } catch { return false; }
}

// Server events land in store.entities at once, but subscribers hear about them once per frame (at most 100 ms later when the page
// is hidden), one call per entity however many events it had. A burst of state changes repaints each tile once.
const pending = new Set();
let flushFrame = 0;
let flushTimer = 0;

function flushPending() {
  cancelAnimationFrame(flushFrame);
  clearTimeout(flushTimer);
  flushFrame = 0;
  flushTimer = 0;
  const ids = [...pending];
  pending.clear();
  for (const id of ids) notify('entity', id);
}

function queueEntity(id) {
  pending.add(id);
  if (flushFrame) return;
  flushFrame = requestAnimationFrame(flushPending);
  flushTimer = setTimeout(flushPending, 100);
}

function onState(view) {
  store.entities[view.id] = view;
  const ov = overlays.get(view.id);
  if (ov) {
    if (stateMatches(view, ov)) { dropOverlay(view.id); return; }
    if (ov.state !== undefined) return;
    if (ov.sent && ov.calls === 0) { dropOverlay(view.id); return; }
    ov.gotEvent = true;
  }
  queueEntity(view.id);
}

let es = null;
function open() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.addEventListener('open', () => { store.link = 'live'; notify('link'); });
  es.addEventListener('snapshot', (e) => {
    const s = JSON.parse(e.data);
    store.groups = s.groups; store.entities = s.entities; store.config = s.config; store.lights = s.lights || { group: null, members: [] }; store.ha = s.ha;
    store.mode = s.mode === 'night' ? 'night' : 'day';
    if (s.settings) { store.settings = s.settings; applyClimateSettings(s.settings); }
    store.ready = true; store.link = 'live';
    pending.clear();
    for (const [id, ov] of overlays) {
      if (ov.calls > 0) continue;
      if (stateMatches(store.entities[id], ov) || (ov.sent && ov.state === undefined)) dropOverlay(id);
    }
    notify('mode');
    notify('snapshot');
  });
  es.addEventListener('settings', (e) => { const d = JSON.parse(e.data); if (d && d.settings) { store.settings = d.settings; applyClimateSettings(d.settings); notify('settings'); } });
  es.addEventListener('games', (e) => { const d = JSON.parse(e.data); if (d) { store.games = d; notify('games'); } });
  es.addEventListener('mode', (e) => { store.mode = JSON.parse(e.data).mode === 'night' ? 'night' : 'day'; notify('mode'); });
  es.addEventListener('state', (e) => onState(JSON.parse(e.data)));
  es.addEventListener('conn', (e) => { store.ha = JSON.parse(e.data); notify('link'); });
  es.addEventListener('error', () => {
    store.link = 'down'; notify('link');
    fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json()).then((j) => {
      if (j.remote && !j.authed) location.replace('/pin.html');
    }).catch(() => {});
  });
}

export function start() {
  open();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (store.link === 'down' || !es || es.readyState === 2)) open();
  });
}
