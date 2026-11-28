'use strict';
// Home screen wallpaper: a calm landscape Unsplash photo chosen by season or holiday, rotated three times a day, cached on disk and
// served from this server (the tablet never talks to Unsplash). API use is tiny: one theme search per query when a theme's pool is
// older than 14 days, plus one download-location ping per photo shown (Unsplash's rule). Photos come from images.unsplash.com,
// which does not count against the API limit. The key is never sent to a client; only a masked form is.

const fs = require('fs');
const path = require('path');
const https = require('https');

const API = 'https://api.unsplash.com';
const POOL_TTL_MS = 14 * 24 * 3600 * 1000;
const RETRY_AFTER_FAIL_MS = 30 * 60 * 1000;
const HOURLY_CAP = 30; // Unsplash demo apps get 50 an hour; stay well under
const KEY_RE = /^[A-Za-z0-9_-]{20,120}$/;

const THEMES = {
  christmas: ['christmas tree living room cozy', 'snowy cabin christmas', 'snow pine forest winter christmas'],
  newyear: ['new year fireworks night sky', 'golden bokeh night lights', 'city skyline midnight celebration'],
  winter: ['snowy mountain landscape', 'winter forest fog', 'frozen lake sunrise'],
  valentines: ['soft pink sunset sky', 'pink clouds dusk landscape', 'rose garden soft light'],
  spring: ['spring blossoms landscape', 'tulip field sunrise', 'green meadow morning mist'],
  summer: ['summer beach sunset calm', 'lavender field golden hour', 'coastal sunrise calm ocean'],
  july4: ['fireworks over lake night', 'evening sky summer lake', 'american countryside sunset'],
  fall: ['autumn forest golden light', 'fall foliage lake reflection', 'autumn mountain landscape'],
  halloween: ['misty forest moody autumn', 'pumpkin field golden hour', 'foggy woods moonlight'],
  thanksgiving: ['autumn harvest field golden hour', 'fall leaves warm light', 'cozy autumn countryside'],
};

// America/New_York wall-clock parts: { y, m, d, h }.
function etParts(date) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hour12: false });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24 };
}

// Dec 1-26 Christmas; Dec 27-Jan 2 New Year; Jan 3-31 and Feb 15-28 winter; Feb 1-14 Valentine's; Mar-May spring; Jun and Jul 5-Aug summer;
// Jul 1-4 Independence Day; Sep fall; Oct Halloween; Nov Thanksgiving.
function themeFor(date) {
  const { m, d } = etParts(date);
  if (m === 12) return d <= 26 ? 'christmas' : 'newyear';
  if (m === 1) return d <= 2 ? 'newyear' : 'winter';
  if (m === 2) return d <= 14 ? 'valentines' : 'winter';
  if (m >= 3 && m <= 5) return 'spring';
  if (m === 6) return 'summer';
  if (m === 7) return d <= 4 ? 'july4' : 'summer';
  if (m === 8) return 'summer';
  if (m === 9) return 'fall';
  if (m === 10) return 'halloween';
  return 'thanksgiving';
}

// Three slots a day (0-7, 8-15, 16-23 ET): the photo changes at each boundary.
const slotOf = (date) => { const { y, m, d, h } = etParts(date); return { key: `${y}-${m}-${d}-${Math.floor(h / 8)}`, h }; };
function msToNextSlot(date) {
  const { h } = etParts(date);
  const nextH = (Math.floor(h / 8) + 1) * 8;
  const mins = new Date(date).getMinutes(); const secs = new Date(date).getSeconds();
  return Math.max(60000, ((nextH - h) * 3600 - mins * 60 - secs) * 1000);
}

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const mask = (k) => (k ? `${'\u2022'.repeat(10)}${k.slice(-4)}` : '');

function httpGet(url, headers = {}, { limit = 8 * 1024 * 1024, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    let req;
    try {
      req = https.get(url, { headers: { 'Accept-Version': 'v1', 'User-Agent': 'SmartHome/2.9', ...headers }, timeout }, (res) => {
        const chunks = []; let n = 0;
        res.on('data', (c) => { n += c.length; if (n > limit) { res.destroy(); end({ status: 0, headers: {}, body: Buffer.alloc(0) }); } else chunks.push(c); });
        res.on('end', () => end({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', () => end({ status: 0, headers: {}, body: Buffer.alloc(0) }));
      });
    } catch { end({ status: 0, headers: {}, body: Buffer.alloc(0) }); return; }
    req.on('timeout', () => { req.destroy(); end({ status: 0, headers: {}, body: Buffer.alloc(0) }); });
    req.on('error', () => end({ status: 0, headers: {}, body: Buffer.alloc(0) }));
  });
}

function createWallpaper({ dataDir, envKey = '', get = httpGet, now = () => new Date(), trigger = true, log = {} } = {}) {
  const dir = path.join(dataDir, 'wallpaper');
  const keyFile = path.join(dataDir, 'unsplash.json');
  const say = (m) => (log.info || log.log || (() => {})).call(log, `[wallpaper] ${m}`);
  let inflight = null; let failedAt = 0;

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.tmp`; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };

  // Key: the one saved from Settings wins over the environment (.env).
  function key() {
    const s = readJson(keyFile, null);
    if (s && typeof s.key === 'string' && KEY_RE.test(s.key)) return s.key;
    const e = String(envKey || '').trim();
    return KEY_RE.test(e) ? e : '';
  }
  function status() {
    const s = readJson(keyFile, null);
    const saved = !!(s && typeof s.key === 'string' && KEY_RE.test(s.key));
    const k = key();
    return { hasKey: !!k, masked: mask(k), source: saved ? 'saved' : k ? 'env' : '' };
  }
  function setKey(k) {
    const v = String(k || '').trim();
    if (!v) { try { fs.unlinkSync(keyFile); } catch { /* none */ } return { ok: true, ...status() }; }
    if (!KEY_RE.test(v)) return { ok: false, error: 'Invalid key' };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(keyFile, JSON.stringify({ key: v }), { mode: 0o600 });
    try { fs.chmodSync(keyFile, 0o600); } catch { /* best effort */ }
    return { ok: true, ...status() };
  }

  // Calls to api.unsplash.com in the last hour, kept on disk so a restart cannot reset the count.
  function budgetLeft() {
    const t = now().getTime();
    const u = readJson(path.join(dir, 'usage.json'), []).filter((x) => t - x < 3600 * 1000);
    return u.length < HOURLY_CAP;
  }
  function spend() {
    const t = now().getTime();
    const f = path.join(dir, 'usage.json');
    const u = readJson(f, []).filter((x) => t - x < 24 * 3600 * 1000);
    u.push(t); writeJson(f, u);
  }
  async function api(pathAndQuery, k) {
    if (!budgetLeft()) return { status: 429, body: Buffer.alloc(0) };
    spend();
    return get(`${API}${pathAndQuery}`, { Authorization: `Client-ID ${k}` });
  }

  async function test(candidate) {
    const k = candidate && KEY_RE.test(String(candidate).trim()) ? String(candidate).trim() : key();
    if (!k) return { ok: false, status: 0, message: 'No key' };
    const r = await api('/topics?per_page=1', k);
    if (r.status === 200) return { ok: true, status: 200, message: 'Works' };
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, message: 'Key rejected' };
    if (r.status === 429) return { ok: false, status: 429, message: 'Rate limited' };
    return { ok: false, status: r.status, message: 'Unreachable' };
  }

  async function poolFor(theme, k) {
    const f = path.join(dir, `pool-${theme}.json`);
    const cached = readJson(f, null);
    const t = now().getTime();
    if (cached && Array.isArray(cached.photos) && cached.photos.length >= 6 && t - cached.at < POOL_TTL_MS) return cached.photos;
    const seen = new Set(); const photos = [];
    for (const q of THEMES[theme]) {
      const r = await api(`/search/photos?query=${encodeURIComponent(q)}&orientation=landscape&content_filter=high&per_page=30&order_by=relevant`, k);
      if (r.status !== 200) continue;
      let j; try { j = JSON.parse(r.body.toString('utf8')); } catch { continue; }
      for (const p of (j && j.results) || []) {
        if (!p || !p.id || seen.has(p.id) || !p.urls || !p.urls.raw || !p.links || !p.links.download_location) continue;
        if (!(p.width >= 2400 && p.width / p.height >= 1.4 && p.width / p.height <= 2.2)) continue;
        if (typeof p.likes === 'number' && p.likes < 15) continue;
        if (/blur|abstract|swirl|motion|spin|trail|streak/i.test(`${p.alt_description || ''} ${p.description || ''}`)) continue;
        seen.add(p.id);
        photos.push({ id: String(p.id), raw: p.urls.raw, dl: p.links.download_location, name: String((p.user && p.user.name) || 'Unsplash').slice(0, 60), user: String((p.user && p.user.username) || '').slice(0, 40) });
      }
    }
    if (photos.length >= 6) { writeJson(f, { at: t, photos }); return photos; }
    return cached && Array.isArray(cached.photos) ? cached.photos : [];
  }

  function prune(keepIds) {
    try {
      for (const f of fs.readdirSync(dir)) {
        const m = /^([A-Za-z0-9_-]+)\.jpg$/.exec(f);
        if (m && !keepIds.includes(m[1])) fs.unlinkSync(path.join(dir, f));
      }
    } catch { /* none */ }
  }

  async function advance(k) {
    const d = now();
    const theme = themeFor(d); const slot = slotOf(d);
    const cur = readJson(path.join(dir, 'current.json'), null);
    const photos = await poolFor(theme, k);
    if (!photos.length) return null;
    let i = hash(`${slot.key}|${theme}`) % photos.length;
    if (cur && photos[i].id === cur.id) i = (i + 1) % photos.length;
    const p = photos[i];
    const img = await get(`${p.raw}${p.raw.includes('?') ? '&' : '?'}w=1920&h=1200&fit=crop&crop=entropy&q=72&fm=jpg`, {}, { limit: 6 * 1024 * 1024 });
    if (img.status !== 200 || img.body.length < 20000) return null;
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `${p.id}.jpg.tmp`);
    fs.writeFileSync(tmp, img.body); fs.renameSync(tmp, path.join(dir, `${p.id}.jpg`));
    const next = { id: p.id, slot: slot.key, theme, name: p.name, user: p.user, dl: p.dl, triggered: false, attempts: 0, prev: cur ? cur.id : '' };
    writeJson(path.join(dir, 'current.json'), next);
    prune([p.id, next.prev].filter(Boolean));
    say(`new photo for ${theme}`);
    return next;
  }

  // The photo for now: the current one if this slot already has it, else fetch the next. Never throws; null means "use the old background".
  async function current() {
    const k = key();
    if (!k) return null;
    const d = now();
    const cur = readJson(path.join(dir, 'current.json'), null);
    const fresh = cur && cur.slot === slotOf(d).key && cur.theme === themeFor(d) && fs.existsSync(path.join(dir, `${cur.id}.jpg`));
    if (fresh) return cur;
    if (now().getTime() - failedAt < RETRY_AFTER_FAIL_MS) return cur && fs.existsSync(path.join(dir, `${cur.id}.jpg`)) ? cur : null;
    if (!inflight) inflight = advance(k).catch(() => null).finally(() => { inflight = null; });
    const next = await inflight;
    if (!next) { failedAt = now().getTime(); return cur && fs.existsSync(path.join(dir, `${cur.id}.jpg`)) ? cur : null; }
    failedAt = 0;
    return next;
  }

  // Unsplash asks for a ping to the photo's download location when it is shown. Once per photo, a few tries at most.
  async function shown(id) {
    const f = path.join(dir, 'current.json');
    const cur = readJson(f, null);
    if (!trigger || !cur || cur.id !== id || cur.triggered || (cur.attempts || 0) >= 3) return;
    const k = key();
    if (!k || !/^https:\/\/api\.unsplash\.com\//.test(cur.dl)) return;
    cur.attempts = (cur.attempts || 0) + 1;
    writeJson(f, cur);
    if (!budgetLeft()) return;
    spend();
    const r = await get(cur.dl, { Authorization: `Client-ID ${k}` });
    if (r.status === 200) { cur.triggered = true; writeJson(f, cur); }
  }

  const imageFile = (id) => {
    const cur = readJson(path.join(dir, 'current.json'), null);
    if (!cur || !/^[A-Za-z0-9_-]{4,40}$/.test(id) || (id !== cur.id && id !== cur.prev)) return '';
    const f = path.join(dir, `${id}.jpg`);
    return fs.existsSync(f) ? f : '';
  };

  return { key, status, setKey, test, current, shown, imageFile, themeFor, msToNextSlot: () => msToNextSlot(now()), dir };
}

module.exports = { createWallpaper, themeFor, slotOf, msToNextSlot, etParts, THEMES, mask, KEY_RE };
