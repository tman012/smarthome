// Live picture for one camera tile. Asks the server which paths a camera supports (/api/camera/<id>/info)
// and tries them in order: WebRTC (signaling relayed by our server), HLS, then a polled still.
// No DOM lookups and no globals beyond `env`, so it runs the same under test.
export const TIMING = {
  renewMs: 4 * 60 * 1000, // Nest WebRTC streams expire after about 5 minutes: swap in a new one before that
  renewRetryMs: 30 * 1000,
  connectMs: 15 * 1000,
  playMs: 10 * 1000,
  disconnectGraceMs: 6 * 1000,
  stillMs: 4000,
  stillFailures: 3,
  retryMinMs: 2000,
  retryMaxMs: 30000,
  hlsStallMs: 20 * 1000,
  hlsPollMs: 5000,
  relayIdleMs: 3000,
};

const WS_PATH = '/api/webrtc';
const HLS_MIME = 'application/vnd.apple.mpegurl';

function defaultEnv() {
  const g = globalThis;
  return {
    fetch: g.fetch ? g.fetch.bind(g) : null,
    WebSocket: g.WebSocket,
    RTCPeerConnection: g.RTCPeerConnection,
    MediaStream: g.MediaStream,
    location: g.location,
    setTimeout: g.setTimeout.bind(g),
    clearTimeout: g.clearTimeout.bind(g),
    now: () => Date.now(),
    createVideo: () => (g.document ? g.document.createElement('video') : null),
    random: () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
  };
}

// One websocket to the server, shared by every tile; closes itself when no stream needs it.
function createRelay(env, timing) {
  let ws = null; let opening = null; let idle = null;
  const sessions = new Map(); // sid -> { handler, sock }

  function open() {
    if (ws && ws.readyState === 1) return Promise.resolve(ws);
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      let s;
      try {
        const proto = env.location.protocol === 'https:' ? 'wss:' : 'ws:';
        s = new env.WebSocket(`${proto}//${env.location.host}${WS_PATH}`);
      } catch (e) { opening = null; reject(e); return; }
      s.onopen = () => { ws = s; opening = null; resolve(s); };
      s.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        const e = m && sessions.get(m.sid);
        if (e && e.sock === s) e.handler(m);
      };
      s.onerror = () => {};
      s.onclose = () => {
        if (ws === s) ws = null;
        if (opening) { opening = null; reject(new Error('relay')); }
        for (const [sid, e] of [...sessions]) if (e.sock === s) { sessions.delete(sid); e.handler({ type: 'error', sid, code: 'relay_closed' }); }
      };
    });
    return opening;
  }

  return {
    async register(sid, handler) {
      clearTimeout(idle);
      const sock = await open();
      sessions.set(sid, { handler, sock });
      return sock;
    },
    send(sid, obj) {
      const e = sessions.get(sid);
      if (e && e.sock.readyState === 1) e.sock.send(JSON.stringify({ ...obj, sid }));
    },
    forget(sid) {
      sessions.delete(sid);
      if (!sessions.size && ws) {
        env.clearTimeout(idle);
        idle = env.setTimeout(() => { if (!sessions.size && ws) { const s = ws; ws = null; try { s.close(); } catch { /* closed */ } } }, timing.relayIdleMs);
      }
    },
    get open() { return !!ws; },
  };
}

// One WebRTC session. Resolves { stream, dead, close } once video is connected; `dead` resolves when it ends.
function openWebrtc(env, relay, timing, camId) {
  const sid = env.random();
  let closed = false; let live = false; let pc = null; let settle = null; let timer = null; let grace = null;
  let deadResolve;
  const dead = new Promise((r) => { deadResolve = r; });
  const stream = new env.MediaStream();
  const sounds = []; // kept aside: a silent tile plays the picture only

  const close = (reason) => {
    if (closed) return;
    closed = true;
    env.clearTimeout(timer); env.clearTimeout(grace);
    try { relay.send(sid, { type: 'stop' }); } catch { /* relay gone */ }
    relay.forget(sid);
    if (pc) { try { pc.close(); } catch { /* closed */ } }
    deadResolve(reason || 'closed');
    if (settle && !live) settle.reject(new Error(reason || 'closed'));
  };

  const handler = async (m) => {
    if (closed) return;
    try {
      if (m.type === 'config') await onConfig(m);
      else if (m.type === 'answer') await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
      else if (m.type === 'candidate') {
        const c = m.candidate;
        if (pc && c) await pc.addIceCandidate(c.sdpMid == null && c.sdpMLineIndex == null ? { ...c, sdpMLineIndex: 0 } : c);
      }
      else if (m.type === 'error') close(m.code || 'error');
    } catch { close('signaling'); }
  };

  async function onConfig(m) {
    pc = new env.RTCPeerConnection(m.configuration || {});
    if (m.dataChannel) pc.createDataChannel(m.dataChannel);
    // Nest needs audio and video sections (and the data channel above) in the offer.
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.addTransceiver('video', { direction: 'recvonly' });
    const upfront = !!m.getCandidatesUpfront;
    const connected = () => pc.connectionState === 'connected' || (pc.connectionState === undefined && ['connected', 'completed'].includes(pc.iceConnectionState));
    const check = () => { if (!live && !closed && stream.getVideoTracks().length && connected()) onLive(); };
    pc.oniceconnectionstatechange = () => { if (pc.connectionState === undefined) check(); };
    pc.ontrack = (ev) => { if (ev.track && ev.track.kind === 'audio') sounds.push(ev.track); else if (ev.track && ev.track.kind === 'video') { stream.addTrack(ev.track); ev.track.onended = () => { if (live) close('ended'); }; check(); } };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') { env.clearTimeout(grace); check(); }
      else if (st === 'failed' || st === 'closed') close('connection_' + st);
      else if (st === 'disconnected' && live) { env.clearTimeout(grace); grace = env.setTimeout(() => close('disconnected'), timing.disconnectGraceMs); }
    };
    if (!upfront) pc.onicecandidate = (ev) => { if (ev.candidate) relay.send(sid, { type: 'candidate', candidate: typeof ev.candidate.toJSON === 'function' ? ev.candidate.toJSON() : ev.candidate }); };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (upfront && pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const t = env.setTimeout(resolve, 5000);
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { env.clearTimeout(t); resolve(); } };
      });
    }
    if (closed) return;
    relay.send(sid, { type: 'offer', sdp: (upfront && pc.localDescription ? pc.localDescription : offer).sdp });
  }

  function onLive() {
    live = true;
    env.clearTimeout(timer);
    settle.resolve({ stream, sounds, dead, close });
  }

  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
    timer = env.setTimeout(() => close('timeout'), timing.connectMs);
    relay.register(sid, handler).then(() => { if (!closed) relay.send(sid, { type: 'start', cam: camId }); }).catch(() => close('relay'));
  });
  promise.close = close;
  return promise;
}

// opts: { id, video, showStill, fetchStill, onState(state, mode), hold(), release(), env, timing }
//   states: starting (dark tile), live, reconnecting (keep the last frame, hide the label), none, idle
export function createPlayer(opts) {
  const env = { ...defaultEnv(), ...(opts.env || {}) };
  const timing = { ...TIMING, ...(opts.timing || {}) };
  const { video } = opts;
  let { id } = opts;
  const relay = createRelay(env, timing);
  const wakers = new Set();
  const opening = new Set();
  let gen = 0; let running = false; let current = null; let mode = null; let sound = false;

  const alive = (g) => running && g === gen;
  const emit = (state, m) => { mode = m || mode; if (state === 'live' && opts.release) opts.release(); if (opts.onState) opts.onState(state, m || null); };
  // Keeps the last picture on screen (a copy layered over the element) while the element changes source.
  const hold = () => { if (opts.hold) { try { opts.hold(); } catch { /* nothing to hold */ } } };
  const wait = (ms) => {
    let w;
    const p = new Promise((resolve) => {
      w = { done: () => { env.clearTimeout(w.t); wakers.delete(w); resolve(); } };
      w.t = env.setTimeout(w.done, ms);
      wakers.add(w);
    });
    p.cancel = () => { env.clearTimeout(w.t); wakers.delete(w); };
    return p;
  };
  const wakeAll = () => { for (const w of [...wakers]) w.done(); };

  function clearVideo() {
    try { video.pause(); } catch { /* not playing */ }
    video.srcObject = null;
    if (video.hasAttribute && video.hasAttribute('src')) { video.removeAttribute('src'); try { video.load(); } catch { /* noop */ } }
  }
  const wire = (s) => { for (const t of s.sounds) { if (sound) s.stream.addTrack(t); else if (s.stream.getTracks().includes(t)) s.stream.removeTrack(t); } };
  // Sound is off until the large view asks for it. A browser that refuses to play with sound gets the picture without it.
  const play = () => {
    const p = video.play && video.play();
    if (p && p.catch) p.catch((e) => { if (sound && e && e.name === 'NotAllowedError') { api.setSound(false); if (api.onSound) api.onSound(); play(); } });
  };
  const playingOn = (el, ms) => new Promise((resolve) => {
    let t;
    const done = (v) => { env.clearTimeout(t); el.removeEventListener('playing', on); resolve(v); };
    const on = () => done(true);
    el.addEventListener('playing', on);
    t = env.setTimeout(() => done(false), ms);
  });
  const playing = (ms) => playingOn(video, ms);

  // A new stream is shown on a detached element first, so the tile only switches once frames are really arriving.
  async function framesFlow(stream) {
    const probe = env.createVideo ? env.createVideo() : null;
    if (!probe) return true;
    probe.muted = true; probe.playsInline = true;
    probe.srcObject = stream;
    const p = probe.play && probe.play();
    if (p && p.catch) p.catch(() => {});
    const ok = await playingOn(probe, timing.playMs);
    try { probe.pause(); } catch { /* not playing */ }
    probe.srcObject = null;
    return ok;
  }

  async function fetchInfo() {
    try {
      const r = await env.fetch(`/api/camera/${id}/info`, { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) { if (opts.onAuth) opts.onAuth(); return null; }
      if (!r.ok) return null;
      const j = await r.json();
      return Array.isArray(j.modes) ? j : null;
    } catch { return null; }
  }

  async function openSession() {
    const p = openWebrtc(env, relay, timing, id);
    opening.add(p);
    try { return await p; } finally { opening.delete(p); }
  }

  async function runWebrtc(g) {
    if (!env.RTCPeerConnection || !env.WebSocket || !env.MediaStream || !env.location) return 'failed';
    let cur;
    try { cur = await openSession(); } catch { return 'failed'; }
    current = cur;
    if (!alive(g)) { cur.close('stopped'); return 'ended'; }
    hold();
    wire(cur);
    video.srcObject = cur.stream; play();
    if (!(await playing(timing.playMs))) { cur.close('no_frames'); return 'failed'; }
    if (!alive(g)) { cur.close('stopped'); return 'ended'; }
    emit('live', 'webrtc');
    let retryIn = timing.renewMs;
    for (;;) {
      let timedOut = false;
      const sleeper = wait(retryIn);
      const outcome = await Promise.race([cur.dead.then(() => 'dead'), sleeper.then(() => { timedOut = true; return 'renew'; })]);
      sleeper.cancel();
      if (!alive(g)) { cur.close('stopped'); return 'ended'; }
      if (outcome === 'dead') { hold(); return 'ended'; }
      if (!timedOut) continue;
      let next;
      try { next = await openSession(); } catch { next = null; }
      if (!alive(g)) { if (next) next.close('stopped'); cur.close('stopped'); return 'ended'; }
      if (!next) { retryIn = timing.renewRetryMs; continue; }
      const flowing = await framesFlow(next.stream);
      if (!alive(g)) { next.close('stopped'); cur.close('stopped'); return 'ended'; }
      if (!flowing) { next.close('no_frames'); retryIn = timing.renewRetryMs; continue; }
      hold();
      wire(next);
      video.srcObject = next.stream; play();
      await playing(timing.playMs);
      if (opts.release) opts.release();
      cur.close('renewed'); cur = next; current = next; retryIn = timing.renewMs;
    }
  }

  async function runHls(g) {
    if (!video.canPlayType || !video.canPlayType(HLS_MIME)) return 'failed';
    hold();
    video.src = `/api/hls/${id}/master_playlist.m3u8`;
    play();
    if (!(await playing(timing.connectMs))) { clearVideo(); return 'failed'; }
    if (!alive(g)) return 'ended';
    emit('live', 'hls');
    let last = video.currentTime; let since = env.now();
    while (alive(g)) {
      await wait(timing.hlsPollMs);
      if (!alive(g)) break;
      const now = env.now();
      if (video.error || video.ended) return 'ended';
      if (video.currentTime !== last) { last = video.currentTime; since = now; emit('live', 'hls'); }
      else if (now - since > timing.hlsStallMs) return 'ended';
      else if (now - since > timing.hlsPollMs * 2) emit('reconnecting', 'hls');
    }
    return 'ended';
  }

  async function runStill(g) {
    let fails = 0; let everLive = false;
    while (alive(g)) {
      try {
        const url = await opts.fetchStill(id);
        if (!alive(g)) { opts.discardStill(url); break; }
        opts.showStill(url);
        fails = 0; everLive = true;
        emit('live', 'still');
      } catch {
        fails += 1;
        if (!everLive && fails >= timing.stillFailures) return 'failed';
        if (everLive && fails >= timing.stillFailures) emit('reconnecting', 'still');
        if (everLive && fails >= timing.stillFailures * 4) return 'ended';
      }
      await wait(everLive ? timing.stillMs : Math.min(timing.stillMs, 1500));
    }
    return 'ended';
  }

  async function attempt(m, g) {
    const r = await (m === 'webrtc' ? runWebrtc(g) : m === 'hls' ? runHls(g) : runStill(g));
    if (r === 'failed' && m !== 'still') clearVideo();
    return r;
  }

  async function run(g) {
    let backoff = timing.retryMinMs;
    let wasLive = false; let misses = 0;
    emit('starting');
    while (alive(g)) {
      const info = await fetchInfo();
      if (!alive(g)) return;
      let ended = false;
      for (const m of (info ? info.modes : [])) {
        const r = await attempt(m, g);
        if (!alive(g)) return;
        if (r === 'ended') { ended = true; break; }
      }
      if (!alive(g)) return;
      if (ended) { wasLive = true; misses = 0; hold(); emit('reconnecting'); backoff = timing.retryMinMs; await wait(1000); continue; }
      misses += 1;
      emit(wasLive && misses < 3 ? 'reconnecting' : 'none');
      await wait(backoff);
      backoff = Math.min(backoff * 2, timing.retryMaxMs);
    }
  }

  const api = {
    onSound: null,
    start() {
      if (running) return;
      running = true; gen += 1;
      run(gen).catch(() => {});
    },
    stop() {
      if (!running) return;
      running = false; gen += 1;
      hold();
      if (current) { current.close('stopped'); current = null; }
      for (const p of [...opening]) p.close('stopped');
      clearVideo();
      wakeAll();
      emit('idle');
    },
    // Another camera entity in the same place (a Reolink's second lens). The last picture stays up until the new one is there.
    use(next) {
      if (next === id) return;
      const was = running;
      api.stop();
      id = next;
      if (was) api.start();
    },
    setSound(on) {
      const turned = on && !sound;
      sound = on;
      video.muted = !on;
      if (current) wire(current);
      if (turned && running) play();
    },
    get sound() { return sound; },
    get hasAudio() { return mode === 'hls' || (mode === 'webrtc' && !!current && current.sounds.length > 0); },
    get running() { return running; },
    get mode() { return mode; },
  };
  return api;
}
