// On Home, weather and sports cards stay off the calm idle photo until a walk-up (screensaver
// off / Fully motion) or a calm desktop cadence. A shown card holds SHOW_MS, then settles back.
import { sheetOpen } from './sheet.js';
import { esc } from './util.js';
import { weatherSvg, deg } from './wx.js';
import { initAvail, availReady } from './avail.js';
import { initGames, gameReady } from './games.js';
import { store, subscribe } from './store.js';
import {
  SCREEN_ENTITY, SHOW_MS, COOLDOWN_MS, DESKTOP_FIRST_MS,
  screensaverOn, hasScreensaverEntity, weatherAlert, scoreSig, pickWalkUpCard, canShowCard,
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
let desktopArmed = false;
let desktopTimer = 0;
let hookedFully = false;

function cardPrefMap() {
  const out = {};
  if (Array.isArray(cardPref)) {
    for (const c of cardPref) {
      if (c && c.id) out[c.id] = c.on !== false;
    }
  }
  return out;
}

function calmNow() {
  clearTimeout(hideTimer);
  hideTimer = 0;
  apply('');
}

function tryWalkUp(opts = {}) {
  if (!els || !started) return;
  if (document.body.dataset.view && document.body.dataset.view !== 'home') return;
  if (screensaverOn(store.entities)) { calmNow(); return; }
  if (document.hidden || pinOpen() || npoOpen() || gloOpen()) return;
  const cards = cardPrefMap();
  const card = pickWalkUpCard({ gameReady, cards, games: null, panels });
  const now = Date.now();
  const alert = weatherAlert(payload, store.entities);
  const games = window.__shGames && typeof window.__shGames.data === 'function' ? window.__shGames.data() : null;
  const sig = scoreSig(games);
  const scoreChanged = !!sig && sig !== lastScoreSig && /:in:/.test(sig);
  if (sig) lastScoreSig = sig;
  if (!canShowCard({
    card, lastCard: lastCardKey, lastAt: lastAt, now,
    cooldownMs: COOLDOWN_MS, scoreChanged, alertChanged: alert && !lastAlert, force: !!opts.force,
  })) return;
  lastAlert = alert;
  if (!card) return;
  lastCardKey = card;
  lastAt = now;
  apply(card);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => calmNow(), SHOW_MS);
  if (!hasScreensaverEntity(store.entities)) scheduleDesktop(COOLDOWN_MS);
}

function hookFully() {
  if (hookedFully) return;
  hookedFully = true;
  try {
    const wake = () => { try { if (!screensaverOn(store.entities)) tryWalkUp(); } catch { /* ignore */ } };
    const stop = () => { try { tryWalkUp(); } catch { /* ignore */ } };
    window.onMotion = wake;
    window.onScreensaverStop = stop;
    const f = window.fully;
    if (f && typeof f.bind === 'function') {
      try { f.bind('onMotion', wake); } catch { /* older Fully */ }
      try { f.bind('onScreensaverStop', stop); } catch { /* older Fully */ }
    }
  } catch { /* desktop browsers have no Fully */ }
}

function scheduleDesktop(delay) {
  clearTimeout(desktopTimer);
  desktopTimer = 0;
  if (hasScreensaverEntity(store.entities)) return;
  desktopTimer = setTimeout(() => {
    desktopTimer = 0;
    tryWalkUp();
    scheduleDesktop(COOLDOWN_MS);
  }, delay != null ? delay : COOLDOWN_MS);
  if (desktopTimer && desktopTimer.unref) desktopTimer.unref();
}

function maybeArmDesktop() {
  if (hasScreensaverEntity(store.entities)) return;
  if (desktopArmed) return;
  desktopArmed = true;
  scheduleDesktop(DESKTOP_FIRST_MS);
}

function onScreenEntity() {
  const present = hasScreensaverEntity(store.entities);
  const on = present && screensaverOn(store.entities);
  if (on) calmNow();
  else if (lastScreen === true && !on) tryWalkUp();
  lastScreen = present ? on : null;
  if (!present) maybeArmDesktop();
}

function arm() {
  clearTimeout(timer);
  timer = 0;
}

function step() {
  timer = 0;
  tryWalkUp();
}

function onView() {
  if (document.body.dataset.view === 'home') {
    if (screensaverOn(store.entities)) calmNow();
    else if (!hasScreensaverEntity(store.entities)) {
      desktopArmed = true;
      scheduleDesktop(lastAt ? Math.max(DESKTOP_FIRST_MS, (lastAt + COOLDOWN_MS) - Date.now()) : DESKTOP_FIRST_MS);
    }
  } else {
    document.body.classList.remove('avail-full', 'game-spot', 'idle-card');
    clearGameSpotHold();
    shown = '';
    fadeToken += 1;
    clearTimeout(hideTimer);
    hideTimer = 0;
    clearTimeout(timer);
    timer = 0;
    clearTimeout(desktopTimer);
    desktopTimer = 0;
  }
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
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') load();
  });
  hookFully();
  subscribe((type, id) => {
    if (type === 'snapshot') onScreenEntity();
    else if (type === 'entity' && id === SCREEN_ENTITY) onScreenEntity();
  });
  if (store.rev) onScreenEntity();
  load();
  scheduleFetch();
  window.__shForecast = {
    setMs: setForecastMs,
    show: (name) => apply(name, true),
    data: () => payload,
    tick: () => tryWalkUp({ force: true }),
    walkUp: (opts) => tryWalkUp(opts || {}),
    calm: calmNow,
    shown: () => shown,
    ms: () => msRotate,
    showMs: () => SHOW_MS,
    cooldownMs: () => COOLDOWN_MS,
  };
}
