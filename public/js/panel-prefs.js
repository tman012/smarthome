// v2.9.175: settings that belong to one panel (this tablet or browser), not to the house. They live in this device's localStorage, are read
// where they are used, and never reach the server. The default for every one is on, so a panel that never touched them behaves as before.
const KEYS = { movie: 'sh.overlay.movie', music: 'sh.overlay.music' };

// Does the full-screen Now Playing take over this panel by itself for movies / TV ('movie') or music ('music')?
export function overlayOn(kind) {
  const key = KEYS[kind];
  if (!key) return true;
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
