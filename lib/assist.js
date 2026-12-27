'use strict';
// Home Assistant Assist voice bridge: relays audio from a panel over one websocket (/api/assist)
// into Home Assistant's assist_pipeline/run websocket API (wake_word or stt -> intent -> tts),
// and proxies HA's /api/tts_proxy/* audio back without ever exposing HA_TOKEN to the browser.
const { accept } = require('./ws');

const PIPELINE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CONV_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const TTS_PATH_RE = /^\/api\/tts_proxy\/[A-Za-z0-9._-]{1,180}$/;
const AUDIO_CT_RE = /^audio\/[a-z0-9.+-]{1,40}(?:;\s*charset=[a-z0-9-]+)?$/i;
const MAX_AUDIO_CHUNK = 16 * 1024;
const MAX_TTS_BYTES = 5 * 1024 * 1024;

function cleanTtsPath(raw) {
  const s = String(raw || '').trim();
  if (!TTS_PATH_RE.test(s) || s.includes('..')) return '';
  return s;
}

function cleanPipeline(raw) {
  const s = String(raw || '').trim();
  return PIPELINE_RE.test(s) ? s : '';
}

function cleanConv(raw) {
  const s = String(raw || '').trim();
  return CONV_RE.test(s) ? s : '';
}

function createAssist({ ha, settings, log = console, maxConnections = 6 }) {
  const conns = new Set();

  async function listPipelines() {
    if (!ha || !ha.connected) return { ok: false, error: 'Home Assistant is not connected', pipelines: [], preferred: '' };
    try {
      const r = await ha.command({ type: 'assist_pipeline/pipeline/list' });
      const list = Array.isArray(r && r.pipelines) ? r.pipelines : [];
      return {
        ok: true,
        preferred: cleanPipeline(r && r.preferred_pipeline),
        pipelines: list
          .filter((p) => p && typeof p === 'object' && cleanPipeline(p.id))
          .map((p) => ({
            id: cleanPipeline(p.id),
            name: String(p.name || p.id).slice(0, 80),
            language: String(p.language || '').slice(0, 20),
            wakeWord: Boolean(p.wake_word_entity),
            wakeWordId: String(p.wake_word_id || '').slice(0, 80),
            stt: Boolean(p.stt_engine),
            tts: Boolean(p.tts_engine),
          })),
      };
    } catch (e) {
      log.warn(`[assist] pipeline list failed: ${ha.redact(e && e.message)}`);
      return { ok: false, error: 'Assist pipelines are unavailable', pipelines: [], preferred: '' };
    }
  }

  async function proxyTts(req, res, rawPath) {
    const p = cleanTtsPath(rawPath);
    if (!p) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid TTS path' }));
      return;
    }
    try {
      const up = await ha.fetchPath(p);
      if (!up || !up.ok) {
        if (up) await up.arrayBuffer().catch(() => null);
        res.writeHead(up && up.status === 404 ? 404 : 502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'TTS audio unavailable' }));
        return;
      }
      const len = Number(up.headers.get('content-length') || 0);
      if (len > MAX_TTS_BYTES) {
        await up.arrayBuffer().catch(() => null);
        res.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'TTS audio too large' }));
        return;
      }
      const buf = Buffer.from(await up.arrayBuffer());
      if (buf.length > MAX_TTS_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'TTS audio too large' }));
        return;
      }
      const rawCt = String(up.headers.get('content-type') || '').trim();
      const ct = AUDIO_CT_RE.test(rawCt) ? rawCt : 'audio/mpeg';
      res.writeHead(200, {
        'Content-Type': ct,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buf);
    } catch (e) {
      log.warn(`[assist] TTS proxy failed: ${ha.redact(e && e.message)}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'TTS proxy failed' }));
      }
    }
  }

  function handleUpgrade(req, socket, head) {
    if (conns.size >= maxConnections) { socket.destroy(); return; }
    const conn = accept(req, socket, head, { acceptBinary: true, maxPayload: 32 * 1024 });
    if (!conn) return;
    conns.add(conn);

    let run = null; // { seq, mode, subId, handlerId, acceptAudio, closed }
    let seq = 0;

    function endAudio(r) {
      if (!r || !r.acceptAudio || r.handlerId == null) return;
      r.acceptAudio = false;
      ha.sendBinary(Buffer.from([r.handlerId]));
    }

    function stopRun(r) {
      if (!r || r.closed) return;
      r.closed = true;
      endAudio(r);
      if (run === r) run = null;
      if (r.subId != null) {
        const id = r.subId;
        r.subId = null;
        ha.unsubscribe(id).catch(() => {});
      }
    }

    function onHaEvent(r, ev) {
      if (r.closed || run !== r || !ev || typeof ev !== 'object') return;
      const d = (ev.data && typeof ev.data === 'object') ? ev.data : {};
      switch (ev.type) {
        case 'run-start': {
          const hid = d.runner_data && d.runner_data.stt_binary_handler_id;
          if (Number.isInteger(hid) && hid >= 0 && hid <= 255) {
            r.handlerId = hid;
            r.acceptAudio = true;
          }
          conn.send({ type: 'ready', mode: r.mode, handlerId: r.handlerId });
          break;
        }
        case 'wake_word-start':
          conn.send({ type: 'stage', stage: 'wake_word' });
          break;
        case 'wake_word-end': {
          const out = d.wake_word_output && typeof d.wake_word_output === 'object' ? d.wake_word_output : null;
          if (out && (out.wake_word_id || out.wake_word_phrase || out.timestamp != null)) {
            conn.send({
              type: 'wake',
              id: String(out.wake_word_id || '').slice(0, 80),
              phrase: String(out.wake_word_phrase || '').slice(0, 80),
            });
          }
          break;
        }
        case 'stt-start':
          conn.send({ type: 'stage', stage: 'stt' });
          break;
        case 'stt-vad-start':
          conn.send({ type: 'vad', speaking: true });
          break;
        case 'stt-vad-end':
          conn.send({ type: 'vad', speaking: false });
          break;
        case 'stt-end':
          r.acceptAudio = false;
          conn.send({ type: 'stt', text: String((d.stt_output && d.stt_output.text) || '').slice(0, 600) });
          break;
        case 'intent-start':
          r.acceptAudio = false;
          conn.send({ type: 'stage', stage: 'intent' });
          break;
        case 'intent-end': {
          r.acceptAudio = false;
          const io = d.intent_output && typeof d.intent_output === 'object' ? d.intent_output : {};
          const speech = String((((io.response || {}).speech || {}).plain || {}).speech || '').slice(0, 1200);
          conn.send({
            type: 'intent',
            speech,
            conversationId: cleanConv(io.conversation_id),
            continueConversation: io.continue_conversation === true,
          });
          break;
        }
        case 'tts-start':
          r.acceptAudio = false;
          conn.send({ type: 'stage', stage: 'tts' });
          break;
        case 'tts-end': {
          const out = d.tts_output && typeof d.tts_output === 'object' ? d.tts_output : {};
          const p = cleanTtsPath(out.url);
          conn.send({
            type: 'tts',
            url: p ? `/api/assist/tts?p=${encodeURIComponent(p)}` : '',
            mimeType: String(out.mime_type || '').slice(0, 40),
          });
          break;
        }
        case 'run-end':
          r.acceptAudio = false;
          stopRun(r);
          conn.send({ type: 'end' });
          break;
        case 'error': {
          const code = String(d.code || 'error').slice(0, 64);
          const message = String(d.message || 'Voice assistant error').slice(0, 200);
          stopRun(r);
          conn.send({ type: 'error', code, message });
          break;
        }
        default: break;
      }
    }

    async function onStart(m) {
      if (run) stopRun(run);
      if (!ha || !ha.connected) {
        conn.send({ type: 'error', code: 'ha_unavailable', message: 'Home Assistant is not connected' });
        return;
      }
      const mode = m.mode === 'wake_word' ? 'wake_word' : m.mode === 'text' ? 'intent' : 'stt';
      const st = (settings && settings.get && settings.get()) || {};
      const pipeline = cleanPipeline(m.pipeline) || cleanPipeline(st.voice && st.voice.pipeline);
      const convId = cleanConv(m.conversationId);
      const r = { seq: ++seq, mode, subId: null, handlerId: null, acceptAudio: false, closed: false };
      run = r;

      let cmd;
      if (mode === 'intent') {
        const text = String(m.text || '').trim().slice(0, 600);
        if (!text) {
          if (run === r) run = null;
          r.closed = true;
          conn.send({ type: 'error', code: 'empty_text', message: 'Enter a command first' });
          return;
        }
        cmd = {
          type: 'assist_pipeline/run',
          start_stage: 'intent',
          end_stage: m.tts ? 'tts' : 'intent',
          input: { text },
          timeout: 30,
        };
      } else {
        cmd = {
          type: 'assist_pipeline/run',
          start_stage: mode,
          end_stage: 'tts',
          input: mode === 'wake_word' ? { sample_rate: 16000, timeout: 0 } : { sample_rate: 16000 },
          timeout: mode === 'wake_word' ? 300 : 30,
        };
      }
      if (pipeline) cmd.pipeline = pipeline;
      if (convId) cmd.conversation_id = convId;

      try {
        const id = await ha.subscribe(cmd, {
          onEvent: (ev) => onHaEvent(r, ev),
          onClose: () => {
            r.subId = null;
            if (!r.closed && run === r) {
              stopRun(r);
              conn.send({ type: 'error', code: 'ha_disconnected', message: 'Home Assistant disconnected' });
            }
          },
        });
        if (r.closed || run !== r) { ha.unsubscribe(id).catch(() => {}); return; }
        r.subId = id;
      } catch (e) {
        if (run === r) run = null;
        r.closed = true;
        const code = String((e && e.code) || 'start_failed').slice(0, 64);
        const msg = String(ha.redact((e && e.message) || 'Could not start voice assistant')).slice(0, 200);
        log.warn(`[assist] start (${mode}) failed: ${msg}`);
        conn.send({ type: 'error', code, message: msg });
      }
    }

    conn.on('message', (text) => {
      let m;
      try { m = JSON.parse(text); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'start') onStart(m).catch((e) => log.error('[assist]', ha.redact(e && e.message)));
      else if (m.type === 'end_audio') endAudio(run);
      else if (m.type === 'stop') stopRun(run);
    });

    conn.on('binary', (buf) => {
      if (!run || run.closed || !run.acceptAudio || run.handlerId == null) return;
      if (!buf || !buf.length || buf.length > MAX_AUDIO_CHUNK) return;
      const frame = Buffer.allocUnsafe(buf.length + 1);
      frame[0] = run.handlerId;
      buf.copy(frame, 1);
      ha.sendBinary(frame);
    });

    conn.on('close', () => {
      conns.delete(conn);
      stopRun(run);
    });
  }

  async function runText({ text, conversationId, pipeline, tts = false } = {}) {
    const clean = String(text || '').trim().slice(0, 600);
    if (!clean) return { ok: false, status: 400, error: 'Command text is required' };
    if (!ha || !ha.connected) return { ok: false, status: 503, error: 'Home Assistant is not connected' };
    const st = (settings && settings.get && settings.get()) || {};
    const pipe = cleanPipeline(pipeline) || cleanPipeline(st.voice && st.voice.pipeline);
    const conv = cleanConv(conversationId);
    const cmd = {
      type: 'assist_pipeline/run',
      start_stage: 'intent',
      end_stage: tts ? 'tts' : 'intent',
      input: { text: clean },
      timeout: 30,
    };
    if (pipe) cmd.pipeline = pipe;
    if (conv) cmd.conversation_id = conv;

    return new Promise((resolve) => {
      let done = false;
      let subId = null;
      let speech = '';
      let outConv = conv;
      let cont = false;
      let ttsUrl = '';
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (subId != null) { const id = subId; subId = null; ha.unsubscribe(id).catch(() => {}); }
        resolve(res);
      };
      const timer = setTimeout(() => finish({ ok: false, status: 504, error: 'Assistant timed out' }), 28000);
      ha.subscribe(cmd, {
        onEvent: (ev) => {
          if (done || !ev || typeof ev !== 'object') return;
          const d = (ev.data && typeof ev.data === 'object') ? ev.data : {};
          if (ev.type === 'intent-end') {
            const io = d.intent_output && typeof d.intent_output === 'object' ? d.intent_output : {};
            speech = String((((io.response || {}).speech || {}).plain || {}).speech || '').slice(0, 1200);
            outConv = cleanConv(io.conversation_id) || outConv;
            cont = io.continue_conversation === true;
          } else if (ev.type === 'tts-end') {
            const out = d.tts_output && typeof d.tts_output === 'object' ? d.tts_output : {};
            const p = cleanTtsPath(out.url);
            if (p) ttsUrl = `/api/assist/tts?p=${encodeURIComponent(p)}`;
          } else if (ev.type === 'run-end') {
            finish({ ok: true, speech, conversationId: outConv, continueConversation: cont, ttsUrl });
          } else if (ev.type === 'error') {
            finish({ ok: false, status: 502, code: String(d.code || 'error').slice(0, 64), error: String(d.message || 'Assistant error').slice(0, 200) });
          }
        },
        onClose: () => finish({ ok: false, status: 502, error: 'Home Assistant disconnected' }),
      }).then((id) => {
        if (done) { ha.unsubscribe(id).catch(() => {}); return; }
        subId = id;
      }).catch((e) => {
        finish({ ok: false, status: 502, error: String(ha.redact((e && e.message) || 'Could not reach assistant')).slice(0, 200) });
      });
    });
  }

  return {
    listPipelines,
    proxyTts,
    runText,
    handleUpgrade,
    stats: () => ({ connections: conns.size }),
    closeAll() { for (const c of [...conns]) c.close(1001); },
  };
}

module.exports = { createAssist, cleanTtsPath, cleanPipeline };
