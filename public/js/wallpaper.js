// Home wallpaper: the server's seasonal Unsplash photo (cached on the server, served from /api/wallpaper/img) behind the Home screen,
// under a scrim so the clock, temperature and text stay readable. No key, a failed fetch, or the setting off leaves the usual background.
// One request when the page loads and one at each of the server's rotation times (three a day); nothing runs between them.
import { store, subscribe } from './store.js';

const MIN_MS = 60 * 1000; const MAX_MS = 8 * 3600 * 1000; const RETRY_MS = 30 * 60 * 1000;
let el = null; let credit = null; let timer = 0; let lastAt = 0; let cfgKey = ''; let shown = '';

const cfg = () => { const w = (store.settings && store.settings.wallpaper) || {}; return { on: w.on !== false, scrim: Math.min(90, Math.max(20, Number(w.scrim) || 55)) }; };

function hide() {
  if (!el) return;
  el.classList.remove('on');
  shown = '';
}

function paintScrim() { if (el) el.style.setProperty('--scrim', String(cfg().scrim / 100)); }

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(refresh, Math.min(MAX_MS, Math.max(MIN_MS, ms)));
}

async function refresh() {
  if (!el) return;
  lastAt = Date.now();
  const c = cfg();
  paintScrim();
  if (!c.on) { hide(); schedule(MAX_MS); return; }
  let j = null;
  try {
    const res = await fetch('/api/wallpaper', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) j = await res.json();
  } catch { /* offline: keep what is showing */ }
  if (!j) { schedule(RETRY_MS); return; }
  if (!j.on || typeof j.url !== 'string' || !j.url.startsWith('/api/wallpaper/img/')) { hide(); schedule((Number(j.next) || RETRY_MS) + 30000); return; }
  if (j.url !== shown) {
    const img = new Image();
    const ok = await new Promise((resolve) => { img.onload = () => resolve(true); img.onerror = () => resolve(false); img.src = j.url; });
    if (!ok) { schedule(RETRY_MS); return; }
    el.style.backgroundImage = `url("${j.url}")`;
    shown = j.url;
  }
  if (credit) credit.textContent = j.credit ? `Photo by ${j.credit} / Unsplash` : '';
  el.classList.add('on');
  schedule((Number(j.next) || RETRY_MS) + 15000 + Math.floor(Math.random() * 45000));
}

export function initWallpaper() {
  el = document.querySelector('.wps');
  credit = el && el.querySelector('.wps-c');
  if (!el) return;
  cfgKey = JSON.stringify(cfg());
  refresh();
  subscribe((type) => {
    if (type !== 'settings') return;
    const k = JSON.stringify(cfg());
    if (k === cfgKey) return;
    const was = JSON.parse(cfgKey); cfgKey = k;
    if (was.on !== cfg().on) refresh(); else paintScrim();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastAt > 30 * 60 * 1000) refresh(); });
}
