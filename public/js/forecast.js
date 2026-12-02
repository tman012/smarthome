// On Home, weather and sports cards stay off the calm idle photo until a walk-up
// (Fully wake / screensaver off) or the 5-minute idle cadence. A burst shows every
// eligible card for SHOW_MS each, then settles back.
import { sheetOpen } from './sheet.js';
import { esc } from './util.js';
import { weatherSvg, deg } from './wx.js';
import { initAvail, availReady } from './avail.js';
import { initGames, gameReady } from './games.js';
import { store, subscribe } from './store.js';
import {
  SCREEN_ENTITY, MOTION_ENTITY, SHOW_MS, COOLDOWN_MS,
  PENDING_MS, LOCAL_WAKE_MS, HIDDEN_FALLBACK_MS, VISIBLE_RETRY_MS, FULLY_RETRY_MS, FULLY_RETRY_MAX,
  screensaverOn, hasScreensaverEntity, screensaverBlocking, motionOn, hasMotionEntity, isOffToOn,
  shouldQueueWalkUp, shouldRunIdleCadence, nextIdleDelay,
  weatherAlert, scoreSig, walkUpEligible, canStartBurst,
} from './idle-cards.js';

export const ROTATE_MS = 12000;
export const HOURLY_HOURS = 5;
export const HOURLY_STEP = 3;
export const DAILY_DAYS = 5;

const HOUR = new Intl.DateTimeFormat('en-US', { hour: 'numeric' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short' });

let els = null;
let payload = null;
let panels = ['temp'];
let index = 0;
let msRotate = ROTATE_MS;
let timer = 0;
let due = 0;
let started = false;
let fetchTimer = 0;
let cardPref = null;

const pinOpen = () => !!document.getElementById('dots');
const npoOpen = () => {
  const n = document.getElementById('npo');
  const m = document.getElementById('mpo');
  return (!!n && !n.hidden) || (!!m && !m.hidden);
};
const gloOpen = () => {
  const n = document.getElementById('glo');
  return !!n && !n.hidden;
};

function parseWhen(s) {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function sameHour(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate() && a.getHours() === b.getHours();
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function hourLabel(d, now) {
  if (sameHour(d, now)) return 'Now';
  return HOUR.format(d).replace(/\s+/g, ' ');
}

function dayLabel(d, now) {
  if (sameDay(d, now)) return 'Today';
  return WEEKDAY.format(d);
}

function precip(p) {
  if (p == null || Number(p) < 1) return '<i class="pc"></i>';
  return `<i class="pc">${esc(String(Math.round(Number(p))))}%</i>`;
}

// Five entries, three hours apart, starting at the current (or next) hour from HA's hourly forecast.
function pickHourly(list, now) {
  const available = [];
  for (const row of list || []) {
    const d = parseWhen(row.datetime);
    if (!d) continue;
    if (d.getTime() + 45 * 60000 < now.getTime()) continue;
    available.push({ ...row, date: d });
  }
  if (!available.length) return [];
  const origin = available[0].date.getTime();
  const rows = [];
  for (let i = 0; i < HOURLY_HOURS; i++) {
    const target = origin + i * HOURLY_STEP * 3600000;
    const found = available.find((r) => Math.abs(r.date.getTime() - target) < 45 * 60000);
    if (found) rows.push(found);
  }
  return rows;
}

function pickDaily(list, now) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const rows = [];
  for (const row of list || []) {
    const d = parseWhen(row.datetime);
    if (!d) continue;
    const day = new Date(d);
    day.setHours(0, 0, 0, 0);
    if (day.getTime() < start.getTime()) continue;
    rows.push({ ...row, date: d });
    if (rows.length >= DAILY_DAYS) break;
  }
  return rows;
}

function colHour(row, now) {
  const night = row.condition === 'clear-night' || row.date.getHours() < 6 || row.date.getHours() >= 19;
  const ic = weatherSvg(row.condition, night);
  const temp = row.temperature == null ? '<b></b>' : `<b>${esc(deg(row.temperature))}</b>`;
  return `<div class="col" data-at="${esc(row.datetime)}"><span class="when">${esc(hourLabel(row.date, now))}</span>${ic}${temp}${precip(row.precipitation_probability)}</div>`;
}

function colDay(row, now) {
  const ic = weatherSvg(row.condition, false);
  const hi = row.temperature == null ? '' : esc(deg(row.temperature));
  const lo = row.templow == null ? '' : esc(deg(row.templow));
  return `<div class="col" data-at="${esc(row.datetime)}"><span class="when">${esc(dayLabel(row.date, now))}</span>${ic}<b>${hi}</b><em class="lo">${lo}</em>${precip(row.precipitation_probability)}</div>`;
}

const hasTemp = () => !!(els && els.tp && !els.tp.hidden && els.tp.textContent);

function paintPanels() {
  if (!els) return;
  const now = new Date();
  const hourly = pickHourly(payload && payload.hourly, now);
  const daily = pickDaily(payload && payload.daily, now);
  const hourHtml = hourly.length >= 4 ? `<div class="row">${hourly.map((r) => colHour(r, now)).join('')}</div>` : '';
  const dayHtml = daily.length >= 3 ? `<div class="row">${daily.map((r) => colDay(r, now)).join('')}</div>` : '';
  if (els.hourly.innerHTML !== hourHtml) els.hourly.innerHTML = hourHtml;
  if (els.daily.innerHTML !== dayHtml) els.daily.innerHTML = dayHtml;
  const cur = panels[index] || 'temp';
  const on = (id) => {
    if (!cardPref) return true;
    const c = cardPref.find((x) => x.id === id);
    return !c || c.on !== false;
  };
  const order = cardPref && cardPref.length ? cardPref.map((c) => c.id) : ['temp', 'hourly', 'daily', 'avail', 'game1', 'game2'];
  const next = [];
  for (const id of order) {
    if (!on(id)) continue;
    if (id === 'temp' && (hasTemp() || cur === 'temp')) next.push('temp');
    else if (id === 'hourly' && hourHtml) next.push('hourly');
    else if (id === 'daily' && dayHtml) next.push('daily');
    else if (id === 'avail' && availReady()) next.push('avail');
    else if ((id === 'game1' || id === 'game2') && gameReady(id)) next.push(id);
  }
  panels = next;
  const i = panels.indexOf(cur);
  index = i >= 0 ? i : 0;
  if (shown) apply(shown);
}

function decodeImgs(el) {
  if (!el) return Promise.resolve();
  const imgs = [...el.querySelectorAll('img')].filter((i) => i && i.src);
  if (!imgs.length) return Promise.resolve();
  for (const img of imgs) {
    if (img.complete && img.naturalWidth) img.classList.add('in');
  }
  const wait = (img) => {
    if (img.complete) return Promise.resolve();
    const ready = img.decode ? img.decode().catch(() => {}) : new Promise((r) => {
      img.addEventListener('load', r, { once: true });
      img.addEventListener('error', r, { once: true });
    });
    return ready.then(() => { if (img.naturalWidth) img.classList.add('in'); });
  };
  return Promise.race([
    Promise.all(imgs.map(wait)),
    new Promise((r) => setTimeout(r, 400)),
  ]);
}

let fadeToken = 0;
let shown = '';

function canRotate() {
  if (!els || panels.length < 2) return false;
  if (document.hidden || pinOpen() || npoOpen() || gloOpen() || sheetOpen()) return false;
  if (document.body.dataset.view !== 'home') return false;
  return true;
}

function panelOn(key, el, want) {
  return key === want && (key === 'temp' ? !el.hidden : (key === 'avail' ? availReady() : (key === 'game1' || key === 'game2' ? gameReady(key) : !!el.innerHTML)));
}

let gameSpotHold = 0;
let gameSpotUnlisten = null;

function clearGameSpotHold() {
  clearTimeout(gameSpotHold);
  gameSpotHold = 0;
  if (gameSpotUnlisten) {
    gameSpotUnlisten();
    gameSpotUnlisten = null;
  }
}

function dropGameSpot() {
  clearGameSpotHold();
  document.body.classList.remove('game-spot');
}

function holdGameSpotUntilFade() {
  clearGameSpotHold();
  document.body.classList.add('game-spot');
  const wraps = [els && els.game1, els && els.game2].filter(Boolean);
  const done = (e) => {
    if (e && e.propertyName && e.propertyName !== 'opacity') return;
    if (e && e.target && wraps.length && !wraps.includes(e.target)) return;
    const still = (shown === 'game1' || shown === 'game2') && gameReady(shown) && document.body.dataset.view === 'home';
    if (!still) dropGameSpot();
  };
  const onEnd = (e) => done(e);
  for (const el of wraps) el.addEventListener('transitionend', onEnd);
  gameSpotUnlisten = () => { for (const el of wraps) el.removeEventListener('transitionend', onEnd); };
  gameSpotHold = setTimeout(() => done({ propertyName: 'opacity' }), 1100);
}

function paintShown(want) {
  const map = { temp: els.tp, hourly: els.hourly, daily: els.daily, avail: els.avail, game1: els.game1, game2: els.game2 };
  for (const [key, el] of Object.entries(map)) {
    if (!el) continue;
    const on = panelOn(key, el, want);
    el.classList.toggle('off', !on);
    el.classList.toggle('on', on);
    if (key !== 'temp') el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }
  const full = want === 'avail' && availReady() && document.body.dataset.view === 'home';
  document.body.classList.toggle('avail-full', full);
  // Walk-up sports cards stay mid-screen so the bottom-left clock lockup stays visible.
  dropGameSpot();
  for (const el of [els.game1, els.game2]) {
    if (el) el.classList.add('idle-fit');
  }
  document.body.classList.toggle('idle-card', !!want && want !== 'temp');
}

function apply(name, force) {
  if (!els) return;
  const want = !name ? '' : (name === 'hourly' || name === 'daily' || name === 'avail' || name === 'game1' || name === 'game2' || name === 'temp' ? name : '');
  if (want) index = Math.max(0, panels.indexOf(want));
  if (!force && shown === want) { paintShown(want); return; }
  const map = { temp: els.tp, hourly: els.hourly, daily: els.daily, avail: els.avail, game1: els.game1, game2: els.game2 };
  const token = ++fadeToken;
  const incoming = want ? map[want] : null;
  const go = () => {
    if (token !== fadeToken || !els) return;
    shown = want;
    paintShown(want);
  };
  return decodeImgs(incoming).then(go, go);
}

let lastAt = 0;
let lastCardKey = '';
let lastScoreSig = '';
let lastAlert = false;
let hideTimer = 0;
let lastScreen = null;
let lastMotion = null;
let desktopArmed = false;
let desktopTimer = 0;
let hookedGlobals = false;
let fullyBound = false;
let fullyRetryTimer = 0;
let fullyTries = 0;
let pendingWalkUp = 0;
let hiddenAt = 0;
let visibleTimer = 0;
let holdScreensaverCalm = 0;
let localWakeUntil = 0;
let burstActive = false;
let burstQueue = [];

function cardPrefMap() {
  const out = {};
  if (Array.isArray(cardPref)) {
    for (const c of cardPref) {
      if (c && c.id) out[c.id] = c.on !== false;
    }
  }
  return out;
}

function haBlocks() {
  return screensaverBlocking({
    hidden: !!document.hidden,
    haOn: screensaverOn(store.entities),
    localWakeUntil,
    now: Date.now(),
  });
}

function markLocalWake() {
  localWakeUntil = Date.now() + LOCAL_WAKE_MS;
}

function burstBlocked() {
  if (!els || !started) return true;
  if (document.body.dataset.view && document.body.dataset.view !== 'home') return true;
  if (document.hidden || pinOpen() || npoOpen() || gloOpen() || sheetOpen()) return true;
  return haBlocks();
}

function fadeToCalm() {
  clearTimeout(hideTimer);
  hideTimer = 0;
  holdScreensaverCalm = 0;
  apply('');
}

function endBurst() {
  const was = burstActive;
  burstActive = false;
  burstQueue = [];
  clearTimeout(hideTimer);
  hideTimer = 0;
  holdScreensaverCalm = 0;
  fadeToCalm();
  if (was) lastAt = Date.now();
  armIdle();
}

function cancelBurst() {
  if (!burstActive && !shown) {
    clearTimeout(hideTimer);
    hideTimer = 0;
    apply('');
    return;
  }
  endBurst();
}

function calmNow() {
  cancelBurst();
}

function showNextInBurst() {
  if (!burstActive) return;
  if (burstBlocked()) { endBurst(); return; }
  const card = burstQueue.shift();
  if (!card) { endBurst(); return; }
  lastCardKey = card;
  if (screensaverOn(store.entities)) holdScreensaverCalm = Date.now() + SHOW_MS;
  apply(card);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => showNextInBurst(), SHOW_MS);
}

function startBurst(opts = {}) {
  if (!els || !started) return;
  if (document.body.dataset.view && document.body.dataset.view !== 'home') return;
  if (document.hidden || pinOpen() || npoOpen() || gloOpen()) {
    if (document.hidden) pendingWalkUp = Date.now() + PENDING_MS;
    return;
  }
  if (burstBlocked()) {
    if (document.hidden) pendingWalkUp = Date.now() + PENDING_MS;
    return;
  }
  const cards = cardPrefMap();
  const list = walkUpEligible({ gameReady, cards, panels });
  const now = Date.now();
  const alert = weatherAlert(payload, store.entities);
  const games = window.__shGames && typeof window.__shGames.data === 'function' ? window.__shGames.data() : null;
  const sig = scoreSig(games);
  const scoreChanged = !!sig && sig !== lastScoreSig && /:in:/.test(sig);
  if (sig) lastScoreSig = sig;
  if (!canStartBurst({
    list, lastAt, now, cooldownMs: COOLDOWN_MS,
    scoreChanged, alertChanged: alert && !lastAlert, force: !!opts.force, burstActive,
  })) return;
  lastAlert = alert;
  if (!list.length) return;
  pendingWalkUp = 0;
  burstActive = true;
  burstQueue = list.slice();
  showNextInBurst();
}

function isTrigger(opts) {
  return !!(opts && (opts.fromMotion || opts.fromScreen || opts.pending || opts.force));
}

function requestWalkUp(opts = {}) {
  markLocalWake();
  pendingWalkUp = Date.now() + PENDING_MS;
  if (shouldQueueWalkUp({ hidden: !!document.hidden, screensaverOn: screensaverOn(store.entities), fromTrigger: isTrigger(opts) }) && document.hidden) return;
  startBurst(opts);
}

function tryWalkUp(opts = {}) {
  startBurst(opts);
}

function hookFully() {
  try {
    const wake = () => { try { requestWalkUp({ fromMotion: true }); } catch { /* ignore */ } };
    const stop = () => { try { requestWalkUp({ fromScreen: true }); } catch { /* ignore */ } };
    const start = () => { try { localWakeUntil = 0; cancelBurst(); } catch { /* ignore */ } };
    if (!hookedGlobals) {
      window.onMotion = wake;
      window.onScreensaverStop = stop;
      window.onScreensaverStart = start;
      hookedGlobals = true;
    }
    const f = window.fully;
    if (!fullyBound && f && typeof f.bind === 'function') {
      try { f.bind('onMotion', wake); } catch { /* older Fully */ }
      try { f.bind('onScreensaverStop', stop); } catch { /* older Fully */ }
      try { f.bind('onScreensaverStart', start); } catch { /* older Fully */ }
      fullyBound = true;
    }
  } catch { /* desktop browsers have no Fully */ }
  if (!fullyBound && fullyTries < FULLY_RETRY_MAX && !fullyRetryTimer) {
    fullyTries += 1;
    fullyRetryTimer = setTimeout(() => {
      fullyRetryTimer = 0;
      hookFully();
    }, FULLY_RETRY_MS);
    if (fullyRetryTimer && fullyRetryTimer.unref) fullyRetryTimer.unref();
  }
}

function scheduleIdle(delay) {
  clearTimeout(desktopTimer);
  desktopTimer = 0;
  if (haBlocks()) return;
  if (document.body.dataset.view && document.body.dataset.view !== 'home') return;
  desktopTimer = setTimeout(() => {
    desktopTimer = 0;
    const ok = shouldRunIdleCadence({
      view: document.body.dataset.view,
      hidden: !!document.hidden,
      screensaverOn: haBlocks(),
      pinOpen: pinOpen(),
      npoOpen: npoOpen(),
      gloOpen: gloOpen(),
    });
    if (ok && !burstActive) startBurst({ fromIdle: true });
    armIdle();
  }, delay != null ? delay : nextIdleDelay({ lastAt, now: Date.now(), cooldownMs: COOLDOWN_MS }));
  if (desktopTimer && desktopTimer.unref) desktopTimer.unref();
}

function armIdle() {
  if (haBlocks() || (document.body.dataset.view && document.body.dataset.view !== 'home')) {
    clearTimeout(desktopTimer);
    desktopTimer = 0;
    desktopArmed = false;
    return;
  }
  desktopArmed = true;
  let delay = nextIdleDelay({ lastAt, now: Date.now(), cooldownMs: COOLDOWN_MS });
  if (document.hidden) delay = Math.max(delay, COOLDOWN_MS);
  if (burstActive) delay = Math.max(delay, SHOW_MS);
  scheduleIdle(delay);
}

function onScreenEntity() {
  const present = hasScreensaverEntity(store.entities);
  const on = present && screensaverOn(store.entities);
  if (on) {
    const genuineStart = lastScreen === false;
    if (genuineStart) {
      localWakeUntil = 0;
      lastScreen = true;
      cancelBurst();
      armIdle();
      return;
    }
    if ((localWakeUntil && Date.now() < localWakeUntil) || burstActive || (holdScreensaverCalm && Date.now() < holdScreensaverCalm)) {
      lastScreen = true;
      return;
    }
    localWakeUntil = 0;
    cancelBurst();
    lastScreen = true;
    armIdle();
    return;
  }
  if (lastScreen === true && !on) requestWalkUp({ fromScreen: true });
  lastScreen = present ? on : null;
  armIdle();
}

function onMotionEntity() {
  if (!hasMotionEntity(store.entities)) { lastMotion = null; return; }
  const on = motionOn(store.entities);
  if (lastMotion === false && on) requestWalkUp({ fromMotion: true });
  lastMotion = on;
}

function arm() {
  clearTimeout(timer);
  timer = 0;
}

function step() {
  timer = 0;
  startBurst();
}

function onView() {
  if (document.body.dataset.view === 'home') {
    if (haBlocks() && !burstActive) fadeToCalm();
    armIdle();
  } else {
    cancelBurst();
    document.body.classList.remove('avail-full', 'game-spot', 'idle-card');
    clearGameSpotHold();
    shown = '';
    fadeToken += 1;
    clearTimeout(timer);
    timer = 0;
    clearTimeout(desktopTimer);
    desktopTimer = 0;
    clearTimeout(visibleTimer);
    visibleTimer = 0;
  }
}

function onPointerCancel() {
  if (burstActive) cancelBurst();
}

function onVisibility() {
  if (document.hidden || document.visibilityState === 'hidden') {
    if (!hiddenAt) hiddenAt = Date.now();
    localWakeUntil = 0;
    if (burstActive) cancelBurst();
    return;
  }
  const wasHidden = hiddenAt > 0;
  hiddenAt = 0;
  markLocalWake();
  load();
  clearTimeout(visibleTimer);
  visibleTimer = setTimeout(() => {
    visibleTimer = 0;
    startBurst({ pending: true, fromScreen: wasHidden });
    armIdle();
  }, VISIBLE_RETRY_MS);
}

function onFocusWake() {
  if (document.hidden) return;
  if (!hiddenAt) return;
  markLocalWake();
  clearTimeout(visibleTimer);
  visibleTimer = setTimeout(() => {
    visibleTimer = 0;
    startBurst({ pending: true, fromScreen: true });
    armIdle();
  }, VISIBLE_RETRY_MS);
}

async function load() {
  try {
    const res = await fetch('/api/weather', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    if (!j || j.ok === false) return;
    payload = j;
    paintPanels();
  } catch { /* the calm idle screen still shows */ }
}

function scheduleFetch() {
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => { load(); scheduleFetch(); }, 15 * 60 * 1000);
}

export function syncForecast() {
  if (!started) return;
  paintPanels();
}

export function setForecastMs(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 1) return;
  msRotate = v;
  due = performance.now() + msRotate;
  if (started) arm();
}

export function setForecastCards(cards) {
  cardPref = Array.isArray(cards) ? cards : null;
  if (started) paintPanels();
}

export function reloadForecast() { if (started) load(); }

export function initForecast(rootEls) {
  if (started) return;
  started = true;
  els = rootEls;
  apply('');
  const onReady = () => { if (started) paintPanels(); };
  initAvail(els.avail, { onChange: onReady });
  initGames({ game1: els.game1, game2: els.game2 }, { onChange: onReady });
  document.addEventListener('sh:room', onView);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocusWake);
  window.addEventListener('pageshow', onFocusWake);
  document.addEventListener('pointerdown', onPointerCancel, { capture: true });
  if (document.hidden) hiddenAt = Date.now();
  hookFully();
  subscribe((type, id) => {
    if (type === 'snapshot') { onScreenEntity(); onMotionEntity(); }
    else if (type === 'entity' && id === SCREEN_ENTITY) onScreenEntity();
    else if (type === 'entity' && id === MOTION_ENTITY) onMotionEntity();
  });
  if (store.rev) { onScreenEntity(); onMotionEntity(); }
  load();
  scheduleFetch();
  window.__shForecast = {
    setMs: setForecastMs,
    show: (name) => apply(name, true),
    data: () => payload,
    tick: () => startBurst({ force: true }),
    walkUp: (opts) => requestWalkUp(opts || {}),
    calm: calmNow,
    shown: () => shown,
    ms: () => msRotate,
    showMs: () => SHOW_MS,
    cooldownMs: () => COOLDOWN_MS,
    pendingUntil: () => pendingWalkUp,
    fullyBound: () => fullyBound,
    hookFully,
    burstActive: () => burstActive,
    localWakeUntil: () => localWakeUntil,
    markLocalWake,
  };
}
