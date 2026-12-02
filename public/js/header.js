import { store } from './store.js';
import { WEATHER, CLIMATE_PILLS } from './layout.js';
import { WEATHER_LABEL, weatherSvg, weatherArt, isNightAt } from './wx.js';
import { findClimate, climateText } from './summary.js';

const DATE = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

const $ = (id) => document.getElementById(id);
const cache = {};
const put = (el, key, html) => { if (cache[key] !== html) { cache[key] = html; el.innerHTML = html; } };

export function paintClock() {
  const now = new Date();
  const date = $('clkDate');
  const d = DATE.format(now).toUpperCase();
  if (date && date.textContent !== d) date.textContent = d;
  const parts = TIME.formatToParts(now);
  const hm = parts.filter((p) => p.type !== 'dayPeriod' && !(p.type === 'literal' && /\s/.test(p.value))).map((p) => p.value).join('');
  const time = $('clkTime');
  if (time && time.textContent !== hm) time.textContent = hm;
}

function isNight() {
  const sun = store.entities['sun.sun'];
  if (sun) return sun.state === 'below_horizon';
  return isNightAt(new Date());
}

export function paintWeather() {
  const el = $('clkWx');
  const prefer = (store.settings && store.settings.weather && store.settings.weather.entity) || WEATHER;
  const w = store.entities[prefer] || store.entities[WEATHER] || Object.values(store.entities).find((e) => e && e.domain === 'weather');
  const pipe = $('clkPipe');
  if (!w || w.state === 'unavailable' || w.state === 'unknown') { el.hidden = true; if (pipe) pipe.hidden = true; return; }
  el.hidden = false;
  if (pipe) pipe.hidden = false;
  const ic = weatherArt(w.state, isNight());
  const t = w.attrs && w.attrs.temperature;
  const temp = t == null || Number.isNaN(Number(t)) ? '' : `<b>${Math.round(Number(t))}°</b>`;
  el.setAttribute('aria-label', [temp ? `${Math.round(Number(t))}°` : '', WEATHER_LABEL[w.state] || ''].filter(Boolean).join(' '));
  put(el, 'w', `${ic}${temp}`);
}

// The clock shows minutes, so it wakes once a minute, on the minute, and not at all while the page is hidden.
let clockTimer = 0;
function tickClock() {
  clearTimeout(clockTimer);
  paintClock();
  clockTimer = setTimeout(tickClock, 60000 - (Date.now() % 60000) + 25);
}


export function paintFloor() {
  const el = $('houseFloor');
  const pipe = $('housePipe');
  if (!el) return;
  const cfg = CLIMATE_PILLS[0];
  const id = cfg && findClimate(store.entities, cfg, []);
  const v = id && store.entities[id];
  const temp = v ? climateText(v) : '';
  if (!temp) {
    el.hidden = true;
    if (pipe) pipe.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  if (pipe) pipe.hidden = false;
  const label = `${cfg.name} ${temp}`;
  if (el.textContent !== label) el.textContent = label;
}

export function initHeader() {
  tickClock();
  paintFloor();
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(clockTimer); clockTimer = 0; } else tickClock(); });
}
