'use strict';
// WebRTC signaling relay: the browser talks to this server over one websocket (/api/webrtc), and this
// server talks to Home Assistant's camera/webrtc/* commands with its own token. The browser then
// connects to the camera's media servers directly; no media passes through here.
//
// Browser -> server: start {sid, cam} | offer {sid, sdp} | candidate {sid, candidate} | stop {sid}
// Server -> browser: config {sid, configuration, dataChannel?, getCandidatesUpfront} | answer {sid, sdp}
//                    | candidate {sid, candidate} | error {sid, code, message}
const { accept } = require('./ws');

const SID = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_SDP = 24 * 1024;
const MAX_CANDIDATE = 2048;
const MAX_QUEUED = 64;
const SESSION_MAX_MS = 12 * 60e3;
const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302'] }];

const safeCode = (c, fallback) => (typeof c === 'string' && /^[a-z0-9_]{1,48}$/.test(c) ? c : fallback);

function cleanIceServers(list) {
  if (!Array.isArray(list)) return undefined;
  const out = [];
  for (const s of list.slice(0, 8)) {
    if (!s || typeof s !== 'object') continue;
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === 'string' && /^(stun|stuns|turn|turns):/i.test(u)).slice(0, 8);
    if (!urls.length) continue;
    const e = { urls };
    if (typeof s.username === 'string') e.username = s.username;
    if (typeof s.credential === 'string') e.credential = s.credential;
    out.push(e);
  }
  return out;
}

// HA's RTCConfiguration, limited to the fields the browser needs.
function cleanConfiguration(cfg) {
  const out = {};
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const ice = cleanIceServers(c.iceServers || c.ice_servers);
  out.iceServers = ice && ice.length ? ice : DEFAULT_ICE;
  if (c.iceTransportPolicy === 'relay' || c.iceTransportPolicy === 'all') out.iceTransportPolicy = c.iceTransportPolicy;
  if (Number.isInteger(c.iceCandidatePoolSize) && c.iceCandidatePoolSize >= 0 && c.iceCandidatePoolSize <= 10) out.iceCandidatePoolSize = c.iceCandidatePoolSize;
  return out;
}

// HA sends either a bare candidate string (older releases) or an RTCIceCandidateInit-style object.
// An empty candidate means "end of candidates" and is dropped.
function cleanCandidate(c) {
  if (typeof c === 'string') return c && c.length <= MAX_CANDIDATE ? { candidate: c, sdpMid: null, sdpMLineIndex: null } : null;
  if (!c || typeof c !== 'object' || typeof c.candidate !== 'string' || !c.candidate || c.candidate.length > MAX_CANDIDATE) return null;
  const mid = c.sdpMid !== undefined ? c.sdpMid : c.sdp_mid;
  const line = c.sdpMLineIndex !== undefined ? c.sdpMLineIndex : c.sdp_m_line_index;
  return {
    candidate: c.candidate,
    sdpMid: typeof mid === 'string' ? mid : null,
    sdpMLineIndex: Number.isInteger(line) ? line : null,
  };
}

function createRelay({ ha, cameras, log, maxConnections = 8, maxSessions = 12, sessionMaxMs = SESSION_MAX_MS }) {
  const conns = new Set();
  let sessionCount = 0;

  function handleUpgrade(req, socket, head) {
    if (conns.size >= maxConnections) { socket.destroy(); return; }
    const conn = accept(req, socket, head, { maxPayload: 64 * 1024 });
    if (!conn) return;
    conns.add(conn);
    const sessions = new Map();

    const cleanup = (s) => {
      if (s.closed) return;
      s.closed = true;
      clearTimeout(s.timer);
      if (sessions.get(s.sid) === s) sessions.delete(s.sid);
      sessionCount -= 1;
      if (s.subId) ha.unsubscribe(s.subId).catch(() => {});
    };
    const fail = (s, code) => {
      if (s.closed) return;
      conn.send({ type: 'error', sid: s.sid, code, message: 'Camera stream failed' });
      cleanup(s);
    };

    async function onStart(m) {
      if (typeof m.sid !== 'string' || !SID.test(m.sid)) return;
      const sid = m.sid;
      if (sessions.has(sid)) return;
      const reject = (code) => conn.send({ type: 'error', sid, code, message: 'Camera stream failed' });
      if (!cameras.isCamera(m.cam)) { reject('unknown_camera'); return; }
      if (sessions.size >= 4 || sessionCount >= maxSessions) { reject('too_many_streams'); return; }
      const s = {
        sid, cam: m.cam, subId: null, haSession: null, queue: [], closed: false, offered: false,
        timer: setTimeout(() => fail(s, 'expired'), sessionMaxMs),
      };
      s.timer.unref();
      sessions.set(sid, s); sessionCount += 1;
      let cfg;
      try { cfg = await ha.command({ type: 'camera/webrtc/get_client_config', entity_id: s.cam }); } catch (e) {
        if (!ha.connected) { fail(s, 'ha_unavailable'); return; }
        cfg = null;
      }
      if (s.closed) return;
      const out = { type: 'config', sid, configuration: cleanConfiguration(cfg && cfg.configuration), getCandidatesUpfront: !!(cfg && (cfg.getCandidatesUpfront || cfg.get_candidates_upfront)) };
      const dc = cfg && (cfg.dataChannel || cfg.data_channel);
      if (typeof dc === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(dc)) out.dataChannel = dc;
      conn.send(out);
    }

    async function sendCandidate(s, cand) {
      const send = (candidate) => ha.command({ type: 'camera/webrtc/candidate', entity_id: s.cam, session_id: s.haSession, candidate });
      try {
        try { await send(cand); } catch (e) {
          if (e.code !== 'invalid_format') throw e;
          await send(cand.candidate);
        }
      } catch (e) { log.warn(`[cam] ${s.cam} candidate rejected: ${ha.redact(e.message)}`); }
    }

    function onHaEvent(s, ev) {
      if (s.closed || !ev) return;
      if (ev.type === 'session' && typeof ev.session_id === 'string') {
        s.haSession = ev.session_id;
        const q = s.queue; s.queue = [];
        for (const c of q) sendCandidate(s, c);
      } else if (ev.type === 'answer' && typeof ev.answer === 'string') {
        conn.send({ type: 'answer', sid: s.sid, sdp: ev.answer });
      } else if (ev.type === 'candidate') {
        const c = cleanCandidate(ev.candidate);
        if (c) conn.send({ type: 'candidate', sid: s.sid, candidate: c });
      } else if (ev.type === 'error') {
        log.warn(`[cam] ${s.cam} stream error: ${ha.redact(ev.code || 'unknown')}`);
        fail(s, safeCode(ev.code, 'stream_error'));
      }
    }

    async function onOffer(m) {
      const s = sessions.get(m.sid);
      if (!s || s.offered || s.closed) return;
      if (typeof m.sdp !== 'string' || !m.sdp || m.sdp.length > MAX_SDP) { fail(s, 'bad_offer'); return; }
      s.offered = true;
      try {
        const id = await ha.subscribe({ type: 'camera/webrtc/offer', entity_id: s.cam, offer: m.sdp }, {
          onEvent: (ev) => onHaEvent(s, ev),
          onClose: () => { s.subId = null; fail(s, 'ha_disconnected'); },
        });
        if (s.closed) { ha.unsubscribe(id).catch(() => {}); return; }
        s.subId = id;
      } catch (e) {
        log.warn(`[cam] ${s.cam} offer failed: ${ha.redact(e.message)}`);
        fail(s, safeCode(e.code, 'offer_failed'));
      }
    }

    function onCandidate(m) {
      const s = sessions.get(m.sid);
      const c = cleanCandidate(m.candidate);
      if (!s || s.closed || !c) return;
      if (s.haSession) sendCandidate(s, c);
      else if (s.queue.length < MAX_QUEUED) s.queue.push(c);
    }

    conn.on('message', (text) => {
      let m;
      try { m = JSON.parse(text); } catch { return; }
      if (!m || typeof m !== 'object') return;
      const run = (p) => p.catch((e) => log.error('[cam] relay', ha.redact(e && e.message)));
      if (m.type === 'start') run(onStart(m));
      else if (m.type === 'offer') run(onOffer(m));
      else if (m.type === 'candidate') onCandidate(m);
      else if (m.type === 'stop') { const s = sessions.get(m.sid); if (s) cleanup(s); }
    });
    conn.on('close', () => {
      conns.delete(conn);
      for (const s of [...sessions.values()]) cleanup(s);
    });
  }

  return {
    handleUpgrade,
    stats: () => ({ connections: conns.size, sessions: sessionCount }),
    closeAll() { for (const c of [...conns]) c.close(1001); },
  };
}

module.exports = { createRelay, cleanConfiguration, cleanCandidate };
