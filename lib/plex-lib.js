'use strict';
// Plex-direct library access for SmartHome. Home rails, libraries, browse, search,
// details, posters, backdrops and clearLogos come from Plex (PLEX_URL / PLEX_TOKEN).
// Recently Released mirrors Plex's "Recently Released" library sorted by addedAt
// descending (the same order Luma's home rail uses). Images are transcoded and
// cached on disk. A per-section index is kept in memory and on disk and refreshed
// in the background. Playback, rooms, sources, grabs and watchlist writes stay on Luma.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { Readable } = require('stream');
const { rankTitles, matchTier } = require('./searchRank');

const RK = /^\d{1,9}$/;
const PLEX_IMG = /^\/library\/metadata\/\d{1,9}\/(thumb|art|clearLogo)\/\d{1,12}$/;
const PLEX_PERSON_IMG = /^\/library\/people\/\d{1,12}\/thumb\/\d{1,12}$/;
const MAX_IMG = 1.5 * 1024 * 1024;
function isStaticPlexImg(u) {
  if (typeof u !== 'string' || !u) return false;
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    if (x.hostname !== 'metadata-static.plex.tv') return false;
    if (x.port || x.username || x.password || x.search || x.hash) return false;
    return /^(?:\/[0-9a-f])?\/people\/[0-9a-f]{16,64}\.(?:jpg|jpeg|png|webp)$/i.test(x.pathname);
  } catch { return false; }
}
const isAllowedPlexImg = (u) => PLEX_IMG.test(u) || PLEX_PERSON_IMG.test(u) || isStaticPlexImg(u);
const WIDTHS = new Set(['150', '300', '342', '480', '500', '600', '780', '1280', '1920']);
const WARM_LIBS = ['movies', '4k movies', 'tv shows'];
const INDEX_TTL = 10 * 60e3;
const IDX_V = 4; // v2.9.269: index also keeps UltraBlurColors for Luma-matched mobile modals
const INDEX_STALE = 6 * 3600e3;
const PAGE = 200;
const RAIL = 20;
const IMG_CONCUR = 8;
const IMG_PASS = ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified'];

const asArray = (v) => (v == null ? [] : (Array.isArray(v) ? v : [v]));
const str = (v, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
const LIB_NAME = (s) => {
  const n = str(s, 80);
  return n && !/[\\/]/.test(n) && !n.includes('..') ? n : '';
};
const GENRE_NAME = (s) => {
  const n = str(s, 40);
  return n && !/[\\/]/.test(n) && !n.includes('..') ? n : '';
};
function plexPath(u) {
  if (typeof u !== 'string' || !u) return '';
  let p = u;
  if (p.startsWith('/api/luma/img/plex') || p.startsWith('/api/img/plex')) {
    try { p = new URL(p, 'http://x').searchParams.get('url') || ''; } catch { return ''; }
  }
  if (/^https?:\/\//i.test(p)) {
    try { p = new URL(p).pathname; } catch { return ''; }
  }
  return p;
}
const imgUrl = (u, w) => {
  const p = plexPath(u);
  if (!PLEX_IMG.test(p)) return '';
  return `/api/luma/img/plex?url=${encodeURIComponent(p)}${w ? `&w=${w}` : ''}`;
};
function photoUrl(u, w) {
  if (typeof u !== 'string' || !u) return '';
  let raw = u.trim();
  if (raw.startsWith('/api/luma/img/plex') || raw.startsWith('/api/img/plex')) {
    try { raw = new URL(raw, 'http://x').searchParams.get('url') || ''; } catch { return ''; }
  }
  if (isStaticPlexImg(raw)) {
    return `/api/luma/img/plex?url=${encodeURIComponent(raw)}${w ? `&w=${w}` : ''}`;
  }
  const p = plexPath(raw);
  if (PLEX_IMG.test(p) || PLEX_PERSON_IMG.test(p)) {
    return `/api/luma/img/plex?url=${encodeURIComponent(p)}${w ? `&w=${w}` : ''}`;
  }
  return '';
}
function imageOf(m, type) {
  const want = String(type || '').toLowerCase();
  for (const im of asArray(m && m.Image)) {
    if (!im || String(im.type || '').toLowerCase() !== want) continue;
    const p = plexPath(im.url || im.path || '');
    if (PLEX_IMG.test(p)) return p;
  }
  return '';
}
function logoOf(m) {
  const direct = plexPath(m && m.clearLogo);
  if (PLEX_IMG.test(direct) && /clearLogo/.test(direct)) return direct;
  return imageOf(m, 'clearLogo');
}
function thumbOf(m) {
  const direct = plexPath(m && m.thumb);
  if (PLEX_IMG.test(direct)) return direct;
  return imageOf(m, 'coverPoster') || imageOf(m, 'thumb');
}
function artOf(m) {
  const direct = plexPath(m && m.art);
  if (PLEX_IMG.test(direct)) return direct;
  return imageOf(m, 'background') || imageOf(m, 'art');
}
const parseSort = (s) => {
  const t = String(s || '').trim().toLowerCase();
  if (!t || t === 'title') return 'title';
  if (t === 'added' || t === 'added_date' || t === 'added_at') return 'added';
  if (t === 'released' || t === 'release_date' || t === 'originallyavailableat') return 'released';
  if (t === 'rating') return 'rating';
  if (t === 'year') return 'year';
  return '';
};
const parseDir = (s, sort) => {
  const t = String(s || '').trim().toLowerCase();
  if (t === 'asc' || t === 'desc') return t;
  return sort === 'title' ? 'asc' : 'desc';
};
const parseLetter = (s) => {
  const t = String(s || '').trim();
  if (t === '#') return '#';
  return t.length === 1 && /[A-Za-z]/.test(t) ? t.toUpperCase() : '';
};
const letterOf = (titleSort, title) => {
  const t = String(titleSort || title || '').trim();
  const c = (t.charAt(0) || '').toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
};
const keyCmp = (a, b) => {
  if (a === b) return 0;
  if (a === '#') return -1;
  if (b === '#') return 1;
  return a < b ? -1 : 1;
};
const cmpStr = (a, b) => String(a || '').localeCompare(String(b || ''), 'en', { sensitivity: 'base', numeric: true });
function sortItems(items, sort, dir) {
  const list = items.slice();
  const sign = dir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    let c = 0;
    if (sort === 'title') c = cmpStr(a.titleSort || a.title, b.titleSort || b.title);
    else if (sort === 'added') c = (a.addedAt || 0) - (b.addedAt || 0);
    else if (sort === 'released') c = cmpStr(a.originallyAvailableAt, b.originallyAvailableAt) || (a.year || 0) - (b.year || 0);
    else if (sort === 'year') c = (a.year || 0) - (b.year || 0);
    else if (sort === 'rating') c = (a.rating || 0) - (b.rating || 0);
    if (c === 0) c = cmpStr(a.titleSort || a.title, b.titleSort || b.title) || (Number(a.rk) - Number(b.rk));
    return c * (sort === 'title' ? (dir === 'desc' ? -1 : 1) : sign);
  });
  return list;
}
// Civil date in America/New_York (YYYY-MM-DD). Used to cap Recently Released at today.
function todayISO(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function validReleaseDate(v, today) {
  const d = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today;
}
const HEX6 = /^[0-9a-f]{6}$/i;
function ultrablurOf(m) {
  const ub = asArray(m && m.UltraBlurColors)[0];
  if (!ub || typeof ub !== 'object') return null;
  const out = {};
  for (const k of ['topLeft', 'topRight', 'bottomRight', 'bottomLeft']) {
    const raw = String(ub[k] || '').trim().replace(/^#/, '').toLowerCase();
    out[k] = HEX6.test(raw) ? `#${raw}` : null;
  }
  return (out.topLeft && out.topRight && out.bottomRight && out.bottomLeft) ? out : null;
}

function itemCard(it, kindHint) {
  if (!it || !RK.test(String(it.rk))) return null;
  const typ = it.type;
  let kind = kindHint;
  if (typ === 'show' || typ === 'tv' || typ === 2 || typ === '2') kind = 'show';
  else if (typ === 'movie' || typ === 1 || typ === '1') kind = 'movie';
  if (kind !== 'movie' && kind !== 'show') return null;
  const year = it.year != null && /^\d{4}$/.test(String(it.year)) ? String(it.year) : '';
  return {
    kind, rk: String(it.rk), title: str(it.title, 200), sub: year,
    poster: imgUrl(it.thumb, 342), art: imgUrl(it.art, 780), logo: imgUrl(it.logo, 500),
    ...(it.ultrablur ? { ultrablur: it.ultrablur } : {}),
    ...(it.cr ? { rating: it.cr } : {}),
    ...(Array.isArray(it.genres) && it.genres.length ? { genres: it.genres.slice(0, 2) } : {}),
  };
}
function rtFromSummary(m) {
  const toPct = (v) => (v == null ? null : (v <= 10 ? Math.round(v * 10) : Math.round(v)));
  const rImg = String((m && m.ratingImage) || '');
  const aImg = String((m && m.audienceRatingImage) || '');
  if (rImg.includes('rottentomatoes') && num(m.rating) != null) return toPct(num(m.rating));
  if (aImg.includes('rottentomatoes') && num(m.audienceRating) != null) return toPct(num(m.audienceRating));
  return null;
}
function rtScoreOf(meta) {
  const r = ratingsOf(meta);
  if (r.rtc && r.rtc.score != null) return Number(r.rtc.score);
  if (r.rta && r.rta.score != null) return Number(r.rta.score);
  return rtFromSummary(meta);
}
function compactMeta(m) {
  if (!m || !RK.test(String(m.ratingKey))) return null;
  const typ = m.type;
  if (typ === 'episode' || typ === 'season') return null;
  const genres = asArray(m.Genre).map((g) => str(g && (g.tag || g), 40)).filter(Boolean);
  return {
    rk: String(m.ratingKey),
    title: str(m.title, 200),
    titleSort: str(m.titleSort || m.title, 200),
    year: num(m.year),
    addedAt: num(m.addedAt) || 0,
    originallyAvailableAt: str(m.originallyAvailableAt, 10),
    rating: num(m.audienceRating) || num(m.rating) || 0,
    rt: rtFromSummary(m),
    type: typ === 'show' ? 'show' : 'movie',
    thumb: thumbOf(m),
    art: artOf(m),
    logo: logoOf(m),
    ultrablur: ultrablurOf(m),
    genres,
    // v2.9.246 (Movie Wheel): watched, the content rating, and the top actors
    watched: (num(m.viewCount) || 0) > 0,
    cr: str(m.contentRating, 12),
    cast: asArray(m.Role).slice(0, 3).map((r) => str(r && r.tag, 60)).filter(Boolean),
  };
}
function guidId(meta, prefix) {
  for (const g of asArray(meta && meta.Guid)) {
    const id = String((g && g.id) || '');
    if (id.startsWith(prefix)) {
      const n = id.slice(prefix.length);
      if (RK.test(n) || /^\d{1,12}$/.test(n)) return Number(n);
    }
  }
  return null;
}
// Movies details: the critic review snippets Plex holds for a title (includeReviews=1), each with its critic and publication. Plex only.
function reviewsOf(meta) {
  const seen = new Set();
  return asArray(meta && meta.Review).filter((r) => {
    if (!r || typeof r.text !== 'string' || !r.text.trim()) return false;
    const k = r.text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(k)) return false; // Plex can list the same snippet twice under different publications
    seen.add(k);
    return true;
  }).slice(0, 12).map((r) => ({
    critic: str(r.tag, 60), source: str(r.source, 60), text: str(r.text.trim(), 600),
    fresh: /fresh/.test(String(r.image || '')) ? true : (/rotten/.test(String(r.image || '')) ? false : null),
  }));
}
// The Movie Database rating, when Plex carries it.
function tmdbRatingOf(meta) {
  const r = asArray(meta && meta.Rating).find((x) => x && String(x.image || '').includes('themoviedb'));
  const v = r ? num(r.value) : null;
  return v == null ? null : Math.round(v * 10) / 10;
}

function ratingsOf(meta) {
  const out = {};
  for (const r of asArray(meta && meta.Rating)) {
    const img = String((r && r.image) || '');
    const v = num(r && r.value);
    if (v == null) continue;
    const score = v <= 10 && img.includes('rottentomatoes') ? Math.round(v * 10) : (v <= 10 ? Math.round(v * 10) / 10 : Math.round(v));
    if (img.includes('imdb')) out.imdb = { score: v <= 10 ? v : score };
    else if (img.includes('rottentomatoes') && (r.type === 'critic' || /rating\.(ripe|rotten)/.test(img))) {
      out.rtc = { score: score > 10 ? score : Math.round(v * 10), fresh: (score > 10 ? score : Math.round(v * 10)) >= 60 };
    } else if (img.includes('rottentomatoes') && (r.type === 'audience' || /rating\.(upright|spilled|popcorn)/.test(img))) {
      out.rta = { score: score > 10 ? score : Math.round(v * 10), upright: (score > 10 ? score : Math.round(v * 10)) >= 60 };
    }
  }
  return out;
}

// Movies: the picture and sound flags of one Plex item, read from its own Media and stream records (never Luma).
// 4K is Plex's videoResolution; Dolby Vision is the video stream's DOVIPresent (or its title); HDR is a PQ/HLG transfer or an HDR title;
// Atmos is an audio stream whose title says so. Every version Plex holds (a 4K Movies copy too) is folded in by the caller.
function qualityOf(m) {
  const q = { uhd: false, dv: false, hdr: false, atmos: false };
  for (const me of asArray(m && m.Media)) {
    if (/^4k$/i.test(String(me.videoResolution || ''))) q.uhd = true;
    for (const part of asArray(me.Part)) {
      for (const st of asArray(part.Stream)) {
        const d = `${st.displayTitle || ''} ${st.extendedDisplayTitle || ''}`;
        if (st.streamType === 1 || st.streamType === '1') {
          if (st.DOVIPresent === true || st.DOVIPresent === 1 || st.DOVIPresent === '1' || /dolby vision|\bdovi\b/i.test(d)) q.dv = true;
          if (/\bhdr/i.test(d) || /^(smpte2084|arib-std-b67)$/i.test(String(st.colorTrc || ''))) q.hdr = true;
        } else if ((st.streamType === 2 || st.streamType === '2') && /atmos/i.test(d)) q.atmos = true;
      }
    }
  }
  return q;
}
const mergeQuality = (list) => list.reduce((a, q) => ({ uhd: a.uhd || q.uhd, dv: a.dv || q.dv, hdr: a.hdr || q.hdr, atmos: a.atmos || q.atmos }), { uhd: false, dv: false, hdr: false, atmos: false });
// The first trailer among a title's Plex extras (includeExtras=1), as its rating key, or ''.
function plexTrailerOf(m) {
  const t = asArray(m && m.Extras && m.Extras.Metadata).find((e) => e && (e.subtype === 'trailer' || String(e.extraType) === '1') && RK.test(String(e.ratingKey)));
  return t ? String(t.ratingKey) : '';
}

// v2.9.218: the tablet's trailer player. A movie's Plex trailer (an extra, a "clip") is an H.264 / AAC mp4: either a file part on the Plex
// server or one of Plex's online extras (/services/iva/...), which Plex answers with a redirect to a public video CDN. The browser never
// sees the Plex token: the server asks Plex for the part with the token, follows a redirect to the CDN host without it, and streams the
// bytes back (Range supported so the tablet can seek).
const TRAILER_PART = /^\/(?:services\/iva\/assets\/\d{1,12}\/video\.mp4\?[\w=&.%-]{0,120}|library\/parts\/\d{1,12}\/\d{1,12}\/file\.(?:mp4|m4v))$/;
const TRAILER_CDN = (u) => u.protocol === 'https:' && !u.port && !u.username && !u.password && /(^|\.)(internetvideoarchive|cloudfront)\.net$/i.test(u.hostname);
const RANGE = /^bytes=\d{0,12}-\d{0,12}$/;
// The tablet-friendly version of a trailer: H.264 + AAC in mp4, the highest quality up to 720p (starts fast on a Fire tablet over Wi-Fi),
// else the smallest one there is. Returns the Plex part path, or ''.
function trailerPartOf(m) {
  if (!m || m.type !== 'clip' || !(m.subtype === 'trailer' || String(m.extraType) === '1')) return '';
  const opts = [];
  for (const me of asArray(m.Media)) {
    if (String(me.container) !== 'mp4' || String(me.videoCodec) !== 'h264' || !/^(aac|mp3)$/.test(String(me.audioCodec || 'aac'))) continue;
    const part = asArray(me.Part)[0];
    if (!part || !TRAILER_PART.test(String(part.key || ''))) continue;
    opts.push({ key: String(part.key), h: num(me.height) || 0, br: num(me.bitrate) || 0 });
  }
  const ok = opts.filter((o) => o.h && o.h <= 720).sort((a, b) => b.br - a.br);
  return (ok[0] || opts.sort((a, b) => a.br - b.br)[0] || {}).key || '';
}

function createPlexLib({
  url = '', token = '', cacheDir = '', log = console, fetchImpl = fetch, warm = false, today = '',
  staticOrigin = '', trailerCdn = TRAILER_CDN,
  hiddenLibs = () => [], // v2.9.258: names of movie libraries switched off in Settings
} = {}) {
  const root = String(url || process.env.PLEX_URL || '').trim().replace(/\/+$/, '');
  const tok = String(token || process.env.PLEX_TOKEN || '').trim();
  const configured = !!(root && tok);
  const dir = cacheDir || process.env.PLEX_CACHE_DIR || path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'plex-cache');
  const idxDir = path.join(dir, 'index');
  const imgDir = path.join(dir, 'img');
  const sections = { at: 0, list: null, inflight: null };
  const indexes = new Map(); // id -> { at, items, name, type, inflight }
  const inflightGet = new Map();
  const metaCache = new Map();
  let imgActive = 0;
  const imgWait = [];
  let stopped = false;
  let warmTimer = 0;
  const todayCap = /^\d{4}-\d{2}-\d{2}$/.test(String(today || '').slice(0, 10)) ? String(today).slice(0, 10) : '';
  const releaseToday = () => todayCap || todayISO();

  function ensureDirs() {
    try { fs.mkdirSync(idxDir, { recursive: true, mode: 0o700 }); } catch { /* ok */ }
    try { fs.mkdirSync(imgDir, { recursive: true, mode: 0o700 }); } catch { /* ok */ }
  }

  function plexUrl(p, qs = {}) {
    const u = new URL(p, root.endsWith('/') ? root : `${root}/`);
    for (const [k, v] of Object.entries(qs)) if (v != null && v !== '') u.searchParams.set(k, String(v));
    return u;
  }

  function staticFetchUrl(href) {
    if (!isStaticPlexImg(href)) return null;
    if (staticOrigin) {
      try { return new URL(new URL(href).pathname, staticOrigin.endsWith('/') ? staticOrigin : `${staticOrigin}/`); }
      catch { return null; }
    }
    return new URL(href);
  }

  function request(u, { timeout = 15000, headers = {}, method = 'GET', plexAuth = true } = {}) {
    const href = typeof u === 'string' ? u : u.href;
    const parsed = new URL(href);
    const lib = parsed.protocol === 'https:' ? https : http;
    const hdrs = {
      Accept: 'application/json',
      ...headers,
    };
    if (plexAuth) {
      hdrs['X-Plex-Token'] = tok;
      hdrs['X-Plex-Client-Identifier'] = 'smarthome';
      hdrs['X-Plex-Product'] = 'SmartHome';
      hdrs['X-Plex-Version'] = '2.9.57';
    }
    return new Promise((resolve, reject) => {
      const req = lib.request({
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: hdrs,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.setTimeout(timeout, () => { req.destroy(new Error('timeout')); });
      req.end();
    });
  }

  async function getJson(p, qs = {}, opts = {}) {
    if (!configured) return null;
    const u = plexUrl(p, qs);
    const key = u.pathname + u.search;
    if (inflightGet.has(key)) return inflightGet.get(key);
    const job = (async () => {
      try {
        const r = await request(u, opts);
        if (r.status < 200 || r.status >= 300) return null;
        const j = JSON.parse(r.body.toString());
        return j && typeof j === 'object' ? j : null;
      } catch {
        return null;
      }
    })();
    inflightGet.set(key, job);
    job.finally(() => { if (inflightGet.get(key) === job) inflightGet.delete(key); });
    return job;
  }

  function container(j) {
    return (j && (j.MediaContainer || j.media_container)) || j || {};
  }

  async function loadSections({ fresh = false } = {}) {
    if (!configured) return [];
    if (!fresh && sections.list && Date.now() - sections.at < INDEX_TTL) return sections.list;
    if (sections.inflight) return sections.inflight;
    sections.inflight = (async () => {
      const j = await getJson('/library/sections', {}, { timeout: 12000 });
      const dirs = asArray(container(j).Directory);
      const out = [];
      const seen = new Set();
      for (const d of dirs) {
        const type = d.type === 'show' ? 'show' : d.type === 'movie' ? 'movie' : '';
        const name = LIB_NAME(d.title);
        const id = String(d.key || d.uuid || '');
        if (!type || !name || !/^\d{1,6}$/.test(id)) continue;
        const k = name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ id, name, kind: type });
      }
      sections.list = out;
      sections.at = Date.now();
      return out;
    })().finally(() => { sections.inflight = null; });
    return sections.inflight;
  }

  function findLib(name, list) {
    const n = LIB_NAME(name);
    if (!n) return null;
    const low = n.toLowerCase();
    return (list || []).find((l) => l.name.toLowerCase() === low) || null;
  }

  function indexPath(id) { return path.join(idxDir, `section-${id}.json`); }

  function readDiskIndex(id) {
    try {
      const raw = fs.readFileSync(indexPath(id), 'utf8');
      const j = JSON.parse(raw);
      if (j && Array.isArray(j.items) && String(j.sectionId) === String(id) && j.v === IDX_V) return j;
    } catch { /* none */ }
    return null;
  }

  function writeDiskIndex(id, rec) {
    try {
      ensureDirs();
      const tmp = `${indexPath(id)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
      fs.renameSync(tmp, indexPath(id));
    } catch (e) {
      if (log && log.warn) log.warn(`plex index write failed: ${e.message}`);
    }
  }

  async function fetchSectionItems(id) {
    const items = [];
    let start = 0;
    for (;;) {
      const j = await getJson(`/library/sections/${id}/all`, {
        includeGuids: 0,
        includeCollections: 0,
        'X-Plex-Container-Start': start,
        'X-Plex-Container-Size': PAGE,
      }, {
        timeout: 30000,
        headers: { 'X-Plex-Container-Start': String(start), 'X-Plex-Container-Size': String(PAGE) },
      });
      const mc = container(j);
      const batch = asArray(mc.Metadata).map(compactMeta).filter(Boolean);
      items.push(...batch);
      const total = num(mc.totalSize) != null ? num(mc.totalSize) : (num(mc.size) != null ? start + num(mc.size) : items.length);
      start += asArray(mc.Metadata).length || batch.length;
      if (!batch.length || start >= total || start > 20000) break;
    }
    return items;
  }

  async function buildIndex(lib) {
    const items = await fetchSectionItems(lib.id);
    const rec = { v: IDX_V, sectionId: lib.id, name: lib.name, type: lib.kind, at: Date.now(), items };
    indexes.set(lib.id, { at: rec.at, items, name: lib.name, type: lib.kind, inflight: null });
    writeDiskIndex(lib.id, rec);
    return rec;
  }

  async function getIndex(lib, { fresh = false } = {}) {
    const cur = indexes.get(lib.id);
    if (!fresh && cur && cur.items && Date.now() - cur.at < INDEX_TTL) return cur;
    if (cur && cur.inflight) {
      if (!fresh && cur.items) return cur;
      return cur.inflight;
    }
    let disk = cur && cur.items ? null : readDiskIndex(lib.id);
    if (disk && !cur) {
      indexes.set(lib.id, { at: disk.at || 0, items: disk.items, name: lib.name, type: lib.kind, inflight: null });
    }
    const have = indexes.get(lib.id);
    const age = have && have.items ? Date.now() - have.at : Infinity;
    const run = () => {
      const job = buildIndex(lib).catch((e) => {
        if (log && log.warn) log.warn(`plex index ${lib.name}: ${e.message}`);
        return have || null;
      }).finally(() => {
        const rec = indexes.get(lib.id);
        if (rec && rec.inflight === job) rec.inflight = null;
      });
      const rec = indexes.get(lib.id) || { at: 0, items: null, name: lib.name, type: lib.kind };
      rec.inflight = job;
      indexes.set(lib.id, rec);
      return job;
    };
    if (!fresh && have && have.items && age < INDEX_TTL + INDEX_STALE) {
      run();
      return have;
    }
    if (!fresh && have && have.items) return have;
    return run();
  }

  async function libraries() {
    const list = await loadSections();
    return { libraries: list.map((l) => ({ name: l.name, kind: l.kind })) };
  }

  async function filtered(lib, { genre, sort, dir } = {}) {
    const idx = await getIndex(lib);
    if (!idx || !idx.items) return null;
    const so = parseSort(sort) || 'title';
    const direction = parseDir(dir, so);
    const g = GENRE_NAME(genre);
    let items = idx.items;
    if (g) {
      const low = g.toLowerCase();
      items = items.filter((it) => (it.genres || []).some((x) => String(x).toLowerCase() === low));
    }
    return { items: sortItems(items, so, direction), sort: so, dir: direction, genre: g || '', kind: idx.type || lib.kind };
  }

  async function browse({ name, offset = 0, limit = 48, genre, sort, dir } = {}) {
    const list = await loadSections();
    const lib = findLib(name, list);
    if (!lib) return null;
    offset = Math.max(0, Math.min(1000000, Number(offset) || 0));
    limit = Math.max(1, Math.min(5000, Number(limit) || 48));
    const so = parseSort(sort);
    if (!so) return null;
    const have = indexes.get(lib.id);
    const ready = have && have.items && Date.now() - have.at < INDEX_TTL + INDEX_STALE;
    if (!ready && offset === 0 && limit <= 100) {
      // first page can come straight from Plex while the full index builds
      getIndex(lib).catch(() => {});
      const plexSort = so === 'added' ? `addedAt:${parseDir(dir, so)}`
        : so === 'released' ? `originallyAvailableAt:${parseDir(dir, so)}`
          : so === 'year' ? `year:${parseDir(dir, so)}`
            : so === 'rating' ? `rating:${parseDir(dir, so)}`
              : `titleSort:${parseDir(dir, so)}`;
      const qs = { sort: plexSort };
      if (GENRE_NAME(genre)) qs.genre = GENRE_NAME(genre);
      qs['X-Plex-Container-Start'] = 0;
      qs['X-Plex-Container-Size'] = limit;
      const j = await getJson(`/library/sections/${lib.id}/all`, qs, {
        timeout: 15000,
        headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': String(limit) },
      });
      const mc = container(j);
      const items = asArray(mc.Metadata).map(compactMeta).filter(Boolean).map((it) => itemCard(it, lib.kind)).filter(Boolean);
      const total = num(mc.totalSize) != null ? num(mc.totalSize) : items.length;
      return {
        name: lib.name, items, total, offset: 0, limit, hasMore: items.length < total,
        hasBefore: false, articles: false, sort: so, dir: parseDir(dir, so), genre: GENRE_NAME(genre) || '',
      };
    }
    const pack = await filtered(lib, { genre, sort: so, dir });
    if (!pack) return null;
    const slice = pack.items.slice(offset, offset + limit);
    const items = slice.map((it) => itemCard(it, pack.kind)).filter(Boolean);
    const total = pack.items.length;
    return {
      name: lib.name, items, total, offset, limit,
      hasMore: offset + slice.length < total, hasBefore: offset > 0,
      articles: false, sort: pack.sort, dir: pack.dir, genre: pack.genre,
    };
  }

  async function letterPage({ name, letter, limit = 48, genre, sort, dir } = {}) {
    const list = await loadSections();
    const lib = findLib(name, list);
    const L = parseLetter(letter);
    const so = parseSort(sort);
    if (!lib || !L || so !== 'title') return null;
    limit = Math.max(1, Math.min(5000, Number(limit) || 48));
    const pack = await filtered(lib, { genre, sort: 'title', dir: parseDir(dir, 'title') });
    if (!pack) return null;
    let hit = pack.items.findIndex((it) => !keyCmp(letterOf(it.titleSort, it.title), L));
    if (hit < 0) hit = pack.items.findIndex((it) => keyCmp(letterOf(it.titleSort, it.title), L) > 0);
    if (hit < 0) hit = Math.max(0, pack.items.length - Math.min(limit, pack.items.length));
    const offset = hit;
    const slice = pack.items.slice(offset, offset + limit);
    const items = slice.map((it) => itemCard(it, pack.kind)).filter(Boolean);
    const total = pack.items.length;
    return {
      name: lib.name, items, total, offset, limit, letter: L,
      hasMore: offset + slice.length < total, hasBefore: offset > 0,
      articles: false, sort: 'title', dir: pack.dir, genre: pack.genre,
    };
  }

  async function genres({ library } = {}) {
    const list = await loadSections();
    const named = findLib(library, list);
    const libs = named ? [named] : list.filter((l) => l.kind === 'movie').slice(0, 8);
    const names = new Set();
    for (const lib of libs) {
      const idx = await getIndex(lib);
      if (idx && idx.items) {
        for (const it of idx.items) for (const g of it.genres || []) if (g) names.add(g);
        continue;
      }
      const j = await getJson(`/library/sections/${lib.id}/genre`, {}, { timeout: 10000 });
      for (const d of asArray(container(j).Directory)) {
        const n = GENRE_NAME(d.title || d.tag);
        if (n) names.add(n);
      }
    }
    const out = [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
    return { genres: out, libraries: (named ? [named] : list.filter((l) => l.kind === 'movie')).map((l) => l.name) };
  }

  async function releasedRail(list) {
    // Luma's /api/home "Recently Released" rail is Plex section "Recently Released"
    // with sort=addedAt:desc. Match that order, Plex-direct.
    const lib = (list || []).find((l) => l && /^recently released$/i.test(l.name))
      || (list || []).find((l) => l && /^movies$/i.test(l.name))
      || (list || []).find((l) => l && l.kind === 'movie');
    if (!lib) return [];
    const pack = await filtered(lib, { sort: 'added', dir: 'desc' });
    if (!pack) return [];
    return pack.items.slice(0, RAIL).map((it) => itemCard(it, pack.kind || 'movie')).filter(Boolean);
  }

  // Newly Released movies with addedAt (unix seconds) so notifications can seed
  // titles added in the last 48 hours. Same Plex section as the rail; never Luma.
  async function releasedMovies() {
    const list = await loadSections();
    const lib = (list || []).find((l) => l && /^recently released$/i.test(l.name))
      || (list || []).find((l) => l && /^movies$/i.test(l.name))
      || (list || []).find((l) => l && l.kind === 'movie');
    if (!lib) return [];
    const pack = await filtered(lib, { sort: 'added', dir: 'desc' });
    if (!pack) return [];
    return pack.items.slice(0, RAIL).map((it) => {
      const card = itemCard(it, pack.kind || 'movie');
      if (!card) return null;
      const addedAt = Number(it.addedAt) || 0;
      return addedAt ? { ...card, addedAt } : card;
    }).filter(Boolean);
  }

  async function search(q) {
    const query = str(q, 100);
    if (!query) return { results: [] };
    const list = await loadSections();
    const owned = [];
    const seen = new Set();
    for (const lib of list) {
      if (lib.kind !== 'movie' && lib.kind !== 'show') continue;
      const idx = await getIndex(lib);
      if (!idx || !idx.items) continue;
      for (const it of idx.items) {
        const id = `${it.type || lib.kind}|${it.rk}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const card = itemCard(it, idx.type || lib.kind);
        if (!card) continue;
        owned.push({ ...card, owned: true });
      }
    }
    return { results: rankTitles(query, owned).filter((x) => matchTier(query, x.title) < 4).slice(0, 48) };
  }

  async function home() {
    const list = await loadSections();
    const movieLibs = list.filter((l) => l && l.kind === 'movie');
    const movies = list.find((l) => /^movies$/i.test(l.name)) || movieLibs[0];
    const tv = list.find((l) => /^tv shows$/i.test(l.name)) || list.find((l) => l.kind === 'show');
    const rail = async (lib, sort) => {
      if (!lib) return [];
      const pack = await filtered(lib, { sort, dir: 'desc' });
      if (!pack) return [];
      return pack.items.slice(0, RAIL).map((it) => itemCard(it, pack.kind)).filter(Boolean);
    };
    const [released, recent, shows] = await Promise.all([
      releasedRail(list),
      rail(movies, 'added'),
      rail(tv, 'added'),
    ]);
    return { released, movies: recent, shows };
  }

  // v2.9.246 (Christmas wheel): when the owner last watched a title and how often (Plex's own view state; cached with the metadata)
  async function viewState(rk) {
    const m = await metadata(rk).catch(() => null);
    if (!m) return null;
    return { viewCount: Number(m.viewCount) || 0, lastViewedAt: Number(m.lastViewedAt) || 0 };
  }
  // v2.9.246 (Movie Wheel): a movie library's whole index (title, year, genres, watched, content rating, top actors), its actors (name,
  // Plex tag key, photo; cached an hour), and the rating keys of the library's movies with one actor.
  async function wheelPool(name) {
    const lib = findLib(name, await loadSections());
    if (!lib || lib.kind !== 'movie') return null;
    const idx = await getIndex(lib);
    return idx && idx.items ? { name: lib.name, items: idx.items } : null;
  }
  const actorLists = new Map(); // section id -> { at, list }
  async function wheelActors(name) {
    const lib = findLib(name, await loadSections());
    if (!lib || lib.kind !== 'movie') return [];
    const c = actorLists.get(lib.id);
    if (c && Date.now() - c.at < 3600e3) return c.list;
    const j = await getJson(`/library/sections/${lib.id}/actor`, {}, { timeout: 20000 });
    const list = asArray(container(j).Directory).filter((d) => d && /^\d{1,12}$/.test(String(d.key))).map((d) => ({
      key: String(d.key), name: str(d.title, 80), photo: photoUrl(String(d.thumb || ''), 150),
    }));
    actorLists.set(lib.id, { at: Date.now(), list });
    return list;
  }
  async function wheelActorMovies(name, key) {
    const lib = findLib(name, await loadSections());
    if (!lib || lib.kind !== 'movie' || !/^\d{1,12}$/.test(String(key))) return [];
    const j = await getJson(`/library/sections/${lib.id}/all`, { actor: key, 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 500 }, { timeout: 15000 });
    return asArray(container(j).Metadata).map((m) => String(m.ratingKey)).filter((rk) => RK.test(rk));
  }

  // v2.9.268: Rotten Tomatoes scores for Movie Night (critics preferred, else audience), cached on disk for 7 days.
  // Libraries configured with TMDB/IMDb on /all still hold full RT scores in /library/metadata/<rk1,rk2,...>.
  const RT_TTL = 7 * 86400e3;
  const RT_BATCH = 60;
  const rtFile = path.join(cacheDir, 'rt-scores.json');
  let rtStore = null; // Map<rk, { s: number|null, t: number }>
  let rtSaveTimer = null;
  const rtInflight = new Map(); // rk -> Promise<number|null>
  const rtWarming = new Set(); // section id

  function loadRtStore() {
    if (rtStore) return rtStore;
    rtStore = new Map();
    try {
      const j = JSON.parse(fs.readFileSync(rtFile, 'utf8'));
      const sc = j && j.scores && typeof j.scores === 'object' ? j.scores : null;
      if (sc) {
        const now = Date.now();
        for (const [k, v] of Object.entries(sc)) {
          if (RK.test(k) && v && typeof v === 'object' && now - (Number(v.t) || 0) < RT_TTL) {
            rtStore.set(k, { s: typeof v.s === 'number' && Number.isFinite(v.s) ? v.s : null, t: Number(v.t) || now });
          }
        }
      }
    } catch { /* cold start */ }
    return rtStore;
  }

  function flushRtStore() {
    if (!rtStore || stopped) return;
    try {
      ensureDirs();
      const scores = {};
      for (const [k, v] of rtStore) scores[k] = v;
      const tmp = `${rtFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, scores }), { mode: 0o600 });
      fs.renameSync(tmp, rtFile);
    } catch { /* best effort */ }
  }

  function scheduleRtSave() {
    if (rtSaveTimer || stopped) return;
    rtSaveTimer = setTimeout(() => { rtSaveTimer = null; flushRtStore(); }, 1200);
    if (rtSaveTimer.unref) rtSaveTimer.unref();
  }

  function peekRtScore(rk) {
    const k = String(rk || '');
    if (!RK.test(k)) return undefined;
    const rec = loadRtStore().get(k);
    if (!rec || Date.now() - rec.t >= RT_TTL) return undefined;
    return rec.s;
  }

  async function wheelRtScores(rks, { concurrency = 3 } = {}) {
    const map = loadRtStore();
    const out = new Map();
    const wait = [];
    const miss = [];
    const seen = new Set();
    const now = Date.now();
    for (const raw of rks || []) {
      const k = String(raw || '');
      if (!RK.test(k) || seen.has(k)) continue;
      seen.add(k);
      const rec = map.get(k);
      if (rec && now - rec.t < RT_TTL) { out.set(k, rec.s); continue; }
      const inf = rtInflight.get(k);
      if (inf) { wait.push(inf.then((s) => out.set(k, s))); continue; }
      miss.push(k);
    }
    if (miss.length && configured && !stopped) {
      const chunks = [];
      for (let i = 0; i < miss.length; i += RT_BATCH) chunks.push(miss.slice(i, i + RT_BATCH));
      const fetchChunk = async (chunk) => {
        const j = await getJson(`/library/metadata/${chunk.join(',')}`, { includePopularLeaves: 0, includeOnDeck: 0 }, { timeout: 20000 }).catch(() => null);
        const found = new Map();
        for (const m of asArray(container(j).Metadata)) {
          if (m && RK.test(String(m.ratingKey))) found.set(String(m.ratingKey), rtScoreOf(m));
        }
        const at = Date.now();
        for (const k of chunk) {
          const s = found.has(k) ? found.get(k) : null;
          if (j) map.set(k, { s, t: at });
          out.set(k, s);
        }
        if (j) scheduleRtSave();
      };
      const resolvers = new Map();
      for (const k of miss) {
        let done;
        const p = new Promise((r) => { done = r; });
        rtInflight.set(k, p);
        resolvers.set(k, done);
      }
      let idx = 0;
      const worker = async () => {
        while (idx < chunks.length && !stopped) {
          const chunk = chunks[idx++];
          try {
            await fetchChunk(chunk);
          } finally {
            for (const k of chunk) {
              const r = resolvers.get(k);
              if (r) r(out.has(k) ? out.get(k) : null);
              rtInflight.delete(k);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
      for (const k of miss) {
        if (rtInflight.has(k)) { const r = resolvers.get(k); if (r) r(null); rtInflight.delete(k); }
      }
    }
    if (wait.length) await Promise.all(wait);
    return out;
  }

  function warmWheelRt(name) {
    if (!configured || stopped) return;
    loadSections().then((list) => {
      const lib = findLib(name, list);
      if (!lib || lib.kind !== 'movie' || rtWarming.has(lib.id) || stopped) return;
      rtWarming.add(lib.id);
      getIndex(lib).then((idx) => {
        if (!idx || !idx.items || stopped) return;
        const need = idx.items.filter((it) => it.rt == null && peekRtScore(it.rk) === undefined).map((it) => it.rk);
        if (!need.length) return;
        return wheelRtScores(need, { concurrency: 2 });
      }).catch(() => {}).finally(() => { rtWarming.delete(lib.id); });
    }).catch(() => {});
  }

  async function metadata(rk) {
    if (!RK.test(String(rk))) return null;
    const c = metaCache.get(String(rk));
    if (c && Date.now() - c.at < 30 * 60e3) return c.v;
    const j = await getJson(`/library/metadata/${rk}`, { includePopularLeaves: 0, includeOnDeck: 0, includeExtras: 1, includeReviews: 1 }, { timeout: 12000 });
    const m = asArray(container(j).Metadata)[0];
    if (!m) return null;
    const rec = { at: Date.now(), v: m };
    metaCache.set(String(rk), rec);
    if (metaCache.size > 400) metaCache.delete(metaCache.keys().next().value);
    return m;
  }

  // v2.9.274: a title matched to something else in Plex is read again
  const forget = (rk) => metaCache.delete(String(rk));

  function otherVersions(m) {
    const title = str(m.title, 200);
    const year = num(m.year);
    const out = [];
    const seen = new Set([String(m.ratingKey)]);
    if (m.librarySectionTitle && RK.test(String(m.ratingKey))) {
      out.push({ name: str(m.librarySectionTitle, 60), rk: String(m.ratingKey) });
    }
    for (const rec of indexes.values()) {
      if (!rec.items || rec.type === 'show') continue;
      const hit = rec.items.find((it) => it.title === title && (year == null || it.year === year));
      if (hit && !seen.has(hit.rk)) {
        seen.add(hit.rk);
        out.push({ name: rec.name, rk: hit.rk });
      }
    }
    return out.length ? out : [{ name: str(m.librarySectionTitle, 60) || 'Library', rk: String(m.ratingKey) }];
  }

  function castOf(m) {
    const roles = asArray(m.Role).slice(0, 16).map((r) => ({
      name: str(r.tag || r.displayName, 80),
      role: str(r.role, 80),
      photo: photoUrl(r.thumb, 150),
    })).filter((r) => r.name);
    const dirs = asArray(m.Director).slice(0, 4).map((d) => ({ name: str(d.tag, 80), job: 'Director', photo: photoUrl(d.thumb, 150) })).filter((d) => d.name);
    return { people: [...dirs, ...roles] };
  }

  async function movie(rk) {
    const m = await metadata(rk);
    if (!m || !m.title) return null;
    const mins = num(m.duration) ? Math.round(m.duration / 60000) : null;
    const genres = asArray(m.Genre).map((g) => str(g.tag, 30)).filter(Boolean).slice(0, 3);
    const versions = otherVersions(m);
    const others = await Promise.all(versions.filter((v) => v.rk !== String(m.ratingKey)).map((v) => metadata(v.rk).catch(() => null)));
    const quality = mergeQuality([m, ...others.filter(Boolean)].map(qualityOf));
    return {
      kind: 'movie', rk: String(rk), tmdb: guidId(m, 'tmdb://'), title: str(m.title, 200), year: num(m.year),
      runtime: mins, rating: str(m.contentRating, 12), genres,
      summary: str(m.summary, 1200), tagline: str(m.tagline, 200),
      backdrop: imgUrl(artOf(m), 1280), poster: imgUrl(thumbOf(m), 342), logo: imgUrl(logoOf(m), 500),
      ultrablur: ultrablurOf(m),
      ratings: ratingsOf(m), tmdbRating: tmdbRatingOf(m), reviews: reviewsOf(m), trailer: '',
      cast: castOf(m).people,
      libraries: versions, inLibrary: true,
      quality, plexTrailer: plexTrailerOf(m),
    };
  }

  // Movies: the landing page. The hero is the newest Recently Released title with a backdrop; Continue Watching is
  // the server owner's own On Deck (/library/onDeck with the server token, so never a shared user's progress), movies only; New
  // Releases and Recently Added are the same Plex rails Video Home uses. All from Plex.
  async function onDeckMovies(n = 12) {
    if (!configured) return [];
    const j = await getJson('/library/onDeck', {}, { timeout: 12000, headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '60' } });
    return asArray(container(j).Metadata)
      .filter((m) => m && m.type === 'movie' && RK.test(String(m.ratingKey)) && num(m.duration) > 0)
      .slice(0, n)
      .map((m) => ({
        kind: 'movie', rk: String(m.ratingKey), title: str(m.title, 200), sub: num(m.year) ? String(m.year) : '',
        art: imgUrl(artOf(m), 780), logo: imgUrl(logoOf(m), 500), poster: imgUrl(thumbOf(m), 342),
        ...(ultrablurOf(m) ? { ultrablur: ultrablurOf(m) } : {}),
        progress: Math.max(0, Math.min(1, (num(m.viewOffset) || 0) / num(m.duration))),
      }));
  }
  // Every movie library merged into one list (a title in two libraries, such as the 4K copy, shows once), for Movies search and Browse All.
  const isHidden = () => { let h; try { h = hiddenLibs(); } catch { h = []; } const set = new Set((Array.isArray(h) ? h : []).map((n) => String(n).toLowerCase())); return (l) => set.has(String(l.name).toLowerCase()); };
  async function movieItems() {
    const list = await loadSections();
    const hid = isHidden();
    const libs = list.filter((l) => l && l.kind === 'movie' && !hid(l)).sort((x, y) => (/^movies$/i.test(y.name) ? 1 : 0) - (/^movies$/i.test(x.name) ? 1 : 0));
    const seen = new Set();
    const out = [];
    for (const lib of libs) {
      const idx = await getIndex(lib);
      if (!idx || !idx.items) continue;
      for (const it of idx.items) {
        if (!it || it.type === 'show') continue;
        const key = `${String(it.title).toLowerCase()}|${it.year || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(it);
      }
    }
    return out;
  }
  // v2.9.255: Browse can be one Plex movie library (library) and/or one genre (genre, across every movie library unless a library is named).
  async function moviesBrowse({ sort, dir, offset = 0, limit = 40, library, genre } = {}) {
    const so = parseSort(sort) || 'title';
    const direction = parseDir(dir, so);
    let pool;
    if (library) {
      const lib = findLib(library, await loadSections());
      if (!lib || lib.kind !== 'movie' || isHidden()(lib)) return null;
      const idx = await getIndex(lib);
      pool = ((idx && idx.items) || []).filter((it) => it && it.type !== 'show');
    } else pool = await movieItems();
    const g = GENRE_NAME(genre);
    if (g) { const low = g.toLowerCase(); pool = pool.filter((it) => (it.genres || []).some((x) => String(x).toLowerCase() === low)); }
    const all = sortItems(pool, so, direction);
    offset = Math.max(0, Math.min(1000000, Number(offset) || 0));
    limit = Math.max(1, Math.min(200, Number(limit) || 40));
    const items = all.slice(offset, offset + limit).map((it) => itemCard(it, 'movie')).filter(Boolean);
    return { items, total: all.length, offset, limit, hasMore: offset + items.length < all.length, sort: so, dir: direction, library: library ? String(library) : '', genre: g || '' };
  }
  // The Movies picker: every Plex movie library and every genre, each with how many movies it holds (genres counted once per title).
  async function moviesFacets() {
    const hid = isHidden();
    const list = (await loadSections()).filter((l) => l && l.kind === 'movie' && !hid(l));
    const libraries = [];
    for (const lib of list) {
      const idx = await getIndex(lib);
      libraries.push({ name: lib.name, count: ((idx && idx.items) || []).filter((it) => it && it.type !== 'show').length });
    }
    const all = await movieItems();
    const counts = new Map();
    for (const it of all) for (const g of new Set(it.genres || [])) if (g) counts.set(g, (counts.get(g) || 0) + 1);
    const genres = [...counts].map(([name, count]) => ({ name, count })).sort((x, y) => x.name.localeCompare(y.name, 'en', { sensitivity: 'base' }));
    return { libraries, genres, total: all.length };
  }
  async function moviesSearch(q) {
    const query = str(q, 100);
    if (!query) return { results: [] };
    const cards = (await movieItems()).map((it) => itemCard(it, 'movie')).filter(Boolean);
    return { results: rankTitles(query, cards).filter((x) => matchTier(query, x.title) < 4).slice(0, 60) };
  }
  // v2.9.223: On Deck with episodes too (the Media hub and TV Shows). An episode card is the show's art and title with the episode's
  // code, its own title and how far in it is; tapping opens the show, Play resumes that episode.
  let deckCache = { at: 0, v: null };
  async function onDeck(n = 20) {
    if (!configured) return [];
    if (deckCache.v && Date.now() - deckCache.at < 20e3) return deckCache.v.slice(0, n);
    const j = await getJson('/library/onDeck', {}, { timeout: 12000, headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '60' } });
    const out = [];
    for (const m of asArray(container(j).Metadata)) {
      if (!m || !RK.test(String(m.ratingKey))) continue;
      const progress = num(m.duration) > 0 ? Math.max(0, Math.min(1, (num(m.viewOffset) || 0) / num(m.duration))) : 0;
      if (m.type === 'movie' && num(m.duration) > 0) {
        out.push({
          kind: 'movie', rk: String(m.ratingKey), title: str(m.title, 200), sub: num(m.year) ? String(m.year) : '',
          art: imgUrl(artOf(m), 780), logo: imgUrl(logoOf(m), 500), poster: imgUrl(thumbOf(m), 342), progress,
          ...(ultrablurOf(m) ? { ultrablur: ultrablurOf(m) } : {}),
          ...(m.contentRating ? { rating: str(m.contentRating, 12) } : {}),
        });
      } else if (m.type === 'episode' && RK.test(String(m.grandparentRatingKey))) {
        const code = num(m.parentIndex) != null && num(m.index) != null ? `S${num(m.parentIndex)} · E${num(m.index)}` : '';
        out.push({
          kind: 'episode', rk: String(m.ratingKey), show: String(m.grandparentRatingKey), title: str(m.grandparentTitle, 200), code, epTitle: str(m.title, 160),
          sub: [code, str(m.title, 160)].filter(Boolean).join(' · '),
          art: imgUrl(plexPath(m.grandparentArt) || artOf(m), 780), still: imgUrl(plexPath(m.thumb), 480), poster: imgUrl(plexPath(m.grandparentThumb), 342), progress,
          ...(ultrablurOf(m) ? { ultrablur: ultrablurOf(m) } : {}),
        });
      }
    }
    deckCache = { at: Date.now(), v: out };
    return out.slice(0, n);
  }
  // Every TV library merged (a show in two libraries shows once), for TV Shows Browse All and search.
  async function showItems() {
    const list = await loadSections();
    const libs = list.filter((l) => l && l.kind === 'show').sort((x, y) => (/^tv shows$/i.test(y.name) ? 1 : 0) - (/^tv shows$/i.test(x.name) ? 1 : 0));
    const seen = new Set();
    const out = [];
    for (const lib of libs) {
      const idx = await getIndex(lib);
      if (!idx || !idx.items) continue;
      for (const it of idx.items) {
        if (!it || (it.type && it.type !== 'show' && it.type !== 2 && it.type !== '2')) continue;
        const key = `${String(it.title).toLowerCase()}|${it.year || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(it);
      }
    }
    return out;
  }
  async function tvBrowse({ sort, dir, offset = 0, limit = 40 } = {}) {
    const so = parseSort(sort) || 'title';
    const direction = parseDir(dir, so);
    const all = sortItems(await showItems(), so, direction);
    offset = Math.max(0, Math.min(1000000, Number(offset) || 0));
    limit = Math.max(1, Math.min(200, Number(limit) || 40));
    const items = all.slice(offset, offset + limit).map((it) => itemCard(it, 'show')).filter(Boolean);
    return { items, total: all.length, offset, limit, hasMore: offset + items.length < all.length, sort: so, dir: direction };
  }
  async function tvSearch(q) {
    const query = str(q, 100);
    if (!query) return { results: [] };
    const cards = (await showItems()).map((it) => itemCard(it, 'show')).filter(Boolean);
    return { results: rankTitles(query, cards).filter((x) => matchTier(query, x.title) < 4).slice(0, 60) };
  }
  // TV Shows landing: the newest show as the hero, then Continue Watching (episodes from On Deck) and Recently Added.
  async function tvHome() {
    const [h, deck] = await Promise.all([home(), onDeck(30).catch(() => [])]);
    const shows = h.shows || [];
    const first = shows.find((x) => x && x.art) || null;
    const hero = first ? await show(first.rk).catch(() => null) : null;
    return { hero, continue: deck.filter((x) => x.kind === 'episode').slice(0, 12), recent: shows };
  }
  // The Media hub: Continue Watching (movies and episodes, as Plex orders them) and what was added lately.
  async function hub() {
    const [h, deck] = await Promise.all([home(), onDeck(14).catch(() => [])]);
    return { continue: deck, movies: (h.movies || []).slice(0, 12), shows: (h.shows || []).slice(0, 12), released: (h.released || []).slice(0, 12) };
  }
  async function moviesHome() {
    const [h, cont] = await Promise.all([home(), onDeckMovies().catch(() => [])]);
    const first = (h.released || []).find((x) => x && x.art) || null;
    const hero = first ? await movie(first.rk).catch(() => null) : null;
    return { hero, continue: cont, released: h.released || [], recent: h.movies || [] };
  }

  // Now Playing: the owner's movie session on the Plex server (/status/sessions), whatever client plays it. Other accounts'
  // sessions and every other kind of item are ignored; the owner's episodes come back apart, in `episodes`. The player maps to a room by its name; with no match the
  // player's own name is shown. Images are the same Plex art paths the library uses (served by image()).
  const NOW_USER = String(process.env.PLEX_NOW_USER || 'tbosley02').trim().toLowerCase();
  const NOW_ROOMS = (() => {
    const base = [{ re: /shield/i, room: 'Family Room' }];
    try {
      const j = JSON.parse(process.env.PLEX_PLAYER_ROOMS || 'null');
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const extra = Object.entries(j).filter(([k, v]) => k && typeof v === 'string' && v.trim()).map(([k, v]) => ({ re: new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), room: v.trim().slice(0, 40) }));
        return [...extra, ...base];
      }
    } catch { /* keep the default */ }
    return base;
  })();
  const NOW_STATES = new Set(['playing', 'paused', 'buffering']);
  let nowCache = { at: 0, v: null };
  const roomOfPlayer = (pl) => {
    const name = `${str(pl && pl.title, 60)} ${str(pl && pl.device, 60)}`;
    const hit = NOW_ROOMS.find((r) => r.re.test(name));
    return hit ? hit.room : (str(pl && pl.title, 40) || str(pl && pl.device, 40) || 'TV');
  };
  const CLIENT_ID = /^[A-Za-z0-9._-]{1,80}$/;
  const tvIdOf = (pl) => { const m = str(pl && pl.machineIdentifier, 80); return CLIENT_ID.test(m) ? `plex:${m}` : ''; };
  const NOW_OK = (m) => m && RK.test(String(m.ratingKey))
    && String((m.User && (m.User.title || m.User.username)) || '').trim().toLowerCase() === NOW_USER
    && m.Player && NOW_STATES.has(String(m.Player.state || '').toLowerCase());
  const stateOf = (m) => (String(m.Player.state).toLowerCase() === 'paused' ? 'paused' : 'playing');
  // v2.9.178: an owner's episode: the show, season and episode numbers, the episode's own title, and the show's poster (the season's when
  // the show has none). `now` stays movies only (the full-screen movie screen), so an episode never takes that screen over.
  function episodeOf(m) {
    const dur = num(m.duration) || 0;
    return {
      rk: String(m.ratingKey), show: str(m.grandparentTitle, 120), season: num(m.parentIndex), episode: num(m.index), title: str(m.title, 160),
      state: stateOf(m), pos: Math.max(0, Math.round((num(m.viewOffset) || 0) / 1000)), dur: Math.round(dur / 1000),
      room: roomOfPlayer(m.Player), tv: tvIdOf(m.Player), app: str(m.Player && m.Player.product, 40),
      art: imgUrl(m.grandparentThumb, 342) || imgUrl(m.parentThumb, 342) || imgUrl(m.thumb, 342),
    };
  }
  async function nowPlaying() {
    if (!configured) return { ok: true, now: null };
    if (Date.now() - nowCache.at < 2000 && nowCache.v) return nowCache.v;
    const j = await getJson('/status/sessions', {}, { timeout: 5000 });
    if (!j) return { ok: false, now: null };
    const all = asArray(container(j).Metadata);
    const mine = all.filter((m) => m && m.type === 'movie' && NOW_OK(m));
    const pick = mine.find((m) => String(m.Player.state).toLowerCase() !== 'paused') || mine[0];
    const eps = all.filter((m) => m && m.type === 'episode' && NOW_OK(m))
      .sort((a, b) => (stateOf(a) === 'playing' ? 0 : 1) - (stateOf(b) === 'playing' ? 0 : 1)).slice(0, 6).map(episodeOf);
    let now = null;
    if (pick) {
      const rk = String(pick.ratingKey);
      let det = null;
      try { det = await movie(rk); } catch { det = null; }
      const dur = num(pick.duration) || 0;
      now = {
        rk, title: str(pick.title, 200), year: num(pick.year), runtime: dur ? Math.round(dur / 60000) : null,
        state: stateOf(pick),
        pos: Math.max(0, Math.round((num(pick.viewOffset) || 0) / 1000)), dur: Math.round(dur / 1000),
        room: roomOfPlayer(pick.Player), tv: tvIdOf(pick.Player), app: str(pick.Player && pick.Player.product, 40),
        backdrop: (det && det.backdrop) || imgUrl(artOf(pick), 1280), logo: (det && det.logo) || imgUrl(logoOf(pick), 500),
        poster: (det && det.poster) || imgUrl(thumbOf(pick), 342),
      };
    }
    const out = eps.length ? { ok: true, now, episodes: eps } : { ok: true, now };
    nowCache = { at: Date.now(), v: out };
    return out;
  }

  // Every TV the owner has played on: the clients in the owner's current sessions and in the owner's watch history. Phones, tablets
  // and browsers are left out. A session shows state 'playing' or 'paused'. The history part is cached; the sessions part is live.
  const NOT_TV = /^(ios|chrome|safari|firefox|edge|windows|macos|macosx|osx|linux|plex web|plexamp|xbox)$/i;
  const TV_TTL = 10 * 60 * 1000;
  let tvPast = { at: 0, v: null };
  async function pastTvs() {
    if (tvPast.v && Date.now() - tvPast.at < tvPast.ttl) return tvPast.v;
    const [acc, dev] = await Promise.all([getJson('/accounts', {}, { timeout: 6000 }), getJson('/devices', {}, { timeout: 6000 })]);
    const me = asArray(container(acc).Account).find((a) => a && String(a.name || '').trim().toLowerCase() === NOW_USER);
    const byId = new Map(asArray(container(dev).Device).filter((d) => d && d.id != null).map((d) => [String(d.id), d]));
    const out = new Map();
    let ok = !!(me && byId.size);
    if (me) {
      const h = await getJson('/status/sessions/history/all', { sort: 'viewedAt:desc', accountID: String(me.id) }, { timeout: 10000, headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '1000' } });
      if (!h) ok = false;
      for (const x of asArray(container(h).Metadata)) {
        const d = x && byId.get(String(x.deviceID));
        const id = d ? tvIdOf({ machineIdentifier: d.clientIdentifier }) : '';
        if (!id || out.has(id) || NOT_TV.test(str(d.platform, 40))) continue;
        out.set(id, { id, name: str(d.name, 60) || 'TV', last: num(x.viewedAt) || 0 });
      }
    }
    tvPast = { at: Date.now(), ttl: ok ? TV_TTL : 30000, v: out };
    return out;
  }
  // What a TV is showing, for its card: the title (an episode's is its show's), a second line (its code and own name), where it is, and a picture (token-free image URL). Movies and
  // episodes only.
  const playOf = (m) => {
    const t = String(m.type || '');
    if (t !== 'movie' && t !== 'episode') return null;
    const dur = num(m.duration) || 0;
    const out = { pos: Math.max(0, Math.round((num(m.viewOffset) || 0) / 1000)), dur: Math.round(dur / 1000), title: str(m.title, 120) };
    const rk = String(t === 'episode' ? m.grandparentRatingKey : m.ratingKey);
    if (RK.test(rk)) out.media = `${t === 'episode' ? 'show' : 'movie'}:${rk}`; // its page: an episode's is its show's
    if (t === 'episode') {
      const s = num(m.parentIndex);
      const e = num(m.index);
      const code = s != null && e != null ? `S${s} E${e}` : '';
      const show = str(m.grandparentTitle, 120);
      out.sub = [code, show && out.title].filter(Boolean).join(' \u00b7 ');
      if (show) out.title = show;
      out.art = imgUrl(m.thumb || m.grandparentArt || m.art, 600);
    } else {
      out.sub = [num(m.year), dur ? `${Math.round(dur / 60000)} min` : ''].filter(Boolean).join('  \u00b7  ');
      out.art = imgUrl(artOf(m) || m.thumb, 600);
    }
    return out;
  };
  async function tvs() {
    if (!configured) return [];
    const [past, j] = await Promise.all([pastTvs().catch(() => new Map()), getJson('/status/sessions', {}, { timeout: 5000 })]);
    const list = new Map([...past].map(([k, v]) => [k, { ...v, state: '' }]));
    for (const m of asArray(container(j).Metadata)) {
      const pl = m && m.Player;
      if (!pl || String((m.User && (m.User.title || m.User.username)) || '').trim().toLowerCase() !== NOW_USER) continue;
      const id = tvIdOf(pl);
      if (!id || NOT_TV.test(str(pl.platform, 40))) continue;
      const st = String(pl.state || '').toLowerCase();
      const state = st === 'paused' ? 'paused' : (st === 'playing' || st === 'buffering' ? 'playing' : '');
      const cur = list.get(id) || { id, last: Date.now() / 1000 };
      const keep = cur.state === 'playing';
      list.set(id, { ...cur, name: str(pl.title, 60) || str(pl.device, 60) || cur.name || 'TV', state: keep ? 'playing' : state || cur.state || '', play: keep ? cur.play : (state ? playOf(m) : cur.play) });
    }
    const rank = (t) => (t.state === 'playing' ? 0 : t.state === 'paused' ? 1 : 2);
    return [...list.values()].sort((a, b) => rank(a) - rank(b) || (b.last || 0) - (a.last || 0)).map((t) => ({ id: t.id, name: t.name, state: t.state || '', play: t.play || null }));
  }

  // A player command for one TV the owner plays on, sent through the Plex server (X-Plex-Target-Client-Identifier), so the token never goes
  // to the TV's own address. Only these four commands; the client is a machine identifier from the Plex session list.
  const PLAYER_CMDS = new Set(['play', 'pause', 'stepBack', 'stepForward']);
  let playerCmdId = 0;
  async function control(clientId, cmd) {
    if (!configured || !CLIENT_ID.test(String(clientId || '')) || !PLAYER_CMDS.has(cmd)) return false;
    playerCmdId = (playerCmdId % 100000) + 1;
    const u = plexUrl(`/player/playback/${cmd}`, { type: 'video', commandID: playerCmdId });
    try {
      const r = await request(u, { timeout: 6000, headers: { Accept: 'application/xml', 'X-Plex-Target-Client-Identifier': clientId } });
      return r.status >= 200 && r.status < 300;
    } catch { return false; }
  }

  // The library picture for a title another app is playing (a live channel's movie, say): the library item whose title is exactly this
  // one, as Luma does it. Cached for 10 minutes, a miss too.
  const taCache = new Map();
  async function titleArt(title) {
    const q = str(title, 100);
    const key = q.toLowerCase().trim();
    if (!configured || key.length < 2) return null;
    const c = taCache.get(key);
    if (c && Date.now() - c.at < 10 * 60 * 1000) return c.v;
    let r;
    try { r = await search(q); } catch { return null; }
    const hit = ((r && r.results) || []).find((x) => String(x.title || '').toLowerCase().trim() === key && x.art);
    const v = hit ? { kind: hit.kind, rk: hit.rk, title: hit.title, year: hit.sub || '', art: hit.art } : null;
    if (taCache.size > 200) taCache.clear();
    taCache.set(key, { at: Date.now(), v });
    return v;
  }

  // One library title as a poster card (Favorites): title, year and poster from Plex metadata, no children read.
  // v2.9.225: More Like This on movie Details: Plex's own similar list for the movie, only titles in the library, posters only.
  const similarAt = new Map();
  async function similar(rk) {
    if (!configured || !RK.test(String(rk))) return { items: [] };
    const c = similarAt.get(String(rk));
    if (c && Date.now() - c.at < 30 * 60e3) return c.v;
    const j = await getJson(`/library/metadata/${rk}/similar`, { count: 20 }, { timeout: 8000 });
    const list = asArray(j && j.MediaContainer && j.MediaContainer.Metadata)
      .filter((m) => m && m.type === 'movie' && RK.test(String(m.ratingKey)) && String(m.ratingKey) !== String(rk))
      .map((m) => itemCard({ rk: String(m.ratingKey), type: 'movie', title: m.title, year: m.year, thumb: thumbOf(m), art: artOf(m) }, 'movie'))
      .filter((x) => x && x.poster).slice(0, 16);
    const v = { items: list };
    similarAt.set(String(rk), { at: Date.now(), v });
    if (similarAt.size > 200) similarAt.delete(similarAt.keys().next().value);
    return v;
  }

  async function card(rk) {
    if (!configured) return null;
    const m = await metadata(rk);
    if (!m || !m.title) return null;
    return itemCard({ rk: String(rk), type: m.type, title: m.title, year: m.year, thumb: thumbOf(m) }, m.type === 'show' ? 'show' : 'movie');
  }

  async function show(rk) {
    const m = await metadata(rk);
    if (!m || !m.title) return null;
    const kids = await getJson(`/library/metadata/${rk}/children`, {}, {
      timeout: 15000,
      headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '200' },
    });
    const seasons = asArray(container(kids).Metadata)
      .filter((s) => s && s.type === 'season' && RK.test(String(s.ratingKey)) && num(s.index) != null)
      .map((s) => ({
        n: num(s.index), rk: String(s.ratingKey), title: str(s.title, 60),
        count: num(s.leafCount) || 0, poster: imgUrl(s.thumb, 300),
      }))
      .sort((a, b) => (a.n === 0) - (b.n === 0) || a.n - b.n);
    const genres = asArray(m.Genre).map((g) => str(g.tag, 30)).filter(Boolean).slice(0, 3);
    return {
      kind: 'show', rk: String(rk), tmdb: guidId(m, 'tmdb://'), tvdb: guidId(m, 'tvdb://'),
      title: str(m.title, 200), year: num(m.year),
      seasonsCount: seasons.filter((s) => s.n > 0).length || num(m.childCount) || null,
      network: str((asArray(m.Studio)[0] || {}).tag, 40),
      rating: str(m.contentRating, 12), genres,
      summary: str(m.summary, 1200), tagline: str(m.tagline, 200),
      backdrop: imgUrl(artOf(m), 1280), poster: imgUrl(thumbOf(m), 342), logo: imgUrl(logoOf(m), 500),
      ultrablur: ultrablurOf(m),
      ratings: ratingsOf(m), trailer: '',
      cast: castOf(m).people,
      seasons, inLibrary: true,
    };
  }

  async function season(showRk, n) {
    const s = await show(showRk);
    if (!s) return null;
    const plexSeason = (s.seasons || []).find((x) => x.n === n);
    let list = [];
    if (plexSeason && plexSeason.rk) {
      const j = await getJson(`/library/metadata/${plexSeason.rk}/children`, {}, {
        timeout: 20000,
        headers: { 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '200' },
      });
      list = asArray(container(j).Metadata)
        .filter((e) => e && e.type === 'episode' && num(e.index) != null)
        .map((e) => ({
          n: num(e.index), title: str(e.title, 160),
          air: str(e.originallyAvailableAt, 10),
          runtime: num(e.duration) ? Math.round(e.duration / 60000) : null,
          overview: str(e.summary, 600),
          still: imgUrl(e.thumb, 300),
          rk: RK.test(String(e.ratingKey)) ? String(e.ratingKey) : '',
        }));
    }
    list.sort((a, b) => a.n - b.n);
    return { n, title: (plexSeason && plexSeason.title) || (n ? `Season ${n}` : 'Specials'), overview: '', episodes: list };
  }

  function acquireImg() {
    if (imgActive < IMG_CONCUR) { imgActive += 1; return Promise.resolve(); }
    return new Promise((ok) => imgWait.push(ok));
  }
  function releaseImg() {
    const next = imgWait.shift();
    if (next) next();
    else imgActive = Math.max(0, imgActive - 1);
  }

  function imgKey(u, w) {
    return crypto.createHash('sha256').update(`${u}|${w || ''}|jpeg`).digest('hex');
  }
  function imgMetaPath(key) { return path.join(imgDir, `${key}.json`); }
  function imgBinPath(key) { return path.join(imgDir, `${key}.bin`); }

  function imageOk(r) {
    if (!r || r.status < 200 || r.status >= 300 || !r.body || r.body.length <= 32 || r.body.length > MAX_IMG) return null;
    const ct = String(r.headers['content-type'] || 'image/jpeg').split(';')[0].toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp|pjpeg)$/.test(ct) && !looksLikeImage(r.body)) return null;
    return { body: r.body, ct: /^image\//.test(ct) ? ct : typeOfImage(r.body) };
  }
  function looksLikeImage(buf) {
    if (!buf || buf.length < 12) return false;
    if (buf[0] === 0xff && buf[1] === 0xd8) return true;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
    if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return true;
    return false;
  }
  function typeOfImage(buf) {
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
    return 'image/jpeg';
  }

  async function fetchThumb(u, w) {
    if (isStaticPlexImg(u)) {
      const dest = staticFetchUrl(u);
      if (!dest) return null;
      const r = await request(dest, { timeout: 8000, headers: { Accept: 'image/*' }, plexAuth: false });
      return imageOk(r);
    }
    const width = w && WIDTHS.has(String(w)) ? String(w) : (w ? '' : '300');
    const qs = { url: u, minSize: 1, upscale: 0 };
    if (width) qs.width = width;
    if (width && /\/(thumb|art)\//.test(u) && u.includes('/thumb/')) qs.height = String(Math.round(Number(width) * 1.5));
    // Plex's photo transcoder answers 400 to an art request with no height, and the raw file is often over MAX_IMG, so big backdrops
    // came back empty (Ready Player One, Clayface). Art asks for a 16:9 box.
    else if (width && /\/art\//.test(u)) qs.height = String(Math.round(Number(width) * 9 / 16));
    // v2.9.224: a title logo (clearLogo) also needs a height, and stays a PNG so its transparency survives.
    else if (width && /\/clearLogo\//.test(u)) { qs.height = String(Math.round(Number(width) / 2)); qs.format = 'png'; }
    const trans = plexUrl('/photo/:/transcode', qs);
    const r = await request(trans, { timeout: 8000, headers: { Accept: 'image/*' } });
    const okTrans = imageOk(r);
    if (okTrans) return okTrans;
    const raw = plexUrl(u, {});
    const r2 = await request(raw, { timeout: 8000, headers: { Accept: 'image/*' } });
    const okRaw = imageOk(r2);
    return okRaw ? { ...okRaw, raw: !!width } : null;
  }

  // v2.9.224: a sized request answered with Plex's original file (the resize failed) is kept only for a while, then asked for again:
  // backdrops cached that way were 4K, 3 MB progressive JPEGs that crawled onto the tablet. Old entries without the mark are
  // recognized by size (a sized picture is never near 900 KB).
  const RAW_RETRY_MS = 10 * 60e3;
  function readCached(key, w) {
    try {
      const meta = JSON.parse(fs.readFileSync(imgMetaPath(key), 'utf8'));
      const body = fs.readFileSync(imgBinPath(key));
      if (!(body && body.length && meta && meta.ct)) return null;
      const unsized = w && (meta.raw || (meta.raw === undefined && body.length > 900 * 1024));
      const hit = { body, ct: meta.ct, cached: true };
      if (unsized && Date.now() - (meta.at || 0) > RAW_RETRY_MS) return { stale: hit };
      return hit;
    } catch { return null; }
  }
  async function loadImage(u, w) {
    if (!isAllowedPlexImg(u) || (w && !WIDTHS.has(String(w)))) return null;
    ensureDirs();
    const key = imgKey(u, w);
    const bin = imgBinPath(key);
    const first = readCached(key, w);
    if (first && !first.stale) return first;
    await acquireImg();
    try {
      const again = readCached(key, w);
      if (again && !again.stale) return again;
      const got = await fetchThumb(u, w).catch(() => null);
      if (!got) return (again && again.stale) || (first && first.stale) || null;
      try {
        fs.writeFileSync(bin, got.body, { mode: 0o600 });
        fs.writeFileSync(imgMetaPath(key), JSON.stringify({ ct: got.ct, at: Date.now(), raw: !!got.raw }), { mode: 0o600 });
      } catch { /* disk full */ }
      return { body: got.body, ct: got.ct, cached: false };
    } finally { releaseImg(); }
  }


  // GET /api/luma/trailer/<rk>: the trailer's video for the tablet's player. Only a Plex trailer extra is served.
  const trailerAt = new Map();
  function plexHeaders() {
    return { 'X-Plex-Token': tok, 'X-Plex-Client-Identifier': 'smarthome', 'X-Plex-Product': 'SmartHome', 'X-Plex-Version': '2.9.57' };
  }
  function openUpstream(href, { method, range, auth }) {
    const u = new URL(href);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { ...(auth ? plexHeaders() : {}), ...(range ? { Range: range } : {}) };
    return new Promise((resolve, reject) => {
      const req = lib.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method, headers }, resolve);
      req.on('error', reject);
      req.setTimeout(20000, () => req.destroy(new Error('timeout')));
      req.end();
    });
  }
  // Plex first (with the token), then at most three redirects: back to Plex (token kept) or to the public CDN (Internet Video Archive, then its CloudFront edge; the token is never sent).
  async function openTrailer(path0, opts) {
    const rootOrigin = new URL(root).origin;
    let href = new URL(path0, root.endsWith('/') ? root : `${root}/`).href;
    for (let hop = 0; hop < 4; hop += 1) {
      const u = new URL(href);
      const mine = u.origin === rootOrigin;
      if (!mine && !trailerCdn(u)) { const e = new Error('blocked'); e.code = 'blocked'; throw e; }
      const up = await openUpstream(href, { ...opts, auth: mine });
      if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
        up.resume();
        try { href = new URL(up.headers.location, href).href; } catch { const e = new Error('bad redirect'); e.code = 'blocked'; throw e; }
        continue;
      }
      return { up, href };
    }
    const e = new Error('too many redirects'); e.code = 'blocked'; throw e;
  }
  async function trailer(req, res, rk) {
    const fail = (status) => { if (!res.headersSent) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); } res.end('{"ok":false}'); return true; };
    if (!configured || !RK.test(String(rk))) return fail(404);
    const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
    const range = typeof req.headers.range === 'string' && RANGE.test(req.headers.range) ? req.headers.range : '';
    let m; try { m = await metadata(rk); } catch { m = null; }
    const part = trailerPartOf(m);
    if (!part) return fail(404);
    let got = null;
    const cached = trailerAt.get(part);
    if (cached && Date.now() - cached.at < 10 * 60e3) {
      try { got = await openTrailer(cached.href, { method, range }); } catch { got = null; }
      if (got && got.up.statusCode >= 400) { got.up.resume(); got = null; }
      if (!got) trailerAt.delete(part);
    }
    if (!got) {
      try { got = await openTrailer(part, { method, range }); } catch (e) { log.warn && log.warn(`[plex] trailer ${rk} unavailable`); return fail(502); }
      if (got.up.statusCode >= 400 || got.up.statusCode < 200) { const st = got.up.statusCode; got.up.resume(); return fail(st === 404 || st === 416 ? st : 502); }
      trailerAt.set(part, { at: Date.now(), href: got.href });
      if (trailerAt.size > 40) trailerAt.delete(trailerAt.keys().next().value);
    }
    const { up } = got;
    const ct = String(up.headers['content-type'] || '');
    const h = {
      'Content-Type': /^video\//i.test(ct) ? ct : 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (up.headers['content-length']) h['Content-Length'] = up.headers['content-length'];
    if (up.headers['content-range']) h['Content-Range'] = up.headers['content-range'];
    res.writeHead(up.statusCode === 206 ? 206 : 200, h);
    if (method === 'HEAD') { up.resume(); res.end(); return true; }
    res.on('close', () => up.destroy());
    up.on('error', () => res.destroy());
    up.pipe(res);
    return true;
  }

  async function image(req, res, sp) {
    const u = sp.get('url') || '';
    const w = sp.get('w') || '';
    if (!isAllowedPlexImg(u) || (w && !WIDTHS.has(w))) return false;
    let got;
    try { got = await loadImage(u, w); } catch { got = null; }
    if (!got) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"ok":false}'); return true; }
    const h = {
      'Content-Type': got.ct || 'image/jpeg',
      'Content-Length': String(got.body.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Cache-Control': 'private, max-age=86400',
    };
    res.writeHead(200, h);
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(got.body);
    return true;
  }

  async function warmThumbs(lib, n = 60) {
    const pack = await filtered(lib, { sort: 'title', dir: 'asc' });
    if (!pack) return;
    const first = pack.items.slice(0, n);
    for (const it of first) {
      if (stopped) return;
      if (it.thumb) await loadImage(it.thumb, '342').catch(() => {});
    }
  }

  async function warm() {
    if (!configured || stopped) return;
    ensureDirs();
    const list = await loadSections({ fresh: true });
    const targets = list.filter((l) => WARM_LIBS.includes(l.name.toLowerCase()));
    const libs = targets.length ? targets : list.slice(0, 3);
    for (const lib of libs) {
      if (stopped) return;
      await getIndex(lib, { fresh: false });
    }
    for (const lib of libs) {
      if (stopped) return;
      await warmThumbs(lib, 60);
    }
    for (const lib of libs) {
      if (stopped) return;
      if (lib.kind === 'movie') warmWheelRt(lib.name);
    }
  }

  function startWarm() {
    if (!configured || !warm) return;
    ensureDirs();
    const t = setTimeout(() => { warm().catch(() => {}); }, 1200);
    if (t.unref) t.unref();
    warmTimer = t;
  }

  function close() {
    stopped = true;
    if (warmTimer) clearTimeout(warmTimer);
    if (rtSaveTimer) { clearTimeout(rtSaveTimer); rtSaveTimer = null; flushRtStore(); }
  }

  startWarm();

  async function ultraBlur(rk) {
    if (!configured || !RK.test(String(rk || ''))) return null;
    const m = await metadata(String(rk)).catch(() => null);
    return ultrablurOf(m);
  }

  async function ultraBlurImage(corners, res) {
    if (!configured || !Array.isArray(corners) || corners.length !== 4 || !corners.every((c) => HEX6.test(c))) {
      res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Four rrggbb colours required');
      return;
    }
    const clean = corners.map((c) => c.toLowerCase());
    const dir = cacheDir ? path.join(cacheDir, 'ultrablur') : '';
    const file = dir ? path.join(dir, `${clean.join('-')}.png`) : '';
    const sendPng = (buf) => {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
      res.end(buf);
    };
    if (file) {
      try {
        const hit = await fs.promises.readFile(file);
        if (hit && hit.length > 32) { sendPng(hit); return; }
      } catch { /* cache miss */ }
    }
    try {
      const qs = { topLeft: clean[0], topRight: clean[1], bottomRight: clean[2], bottomLeft: clean[3], width: '48', height: '104', noise: '0' };
      const r = await request(plexUrl('/services/ultrablur/image', qs), { timeout: 10000, headers: { Accept: 'image/png' } });
      if (r.status === 200 && r.body && r.body.length > 32 && r.body.length <= 200000 && r.body[0] === 0x89 && r.body[1] === 0x50) {
        if (file) {
          fs.promises.mkdir(dir, { recursive: true }).then(() => fs.promises.writeFile(file, r.body)).catch(() => {});
        }
        sendPng(r.body);
        return;
      }
      res.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Plex render failed');
    } catch {
      res.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Plex unreachable');
    }
  }

  return {
    configured, viewState, wheelPool, wheelActors, wheelActorMovies, wheelRtScores, peekRtScore, warmWheelRt, libraries, browse, letterPage, genres, home, moviesHome, onDeck, tvHome, tvBrowse, tvSearch, hub, moviesBrowse, moviesFacets, moviesSearch, onDeckMovies, releasedMovies, search, titleArt, control, movie, similar, show, card, season, nowPlaying, tvs, image, ultraBlur, ultraBlurImage, trailer, warm, close, forget,
    // test hooks
    _imgUrl: imgUrl, _sortItems: sortItems, _compactMeta: compactMeta, _loadImage: loadImage, _sections: () => sections, _indexes: indexes,
  };
}

module.exports = { createPlexLib, TRAILER_CDN, qualityOf, plexTrailerOf, trailerPartOf, imgUrl, photoUrl, logoOf, plexPath, PLEX_IMG, PLEX_PERSON_IMG, isStaticPlexImg, isAllowedPlexImg, WIDTHS, parseSort, parseDir, todayISO, validReleaseDate };
