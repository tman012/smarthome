'use strict';
// The Spotify Web API from the backend, for catalog search only. Authorization Code with PKCE and a client ID, no client secret.
// Tokens never leave this module: the access token lives in memory, the refresh token in a 0600 file, and nothing here logs a
// token, code, state or verifier (searches are logged by length, not text). Playback goes through Home Assistant, except the
// Connect start (devices and play), which needs the two playback scopes below.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com';
// Catalog search needs no scope with a user token. His own playlists (me/playlists) need playlist-read-private; a token issued
// before that scope was asked for gets a 403 there, and the popup shows a Connect row until he signs in again. Content is
// filtered by market, which is configured rather than read from the profile (that would need user-read-private).
// What is playing (me/player/currently-playing, for the playing album and playlist) needs user-read-currently-playing; without it the
// album comes from the playing track's own catalog entry. The room start lists Connect devices (user-read-playback-state) and
// starts playback on one (user-modify-playback-state); a token issued before those scopes got a 403 and the start falls back.
// Collaborative playlists need playlist-read-collaborative to list; without it only his own show.
// Library editing (add/remove tracks, Liked Songs, follow/unfollow, create/rename/delete a playlist) needs the modify scopes
// below. A token issued before they were asked for keeps the existing read and playback features; the popup only offers the
// actions the current grant allows. Reconnect Spotify (Settings, and Music when scopes are missing) starts a new sign-in for the current set.
const SCOPES = [
  'playlist-read-private', 'playlist-read-collaborative', 'user-read-currently-playing', 'user-read-playback-state',
  'user-modify-playback-state', 'playlist-modify-public', 'playlist-modify-private', 'user-library-read', 'user-library-modify',
  'user-follow-read', 'user-follow-modify', 'user-read-recently-played',
];
// v2.9.39: the Music home rails (Recently Played, Albums, Artists) come from these, so they show without a playing session.
const LIBRARY_SCOPES = { recent: ['user-read-recently-played'], albums: ['user-library-read'], artists: ['user-follow-read'] };
const EDIT_SCOPES = {
  playlistModify: ['playlist-modify-public', 'playlist-modify-private'],
  libraryModify: ['user-library-modify'],
  libraryRead: ['user-library-read'],
  followModify: ['user-follow-modify'],
  followRead: ['user-follow-read'],
};
const EDIT_SCOPE_LIST = [...EDIT_SCOPES.playlistModify, ...EDIT_SCOPES.libraryModify, ...EDIT_SCOPES.libraryRead, ...EDIT_SCOPES.followModify, ...EDIT_SCOPES.followRead];
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 8;
const SKEW_MS = 60 * 1000;
const NOW_MS = 3000;
// Spotify publishes no request number for a development-mode app (only "a rolling 30 second window", with a lower limit than
// extended quota, plus a separate per-developer quota whose size is not published), so these are conservative choices of ours.
// Nothing here polls: every call comes from a person using Music, so an idle SmartHome makes none.
// v2.9.219: playback control (play, pause, next, the device list during a start) is never refused by the 30 s or hourly cap: those
// calls are a person pressing a button, a handful at a time. They still count, and a Retry-After still stops everything.
const BUDGET = { s30: 20, hour: 300, day: 2000 };
// How long a stored list is shown before Music, when opened, asks Spotify again.
const LIB_TTL = { playlists: 8 * 3600e3, albums: 8 * 3600e3, artists: 8 * 3600e3, recent: 3600e3, liked: 3600e3 };
const LIB_IDS = ['playlists', 'recent', 'albums', 'artists', 'liked'];
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const DETAIL_MS = 15 * 60 * 1000;
const INSIDE_MS = 5 * 60 * 1000;
const META_MS = 60 * 60 * 1000;
const DEFAULT_RETRY_MS = 30 * 1000;
const KEEP_HOURS = 72;
const CACHE_MAX = 50;
const MAX_WAIT_MS = 2000;
// Search takes at most 10 per type since the February 2026 Development Mode change.
const PER_TYPE = 8;
const TYPES = [['track', 'tracks', 'Songs'], ['album', 'albums', 'Albums'], ['artist', 'artists', 'Artists'], ['playlist', 'playlists', 'Playlists'], ['show', 'shows', 'Podcasts']];

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (s, max = 60) => String(s == null ? '' : s).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);

class WebError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status || 0; }
}

function createSpotifyWeb(opts = {}) {
  const {
    clientId = '', redirectUri = '', tokenFile = '', market = 'US', log = console, now = Date.now,
    fetchImpl = (...a) => fetch(...a), accountsUrl = ACCOUNTS, apiUrl = API, random = (n) => crypto.randomBytes(n),
  } = opts;
  const configured = !!clientId && !!redirectUri;
  const pending = new Map();
  let refreshToken = '';
  let access = { token: '', until: 0 };
  let refreshing = null;
  let cooldownUntil = 0;
  const cache = new Map();
  const libCache = new Map();
  const libStore = new Map();
  const usage = { hours: {}, hits: [] };
  let lastHour = '';
  let lastHold = 0;
  const inflight = new Map();

  function load() {
    if (!tokenFile) return;
    try {
      const j = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
      if (j && typeof j.refresh_token === 'string' && j.refresh_token) refreshToken = j.refresh_token;
      if (j && typeof j.scope === 'string') grantedScope = j.scope;
      if (j && typeof j.user_id === 'string' && j.user_id) userId = j.user_id;
    } catch (e) { if (e.code !== 'ENOENT') log.warn('[spotify-web] token file unreadable; sign in again'); }
  }

  // Written to a temp file with 0600 and renamed over the old one, so a crash never leaves a half-written token.
  function save() {
    if (!tokenFile) return false;
    try {
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true, mode: 0o700 });
      const tmp = `${tokenFile}.${process.pid}.tmp`;
      const rec = { refresh_token: refreshToken, saved: new Date(now()).toISOString() };
      if (grantedScope) rec.scope = grantedScope;
      if (userId) rec.user_id = userId;
      fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, tokenFile);
      return true;
    } catch (e) {
      log.warn(`[spotify-web] could not store the refresh token (${e.code || 'error'}); it will be lost on restart`);
      return false;
    }
  }

  function forget() {
    refreshToken = '';
    access = { token: '', until: 0 };
    grantedScope = '';
    userId = '';
    denied.clear();
    meFailed = false;
    cache.clear();
    libCache.clear();
    libStore.clear();
    saveState();
    if (tokenFile) { try { fs.unlinkSync(tokenFile); } catch { /* already gone */ } }
  }

  let grantedScope = '';
  let userId = '';
  let meFailed = false;
  const denied = new Set();

  load();

  // What survives a restart, kept apart from the sign-in file: the Retry-After block, the last good playlist and library lists
  // (shown at once, refreshed only when Music is opened after their TTL) and the call counters. No tokens go in it.
  const stateFile = opts.stateFile !== undefined ? opts.stateFile : (tokenFile ? path.join(path.dirname(tokenFile), 'spotify-cache.json') : '');
  const budget = { ...BUDGET, ...(opts.budget || {}) };
  const cleanItem = (x) => (x && typeof x.id === 'string' && /^spotify:(track|album|artist|playlist):[0-9A-Za-z]{10,40}$/.test(x.id) && typeof x.title === 'string' && text(x.title)
    ? { id: x.id, type: text(x.type, 40), title: text(x.title), sub: text(x.sub || ''), thumb: typeof x.thumb === 'string' && /^https:\/\//.test(x.thumb) ? x.thumb : '', kind: text(x.kind, 12),
      ...(x.owned ? { owned: true } : {}), ...(x.collab ? { collab: true } : {}), ...(Number.isInteger(x.dur) && x.dur > 0 ? { dur: x.dur } : {}),
      ...(typeof x.from === 'string' && /^spotify:playlist:[0-9A-Za-z]{10,40}$/.test(x.from) ? { from: x.from } : {}) } : null);
  function loadState() {
    if (!stateFile) return;
    try {
      const j = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (j && Number.isFinite(j.cooldownUntil) && j.cooldownUntil > cooldownUntil) cooldownUntil = j.cooldownUntil;
      if (j && j.lib && typeof j.lib === 'object') {
        for (const id of LIB_IDS) {
          const e = j.lib[id];
          if (e && Number.isFinite(e.at) && Array.isArray(e.items)) libStore.set(id, { at: e.at, items: e.items.map(cleanItem).filter(Boolean) });
        }
      }
      if (j && j.hours && typeof j.hours === 'object') usage.hours = j.hours;
      if (j && Array.isArray(j.hits)) usage.hits = j.hits.filter((x) => Number.isFinite(x)).slice(-budget.day);
    } catch (e) { if (e.code !== 'ENOENT') log.warn('[spotify-web] cache file unreadable; starting fresh'); }
  }
  function saveState() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
      const lib = {};
      for (const [id, v] of libStore) lib[id] = v;
      const rec = { v: 1, cooldownUntil: cooldownUntil > now() ? cooldownUntil : 0, lib, hours: usage.hours, hits: usage.hits };
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch { /* kept in memory only */ }
  }
  loadState();

  // Rolling windows over the calls made, kept across restarts. A call over any cap is refused here and never sent.
  function windows() {
    const t = now();
    usage.hits = usage.hits.filter((x) => t - x < 24 * 3600e3);
    let s30 = 0; let hour = 0;
    for (const x of usage.hits) { if (t - x < 30e3) s30++; if (t - x < 3600e3) hour++; }
    return { s30, hour, day: usage.hits.length };
  }
  const hourBucket = (hk) => usage.hours[hk] || (usage.hours[hk] = { total: 0, ok: 0, limited: 0, failed: 0, blocked: 0, ep: {} });
  function summarize(hk) {
    const h = usage.hours[hk];
    if (!h || !h.total) return;
    const by = Object.entries(h.ep).map(([k, n]) => `${k.replace(/ /g, '_')}:${n}`).join(',');
    log.log(`[spotify-web] hour ${hk}Z total=${h.total} ok=${h.ok} limited=${h.limited} failed=${h.failed} blocked=${h.blocked || 0} by=${by}`);
  }
  function roll(hk) {
    if (lastHour && lastHour !== hk) summarize(lastHour);
    lastHour = hk;
    const keys = Object.keys(usage.hours).sort();
    while (keys.length > KEEP_HOURS) delete usage.hours[keys.shift()];
  }
  function spend(ep, priority = false) {
    const w = windows();
    if (priority ? w.day >= budget.day * 1.25 : (w.s30 >= budget.s30 || w.hour >= budget.hour || w.day >= budget.day)) {
      const t = now();
      const hk = new Date(t).toISOString().slice(0, 13);
      roll(hk);
      hourBucket(hk).blocked = (hourBucket(hk).blocked || 0) + 1;
      if (t - lastHold > 30e3) { lastHold = t; log.warn(`[spotify-web] budget hold ${ep} 30s=${w.s30}/${budget.s30} 1h=${w.hour}/${budget.hour} 24h=${w.day}/${budget.day}`); }
      throw new WebError('budget', 429);
    }
    usage.hits.push(now());
  }
  function note(ep, status, ms) {
    const hk = new Date(now()).toISOString().slice(0, 13);
    roll(hk);
    const h = hourBucket(hk);
    h.total++;
    if (status === 429) h.limited++; else if (status >= 200 && status < 400) h.ok++; else h.failed++;
    h.ep[ep] = (h.ep[ep] || 0) + 1;
    const w = windows();
    log.log(`[spotify-web] call ${ep} status=${status} ms=${ms} 30s=${w.s30}/${budget.s30} 1h=${w.hour}/${budget.hour} 24h=${w.day}/${budget.day}`);
    saveState();
  }
  function setCooldown(until) {
    if (until > cooldownUntil) cooldownUntil = until;
    saveState();
  }
  // Counts only, for auditing: no ids, no tokens.
  function usageReport() {
    const hours = {};
    for (const k of Object.keys(usage.hours).sort().slice(-24)) { const h = usage.hours[k]; hours[k] = { total: h.total, ok: h.ok, limited: h.limited, failed: h.failed, blocked: h.blocked || 0, ep: { ...h.ep } }; }
    return { budget: { ...budget }, window: windows(), blockedUntil: cooldownUntil > now() ? new Date(cooldownUntil).toISOString() : null, hours };
  }
  const invalidate = (id) => { const h = libStore.get(id); if (h) { h.at = 0; saveState(); } };

  const connected = () => configured && !!refreshToken;
  const scopeSet = () => new Set(String(grantedScope || '').split(/[\s,]+/).filter(Boolean));
  const hasAny = (names) => { const s = scopeSet(); return names.some((n) => s.has(n)); };
  const hasAll = (names) => { const s = scopeSet(); return names.every((n) => s.has(n)); };
  const capsOf = () => ({
    playlistModify: hasAny(EDIT_SCOPES.playlistModify) && !denied.has('playlistModify'),
    libraryModify: hasAll(EDIT_SCOPES.libraryModify) && !denied.has('libraryModify'),
    libraryRead: hasAll(EDIT_SCOPES.libraryRead) && !denied.has('libraryRead'),
    followModify: hasAll(EDIT_SCOPES.followModify) && !denied.has('followModify'),
    followRead: hasAll(EDIT_SCOPES.followRead) && !denied.has('followRead'),
  });
  const noneCaps = { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };
  const needOf = () => EDIT_SCOPE_LIST.filter((n) => !scopeSet().has(n));
  const capOn = (name) => !!capsOf()[name];
  const markDenied = (name) => { denied.add(name); };
  const bust = (prefix) => { for (const k of [...cache.keys()]) if (k === prefix || k.startsWith(prefix)) cache.delete(k); };

  function prune() {
    const t = now();
    for (const [k, v] of pending) if (v.exp <= t) pending.delete(k);
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  // Only in-app paths, so a reconnect from Settings can return there after Spotify sends the browser back.
  const safeReturn = (n) => (n === '/settings' || n === '/settings#media' ? n : '');

  // Step 1: a fresh state and PKCE verifier, kept here; the URL carries only the state and the challenge.
  // `showDialog` forces Spotify's consent screen so added scopes are actually granted on a reconnect.
  function start(opts = {}) {
    if (!configured) throw new WebError('not_configured');
    prune();
    const verifier = b64url(random(64));
    const state = b64url(random(24));
    pending.set(state, { verifier, exp: now() + STATE_TTL_MS, next: safeReturn(opts.next) });
    const q = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state,
      code_challenge_method: 'S256', code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
    });
    if (SCOPES.length) q.set('scope', SCOPES.join(' '));
    if (opts.showDialog) q.set('show_dialog', 'true');
    return `${accountsUrl}/authorize?${q}`;
  }

  async function tokenRequest(params) {
    const res = await fetchImpl(`${accountsUrl}/api/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, ...params }).toString(),
    });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !body || typeof body.access_token !== 'string') {
      const grantGone = res.status === 400 && body && body.error === 'invalid_grant';
      throw new WebError(grantGone ? 'invalid_grant' : 'token_failed', res.status);
    }
    access = { token: body.access_token, until: now() + Math.max(60, Number(body.expires_in) || 3600) * 1000 };
    let dirty = false;
    if (typeof body.scope === 'string' && body.scope !== grantedScope) { grantedScope = body.scope; dirty = true; }
    if (typeof body.refresh_token === 'string' && body.refresh_token && body.refresh_token !== refreshToken) { refreshToken = body.refresh_token; dirty = true; }
    if (dirty && refreshToken) save();
    return body;
  }

  // Step 2: the callback. The state is single use whether or not the exchange works.
  async function callback(query) {
    const q = query instanceof URLSearchParams ? query : new URLSearchParams(query || '');
    const state = q.get('state') || '';
    prune();
    const p = pending.get(state);
    pending.delete(state);
    const next = p ? safeReturn(p.next) : '';
    const fail = (code) => { const e = new WebError(code); if (next) e.next = next; throw e; };
    if (!configured || !p || p.exp <= now()) fail('bad_state');
    if (q.get('error')) fail('denied');
    const code = q.get('code') || '';
    if (!code || code.length > 2048) fail('bad_request');
    await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: p.verifier });
    if (!refreshToken) fail('token_failed');
    playlistsOk = true;
    nowOk = true;
    playerOk = true;
    denied.clear();
    meFailed = false;
    log.log('[spotify-web] connected');
    return { ok: true, next };
  }

  function refresh() {
    if (refreshing) return refreshing;
    if (!refreshToken) return Promise.reject(new WebError('not_connected'));
    refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }).then(() => { log.log('[spotify-web] token refreshed'); }).catch((e) => {
      if (e.code === 'invalid_grant') { forget(); log.warn('[spotify-web] sign-in expired; connect again'); }
      throw e;
    }).finally(() => { refreshing = null; });
    return refreshing;
  }

  async function bearer() {
    if (!connected()) throw new WebError('not_connected');
    if (!access.token || access.until - SKEW_MS <= now()) await refresh();
    return access.token;
  }

  let playlistsOk = true;
  let nowOk = true;

  // Logged without ids or query: which kind of endpoint failed and with which HTTP status.
  const endpoint = (p) => String(p).split('?')[0].replace(/\/[0-9A-Za-z]{22}(?=\/|$)/g, '/:id');

  // Identical GETs in flight at the same moment share one request.
  const flights = new Map();
  async function api(pathAndQuery, opts = {}) {
    if ((opts.method || 'GET') === 'GET' && !opts.retried) {
      if (flights.has(pathAndQuery)) return flights.get(pathAndQuery);
      const p = call(pathAndQuery, opts).finally(() => flights.delete(pathAndQuery));
      flights.set(pathAndQuery, p);
      return p;
    }
    return call(pathAndQuery, opts);
  }

  async function call(pathAndQuery, opts = {}) {
    const { method = 'GET', body, retried = false, priority = false } = opts;
    const t = now();
    if (cooldownUntil > t) throw new WebError('rate_limited', 429);
    const ep = `${method} ${endpoint(pathAndQuery)}`;
    if (!retried) spend(ep, priority);
    const token = await bearer();
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await fetchImpl(`${apiUrl}${pathAndQuery}`, init);
    note(ep, res.status, now() - t);
    if (res.status === 401 && !retried) { access = { token: '', until: 0 }; await refresh(); return call(pathAndQuery, { ...opts, retried: true }); }
    if (res.status === 401) throw new WebError('unauthorized', 401);
    if (res.status === 429) {
      const header = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(header) && header > 0 ? header * 1000 : DEFAULT_RETRY_MS;
      let reason = '';
      try { if (typeof res.text === 'function') { const j = JSON.parse(await res.text()); reason = text(j && j.error && (j.error.reason || j.error.message), 40); } } catch { /* no body */ }
      log.warn(`[spotify-web] rate limited retry_after=${Math.round(wait / 1000)}s${reason ? ` reason=${reason.replace(/ /g, '_')}` : ''}`);
      if (wait <= MAX_WAIT_MS && !retried) { await sleep(wait); return call(pathAndQuery, { ...opts, retried: true }); }
      // The whole Retry-After is honored, however long, and kept across a restart so nothing probes while it runs.
      setCooldown(now() + wait + 1000);
      throw new WebError('rate_limited', 429);
    }
    if (!res.ok) { log.warn(`[spotify-web] api_failed status=${res.status} ${method} ${endpoint(pathAndQuery)}`); throw new WebError('api_failed', res.status); }
    if (res.status === 204) return null;
    if (typeof res.text !== 'function') return res.json();
    const raw = await res.text();
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  // A stored list is shown while it is within its TTL; past it, one call refreshes it (calls for one list at the same time
  // share it). If Spotify cannot answer, the last good list is shown rather than nothing.
  const railFlights = new Map();
  async function rail(id, fetcher) {
    const hit = libStore.get(id);
    if (hit && now() - hit.at < LIB_TTL[id]) return hit.items;
    if (railFlights.has(id)) return railFlights.get(id);
    const t0 = now();
    const p = (async () => {
      try {
        const items = await fetcher();
        libStore.set(id, { at: now(), items });
        saveState();
        log.log(`[spotify-web] ${id} n=${items.length} ms=${now() - t0}`);
        return items;
      } catch (e) {
        if (hit && hit.items.length && !(e && (e.code === 'scope' || e.code === 'not_connected'))) {
          log.warn(`[spotify-web] ${id} stale n=${hit.items.length} (${e && e.code ? e.code : 'error'})`);
          return hit.items;
        }
        throw e;
      }
    })().finally(() => railFlights.delete(id));
    railFlights.set(id, p);
    return p;
  }

  const image = (list, min = 150) => {
    const imgs = Array.isArray(list) ? list.filter((i) => i && typeof i.url === 'string') : [];
    if (!imgs.length) return '';
    const best = imgs.filter((i) => Number(i.width) >= min).sort((a, b) => a.width - b.width)[0] || imgs[0];
    return best.url;
  };
  const names = (list) => (Array.isArray(list) ? list.map((a) => a && a.name).filter(Boolean).join(', ') : '');
  // v2.9.12: a track carries its album, so tapping the track opens that album.
  const albumOf = (a) => {
    if (!a || typeof a.uri !== 'string' || !/^spotify:album:[0-9A-Za-z]{10,40}$/.test(a.uri)) return null;
    const title = text(a.name);
    return title ? { id: a.uri, type: 'spotify://album', title, sub: text(names(a.artists)), thumb: image(a.images), kind: 'album' } : null;
  };
  const SUB = {
    track: (x) => names(x.artists), album: (x) => names(x.artists), artist: () => '',
    playlist: (x) => (x.owner && x.owner.display_name) || '', show: (x) => x.publisher || '',
  };

  // -> [{ kind, title, items: [{ id (the spotify: uri), type, title, sub, thumb, kind }] }], empty groups left out.
  function shape(body, per = PER_TYPE) {
    const groups = [];
    for (const [type, field, title] of TYPES) {
      const raw = body && body[field] && Array.isArray(body[field].items) ? body[field].items : [];
      const items = [];
      for (const x of raw) {
        if (!x || typeof x.uri !== 'string' || !/^spotify:(track|album|artist|playlist|show):[0-9A-Za-z]{10,40}$/.test(x.uri)) continue;
        const name = text(x.name);
        if (!name) continue;
        const al = type === 'track' ? albumOf(x.album) : null;
        items.push({ id: x.uri, type: `spotify://${type}`, title: name, sub: text(SUB[type](x)), thumb: image(x.images || (x.album && x.album.images)), kind: type === 'show' ? 'podcast' : type, ...(al ? { album: al } : {}), ...plFlags(type, x) });
        if (items.length >= per) break;
      }
      if (items.length) groups.push({ kind: type === 'show' ? 'podcast' : type, title, items });
    }
    return groups;
  }

  const URI = /^spotify:(album|playlist|artist):([0-9A-Za-z]{10,40})$/;
  const SHOW_URI = /^spotify:show:([0-9A-Za-z]{10,40})$/;
  const TRACK_URI = /^spotify:track:[0-9A-Za-z]{10,40}$/;
  const URI_ANY = /^spotify:(track|album|artist|playlist):[0-9A-Za-z]{10,40}$/;
  // Tracks from an album, a playlist (its entries wrap the track), or an artist's top tracks. A track without art of its own
  // (album tracks carry none) takes the parent's.
  function tracksOf(list, thumb) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const x = raw && raw.item !== undefined ? raw.item : raw && raw.track !== undefined ? raw.track : raw;
      if (!x || typeof x.uri !== 'string' || !TRACK_URI.test(x.uri)) continue;
      const name = text(x.name);
      if (!name) continue;
      const al = albumOf(x.album);
      const num = Number.isInteger(x.track_number) && x.track_number > 0 && x.track_number < 1000 ? x.track_number : 0;
      const dur = Number.isFinite(x.duration_ms) && x.duration_ms > 0 ? Math.round(x.duration_ms / 1000) : 0;
      out.push({ id: x.uri, type: 'spotify://track', title: name, sub: text(names(x.artists)), thumb: image(x.album && x.album.images) || thumb || '', kind: 'track', ...(al ? { album: al } : {}), ...(num ? { num } : {}), ...(dur ? { dur } : {}) });
    }
    return out;
  }
  function albumsOf(list) {
    const out = [];
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || typeof x.uri !== 'string' || !/^spotify:album:[0-9A-Za-z]{10,40}$/.test(x.uri)) continue;
      const name = text(x.name);
      if (name) out.push({ id: x.uri, type: 'spotify://album', title: name, sub: text(names(x.artists)), thumb: image(x.images), kind: 'album' });
    }
    return out;
  }

  // The inside of an album, playlist, artist or show: -> [{ kind, title, items }]. An artist has its albums and singles.
  async function detail(kind, uri, thumb = '') {
    const m = kind === 'show' ? SHOW_URI.exec(String(uri || '')) : URI.exec(String(uri || ''));
    if (!m || (kind !== 'show' && m[1] !== kind)) throw new WebError('bad_item');
    const id = kind === 'show' ? m[1] : m[2];
    const k = `d:${uri}`;
    const hit = cache.get(k);
    if (hit && now() - hit.at < DETAIL_MS) return hit.groups;
    if (inflight.has(k)) return inflight.get(k);
    const t0 = now();
    const p = (async () => {
      const groups = [];
      if (kind === 'album') {
        const body = await api(`/v1/albums/${id}/tracks?${new URLSearchParams({ limit: '50', market })}`);
        groups.push({ kind: 'track', title: 'Tracks', items: tracksOf(body && body.items, thumb) });
      } else if (kind === 'playlist') {
        // Contents come only for playlists he owns or collaborates on; for any other the API answers 403 or 404, or sends the
        // playlist without items. Either way the page is the header and Play, so that is an empty list, not a failure.
        try {
          const body = await api(`/v1/playlists/${id}/items?${new URLSearchParams({ limit: '50', market, additional_types: 'track' })}`);
          groups.push({ kind: 'track', title: 'Tracks', items: tracksOf(body && body.items, thumb) });
        } catch (e) { if (!(e && (e.status === 403 || e.status === 404))) throw e; }
      } else if (kind === 'show') {
        const body = await api(`/v1/shows/${id}/episodes?${new URLSearchParams({ limit: '50', market })}`);
        const eps = [];
        for (const x of Array.isArray(body && body.items) ? body.items : []) {
          if (!x || typeof x.uri !== 'string' || !/^spotify:episode:[0-9A-Za-z]{10,40}$/.test(x.uri) || !text(x.name)) continue;
          eps.push({ id: x.uri, type: 'spotify://episode', title: text(x.name), sub: text(x.release_date || ''), thumb: image(x.images) || thumb || '', kind: 'track' });
        }
        groups.push({ kind: 'track', title: 'Episodes', items: eps });
      } else {
        // The top-tracks endpoint is gone; an artist is its albums and singles.
        // v2.9.221: Spotify answers 400 to parameters it no longer takes for this app (a smaller page limit since 2026), so the
        // request steps down to what it accepts; the working form is remembered. An artist page never fails for its album list.
        let albums = null;
        for (let i = artistAlbumsForm; i < ARTIST_ALBUM_FORMS.length; i += 1) {
          try {
            albums = await api(`/v1/artists/${id}/albums?${new URLSearchParams({ ...ARTIST_ALBUM_FORMS[i], ...(i < 2 ? { market } : {}) })}`);
            if (i !== artistAlbumsForm) { artistAlbumsForm = i; log.log(`[spotify-web] artist albums form=${i}`); }
            break;
          } catch (e) { if (!(e && e.status === 400)) throw e; }
        }
        groups.push({ kind: 'album', title: 'Albums', items: albumsOf(albums && albums.items) });
      }
      const out = groups.filter((g) => g.items.length);
      cache.set(k, { at: now(), groups: out });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      log.log(`[spotify-web] detail kind=${kind} groups=${out.length} ms=${now() - t0}`);
      return out;
    })().finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }

  // Spotify's own editorial playlists are hidden; everything else stays: his own, ones he collaborates on, and ones other people made
  // that he follows (a followed Christmas playlist is as much his as one he wrote).
  const SPOTIFY_OWNER = 'spotify';
  const notSpotify = (list) => (Array.isArray(list) ? list : []).filter((x) => x && !(x.owner && x.owner.id === SPOTIFY_OWNER));
  const ownedOnly = async (list) => notSpotify(list);

  // His playlists (own, collaborative, followed; not Spotify's), newest first as Spotify lists them: the same item shape as a search result. A 403 means the token lacks
  // playlist-read-private: it is remembered until he signs in again.
  async function myPlaylists() {
    if (!playlistsOk) throw new WebError('scope', 403);
    return rail('playlists', async () => {
      if (capOn('playlistModify')) await ensureMe();
      let body;
      try { body = await api(`/v1/me/playlists?${new URLSearchParams({ limit: '50' })}`); } catch (e) { if (e && e.status === 403) playlistsOk = false; throw e; }
      return shape({ playlists: { items: (await ownedOnly(body && body.items)).slice(0, 50) } }, 50).flatMap((g) => g.items);
    });
  }

  const plFlags = (kind, x) => {
    if (kind !== 'playlist' || !x) return {};
    const owned = !!(userId && x.owner && x.owner.id === userId);
    const collab = x.collaborative === true;
    return { ...(owned ? { owned: true } : {}), ...(collab ? { collab: true } : {}) };
  };

  async function ensureMe() {
    if (userId || meFailed) return userId;
    try {
      const body = await api('/v1/me');
      if (body && typeof body.id === 'string' && body.id) { userId = text(body.id, 80); if (refreshToken) save(); }
    } catch (e) { if (e && e.status === 403) meFailed = true; }
    return userId;
  }

  const item1 = (kind, x) => (x && typeof x.uri === 'string' && URI_ANY.test(x.uri) && text(x.name)
    ? { id: x.uri, type: `spotify://${kind}`, title: text(x.name), sub: text(kind === 'artist' ? '' : kind === 'playlist' ? (x.owner && x.owner.display_name) || '' : names(x.artists)), thumb: image(x.images), kind, ...plFlags(kind, x) } : null);

  // A track's album, for Go to Album on a song that came without one.
  async function trackAlbum(uri) {
    const m = /^spotify:track:([0-9A-Za-z]{10,40})$/.exec(String(uri || ''));
    if (!m) throw new WebError('bad_item');
    const k = `ta:${m[1]}`;
    const hit = cache.get(k);
    if (hit && now() - hit.at < META_MS) return hit.album;
    const b = await api(`/v1/tracks/${m[1]}?${new URLSearchParams({ market })}`);
    const album = albumOf(b && b.album);
    cache.set(k, { at: now(), album });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return album;
  }

  // His library rails from the Web API: -> items like a search result, or throws (scope 403 when the grant lacks it).
  const libraryReady = (id) => connected() && !!LIBRARY_SCOPES[id] && hasAll(LIBRARY_SCOPES[id]);
  async function library(id) {
    if (!LIBRARY_SCOPES[id]) throw new WebError('bad_item');
    if (!libraryReady(id)) throw new WebError('scope', 403);
    return rail(id, async () => {
      if (id === 'albums') {
        const b = await api(`/v1/me/albums?${new URLSearchParams({ limit: '50', market })}`);
        return albumsOf(((b && b.items) || []).map((x) => x && x.album));
      }
      if (id === 'artists') {
        const b = await api(`/v1/me/following?${new URLSearchParams({ type: 'artist', limit: '50' })}`);
        return (((b && b.artists && b.artists.items) || []).map((x) => item1('artist', x)).filter(Boolean));
      }
      const b = await api(`/v1/me/player/recently-played?${new URLSearchParams({ limit: '50' })}`);
      const pls = (libStore.get('playlists') || { items: [] }).items;
      const items = [];
      const seen = new Set();
      for (const e of (b && Array.isArray(b.items) ? b.items : [])) {
        const tr = e && e.track;
        const ctx = e && e.context && typeof e.context.uri === 'string' ? e.context : null;
        let it = null;
        if (ctx && ctx.type === 'playlist') it = pls.find((x) => x.id === ctx.uri) || null;
        if (!it && ctx && ctx.type === 'album' && tr) it = albumOf(tr.album);
        // v2.9.221: a track played from a playlist he has not saved keeps that playlist (from), for Music's Recently Played playlists.
        if (!it && tr) { it = tracksOf([tr])[0] || null; if (it && ctx && ctx.type === 'playlist') it = { ...it, from: ctx.uri }; }
        if (!it || seen.has(it.id)) continue;
        seen.add(it.id);
        items.push(it);
        if (items.length >= 30) break;
      }
      return items;
    });
  }

  // Is the track part of an album or playlist? Album tracks are matched by uri (or by the uri a relinked track came from);
  // a playlist is read one page deep, and a track past that page counts as inside because it cannot be disproved.
  async function inside(ctxUri, trackUri) {
    const m = URI.exec(ctxUri);
    if (!m || !trackUri) return true;
    const k = `in:${ctxUri}`;
    let hit = cache.get(k);
    if (!hit || now() - hit.at >= INSIDE_MS) {
      try {
        const playlist = m[1] === 'playlist';
        const qs = new URLSearchParams(playlist ? { limit: '50', market } : { limit: '50', market });
        const body = await api(playlist ? `/v1/playlists/${m[2]}/items?${qs}` : `/v1/albums/${m[2]}/tracks?${qs}`);
        const list = (body && Array.isArray(body.items) ? body.items : []).map((x) => (x && x.item !== undefined ? x.item : x && x.track !== undefined ? x.track : x)).filter(Boolean);
        hit = { at: now(), uris: new Set(list.flatMap((x) => [x.uri, x.linked_from && x.linked_from.uri]).filter(Boolean)), partial: !!body && Number(body.total) > list.length };
        cache.set(k, hit);
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      } catch { return true; }
    }
    return hit.uris.has(trackUri) || hit.partial;
  }

  // What is playing: { track, album, playlist, context, outside } with null for what is not known. The playback context
  // (currently-playing's context.uri) decides the album or playlist: a track that Spotify files under another album, as on a
  // compilation, still shows the album that was played. With no context there, `own` (the album or playlist this app started) is
  // used while the track is still inside it, and `outside` says it no longer is; with neither, the track's own album. A podcast
  // episode has no album. Short-lived cache: the popup asks on every tap of the art.
  async function nowPlaying(hint = '', own = '') {
    const uri = TRACK_URI.test(String(hint)) ? String(hint) : '';
    const ownUri = URI.test(String(own)) && URI.exec(String(own))[1] !== 'artist' ? String(own) : '';
    const k = `now:${uri}:${ownUri}`;
    const hit = cache.get(k);
    if (hit && now() - hit.at < NOW_MS) return hit.out;
    const out = { track: null, album: null, playlist: null, context: null, outside: false };
    let body = null;
    if (nowOk) {
      try { body = await api(`/v1/me/player/currently-playing?${new URLSearchParams({ market, additional_types: 'episode' })}`); } catch (e) { if (e && e.status === 403) nowOk = false; }
    }
    // With the scope, what is not playing is not shown: a paused or empty answer is nothing, never a remembered album or the entity's
    // old track. Without the scope there is no answer to trust, and the entity's track and the started context stand in.
    if (nowOk && !(body && body.is_playing !== false && body.item && typeof body.item === 'object')) {
      cache.set(k, { at: now(), out });
      return out;
    }
    const cur = body && body.item && typeof body.item === 'object' ? body.item : null;
    let own1 = null;
    if (cur && cur.type === 'episode') {
      out.track = null;
    } else if (cur) {
      out.track = item1('track', { ...cur, images: cur.album && cur.album.images, artists: cur.artists });
      own1 = item1('album', cur.album);
      out.album = own1;
    } else if (uri) {
      try {
        const t = await api(`/v1/tracks/${uri.split(':')[2]}?${new URLSearchParams({ market })}`);
        out.track = item1('track', { ...t, images: t && t.album && t.album.images });
        own1 = item1('album', t && t.album);
        out.album = own1;
      } catch { /* no album known */ }
    }
    let ctx = body && body.context && typeof body.context.uri === 'string' && (body.context.type === 'playlist' || body.context.type === 'album') && URI.test(body.context.uri) ? { type: body.context.type, uri: body.context.uri } : null;
    if (!ctx && ownUri) {
      const track = (cur && typeof cur.uri === 'string' ? cur.uri : '') || uri;
      if (cur && cur.type === 'episode') out.outside = true;
      else if (await inside(ownUri, track) || (own1 && own1.id === ownUri)) ctx = { type: URI.exec(ownUri)[1], uri: ownUri };
      else out.outside = true;
    }
    if (ctx) {
      out.context = ctx.type;
      const id = URI.exec(ctx.uri)[2];
      const art = cur && cur.album && cur.album.images;
      let info = null;
      const mk = `meta:${ctx.uri}`;
      const mh = cache.get(mk);
      if (mh && now() - mh.at < META_MS) info = mh.info;
      else {
        try { info = await api(ctx.type === 'playlist' ? `/v1/playlists/${id}?${new URLSearchParams({ fields: 'name,images,owner(display_name)' })}` : `/v1/albums/${id}?${new URLSearchParams({ market })}`); } catch { /* named below */ }
        if (info) { cache.set(mk, { at: now(), info }); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
      }
      if (ctx.type === 'playlist') out.playlist = item1('playlist', { uri: ctx.uri, name: (info && info.name) || 'Playlist', images: (info && info.images) || art, owner: info && info.owner });
      else out.album = item1('album', { uri: ctx.uri, name: (info && info.name) || (out.track ? out.track.title : 'Album'), images: (info && info.images) || art, artists: (info && info.artists) || [] });
    }
    cache.set(k, { at: now(), out });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return out;
  }

  // What is playing right now, for checking that a start ended on the requested item: { playing, uri, title, context, albumUri } or null
  // when it cannot be read. Nothing is cached.
  async function current() {
    if (!connected() || !nowOk) return null;
    let body;
    try { body = await api(`/v1/me/player/currently-playing?${new URLSearchParams({ market, additional_types: 'episode' })}`); } catch (e) { if (e && e.status === 403) nowOk = false; return null; }
    const it = body && body.item && typeof body.item === 'object' ? body.item : null;
    if (!it || typeof it.uri !== 'string') return { playing: false };
    return {
      playing: body.is_playing !== false, uri: it.uri, title: text(it.name), context: body.context && typeof body.context.uri === 'string' ? body.context.uri : '',
      albumUri: it.album && typeof it.album.uri === 'string' ? it.album.uri : '',
    };
  }

  // Spotify Connect: the devices the account can play to, and starting playback on one. A 403 on the list means the token lacks
  // user-read-playback-state (signed in before it was asked for): remembered until he signs in again.
  let playerOk = true;
  // Echo devices carry ids with '-' and '_' (…_amzn_1); letters and digits only dropped every Echo from the list.
  const DEVICE = /^[0-9A-Za-z_-]{8,128}$/;
  const ARTIST_ALBUM_FORMS = [{ include_groups: 'album,single', limit: '20' }, { include_groups: 'album,single', limit: '10' }, { include_groups: 'album,single' }, {}];
  let artistAlbumsForm = 0;
  const CONTEXT = /^spotify:(album|playlist|artist|show):[0-9A-Za-z]{10,40}$/;
  const PLAYABLE = /^spotify:(track|episode):[0-9A-Za-z]{10,40}$/;
  async function devices() {
    if (!playerOk) throw new WebError('scope', 403);
    let body;
    try { body = await api('/v1/me/player/devices', { priority: true }); } catch (e) { if (e && e.status === 403) playerOk = false; throw e; }
    const all = body && Array.isArray(body.devices) ? body.devices : [];
    for (const d of all) {
      if (!d || typeof d.name !== 'string') continue;
      const why = typeof d.id !== 'string' ? 'no-id' : !DEVICE.test(d.id) ? `id-shape len=${d.id.length}` : d.is_restricted ? 'restricted' : '';
      if (why) log.log(`[spotify-web] device dropped name="${text(d.name, 40)}" why=${why}`);
    }
    return all.filter((d) => d && typeof d.id === 'string' && DEVICE.test(d.id) && typeof d.name === 'string' && !d.is_restricted)
      .map((d) => ({ id: d.id, name: text(d.name, 80), active: d.is_active === true, volume: Number.isFinite(d.volume_percent) ? d.volume_percent : null }));
  }
  // What to play: a context (album, playlist, artist, show), optionally from one track of it, or tracks and episodes by uri.
  async function play(deviceId, what) {
    if (!DEVICE.test(String(deviceId))) throw new WebError('bad_item');
    const body = {};
    if (what && what.contextUri) {
      if (!CONTEXT.test(String(what.contextUri))) throw new WebError('bad_item');
      body.context_uri = what.contextUri;
      if (what.offsetUri) { if (!PLAYABLE.test(String(what.offsetUri))) throw new WebError('bad_item'); body.offset = { uri: what.offsetUri }; }
      else if (Number.isInteger(what.offsetIndex) && what.offsetIndex > 0 && what.offsetIndex < 10000) body.offset = { position: what.offsetIndex };
    } else if (what && Array.isArray(what.uris) && what.uris.length && what.uris.every((u) => PLAYABLE.test(String(u)))) {
      body.uris = what.uris.slice(0, 100);
      if (what.offsetUri && body.uris.includes(what.offsetUri)) body.offset = { uri: what.offsetUri };
    } else throw new WebError('bad_item');
    if (Number.isInteger(what.positionMs) && what.positionMs > 0 && what.positionMs < 86400000) body.position_ms = what.positionMs;
    await api(`/v1/me/player/play?${new URLSearchParams({ device_id: deviceId })}`, { method: 'PUT', body, priority: true });
  }
  async function transfer(deviceId, startPlaying = true) {
    if (!DEVICE.test(String(deviceId))) throw new WebError('bad_item');
    await api('/v1/me/player', { method: 'PUT', body: { device_ids: [deviceId], play: startPlaying }, priority: true });
  }

  // v2.9.219: the whole player in one read (device, item, progress, shuffle, repeat, context), for the Music screen. A 204 (no
  // active device) is { active: false }. Nothing is cached here; the caller keeps a short-lived copy.
  async function player({ priority = false } = {}) {
    if (!playerOk) throw new WebError('scope', 403);
    let body;
    try { body = await api(`/v1/me/player?${new URLSearchParams({ market, additional_types: 'episode' })}`, { priority }); } catch (e) { if (e && e.status === 403) playerOk = false; throw e; }
    if (!body || typeof body !== 'object' || !body.device) return { active: false };
    const d = body.device;
    const it = body.item && typeof body.item === 'object' ? body.item : null;
    const ep = it && it.type === 'episode';
    const item = it && typeof it.uri === 'string' && PLAYABLE.test(it.uri) ? {
      uri: it.uri, title: text(it.name, 120), sub: text(ep ? (it.show && it.show.name) || '' : names(it.artists), 120),
      album: text(ep ? '' : (it.album && it.album.name) || '', 120), albumUri: !ep && it.album && typeof it.album.uri === 'string' ? it.album.uri : '',
      art: image(ep ? it.images || (it.show && it.show.images) : it.album && it.album.images, 600), dur: Number.isFinite(it.duration_ms) ? it.duration_ms : 0,
    } : null;
    const ctx = body.context && typeof body.context.uri === 'string' ? { uri: body.context.uri, type: text(body.context.type, 20) } : null;
    return {
      active: true, playing: body.is_playing === true, pos: Number.isFinite(body.progress_ms) ? body.progress_ms : 0, at: now(),
      shuffle: body.shuffle_state === true, repeat: body.repeat_state === 'track' || body.repeat_state === 'context' ? body.repeat_state : 'off',
      device: { id: typeof d.id === 'string' ? d.id : '', name: text(d.name, 80), volume: Number.isFinite(d.volume_percent) ? d.volume_percent : null, volumeOk: d.supports_volume !== false },
      item, ctx,
    };
  }
  // Transport on the active device (or the given one). -> resolves, or throws a WebError (404 when there is no active device).
  const CONTROL = {
    pause: ['PUT', '/v1/me/player/pause'], resume: ['PUT', '/v1/me/player/play'], next: ['POST', '/v1/me/player/next'], previous: ['POST', '/v1/me/player/previous'],
  };
  async function control(cmd, value, deviceId = '') {
    const q = new URLSearchParams();
    if (deviceId) { if (!DEVICE.test(String(deviceId))) throw new WebError('bad_item'); q.set('device_id', deviceId); }
    let method; let p;
    if (CONTROL[cmd]) [method, p] = CONTROL[cmd];
    else if (cmd === 'seek' && Number.isInteger(value) && value >= 0 && value < 86400000) { method = 'PUT'; p = '/v1/me/player/seek'; q.set('position_ms', String(value)); }
    else if (cmd === 'shuffle' && typeof value === 'boolean') { method = 'PUT'; p = '/v1/me/player/shuffle'; q.set('state', String(value)); }
    else if (cmd === 'repeat' && ['off', 'context', 'track'].includes(value)) { method = 'PUT'; p = '/v1/me/player/repeat'; q.set('state', value); }
    else if (cmd === 'volume' && Number.isInteger(value) && value >= 0 && value <= 100) { method = 'PUT'; p = '/v1/me/player/volume'; q.set('volume_percent', String(value)); }
    else throw new WebError('bad_item');
    const qs = q.toString();
    await api(`${p}${qs ? `?${qs}` : ''}`, { method, priority: true });
  }
  // The name and art of a playlist, album or artist by uri, for "Playing from ...". Cached an hour; null when it cannot be read.
  async function contextInfo(uri) {
    const m = /^spotify:(playlist|album|artist|show):([0-9A-Za-z]{10,40})$/.exec(String(uri || ''));
    if (!m) return null;
    const mk = `meta:${uri}`;
    const mh = cache.get(mk);
    if (mh && now() - mh.at < META_MS && 'out' in mh) return mh.out;
    let info = null;
    const path = m[1] === 'playlist' ? `/v1/playlists/${m[2]}?${new URLSearchParams({ fields: 'name,images,owner(display_name)' })}`
      : m[1] === 'album' ? `/v1/albums/${m[2]}?${new URLSearchParams({ market })}` : m[1] === 'show' ? `/v1/shows/${m[2]}?${new URLSearchParams({ market })}` : `/v1/artists/${m[2]}`;
    try { info = await api(path); } catch { return null; }
    const out = info && text(info.name) ? { uri, kind: m[1] === 'show' ? 'podcast' : m[1], title: text(info.name, 120), sub: text(m[1] === 'playlist' ? (info.owner && info.owner.display_name) || '' : names(info.artists), 120), thumb: image(info.images, 300) } : null;
    cache.set(mk, { at: now(), out, info });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return out;
  }
  // His Liked Songs, newest first (one page), for the Music library. Needs user-library-read.
  async function likedSongs() {
    if (!hasAll(['user-library-read'])) throw new WebError('scope', 403);
    return rail('liked', async () => {
      const b = await api(`/v1/me/tracks?${new URLSearchParams({ limit: '50', market })}`);
      return tracksOf(b && b.items);
    });
  }
  // A stored library list as it is now, however old, or null. Lets the screen paint at once while a refresh runs.
  const peek = (id) => { const h = libStore.get(id); return h ? { at: h.at, items: h.items, fresh: now() - h.at < (LIB_TTL[id] || 3600e3) } : null; };
  const playerReady = () => connected() && playerOk;

  async function search(q) {
    const query = String(q || '');
    const k = query.toLowerCase();
    const hit = cache.get(k);
    if (hit && now() - hit.at < SEARCH_CACHE_MS) return hit.groups;
    if (inflight.has(k)) return inflight.get(k);
    const t0 = now();
    const p = (async () => {
      const qs = new URLSearchParams({ q: query, type: TYPES.map((t) => t[0]).join(','), limit: String(PER_TYPE), market });
      const raw = await api(`/v1/search?${qs}`);
      if (raw && raw.playlists && Array.isArray(raw.playlists.items)) raw.playlists = { ...raw.playlists, items: await ownedOnly(raw.playlists.items) };
      const groups = shape(raw);
      cache.set(k, { at: now(), groups });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      log.log(`[spotify-web] search len=${query.length} groups=${groups.length} ms=${now() - t0}`);
      return groups;
    })().finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }

  const SID = /^spotify:(track|album|artist|playlist):([0-9A-Za-z]{10,40})$/;
  function sid(uri, kind) {
    const m = SID.exec(String(uri || ''));
    if (!m || (kind && m[1] !== kind && !(Array.isArray(kind) && kind.includes(m[1])))) throw new WebError('bad_item');
    return { kind: m[1], id: m[2], uri: m[0] };
  }
  async function asWrite(cap, fn) {
    if (!capOn(cap)) throw new WebError('scope', 403);
    try { return await fn(); }
    catch (e) { if (e && e.status === 403) { markDenied(cap); throw new WebError('scope', 403); } throw e; }
  }

  async function createPlaylist(name) {
    const title = text(name, 100);
    if (!title) throw new WebError('bad_request');
    return asWrite('playlistModify', async () => {
      const body = await api('/v1/me/playlists', { method: 'POST', body: { name: title, public: false } });
      bust('me:playlists'); invalidate('playlists');
      await ensureMe();
      const it = item1('playlist', body);
      if (it) it.owned = true;
      return it;
    });
  }
  async function renamePlaylist(uri, name) {
    const title = text(name, 100);
    if (!title) throw new WebError('bad_request');
    const p = sid(uri, 'playlist');
    return asWrite('playlistModify', async () => {
      await api(`/v1/playlists/${p.id}`, { method: 'PUT', body: { name: title } });
      bust('me:playlists'); invalidate('playlists');
      bust(`d:${p.uri}`);
      return true;
    });
  }
  async function unfollowPlaylist(uri) {
    const p = sid(uri, 'playlist');
    return asWrite('playlistModify', async () => {
      await api(`/v1/playlists/${p.id}/followers`, { method: 'DELETE' });
      bust('me:playlists'); invalidate('playlists');
      bust(`d:${p.uri}`);
      return true;
    });
  }
  async function followPlaylist(uri) {
    const p = sid(uri, 'playlist');
    return asWrite('playlistModify', async () => {
      await api(`/v1/playlists/${p.id}/followers`, { method: 'PUT' });
      bust('me:playlists'); invalidate('playlists');
      return true;
    });
  }
  async function addToPlaylist(playlistUri, trackUri) {
    const p = sid(playlistUri, 'playlist');
    const tr = sid(trackUri, 'track');
    return asWrite('playlistModify', async () => {
      await api(`/v1/playlists/${p.id}/items`, { method: 'POST', body: { uris: [tr.uri] } });
      bust(`d:${p.uri}`);
      return true;
    });
  }
  async function removeFromPlaylist(playlistUri, trackUri) {
    const p = sid(playlistUri, 'playlist');
    const tr = sid(trackUri, 'track');
    return asWrite('playlistModify', async () => {
      await api(`/v1/playlists/${p.id}/items`, { method: 'DELETE', body: { tracks: [{ uri: tr.uri }] } });
      bust(`d:${p.uri}`);
      return true;
    });
  }

  async function containsMany(cap, pathFor, uris, kind) {
    const ids = [...new Set(uris.map((u) => sid(u, kind).id))];
    if (!ids.length) return {};
    if (!capOn(cap)) throw new WebError('scope', 403);
    const out = {};
    try {
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const body = await api(pathFor(chunk));
        const flags = Array.isArray(body) ? body : (body && Array.isArray(body[0]) ? body : []);
        chunk.forEach((id, n) => { out[id] = flags[n] === true; });
      }
    } catch (e) { if (e && e.status === 403) { markDenied(cap); throw new WebError('scope', 403); } throw e; }
    return out;
  }
  const containsTracks = (uris) => containsMany('libraryRead', (ids) => `/v1/me/tracks/contains?ids=${ids.join(',')}`, uris, 'track');
  const containsAlbums = (uris) => containsMany('libraryRead', (ids) => `/v1/me/albums/contains?ids=${ids.join(',')}`, uris, 'album');
  const containsArtists = (uris) => containsMany('followRead', (ids) => `/v1/me/following/contains?type=artist&ids=${ids.join(',')}`, uris, 'artist');

  async function saveTracks(uris, on) {
    const ids = uris.map((u) => sid(u, 'track').id);
    return asWrite('libraryModify', async () => {
      await api(`/v1/me/tracks?ids=${ids.join(',')}`, { method: on ? 'PUT' : 'DELETE' });
      return true;
    });
  }
  async function saveAlbums(uris, on) {
    invalidate('albums');
    const ids = uris.map((u) => sid(u, 'album').id);
    return asWrite('libraryModify', async () => {
      await api(`/v1/me/albums?ids=${ids.join(',')}`, { method: on ? 'PUT' : 'DELETE' });
      return true;
    });
  }
  async function followArtists(uris, on) {
    invalidate('artists');
    const ids = uris.map((u) => sid(u, 'artist').id);
    return asWrite('followModify', async () => {
      await api(`/v1/me/following?type=artist&ids=${ids.join(',')}`, { method: on ? 'PUT' : 'DELETE' });
      return true;
    });
  }

  const coolingDown = () => cooldownUntil > now();

  function status() {
    const on = connected();
    // v2.9.165: player = playback through the Web API is possible (signed in, the playback scopes granted, not refused with a 403).
    const player = on && playerOk && hasAll(['user-read-playback-state', 'user-modify-playback-state']);
    return { configured, connected: on, playlists: on && playlistsOk, player, caps: on ? capsOf() : { ...noneCaps }, need: on ? needOf() : [] };
  }

  return {
    configured, connected, start, callback, search, detail, myPlaylists, library, libraryReady, trackAlbum, nowPlaying, current, devices, play, transfer, playerReady, refresh, player, control, likedSongs, peek, rail, contextInfo,
    createPlaylist, renamePlaylist, unfollowPlaylist, followPlaylist, addToPlaylist, removeFromPlaylist,
    containsTracks, containsAlbums, containsArtists, saveTracks, saveAlbums, followArtists, ensureMe,
    status, forget, coolingDown, usage: usageReport,
  };
}

module.exports = { createSpotifyWeb, WebError, LIBRARY_SCOPES, SCOPES, EDIT_SCOPES, EDIT_SCOPE_LIST, STATE_TTL_MS, ACCOUNTS, API };
