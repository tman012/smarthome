// v2.9.216: the pictures chosen in Settings > Weather Backgrounds. The Weather screen shows a slot's picture (sky.js asks setCustomSkies) in place
// of the built-in sky for that condition and day or night; a slot with none keeps the built-in sky. The last known set is kept in this
// browser so the screen opens straight on the right picture.
import { setCustomSkies, isSkyUrl } from './sky.js';

const KEY = 'sh.wxbg';
const REFRESH_MS = 10 * 60 * 1000;

function clean(map) {
  const out = {};
  if (map && typeof map === 'object') for (const [k, u] of Object.entries(map)) if (/^[a-z]+-(day|night)$/.test(k) && isSkyUrl(u)) out[k] = u;
  return out;
}

export function applyWeatherBackgrounds(map) {
  const m = clean(map);
  setCustomSkies(m);
  try { if (Object.keys(m).length) localStorage.setItem(KEY, JSON.stringify(m)); else localStorage.removeItem(KEY); } catch { /* private mode */ }
  return m;
}

export async function loadWeatherBackgrounds() {
  try {
    const res = await fetch('/api/weather-backgrounds', { credentials: 'same-origin', cache: 'no-store' });
    const j = res.ok ? await res.json() : null;
    if (j && j.ok) {
      const map = {};
      for (const [slot, c] of Object.entries(j.custom || {})) map[slot] = c && c.url;
      applyWeatherBackgrounds(map);
    }
    return j;
  } catch { return null; }
}

export function initWeatherBackgrounds() {
  try { const c = localStorage.getItem(KEY); if (c) setCustomSkies(clean(JSON.parse(c))); } catch { /* none */ }
  loadWeatherBackgrounds();
  setInterval(loadWeatherBackgrounds, REFRESH_MS);
}
