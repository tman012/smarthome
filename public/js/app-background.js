// v2.9.196: the app-wide background picture (Settings > App Background). With one set, --app-bg (css/app-bg.css) becomes the picture under a dark
// navy scrim (--app-bg-scrim), so every page that paints --app-bg shows it and the glass and text stay readable. With none, the stylesheet's
// blue gradient stands. Weather's condition skies and the idle wallpaper do not use --app-bg and are not touched.
const KEY = 'sh.appbg';
const REFRESH_MS = 10 * 60 * 1000;

export const isAppBgUrl = (u) => typeof u === 'string' && /^\/api\/app-background\/background\.(png|jpg|webp)\?v=[a-z0-9]+$/.test(u);

export function applyAppBackground(url) {
  const root = document.documentElement;
  const on = isAppBgUrl(url);
  if (on) {
    root.style.setProperty('--app-bg', `var(--app-bg-scrim), url("${url}") center / cover no-repeat`);
    root.classList.add('app-bg-custom');
  } else {
    root.style.removeProperty('--app-bg');
    root.classList.remove('app-bg-custom');
  }
  try { if (on) localStorage.setItem(KEY, url); else localStorage.removeItem(KEY); } catch { /* private mode */ }
  return on;
}

export async function loadAppBackground() {
  try {
    const res = await fetch('/api/app-background', { credentials: 'same-origin', cache: 'no-store' });
    const j = res.ok ? await res.json() : null;
    if (j && j.ok) applyAppBackground(j.custom ? j.url : '');
    return j;
  } catch { return null; }
}

export function initAppBackground() {
  try { const c = localStorage.getItem(KEY); if (c) applyAppBackground(c); } catch { /* none */ }
  loadAppBackground();
  setInterval(loadAppBackground, REFRESH_MS);
}
