// After a minute with no input, the panel shows the large Now Playing view if music is playing, or the Lights main
// screen with nothing open if it is not. Input only stamps the time; one timer wakes, does the work if the view is not already right, and
// waits another minute so a later change (music stopping while the player is up) is handled too.
import { withOverlays } from './store.js';
import { closeSheet, closeAllSheets, sheetOpen, sheetsSleeping } from './sheet.js';
import { showHome, homeView } from './home.js';
import { controlPanelAtRest, showLightsMain } from './control-panel.js';
import { load } from './lazy.js';
import { overlayOn } from './panel-prefs.js';

export const IDLE_MS = 60000;

let ms = IDLE_MS;
let last = 0;
let timer = 0;
let started = false;
let music = true;
let liveGames = true;
let liveFns = { isLive: () => false, show: async () => {}, open: () => false, hide: () => {} };

const pinOpen = () => !!document.getElementById('dots');
const npoOpen = () => {
  const n = document.getElementById('npo');
  const m = document.getElementById('mpo');
  return (!!n && !n.hidden) || (!!m && !m.hidden);
};
const gloOpen = () => {
  if (typeof liveFns.open === 'function' && liveFns.open()) return true;
  const n = document.getElementById('glo');
  return !!n && !n.hidden;
};

// The same device Now Playing follows: playing, not paused, and not a stale Echo.
async function musicPlaying() {
  const { nowDevice } = await import('./playing.js');
  const dev = nowDevice(withOverlays());
  return !!dev && dev.state === 'playing';
}

// A movie playing on the owner's Plex server (the movie Now Playing screen).
async function moviePlaying() {
  const m = await load('moviepl');
  return m.moviePlaying();
}

async function showMovie() {
  if (sheetOpen()) closeSheet(true);
  const m = await load('moviepl');
  m.initMovieNow();
  if (!m.movieNowOpen()) m.showMovieNow(false);
}

async function showMusic() {
  if (sheetOpen()) closeSheet(true);
  if (npoOpen()) return;
  const m = await load('nowplaying');
  m.initNowPlaying();
  m.showNowPlaying();
}

function goHome() {
  // Close sleeping page scrims too: a Rooms → room stack left `.scrim.page.under`
  // in the DOM, and `sheetOpen()` is false while those sleep, so Home (and walk-up
  // cards inside `.hv`) stayed hidden.
  if (sheetsSleeping() || sheetOpen()) closeAllSheets(true);
  if (npoOpen() || gloOpen()) document.dispatchEvent(new Event('sh:idle-home'));
  if (homeView() !== 'home') showHome();
  // There is no Home screen any more: "home" is the Lights main screen.
  showLightsMain();
}

const arm = (delay) => {
  clearTimeout(timer);
  timer = setTimeout(idleFire, delay);
};

async function idleFire() {
  timer = 0;
  const left = ms - (performance.now() - last);
  if (left > 50) { arm(left); return; }
  if (document.hidden || pinOpen()) { arm(Math.min(ms, 1000)); return; }
  try {
    if (liveGames && await Promise.resolve(liveFns.isLive && liveFns.isLive())) await liveFns.show();
    else if (music && overlayOn('music') && await musicPlaying()) await showMusic();
    else if (music && overlayOn('movie') && await moviePlaying()) await showMovie();
    else if (homeView() !== 'home' || sheetOpen() || npoOpen() || gloOpen() || !controlPanelAtRest()) goHome();
  } catch (err) { console.error(err); }
  last = performance.now();
  arm(ms);
}

const touched = () => { last = performance.now(); if (!timer) arm(ms); };
// Input inside a same-origin frame (Sports) never reaches this document, so the frame reports it here.
export function touchIdle() { touched(); }

export function setIdleMs(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 1) return;
  ms = v;
  last = performance.now();
  if (started) arm(ms);
}

export function setIdleMusic(on) { music = on !== false; }

export function setIdleLive(on) { liveGames = on !== false; }

export function setIdleLiveHandlers(fns) { liveFns = { ...liveFns, ...(fns || {}) }; }

export function initIdle() {
  if (started) return;
  started = true;
  last = performance.now();
  for (const type of ['pointerdown', 'touchstart', 'keydown']) {
    document.addEventListener(type, touched, { capture: true, passive: true });
  }
  for (const type of ['scroll', 'wheel']) {
    window.addEventListener(type, touched, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !timer) arm(Math.max(50, ms - (performance.now() - last))); });
  arm(ms);
  window.__shIdle = { setMs: setIdleMs, setMusic: setIdleMusic, setLive: setIdleLive, fire: () => { last = performance.now() - ms; return idleFire(); }, ms: () => ms, music: () => music, live: () => liveGames };
}
