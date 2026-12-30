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

// Voice Assistant switches. A phone or computer keeps its own in localStorage, so each opts in by itself. The wall tablet's are house
// settings (v2.9.312: voice.tablet on the server): Fully can lose its browser storage, and that used to turn Jarvis off without a word.
const VOICE_KEYS = { on: 'sh.voice.on', always: 'sh.voice.always', pauseIdle: 'sh.voice.pauseIdle' };

export function isWallTablet() {
  try { return /\bKF[A-Z]{3,}\b/.test(navigator.userAgent); } catch { return false; } // Amazon's model names for Fire tablets
}

let tabletVoice = null; // the server's voice.tablet; until it arrives the tablet's old local choice answers
export function setTabletVoice(v) { tabletVoice = v && typeof v === 'object' ? v : null; }
const house = (key) => (tabletVoice && isWallTablet() ? tabletVoice[key] === true : null);
const local = (key) => { try { return localStorage.getItem(VOICE_KEYS[key]); } catch { return null; } };
function setLocal(key, value) {
  try { if (value) localStorage.setItem(VOICE_KEYS[key], value); else localStorage.removeItem(VOICE_KEYS[key]); return true; } catch { return false; }
}

export const voiceEnabled = () => house('on') ?? local('on') === 'on';
export const voiceAlwaysOn = () => house('always') ?? local('always') === 'on';
export const voicePauseIdle = () => house('pauseIdle') ?? local('pauseIdle') !== 'off';
export const setVoiceEnabled = (on) => setLocal('on', on ? 'on' : '');
export const setVoiceAlwaysOn = (on) => setLocal('always', on ? 'on' : '');
export const setVoicePauseIdle = (on) => setLocal('pauseIdle', on ? '' : 'off');
