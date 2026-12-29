'use strict';
// 3D Printer: a narrow proxy to the P1S monitor (p1s-monitor, P1S_URL). The PWA calls /api/p1s/<route>; only the routes below are
// passed on. The P1S monitor treats LAN requests as its owner, so this server's own PIN gate and same-origin check protect them; no
// cookies, Host or forwarded headers are sent upstream. The camera's MJPEG stream is piped through unbuffered and the upstream
// request is aborted as soon as the client goes away.
const { Readable } = require('stream');

const ACTIONS = new Set(['pause', 'resume', 'stop', 'light_on', 'light_off']);
// Settings, each with a whole number: speed 1-4 (Silent to Ludicrous), the heatbed's target, a fan in percent. The P1S monitor checks them too.
const SETTINGS = { speed: [1, 4], bed_temp: [0, 100], fan: [0, 100] };
const FANS = new Set(['part', 'aux', 'chamber']);
const STATUS_KEYS = [
  'state', 'stage', 'percent', 'remainingMin', 'nozzleTemp', 'nozzleTarget', 'bedTemp', 'bedTarget', 'printName', 'displayName',
  'subtaskId', 'layerNum', 'totalLayers', 'speed', 'printError', 'active', 'lightsOn', 'plateIdx', 'previewPlate', 'plateType',
  'quality', 'connected', 'lastUpdate', 'startedAt', 'fanPart', 'fanAux', 'fanChamber',
];
const MEDIA = {
  '/preview': { up: '/api/preview', type: /^image\//, timeout: 10000 },
  '/webcam/snapshot': { up: '/webcam/snapshot', type: /^image\//, timeout: 10000 },
};
const STREAM = '/webcam/stream';
const MAX_STREAMS = 4;

const str = (v, n = 160) => (typeof v === 'string' ? v.slice(0, n) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const hex = (v) => { const m = /^#?([0-9a-f]{6})/i.exec(String(v || '')); return m ? m[1].toUpperCase() : ''; };

// Only the fields the 3D Printer screen draws, in plain types.
function cleanStatus(j) {
  const o = {};
  for (const k of STATUS_KEYS) {
    const v = j ? j[k] : undefined;
    if (typeof v === 'boolean') o[k] = v;
    else if (typeof v === 'number' || (typeof v === 'string' && /^(percent|remainingMin|nozzleTemp|nozzleTarget|bedTemp|bedTarget|layerNum|totalLayers|speed|printError|plateIdx|previewPlate)$/.test(k))) o[k] = num(v);
    else if (typeof v === 'string') o[k] = str(v);
    else o[k] = null;
  }
  o.connected = !!(j && j.connected);
  o.active = !!(j && j.active);
  o.lightsOn = !!(j && j.lightsOn);
  o.jobFilaments = (Array.isArray(j && j.jobFilaments) ? j.jobFilaments : []).slice(0, 16).map((f) => ({
    type: str(f && f.type, 24), color: hex(f && f.color), usedG: num(f && f.usedG), slot: str(f && f.slot, 8), remain: num(f && f.remain),
  }));
  o.ams = (Array.isArray(j && j.ams) ? j.ams : []).slice(0, 16).map((t) => ({
    tray: num(t && t.tray), type: str(t && t.type, 24), color: hex(t && t.color), remain: num(t && t.remain), active: !!(t && t.active),
  }));
  o.amsUnits = (Array.isArray(j && j.amsUnits) ? j.amsUnits : []).slice(0, 4).map((u) => ({ unit: num(u && u.unit), level: num(u && u.level), humidity: num(u && u.humidity) }));
  return o;
}

function createP1s({ base = 'http://192.168.1.62:5080', log = console, fetchImpl = fetch } = {}) {
  const root = String(base || '').replace(/\/+$/, '');
  const streams = new Set();

  const json = (res, code, obj) => {
    if (res.headersSent || res.destroyed) return;
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };

  async function call(path, { method = 'GET', body = null, timeout = 6000, signal = null } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      return { up: await fetchImpl(root + path, {
        method, signal: ac.signal, redirect: 'manual',
        headers: { Accept: method === 'GET' ? '*/*' : 'application/json', 'Accept-Encoding': 'identity', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body } : {}),
      }), ac, timer };
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
  }

  async function status(res) {
    let r;
    try {
      r = await call('/api/status', { timeout: 6000 });
      const j = r.up.ok ? await r.up.json() : null;
      clearTimeout(r.timer);
      if (!j || typeof j !== 'object') { json(res, 502, { ok: false, reachable: false, ...cleanStatus(null), state: 'Offline' }); return; }
      json(res, 200, { ok: true, reachable: true, ...cleanStatus(j) });
    } catch {
      if (r) clearTimeout(r.timer);
      json(res, 502, { ok: false, reachable: false, ...cleanStatus(null), state: 'Offline' });
    }
  }

  async function media(res, spec) {
    let r;
    try {
      r = await call(spec.up, { timeout: spec.timeout });
    } catch { json(res, 502, { ok: false, error: '3D printer is not reachable' }); return; }
    const type = r.up.headers.get('content-type') || '';
    if (!r.up.ok || !spec.type.test(type)) {
      clearTimeout(r.timer);
      try { await r.up.body?.cancel(); } catch { /* gone */ }
      json(res, r.up.ok ? 502 : (r.up.status === 404 ? 404 : 502), { ok: false, error: 'No picture' });
      return;
    }
    let buf;
    try { buf = Buffer.from(await r.up.arrayBuffer()); } catch { clearTimeout(r.timer); json(res, 502, { ok: false, error: 'No picture' }); return; }
    clearTimeout(r.timer);
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
    res.end(buf);
  }

  // MJPEG: headers are written as soon as the camera answers, every part is passed on as it arrives, and the upstream request is
  // aborted the moment the client disconnects (or the server closes).
  async function stream(req, res) {
    if (streams.size >= MAX_STREAMS) {
      // The oldest viewer is almost always a page that went away without closing its socket yet.
      const oldest = streams.values().next().value;
      if (oldest) oldest();
    }
    const ac = new AbortController();
    let src = null;
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      streams.delete(stop);
      ac.abort();
      if (src) src.destroy();
      if (!res.destroyed) { try { res.destroy(); } catch { /* gone */ } }
    };
    streams.add(stop);
    req.on('close', stop);
    res.on('close', stop);
    let up;
    const timer = setTimeout(() => ac.abort(), 10000);
    try {
      up = await fetchImpl(root + STREAM, { signal: ac.signal, redirect: 'manual', headers: { Accept: '*/*', 'Accept-Encoding': 'identity' } });
    } catch {
      clearTimeout(timer);
      if (!done) { streams.delete(stop); done = true; json(res, 502, { ok: false, error: 'Camera is not reachable' }); }
      return;
    }
    clearTimeout(timer);
    const type = up.headers.get('content-type') || '';
    if (done) { try { await up.body?.cancel(); } catch { /* gone */ } return; }
    if (!up.ok || !/^multipart\/x-mixed-replace/i.test(type) || !up.body) {
      try { await up.body?.cancel(); } catch { /* gone */ }
      streams.delete(stop); done = true;
      json(res, 502, { ok: false, error: 'Camera is not reachable' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': type, 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', Connection: 'close',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'",
    });
    if (res.flushHeaders) res.flushHeaders();
    if (res.socket) res.socket.setNoDelay(true);
    src = Readable.fromWeb(up.body);
    src.on('error', stop);
    src.on('end', stop);
    src.pipe(res);
  }

  async function command(req, res, readJson) {
    let body;
    try { body = await readJson(req, 256); } catch (e) { json(res, e.status || 400, { ok: false, error: 'Invalid request' }); return; }
    const action = body && typeof body.action === 'string' ? body.action : '';
    const range = Object.hasOwn(SETTINGS, action) ? SETTINGS[action] : null;
    if (!ACTIONS.has(action) && !range) { json(res, 400, { ok: false, error: 'Unknown action' }); return; }
    const send = { action };
    if (range) {
      if (!Number.isInteger(body.value) || body.value < range[0] || body.value > range[1] || (action === 'fan' && !FANS.has(body.fan))) { json(res, 400, { ok: false, error: 'Invalid value' }); return; }
      send.value = body.value;
      if (action === 'fan') send.fan = body.fan;
    }
    let r;
    try {
      r = await call('/api/command', { method: 'POST', body: JSON.stringify(send), timeout: 8000 });
      const j = await r.up.json().catch(() => ({}));
      clearTimeout(r.timer);
      log.log(`[p1s] ${Object.values(send).join(' ')} -> ${r.up.status}`);
      if (r.up.status === 409) { json(res, 409, { ok: false, action, refused: true }); return; } // the printer said no
      json(res, r.up.ok && j && j.ok !== false ? 200 : (r.up.status === 503 ? 503 : 502), { ok: !!(r.up.ok && j && j.ok !== false), action, ...(range ? { confirmed: !!(j && j.confirmed) } : {}) });
    } catch {
      if (r) clearTimeout(r.timer);
      json(res, 502, { ok: false, action, error: '3D printer is not reachable' });
    }
  }

  // v2.9.277: the phone app's 3D Printer page: the printer's own name, and its notifications (the P1S monitor sends them itself).
  async function ask(path, body = null) {
    let r;
    try {
      r = await call(path, body ? { method: 'POST', body: JSON.stringify(body) } : {});
      return r.up.ok ? await r.up.json() : null;
    } catch { return null; } finally { if (r) clearTimeout(r.timer); }
  }
  async function push(what, req, res, readJson) {
    let b;
    try { b = await readJson(req, 4096); } catch (e) { json(res, e.status || 400, { ok: false, error: 'Invalid request' }); return; }
    const endpoint = str(b && b.endpoint, 1024);
    const k = (b && b.keys) || {};
    if (!/^https:\/\/[^\s]+$/.test(endpoint) || (what === 'subscribe' && !(/^[\w-]{20,200}$/.test(k.p256dh) && /^[\w-]{10,100}$/.test(k.auth)))) { json(res, 400, { ok: false, error: 'Invalid request' }); return; }
    if (what === 'status') { const j = await ask(`/api/push/status?endpoint=${encodeURIComponent(endpoint)}`); json(res, j ? 200 : 502, { ok: !!j, subscribed: !!(j && j.subscribed) }); return; }
    const j = await ask(`/api/push/${what}`, what === 'subscribe' ? { endpoint, keys: { p256dh: k.p256dh, auth: k.auth } } : { endpoint });
    json(res, j && j.ok ? 200 : 502, { ok: !!(j && j.ok) });
  }

  // -> true when the route is one of ours (and has been answered).
  async function handle(req, res, sub, sameOrigin, readJson) {
    if (sub === '/command') {
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return true; }
      if (!sameOrigin(req)) { json(res, 403, { ok: false, error: 'Forbidden' }); return true; }
      await command(req, res, readJson);
      return true;
    }
    if (/^\/push\/(status|subscribe|unsubscribe)$/.test(sub)) {
      if (req.method !== 'POST') { json(res, 405, { ok: false }); return true; }
      if (!sameOrigin(req)) { json(res, 403, { ok: false, error: 'Forbidden' }); return true; }
      await push(sub.slice(6), req, res, readJson);
      return true;
    }
    if (req.method !== 'GET') return false;
    if (sub === '/push/key') { const j = await ask('/api/push/public-key'); const key = str(j && j.publicKey, 200); json(res, key ? 200 : 502, { ok: !!key, key }); return true; }
    if (sub === '/name') { const j = await ask('/printer-info/printer.json'); json(res, 200, { ok: true, name: str(j && j.name, 60).trim() || str(j && j.modelName, 60).trim() }); return true; }
    if (sub === '/status') { await status(res); return true; }
    if (sub === STREAM) { await stream(req, res); return true; }
    if (MEDIA[sub]) { await media(res, MEDIA[sub]); return true; }
    return false;
  }

  return {
    handle,
    stats: () => ({ streams: streams.size }),
    closeAll() { for (const s of [...streams]) s(); },
  };
}

module.exports = { createP1s, cleanStatus, ACTIONS };
