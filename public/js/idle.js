// After a minute with no input, the panel shows the large Now Playing view if music is playing, or the Lights main
// screen with nothing open if it is not. Input only stamps the time; one timer wakes, does the work if the view is not already right, and
// waits another minute so a later change (music stopping while the player is up) is handled too.
import { withOverlays, subscribe } from './store.js';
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
// v2.9.244: between two songs the player is briefly not "playing". An idle tick landing in that gap closed the music page, and the next song
// opened it again (the page went away and came back on every track change). Music that played in the last 45 seconds, with the Music page
// open, keeps the page as it is.
const MUSIC_GAP_MS = 45000;
let musicAt = 0;
let playingMod = null;
function watchMusic() {
  import('./playing.js').then((m) => { playingMod = m; }).catch(() => {});
  subscribe(() => {
    if (!playingMod) return;
    const dev = playingMod.nowDevice(withOverlays());
    if (dev && dev.state === 'playing') musicAt = performance.now();
  });
}
async function musicPageHeld() {
  if (!musicAt || performance.now() - musicAt > MUSIC_GAP_MS) return false;
  const m = await load('musicland');
  return !!(m.musicPageOpen && m.musicPageOpen());
}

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

// v2.9.226: music full screen is the Music page (sidebar kept) on its Now Playing view, not the old overlay.
async function showMusic() {
  const m = await load('musicland');
  if (m.musicPageOpen && m.musicPageOpen()) return;
  if (sheetOpen()) closeSheet(true);
  m.openMusic({ now: true });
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
    else if (overlayOn('movie') && await moviePlaying()) await showMovie();
    else if (music && overlayOn('music') && await musicPageHeld()) { /* between two songs: the Music page stays */ }
    else if (homeView() !== 'home' || sheetOpen() || npoOpen() || gloOpen() || !controlPanelAtRest()) goHome();
  } catch (err) { console.error(err); }
  last = performance.now();
  arm(ms);
}

const touched = () => { last = performance.now(); if (!timer) arm(ms); };
// Input inside a same-origin frame (Sports) never reaches this document, so the frame reports it here.
export function touchIdle() { touched(); }
// v2.9.259: how long since the last touch (the new-build reload waits for a quiet tablet)
export function untouchedMs() { return performance.now() - last; }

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
  watchMusic();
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
