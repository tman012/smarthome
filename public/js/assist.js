// Home Assistant Assist voice client (always-listening wake word + tap-to-talk).
// Captures 16 kHz mono PCM16 via AudioWorklet (with ScriptProcessor fallback), streams it over
// /api/assist to Home Assistant's assist_pipeline/run, shows a compact Jarvis overlay, and plays
// HA's TTS response back through /api/assist/tts.
import { esc } from './util.js';
import { voiceEnabled, voiceAlwaysOn, voicePauseIdle } from './panel-prefs.js';
import { onFullyEvent } from './fully-hooks.js';
import { mountOrb } from './assist-orb.js';

const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 1024;
const SILENT_REARM_CODES = new Set(['wake-word-timeout', 'timeout', 'wake_word_detection_aborted']);
const WAKE_MISSING_CODES = new Set(['wake-provider-missing', 'wake-engine-missing', 'wake_word_not_found']);

let initialized = false;
let ovEl = null;
let btnEl = null;
let ovKey = '';
let stopOrb = null;
let voiceLevel = 0;

// Runtime state
let phase = 'off'; // off | arming | wake_word | listening | thinking | speaking | reply | error
let runMode = ''; // 'wake_word' | 'stt'
let acceptAudio = false;
let mutedForTts = false;
let pausedByIdle = false;
let wakeUnavailable = false;
let ws = null;
let wsOpen = false;
let retryTimer = 0;
let retryAttempt = 0;
let hideTimer = 0;
let ttsSafetyTimer = 0;

// Active conversation UI state
let userText = '';
let replyText = '';
let intentHandled = false;
let statusText = '';
let pendingConvId = '';
let shouldContinue = false;
let currentTtsUrl = '';
let audioEl = null;

// Mic capture graph
let micStream = null;
let audioCtx = null;
let micSource = null;
let micNode = null;
let silentGain = null;

// Short pleasant chime (Web Audio) when Jarvis wakes up
let chimeCtx = null;
function playChime(kind = 'wake') {
  try {
    if (!chimeCtx) chimeCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (chimeCtx.state === 'suspended') chimeCtx.resume().catch(() => {});
    const notes = kind === 'wake' ? [587.33, 880] : [523.25, 392];
    notes.forEach((freq, i) => {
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

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/assist`;
}

function workletUrl() {
  try { return new URL('./assist-worklet.js', import.meta.url).href; } catch { return '/js/assist-worklet.js'; }
}

function sendJson(obj) {
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
}

function onPcmChunk(buf) {
  if (!acceptAudio || mutedForTts || !ws || ws.readyState !== 1) { voiceLevel = 0; return; }
  if (phase === 'listening' && buf instanceof ArrayBuffer && buf.byteLength >= 32) {
    const pcm = new Int16Array(buf);
    let sum = 0; let n = 0;
    for (let i = 0; i < pcm.length; i += 8) { const v = pcm[i] / 32768; sum += v * v; n += 1; }
    voiceLevel = Math.min(1, Math.sqrt(sum / Math.max(1, n)) * 5.2);
  } else {
    voiceLevel = 0;
  }
  try { ws.send(buf); } catch { /* socket closed */ }
}

function fallbackScriptProcessor(ctx, source) {
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const ratio = ctx.sampleRate / TARGET_RATE;
  let pos = 0;
  let prev = 0;
  let hasPrev = false;
  let out = new Int16Array(CHUNK_SAMPLES);
  let idx = 0;
  proc.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0);
    const len = input.length;
    while (pos < len) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 < 0 ? (hasPrev ? prev : input[0]) : input[i0];
      const s1 = i0 + 1 < len ? input[i0 + 1] : input[len - 1];
      let v = s0 + (s1 - s0) * frac;
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      out[idx++] = v < 0 ? (v * 0x8000) | 0 : (v * 0x7fff) | 0;
      if (idx === CHUNK_SAMPLES) {
        onPcmChunk(out.buffer);
        out = new Int16Array(CHUNK_SAMPLES);
        idx = 0;
      }
      pos += ratio;
    }
    prev = input[len - 1];
    hasPrev = true;
    pos -= len;
  };
  source.connect(proc);
  return proc;
}

// v2.9.268: reports what the mic did to the server log (error name and message, permission state, how many inputs; never audio)
let diagN = 0;
let diagOk = false;
async function diag(event, err) {
  if (diagN++ > 40) return;
  let perm = ''; let inputs = '';
  try { perm = (await navigator.permissions.query({ name: 'microphone' })).state; } catch { /* unsupported */ }
  try { inputs = String((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput').length); } catch { /* unsupported */ }
  try {
    fetch('/api/assist/diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', keepalive: true,
      body: JSON.stringify({ event, name: err && err.name, message: err && err.message, attempt: retryAttempt, secure: window.isSecureContext, perm, inputs, vis: document.visibilityState }) }).catch(() => {});
  } catch { /* offline */ }
}

async function ensureMic() {
  if (micStream && audioCtx && micNode) {
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    return true;
  }
  if (!window.isSecureContext) throw new Error('Microphone requires HTTPS');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Microphone is not supported in this browser');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (err) {
    diag('mic-fail', err);
    // v2.9.268: Android opens a different input when echo cancellation and noise suppression are asked for; when that one
    // will not start ("Could not start audio source"), the plain microphone often still does.
    if (!err || err.name === 'NotAllowedError' || err.name === 'SecurityError') throw err;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }); } catch (err2) { diag('mic-fail-plain', err2); throw err2; }
    diag('mic-ok-plain', null);
  }
  if (!diagOk) { diagOk = true; diag('mic-ok', null); }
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
    } catch {
      node = fallbackScriptProcessor(ctx, src);
    }
  } else {
    node = fallbackScriptProcessor(ctx, src);
  }
  const zero = ctx.createGain();
  zero.gain.value = 0;
  node.connect(zero);
  zero.connect(ctx.destination);

  micStream = stream;
  audioCtx = ctx;
  micSource = src;
  micNode = node;
  silentGain = zero;
  return true;
}

function releaseMic() {
  acceptAudio = false;
  try { if (micNode) { micNode.disconnect(); if (micNode.port) micNode.port.onmessage = null; } } catch { /* noop */ }
  try { if (micSource) micSource.disconnect(); } catch { /* noop */ }
  try { if (silentGain) silentGain.disconnect(); } catch { /* noop */ }
  try { if (audioCtx) audioCtx.close().catch(() => {}); } catch { /* noop */ }
  try { if (micStream) for (const t of micStream.getTracks()) t.stop(); } catch { /* noop */ }
  micNode = null; micSource = null; silentGain = null; audioCtx = null; micStream = null;
}

function stopAudioPlayback() {
  clearTimeout(ttsSafetyTimer);
  ttsSafetyTimer = 0;
  mutedForTts = false;
  if (audioEl) {
    try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch { /* noop */ }
  }
}

function ensureSocket() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
    if (ws.readyState === 1) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => { ws && ws.removeEventListener('open', onO); ws && ws.removeEventListener('close', onC); resolve(ok); };
      const onO = () => done(true);
      const onC = () => done(false);
      ws.addEventListener('open', onO, { once: true });
      ws.addEventListener('close', onC, { once: true });
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    let sock;
    try { sock = new WebSocket(wsUrl()); } catch { finish(false); return; }
    ws = sock;
    wsOpen = false;
    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      wsOpen = true;
      retryAttempt = 0;
      finish(true);
    });
    sock.addEventListener('message', (ev) => {
      if (ws !== sock || typeof ev.data !== 'string') return;
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      onServerMsg(m);
    });
    sock.addEventListener('close', () => {
      if (ws === sock) { ws = null; wsOpen = false; acceptAudio = false; }
      finish(false);
      if (phase === 'listening' || phase === 'thinking') {
        showError('Voice connection dropped');
      } else if (shouldAutoArm()) {
        phase = 'off';
        paint();
        scheduleRearm();
      } else {
        phase = 'off';
        paint();
      }
    });
    sock.addEventListener('error', () => { finish(false); });
  });
}

function closeSocket() {
  const sock = ws;
  ws = null;
  wsOpen = false;
  acceptAudio = false;
  if (sock) { try { sock.close(); } catch { /* noop */ } }
}

const shouldAutoArm = () => voiceEnabled() && voiceAlwaysOn() && !pausedByIdle && !wakeUnavailable;

function scheduleRearm(delayMs) {
  clearTimeout(retryTimer);
  if (!shouldAutoArm()) return;
  const ms = delayMs != null ? delayMs : Math.min(20000, 1500 * (2 ** Math.min(retryAttempt, 4)));
  retryAttempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = 0;
    if (shouldAutoArm() && (phase === 'off' || phase === 'arming' || phase === 'reply' || (phase === 'error' && !micStream))) startWakeWord();
  }, ms);
}

async function startWakeWord() {
  clearTimeout(retryTimer);
  if (!shouldAutoArm()) return;
  if (phase === 'listening' || phase === 'thinking' || phase === 'speaking') return;
  phase = 'arming';
  paint();
  try {
    await ensureMic();
  } catch (err) {
    // v2.9.268: a busy mic ("Could not start audio source": another app, or the page this reload replaced, still holds it) is
    // usually brief. Let go of what was opened and try again with the usual backoff; the error shows only once it persists.
    releaseMic();
    const busy = !!err && (err.name === 'NotReadableError' || err.name === 'AbortError' || /audio source/i.test(String(err.message || '')));
    if (busy && retryAttempt < 5) { phase = 'off'; statusText = ''; paint(); scheduleRearm(); return; }
    phase = 'error';
    statusText = busy ? 'The microphone is busy. Retrying…' : ((err && err.message) || 'Microphone unavailable');
    paint();
    if (busy) scheduleRearm();
    return;
  }
  const ok = await ensureSocket();
  if (!ok || !shouldAutoArm()) {
    phase = 'off';
    paint();
    scheduleRearm();
    return;
  }
  runMode = 'wake_word';
  acceptAudio = false;
  sendJson({ type: 'start', mode: 'wake_word' });
}

export async function triggerAssist(opts = {}) {
  if (!voiceEnabled()) return;
  clearTimeout(hideTimer);
  clearTimeout(retryTimer);
  stopAudioPlayback();

  // Tapping while already listening finishes speaking immediately.
  if (phase === 'listening' && !opts.conversationId) {
    acceptAudio = false;
    sendJson({ type: 'end_audio' });
    phase = 'thinking';
    statusText = 'Thinking…';
    paint();
    return;
  }

  userText = '';
  replyText = '';
  statusText = 'Listening…';
  currentTtsUrl = '';
  shouldContinue = false;
  pendingConvId = opts.conversationId || '';
  phase = 'listening';
  paint();

  try {
    await ensureMic();
  } catch (err) {
    showError((err && err.message) || 'Could not open microphone');
    return;
  }
  const ok = await ensureSocket();
  if (!ok) {
    showError('Could not connect to SmartHome voice');
    return;
  }
  runMode = 'stt';
  acceptAudio = false;
  playChime('wake');
  sendJson({ type: 'start', mode: 'stt', ...(pendingConvId ? { conversationId: pendingConvId } : {}) });
}

function dismissOverlay() {
  clearTimeout(hideTimer);
  stopAudioPlayback();
  shouldContinue = false;
  pendingConvId = '';
  if (phase === 'listening' || phase === 'thinking') {
    acceptAudio = false;
    sendJson({ type: 'stop' });
  }
  userText = '';
  replyText = '';
  statusText = '';
  if (shouldAutoArm()) {
    phase = 'off';
    paint();
    startWakeWord();
  } else {
    phase = 'off';
    closeSocket();
    releaseMic();
    paint();
  }
}

function showError(msg) {
  acceptAudio = false;
  stopAudioPlayback();
  phase = 'error';
  statusText = msg || 'Voice assistant error';
  paint();
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (phase !== 'error') return;
    userText = ''; replyText = ''; statusText = '';
    if (shouldAutoArm()) {
      phase = 'off';
      paint();
      scheduleRearm(400);
    } else {
      phase = 'off';
      closeSocket();
      releaseMic();
      paint();
    }
  }, 3600);
}

function finishTurn() {
  stopAudioPlayback();
  if (shouldContinue && pendingConvId) {
    const cid = pendingConvId;
    shouldContinue = false;
    triggerAssist({ conversationId: cid });
    return;
  }
  phase = 'reply';
  paint();
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (phase !== 'reply') return;
    userText = ''; replyText = ''; statusText = '';
    if (shouldAutoArm()) {
      phase = 'off';
      paint();
      startWakeWord();
    } else {
      phase = 'off';
      closeSocket();
      releaseMic();
      paint();
    }
  }, 3500);
}

function playTts(url) {
  if (!url) { finishTurn(); return; }
  stopAudioPlayback();
  mutedForTts = true;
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
      acceptAudio = m.handlerId != null;
      if (m.mode === 'wake_word') {
        phase = 'wake_word';
        retryAttempt = 0;
        paint();
      } else {
        phase = 'listening';
        statusText = 'Listening…';
        paint();
      }
      break;
    case 'stage':
      if (m.stage === 'wake_word') {
        phase = 'wake_word';
        paint();
      } else if (m.stage === 'stt') {
        clearTimeout(hideTimer);
        if (phase === 'wake_word' || phase === 'arming') {
          userText = '';
          replyText = '';
          currentTtsUrl = '';
          shouldContinue = false;
          playChime('wake');
        }
        phase = 'listening';
        statusText = 'Listening…';
        paint();
      } else if (m.stage === 'intent' || m.stage === 'tts') {
        acceptAudio = false;
        if (phase !== 'speaking') {
          phase = 'thinking';
          statusText = 'Thinking…';
          paint();
        }
      }
      break;
    case 'wake':
      clearTimeout(hideTimer);
      userText = '';
      replyText = '';
      currentTtsUrl = '';
      shouldContinue = false;
      phase = 'listening';
      statusText = 'Listening…';
      playChime('wake');
      paint();
      break;
    case 'vad':
      if (m.speaking === false && phase === 'listening') {
        phase = 'thinking';
        statusText = 'Thinking…';
        paint();
      }
      break;
    case 'stt':
      acceptAudio = false;
      intentHandled = false;
      userText = m.text || '';
      phase = 'thinking';
      statusText = userText ? 'Thinking…' : 'Listening…';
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
      if (phase === 'speaking') break; // wait for audio playback to finish
      if (currentTtsUrl) break;
      if (replyText) { finishTurn(); break; }
      // Command ran with no spoken reply: close quietly instead of showing an error
      if (intentHandled) {
        intentHandled = false;
        phase = 'off';
        if (runMode === 'wake_word' && shouldAutoArm()) { paint(); scheduleRearm(250); }
        else { closeSocket(); releaseMic(); paint(); }
        break;
      }
      // A wake_word run ended without a wake word (or an empty run): quietly re-arm
      if (runMode === 'wake_word' && shouldAutoArm()) {
        phase = 'off';
        paint();
        scheduleRearm(250);
      } else if (phase === 'listening' || phase === 'thinking') {
        showError("Didn't catch that");
      } else {
        phase = 'off';
        paint();
      }
      break;
    case 'error': {
      acceptAudio = false;
      const code = String(m.code || '');
      if (runMode === 'wake_word' && SILENT_REARM_CODES.has(code)) {
        if (shouldAutoArm()) {
          phase = 'off';
          paint();
          scheduleRearm(250);
        }
        break;
      }
      if (WAKE_MISSING_CODES.has(code)) {
        wakeUnavailable = true;
        closeSocket();
        releaseMic();
        showError('Wake word is not set up in Home Assistant (install openWakeWord). Tap-to-talk still works.');
        break;
      }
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
      if (phase === 'listening') triggerAssist();
      else dismissOverlay();
      return;
    }
    dismissOverlay();
  });
  document.body.appendChild(ovEl);
  return ovEl;
}

function paint() {
  btnEl = document.querySelector('[data-voice-btn]');
  const enabled = voiceEnabled();
  if (btnEl) {
    btnEl.hidden = !enabled;
    btnEl.classList.toggle('armed', enabled && phase === 'wake_word');
    btnEl.classList.toggle('active', phase === 'listening' || phase === 'thinking' || phase === 'speaking');
    btnEl.classList.toggle('thinking', phase === 'thinking');
    btnEl.classList.toggle('err', phase === 'error' || (enabled && voiceAlwaysOn() && wakeUnavailable));
    btnEl.setAttribute('aria-pressed', String(phase === 'listening' || phase === 'thinking' || phase === 'speaking'));
  }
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
    if (cv) stopOrb = mountOrb(cv, () => ({ thinking: phase === 'thinking', level: phase === 'listening' ? voiceLevel : 0 }));
  } else if (showErr) {
    ov.innerHTML = `<div class="va-answer err">${esc(statusText)}</div>`;
  } else {
    ov.innerHTML = `<div class="va-answer">${esc(replyText)}</div>`;
  }
}

function setPaused(paused) {
  if (!voicePauseIdle()) paused = false;
  if (pausedByIdle === paused) return;
  pausedByIdle = paused;
  if (paused) {
    clearTimeout(retryTimer);
    if (phase === 'wake_word' || phase === 'arming') {
      sendJson({ type: 'stop' });
      closeSocket();
      releaseMic();
      phase = 'off';
      paint();
    }
  } else if (shouldAutoArm() && phase === 'off') {
    startWakeWord();
  }
}

function syncPrefs() {
  wakeUnavailable = false;
  paint();
  if (!voiceEnabled()) {
    clearTimeout(retryTimer);
    clearTimeout(hideTimer);
    stopAudioPlayback();
    closeSocket();
    releaseMic();
    phase = 'off';
    paint();
    return;
  }
  if (shouldAutoArm()) {
    if (phase === 'off') startWakeWord();
  } else if (phase === 'wake_word' || phase === 'arming') {
    clearTimeout(retryTimer);
    sendJson({ type: 'stop' });
    closeSocket();
    releaseMic();
    phase = 'off';
    paint();
  }
}

export function initAssist() {
  if (initialized) return;
  initialized = true;
  window.__shAssistSync = paint;
  ensureOverlay();
  paint();

  onFullyEvent('onScreensaverStart', () => setPaused(true));
  onFullyEvent('onScreensaverStop', () => setPaused(false));
  onFullyEvent('screenOn', () => setPaused(false));
  document.addEventListener('visibilitychange', () => {
    setPaused(document.visibilityState === 'hidden');
  });
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key.startsWith('sh.voice.')) syncPrefs();
  });
  const prefs = () => [voiceEnabled(), voiceAlwaysOn(), voicePauseIdle()].join();
  let prefsKey = prefs();
  document.addEventListener('sh:settings', () => {
    // The tablet's switches come from the server; the pipeline may have changed too.
    const key = prefs();
    const changed = key !== prefsKey;
    prefsKey = key;
    if (changed) {
      if (!voicePauseIdle()) pausedByIdle = false;
      syncPrefs();
    } else if (phase === 'wake_word' && shouldAutoArm()) {
      wakeUnavailable = false;
      sendJson({ type: 'stop' });
      phase = 'off';
      scheduleRearm(200);
    }
  });

  if (shouldAutoArm() && document.visibilityState !== 'hidden') {
    // Small delay so initial page paint and SSE snapshot settle first.
    setTimeout(() => { if (shouldAutoArm() && phase === 'off') startWakeWord(); }, 1200);
  }
}

export const assistState = () => ({ phase, armed: phase === 'wake_word', enabled: voiceEnabled(), alwaysOn: voiceAlwaysOn() });
