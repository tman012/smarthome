'use strict';

// Live LED peek for one WLED controller (the Garage), read-only: WLED's own websocket at ws://<controller>/ws answers {"lv":true}
// with binary frames of LED colors, and also pushes JSON state (including the current preset id `ps` and playlist id `pl`)
// whenever something changes. One upstream connection is shared by every tablet and panel (WLED allows only a few websocket
// clients); it opens when the first viewer connects and closes when the last one leaves. Nothing here changes device state, and
// there is no polling: frames and state are pushed by the controller only while someone is watching. Preset and effect names
// are fetched on demand (GET /presets.json and GET /json/eff) and cached, and refreshed when an id has no name yet.

const PRIVATE_HOST = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const MAX_VIEWERS = 8;
const MIN_GAP_MS = 60; // at most ~16 frames a second to the tablet
const MAX_RETRIES = 4;
const GET_MS = 4000;

// The controller's address from Home Assistant's device registry (the WLED config URL): a private LAN address or nothing.
function hostOf(registries, entityId) {
  const reg = ((registries && registries.entities) || []).find((e) => e.entity_id === entityId);
  if (!reg || !reg.device_id || reg.platform !== 'wled') return '';
  const dev = ((registries && registries.devices) || []).find((d) => d.id === reg.device_id);
  if (!dev || !dev.configuration_url) return '';
  try {
    const h = new URL(dev.configuration_url).hostname;
    return PRIVATE_HOST.test(h) ? h : '';
  } catch { return ''; }
}

// WLED live frame: 'L', version, then RGB per LED (version 2, a matrix, carries width and height first). -> Uint8Array of RGB or null.
// Long strips are already every n-th LED from WLED (ESP32 cap 1024). We cap at maxDots and keep the brightest LED in each
// bucket so spaced-out bulbs (WLED spc) are not averaged into mud.
function parseFrame(bytes, maxDots = 160) {
  if (!bytes || bytes.length < 5 || bytes[0] !== 0x4c) return null;
  const start = bytes[1] === 2 ? 4 : 2;
  const n = Math.floor((bytes.length - start) / 3);
  if (n < 1) return null;
  const dots = Math.min(n, maxDots);
  const out = new Uint8Array(dots * 3);
  for (let d = 0; d < dots; d++) {
    const a = Math.floor((d * n) / dots); const b = Math.max(a + 1, Math.floor(((d + 1) * n) / dots));
    let br = 0; let bg = 0; let bb = 0; let best = -1;
    for (let i = a; i < b; i++) {
      const o = start + i * 3;
      const lum = bytes[o] + bytes[o + 1] + bytes[o + 2];
      if (lum > best) { best = lum; br = bytes[o]; bg = bytes[o + 1]; bb = bytes[o + 2]; }
    }
    out[d * 3] = br; out[d * 3 + 1] = bg; out[d * 3 + 2] = bb;
  }
  return out;
}

// WLED's websocket and GET /json/state use the same shape: a state object, or { state, info } on connect.
function parseState(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const s = (data.state && typeof data.state === 'object' && !Array.isArray(data.state)) ? data.state : data;
  if (!('ps' in s) && !('pl' in s) && !('on' in s) && !('seg' in s)) return null;
  const num = (v, fallback = -1) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const segs = Array.isArray(s.seg) ? s.seg : [];
  const fx = segs[0] && segs[0].fx != null ? num(segs[0].fx) : -1;
  return {
    on: typeof s.on === 'boolean' ? s.on : null,
    ps: num(s.ps),
    pl: num(s.pl),
    fx,
  };
}

// presets.json: { "1": { n: "Blue Bliss", ... }, "0": {} }. Keys stay strings; names keep their exact spelling (a trailing space stays).
function namesFromPresets(obj) {
  const map = Object.create(null);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return map;
  for (const [k, v] of Object.entries(obj)) {
    if (k === '0') continue;
    const n = v && typeof v === 'object' ? v.n : null;
    if (typeof n === 'string' && n.length) map[String(k)] = n;
  }
  return map;
}

function effectsFrom(list) {
  return Array.isArray(list) ? list.map((n) => (typeof n === 'string' ? n : '')) : [];
}

// Playlist id `pl` wins over preset id `ps` when a playlist is running. With neither, the current effect name is the fallback.
function resolveName(st, presetNames = {}, effectNames = []) {
  if (!st) return '';
  const id = (Number.isFinite(st.pl) && st.pl >= 0) ? st.pl : ((Number.isFinite(st.ps) && st.ps >= 0) ? st.ps : -1);
  if (id >= 0) {
    const n = presetNames[String(id)];
    return typeof n === 'string' ? n : '';
  }
  if (Number.isFinite(st.fx) && st.fx >= 0 && typeof effectNames[st.fx] === 'string' && effectNames[st.fx]) return effectNames[st.fx];
  return '';
}

async function getJson(fetchImpl, host, path) {
  if (typeof fetchImpl !== 'function' || !host || !PRIVATE_HOST.test(host)) return null;
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('?')) return null;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), GET_MS);
  try {
    const r = await fetchImpl(`http://${host}${path}`, { method: 'GET', signal: ac.signal, redirect: 'manual' });
    if (!r || !r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function createWledLive({ resolveHost, log = {}, WebSocketImpl = globalThis.WebSocket, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, fetchImpl } = {}) {
  const viewers = new Set();
  let ws = null; let timer = null; let tries = 0; let last = 0;
  let lastState = null;
  let presetNames = Object.create(null);
  let effectNames = [];
  let namesJob = null;
  const fetchFn = fetchImpl === undefined ? globalThis.fetch : fetchImpl;
  const say = (m) => (log.info || log.log || (() => {})).call(log, `[wled-live] ${m}`);

  const send = (event, data) => {
    const msg = `event: ${event}\ndata: ${data}\n\n`;
    for (const res of viewers) { try { res.write(msg); } catch { /* closed */ } }
  };

  function emitState() {
    if (!lastState) return;
    const name = resolveName(lastState, presetNames, effectNames);
    send('state', JSON.stringify({ on: lastState.on, ps: lastState.ps, pl: lastState.pl, fx: lastState.fx, name }));
  }

  function needNames(st) {
    if (!st) return false;
    const id = (st.pl >= 0) ? st.pl : st.ps;
    if (Number.isFinite(id) && id >= 0 && !presetNames[String(id)]) return true;
    if ((!Number.isFinite(id) || id < 0) && st.fx >= 0 && !effectNames[st.fx]) return true;
    return false;
  }

  function refreshNames(st) {
    if (!needNames(st) || typeof fetchFn !== 'function') return Promise.resolve();
    if (namesJob) return namesJob;
    const host = resolveHost();
    const id = st && ((st.pl >= 0) ? st.pl : st.ps);
    const wantPresets = Number.isFinite(id) && id >= 0 && !presetNames[String(id)];
    const wantEffects = (!Number.isFinite(id) || id < 0) && st && st.fx >= 0 && !effectNames[st.fx];
    namesJob = (async () => {
      try {
        if (wantPresets) {
          const raw = await getJson(fetchFn, host, '/presets.json');
          const got = namesFromPresets(raw);
          if (Object.keys(got).length) presetNames = Object.assign(Object.create(null), presetNames, got);
        }
        if (wantEffects) {
          const raw = await getJson(fetchFn, host, '/json/eff');
          const got = effectsFrom(raw);
          if (got.length) effectNames = got;
        }
      } finally {
        namesJob = null;
      }
    })();
    return namesJob;
  }

  function ingest(st) {
    if (!st) return Promise.resolve();
    lastState = st;
    return refreshNames(st).then(emitState);
  }

  function pullState() {
    if (typeof fetchFn !== 'function') return;
    const host = resolveHost();
    getJson(fetchFn, host, '/json/state').then((raw) => ingest(parseState(raw)));
  }

  function close() {
    if (timer) { clearTimer(timer); timer = null; }
    const s = ws; ws = null;
    if (s) { try { if (s.readyState === 1) s.send('{"lv":false}'); } catch { /* gone */ } try { s.close(); } catch { /* gone */ } }
  }

  function onMessage(ev) {
    if (typeof ev.data === 'string') {
      let parsed;
      try { parsed = JSON.parse(ev.data); } catch { return; }
      ingest(parseState(parsed));
      return;
    }
    const t = now();
    if (t - last < MIN_GAP_MS) return;
    const frame = parseFrame(new Uint8Array(ev.data));
    if (!frame) return;
    last = t;
    send('led', Buffer.from(frame).toString('base64'));
  }

  function open() {
    if (ws || !viewers.size) return;
    const host = resolveHost();
    if (!host || typeof WebSocketImpl !== 'function') { send('down', '1'); return; }
    let s;
    try { s = new WebSocketImpl(`ws://${host}/ws`); } catch { send('down', '1'); return; }
    ws = s;
    s.binaryType = 'arraybuffer';
    s.onopen = () => { tries = 0; try { s.send('{"lv":true}'); } catch { /* closed */ } pullState(); };
    s.onmessage = (ev) => { if (ws === s) onMessage(ev); };
    const gone = () => {
      if (ws !== s) return;
      ws = null;
      send('down', '1');
      if (viewers.size && tries < MAX_RETRIES) { tries += 1; timer = setTimer(() => { timer = null; open(); }, 4000 * tries); }
    };
    s.onclose = gone; s.onerror = gone;
  }

  // SSE viewer: the first one opens the shared connection, the last one to leave closes it.
  function attach(req, res) {
    if (viewers.size >= MAX_VIEWERS) { res.writeHead(429, { 'Content-Type': 'text/plain' }); res.end('Busy'); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 60000\n\n');
    viewers.add(res);
    if (lastState) emitState();
    if (viewers.size === 1) tries = 0;
    open();
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
    req.on('close', () => { clearInterval(beat); viewers.delete(res); if (!viewers.size) close(); });
  }

  return { attach, close, viewers: () => viewers.size, upstream: () => !!ws, lastState: () => lastState };
}

module.exports = { createWledLive, parseFrame, parseState, namesFromPresets, resolveName, hostOf, PRIVATE_HOST };
