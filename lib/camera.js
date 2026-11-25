'use strict';
// Camera paths. For every camera entity the server works out which way a real picture can be shown:
//   webrtc  HA websocket signaling (camera/webrtc/*), relayed to the browser by lib/relay.js
//   hls     HA camera/stream playlist, proxied here so HA's URLs and the token stay server-side
//   still   camera_proxy snapshot, only when it is a real image (not HA's generic placeholder)
// Capabilities and the still probe are cached; nothing in here ever returns the HA token, a camera
// access_token or an HA stream URL to a client.
const crypto = require('crypto');

const FEATURE_STREAM = 2;
const CACHE_MS = 5 * 60e3;
const RETRY_MS = 30e3;
const MAX_IMAGE = 6 * 1024 * 1024;
const MAX_SEGMENT = 24 * 1024 * 1024;
const HLS_BASE_MS = 4 * 60e3;
const CAMERA_ID = /^camera\.[a-z0-9_]+$/;

const MIME_HLS = { m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', m4s: 'video/mp4', ts: 'video/mp2t', aac: 'audio/aac', m4a: 'audio/mp4' };

const streamType = (t) => { const s = String(t || '').toLowerCase(); return s === 'web_rtc' || s === 'webrtc' ? 'web_rtc' : s === 'hls' ? 'hls' : ''; };

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

// -> { type, bytes, sha, w, h, gray }  (w/h 0 when the format is not parsed)
function inspectImage(buf, contentType) {
  const meta = { type: String(contentType || ''), bytes: buf.length, sha: crypto.createHash('sha256').update(buf).digest('hex'), w: 0, h: 0, gray: false };
  if (buf.length > 33 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('latin1', 12, 16) === 'IHDR') {
    meta.w = buf.readUInt32BE(16); meta.h = buf.readUInt32BE(20);
    meta.gray = buf[25] === 0 || buf[25] === 4;
    meta.format = 'png';
  } else if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    const d = jpegSize(buf);
    if (d) { meta.w = d.w; meta.h = d.h; }
    meta.format = 'jpeg';
  }
  return meta;
}

// Why a single image cannot be a real camera picture, or null. HA's own placeholder for cameras
// without a still is a ~2.7 KB 640x480 grayscale PNG.
function stillProblem(meta) {
  if (meta.bytes < 512) return 'tiny';
  if (meta.w && meta.h && (meta.w < 32 || meta.h < 32)) return 'tiny';
  if (meta.format === 'png' && meta.gray && meta.bytes <= 8192) return 'generic';
  return null;
}

const safeText = (v, n = 40) => String(v == null ? '' : v).replace(/[^\x20-\x7e]/g, '').slice(0, n);

function createCameras({ ha, model, log }) {
  const caps = new Map();
  const stills = new Map();
  const hls = new Map();
  const seen = new Set();
  let announcedEmpty = false;

  const isCamera = (id) => CAMERA_ID.test(String(id)) && model.has(id);
  const cameraIds = () => Object.keys(model.built.entities).filter((id) => id.startsWith('camera.'));
  const attrsOf = (id) => ((ha.states.get(id) || {}).attributes) || {};
  const fresh = (e, ms) => e && Date.now() - e.at < ms;

  // -> { types: ['web_rtc', 'hls'], source: 'ha' | 'attribute' | 'none' } or null while HA is unreachable
  async function capabilities(id, force) {
    const c = caps.get(id);
    if (!force && fresh(c, c && c.ttl)) return c.value;
    let value; let ttl = CACHE_MS;
    try {
      const r = await ha.command({ type: 'camera/capabilities', entity_id: id });
      const types = [...new Set(((r && r.frontend_stream_types) || []).map(streamType).filter(Boolean))];
      value = { types, source: 'ha' };
    } catch (e) {
      if (!ha.connected) return null;
      const fst = streamType(attrsOf(id).frontend_stream_type);
      value = { types: fst ? [fst] : [], source: fst ? 'attribute' : 'none' };
      if (e.code !== 'unknown_command') ttl = RETRY_MS;
    }
    caps.set(id, { at: Date.now(), ttl, value });
    return value;
  }

  async function fetchStill(id) {
    const up = await ha.fetchPath(`/api/camera_proxy/${id}`);
    const type = String(up.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!up.ok || !type.startsWith('image/')) { await up.arrayBuffer().catch(() => null); throw new Error(`still ${up.status}`); }
    const buf = Buffer.from(await up.arrayBuffer());
    if (buf.length > MAX_IMAGE) throw new Error('still too large');
    const meta = inspectImage(buf, type);
    stills.set(id, { at: Date.now(), ttl: CACHE_MS, meta });
    return { buf, type, meta };
  }

  async function probeStill(id, force) {
    const s = stills.get(id);
    if (!force && fresh(s, s && s.ttl)) return s;
    try { await fetchStill(id); } catch (e) { stills.set(id, { at: Date.now(), ttl: RETRY_MS, meta: null, error: ha.redact(e.message) }); }
    return stills.get(id);
  }

  // 'tiny' | 'generic' | 'duplicate' | null (null also when there is no probe result yet)
  function placeholderReason(id) {
    const s = stills.get(id);
    if (!s || !s.meta) return null;
    const own = stillProblem(s.meta);
    if (own) return own;
    for (const [other, o] of stills) {
      if (other !== id && o.meta && o.meta.sha === s.meta.sha && model.has(other)) return 'duplicate';
    }
    return null;
  }

  async function info(id) {
    const view = model.built.entities[id];
    const base = { id, state: view.state, modes: [], streamTypes: [], still: false, placeholder: false };
    if (!ha.connected) return { ...base, reason: 'ha_unavailable' };
    if (view.state === 'unavailable') return { ...base, reason: 'unavailable' };
    const [cap, still] = await Promise.all([capabilities(id), probeStill(id)]);
    if (!cap) return { ...base, reason: 'ha_unavailable' };
    const features = Number(attrsOf(id).supported_features) || 0;
    const types = cap.types;
    const reason = placeholderReason(id);
    const stillOk = !!(still && still.meta) && !reason;
    const modes = [];
    if (types.includes('web_rtc')) modes.push('webrtc');
    if (types.includes('hls') || (!types.length && cap.source !== 'ha' && (features & FEATURE_STREAM))) modes.push('hls');
    if (stillOk) modes.push('still');
    return {
      ...base, modes, streamTypes: types, still: stillOk, placeholder: !!reason,
      ...(reason ? { placeholderReason: reason } : {}),
      ...(modes.length ? {} : { reason: 'no_picture' }),
    };
  }

  // One [cam] line per camera the first time it shows up, so Ops can see what each camera reports. Cameras
  // that appear later (new integration, re-enabled entity) get probed and logged the same way.
  // Whitelisted fields only.
  async function discover() {
    for (const id of [...seen]) if (!model.has(id)) { seen.delete(id); caps.delete(id); stills.delete(id); hls.delete(id); }
    const ids = cameraIds().filter((id) => !seen.has(id));
    if (!ids.length) {
      if (!seen.size && !announcedEmpty) { announcedEmpty = true; log.log('[cam] no camera entities in Home Assistant'); }
      return;
    }
    for (const id of ids) seen.add(id);
    await Promise.all(ids.map(async (id) => { await capabilities(id, true); await probeStill(id, true); }));
    for (const id of ids) {
      const a = attrsOf(id); const c = (caps.get(id) || {}).value; const s = stills.get(id) || {}; const m = s.meta;
      const reason = placeholderReason(id);
      const feat = Number(a.supported_features) || 0;
      const still = m ? `${m.format || m.type} ${m.w && m.h ? `${m.w}x${m.h}` : 'unknown size'}${m.gray ? ' gray' : ''} ${m.bytes}B sha=${m.sha.slice(0, 8)}` : `unavailable (${safeText(s.error, 60) || 'no probe'})`;
      const modes = (await info(id)).modes;
      log.log(`[cam] ${id} state=${safeText((ha.states.get(id) || {}).state)} brand="${safeText(a.brand)}" model="${safeText(a.model_name || a.model)}" supported_features=${feat}${feat & FEATURE_STREAM ? ' (stream)' : ''} frontend_stream_type=${safeText(a.frontend_stream_type) || 'absent'} capabilities=${c ? (c.types.join(',') || 'none') : 'unknown'} (${c ? c.source : 'n/a'}) still=${still} placeholder=${reason || 'no'} modes=${modes.join(',') || 'none'}`);
    }
  }

  // A camera that was unavailable when first probed has nothing useful cached: probe and log it again once it is back.
  function recovered(id) {
    caps.delete(id); stills.delete(id); hls.delete(id);
    seen.delete(id);
    return discover();
  }

  function reset() { caps.clear(); stills.clear(); hls.clear(); }

  async function hlsBase(id, force) {
    const c = hls.get(id);
    if (!force && fresh(c, HLS_BASE_MS)) return c.base;
    const r = await ha.command({ type: 'camera/stream', entity_id: id, format: 'hls' });
    let u;
    try { u = new URL(String(r && r.url), ha.baseUrl + '/'); } catch { throw new Error('bad stream url'); }
    const m = u.pathname.match(/^\/api\/hls\/([A-Za-z0-9_-]+)\/master_playlist\.m3u8$/);
    if (!m || u.origin !== new URL(ha.baseUrl).origin) throw new Error('unexpected stream url');
    const base = { path: `/api/hls/${m[1]}`, token: m[1], search: u.search };
    hls.set(id, { at: Date.now(), base });
    return base;
  }

  // GET /api/hls/<camera>/<rest>: playlists are rewritten, segments are passed through.
  async function proxyHls(res, id, rest, query) {
    const deny = (code) => { res.writeHead(code, { 'Cache-Control': 'no-store' }); res.end(); };
    if (!isCamera(id) || !/^[A-Za-z0-9_\-./]{1,160}$/.test(rest) || rest.includes('..') || rest.includes('//') || rest.startsWith('/')) { deny(404); return; }
    if (!/^(\?[A-Za-z0-9_\-=&.%,]{0,300})?$/.test(query)) { deny(400); return; }
    const ext = rest.split('.').pop().toLowerCase();
    if (!MIME_HLS[ext]) { deny(404); return; }
    let base;
    try { base = await hlsBase(id, rest === 'master_playlist.m3u8'); } catch { deny(502); return; }
    let up;
    try { up = await ha.fetchPath(`${base.path}/${rest}${query || (rest === 'master_playlist.m3u8' ? base.search : '')}`); } catch { deny(502); return; }
    if (!up.ok) { await up.arrayBuffer().catch(() => null); if (up.status === 404) hls.delete(id); deny(up.status === 404 ? 404 : 502); return; }
    const buf = Buffer.from(await up.arrayBuffer());
    if (buf.length > MAX_SEGMENT) { deny(502); return; }
    let body = buf;
    if (ext === 'm3u8') {
      const ours = `/api/hls/${id}`;
      let t = buf.toString('utf8');
      t = t.split(ha.baseUrl + base.path).join(ours).split(base.path).join(ours);
      if (t.includes(base.token)) { deny(502); return; }
      body = Buffer.from(t);
    }
    res.writeHead(200, {
      'Content-Type': MIME_HLS[ext], 'Content-Length': body.length, 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  }

  return { isCamera, info, fetchStill, placeholderReason, discover, recovered, reset, proxyHls, capabilities, cameraIds };
}

module.exports = { createCameras, inspectImage, stillProblem };
