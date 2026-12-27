// v2.9.175: settings that belong to one panel (this tablet or browser), not to the house. They live in this device's localStorage, are read
// where they are used, and never reach the server. The default for every one is on, so a panel that never touched them behaves as before.
const KEYS = { movie: 'sh.overlay.movie', music: 'sh.overlay.music' };

// v2.9.229: the two switches are house settings now (Settings > Idle, saved on the server as idle.movieFull / idle.musicFull), so turning
// one off from any browser reaches the tablet. Before, each lived only in the browser it was flipped in: off on a PC left the tablet on.
// Until the server's settings arrive, this device's old local choice still answers.
const HOUSE = { movie: null, music: null };
export function setHouseOverlays(idle) {
  if (!idle) return;
  HOUSE.movie = idle.movieFull !== false;
  HOUSE.music = idle.musicFull !== false;
}

// Does the full-screen Now Playing take over this panel by itself for movies / TV ('movie') or music ('music')?
export function overlayOn(kind) {
  const key = KEYS[kind];
  if (!key) return true;
  if (HOUSE[kind] != null) return HOUSE[kind];
  try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
}

export function setOverlay(kind, on) {
  const key = KEYS[kind];
  if (!key) return false;
  try {
    if (on) localStorage.removeItem(key); else localStorage.setItem(key, 'off');
    return true;
  } catch { return false; }
}

// Per-panel Voice Assistant preferences (stored in this tablet/browser's localStorage so each
// device can opt in independently without turning on microphones on phones or desktops).
const VOICE_KEYS = { on: 'sh.voice.on', always: 'sh.voice.always', pauseIdle: 'sh.voice.pauseIdle' };

export function voiceEnabled() {
  try { return localStorage.getItem(VOICE_KEYS.on) === 'on'; } catch { return false; }
}
export function setVoiceEnabled(on) {
  try { if (on) localStorage.setItem(VOICE_KEYS.on, 'on'); else localStorage.removeItem(VOICE_KEYS.on); return true; } catch { return false; }
}

export function voiceAlwaysOn() {
  try { return localStorage.getItem(VOICE_KEYS.always) === 'on'; } catch { return false; }
}
export function setVoiceAlwaysOn(on) {
  try { if (on) localStorage.setItem(VOICE_KEYS.always, 'on'); else localStorage.removeItem(VOICE_KEYS.always); return true; } catch { return false; }
}

export function voicePauseIdle() {
  try { return localStorage.getItem(VOICE_KEYS.pauseIdle) !== 'off'; } catch { return true; }
}
export function setVoicePauseIdle(on) {
  try { if (on) localStorage.removeItem(VOICE_KEYS.pauseIdle); else localStorage.setItem(VOICE_KEYS.pauseIdle, 'off'); return true; } catch { return false; }
}
