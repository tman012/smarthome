'use strict';
// Walk-up idle card cadence. Pure helpers so tests can cover screensaver
// gating, sports-vs-weather preference, and per-card cooldowns without a browser.
const SCREEN_ENTITY = 'switch.fire_tablet_screensaver';
const SHOW_MS = 25 * 1000;
const COOLDOWN_MS = 45 * 60 * 1000;
const DESKTOP_FIRST_MS = 8 * 1000;
const SEVERE = new Set(['lightning', 'lightning-rainy', 'exceptional', 'hail', 'pouring']);

function screensaverOn(entities) {
  const v = entities && entities[SCREEN_ENTITY];
  return !!(v && String(v.state).toLowerCase() === 'on');
}

function hasScreensaverEntity(entities) {
  return !!(entities && Object.prototype.hasOwnProperty.call(entities, SCREEN_ENTITY));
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

function pickWalkUpCard({ gameReady, cards, games, panels } = {}) {
  const on = (id) => !cards || cards[id] !== false;
  const have = (id) => !panels || panels.includes(id);
  const ready = typeof gameReady === 'function' ? gameReady : () => false;
  if (on('game1') && have('game1') && ready('game1')) return 'game1';
  if (on('game2') && have('game2') && ready('game2')) return 'game2';
  if (on('hourly') && have('hourly')) return 'hourly';
  if (on('daily') && have('daily')) return 'daily';
  return '';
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

module.exports = {
  SCREEN_ENTITY, SHOW_MS, COOLDOWN_MS, DESKTOP_FIRST_MS,
  screensaverOn, hasScreensaverEntity, weatherAlert, scoreSig, pickWalkUpCard, canShowCard,
};
