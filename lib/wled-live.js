'use strict';
// Live LED peek for one WLED controller (the Garage), read-only: WLED's own websocket at ws://<controller>/ws answers {"lv":true}
// with binary frames of LED colors. One upstream connection is shared by every tablet and panel (WLED allows only a few websocket
// clients); it opens when the first viewer connects and closes when the last one leaves. Nothing here changes device state, and
// there is no polling: frames are pushed by the controller only while someone is watching.

const PRIVATE_HOST = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const MAX_VIEWERS = 8;
const MIN_GAP_MS = 60; // at most ~16 frames a second to the tablet
const MAX_RETRIES = 4;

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

function createWledLive({ resolveHost, log = {}, WebSocketImpl = globalThis.WebSocket, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  const viewers = new Set();
  let ws = null; let timer = null; let tries = 0; let last = 0;
  const say = (m) => (log.info || log.log || (() => {})).call(log, `[wled-live] ${m}`);

  const send = (event, data) => {
    const msg = `event: ${event}\ndata: ${data}\n\n`;
    for (const res of viewers) { try { res.write(msg); } catch { /* closed */ } }
  };

  function close() {
    if (timer) { clearTimer(timer); timer = null; }
    const s = ws; ws = null;
    if (s) { try { if (s.readyState === 1) s.send('{"lv":false}'); } catch { /* gone */ } try { s.close(); } catch { /* gone */ } }
  }

  function open() {
    if (ws || !viewers.size) return;
    const host = resolveHost();
    if (!host || typeof WebSocketImpl !== 'function') { send('down', '1'); return; }
    let s;
    try { s = new WebSocketImpl(`ws://${host}/ws`); } catch { send('down', '1'); return; }
    ws = s;
    s.binaryType = 'arraybuffer';
    s.onopen = () => { tries = 0; try { s.send('{"lv":true}'); } catch { /* closed */ } };
    s.onmessage = (ev) => {
      if (ws !== s || typeof ev.data === 'string') return;
      const t = now();
      if (t - last < MIN_GAP_MS) return;
      const frame = parseFrame(new Uint8Array(ev.data));
      if (!frame) return;
      last = t;
      send('led', Buffer.from(frame).toString('base64'));
    };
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
    if (viewers.size === 1) tries = 0;
    open();
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
    req.on('close', () => { clearInterval(beat); viewers.delete(res); if (!viewers.size) close(); });
  }

  return { attach, close, viewers: () => viewers.size, upstream: () => !!ws };
}

module.exports = { createWledLive, parseFrame, hostOf, PRIVATE_HOST };
