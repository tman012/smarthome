import { store, subscribe, start } from './store.js';
import { updateCameras, initCameras } from './cameras.js';
import { initHeader, paintWeather, paintFloor } from './header.js';
import { initNotifications } from './notifications.js';
import { setForecastMs, setForecastCards, reloadForecast } from './forecast.js';
import { initHome, renderHome } from './home.js';
import { initSidebar } from './sidebar.js';
import { initPress } from './press.js';
import { load, prefetchPopups } from './lazy.js';
import { initIdle, setIdleMs, setIdleMusic, setIdleLive, untouchedMs } from './idle.js';
import { setHouseOverlays, setTabletVoice } from './panel-prefs.js';
import { applyMode } from './mode.js';
import { initWallpaper } from './wallpaper.js';
import { initAppBackground } from './app-background.js';
import { initWeatherBackgrounds } from './weather-backgrounds.js';
import { initControlPanel, setHomeRoom } from './control-panel.js';
import { initAssist } from './assist.js';
import { applyTheme, themeFromSettings } from './theme.js';
import { installFullyHooks } from './fully-hooks.js';
import { homeCameras, AUDIO_ROOMS, AUDIO_SPOTIFY } from './layout.js';

// Back from the Spotify sign-in: the result is in the query string; take it off the address.
if (/[?&]spotify=/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);

// The Now Playing overlay and mini-player are built the first time a media player has something loaded.
const MEDIA_IDS = new Set([...AUDIO_ROOMS.map((r) => r.entity), AUDIO_SPOTIFY]);
let nowPlaying = false;
function watchMedia() {
  if (nowPlaying) return;
  for (const id of MEDIA_IDS) {
    const v = store.entities[id];
    if (v && (v.state === 'playing' || v.state === 'paused')) {
      nowPlaying = true;
      load('nowplaying').then((m) => m.initNowPlaying()).catch((err) => { nowPlaying = false; console.error(err); });
      return;
    }
  }
}

const cameras = () => updateCameras(homeCameras(store.entities, store.settings));

let lastWx = null;
function applySettings(s) {
  if (!s) return;
  applyTheme(themeFromSettings(s));
  setTabletVoice(s.voice && s.voice.tablet);
  if (s.idle) {
    setIdleMs((Number(s.idle.timeout) || 60) * 1000);
    setIdleMusic(s.idle.music !== false);
    setIdleLive(s.idle.liveGames !== false);
    setHouseOverlays(s.idle);
    setHomeRoom(s.idle.homeRoom);
  }
  if (s.home) {
    setForecastMs((Number(s.home.interval) || 12) * 1000);
    setForecastCards(s.home.cards);
  }
  paintWeather(); paintFloor();
  renderHome();
  const wx = (s.weather && s.weather.entity) || '';
  if (lastWx !== null && wx !== lastWx) reloadForecast();
  lastWx = wx;
  document.dispatchEvent(new Event('sh:settings'));
}

subscribe((type, id) => {
  if (type === 'mode') applyMode(store.mode);
  else if (type === 'snapshot') { cameras(); paintWeather(); paintFloor(); watchMedia(); applySettings(store.settings); }
  else if (type === 'settings') { cameras(); applySettings(store.settings); }
  else if (type === 'entity') {
    if (MEDIA_IDS.has(id)) watchMedia();
    if (id.startsWith('weather.') || id === 'sun.sun') paintWeather();
    if (id.startsWith('climate.')) paintFloor();
  }
});

installFullyHooks();
initCameras();
initPress();
initHome(document.getElementById('content'));
initSidebar();
initHeader();
initNotifications();
cameras();
start();
if (document.readyState === 'complete') prefetchPopups(); else window.addEventListener('load', () => prefetchPopups(), { once: true });
initIdle();
// v2.9.244: a touch anywhere but the field being typed in (to scroll the results, say) puts the keyboard away
document.addEventListener('pointerdown', (e) => {
  const a = document.activeElement;
  if (!a || !a.matches || !a.matches('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable="true"]')) return;
  if (e.target === a || (e.target.closest && e.target.closest('label') && e.target.closest('label').contains(a))) return;
  if (e.target.matches && e.target.matches('input, textarea, select, [contenteditable="true"]')) return; // another field takes the focus itself
  a.blur();
}, { capture: true, passive: true });
initWallpaper();
initAppBackground();
initWeatherBackgrounds();
initControlPanel();
initAssist();
setTimeout(() => load('moviepl').then((m) => m.initMovieNow()).catch((err) => console.error(err)), 1200);

const BUILD = document.documentElement.dataset.build || '';
if ('serviceWorker' in navigator) navigator.serviceWorker.register(BUILD ? `/sw.js?b=${encodeURIComponent(BUILD)}` : '/sw.js').catch(() => {});

// v2.9.11: a wall panel never reloads on its own. When the server runs a newer build, the page reloads itself the
// next time nothing is open, so a new module never runs against the stylesheet the page started with.
let newer = false;
// v2.9.259: and only once nobody has touched it for 3 minutes, so a deploy never reloads the page under someone's hand.
const QUIET_MS = 3 * 60e3;
const reloadWhenIdle = () => { if (newer && untouchedMs() > QUIET_MS && !document.querySelector('.scrim') && document.visibilityState === 'visible') location.reload(); };
async function checkBuild() {
  if (!BUILD || newer) { reloadWhenIdle(); return; }
  try {
    const r = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' });
    const j = r.ok ? await r.json() : null;
    if (j && j.build && j.build !== BUILD) { newer = true; reloadWhenIdle(); }
  } catch { /* offline: try later */ }
}
setInterval(checkBuild, 120000);
setInterval(reloadWhenIdle, 5000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkBuild(); });
