'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');
const { pathToFileURL } = require('url');
const { accept } = require('../lib/ws');
const { createAssist, cleanTtsPath, cleanPipeline } = require('../lib/assist');
const { clean } = require('../lib/settings');
const { startStack } = require('./helpers');

test('lib/ws acceptBinary: rejects binary by default, accepts binary frames when enabled', async () => {
  const srv = http.createServer();
  const got = [];
  srv.on('upgrade', (req, socket, head) => {
    const acceptBinary = req.url === '/bin';
    const conn = accept(req, socket, head, { acceptBinary, maxPayload: 4096 });
    if (!conn) return;
    conn.on('binary', (buf) => { got.push(buf); conn.send({ ok: true, len: buf.length }); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    // Default mode rejects binary frames with 1003
    const code = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/text`);
      ws.addEventListener('open', () => ws.send(new Uint8Array([1, 2, 3, 4])));
      ws.addEventListener('close', (ev) => resolve(ev.code));
    });
    assert.equal(code, 1003);

    // acceptBinary mode forwards exact binary bytes
    const reply = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/bin`);
      ws.addEventListener('open', () => ws.send(new Uint8Array([10, 20, 30, 40, 50])));
      ws.addEventListener('message', (ev) => { resolve(JSON.parse(ev.data)); ws.close(); });
      ws.addEventListener('error', reject);
    });
    assert.deepEqual(reply, { ok: true, len: 5 });
    assert.equal(got.length, 1);
    assert.deepEqual([...got[0]], [10, 20, 30, 40, 50]);
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('assist sanitizers and settings.voice validation', () => {
  assert.equal(cleanTtsPath('/api/tts_proxy/abc_123.mp3'), '/api/tts_proxy/abc_123.mp3');
  assert.equal(cleanTtsPath('/api/tts_proxy/../states'), '');
  assert.equal(cleanTtsPath('/api/states'), '');
  assert.equal(cleanTtsPath('https://evil.example/a.mp3'), '');
  assert.equal(cleanPipeline('jarvis_01'), 'jarvis_01');
  assert.equal(cleanPipeline('bad/id'), '');
  assert.deepEqual(clean({}).voice, { pipeline: '', tablet: { on: false, always: false, pauseIdle: true } });
  assert.deepEqual(clean({ voice: { pipeline: 'jarvis-v1' } }).voice, { pipeline: 'jarvis-v1', tablet: { on: false, always: false, pauseIdle: true } });
  assert.deepEqual(clean({ voice: { pipeline: '../oops' } }).voice, { pipeline: '', tablet: { on: false, always: false, pauseIdle: true } });
});

test('lib/assist: full wake_word -> stt -> intent -> tts lifecycle, binary PCM prefixing, end_audio, and TTS proxy', async () => {
  const subs = new Map();
  let nextId = 1;
  const sentCmds = [];
  const sentBins = [];
  const unsubbed = [];
  const fakeHa = Object.assign(new EventEmitter(), {
    connected: true,
    redact: (s) => String(s || ''),
    async command(msg) {
      sentCmds.push(msg);
      if (msg.type === 'assist_pipeline/pipeline/list') {
        return {
          preferred_pipeline: 'jarvis_id',
          pipelines: [
            { id: 'jarvis_id', name: 'Jarvis', language: 'en', wake_word_entity: 'wake_word.openwakeword', wake_word_id: 'hey_jarvis', stt_engine: 'stt.openai', tts_engine: 'tts.openai' },
            { id: 'basic_id', name: 'Home Assistant', language: 'en', wake_word_entity: null, stt_engine: 'stt.cloud', tts_engine: 'tts.cloud' },
          ],
        };
      }
      return {};
    },
    async subscribe(msg, sub) {
      sentCmds.push(msg);
      const id = nextId++;
      subs.set(id, sub);
      return id;
    },
    async unsubscribe(id) {
      unsubbed.push(id);
      subs.delete(id);
    },
    sendBinary(buf) {
      sentBins.push(Buffer.from(buf));
      return true;
    },
    async fetchPath(p) {
      if (p === '/api/tts_proxy/jarvis_reply.mp3') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'audio/mpeg', 'content-length': '6' }),
          async arrayBuffer() { return Uint8Array.from([73, 68, 51, 1, 2, 3]).buffer; },
        };
      }
      return { ok: false, status: 404, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0); } };
    },
  });

  const settings = { get: () => ({ voice: { pipeline: 'jarvis_id' } }) };
  const assist = createAssist({ ha: fakeHa, settings, log: { log() {}, warn() {}, error() {} } });

  // Pipeline listing
  const list = await assist.listPipelines();
  assert.equal(list.ok, true);
  assert.equal(list.preferred, 'jarvis_id');
  assert.deepEqual(list.pipelines.map((p) => [p.id, p.name, p.wakeWord, p.wakeWordId]), [
    ['jarvis_id', 'Jarvis', true, 'hey_jarvis'],
    ['basic_id', 'Home Assistant', false, ''],
  ]);

  // Serve assist WS + TTS proxy on an ephemeral HTTP server
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/assist/tts') { assist.proxyTts(req, res, u.searchParams.get('p')); return; }
    res.writeHead(404); res.end();
  });
  srv.on('upgrade', (req, socket, head) => assist.handleUpgrade(req, socket, head));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();

  try {
    // TTS proxy: valid path succeeds, invalid path returns 400
    const bad = await fetch(`http://127.0.0.1:${port}/api/assist/tts?p=${encodeURIComponent('/api/states')}`);
    assert.equal(bad.status, 400);
    const good = await fetch(`http://127.0.0.1:${port}/api/assist/tts?p=${encodeURIComponent('/api/tts_proxy/jarvis_reply.mp3')}`);
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('content-type'), 'audio/mpeg');
    assert.deepEqual([...new Uint8Array(await good.arrayBuffer())], [73, 68, 51, 1, 2, 3]);

    // Full WebSocket Assist run
    const msgs = [];
    const waitMsg = (pred) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out waiting; got ${JSON.stringify(msgs)}`)), 3000);
      const check = () => {
        const hit = msgs.find(pred);
        if (hit) { clearTimeout(t); resolve(hit); return true; }
        return false;
      };
      if (!check()) {
        const iv = setInterval(() => { if (check()) clearInterval(iv); }, 10);
      }
    });

    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/assist`);
    await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
    ws.addEventListener('message', (ev) => msgs.push(JSON.parse(ev.data)));

    ws.send(JSON.stringify({ type: 'start', mode: 'wake_word' }));
    await new Promise((r) => setTimeout(r, 40));
    const runCmd = sentCmds.find((c) => c.type === 'assist_pipeline/run');
    assert.equal(runCmd.start_stage, 'wake_word');
    assert.equal(runCmd.end_stage, 'tts');
    assert.deepEqual(runCmd.input, { sample_rate: 16000, timeout: 0 });
    assert.equal(runCmd.timeout, 300);
    assert.equal(runCmd.pipeline, 'jarvis_id');

    const sub = subs.get(1);
    assert.ok(sub, 'HA subscription active');

    // HA sends run-start with handlerId 7
    sub.onEvent({ type: 'run-start', data: { runner_data: { stt_binary_handler_id: 7 } } });
    const ready = await waitMsg((m) => m.type === 'ready');
    assert.equal(ready.handlerId, 7);

    // Client sends PCM chunk -> HA receives [7, ...chunk]
    ws.send(new Uint8Array([0x11, 0x22, 0x33, 0x44]));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(sentBins.length, 1);
    assert.deepEqual([...sentBins[0]], [7, 0x11, 0x22, 0x33, 0x44]);

    // HA emits wake -> stt -> intent -> tts -> end
    sub.onEvent({ type: 'wake_word-end', data: { wake_word_output: { wake_word_id: 'hey_jarvis', wake_word_phrase: 'Hey Jarvis' } } });
    sub.onEvent({ type: 'stt-start', data: {} });
    sub.onEvent({ type: 'stt-end', data: { stt_output: { text: 'Turn off the kitchen lights' } } });
    // Audio after stt-end must NOT be forwarded
    ws.send(new Uint8Array([0xaa, 0xbb]));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sentBins.length, 1);

    sub.onEvent({ type: 'intent-end', data: { intent_output: { conversation_id: 'c1', continue_conversation: false, response: { speech: { plain: { speech: 'Turned off the lights.' } } } } } });
    sub.onEvent({ type: 'tts-end', data: { tts_output: { url: '/api/tts_proxy/jarvis_reply.mp3', mime_type: 'audio/mpeg' } } });
    sub.onEvent({ type: 'run-end', data: {} });

    const tts = await waitMsg((m) => m.type === 'tts');
    assert.equal(tts.url, '/api/assist/tts?p=%2Fapi%2Ftts_proxy%2Fjarvis_reply.mp3');
    await waitMsg((m) => m.type === 'end');
    assert.equal(msgs.find((m) => m.type === 'wake').phrase, 'Hey Jarvis');
    assert.equal(msgs.find((m) => m.type === 'stt').text, 'Turn off the kitchen lights');
    assert.equal(msgs.find((m) => m.type === 'intent').speech, 'Turned off the lights.');

    // Tap-to-talk end_audio sends single-byte [handlerId] marker
    sentBins.length = 0;
    ws.send(JSON.stringify({ type: 'start', mode: 'stt' }));
    await new Promise((r) => setTimeout(r, 40));
    const sub2 = subs.get(2);
    sub2.onEvent({ type: 'run-start', data: { runner_data: { stt_binary_handler_id: 9 } } });
    await new Promise((r) => setTimeout(r, 30));
    ws.send(JSON.stringify({ type: 'end_audio' }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sentBins.length, 1);
    assert.deepEqual([...sentBins[0]], [9]);

    ws.close();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(unsubbed.includes(2), 'closing socket unsubscribes active run');
  } finally {
    assist.closeAll();
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
});

test('app.js wires /api/assist routes, enforces sameOrigin/PIN gate on WS upgrade, and persists voice.pipeline', async () => {
  const s = await startStack();
  try {
    const hdr = { Origin: `http://127.0.0.1:${s.port}` };
    const get = await s.req({ path: '/api/settings' });
    assert.deepEqual(get.json.settings.voice, { pipeline: '', tablet: { on: false, always: false, pauseIdle: true } });
    const post = await s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { ...get.json.settings, voice: { pipeline: 'jarvis_pipe' } } });
    assert.equal(post.status, 200);
    assert.equal(post.json.settings.voice.pipeline, 'jarvis_pipe');
    // the wall tablet's switches are saved with the house, and a page that does not know them leaves them alone
    const save = (voice) => s.req({ method: 'POST', path: '/api/settings', headers: hdr, body: { ...get.json.settings, voice } }).then((r) => r.json.settings.voice);
    const tablet = { on: true, always: true, pauseIdle: false };
    assert.deepEqual(await save({ pipeline: '', tablet }), { pipeline: '', tablet });
    assert.deepEqual(await save({ pipeline: 'jarvis_pipe' }), { pipeline: 'jarvis_pipe', tablet });

    // TTS proxy rejects invalid path
    const badTts = await s.req({ path: '/api/assist/tts?p=/api/config' });
    assert.equal(badTts.status, 400);

    // Remote upgrade without PIN cookie is rejected with 401
    const remoteRes = await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port: s.port, path: '/api/assist',
        headers: { Host: 'smarthome.tflixapp.com', Origin: 'https://smarthome.tflixapp.com', Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' },
      });
      req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
      req.on('upgrade', () => resolve(101));
      req.end();
    });
    assert.equal(remoteRes, 401);
  } finally {
    await s.close();
  }
});

test('panel-prefs voice toggles and assist.css Fire HD 10 rules', async () => {
  const mem = new Map();
  global.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const prefs = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'panel-prefs.js')).href);
  assert.equal(prefs.voiceEnabled(), false);
  assert.equal(prefs.voiceAlwaysOn(), false);
  assert.equal(prefs.voicePauseIdle(), true);
  prefs.setVoiceEnabled(true);
  prefs.setVoiceAlwaysOn(true);
  prefs.setVoicePauseIdle(false);
  assert.equal(prefs.voiceEnabled(), true);
  assert.equal(prefs.voiceAlwaysOn(), true);
  assert.equal(prefs.voicePauseIdle(), false);

  // the wall tablet follows the server even with its browser storage empty; other devices keep their own switches
  const nav = Object.getOwnPropertyDescriptor(global, 'navigator');
  const as = (userAgent) => Object.defineProperty(global, 'navigator', { value: { userAgent }, configurable: true });
  try {
    mem.clear();
    prefs.setTabletVoice({ on: true, always: true, pauseIdle: false });
    as('Mozilla/5.0 (Linux; Android 11; KFTUWI Build/RS8338.3358N; wv) AppleWebKit/537.36 Chrome/150.0.0.0 Safari/537.36');
    assert.deepEqual([prefs.voiceEnabled(), prefs.voiceAlwaysOn(), prefs.voicePauseIdle()], [true, true, false]);
    as('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15');
    assert.deepEqual([prefs.voiceEnabled(), prefs.voiceAlwaysOn(), prefs.voicePauseIdle()], [false, false, true]);
  } finally { prefs.setTabletVoice(null); Object.defineProperty(global, 'navigator', nav); }

  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'assist.css'), 'utf8');
  assert.doesNotMatch(css, /backdrop-filter|(^|[^-\w])filter\s*:|will-change/);
  for (const line of css.split('\n').filter((l) => l.includes(':active'))) {
    assert.match(line, /\[data-pr\]/, `missing [data-pr] twin: ${line}`);
  }
  assert.match(css, /\.cp-voice\s*\{[^}]*top:[^}]*right:/, 'microphone button positioned top right');
  const cpCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'control-panel.css'), 'utf8');
  assert.match(cpCss, /\.cp-dtemp-sm\.cp-dtemp-tr\s*\{[^}]*left:\s*calc\(26 \* var\(--u\)\)/, 'room temperature positioned top left');
  const assistJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'assist.js'), 'utf8');
  assert.doesNotMatch(assistJs, /va-said/, 'user question is never rendered in text form');
  assert.match(assistJs, /va-orbwrap/, 'centered listening orb is rendered');
  assert.match(assistJs, /va-answer/, 'centered answer text is rendered');
});
