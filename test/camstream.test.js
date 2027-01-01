'use strict';
// Loads the real browser module (public/js/camstream.js) and drives it against the real server and a mocked HA,
// with fake RTCPeerConnection and <video> objects: path choice, fallbacks, renewal and cleanup.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { startStack, waitFor } = require('./helpers');
const { makeStateFixtures } = require('../lib/state-fixture');

const NEST = 'camera.emmas_room_camera';
let M;
before(async () => { M = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'camstream.js')).href); });

class FakeStream {
  constructor() { this.tracks = []; }
  addTrack(t) { if (!this.tracks.includes(t)) this.tracks.push(t); }
  removeTrack(t) { this.tracks = this.tracks.filter((x) => x !== t); }
  getTracks() { return [...this.tracks]; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
}

function makePc(log) {
  return class FakePc {
    constructor(cfg) { this.cfg = cfg; this.connectionState = 'new'; this.iceGatheringState = 'new'; this.channels = []; this.transceivers = []; this.remoteCandidates = []; this.closed = false; log.pcs.push(this); }
    createDataChannel(n) { this.channels.push(n); }
    addTransceiver(kind, init) { this.transceivers.push([kind, init.direction]); }
    async createOffer() { return { type: 'offer', sdp: `v=0\r\no=fake offer ${log.pcs.indexOf(this)}\r\n` }; }
    async setLocalDescription(d) {
      this.localDescription = d;
      if (this.cfg && this.cfg.__upfront) return;
      setTimeout(() => { if (this.onicecandidate && !this.closed) this.onicecandidate({ candidate: { toJSON: () => ({ candidate: `candidate:f${log.pcs.indexOf(this)} 1 udp 1 203.0.113.5 6000 typ host`, sdpMid: '0', sdpMLineIndex: 0 }) } }); }, 5);
    }
    async setRemoteDescription(d) {
      this.remote = d;
      setTimeout(() => {
        if (this.closed) return;
        this.ontrack({ track: { kind: 'audio' }, streams: [] });
        this.ontrack({ track: { kind: 'video', onended: null }, streams: [] });
        this.connectionState = 'connected';
        this.onconnectionstatechange();
      }, 5);
    }
    async addIceCandidate(c) { this.remoteCandidates.push(c); }
    close() { this.closed = true; this.connectionState = 'closed'; }
  };
}

function makeVideo({ hls = false } = {}) {
  const l = {};
  const v = {
    srcObject: null, src: '', currentTime: 0, error: null, ended: false, plays: 0,
    addEventListener(t, f) { (l[t] = l[t] || []).push(f); },
    removeEventListener(t, f) { l[t] = (l[t] || []).filter((x) => x !== f); },
    fire(t) { for (const f of [...(l[t] || [])]) f(); },
    play() { v.plays += 1; setTimeout(() => { if (v.srcObject || v.src) { v.currentTime += 1; v.fire('playing'); } }, 5); return Promise.resolve(); },
    pause() {},
    canPlayType: (t) => (hls && t === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
    hasAttribute: (k) => k === 'src' && !!v.src,
    removeAttribute(k) { if (k === 'src') v.src = ''; },
    load() {},
  };
  return v;
}

const FAST = { renewMs: 60000, renewRetryMs: 200, connectMs: 600, playMs: 600, disconnectGraceMs: 200, stillMs: 40, stillFailures: 2, retryMinMs: 50, retryMaxMs: 100, hlsPollMs: 40, hlsStallMs: 400, relayIdleMs: 100 };

async function setup({ stackOpts, timing, hls, webrtc = true } = {}) {
  const s = await startStack({ token: 'tok_SECRET_9f3a1c77e0b84d2a', ...stackOpts });
  const log = { pcs: [], states: [], stills: [] };
  const video = makeVideo({ hls });
  const env = {
    fetch: (u, i) => fetch(`http://127.0.0.1:${s.port}${u}`, { ...i, headers: { ...(i && i.headers) } }),
    WebSocket, location: { protocol: 'http:', host: `127.0.0.1:${s.port}` }, MediaStream: FakeStream,
    ...(webrtc ? { RTCPeerConnection: makePc(log) } : { RTCPeerConnection: undefined }),
  };
  const make = (id) => M.createPlayer({
    id, video, env, timing: { ...FAST, ...(timing || {}) },
    fetchStill: async () => { const r = await fetch(`http://127.0.0.1:${s.port}/api/camera/${id}`); if (!r.ok) throw new Error('status'); log.stills.push(1); return `blob:${log.stills.length}`; },
    showStill: (u) => { log.lastStill = u; },
    discardStill: () => {},
    onState: (st, mode) => log.states.push(mode ? `${st}:${mode}` : st),
  });
  return { s, log, video, make, env };
}

const lastState = (log) => log.states[log.states.length - 1];

test('WebRTC: offer with audio+video+data channel, trickle ICE both ways, live only once frames play', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures(), cameras: { [NEST]: { types: ['web_rtc'], still: 'placeholder', dataChannel: 'dataSendChannel' } } } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    assert.deepEqual(t.log.states, ['starting', 'live:webrtc']);
    const pc = t.log.pcs[0];
    assert.deepEqual(pc.cfg.iceServers[0], { urls: ['stun:stun.mock.test:3478'] });
    assert.deepEqual(pc.channels, ['dataSendChannel']);
    assert.deepEqual(pc.transceivers, [['audio', 'recvonly'], ['video', 'recvonly']]);
    assert.equal(pc.remote.type, 'answer');
    assert.equal(pc.remote.sdp, `v=0\r\no=mock-answer ${NEST}\r\n`);
    await waitFor(() => pc.remoteCandidates.length === 1);
    assert.equal(pc.remoteCandidates[0].candidate, 'candidate:1 1 udp 2130706431 192.0.2.10 50000 typ host');
    assert.equal(t.s.mock.webrtc.offers[0].offer, 'v=0\r\no=fake offer 0\r\n');
    await waitFor(() => t.s.mock.webrtc.candidates.length === 1);
    assert.equal(t.s.mock.webrtc.candidates[0].candidate.candidate, 'candidate:f0 1 udp 1 203.0.113.5 6000 typ host');
    assert.equal(t.video.srcObject.getVideoTracks().length, 1);
    assert.equal(t.video.srcObject.tracks.length, 1, 'the audio track is not attached to the muted tile');
  } finally { p.stop(); await t.s.close(); }
});

test('sound: off until asked for, and a browser that refuses to play with sound keeps the picture', async () => {
  const { s, video, make } = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures(), cameras: { [NEST]: { types: ['web_rtc'], still: 'placeholder', dataChannel: 'dataSendChannel' } } } } });
  const p = make(NEST); let told = 0; p.onSound = () => { told += 1; };
  const play = video.play;
  p.setSound(false);
  p.start();
  try {
    await waitFor(() => p.mode === 'webrtc');
    assert.equal(video.muted, true);
    video.play = () => (video.muted ? play() : Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })));
    p.setSound(true);
    await waitFor(() => told === 1);
    assert.deepEqual([video.muted, p.sound], [true, false]);
    video.play = play;
    p.setSound(true);
    assert.deepEqual([video.muted, p.sound, video.srcObject.tracks.length], [false, true, 2]);
    p.setSound(false);
    assert.deepEqual([video.muted, video.srcObject.tracks.length], [true, 1]);
  } finally { p.stop(); await s.close(); }
});

test('WebRTC: a new session replaces the old one before the Nest stream expires, without leaving Live', async () => {
  const t = await setup({ timing: { renewMs: 300 }, stackOpts: { mockOptions: { fixtures: makeStateFixtures() } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    const first = t.video.srcObject;
    await waitFor(() => t.s.mock.webrtc.offers.length === 2, 3000);
    await waitFor(() => t.video.srcObject !== first);
    await waitFor(() => t.s.mock.webrtc.closed.length === 1);
    assert.equal(t.s.mock.webrtc.closed[0], t.s.mock.webrtc.offers[0].sessionId);
    assert.equal(t.log.pcs[0].closed, true);
    assert.equal(t.log.pcs[1].closed, false);
    assert.ok(!t.log.states.includes('reconnecting'));
    await waitFor(() => t.s.mock.webrtc.offers.length === 3, 3000);
    assert.equal(t.s.app.relay.stats().sessions <= 2, true);
  } finally { p.stop(); await t.s.close(); }
});

test('WebRTC: if renewal fails the current stream keeps playing and renewal is retried', async () => {
  const t = await setup({ timing: { renewMs: 200, renewRetryMs: 200, connectMs: 300 }, stackOpts: { mockOptions: { fixtures: makeStateFixtures() } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    const first = t.video.srcObject;
    t.s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder', silent: true });
    await waitFor(() => t.s.mock.webrtc.offers.length >= 2, 2000);
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(t.video.srcObject, first, 'still on the old stream');
    assert.ok(!t.log.states.includes('reconnecting'));
    t.s.mock.setCamera(NEST, { types: ['web_rtc'], still: 'placeholder' });
    await waitFor(() => t.video.srcObject !== first, 3000);
  } finally { p.stop(); await t.s.close(); }
});

test('WebRTC: when HA ends the stream the tile reconnects with a fresh negotiation', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures() } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    t.s.mock.emitWebrtc(t.s.mock.webrtc.offers[0].sessionId, { type: 'error', code: 'webrtc_offer_failed', message: 'Stream expired' });
    await waitFor(() => t.log.states.includes('reconnecting'));
    await waitFor(() => t.s.mock.webrtc.offers.length === 2);
    await waitFor(() => t.log.states.filter((x) => x === 'live:webrtc').length === 2);
    assert.equal(t.log.pcs[0].closed, true);
  } finally { p.stop(); await t.s.close(); }
});

test('stop() ends the stream everywhere: peer connection, HA session, video and the relay socket', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures() } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    assert.equal(t.s.app.relay.stats().connections, 1);
    p.stop();
    assert.equal(lastState(t.log), 'idle');
    assert.equal(t.video.srcObject, null);
    assert.equal(t.log.pcs[0].closed, true);
    await waitFor(() => t.s.mock.webrtc.closed.length === 1);
    await waitFor(() => t.s.app.relay.stats().connections === 0);
    const n = t.log.pcs.length;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(t.log.pcs.length, n, 'nothing restarts after stop');
    p.start();
    await waitFor(() => t.log.states.filter((x) => x === 'live:webrtc').length === 2);
  } finally { p.stop(); await t.s.close(); }
});

test('stopping while a stream is still starting cancels it', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures(), cameras: { [NEST]: { types: ['web_rtc'], still: 'placeholder', silent: true } } } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => t.s.mock.webrtc.offers.length === 1);
    p.stop();
    await waitFor(() => t.s.mock.webrtc.closed.length === 1);
    assert.ok(!t.log.states.includes('live:webrtc'));
    assert.equal(t.log.pcs[0].closed, true);
  } finally { p.stop(); await t.s.close(); }
});

test('candidates-upfront configs send the offer after gathering, with no trickle', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures(), cameras: { [NEST]: { types: ['web_rtc'], still: 'placeholder', upfront: true } } } } });
  const Base = t.env.RTCPeerConnection;
  t.env.RTCPeerConnection = class extends Base {
    constructor(cfg) { super({ ...cfg, __upfront: true }); }
    async setLocalDescription(d) {
      this.localDescription = { type: 'offer', sdp: `${d.sdp}a=candidate:upfront\r\n` };
      setTimeout(() => { this.iceGatheringState = 'complete'; this.onicegatheringstatechange(); }, 20);
    }
  };
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'live:webrtc');
    assert.match(t.s.mock.webrtc.offers[0].offer, /a=candidate:upfront/);
    assert.equal(t.s.mock.webrtc.candidates.length, 0);
  } finally { p.stop(); await t.s.close(); }
});

test('fallback order: WebRTC, then HLS, then a real still; each is only tried when the camera offers it', async () => {
  const t = await setup({ hls: true, timing: { connectMs: 250, playMs: 250 } });
  try {
    await waitFor(() => t.s.logs.filter((l) => l.startsWith('[cam] camera.')).length >= 3);
    t.s.mock.setCamera('camera.garage', { types: ['web_rtc', 'hls'], still: 'real', silent: true });
    t.s.app.cameras.reset();
    const info = await t.s.req({ path: '/api/camera/camera.garage/info', headers: { Host: '192.168.1.62:5091' } });
    assert.deepEqual(info.json.modes, ['webrtc', 'hls', 'still']);

    const p = t.make('camera.garage');
    p.start();
    await waitFor(() => lastState(t.log) === 'live:hls', 4000);
    assert.equal(t.video.src, '/api/hls/camera.garage/master_playlist.m3u8');
    assert.equal(t.log.pcs[0].closed, true, 'the unanswered WebRTC attempt was torn down first');
    p.stop();
    assert.equal(t.video.src, '');

    const noHls = t.make('camera.garage');
    t.video.canPlayType = () => '';
    t.log.states.length = 0;
    noHls.start();
    await waitFor(() => lastState(t.log) === 'live:still', 4000);
    assert.ok(t.log.lastStill.startsWith('blob:'));
    assert.ok(!t.log.states.includes('live:hls') && !t.log.states.includes('live:webrtc'));
    noHls.stop();
  } finally { await t.s.close(); }
});

test('placeholder cameras never show Live: no WebRTC support in the browser means the dark placeholder tile', async () => {
  const t = await setup({ webrtc: false, stackOpts: { mockOptions: { fixtures: makeStateFixtures() } } });
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'none');
    assert.ok(!t.log.states.some((x) => x.startsWith('live')));
    assert.equal(t.log.stills.length, 0, 'the placeholder image is never fetched as a picture');
    assert.equal(t.video.srcObject, null);
  } finally { p.stop(); await t.s.close(); }
});

test('a camera with no usable path stays on the placeholder and retries with backoff; HA down is the same', async () => {
  const t = await setup({ stackOpts: { mockOptions: { fixtures: makeStateFixtures(), cameras: { [NEST]: { types: [], still: 'placeholder' } } } } });
  let infos = 0;
  const real = t.env.fetch;
  t.env.fetch = (u, i) => { if (u.endsWith('/info')) infos += 1; return real(u, i); };
  const p = t.make(NEST);
  try {
    p.start();
    await waitFor(() => lastState(t.log) === 'none');
    await waitFor(() => infos >= 3, 3000);
    assert.ok(!t.log.states.some((x) => x.startsWith('live')));
  } finally { p.stop(); await t.s.close(); }
});
