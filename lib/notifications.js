'use strict';
// Extensible notification store. Items are persisted to data/notifications.json so
// read and seen state survives a restart. The first source is Newly Released movies
// from Plex (never Luma). Future types plug in with the same item shape.
const fs = require('fs');
const path = require('path');

const WINDOW_MS = 48 * 60 * 60 * 1000;
const SEED_CAP = 3;
const MAX_ITEMS = 80;
const MAX_SEEN = 500;
const TYPES = new Set(['released']);

const RK = /^\d{1,9}$/;
const str = (v, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : 0);

function itemId(type, key) {
  return `${type}:${key}`;
}

function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = str(raw.type, 40);
  if (!TYPES.has(type)) return null;
  const id = str(raw.id, 80) || (type === 'released' && RK.test(String(raw.rk || '')) ? itemId('released', raw.rk) : '');
  if (!id) return null;
  const title = str(raw.title, 200);
  if (!title) return null;
  const action = raw.action && typeof raw.action === 'object'
    ? { kind: str(raw.action.kind, 20) || 'movie', rk: str(raw.action.rk, 12) }
    : (type === 'released' && RK.test(id.slice(9)) ? { kind: 'movie', rk: id.slice(9) } : null);
  if (action && action.kind && !RK.test(action.rk || '')) return null;
  return {
    id,
    type,
    title,
    subtitle: str(raw.subtitle, 40),
    tag: str(raw.tag, 40) || (type === 'released' ? 'Newly Released' : ''),
    art: str(raw.art, 400),
    ts: num(raw.ts) || Date.now(),
    read: raw.read === true,
    action,
  };
}

function loadFile(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const items = Array.isArray(j.items) ? j.items.map(cleanItem).filter(Boolean) : [];
    const seen = [];
    const seenSet = new Set();
    for (const s of Array.isArray(j.seen) ? j.seen : []) {
      const id = str(s, 80);
      if (!id || seenSet.has(id)) continue;
      seenSet.add(id);
      seen.push(id);
    }
    for (const it of items) if (!seenSet.has(it.id)) { seenSet.add(it.id); seen.push(it.id); }
    return { items, seen };
  } catch {
    return { items: [], seen: [] };
  }
}

function addedMs(movie) {
  const a = num(movie && movie.addedAt);
  if (!a) return 0;
  return a < 1e12 ? a * 1000 : a;
}

function fromReleased(movie, now) {
  if (!movie || !RK.test(String(movie.rk || ''))) return null;
  const ts = addedMs(movie) || now;
  return cleanItem({
    id: itemId('released', movie.rk),
    type: 'released',
    title: movie.title,
    subtitle: str(movie.sub || movie.year, 8),
    tag: 'Newly Released',
    art: str(movie.poster || movie.art, 400),
    ts,
    read: false,
    action: { kind: 'movie', rk: String(movie.rk) },
  });
}

function createNotifications(opts = {}) {
  const log = opts.log || { log() {}, warn() {}, error() {} };
  const dataDir = opts.dataDir || path.join(__dirname, '..', 'data');
  const file = opts.file || path.join(dataDir, 'notifications.json');
  const plex = opts.plex || null;
  const windowMs = opts.windowMs != null ? Number(opts.windowMs) : WINDOW_MS;
  const seedCap = opts.seedCap != null ? Number(opts.seedCap) : SEED_CAP;
  let items = [];
  let seen = [];
  let loaded = false;
  let writing = false;
  let dirty = false;
  let syncing = null;

  function ensure() {
    if (loaded) return;
    loaded = true;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* exists */ }
    const st = loadFile(file);
    items = st.items;
    seen = st.seen;
  }

  function persist() {
    ensure();
    dirty = true;
    if (writing) return;
    writing = true;
    const flush = () => {
      dirty = false;
      const body = JSON.stringify({ items: items.slice(0, MAX_ITEMS), seen: seen.slice(-MAX_SEEN) }, null, 2);
      const tmp = `${file}.tmp`;
      try {
        fs.writeFileSync(tmp, body);
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        log.warn(`[notifications] save failed (${e && e.message ? 'error' : 'unknown'})`);
      }
      writing = false;
      if (dirty) flush();
    };
    flush();
  }

  function remember(id) {
    if (!id || seen.includes(id)) return;
    seen.push(id);
    if (seen.length > MAX_SEEN) seen = seen.slice(-MAX_SEEN);
  }

  function addReleased(movies, now = Date.now(), { seed } = {}) {
    ensure();
    const cutoff = now - windowMs;
    const fresh = [];
    for (const m of Array.isArray(movies) ? movies : []) {
      const it = fromReleased(m, now);
      if (!it) continue;
      if (it.ts && it.ts < cutoff) continue;
      fresh.push(it);
    }
    fresh.sort((a, b) => b.ts - a.ts);
    let added = 0;
    const cap = seed ? seedCap : fresh.length;
    for (const it of fresh) {
      if (added >= cap) break;
      if (seen.includes(it.id) || items.some((x) => x.id === it.id)) {
        remember(it.id);
        continue;
      }
      items.push(it);
      remember(it.id);
      added += 1;
    }
    items.sort((a, b) => b.ts - a.ts);
    if (items.length > MAX_ITEMS) items = items.slice(0, MAX_ITEMS);
    if (added) persist();
    else persist();
    return added;
  }

  function list({ unreadOnly } = {}) {
    ensure();
    const out = items.slice().sort((a, b) => b.ts - a.ts);
    return unreadOnly ? out.filter((x) => !x.read) : out;
  }

  function unreadCount() {
    ensure();
    return items.reduce((n, it) => n + (it.read ? 0 : 1), 0);
  }

  function markRead(id) {
    ensure();
    if (id === true || id === 'all') {
      let n = 0;
      for (const it of items) if (!it.read) { it.read = true; n += 1; }
      if (n) persist();
      return n;
    }
    const want = str(id, 80);
    const it = items.find((x) => x.id === want);
    if (!it || it.read) return 0;
    it.read = true;
    persist();
    return 1;
  }

  async function sync() {
    if (syncing) return syncing;
    const run = (async () => {
      if (!plex || typeof plex.releasedMovies !== 'function' && typeof plex.home !== 'function') return 0;
      ensure();
      const seed = items.length === 0 && seen.length === 0;
      let movies = [];
      if (typeof plex.releasedMovies === 'function') {
        movies = await plex.releasedMovies();
      } else {
        const home = await plex.home();
        movies = (home && home.released) || [];
      }
      return addReleased(movies, Date.now(), { seed });
    })();
    syncing = run.finally(() => { syncing = null; });
    return syncing;
  }

  function payload() {
    const unread = list({ unreadOnly: true });
    return { ok: true, unread: unread.length, items: unread };
  }

  return {
    list, unreadCount, markRead, addReleased, sync, payload, ensure,
    _file: () => file,
    _state: () => ({ items: items.slice(), seen: seen.slice() }),
  };
}

module.exports = { createNotifications, cleanItem, itemId, fromReleased, WINDOW_MS, SEED_CAP };
