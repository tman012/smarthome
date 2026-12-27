// Mobile Jarvis Voice Overlay — exact mirror of the tablet's 3D Jarvis Orb & centered answer overlay (assist.js):
// - Tap the floating synth button anywhere -> full-screen dimmed overlay pops in right over the current page (no page jump).
// - Centered 3D volumetric Jarvis Orb (assist-orb.js): gold reactive while listening, emerald while thinking.
// - Automatically detects end-of-speech (HA server VAD + adaptive silence fallback), answers via TTS + crisp centered text,
//   supports multi-turn continueConversation, and auto-dismisses back to the app (or tap anywhere to dismiss).
import { mountOrb } from '../assist-orb.js';
import { esc } from '../util.js';

const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 1024;
const VAD_SILENCE_MS = 1100;
const VAD_NO_SPEECH_MS = 7500;
const VAD_MAX_UTTERANCE_MS = 15000;

let ovEl = null;
let ovKey = '';
let stopOrb = null;
let voiceLevel = 0;

let phase = 'off'; // off | listening | thinking | speaking | reply | error
let acceptAudio = false;
let ws = null;
let micStream = null;
let audioCtx = null;
let micSource = null;
let micNode = null;
let silentGain = null;
let audioEl = null;
let chimeCtx = null;
let hideTimer = 0;
let ttsSafetyTimer = 0;

let replyText = '';
let intentHandled = false;
let statusText = '';
let pendingConvId = '';
let shouldContinue = false;
let currentTtsUrl = '';

let vadStartAt = 0;
let vadHeardSpeech = false;
let vadSpeechChunks = 0;
let vadLastVoiceAt = 0;
let vadNoiseFloor = 0.008;

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/assist`;
}

function workletUrl() {
  try { return new URL('../assist-worklet.js', import.meta.url).href; } catch { return '/js/assist-worklet.js'; }
}

function playChime() {
  try {
    if (!chimeCtx) chimeCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (chimeCtx.state === 'suspended') chimeCtx.resume().catch(() => {});
    [587.33, 880].forEach((freq, i) => {
      const t = chimeCtx.currentTime + i * 0.075;
      const o = chimeCtx.createOscillator();
      const g = chimeCtx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.07, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      o.connect(g).connect(chimeCtx.destination);
      o.start(t);
      o.stop(t + 0.26);
    });
  } catch { /* audio unavailable */ }
}

export function primeVoiceAudio() {
  try {
    if (!audioEl) audioEl = new Audio();
    audioEl.setAttribute('playsinline', '');
    audioEl.muted = true;
    const p = audioEl.play();
    if (p && typeof p.then === 'function') {
      p.then(() => { try { audioEl.pause(); audioEl.muted = false; } catch { /* noop */ } }).catch(() => { audioEl.muted = false; });
    } else {
      audioEl.muted = false;
    }
  } catch { /* ignore */ }
}

function releaseMic() {
  acceptAudio = false;
  voiceLevel = 0;
  try { if (micNode) { micNode.disconnect(); if (micNode.port) micNode.port.onmessage = null; } } catch { /* noop */ }
  try { if (micSource) micSource.disconnect(); } catch { /* noop */ }
  try { if (silentGain) silentGain.disconnect(); } catch { /* noop */ }
  try { if (audioCtx) audioCtx.close().catch(() => {}); } catch { /* noop */ }
  try { if (micStream) for (const t of micStream.getTracks()) t.stop(); } catch { /* noop */ }
  micNode = null; micSource = null; silentGain = null; audioCtx = null; micStream = null;
}

function closeSocket() {
  const s = ws;
  ws = null;
  acceptAudio = false;
  if (s) { try { s.close(); } catch { /* noop */ } }
}

function stopAudioPlayback() {
  clearTimeout(ttsSafetyTimer);
  ttsSafetyTimer = 0;
  if (audioEl) {
    try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch { /* noop */ }
  }
}

function sendJson(obj) {
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
}

function resetVad() {
  vadStartAt = Date.now();
  vadHeardSpeech = false;
  vadSpeechChunks = 0;
  vadLastVoiceAt = 0;
  vadNoiseFloor = 0.008;
}

function finishListening() {
  if (phase !== 'listening') return;
  acceptAudio = false;
  releaseMic();
  sendJson({ type: 'end_audio' });
  phase = 'thinking';
  paint();
}

function onPcmChunk(buf) {
  if (!acceptAudio || !ws || ws.readyState !== 1) { voiceLevel = 0; return; }
  let rms = 0;
  if (phase === 'listening' && buf instanceof ArrayBuffer && buf.byteLength >= 32) {
    const pcm = new Int16Array(buf);
    let sum = 0; let n = 0;
    for (let i = 0; i < pcm.length; i += 8) { const v = pcm[i] / 32768; sum += v * v; n += 1; }
    rms = Math.sqrt(sum / Math.max(1, n));
    voiceLevel = Math.min(1, rms * 5.2);
  } else {
    voiceLevel = 0;
  }
  try { ws.send(buf); } catch { /* socket closed */ }

  if (phase === 'listening' && vadStartAt) {
    const now = Date.now();
    const elapsed = now - vadStartAt;
    const startThresh = Math.max(0.018, vadNoiseFloor * 2.6);
    const keepThresh = Math.max(0.012, vadNoiseFloor * 1.8);

    if (!vadHeardSpeech) {
      if (rms > startThresh && elapsed > 180) {
        vadSpeechChunks += 1;
        if (vadSpeechChunks >= 2) {
          vadHeardSpeech = true;
          vadLastVoiceAt = now;
        }
      } else {
        vadSpeechChunks = 0;
        vadNoiseFloor = vadNoiseFloor * 0.92 + Math.min(rms, 0.03) * 0.08;
      }
      if (elapsed >= VAD_NO_SPEECH_MS) {
        releaseMic();
        closeSocket();
        showError("Didn't catch that");
      }
    } else {
      if (rms > keepThresh) vadLastVoiceAt = now;
      if (now - vadLastVoiceAt >= VAD_SILENCE_MS || elapsed >= VAD_MAX_UTTERANCE_MS) {
        finishListening();
      }
    }
  }
}

function fallbackProcessor(ctx, source) {
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const ratio = ctx.sampleRate / TARGET_RATE;
  let pos = 0; let prev = 0; let hasPrev = false;
  let out = new Int16Array(CHUNK_SAMPLES); let idx = 0;
  proc.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0);
    const len = input.length;
    while (pos < len) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 < 0 ? (hasPrev ? prev : input[0]) : input[i0];
      const s1 = i0 + 1 < len ? input[i0 + 1] : input[len - 1];
      let v = s0 + (s1 - s0) * frac;
      v = v > 1 ? 1 : v < -1 ? -1 : v;
      out[idx++] = v < 0 ? (v * 0x8000) | 0 : (v * 0x7fff) | 0;
      if (idx === CHUNK_SAMPLES) { onPcmChunk(out.buffer); out = new Int16Array(CHUNK_SAMPLES); idx = 0; }
      pos += ratio;
    }
    prev = input[len - 1]; hasPrev = true; pos -= len;
  };
  source.connect(proc);
  return proc;
}

async function ensureMic() {
  if (!window.isSecureContext) throw new Error('Microphone requires HTTPS');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Microphone is not supported in this browser');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  let node;
  if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function') {
    try {
      await ctx.audioWorklet.addModule(workletUrl());
      node = new AudioWorkletNode(ctx, 'pcm16-processor');
      node.port.onmessage = (e) => { if (e.data instanceof ArrayBuffer) onPcmChunk(e.data); };
      src.connect(node);
    } catch { node = fallbackProcessor(ctx, src); }
  } else {
    node = fallbackProcessor(ctx, src);
  }
  const zero = ctx.createGain();
  zero.gain.value = 0;
  node.connect(zero);
  zero.connect(ctx.destination);
  micStream = stream; audioCtx = ctx; micSource = src; micNode = node; silentGain = zero;
}

function ensureOverlay() {
  if (ovEl) return ovEl;
  ovEl = document.createElement('div');
  ovEl.className = 'va-ov';
  ovEl.id = 'vaOverlay';
  ovEl.setAttribute('role', 'dialog');
  ovEl.setAttribute('aria-live', 'polite');
  ovEl.setAttribute('aria-label', 'Voice Assistant');
  ovEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('[data-va-orb]')) {
      if (phase === 'listening') finishListening();
      else dismissMobileAssist();
      return;
    }
    dismissMobileAssist();
  });
  document.body.appendChild(ovEl);
  return ovEl;
}

function paint() {
  const ov = ensureOverlay();
  const showOrb = phase === 'listening' || phase === 'thinking';
  const showAnswer = (phase === 'speaking' || phase === 'reply') && !!replyText;
  const showErr = phase === 'error' && !!statusText;
  const visible = showOrb || showAnswer || showErr;

  ov.classList.toggle('open', visible);
  ov.classList.toggle('orb-mode', showOrb);
  ov.classList.toggle('ans-mode', showAnswer || showErr);
  ov.classList.toggle('listening', phase === 'listening');
  ov.classList.toggle('thinking', phase === 'thinking');
  ov.classList.toggle('speaking', phase === 'speaking');
  ov.classList.toggle('err', showErr);

  const fab = document.getElementById('mVoiceFab');
  if (fab) fab.classList.toggle('va-busy', visible);

  if (!visible) {
    if (stopOrb) { stopOrb(); stopOrb = null; }
    ovKey = '';
    return;
  }

  const nextKey = showOrb ? 'orb' : showErr ? `err:${statusText}` : `ans:${replyText}`;
  if (nextKey === ovKey) return;
  if (stopOrb) { stopOrb(); stopOrb = null; }
  ovKey = nextKey;

  if (showOrb) {
    ov.innerHTML = '<button type="button" class="va-orbwrap" data-va-orb aria-label="Listening"><canvas class="va-orb-cv"></canvas></button>';
    const cv = ov.querySelector('.va-orb-cv');
    if (cv) stopOrb = mountOrb(cv, () => ({ thinking: phase === 'thinking', level: phase === 'listening' ? voiceLevel : 0 }), { theme: 'purple' });
  } else if (showErr) {
    ov.innerHTML = `<div class="va-answer err">${esc(statusText)}</div>`;
  } else {
    ov.innerHTML = `<div class="va-answer">${esc(replyText)}</div>`;
  }
}

export function dismissMobileAssist() {
  clearTimeout(hideTimer);
  stopAudioPlayback();
  shouldContinue = false;
  pendingConvId = '';
  if (phase === 'listening' || phase === 'thinking') {
    acceptAudio = false;
    sendJson({ type: 'stop' });
  }
  replyText = '';
  statusText = '';
  phase = 'off';
  closeSocket();
  releaseMic();
  paint();
}

function showError(msg) {
  acceptAudio = false;
  stopAudioPlayback();
  closeSocket();
  releaseMic();
  phase = 'error';
  statusText = msg || 'Voice assistant error';
  paint();
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (phase !== 'error') return;
    replyText = ''; statusText = '';
    phase = 'off';
    paint();
  }, 3400);
}

function finishTurn() {
  stopAudioPlayback();
  if (shouldContinue && pendingConvId) {
    const cid = pendingConvId;
    shouldContinue = false;
    triggerMobileAssist({ conversationId: cid });
    return;
  }
  phase = 'reply';
  paint();
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (phase !== 'reply') return;
    replyText = ''; statusText = '';
    phase = 'off';
    closeSocket();
    releaseMic();
    paint();
  }, 3500);
}

function playTts(url) {
  if (!url) { finishTurn(); return; }
  stopAudioPlayback();
  phase = 'speaking';
  statusText = '';
  paint();
  if (!audioEl) audioEl = new Audio();
  audioEl.onended = () => finishTurn();
  audioEl.onerror = () => finishTurn();
  audioEl.src = url;
  ttsSafetyTimer = setTimeout(() => finishTurn(), 45000);
  const p = audioEl.play();
  if (p && typeof p.catch === 'function') p.catch(() => finishTurn());
}

function onServerMsg(m) {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'ready':
      resetVad();
      acceptAudio = m.handlerId != null;
      phase = 'listening';
      paint();
      break;
    case 'stage':
      if (m.stage === 'stt') {
        resetVad();
        phase = 'listening';
        paint();
      } else if (m.stage === 'intent' || m.stage === 'tts') {
        acceptAudio = false;
        releaseMic();
        if (phase !== 'speaking') {
          phase = 'thinking';
          paint();
        }
      }
      break;
    case 'vad':
      if (m.speaking === false && phase === 'listening') {
        acceptAudio = false;
        releaseMic();
        phase = 'thinking';
        paint();
      }
      break;
    case 'stt':
      acceptAudio = false;
      intentHandled = false;
      releaseMic();
      phase = 'thinking';
      paint();
      break;
    case 'intent':
      acceptAudio = false;
      replyText = m.speech || '';
      pendingConvId = m.conversationId || '';
      shouldContinue = m.continueConversation === true;
      intentHandled = true;
      paint();
      break;
    case 'tts':
      currentTtsUrl = m.url || '';
      if (currentTtsUrl) playTts(currentTtsUrl);
      break;
    case 'end':
      acceptAudio = false;
      releaseMic();
      closeSocket();
      if (phase === 'speaking') break;
      if (currentTtsUrl) break;
      if (replyText) { finishTurn(); break; }
      // Command ran with no spoken reply: close quietly instead of showing an error
      if (intentHandled) {
        intentHandled = false;
        phase = 'off';
        paint();
        break;
      }
      if (phase === 'listening' || phase === 'thinking') {
        showError("Didn't catch that");
      } else {
        phase = 'off';
        paint();
      }
      break;
    case 'error': {
      acceptAudio = false;
      const code = String(m.code || '');
      if (code === 'stt-no-text-recognized') {
        showError("Didn't catch that");
        break;
      }
      showError(m.message || 'Voice assistant error');
      break;
    }
    default: break;
  }
}

export async function triggerMobileAssist(opts = {}) {
  clearTimeout(hideTimer);
  stopAudioPlayback();

  if (phase === 'listening' && !opts.conversationId) {
    finishListening();
    return;
  }

  primeVoiceAudio();
  closeSocket();
  releaseMic();
  replyText = '';
  statusText = '';
  currentTtsUrl = '';
  shouldContinue = false;
  pendingConvId = opts.conversationId || '';
  resetVad();
  phase = 'listening';
  paint();

  try {
    await ensureMic();
  } catch (err) {
    showError((err && err.message) || 'Could not open microphone');
    return;
  }

  let sock;
  try { sock = new WebSocket(wsUrl()); } catch {
    showError('Could not connect to SmartHome voice');
    return;
  }
  ws = sock;

  sock.addEventListener('open', () => {
    if (ws !== sock) return;
    playChime();
    sendJson({ type: 'start', mode: 'stt', ...(pendingConvId ? { conversationId: pendingConvId } : {}) });
  });
  sock.addEventListener('message', (ev) => {
    if (ws !== sock || typeof ev.data !== 'string') return;
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    onServerMsg(m);
  });
  sock.addEventListener('close', () => {
    if (ws === sock) ws = null;
    releaseMic();
    if (phase === 'listening' || phase === 'thinking') showError('Voice connection dropped');
  });
  sock.addEventListener('error', () => {
    if (ws === sock) showError('Could not connect to SmartHome voice');
  });
}

export function unmountVoice() {}
export function renderVoice() {}
