'use strict';
// HTTP app: PIN gate, static PWA, JSON API, SSE push, and the Home Assistant proxy endpoints.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HaClient } = require('./ha');
const { Model } = require('./model');
const { validateServiceCall } = require('./services');
const { bulkTargets } = require('./bulk');
const { leavingPlan, verifyLeavingCode } = require('./leaving');
const { publicSettings } = require('./settings');
const { createLights, parseLights } = require('./lights');
const { createSecurity, parseSecurity } = require('./security');
const { createAudio, parseAudio, SPOTIFY, ISSUERS } = require('./audio');
const { artTarget, cleanQuery } = require('./spotify');
const { createSpotifyWeb } = require('./spotify-web');
const createGate = require('./gate.cjs');
const { createCameras } = require('./camera');
const { createRelay } = require('./relay');
const { rejectUpgrade } = require('./ws');
const { cleanRooms, loadRooms, cleanHomeRoom } = require('./rooms');
const { createLiveTv } = require('./livetv');
const { createP1s } = require('./p1s');
const { createSports } = require('./sports');
const { createLuma } = require('./luma');
const { createButtons } = require('./buttons');
const { createPlexLib } = require('./plex-lib');
const { createWeather } = require('./weather');
const { createLocation } = require('./location');
const TV = require('./tvs');
const TVC = require('./tvctl');
const { scalePngAsync } = require('./pngscale');
const { createSettings, roomCatalog, plateCandidates, cameraCatalog, climateCatalog } = require('./settings');
const { seedSettings } = require('./seed');
const { pathToFileURL } = require('url');
const { createGames } = require('./games');
const { createWledLive, hostOf: hostOfWled } = require('./wled-live');
const { createWallpaper } = require('./wallpaper');
const { createRoomImages, MAX_BYTES: ROOM_IMAGE_MAX } = require('./room-images');
const { createAppLogos, SEED_APPS, MAX_BYTES: APP_LOGO_MAX } = require('./app-logos');
const { createAppBackground, MAX_BYTES: APP_BG_MAX } = require('./app-background');
const { createWeatherBackgrounds, SLOTS: WX_BG_SLOTS } = require('./weather-backgrounds');
const { createNotifications } = require('./notifications');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

// v2.9.11: the page's CSS and modules are served under /v/<build>/ so no cache in front of the app (Cloudflare rewrites
// no-cache into a four-hour max-age) can pair a new module with an old stylesheet. Other builds' paths are 404.
// v2.9.12: the build is the version plus a hash of the CSS and modules, so a redeploy of the same version still moves the path.
const BUILD = (() => {
  const v = String(require('../package.json').version || '0').replace(/[^0-9A-Za-z.-]/g, '');
  try {
    const h = require('crypto').createHash('sha1');
    const walk = (d) => { for (const n of require('fs').readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const f = path.join(d, n.name); if (n.isDirectory()) walk(f); else if (/\.(css|js)$/.test(n.name)) h.update(n.name).update(require('fs').readFileSync(f)); } };
    for (const d of ['css', 'js']) walk(path.join(__dirname, '..', 'public', d));
    return `${v}-${h.digest('hex').slice(0, 8)}`;
  } catch { return v; }
})();
const VPATH = /^\/v\/([0-9A-Za-z.-]{1,40})(\/(?:css|js)\/.+)$/;

const REMOTE_PUBLIC = new Set(['/pin.html', '/css/pin.css', '/css/app-bg.css', '/js/pin.js', '/js/standalone.js', '/manifest.webmanifest']);
const REMOTE_PUBLIC_PREFIX = ['/icons/', '/fonts/'];

const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-src 'self' https://www.youtube-nocookie.com; font-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
// Game Day (/gd/) runs in a same-origin frame: its inline boot scripts, ESPN images and hls.js worker need a wider policy,
// and only SmartHome itself may frame it.
const GD_CSP = "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";
const MAX_IMAGE = 6 * 1024 * 1024;
const HOST_OK = /^[a-z0-9.\-[\]:]{1,80}$/i;

// WebSocket (the camera signaling relay) is named explicitly because Safari does not match 'self' for ws:.
const cspFor = (req) => {
  const host = String(req.headers.host || '');
  return HOST_OK.test(host) ? CSP.replace("connect-src 'self'", `connect-src 'self' ws://${host} wss://${host}`) : CSP;
};

function createApp(opts = {}) {
  const log = opts.log || console;
  const publicDir = path.resolve(opts.publicDir || path.join(__dirname, '..', 'public'));
  const gate = opts.gate || createGate({
    pin: opts.pin, secret: opts.secret, hosts: opts.hosts || [], cookieName: 'sh_session',
  });
  const ha = opts.ha || new HaClient({ url: opts.haUrl, token: opts.haToken, log, ...(opts.haOptions || {}) });
  const model = new Model();
  const rooms = opts.rooms ? cleanRooms(opts.rooms) : loadRooms(undefined, log);
  const homeRoom = cleanHomeRoom(opts.homeRoom);
  const security = createSecurity({ ha, log });
  const lights = createLights({ ha, log, groupEntity: opts.lightsGroup || '', ...(opts.lightsOptions || {}) });
  const spotifyWeb = createSpotifyWeb({ log, ...(opts.spotifyWeb || {}) });
  const audio = createAudio({ ha, log, nowContext: () => nowContext(), onContext: (uri) => { ownContext = uri; }, webPlayer: spotifyWeb, ...(opts.harmony ? { harmony: opts.harmony } : {}), ...(opts.audioOptions || {}) });
  const callbackPath = (() => { try { return new URL((opts.spotifyWeb || {}).redirectUri).pathname; } catch { return '/api/spotify/callback'; } })();
  const cameras = createCameras({ ha, model, log });
  const sports = opts.sports || createSports({ base: opts.sportsUrl || process.env.SPORTS_URL || 'http://192.168.1.62:5090', log });
  const p1s = opts.p1s || createP1s({ base: opts.p1sUrl || process.env.P1S_URL || (opts.mock ? 'http://127.0.0.1:9' : 'http://192.168.1.62:5080'), log, ...(opts.p1sFetch ? { fetchImpl: opts.p1sFetch } : {}) });
  const livetv = opts.livetv || createLiveTv({ base: opts.liveTvUrl || process.env.LIVE_TV_URL || 'http://192.168.1.62:5095', log });
  // Fixture mode (opts.mock) without a data folder gets a fresh temporary one, so a test stack never seeds another's rooms.
  const dataDir = opts.dataDir || process.env.DATA_DIR || (opts.mock ? fs.mkdtempSync(path.join(os.tmpdir(), 'smarthome-mock-')) : path.join(__dirname, '..', 'data'));
  const plex = opts.plex || createPlexLib({
    url: opts.plexUrl || process.env.PLEX_URL || '',
    token: opts.plexToken != null ? opts.plexToken : (process.env.PLEX_TOKEN || ''),
    cacheDir: path.join(dataDir, 'plex-cache'),
    log,
    warm: true,
  });
  const luma = opts.luma || createLuma({ base: opts.lumaUrl || process.env.LUMA_URL || 'http://192.168.1.62:5002', key: opts.lumaKey != null ? opts.lumaKey : process.env.LUMA_API_KEY || '', log, warm: true, plex });
  const relay = createRelay({ ha, cameras, log, ...(opts.relayOptions || {}) });
  const weather = opts.weather || createWeather({ ha, log, ...(opts.weatherOptions || {}) });
  const location = opts.location || createLocation({ ha, log, dataDir, fetch: opts.locationFetch });
  const settings = opts.settings || createSettings({ log, dataDir });
  // Seasonal Home wallpaper from Unsplash (lib/wallpaper.js). The key comes from .env or Settings; clients only ever see a masked form.
  const roomImages = opts.roomImages || createRoomImages({ dataDir });
  const appLogos = opts.appLogos || createAppLogos({ dataDir });
  const appBackground = opts.appBackground || createAppBackground({ dataDir });
  const weatherBackgrounds = opts.weatherBackgrounds || createWeatherBackgrounds({ dataDir });
  let appLogoMap = null;
  const appKeyOf = (...names) => (appLogoMap ? appLogoMap.appKeyFor(...names) : '');
  const wallpaper = opts.wallpaper || createWallpaper({ dataDir, envKey: opts.unsplashKey !== undefined ? opts.unsplashKey : process.env.UNSPLASH_ACCESS_KEY, trigger: !opts.mock, log });
  const notifications = opts.notifications || createNotifications({ dataDir, plex, log });
  let notifyTimer = 0;
  const applyWeatherPref = (st) => {
    if (weather && typeof weather.setPreferred === 'function') weather.setPreferred(st && st.weather && st.weather.entity);
  };
  const stubGamesFetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const games = opts.games || createGames({ log, fetchImpl: opts.gamesFetch || (opts.mock ? stubGamesFetch : undefined) });
  applyWeatherPref(settings.get());
  const buttons = opts.buttons || createButtons({ ha, settings, luma, plex, log });
  // The panel's own room and camera rules (ES modules in public/js), used to seed Settings from what the panel shows today.
  let panelRules = null;
  const panelRulesReady = Promise.all([
    import(pathToFileURL(path.join(publicDir, 'js', 'rooms.js')).href),
    import(pathToFileURL(path.join(publicDir, 'js', 'layout.js')).href),
    import(pathToFileURL(path.join(publicDir, 'js', 'room-media.js')).href),
  ]).then(([R, L, M]) => { panelRules = { R, L, M }; }).catch((e) => log.warn(`[settings] panel rules unavailable (${e && e.message ? 'error' : 'unknown'})`));
  function maybeSeed() {
    if (opts.seedSettings === false) return;
    if (!ha.connected && !opts.mock) return;
    const st = settings.get();
    if (!panelRules) { panelRulesReady.then(() => { if (panelRules) maybeSeed(); }); return; }
    if (!(ha.registries && ha.registries.areas && ha.registries.areas.length)) return;
    let next;
    try { next = seedSettings(st, model.built || {}, rooms, panelRules.R, panelRules.L); } catch (e) { log.warn(`[settings] seeding failed (${e && e.message ? e.message : 'error'})`); return; }
    if (!next) return;
    try {
      const firstV3 = !(st.rooms && st.rooms.v3 === true) && next.rooms && next.rooms.v3 === true;
      const saved = settings.save(next);
      if (firstV3) log.log(`[settings] rooms panel lists seeded for ${Object.keys(saved.rooms.config || {}).length} rooms`);
      log.log(`[settings] seeded rooms (${Object.keys(saved.rooms.entities).length}) and cameras (${saved.cameras.order.length}) from Home Assistant`);
      broadcast('settings', { settings: publicSettings(saved) });
    } catch (e) { log.warn(`[settings] could not save seeded settings (${e.code || e.message})`); }
  }
  const started = Date.now();
  const clients = new Set();
  let rev = 0;
  let rebuildTimer = null;
  let gamesTimer = 0;
  let lastGames = '';
  const gamesTickOn = opts.gamesTick !== false;

  const status = () => ({ connected: ha.connected, mock: !!opts.mock });
  const sunMode = () => {
    const sun = ha.states.get('sun.sun');
    return sun && sun.state === 'below_horizon' ? 'night' : 'day';
  };
  let mode = 'day';
  // A name typed in Settings > TVs replaces a TV's own name. Plex clients are renamed where the Plex session is read (tvNamed);
  // a Home Assistant media_player is renamed in the state the pages read.
  const tvNames = () => (settings.get().tvs && settings.get().tvs.names) || {};
  const tvNamed = (r) => {
    if (!r) return r;
    const names = tvNames();
    const n = r.now;
    const nm = n && n.tv ? names[n.tv] : '';
    const out = nm ? { ...r, now: { ...n, room: nm } } : r;
    if (!Array.isArray(r.episodes)) return out;
    return { ...out, episodes: r.episodes.map((e) => (e && e.tv && names[e.tv] ? { ...e, room: names[e.tv] } : e)) };
  };
  const withTvNames = (m) => {
    const names = tvNames();
    const ids = Object.keys(names).filter((id) => id.startsWith('media_player.') && m.entities && m.entities[id]);
    if (!ids.length) return m;
    const entities = { ...m.entities };
    for (const id of ids) entities[id] = { ...entities[id], name: names[id], ...(entities[id].full ? { full: names[id] } : {}) };
    return { ...m, entities };
  };
  const snapshot = () => { const { group, members } = lights.resolve(); const m = withTvNames(model.snapshot()); return { rev, ha: status(), mode, ...m, config: { ...m.config, rooms, homeRoom }, lights: { group, members }, settings: publicSettings(settings.get()) }; };

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) { try { c.write(frame); } catch { clients.delete(c); } }
  }
  function armGames(ttl) {
    clearTimeout(gamesTimer);
    gamesTimer = 0;
    if (!gamesTickOn) return;
    const wait = Math.max(8000, Math.min(Number(ttl) || 600000, 600000));
    gamesTimer = setTimeout(() => { tickGames(); }, wait);
  }
  async function tickGames(force) {
    if (!gamesTickOn && !force) return;
    try {
      const payload = { ok: true, ...(await games.cards(settings.get())) };
      const json = JSON.stringify(payload);
      if (force || json !== lastGames) {
        lastGames = json;
        broadcast('games', payload);
      }
      armGames(payload.ttl);
    } catch {
      armGames(30000);
    }
  }
  function scheduleSnapshot() {
    if (rebuildTimer) return;
    rebuildTimer = setTimeout(() => { rebuildTimer = null; rev += 1; broadcast('snapshot', snapshot()); }, 150);
  }

  const discoverCameras = (p = cameras.discover()) => p.catch((e) => log.warn(`[cam] probe failed: ${ha.redact(e && e.message)}`));

  function syncMode() {
    const next = sunMode();
    if (next === mode) return;
    mode = next;
    broadcast('mode', { mode });
  }

  ha.on('ready', () => {
    mode = sunMode();
    model.setStates([...ha.states.values()]);
    model.setRegistries(ha.registries);
    model.setConfig(ha.config);
    model.rebuild();
    cameras.reset();
    rev += 1;
    broadcast('snapshot', snapshot());
    discoverCameras();
    maybeSeed();
  });
  ha.on('registry', () => {
    model.setRegistries(ha.registries);
    model.rebuild();
    scheduleSnapshot();
    discoverCameras();
    maybeSeed();
  });
  // After the Garage Main light comes on, WLED's Preset select often stays "unknown" until it is re-read. A few
  // read-only get_state pulls (no service calls) pick up the current option and push it to the room over SSE.
  const GARAGE_ID = 'light.garage';
  const GARAGE_PRESET = 'select.garage_preset';
  let garagePresetRefresh = 0;
  function garageMasterId() {
    const g = model.built.entities[GARAGE_ID];
    return (g && g.main) || GARAGE_ID;
  }
  function scheduleGaragePresetRefresh() {
    const attempt = ++garagePresetRefresh;
    const delays = [400, 1500, 3500];
    const pull = (i) => {
      setTimeout(() => {
        if (attempt !== garagePresetRefresh) return;
        const master = model.built.entities[garageMasterId()];
        if (!master || master.state !== 'on') return;
        ha.refreshState(GARAGE_PRESET).then((st) => {
          if (attempt !== garagePresetRefresh) return;
          const ok = st && typeof st.state === 'string' && st.state.trim() && st.state !== 'unknown' && st.state !== 'unavailable';
          if (!ok && i + 1 < delays.length) pull(i + 1);
        }).catch((e) => { log.warn(`[xmas] garage preset refresh failed (${e && e.code ? e.code : 'error'})`); });
      }, delays[i]);
    };
    pull(0);
  }
  ha.on('state', ({ entity_id: id, new_state: ns }) => {
    if (id === 'sun.sun') syncMode();
    const prev = model.built.entities[id];
    const r = model.applyChange(id, ns);
    if (r.type === 'update') {
      broadcast('state', r.view);
      if (r.view.domain === 'camera' && prev && prev.state === 'unavailable' && r.view.state !== 'unavailable') discoverCameras(cameras.recovered(id));
      if (id === garageMasterId() && r.view.state === 'on' && (!prev || prev.state !== 'on')) scheduleGaragePresetRefresh();
    } else if (r.type === 'rebuild') {
      scheduleSnapshot();
      discoverCameras();
      const view = model.built.entities[id];
      if (id === garageMasterId() && view && view.state === 'on' && (!prev || prev.state !== 'on')) scheduleGaragePresetRefresh();
    }
  });
  ha.on('status', () => broadcast('conn', status()));

  const sendJson = (res, code, obj, headers) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...headers });
    res.end(body);
  };

  function readJson(req, limit = 4096) {
    return new Promise((resolve, reject) => {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.startsWith('application/json')) { reject(Object.assign(new Error('type'), { status: 415 })); return; }
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { if (size - c.length <= limit) reject(Object.assign(new Error('large'), { status: 413 })); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(Object.assign(new Error('json'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; }
  };

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); res.end(); return; }
    if (rel === '/') rel = '/index.html';
    if (rel === '/settings' || rel === '/settings/') rel = '/settings.html';
    if (rel === '/index.html') { serveIndex(req, res); return; }
    let versioned = false;
    if (rel.startsWith('/v/')) {
      const vm = rel.match(VPATH);
      if (!vm || vm[1] !== BUILD) { res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('Not found'); return; }
      rel = vm[2]; versioned = true;
    }
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir + path.sep) || rel.includes('\0')) { res.writeHead(404); res.end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
      const ext = path.extname(file).toLowerCase();
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      const immutable = rel.startsWith('/fonts/') || rel.startsWith('/icons/');
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : immutable ? 'public, max-age=86400' : 'no-cache',
        ETag: etag,
      };
      if (rel === '/sw.js') headers['Service-Worker-Allowed'] = '/';
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
  }

  function serveIndex(req, res) {
    fs.readFile(path.join(publicDir, 'index.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
      const body = Buffer.from(html.replace(/<html\b([^>]*)>/, `<html$1 data-mode="${mode}" data-build="${BUILD}">`)
        .replace('href="/css/app-bg.css"', `href="/v/${BUILD}/css/app-bg.css"`).replace('href="/css/app.css"', `href="/v/${BUILD}/css/app.css"`).replace('href="/css/control-panel.css"', `href="/v/${BUILD}/css/control-panel.css"`).replace('href="/css/idle-stack.css"', `href="/v/${BUILD}/css/idle-stack.css"`).replace('src="/js/app.js"', `src="/v/${BUILD}/js/app.js"`), 'utf8');
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  }

  // Live LED peek of the Garage controller: one shared read-only websocket, open only while a viewer is connected (lib/wled-live.js).
  const wledLive = createWledLive({ resolveHost: () => hostOfWled(ha.registries, 'light.garage'), log });
  function handleWledLive(req, res) { wledLive.attach(req, res); }

  async function handleWallpaper(req, res, pathname) {
    const st = settings.get();
    const cfg = st.wallpaper || { on: true, scrim: 55 };
    if (req.method === 'GET' && pathname === '/api/wallpaper') {
      const cur = cfg.on === false ? null : await wallpaper.current();
      sendJson(res, 200, cur
        ? { ok: true, on: true, url: `/api/wallpaper/img/${cur.id}.jpg`, theme: cur.theme, credit: cur.name, scrim: cfg.scrim, next: wallpaper.msToNextSlot() }
        : { ok: true, on: false, next: wallpaper.msToNextSlot() }, { 'Cache-Control': 'no-store' });
      return;
    }
    let m;
    if (req.method === 'GET' && (m = /^\/api\/wallpaper\/img\/([A-Za-z0-9_-]+)\.jpg$/.exec(pathname))) {
      const file = wallpaper.imageFile(m[1]);
      if (!file) { sendJson(res, 404, { ok: false }); return; }
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400, immutable' });
      res.end(buf);
      wallpaper.shown(m[1]).catch(() => {});
      return;
    }
    if (req.method === 'POST' && (pathname === '/api/wallpaper/test' || pathname === '/api/wallpaper/key')) {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      let body;
      try { body = await readJson(req, 4096); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }); return; }
      const k = body && typeof body.key === 'string' ? body.key : '';
      if (pathname === '/api/wallpaper/test') { sendJson(res, 200, { ok: true, ...(await wallpaper.test(k)) }); return; }
      const r = wallpaper.setKey(k);
      sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, hasKey: r.hasKey, masked: r.masked, source: r.source } : { ok: false, error: r.error }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, 404, { ok: false });
  }

  // v2.9.192: room photos picked in Settings. GET list, GET one (cache-busted by ?v=), PUT a JPEG, DELETE back to the default.
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { if (size - c.length <= limit) reject(Object.assign(new Error('large'), { status: 413 })); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async function handleRoomImages(req, res, pathname) {
    if (req.method === 'GET' && pathname === '/api/room-images') {
      sendJson(res, 200, { ok: true, images: roomImages.list() }, { 'Cache-Control': 'no-store' });
      return;
    }
    const m = /^\/api\/room-images\/([a-z0-9_]{1,60})(\.jpg)?$/.exec(pathname);
    if (!m) { sendJson(res, 404, { ok: false }); return; }
    const key = m[1];
    if (req.method === 'GET' && m[2]) {
      const f = roomImages.path(key);
      if (!f) { sendJson(res, 404, { ok: false }); return; }
      const buf = fs.readFileSync(f);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      res.end(buf);
      return;
    }
    if ((req.method === 'PUT' || req.method === 'DELETE') && !m[2]) {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      if (req.method === 'DELETE') { sendJson(res, 200, { ok: true, images: (roomImages.reset(key), roomImages.list()) }, { 'Cache-Control': 'no-store' }); return; }
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('image/jpeg')) { sendJson(res, 415, { ok: false, error: 'Not a JPEG image' }); return; }
      let body;
      try { body = await readBody(req, ROOM_IMAGE_MAX); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Image too large' }); return; }
      const r = roomImages.save(key, body);
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      sendJson(res, 200, { ok: true, images: roomImages.list() }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, 405, { ok: false });
  }


  // v2.9.195: Settings > App Logos. GET list (custom logos + the app list: the seed apps plus app names seen on media players),
  // GET <key>.<ext> serves a custom logo, PUT / DELETE <key> upload / reset (same-origin only).
  async function handleAppLogos(req, res, pathname) {
    if (!appLogoMap) { try { appLogoMap = await import(pathToFileURL(path.join(publicDir, 'js', 'app-logos.js')).href); } catch { appLogoMap = null; } }
    if (req.method === 'GET' && pathname === '/api/app-logos') {
      const apps = SEED_APPS.map(([key, name]) => ({ key, name }));
      const seen = new Set(apps.map((a) => a.key));
      const ents = (model.built && model.built.entities) || {};
      for (const [id, v] of Object.entries(ents)) {
        if (!id.startsWith('media_player.') || id.startsWith('media_player.plex_') || !v) continue;
        const a = v.attrs || {};
        const raw = typeof a.app_name === 'string' && a.app_name.trim() ? a.app_name.trim() : '';
        const key = appKeyOf(raw, typeof a.app_id === 'string' ? a.app_id : '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const name = raw && !/^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(raw) ? raw : key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        apps.push({ key, name });
      }
      sendJson(res, 200, { ok: true, logos: appLogos.list(), apps }, { 'Cache-Control': 'no-store' });
      return;
    }
    const m = /^\/api\/app-logos\/([a-z0-9_]{1,40})(?:\.(png|jpg|webp))?$/.exec(pathname);
    if (!m) { sendJson(res, 404, { ok: false }); return; }
    const key = m[1];
    if (req.method === 'GET' && m[2]) {
      const f = appLogos.fileOf(key);
      if (!f || f.ext !== m[2]) { sendJson(res, 404, { ok: false }); return; }
      const buf = fs.readFileSync(f.file);
      res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      res.end(buf);
      return;
    }
    if ((req.method === 'PUT' || req.method === 'DELETE') && !m[2]) {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      if (req.method === 'DELETE') { sendJson(res, 200, { ok: true, logos: (appLogos.reset(key), appLogos.list()) }, { 'Cache-Control': 'no-store' }); return; }
      let body;
      try { body = await readBody(req, APP_LOGO_MAX); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Image too large' }); return; }
      const r = appLogos.save(key, body);
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      sendJson(res, 200, { ok: true, logos: appLogos.list() }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, 405, { ok: false });
  }

  // v2.9.196: Settings > App Background. GET /api/app-background tells whether a custom picture is set (and its cache-busting URL),
  // GET /api/app-background/background.<ext> serves it, PUT / DELETE upload / reset it (same-origin only).
  const appBgUrl = (i) => (i && i.custom ? `/api/app-background/background.${i.ext}?v=${i.v}` : '');
  async function handleAppBackground(req, res, pathname) {
    if (req.method === 'GET' && pathname === '/api/app-background') {
      const i = appBackground.info();
      sendJson(res, 200, { ok: true, custom: !!i.custom, url: appBgUrl(i), v: i.v || '' }, { 'Cache-Control': 'no-store' });
      return;
    }
    const m = /^\/api\/app-background\/background\.(png|jpg|webp)$/.exec(pathname);
    if (m && req.method === 'GET') {
      const f = appBackground.fileOf(m[1]);
      if (!f) { sendJson(res, 404, { ok: false }); return; }
      const buf = fs.readFileSync(f.file);
      res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      res.end(buf);
      return;
    }
    if (pathname === '/api/app-background' && (req.method === 'PUT' || req.method === 'DELETE')) {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      if (req.method === 'DELETE') { appBackground.reset(); sendJson(res, 200, { ok: true, custom: false, url: '', v: '' }, { 'Cache-Control': 'no-store' }); return; }
      let body;
      try { body = await readBody(req, APP_BG_MAX); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Image too large' }); return; }
      const r = appBackground.save(body);
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      sendJson(res, 200, { ok: true, custom: true, url: appBgUrl(r), v: r.v }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, m || pathname === '/api/app-background' ? 405 : 404, { ok: false });
  }

  // v2.9.216: Settings > Weather Backgrounds. GET /api/weather-backgrounds lists the slots and the ones with an upload (with cache-busting URLs),
  // GET /api/weather-backgrounds/<slot>.<ext> serves one, PUT / DELETE /api/weather-backgrounds/<slot> upload / reset it (same-origin only).
  const wxBgUrl = (slot, i) => `/api/weather-backgrounds/${slot}.${i.ext}?v=${i.v}`;
  function wxBgList() {
    const custom = {};
    for (const [slot, i] of Object.entries(weatherBackgrounds.all())) custom[slot] = { url: wxBgUrl(slot, i), v: i.v };
    return { ok: true, slots: WX_BG_SLOTS, custom };
  }
  async function handleWeatherBackgrounds(req, res, pathname) {
    if (req.method === 'GET' && pathname === '/api/weather-backgrounds') { sendJson(res, 200, wxBgList(), { 'Cache-Control': 'no-store' }); return; }
    const m = /^\/api\/weather-backgrounds\/([a-z]+-(?:day|night))\.(png|jpg|webp)$/.exec(pathname);
    if (m && req.method === 'GET') {
      const f = weatherBackgrounds.fileOf(m[1], m[2]);
      if (!f) { sendJson(res, 404, { ok: false }); return; }
      const buf = fs.readFileSync(f.file);
      res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      res.end(buf);
      return;
    }
    const w = /^\/api\/weather-backgrounds\/([a-z]+-(?:day|night))$/.exec(pathname);
    if (w && (req.method === 'PUT' || req.method === 'DELETE')) {
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      if (!WX_BG_SLOTS.includes(w[1])) { sendJson(res, 404, { ok: false, error: 'Unknown slot' }); return; }
      if (req.method === 'DELETE') { weatherBackgrounds.reset(w[1]); sendJson(res, 200, { ok: true, slot: w[1], custom: false, url: '', v: '' }, { 'Cache-Control': 'no-store' }); return; }
      let body;
      try { body = await readBody(req, APP_BG_MAX); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Image too large' }); return; }
      const r = weatherBackgrounds.save(w[1], body);
      if (!r.ok) { sendJson(res, r.status, { ok: false, error: r.error }); return; }
      sendJson(res, 200, { ok: true, slot: w[1], custom: true, url: wxBgUrl(w[1], r), v: r.v }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, m || w || pathname === '/api/weather-backgrounds' ? 405 : 404, { ok: false });
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
    req.on('close', () => { clearInterval(beat); clients.delete(res); });
  }

  async function handleService(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const v = validateServiceCall(body, (id) => model.has(id));
    if (!v.ok) { sendJson(res, v.status, { ok: false, error: v.error }); return; }
    if (v.entityId === SPOTIFY && v.service === 'select_source') {
      const list = ((ha.states.get(SPOTIFY) || {}).attributes || {}).source_list;
      if (!Array.isArray(list) || !list.includes(v.payload.source)) { sendJson(res, 400, { ok: false, error: 'Invalid data' }); return; }
    }
    if (v.domain === 'media_player' && (v.service === 'media_pause' || v.service === 'media_play_pause') && audio.transferActive() && (v.entityId === SPOTIFY || ISSUERS.includes(v.entityId))) {
      (log.info || log.log || (() => {})).call(log, `[audio] ${v.service} target=${v.entityId} blocked: a start is in progress`);
      sendJson(res, 409, { ok: false, error: 'Starting' });
      return;
    }
    if (v.domain === 'media_player' && (v.service === 'media_play' || v.service === 'media_play_pause') && ((ha.states.get(v.entityId) || {}).state !== 'playing') && typeof audio.readyReceiverFor === 'function') {
      try { await audio.readyReceiverFor(v.entityId, 'resume'); } catch (e) { log.warn(`[audio] receiver before resume failed: ${ha.redact(e.message)}`); }
    }
    const pausing = v.domain === 'media_player' && (v.service === 'media_pause' || (v.service === 'media_play_pause' && (ha.states.get(v.entityId) || {}).state === 'playing'));
    try {
      const t0 = Date.now();
      await ha.callService(v.domain, v.service, v.payload);
      if (pausing && typeof audio.restAfterPause === 'function') { try { await audio.restAfterPause(v.entityId); } catch (e) { log.warn(`[audio] receiver after pause failed: ${ha.redact(e.message)}`); } }
      const ms = Date.now() - t0;
      (log.info || log.log || (() => {})).call(log, `[svc] ${v.domain}.${v.service} ${v.entityId} ha=${ms}ms`);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      log.warn(`[svc] ${v.domain}.${v.service} ${v.entityId} failed: ${ha.redact(e.message)}`);
      sendJson(res, e.status === 503 ? 503 : 502, { ok: false, error: 'Home Assistant request failed' });
    }
  }

  const bulkBusy = new Map();

  // Turns off what a scope names and is currently on. A second tap while one is running joins it instead of starting another.
  async function handleBulkOff(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const scope = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 ? body.scope : undefined;
    const targets = typeof scope === 'string' ? bulkTargets(scope, model.built.entities) : null;
    if (!targets) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    if (!bulkBusy.has(scope)) {
      const run = (async () => {
        const jobs = targets.flatMap((t) => t.ids.map((id) => ha.callService(t.domain, 'turn_off', { entity_id: id })));
        const done = await Promise.allSettled(jobs);
        return { count: jobs.length, failed: done.filter((d) => d.status === 'rejected').length };
      })().finally(() => { setTimeout(() => bulkBusy.delete(scope), 800).unref(); });
      bulkBusy.set(scope, run);
    }
    const r = await bulkBusy.get(scope);
    if (r.failed) log.warn(`[svc] bulk off ${scope}: ${r.failed} of ${r.count} failed`);
    sendJson(res, r.failed && r.failed === r.count ? 502 : 200, { ok: !r.failed || r.failed < r.count, count: r.count });
  }

  // v2.9.174: Leaving. The keypad code is checked here (never on the client). No code set, a missing
  // body, or the wrong four digits: nothing is sent to Home Assistant. 403 is used for a bad code so
  // the remote-PIN 401 path is not confused with it.
  let leavingRun = null;
  let leavingFails = 0;
  let leavingLockUntil = 0;
  async function handleLeaving(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req, 256); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'code')) {
      sendJson(res, 400, { ok: false, error: 'Invalid request' }); return;
    }
    if (Date.now() < leavingLockUntil) { sendJson(res, 403, { ok: false }); return; }
    const leaving = settings.get().leaving || {};
    if (!verifyLeavingCode(typeof body.code === 'string' ? body.code : '', leaving)) {
      leavingFails += 1;
      if (leavingFails >= 5) { leavingLockUntil = Date.now() + 15000; leavingFails = 0; }
      sendJson(res, 403, { ok: false }); return;
    }
    leavingFails = 0;
    const list = leaving.entities || [];
    if (!list.length) { sendJson(res, 200, { ok: true, count: 0, empty: true }); return; }
    if (!leavingRun) {
      const plan = leavingPlan(list, model.built.entities);
      leavingRun = (async () => {
        const done = await Promise.allSettled(plan.map((p) => ha.callService(p.domain, p.service, { entity_id: p.id })));
        return { count: plan.length, failed: done.filter((d) => d.status === 'rejected').length };
      })().finally(() => { setTimeout(() => { leavingRun = null; }, 1500).unref(); });
    }
    const r = await leavingRun;
    (log.info || log.log || (() => {})).call(log, `[svc] leaving ${r.count} sent, ${r.failed} failed`);
    sendJson(res, r.failed && r.failed === r.count ? 502 : 200, { ok: !r.failed || r.failed < r.count, count: r.count, failed: r.failed });
  }

  // Music: an action and room ids in, fixed command templates out (lib/audio.js). Nothing free-form reaches Home Assistant.
  async function handleAudio(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const r = parseAudio(body);
    if (!r) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    const out = await audio.handle(r);
    sendJson(res, out.ok ? 200 : out.status, out.ok ? { ok: true, ...(out.playing ? { playing: true } : {}) } : { ok: false, error: out.error });
  }

  // The Lights group: an action and a number in, light.turn_on or light.turn_off on the group or its members out.
  async function handleLights(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const r = parseLights(body);
    if (!r) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    const out = await lights.handle(r);
    sendJson(res, out.ok ? 200 : out.status, out.ok ? { ok: true } : { ok: false, error: out.error });
  }

  // Lock, unlock, arm, disarm. The code, when given, goes to Home Assistant in the one call and is never kept or logged.
  async function handleSecurity(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req, 512); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const r = parseSecurity(body);
    if (!r) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    const out = await security.handle(r);
    sendJson(res, out.ok ? 200 : out.status, out.ok ? { ok: true } : { ok: false, error: out.error }, { 'Cache-Control': 'no-store' });
  }

  async function pipeImage(res, upstream, cache) {
    const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!upstream.ok || !type.startsWith('image/')) { await upstream.arrayBuffer().catch(() => null); res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end(); return; }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > MAX_IMAGE) { res.writeHead(502); res.end(); return; }
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': cache,
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  }

  async function handleCamera(res, id) {
    if (!cameras.isCamera(id)) { sendJson(res, 404, { ok: false, error: 'Not found' }); return; }
    try {
      const { buf, type } = await cameras.fetchStill(id);
      if (cameras.placeholderReason(id)) { sendJson(res, 404, { ok: false, error: 'No still image' }); return; }
      res.writeHead(200, {
        'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff',
      });
      res.end(buf);
    } catch { res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end(); }
  }

  async function handleCameraInfo(res, id) {
    if (!cameras.isCamera(id)) { sendJson(res, 404, { ok: false, error: 'Not found' }); return; }
    try { sendJson(res, 200, { ok: true, ...(await cameras.info(id)) }); } catch (e) {
      log.warn(`[cam] ${id} info failed: ${ha.redact(e && e.message)}`);
      sendJson(res, 200, { ok: true, id, modes: [], reason: 'ha_unavailable' });
    }
  }

  // Art is fetched here so the token and Home Assistant's address never reach the browser. Spotify art is limited to
  // its CDN host and Home Assistant's own proxy paths; other players keep the general https rule.
  async function fetchArt(pic, strict) {
    if (strict) {
      const t = artTarget(pic, ha.baseUrl || '');
      if (!t) return null;
      return t.path ? ha.fetchPath(t.path) : fetch(t.url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
    }
    if (pic.startsWith('/') && !pic.startsWith('//') && !pic.includes('..') && (pic.startsWith('/api/') || pic.startsWith('/local/'))) return ha.fetchPath(pic);
    if (/^https:\/\//i.test(pic)) {
      const host = new URL(pic).hostname;
      if (/^(localhost|\[.*\]|\d+\.\d+\.\d+\.\d+)$/i.test(host)) return null;
      return fetch(pic, { signal: AbortSignal.timeout(10000) });
    }
    return null;
  }

  // Browse items: opaque keys and titles only, thumbnails by key through the same fetch rules.
  async function handleSpotifyBrowse(res) {
    const list = await audio.spotify.browse();
    sendJson(res, 200, { ok: true, items: audio.spotify.publicList(list) }, { 'Cache-Control': 'no-store' });
  }

  // The library for the audio popup: which sections exist, one section's items, and a search. Opaque keys and titles only.
  // His own playlists from the Web API when signed in with the playlist scope (kept by key like any other result), else null.
  async function webPlaylists() {
    if (!spotifyWeb.connected() || !spotifyWeb.status().playlists) return null;
    try {
      const items = await spotifyWeb.myPlaylists();
      return audio.spotify.adopt([{ kind: 'playlist', title: 'Playlists', items }])[0].items;
    } catch (e) {
      log.warn(`[spotify-web] playlists unavailable (${failWhy(e)})`);
      return null;
    }
  }

  // v2.9.39: Recently Played, Albums and Artists from the Web API (no playing session needed), else null for the browse tree.
  const WEB_LIB = [['recent', 'Recently Played'], ['albums', 'Albums'], ['artists', 'Artists']];
  async function webLibrary(id) {
    if (!spotifyWeb.connected() || typeof spotifyWeb.libraryReady !== 'function' || !spotifyWeb.libraryReady(id)) return null;
    try {
      const items = await spotifyWeb.library(id);
      return audio.spotify.adopt([{ kind: id, title: id, items }])[0].items;
    } catch (e) {
      log.warn(`[spotify-web] ${id} unavailable (${failWhy(e)})`);
      return null;
    }
  }
  // Playlists: the Web API first, the integration's browse tree when that is not possible. `connect` tells the popup to show a
  // Connect row: the Web API is configured, but there is neither a sign-in with the scope nor a browsable entity.
  async function handleSpotifyLibrary(res, id) {
    const st = audio.spotify.state();
    const noStore = { 'Cache-Control': 'no-store' };
    if (id === undefined) {
      const list = await audio.spotify.sections();
      const sections = audio.spotify.publicSections(list);
      // With the Web API signed in, playlists come only from it (his own and collaborative ones). The integration's tree says
      // nothing about owners, so it is not used for playlists then, and with none left there is no Playlists section at all.
      const web = await webPlaylists();
      const own = sections.some((x) => x.id === 'playlists');
      if (web) {
        if (own) sections.splice(sections.findIndex((x) => x.id === 'playlists'), 1);
        if (web.length) sections.unshift({ id: 'playlists', title: 'Playlists' });
      }
      for (const [wid, title] of WEB_LIB) {
        if (sections.some((x) => x.id === wid) || !spotifyWeb.connected() || typeof spotifyWeb.libraryReady !== 'function' || !spotifyWeb.libraryReady(wid)) continue;
        sections.push({ id: wid, title });
      }
      const connect = !web && !own && spotifyWeb.configured;
      sendJson(res, 200, { ok: true, sections, connect }, noStore);
      return;
    }
    if (id === 'playlists') {
      const web = await webPlaylists();
      if (web) { sendJson(res, 200, { ok: true, items: audio.spotify.publicList(web) }, noStore); return; }
    }
    if (WEB_LIB.some(([w]) => w === id)) {
      const web = await webLibrary(id);
      if (web && web.length) { sendJson(res, 200, { ok: true, items: audio.spotify.publicList(web) }, noStore); return; }
    }
    if (!st || st.state === 'unavailable') { sendJson(res, 200, { ok: true, items: [] }, noStore); return; }
    sendJson(res, 200, { ok: true, items: audio.spotify.publicList(await audio.spotify.section(id)) }, noStore);
  }

  // A failure as 'code status', for example 'api_failed 403'.
  const failWhy = (e) => `${e && e.code ? e.code : 'error'}${e && e.status ? ` ${e.status}` : ''}`;

  // With a Spotify Web API sign-in: the catalog, in groups. Without one, or when it fails or is rate limited: the library filter.
  async function handleSpotifySearch(res, search) {
    const q = new URLSearchParams(search).get('q') || '';
    const noStore = { 'Cache-Control': 'no-store' };
    const clean = cleanQuery(q);
    if (spotifyWeb.connected() && clean.length >= 2) {
      try {
        const groups = audio.spotify.adopt(await spotifyWeb.search(clean));
        sendJson(res, 200, { ok: true, source: 'catalog', groups: audio.spotify.publicGroups(groups), items: [] }, noStore);
        return;
      } catch (e) { log.warn(`[spotify-web] search fell back to the library (${failWhy(e)})`); }
    }
    const r = await audio.spotify.search(q);
    sendJson(res, 200, { ok: true, source: 'library', items: audio.spotify.publicList(r.items) }, noStore);
  }

  // What the Spotify entity is playing right now, as keys the popup can open: { track, album, playlist } (null where unknown), read
  // with the stored token. The entity's own track uri is only a hint for the catalog lookup.
  let ownContext = '';
  async function nowItems() {
    const none = { track: null, album: null, playlist: null, context: null };
    if (!spotifyWeb.connected()) return none;
    const st = audio.spotify.state();
    const hint = st && st.attributes && typeof st.attributes.media_content_id === 'string' ? st.attributes.media_content_id : '';
    let n;
    try { n = await spotifyWeb.nowPlaying(hint, ownContext); if (n.outside) ownContext = ''; } catch (e) { log.warn(`[spotify-web] now playing unavailable (${failWhy(e)})`); return none; }
    const one = (it) => (it ? audio.spotify.publicList(audio.spotify.adopt([{ kind: it.kind, title: '', items: [it] }])[0].items)[0] || null : null);
    return { track: one(n.track), album: one(n.album), playlist: one(n.playlist), context: n.context };
  }

  // The name Alexa is asked for when the current playback is moved to a room that is not a Connect device: the playlist or album
  // it plays from, else the track.
  async function nowContext() {
    const n = await nowItems();
    const pick = n.context === 'playlist' ? n.playlist : n.context === 'album' ? n.album : null;
    return { title: (pick && pick.title) || (n.track && n.track.title) || '' };
  }

  async function handleSpotifyNow(res) {
    const n = await nowItems();
    sendJson(res, 200, { ok: true, track: n.track, album: n.album, playlist: n.playlist, context: n.context }, { 'Cache-Control': 'no-store' });
  }

  // What is inside an album, playlist or artist the server returned. The Web API when signed in (the token stays here), else the
  // integration's browse tree. Keys and titles only.
  async function handleSpotifyDetail(res, key) {
    const noStore = { 'Cache-Control': 'no-store' };
    const parent = /^[0-9a-f]{12}$/.test(key) ? audio.spotify.item(key) : null;
    if (!parent || !audio.spotify.detailKind(parent)) { sendJson(res, 404, { ok: false, error: 'Not found' }, noStore); return; }
    let source = 'library';
    let groups = null;
    if (spotifyWeb.connected()) {
      try { groups = audio.spotify.adoptDetail(parent, await spotifyWeb.detail(audio.spotify.isShow(parent) ? 'show' : parent.kind, parent.id, parent.thumb)); source = 'catalog'; } catch (e) { log.warn(`[spotify-web] detail fell back to the library (${failWhy(e)})`); }
    }
    // Only a failed read goes to the integration's tree; an answer with nothing in it (a playlist Spotify will not list) stays empty.
    if (!groups) { groups = audio.spotify.adoptDetail(parent, await audio.spotify.children(parent)); source = 'library'; }
    sendJson(res, 200, { ok: true, source, groups: audio.spotify.publicGroups(groups) }, noStore);
  }

  // v2.9.39: the album of a song, so Go to Album always works: the key it already points at, else asked of the Web API.
  async function handleSpotifyAlbumOf(res, key) {
    const noStore = { 'Cache-Control': 'no-store' };
    const it = /^[0-9a-f]{12}$/.test(key) ? audio.spotify.item(key) : null;
    if (!it || it.kind !== 'track') { sendJson(res, 404, { ok: false, error: 'Not found' }, noStore); return; }
    if (it.albumKey) { const al = audio.spotify.item(it.albumKey); if (al) { sendJson(res, 200, { ok: true, item: audio.spotify.publicList([al])[0] }, noStore); return; } }
    if (spotifyWeb.connected() && typeof spotifyWeb.trackAlbum === 'function') {
      try {
        const al = await spotifyWeb.trackAlbum(it.id);
        if (al) { const [x] = audio.spotify.adopt([{ kind: 'album', title: 'Album', items: [al] }])[0].items; sendJson(res, 200, { ok: true, item: audio.spotify.publicList([x])[0] }, noStore); return; }
      } catch (e) { log.warn(`[spotify-web] album of a song unavailable (${failWhy(e)})`); }
    }
    sendJson(res, 404, { ok: false, error: 'Not found' }, noStore);
  }

  function spotifyWebStatusPayload() {
    const st = spotifyWeb.status();
    const caps = st.caps || { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };
    return { ok: true, configured: !!st.configured, connected: !!st.connected, playlists: !!st.playlists, player: st.player === true, caps, need: Array.isArray(st.need) ? st.need : [] };
  }

  const shortId = (uri) => { const p = String(uri || '').split(':'); return p[p.length - 1] || ''; };

  async function handleSpotifySaved(res, search) {
    const noStore = { 'Cache-Control': 'no-store' };
    if (!spotifyWeb.connected()) { sendJson(res, 200, { ok: true, saved: {} }, noStore); return; }
    const keys = String(new URLSearchParams(search).get('keys') || '').split(',').filter((k) => /^[0-9a-f]{12}$/.test(k));
    const saved = {};
    const groups = { track: [], album: [], artist: [] };
    for (const key of keys) {
      const it = audio.spotify.item(key);
      if (it && groups[it.kind]) groups[it.kind].push(it);
    }
    try {
      if (groups.track.length) {
        const m = await spotifyWeb.containsTracks(groups.track.map((i) => i.id));
        for (const it of groups.track) saved[it.key] = m[shortId(it.id)] === true;
      }
      if (groups.album.length) {
        const m = await spotifyWeb.containsAlbums(groups.album.map((i) => i.id));
        for (const it of groups.album) saved[it.key] = m[shortId(it.id)] === true;
      }
      if (groups.artist.length) {
        const m = await spotifyWeb.containsArtists(groups.artist.map((i) => i.id));
        for (const it of groups.artist) saved[it.key] = m[shortId(it.id)] === true;
      }
    } catch (e) {
      if (e && e.code === 'scope') { sendJson(res, 403, { ok: false, error: 'scope', need: spotifyWeb.status().need }, noStore); return; }
      log.warn(`[spotify-web] saved lookup failed (${failWhy(e)})`);
    }
    sendJson(res, 200, { ok: true, saved }, noStore);
  }

  async function handleSpotifyEdit(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    const noStore = { 'Cache-Control': 'no-store' };
    let body;
    try { body = await readJson(req); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Bad request' }, noStore); return; }
    if (!spotifyWeb.connected()) { sendJson(res, 409, { ok: false, error: 'not_connected' }, noStore); return; }
    const action = typeof body.action === 'string' ? body.action : '';
    const key = typeof body.key === 'string' && /^[0-9a-f]{12}$/.test(body.key) ? body.key : '';
    const playlist = typeof body.playlist === 'string' && /^[0-9a-f]{12}$/.test(body.playlist) ? body.playlist : '';
    const name = typeof body.name === 'string' ? body.name : '';
    const one = (k) => (k ? audio.spotify.item(k) : null);
    try {
      if (action === 'create-playlist') {
        const it = await spotifyWeb.createPlaylist(name);
        if (!it) { sendJson(res, 502, { ok: false, error: 'Failed' }, noStore); return; }
        const pub = audio.spotify.publicList(audio.spotify.adopt([{ kind: 'playlist', title: '', items: [it] }])[0].items)[0];
        sendJson(res, 200, { ok: true, item: pub }, noStore);
        return;
      }
      if (action === 'rename-playlist') {
        const it = one(key);
        if (!it || it.kind !== 'playlist') { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
        await spotifyWeb.renamePlaylist(it.id, name);
        sendJson(res, 200, { ok: true }, noStore);
        return;
      }
      if (action === 'delete-playlist' || action === 'unfollow-playlist' || action === 'follow-playlist') {
        const it = one(key);
        if (!it || it.kind !== 'playlist') { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
        if (action === 'follow-playlist') await spotifyWeb.followPlaylist(it.id);
        else await spotifyWeb.unfollowPlaylist(it.id);
        sendJson(res, 200, { ok: true }, noStore);
        return;
      }
      if (action === 'add-to-playlist' || action === 'remove-from-playlist') {
        const tr = one(key);
        const pl = one(playlist);
        if (!tr || tr.kind !== 'track' || !pl || pl.kind !== 'playlist') { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
        if (action === 'add-to-playlist') await spotifyWeb.addToPlaylist(pl.id, tr.id);
        else await spotifyWeb.removeFromPlaylist(pl.id, tr.id);
        sendJson(res, 200, { ok: true }, noStore);
        return;
      }
      if (action === 'save' || action === 'unsave') {
        const it = one(key);
        const on = action === 'save';
        if (!it || (it.kind !== 'track' && it.kind !== 'album')) { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
        if (it.kind === 'track') await spotifyWeb.saveTracks([it.id], on);
        else await spotifyWeb.saveAlbums([it.id], on);
        sendJson(res, 200, { ok: true }, noStore);
        return;
      }
      if (action === 'follow' || action === 'unfollow') {
        const it = one(key);
        if (!it || it.kind !== 'artist') { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
        await spotifyWeb.followArtists([it.id], action === 'follow');
        sendJson(res, 200, { ok: true }, noStore);
        return;
      }
      sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore);
    } catch (e) {
      if (e && e.code === 'scope') { sendJson(res, 403, { ok: false, error: 'scope', need: spotifyWeb.status().need }, noStore); return; }
      if (e && (e.code === 'bad_item' || e.code === 'bad_request')) { sendJson(res, 400, { ok: false, error: 'Bad request' }, noStore); return; }
      log.warn(`[spotify-web] edit failed (${failWhy(e)})`);
      sendJson(res, 502, { ok: false, error: 'Failed' }, noStore);
    }
  }

  function spotifyReturnTo(next, ok) {
    const raw = next === '/settings' || next === '/settings#media' ? next : '/';
    const hash = raw.includes('#') ? raw.slice(raw.indexOf('#')) : '';
    const path = hash ? raw.slice(0, raw.indexOf('#')) : raw;
    return `${path}?spotify=${ok ? 'connected' : 'error'}${hash}`;
  }

  async function handleSpotifyConnect(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    if (!spotifyWeb.configured) { sendJson(res, 404, { ok: false, error: 'Not found' }); return; }
    let body = {};
    try { body = await readJson(req); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Bad request' }); return; }
    const reconnect = body && body.reconnect === true;
    const next = body && (body.next === '/settings' || body.next === '/settings#media') ? body.next : '';
    sendJson(res, 200, { ok: true, url: spotifyWeb.start({ showDialog: reconnect, next }) }, { 'Cache-Control': 'no-store' });
  }

  // Spotify sends the browser back here. Whatever happens, the browser lands on the app; nothing from the query is echoed.
  async function handleSpotifyCallback(res, search) {
    let ok = false;
    let next = '';
    try {
      const r = await spotifyWeb.callback(new URLSearchParams(search));
      ok = !!(r && r.ok);
      if (r && r.next) next = r.next;
    } catch (e) {
      if (e && e.next) next = e.next;
      log.warn(`[spotify-web] sign-in not completed (${e && e.code ? e.code : 'error'})`);
    }
    res.writeHead(302, { Location: spotifyReturnTo(next, ok), 'Cache-Control': 'no-store' });
    res.end();
  }

  // v2.9.164: Spotify's CDN art (playlist mosaics, covers) is served whether or not Home Assistant's Spotify player is up. The
  // thumb route used to answer 404 whenever that player entity was "unavailable", which blanked every card although the Web API
  // library (its own cache and token) was fine. Only art that has to come through Home Assistant's proxy needs the entity.
  // CDN art is kept on disk (30 days, capped), so reopening Music, a restart or a flaky network never refetches it; the image
  // CDN is not the Web API, so none of this counts against Spotify's rate limits.
  const artDir = path.join(dataDir, 'spotify-art');
  const ART_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif' };
  const ART_TYPE = Object.fromEntries(Object.entries(ART_EXT).map(([k, v]) => [v, k]));
  const ART_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
  const ART_MAX_FILES = 500;
  const artFlight = new Map();
  const artName = (url) => require('crypto').createHash('sha256').update(url).digest('hex').slice(0, 40);
  function artFromDisk(name) {
    try {
      for (const ext of Object.keys(ART_TYPE)) {
        const f = path.join(artDir, `${name}.${ext}`);
        let st; try { st = fs.statSync(f); } catch { continue; }
        if (Date.now() - st.mtimeMs > ART_MAX_AGE_MS) { try { fs.unlinkSync(f); } catch { /* gone */ } continue; }
        return { buf: fs.readFileSync(f), type: ART_TYPE[ext] };
      }
    } catch { /* unreadable cache: fetch again */ }
    return null;
  }
  function artToDisk(name, type, buf) {
    const ext = ART_EXT[type];
    if (!ext) return;
    try {
      fs.mkdirSync(artDir, { recursive: true, mode: 0o700 });
      const files = fs.readdirSync(artDir);
      if (files.length >= ART_MAX_FILES) {
        const aged = files.map((f) => { try { return [f, fs.statSync(path.join(artDir, f)).mtimeMs]; } catch { return [f, 0]; } }).sort((a, b) => a[1] - b[1]);
        for (const [f] of aged.slice(0, Math.ceil(ART_MAX_FILES / 5))) { try { fs.unlinkSync(path.join(artDir, f)); } catch { /* gone */ } }
      }
      const tmp = path.join(artDir, `.${name}.${process.pid}.tmp`);
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, path.join(artDir, `${name}.${ext}`));
    } catch { /* a read-only data dir only costs the cache */ }
  }
  const sendArt = (res, type, buf) => {
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  };
  async function cdnArt(url) {
    const name = artName(url);
    const hit = artFromDisk(name);
    if (hit) return hit;
    if (artFlight.has(name)) return artFlight.get(name);
    const job = (async () => {
      const upstream = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
      const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!upstream.ok || !type.startsWith('image/')) { await upstream.arrayBuffer().catch(() => null); return null; }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (!buf.length || buf.length > MAX_IMAGE) return null;
      artToDisk(name, type, buf);
      return { buf, type };
    })().finally(() => artFlight.delete(name));
    artFlight.set(name, job);
    return job;
  }

  async function handleSpotifyThumb(res, key) {
    const it = /^[0-9a-f]{12}$/.test(key) ? audio.spotify.item(key) : null;
    if (!it || !it.thumb) { res.writeHead(404); res.end(); return; }
    const target = artTarget(it.thumb, ha.baseUrl || '');
    if (!target) { noteArtRefused(it.thumb); res.writeHead(404); res.end(); return; }
    try {
      if (target.url) {
        const art = await cdnArt(target.url);
        if (!art) { res.writeHead(502); res.end(); return; }
        sendArt(res, art.type, art.buf);
        return;
      }
      const st = audio.spotify.state();
      if (!st || st.state === 'unavailable') { res.writeHead(404); res.end(); return; }
      const upstream = await fetchArt(it.thumb, true);
      if (!upstream) { noteArtRefused(it.thumb); res.writeHead(404); res.end(); return; }
      await pipeImage(res, upstream, 'private, max-age=600');
    } catch { res.writeHead(502); res.end(); }
  }

  // Once per host, so a missing allowlist entry shows in the log instead of as silent blank tiles. Host only, never the URL.
  const artRefused = new Set();
  function noteArtRefused(pic) {
    let h = 'relative';
    try { h = pic.startsWith('/') ? 'ha-path' : new URL(pic).hostname.toLowerCase().slice(0, 80); } catch { h = 'invalid'; }
    if (artRefused.has(h) || artRefused.size >= 20) return;
    artRefused.add(h);
    log.warn(`[spotify] art not fetched: host ${h} is not an allowed art source`);
  }

  // A player's picture. An Android TV's "picture" is a capture of its screen (the integration takes one every few minutes and when the app
  // changes), a 3840x2160 PNG of 2 to 8 MB: over the size limit it was a 502 and the card lost its picture, then showed it again on a
  // quieter frame. Such a capture is shrunk to a card-sized PNG once (off the main thread) and kept by entity and picture key, so a new
  // capture, which has a new key, never reuses an old one; the last good one is also kept on disk so a reload still has a picture.
  const frames = new Map(); // `${id}|${key}` -> { buf, at }
  const frameFlight = new Map();
  const frameDir = path.join(dataDir, 'tv-frames');
  const FRAME_STALE_MS = 30 * 60 * 1000;
  const sendFrame = (res, buf, cache) => {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': cache, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  };
  function lastFrame(id) {
    try {
      const f = path.join(frameDir, `${id}.png`);
      const st = fs.statSync(f);
      return Date.now() - st.mtimeMs < FRAME_STALE_MS ? fs.readFileSync(f) : null;
    } catch { return null; }
  }
  function frameFor(id, pic) {
    const key = `${id}|${String(pic).replace(/^.*[?&]cache=/, '').replace(/&.*$/, '') || pic.length}`;
    const hit = frames.get(key);
    if (hit) return Promise.resolve(hit.buf);
    if (frameFlight.has(key)) return frameFlight.get(key);
    const p = (async () => {
      const upstream = await fetchArt(pic, false);
      if (!upstream) return null;
      const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!upstream.ok || type !== 'image/png') { await upstream.arrayBuffer().catch(() => null); return null; }
      const raw = Buffer.from(await upstream.arrayBuffer());
      if (raw.length < 8 || raw.readUInt32BE(0) !== 0x89504e47) return null; // not a PNG whatever its header said
      const buf = raw.length <= 400 * 1024 ? raw : await scalePngAsync(raw, 640);
      if (!buf || buf.length > MAX_IMAGE) return null;
      for (const k of frames.keys()) if (k.startsWith(`${id}|`)) frames.delete(k); // one frame per TV: an older capture is never served again
      frames.set(key, { buf, at: Date.now() });
      try { fs.mkdirSync(frameDir, { recursive: true }); fs.writeFileSync(path.join(frameDir, `${id}.png`), buf); } catch { /* the memory copy still serves */ }
      return buf;
    })().catch(() => null).finally(() => { frameFlight.delete(key); });
    frameFlight.set(key, p);
    return p;
  }
  async function handleMedia(res, id) {
    if (!/^media_player\.[a-z0-9_]+$/.test(id) || !model.has(id)) { sendJson(res, 404, { ok: false, error: 'Not found' }); return; }
    const a = (ha.states.get(id) || {}).attributes || {};
    const pic = a.entity_picture_local || a.entity_picture;
    if (typeof pic !== 'string' || !pic) { res.writeHead(404); res.end(); return; }
    try {
      if ('hdmi_input' in a && id !== SPOTIFY && pic.startsWith('/api/')) { // an Android TV's (ADB) entity: its picture is a screen capture
        const buf = (await frameFor(id, pic)) || lastFrame(id);
        if (!buf) { res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end(); return; }
        sendFrame(res, buf, 'private, max-age=60');
        return;
      }
      const upstream = await fetchArt(pic, id === SPOTIFY);
      if (!upstream) { res.writeHead(404); res.end(); return; }
      await pipeImage(res, upstream, 'private, max-age=300');
    } catch { res.writeHead(502); res.end(); }
  }

  async function handleGameLogo(res, params) {
    const urls = games.logoCandidates(params);
    if (!urls.length) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
    for (const u of urls) {
      try {
        const upstream = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'smarthome/2.9.29', Accept: 'image/png,image/*;q=0.9' }, redirect: 'follow' });
        const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (upstream.ok && type.startsWith('image/')) {
          await pipeImage(res, upstream, 'public, max-age=86400');
          return;
        }
        await upstream.arrayBuffer().catch(() => null);
      } catch { /* try the next ESPN path */ }
    }
    res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end();
  }

  // Christmas Lights for Settings: the candidates with their current choice, and every live Outdoor preset with its include flag.
  // The list logic is the panel's own (public/js/xmas-model.js), so Settings and the room always agree.
  let xmasModel = null;
  async function christmasCatalog(entities, st) {
    if (!xmasModel) xmasModel = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'xmas-model.js')).href);
    const X = xmasModel;
    const cfg = (st && st.christmas) || {};
    const list = X.candidatesFrom(entities).map((c) => ({ id: c.id, name: c.label || c.name, kind: c.kind, available: c.available, ...(c.power ? { power: true, powers: c.powers || '' } : {}), ...(c.main ? { main: c.main } : {}), ...X.choiceFor(c, cfg) }));
    const sel = entities[X.PRESET_ENTITY];
    const ex = new Set((cfg.presets && cfg.presets.exclude) || []);
    const presets = X.uniqueOptions(sel && sel.attrs && sel.attrs.options).map((o) => ({ option: o, on: !ex.has(o) }));
    return { entities: list, presets, presetEntity: sel ? X.PRESET_ENTITY : '' };
  }

  // Every TV the app knows: the Plex clients the owner plays on and the Home Assistant TVs, each with the room it is in (Settings >
  // TV's, else its default). HA TVs default to the area Home Assistant files them under.
  async function tvRoster(built, catalogRooms, st) {
    const keyOfArea = new Map((catalogRooms || []).filter((r) => r.area).map((r) => [r.area, r.key]));
    const areaOf = new Map();
    for (const g of built.groups || []) {
      if (!g || g.kind !== 'area') continue;
      for (const id of [...(g.ids || []), ...(g.hiddenIds || [])]) areaOf.set(id, keyOfArea.get(g.name) || '');
    }
    const ha = Object.values(built.entities || {}).filter(TV.isHaTv).map((e) => TV.haEntry(e, areaOf.get(e.id)));
    const px = plex && typeof plex.tvs === 'function' ? (await plex.tvs().catch(() => [])).map(TV.plexEntry) : [];
    const all = [...px, ...ha];
    TV.assignRooms(st, all);
    return all;
  }

  // One card per room that has a TV (playing, then paused, then off), and a picture for every one that is on, in this order:
  // the Plex session's picture, the player's cover art, the library's picture for an exact title (a real title only, never a file name or
  // "Unknown Album"), the same device's screen capture (shrunk, see handleMedia), the last good capture of that device, and
  // otherwise no picture: the page draws the app's own tile. A picture is never taken from another device or room (lib/tvs.js cards).
  const lastScreen = new Map(); // device -> { art, app, at }: the last capture a device gave
  const SCREEN_KEEP_MS = 30 * 60 * 1000;
  async function tvCards() {
    const st = settings.get();
    const built = model.built || { entities: {}, groups: [] };
    const catalogRooms = roomCatalog({ groups: built.groups, entities: built.entities, rooms, settings: st });
    attachRoomConfig(catalogRooms, built, st);
    const list = TV.cards({ entries: await tvRoster(built, catalogRooms, st), rooms: TV.roomChoices(catalogRooms) });
    await Promise.all(list.map(async (c) => {
      if (c.state === 'off') return;
      if (!c.art && TV.realTitle(c.title) && c.title !== c.app && c.app !== 'Plex' && c.ab !== 'yt' && plex && typeof plex.titleArt === 'function') {
        const hit = await plex.titleArt(c.title).catch(() => null);
        if (hit && hit.art) {
          c.art = hit.art;
          if (hit.year && !c.sub.includes(hit.year)) c.sub = [hit.year, c.sub].filter(Boolean).join('  \u00b7  ');
        }
      }
      if (!c.art && c.screen) { c.art = c.screen; lastScreen.set(c.dev, { art: c.screen, app: c.app, at: Date.now() }); }
      else if (!c.art) {
        const keep = lastScreen.get(c.dev);
        if (keep && keep.app === c.app && Date.now() - keep.at < SCREEN_KEEP_MS) c.art = keep.art;
      }
    }));
    return list.map(({ screen, dev, ...c }) => c);
  }

  // The TV's remote (lib/tvctl.js): what a room's TV can do now, and one fixed command per tap.
  const haState = (id) => ha.states.get(id);
  async function tvProfile(room) {
    const st = settings.get();
    const built = model.built || { entities: {}, groups: [] };
    const catalogRooms = roomCatalog({ groups: built.groups, entities: built.entities, rooms, settings: st });
    attachRoomConfig(catalogRooms, built, st);
    const roster = (await tvRoster(built, catalogRooms, st)).filter((t) => t.room === room);
    return TVC.profile(room, roster, haState);
  }
  async function handleTvState(res, room) {
    if (typeof room !== 'string' || !TV.ROOM_KEY.test(room)) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    try {
      const [prof, list] = await Promise.all([tvProfile(room), tvCards()]);
      const c = list.find((x) => x.room === room);
      if (!c) { sendJson(res, 404, { ok: false, error: 'Not found' }); return; }
      sendJson(res, 200, { ok: true, room, name: c.name, kind: prof.kind, caps: { ...prof.caps, ok: TVC.okActions(prof) }, card: { state: c.state, title: c.title, sub: c.sub, app: c.app, ab: c.ab, art: c.art, pos: c.pos, dur: c.dur } }, { 'Cache-Control': 'no-store' });
    } catch { sendJson(res, 200, { ok: false }); }
  }
  const tvBusy = new Set();
  async function handleTvControl(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req, 512); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    const room = body && body.room;
    const action = body && body.action;
    const value = body && body.value;
    if (typeof room !== 'string' || !TV.ROOM_KEY.test(room) || typeof action !== 'string' || !TVC.ACTIONS.has(action)
      || !(value === undefined || (typeof value === 'string' && value.length <= 16) || (typeof value === 'number' && Number.isFinite(value)))) {
      sendJson(res, 400, { ok: false, error: 'Invalid request' }); return;
    }
    const info = (m) => (log.info || log.log || (() => {})).call(log, m);
    let prof;
    try { prof = await tvProfile(room); } catch { sendJson(res, 502, { ok: false, error: 'Unavailable' }); return; }
    const p = TVC.plan(prof, action, value);
    if (!p) { sendJson(res, 400, { ok: false, error: 'Not available' }); return; }
    // A slow one (power, an app, play/pause) is not sent twice while the first is still going.
    const key = `${room}:${action}`;
    const slow = action === 'power' || action === 'app' || action === 'play_pause';
    if (slow && tvBusy.has(key)) { sendJson(res, 200, { ok: true }); return; }
    if (slow) tvBusy.add(key);
    const send = (c) => {
      if (!TVC.guard(prof, c)) throw Object.assign(new Error('blocked'), { status: 400 });
      return ha.callService(c.domain, c.service, c.data);
    };
    try {
      if (p.noop) { sendJson(res, 200, { ok: true }); return; }
      if (p.plex) {
        const ok = plex && typeof plex.control === 'function' ? await plex.control(p.plex.client, p.plex.cmd) : false;
        info(`[tv] ${room} ${action} plex ${ok ? 'ok' : 'failed'}`);
        sendJson(res, ok ? 200 : 502, ok ? { ok: true } : { ok: false, error: 'TV request failed' });
        return;
      }
      for (const c of p.calls) await send(c);
      info(`[tv] ${room} ${action}`);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      log.warn(`[tv] ${room} ${action} failed: ${ha.redact(e && e.message)}`);
      sendJson(res, e.status === 400 ? 400 : e.status === 503 ? 503 : 502, { ok: false, error: 'TV request failed' });
    } finally { if (slow) setTimeout(() => tvBusy.delete(key), 400); }
  }

  // v2.9.171: each room's saved Rooms panel list, or the default it would get (the same rules the panel uses).
  function attachRoomConfig(list, built, st) {
    let resolved = new Map();
    try {
      if (panelRules) {
        const probe = { ...(st.rooms || {}), hidden: [] };
        resolved = new Map(panelRules.R.roomChoices({ groups: built.groups || [], entities: built.entities || {}, rooms, settings: { rooms: probe } }).map((r) => [r.key, r.config]));
      }
    } catch (e) { log.warn(`[settings] room lists unavailable (${e && e.message ? 'error' : 'unknown'})`); }
    for (const r of list) r.config = resolved.get(r.key) || { main: { label: '', lights: [] }, items: [] };
  }

  // v2.9.178: the room key of the TV a Plex session plays on (the same assignment the TV cards use: Settings > TV's, then the TV's area and name),
  // added as `roomKey` so a session lands in its room whatever the Plex client calls itself. Read only when a session has a client.
  async function withRoomKeys(j) {
    if (!j) return j;
    const has = (x) => x && typeof x === 'object' && x.tv;
    if (!has(j.now) && !(Array.isArray(j.episodes) && j.episodes.some(has))) return j;
    try {
      const st = settings.get();
      const built = model.built || { entities: {}, groups: [] };
      const catalogRooms = roomCatalog({ groups: built.groups, entities: built.entities, rooms, settings: st });
      attachRoomConfig(catalogRooms, built, st);
      const roster = await tvRoster(built, catalogRooms, st);
      const keyed = (x) => { const t = has(x) ? roster.find((r) => r.id === x.tv) : null; return t && t.room ? { ...x, roomKey: t.room } : x; };
      return { ...j, now: j.now ? keyed(j.now) : j.now, ...(Array.isArray(j.episodes) ? { episodes: j.episodes.map(keyed) } : {}) };
    } catch { return j; }
  }

  // v2.9.175: what is playing in each room, for the open-room strip and the Rooms grid: { rooms: { [key]: { id, kind, state, title, sub, art, app, device } } }.
  // Home Assistant states, plus the owner's Plex movie or episode (cached 2 s, read only when this is asked for) for a room's TV title, season and episode. Nothing polls.
  async function roomsNowPlaying() {
    if (!panelRules || !panelRules.M) return { ok: false, rooms: {} };
    const st = settings.get();
    const built = model.built || { entities: {}, groups: [] };
    const list = roomCatalog({ groups: built.groups, entities: built.entities, rooms, settings: st }).filter((r) => !r.hidden);
    attachRoomConfig(list, built, st);
    let movie = null;
    let episodes = [];
    if (plex && typeof plex.nowPlaying === 'function') { try { const j = await withRoomKeys(tvNamed(await plex.nowPlaying())); movie = j && j.now ? j.now : null; episodes = j && Array.isArray(j.episodes) ? j.episodes : []; } catch { movie = null; episodes = []; } }
    return { ok: true, rooms: panelRules.M.roomsNowPlaying({ rooms: list, entities: built.entities || {}, movie, episodes }) };
  }

  // v2.9.171: every Home Assistant entity a room can list, for the Settings picker: id, name, domain, area.
  function pickerCatalog(built) {
    const entities = built.entities || {};
    const areaOf = new Map();
    for (const g of built.groups || []) if (g && g.kind === 'area') for (const id of [...(g.ids || []), ...(g.hiddenIds || [])]) if (!areaOf.has(id)) areaOf.set(id, g.name);
    return Object.values(entities).filter((e) => e && e.id && e.domain)
      .map((e) => ({ id: e.id, name: String(e.full || e.name || e.id), domain: e.domain, area: areaOf.get(e.id) || '', ...(e.hidden ? { hidden: true } : {}) }))
      .sort((a, b) => (a.hidden ? 1 : 0) - (b.hidden ? 1 : 0) || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id));
  }

  async function settingsCatalog(st) {
    const built = model.built || { entities: {}, groups: [] };
    const catalogRooms = roomCatalog({ groups: built.groups, entities: built.entities, rooms, settings: st });
    attachRoomConfig(catalogRooms, built, st);
    const weatherList = Object.values(built.entities || {})
      .filter((e) => e && e.domain === 'weather')
      .map((e) => ({ id: e.id, name: e.full || e.name || e.id }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    let playTo = [];
    try {
      if (luma && luma.configured && typeof luma.rooms === 'function') {
        const raw = await luma.rooms();
        const list = (raw && Array.isArray(raw.rooms)) ? raw.rooms : [];
        const hidden = new Set((st.playTo && st.playTo.hidden) || []);
        playTo = list.filter((r) => r && r.id).map((r) => ({ id: String(r.id), name: r.name || r.id, hidden: hidden.has(String(r.id)) }));
        const order = (st.playTo && st.playTo.order) || [];
        if (order.length) {
          const rank = (id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
          playTo.sort((a, b) => rank(a.id) - rank(b.id));
        }
      }
    } catch (e) { log.warn(`[settings] play-to rooms unavailable (${e && e.message ? 'error' : 'unknown'})`); }
    let tvList = [];
    let tvGroups = [];
    try {
      const names = (st.tvs && st.tvs.names) || {};
      const roster = await tvRoster(built, catalogRooms, st);
      tvGroups = TV.settingsRows(roster, st);
      tvList = roster.map((t, i) => ({ id: t.id, source: t.source, def: t.def, state: t.state, name: names[t.id] || '', room: t.room || 'none', i }))
        .sort((x, y) => TV.rank(x.state) - TV.rank(y.state) || x.i - y.i).map(({ i, ...t }) => t);
    } catch (e) { log.warn(`[settings] tv list unavailable (${e && e.message ? 'error' : 'unknown'})`); }
    const camFallback = panelRules ? panelRules.L.pickCameras(panelRules.L.CAMERAS, built.entities || {}) : [];
    const climatePills = panelRules ? panelRules.L.CLIMATE_PILLS.map((p) => ({ key: p.key })) : [{ key: 'main' }, { key: 'second' }];
    let christmas = { entities: [], presets: [] };
    try { christmas = await christmasCatalog(built.entities || {}, st); } catch (e) { log.warn(`[settings] christmas catalog unavailable (${e && e.code ? e.code : 'error'})`); }
    return {
      christmas,
      wallpaper: wallpaper.status(),
      rooms: catalogRooms, weather: weatherList, playTo, tvs: tvList, tvGroups, tvRooms: TV.roomChoices(catalogRooms.filter((r) => !r.hidden)),
      addable: plateCandidates(built.entities || {}, built.groups || []),
      entities: pickerCatalog(built),
      cameras: cameraCatalog(built.entities || {}, st, camFallback),
      climate: { pills: climatePills, defaults: panelRules ? Object.fromEntries(panelRules.L.CLIMATE_PILLS.map((p) => [p.key, p.name])) : {}, entities: climateCatalog(built.entities || {}) },
    };
  }

  // Favorites: the shows saved in Settings as Plex poster cards. The title saved with each one stands in when Plex is slow or down.
  async function handleFavorites(res) {
    const list = ((settings.get().favorites || {}).items || []);
    const cardOf = async (f) => {
      let c = null;
      if (plex && typeof plex.card === 'function') {
        let t = null;
        try {
          c = await Promise.race([plex.card(f.rk), new Promise((r) => { t = setTimeout(() => r(null), 8000); })]);
        } catch { c = null; } finally { clearTimeout(t); }
      }
      if (c && c.rk) return { kind: 'show', rk: String(f.rk), title: c.title || f.title, sub: c.sub || '', poster: c.poster || '' };
      return { kind: 'show', rk: String(f.rk), title: f.title, sub: '', poster: '' };
    };
    const items = await Promise.all(list.map(cardOf));
    sendJson(res, 200, { ok: true, items }, { 'Cache-Control': 'no-store' });
  }

  // TV shows in the Plex library matching a title, for the Favorites and Buttons pickers in Settings.
  async function handleFavoriteSearch(res, q) {
    const query = String(q || '').trim();
    if (!query) { sendJson(res, 200, { ok: true, items: [] }, { 'Cache-Control': 'no-store' }); return; }
    if (query.length > 100) { sendJson(res, 400, { ok: false }); return; }
    if (!plex || typeof plex.search !== 'function' || plex.configured === false) { sendJson(res, 503, { ok: false, error: 'Plex is not set up' }); return; }
    let r;
    try { r = await plex.search(query); } catch { sendJson(res, 502, { ok: false, error: 'Plex is not reachable' }); return; }
    const seen = new Set();
    const items = [];
    for (const x of (r && r.results) || []) {
      if (!x || x.kind !== 'show' || !/^\d{1,9}$/.test(String(x.rk)) || seen.has(String(x.rk))) continue;
      seen.add(String(x.rk));
      items.push({ rk: String(x.rk), title: x.title, sub: x.sub || '', poster: x.poster || '' });
      if (items.length >= 20) break;
    }
    sendJson(res, 200, { ok: true, items }, { 'Cache-Control': 'no-store' });
  }

  // v2.9.125: add or remove one favorite from the Favorites page's search. Only favorites.items changes; no duplicates.
  async function handleFavoriteEdit(req, res) {
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req, 4096); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }); return; }
    const op = body && body.op;
    const rk = body && body.rk != null ? String(body.rk) : '';
    const title = body && typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    if ((op !== 'add' && op !== 'remove') || !/^\d{1,9}$/.test(rk) || (op === 'add' && !title)) { sendJson(res, 400, { ok: false, error: 'Invalid request' }); return; }
    const cur = settings.get();
    const was = ((cur.favorites || {}).items || []).filter(Boolean);
    const items = op === 'remove' ? was.filter((f) => String(f.rk) !== rk) : was.slice();
    if (op === 'add' && !items.some((f) => String(f.rk) === rk)) {
      if (items.length >= 60) { sendJson(res, 409, { ok: false, error: 'Favorites are full' }); return; }
      items.push({ rk, title });
    }
    let saved;
    try { saved = settings.save({ ...cur, favorites: { ...(cur.favorites || {}), items } }); } catch (e) {
      log.warn(`[settings] save failed (${e.code || e.message})`);
      sendJson(res, 500, { ok: false, error: 'Could not save' });
      return;
    }
    broadcast('settings', { settings: publicSettings(saved) });
    sendJson(res, 200, { ok: true, items: saved.favorites.items }, { 'Cache-Control': 'no-store' });
  }

  async function handleSettings(req, res) {
    if (req.method === 'GET') {
      const st = settings.get();
      sendJson(res, 200, { ok: true, settings: publicSettings(st), catalog: await settingsCatalog(st) });
      return;
    }
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return; }
    if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
    let body;
    try { body = await readJson(req, 65536); } catch (e) {
      sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }, e.status === 413 ? { Connection: 'close' } : undefined);
      return;
    }
    // A page from before v2.9.83 does not send the seeded room and camera settings; keep them rather than start over.
    const cur = settings.get();
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      if (body.rooms && typeof body.rooms === 'object' && body.rooms.seeded === undefined) body.rooms = { ...body.rooms, seeded: cur.rooms.seeded, names: body.rooms.names || cur.rooms.names, entities: { ...cur.rooms.entities, ...(body.rooms.entities || {}) } };
      // v2.9.171: a page that does not know the Rooms panel lists keeps them.
      if (body.rooms && typeof body.rooms === 'object' && body.rooms.config === undefined) body.rooms = { ...body.rooms, v3: cur.rooms.v3, config: cur.rooms.config };
      if (body.rooms && typeof body.rooms === 'object' && body.rooms.v3 === undefined) body.rooms = { ...body.rooms, v3: cur.rooms.v3 };
      if (body.cameras === undefined) body.cameras = cur.cameras;
      if (body.climate === undefined) body.climate = cur.climate;
      if (body.tvs === undefined) body.tvs = cur.tvs;
      else if (body.tvs && typeof body.tvs === 'object' && body.tvs.rooms === undefined) body.tvs = { ...body.tvs, rooms: cur.tvs.rooms };
      if (body.christmas === undefined) body.christmas = cur.christmas;
      if (body.wallpaper === undefined) body.wallpaper = cur.wallpaper;
      if (body.buttons === undefined) body.buttons = cur.buttons;
      if (body.favorites === undefined) body.favorites = cur.favorites;
      if (body.leaving === undefined) body.leaving = cur.leaving;
    }
    let saved;
    try { saved = settings.save(body); } catch (e) {
      log.warn(`[settings] save failed (${e.code || e.message})`);
      sendJson(res, 500, { ok: false, error: 'Could not save' });
      return;
    }
    applyWeatherPref(saved);
    broadcast('settings', { settings: publicSettings(saved) });
    tickGames(true);
    sendJson(res, 200, { ok: true, settings: publicSettings(saved), catalog: await settingsCatalog(saved) });
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Content-Security-Policy', cspFor(req));
    const reqUrl = new URL(req.url, 'http://x');
    const { pathname } = reqUrl;
    const safeNext = (v) => { const s = String(v || ''); return (s === '/settings' || s === '/settings.html') ? s : ''; };
    const remote = gate.isRemote(req);
    const isApi = pathname.startsWith('/api/');

    if (pathname === '/api/pin/login' || pathname === '/api/pin') {
      if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return; }
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      if (!remote) { sendJson(res, 200, { ok: true, lan: true }); return; }
      let body;
      try { body = await readJson(req, 512); } catch (e) { sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }); return; }
      const r = gate.login(req, body && body.pin);
      sendJson(res, r.status, r.body, r.setCookie ? { 'Set-Cookie': r.setCookie } : undefined);
      return;
    }
    if (pathname === '/api/pin/unlock') {
      if (remote || req.method !== 'POST') { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      gate.unlock();
      sendJson(res, 200, { ok: true });
      return;
    }

    let session = null;
    if (remote) {
      session = gate.check(req);
      const renewed = gate.renewal(session);
      if (renewed) res.setHeader('Set-Cookie', renewed);
    }
    if (pathname === '/api/me') {
      sendJson(res, 200, { ok: true, remote, authed: !remote || !!session, role: 'owner' });
      return;
    }
    if (remote && !session) {
      const pub = REMOTE_PUBLIC.has(pathname) || REMOTE_PUBLIC_PREFIX.some((p) => pathname.startsWith(p));
      if (!pub) {
        if (isApi) { sendJson(res, 401, { ok: false, error: 'PIN required' }); return; }
        const next = (pathname === '/settings' || pathname === '/settings.html') ? `?next=${encodeURIComponent(pathname)}` : '';
        res.writeHead(302, { Location: `/pin.html${next}`, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
    }
    if (!remote && pathname === '/pin.html') { res.writeHead(302, { Location: safeNext(reqUrl.searchParams.get('next')) || '/' }); res.end(); return; }
    if (remote && session && pathname === '/pin.html') { res.writeHead(302, { Location: safeNext(reqUrl.searchParams.get('next')) || '/' }); res.end(); return; }

    if (spotifyWeb.configured && req.method === 'GET' && pathname === callbackPath) { await handleSpotifyCallback(res, new URL(req.url, 'http://x').search); return; }

    if (pathname === sports.prefix) { res.writeHead(302, { Location: `${sports.prefix}/`, 'Cache-Control': 'no-store' }); res.end(); return; }
    if (pathname.startsWith(`${sports.prefix}/`)) {
      res.setHeader('Content-Security-Policy', GD_CSP);
      if (req.method === 'POST' && !sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
      await sports.handle(req, res, pathname.slice(sports.prefix.length), reqUrl.search);
      return;
    }

    if (isApi) {
      let m;
      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true, service: 'smarthome', build: BUILD, uptime: Math.round((Date.now() - started) / 1000),
          ha: ha.status(), mock: !!opts.mock, entities: Object.keys(model.built.entities).length, clients: clients.size, streams: relay.stats().sessions,
        });
      } else if (pathname === '/api/notifications' && req.method === 'GET') {
        try { await notifications.sync(); } catch (e) { log.warn(`[notifications] sync ${ha.redact(e && e.message)}`); }
        sendJson(res, 200, notifications.payload(), { 'Cache-Control': 'no-store' });
      } else if (pathname === '/api/notifications/read' && req.method === 'POST') {
        const body = await readJson(req, 1024);
        const id = body && (body.all === true || body.id === 'all') ? 'all' : (body && body.id);
        const n = notifications.markRead(id || 'all');
        sendJson(res, 200, { ok: true, marked: n, ...notifications.payload() }, { 'Cache-Control': 'no-store' });
      } else if (pathname === '/api/state' && req.method === 'GET') sendJson(res, 200, snapshot());
      else if (pathname === '/api/weather' && req.method === 'GET') {
        try { const force = reqUrl.searchParams.get('refresh') === '1'; const wx = await weather.get({ fresh: force || reqUrl.searchParams.get('fresh') === '1', force }); sendJson(res, 200, { ...wx, updated: weather.updatedAt ? weather.updatedAt() : null, location: await location.get() }); }
        catch (e) { log.warn(`[weather] ${ha.redact(e && e.message)}`); sendJson(res, 502, { ok: false, error: 'Home Assistant request failed' }); }
      }
      else if (pathname === '/api/games' && req.method === 'GET') {
        try { sendJson(res, 200, { ok: true, ...(await games.cards(settings.get())) }, { 'Cache-Control': 'no-store' }); }
        catch { log.warn('[games] cards unavailable'); sendJson(res, 502, { ok: false, error: 'Games unavailable' }); }
      }
      else if (pathname === '/api/games/teams' && req.method === 'GET') {
        try { sendJson(res, 200, { ok: true, ...(await games.teams()) }, { 'Cache-Control': 'no-store' }); }
        catch { sendJson(res, 200, { ok: true, nfl: [], cfb: [] }, { 'Cache-Control': 'no-store' }); }
      }
      else if (pathname === '/api/games/logo' && req.method === 'GET') await handleGameLogo(res, new URL(req.url, 'http://x').searchParams);
      else if (pathname === '/api/buttons' && req.method === 'GET') {
        const st = settings.get();
        const items = (((st.buttons && st.buttons.items) || []).map((b) => ({
          id: b.id, name: b.name, room: b.room, show: b.show, press: b.press, action: b.action, cooldownSeconds: b.cooldownSeconds, cooldownMinutes: Math.round(b.cooldownSeconds / 60), enabled: b.enabled !== false,
        })));
        sendJson(res, 200, { ok: true, ...buttons.status(), items }, { 'Cache-Control': 'no-store' });
      } else if (pathname === '/api/buttons/dry-run' && req.method === 'POST') {
        if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'Forbidden' }); return; }
        let body;
        try { body = await readJson(req, 1024); } catch (e) {
          sendJson(res, e.status || 400, { ok: false, error: 'Invalid request' }); return;
        }
        const plan = await buttons.dryRun(body && body.id);
        sendJson(res, plan && plan.ok ? 200 : 409, { ok: !!(plan && plan.ok), ...plan }, { 'Cache-Control': 'no-store' });
      }
      else if (pathname === '/api/favorites' && req.method === 'GET') await handleFavorites(res);
      else if (pathname === '/api/favorites' && req.method === 'POST') await handleFavoriteEdit(req, res);
      else if (pathname === '/api/favorites/search' && req.method === 'GET') await handleFavoriteSearch(res, new URL(req.url, 'http://x').searchParams.get('q'));
      else if (pathname === '/api/settings' && (req.method === 'GET' || req.method === 'POST')) await handleSettings(req, res);
      else if (pathname === '/api/tvs' && req.method === 'GET') {
        try {
          const list = await tvCards();
          sendJson(res, 200, { ok: true, rooms: list, playing: list.filter((c) => c.state === 'playing').length, total: list.length });
        } catch { sendJson(res, 200, { ok: false, rooms: [], playing: 0, total: 0 }); }
      }
      else if (pathname === '/api/tvs/control' && req.method === 'GET') await handleTvState(res, new URL(req.url, 'http://x').searchParams.get('room'));
      else if (pathname === '/api/tvs/control' && req.method === 'POST') await handleTvControl(req, res);
      else if (pathname === '/api/rooms/now-playing' && req.method === 'GET') sendJson(res, 200, await roomsNowPlaying(), { 'Cache-Control': 'no-store' });
      else if (pathname === '/api/plex/now' && req.method === 'GET') sendJson(res, 200, plex && typeof plex.nowPlaying === 'function' ? await withRoomKeys(tvNamed(await plex.nowPlaying().catch(() => ({ ok: false, now: null })))) : { ok: true, now: null }, { 'Cache-Control': 'no-store' });
      else if (pathname === '/api/events' && req.method === 'GET') handleEvents(req, res);
      else if (pathname === '/api/wled-live' && req.method === 'GET') handleWledLive(req, res);
      else if (pathname.startsWith('/api/wallpaper')) await handleWallpaper(req, res, pathname);
      else if (pathname === '/api/room-images' || pathname.startsWith('/api/room-images/')) await handleRoomImages(req, res, pathname);
      else if (pathname === '/api/app-logos' || pathname.startsWith('/api/app-logos/')) await handleAppLogos(req, res, pathname);
      else if (pathname === '/api/app-background' || pathname.startsWith('/api/app-background/')) await handleAppBackground(req, res, pathname);
      else if (pathname === '/api/weather-backgrounds' || pathname.startsWith('/api/weather-backgrounds/')) await handleWeatherBackgrounds(req, res, pathname);
      else if (pathname === '/api/service' && req.method === 'POST') await handleService(req, res);
      else if (pathname === '/api/off' && req.method === 'POST') await handleBulkOff(req, res);
      else if (pathname === '/api/leaving' && req.method === 'POST') await handleLeaving(req, res);
      else if (pathname === '/api/audio' && req.method === 'POST') await handleAudio(req, res);
      else if (pathname === '/api/lights' && req.method === 'POST') await handleLights(req, res);
      else if (pathname === '/api/security' && req.method === 'POST') await handleSecurity(req, res);
      else if (pathname === '/api/spotify/browse' && req.method === 'GET') await handleSpotifyBrowse(res);
      else if (pathname === '/api/spotify/library' && req.method === 'GET') await handleSpotifyLibrary(res);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/spotify\/library\/([a-z]{1,16})$/))) await handleSpotifyLibrary(res, m[1]);
      else if ((pathname === '/api/spotify/web' || pathname === '/api/spotify/status') && req.method === 'GET') sendJson(res, 200, spotifyWebStatusPayload(), { 'Cache-Control': 'no-store' });
      else if (pathname === '/api/spotify/usage' && req.method === 'GET') sendJson(res, 200, { ok: true, ...spotifyWeb.usage() }, { 'Cache-Control': 'no-store' });
      else if (pathname === '/api/spotify/saved' && req.method === 'GET') await handleSpotifySaved(res, new URL(req.url, 'http://x').search);
      else if (pathname === '/api/spotify/edit' && req.method === 'POST') await handleSpotifyEdit(req, res);
      else if (pathname === '/api/spotify/connect' && req.method === 'POST') await handleSpotifyConnect(req, res);
      else if (pathname === '/api/spotify/search' && req.method === 'GET') await handleSpotifySearch(res, new URL(req.url, 'http://x').search);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/spotify\/thumb\/([^/]+)$/))) await handleSpotifyThumb(res, m[1]);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/spotify\/detail\/([^/]+)$/))) await handleSpotifyDetail(res, m[1]);
      else if (pathname === '/api/spotify/now' && req.method === 'GET') await handleSpotifyNow(res);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/spotify\/album-of\/([^/]+)$/))) await handleSpotifyAlbumOf(res, m[1]);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/camera\/([^/]+)$/))) await handleCamera(res, m[1]);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/camera\/([^/]+)\/info$/))) await handleCameraInfo(res, m[1]);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/hls\/([^/]+)\/(.+)$/))) await cameras.proxyHls(res, m[1], m[2], new URL(req.url, 'http://x').search);
      else if (req.method === 'GET' && (m = pathname.match(/^\/api\/media\/([^/]+)$/))) await handleMedia(res, m[1]);
      else if (pathname.startsWith('/api/luma/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) sendJson(res, 403, { ok: false, error: 'Forbidden' });
        else if (!(await luma.handle(req, res, pathname.slice(9), new URL(req.url, 'http://x').search))) sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      else if (pathname.startsWith('/api/p1s/')) {
        if (!(await p1s.handle(req, res, pathname.slice(8), sameOrigin, readJson))) sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      else if (pathname.startsWith('/api/tv/')) {
        if (req.method === 'POST' && !sameOrigin(req)) sendJson(res, 403, { ok: false, error: 'Forbidden' });
        else if (!(await livetv.handle(req, res, pathname.slice(7), new URL(req.url, 'http://x').search))) sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      else sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log.error('[http] unhandled', ha.redact(e && e.stack ? e.stack : e));
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Server error' }); else res.end();
    });
  });

  // Same gate as every other /api route: remote requests need a valid PIN session.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    let pathname;
    try { ({ pathname } = new URL(req.url, 'http://x')); } catch { rejectUpgrade(socket, 400, 'Bad Request'); return; }
    if (pathname !== '/api/webrtc') { rejectUpgrade(socket, 404, 'Not Found'); return; }
    if (gate.isRemote(req) && !gate.check(req)) { rejectUpgrade(socket, 401, 'Unauthorized'); return; }
    if (!sameOrigin(req)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
    relay.handleUpgrade(req, socket, head);
  });

  return {
    server, ha, model, gate, cameras, relay, audio, lights, spotifyWeb, weather, settings, notifications,
    start() {
      ha.start();
      buttons.start();
      notifications.sync().catch((e) => log.warn(`[notifications] ${ha.redact(e && e.message)}`));
      if (!notifyTimer) {
        notifyTimer = setInterval(() => {
          notifications.sync().catch((e) => log.warn(`[notifications] ${ha.redact(e && e.message)}`));
        }, 5 * 60 * 1000);
        if (notifyTimer.unref) notifyTimer.unref();
      }
    },
    listen(port, host) { return new Promise((resolve) => server.listen(port, host, () => { if (gamesTickOn) tickGames(); resolve(server.address().port); })); },
    close() {
      buttons.stop();
      ha.stop();
      weather.stop();
      if (notifyTimer) { clearInterval(notifyTimer); notifyTimer = 0; }
      clearTimeout(rebuildTimer);
      clearTimeout(gamesTimer);
      gamesTimer = 0;
      relay.closeAll();
      p1s.closeAll();
      wledLive.close();
      for (const c of clients) { try { c.end(); } catch { /* closed */ } }
      clients.clear();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createApp };
