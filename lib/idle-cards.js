'use strict';
// Walk-up idle card cadence. Pure helpers so tests can cover screensaver
// gating, sports-vs-weather preference, and per-card cooldowns without a browser.
const SCREEN_ENTITY = 'switch.fire_tablet_screensaver';
const MOTION_ENTITY = 'binary_sensor.fire_tablet_motion';
const SHOW_MS = 25 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;
const DESKTOP_FIRST_MS = 8 * 1000;
const PENDING_MS = 15 * 1000;
const LOCAL_WAKE_MS = 20 * 1000;
const HIDDEN_FALLBACK_MS = 30 * 1000;
const VISIBLE_RETRY_MS = 150;
const FULLY_RETRY_MS = 1000;
const FULLY_RETRY_MAX = 20;
const SEVERE = new Set(['lightning', 'lightning-rainy', 'exceptional', 'hail', 'pouring']);

function screensaverOn(entities) {
  const v = entities && entities[SCREEN_ENTITY];
  return !!(v && String(v.state).toLowerCase() === 'on');
}

function hasScreensaverEntity(entities) {
  return !!(entities && Object.prototype.hasOwnProperty.call(entities, SCREEN_ENTITY));
}

// Fully can dismiss its screensaver (and fire visibilitychange / onMotion)
// several seconds before the HA integration polls switch.fire_tablet_screensaver
// off. A local wake window lets walk-up treat the tablet as awake anyway.
// A hidden WebView, or a later HA off→on, still blocks / clears the wake.
function screensaverBlocking({ hidden, haOn, localWakeUntil, now } = {}) {
  if (hidden) return true;
  const t = now != null ? now : Date.now();
  if (localWakeUntil && t < localWakeUntil) return false;
  return !!haOn;
}

function motionOn(entities) {
  const v = entities && entities[MOTION_ENTITY];
  if (!v) return false;
  const s = String(v.state).toLowerCase();
  return s === 'on' || s === 'detected';
}

function hasMotionEntity(entities) {
  return !!(entities && Object.prototype.hasOwnProperty.call(entities, MOTION_ENTITY));
}

function isOffToOn(prev, next) {
  const a = String(prev == null ? '' : prev).toLowerCase();
  const b = String(next == null ? '' : next).toLowerCase();
  const off = a === 'off' || a === 'unavailable' || a === 'unknown' || a === '';
  const on = b === 'on' || b === 'detected';
  return off && on;
}

// Queue a walk-up when the WebView is still hidden, or when Fully already
// woke the tablet but HA still reports the screensaver as on.
function shouldQueueWalkUp({ hidden, screensaverOn: saverOn, fromTrigger } = {}) {
  if (hidden) return true;
  if (saverOn && fromTrigger) return true;
  return false;
}

function shouldRetryOnVisible({ pendingUntil, now, hiddenFor, fallbackMs } = {}) {
  const t = now != null ? now : Date.now();
  if (pendingUntil && t < pendingUntil) return true;
  const need = fallbackMs != null ? fallbackMs : HIDDEN_FALLBACK_MS;
  if (hiddenFor != null && hiddenFor >= need) return true;
  return false;
}

function weatherAlert(payload, entities) {
  if (payload && Array.isArray(payload.alerts) && payload.alerts.length) return true;
  if (payload && payload.alert) return true;
  const cond = String((payload && payload.condition) || (entities && entities['weather.forecast_home'] && entities['weather.forecast_home'].state) || '').toLowerCase();
  if (SEVERE.has(cond)) return true;
  const hours = (payload && payload.hourly) || [];
  for (const h of hours.slice(0, 3)) {
    if (SEVERE.has(String(h.condition || '').toLowerCase())) return true;
  }
  return false;
}

function scoreSig(games) {
  if (!games) return '';
  const parts = [];
  for (const id of ['game1', 'game2']) {
    const g = games[id];
    if (!g) continue;
    const us = g.us && g.us.score != null ? g.us.score : '';
    const opp = g.opp && g.opp.score != null ? g.opp.score : '';
    parts.push(`${id}:${g.state || ''}:${us}:${opp}`);
  }
  return parts.join('|');
}

function walkUpEligible({ gameReady, cards, panels } = {}) {
  const on = (id) => !cards || cards[id] !== false;
  const have = (id) => !panels || panels.includes(id);
  const ready = typeof gameReady === 'function' ? gameReady : () => false;
  const out = [];
  for (const id of ['game1', 'game2', 'hourly', 'daily']) {
    if (!on(id) || !have(id)) continue;
    if ((id === 'game1' || id === 'game2') && !ready(id)) continue;
    out.push(id);
  }
  return out;
}

function pickWalkUpCard({ gameReady, cards, games, panels, lastCard, rotate } = {}) {
  const eligible = walkUpEligible({ gameReady, cards, panels });
  if (!eligible.length) return '';
  if (!rotate || !lastCard) return eligible[0];
  const i = eligible.indexOf(lastCard);
  return eligible[(i < 0 ? 0 : i + 1) % eligible.length];
}

// Periodic idle cadence runs on the Fire tablet too (even when the screensaver
// entity exists), but not while the screensaver is on, the WebView is hidden,
// or a blocking overlay is open.
function shouldRunIdleCadence({ view, hidden, screensaverOn: saverOn, pinOpen, npoOpen, gloOpen } = {}) {
  if (view && view !== 'home') return false;
  if (hidden || saverOn || pinOpen || npoOpen || gloOpen) return false;
  return true;
}

function nextIdleDelay({ lastAt, now, cooldownMs } = {}) {
  const wait = cooldownMs != null ? cooldownMs : COOLDOWN_MS;
  const t = now != null ? now : Date.now();
  if (!lastAt) return wait;
  return Math.max(50, (lastAt + wait) - t);
}

function canShowCard({ card, lastCard, lastAt, now, cooldownMs, scoreChanged, alertChanged, force } = {}) {
  if (force) return !!card;
  if (!card) return false;
  const wait = cooldownMs != null ? cooldownMs : COOLDOWN_MS;
  if (!lastAt || !lastCard) return true;
  if (now - lastAt >= wait) return true;
  if (scoreChanged || alertChanged) return true;
  return false;
}

// lastAt is when the last group burst *ended* (or was cancelled).
function canStartBurst({ list, lastAt, now, cooldownMs, scoreChanged, alertChanged, force, burstActive } = {}) {
  if (burstActive) return false;
  const cards = Array.isArray(list) ? list.filter(Boolean) : [];
  if (force) return cards.length > 0;
  if (!cards.length) return false;
  const wait = cooldownMs != null ? cooldownMs : COOLDOWN_MS;
  const t = now != null ? now : Date.now();
  if (!lastAt) return true;
  if (t - lastAt >= wait) return true;
  if (scoreChanged || alertChanged) return true;
  return false;
}

module.exports = {
  SCREEN_ENTITY, MOTION_ENTITY, SHOW_MS, COOLDOWN_MS, DESKTOP_FIRST_MS,
  PENDING_MS, LOCAL_WAKE_MS, HIDDEN_FALLBACK_MS, VISIBLE_RETRY_MS, FULLY_RETRY_MS, FULLY_RETRY_MAX,
  screensaverOn, hasScreensaverEntity, screensaverBlocking, motionOn, hasMotionEntity, isOffToOn,
  shouldQueueWalkUp, shouldRetryOnVisible, shouldRunIdleCadence, nextIdleDelay,
  weatherAlert, scoreSig, walkUpEligible, pickWalkUpCard, canShowCard, canStartBurst,
};
