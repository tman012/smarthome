// Weather (v2.9.167): the More hub's Weather page. Current conditions come from the live Home Assistant weather entity,
// the hourly and 7-day forecasts from this server's cached /api/weather (one HA call per ~20 minutes, never on a timer).
import { esc } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { store, subscribe } from './store.js';
import { WEATHER, CLIMATE_PILLS } from './layout.js';
import { weatherSvg } from './wx.js';
import { findClimate } from './summary.js';
import { buildWeather } from './weather-model.js';

const TILE_ICON = {
  wind: '<path d="M3 9h10a3 3 0 1 0-3-3M3 15h14a3 3 0 1 1-3 3M3 12h7"/>',
  humidity: '<path d="M12 3.5s6 6.2 6 10.5a6 6 0 0 1-12 0C6 9.7 12 3.5 12 3.5z"/>',
  rain: '<path d="M7 16.5a4 4 0 0 1-.500-7.9A5.5 5.5 0 0 1 17 8.5a3.8 3.8 0 0 1 .500 7.5"/><path d="M9 19l-1 2M13 19l-1 2M17 19l-1 2"/>',
  uv: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>',
  pressure: '<path d="M4.5 15.5a8 8 0 1 1 15 0"/><path d="M12 14l3.5-4.5"/>',
  dew: '<path d="M12 3.5s5 5.2 5 9a5 5 0 0 1-10 0c0-3.8 5-9 5-9z"/><path d="M9.8 13.5a2.3 2.3 0 0 0 2 2"/>',
  sunrise: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 6v4.5M9.5 8.5 12 6l2.5 2.5"/>',
  sunset: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 10.5V6M9.5 8 12 10.5 14.5 8"/>',
  visibility: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  clouds: '<path d="M7 18a4.5 4.5 0 0 1-.500-9A6 6 0 0 1 18 9.5 4.3 4.3 0 0 1 17.5 18z"/>',
  indoor: '<path d="M4 11 12 4.5 20 11v9H4z"/><path d="M10 20v-5.5h4V20"/>',
};
const ic = (k) => `<svg class="wx-ti" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TILE_ICON[k] || ''}</svg>`;

function pickEntity() {
  const prefer = (store.settings && store.settings.weather && store.settings.weather.entity) || WEATHER;
  return store.entities[prefer] || store.entities[WEATHER] || Object.values(store.entities).find((e) => e && e.domain === 'weather') || null;
}

function indoorEntity() {
  const cfg = CLIMATE_PILLS && CLIMATE_PILLS[0];
  const id = cfg && findClimate(store.entities, cfg, []);
  return id ? store.entities[id] : null;
}

export function snapshot(forecast, now = Date.now()) {
  return buildWeather({ entity: pickEntity(), sun: store.entities['sun.sun'] || null, climate: indoorEntity(), forecast, now });
}

const tempText = (v) => (v == null ? '' : `${v}°`);

function nowHtml(m) {
  if (!m.ok) return '<div class="wx-now wx-glass wx-empty"><b>Weather unavailable</b></div>';
  const meta = [];
  if (m.range) meta.push(`<span>H ${m.range.hi}°</span><span>L ${m.range.lo}°</span>`);
  if (m.feels != null) meta.push(`<span>Feels like ${m.feels}°</span>`);
  return `<div class="wx-now wx-glass">
    <div class="wx-now-ic">${weatherSvg(m.condition, m.night)}</div>
    <div class="wx-now-tx">
      ${m.temp != null ? `<div class="wx-temp">${m.temp}<sup>°</sup></div>` : ''}
      ${m.label ? `<div class="wx-cond">${esc(m.label)}</div>` : ''}
      ${meta.length ? `<div class="wx-meta">${meta.join('')}</div>` : ''}
    </div>
  </div>`;
}

const tilesHtml = (m) => (m.tiles.length
  ? `<div class="wx-tiles" data-wx-tiles>${m.tiles.map((t) => `<div class="wx-tile wx-glass" data-wx-tile="${esc(t.key)}">
      <span class="wx-tl">${ic(t.key)}${esc(t.label)}</span><span class="wx-tv"><b>${esc(t.value)}</b>${t.sub ? `<small>${esc(t.sub)}</small>` : ''}</span></div>`).join('')}</div>`
  : '');

function hourlyHtml(m) {
  if (!m.hourly.length) return '';
  return `<section class="wx-hourly wx-glass" aria-label="Hourly forecast"><div class="wx-sec">Hourly</div><div class="wx-strip" data-wx-strip>${m.hourly.map((h) => `<div class="wx-hr${h.label === 'Now' ? ' now' : ''}" data-wx-hour>
      <span class="wx-hr-t">${esc(h.label)}</span><span class="wx-hr-i">${weatherSvg(h.condition, h.night)}</span><b>${h.temp != null ? `${h.temp}°` : '&nbsp;'}</b><small>${h.wet ? esc(h.wet) : '&nbsp;'}</small></div>`).join('')}</div></section>`;
}

function weekHtml(m) {
  if (!m.week.length) return '';
  const lo = m.scaleMin; const span = Math.max(1, m.scaleMax - m.scaleMin);
  const pct = (v) => Math.max(0, Math.min(100, ((v - lo) / span) * 100));
  return `<section class="wx-week wx-glass" aria-label="7-day forecast"><div class="wx-sec">${m.week.length}-Day Forecast</div><div class="wx-days" data-wx-days>${m.week.map((d) => {
    const l = pct(d.lo); const r = pct(d.hi);
    const cur = d.today && m.temp != null ? pct(Math.max(d.lo, Math.min(d.hi, m.temp))) : null;
    return `<div class="wx-day${d.today ? ' today' : ''}" data-wx-day>
      <span class="wx-dn">${esc(d.label)}</span><span class="wx-di">${weatherSvg(d.condition, false)}</span><span class="wx-dw">${d.wet ? esc(d.wet) : ''}</span>
      <span class="wx-dl">${d.lo}°</span>
      <span class="wx-bar"><i style="left:${l.toFixed(1)}%;width:${Math.max(6, r - l).toFixed(1)}%"></i>${cur != null ? `<u style="left:${cur.toFixed(1)}%"></u>` : ''}</span>
      <span class="wx-dh">${d.hi}°</span></div>`;
  }).join('')}</div></section>`;
}

function pageHtml() {
  return `${backRow('Weather')}<div class="wx-page" data-wx-page></div>`;
}

export function paint(host, m) {
  host.innerHTML = `<div class="wx-left">${nowHtml(m)}${tilesHtml(m)}</div>${weekHtml(m)}${hourlyHtml(m)}`;
  host.classList.toggle('no-week', !m.week.length);
  host.classList.toggle('no-hourly', !m.hourly.length);
  host.dataset.night = m.night ? '1' : '0';
}

export function openWeather() {
  let forecast = null;
  let alive = true;
  let unsub = () => {};
  const sheet = openSheet({
    cls: 'hub weather', label: 'Weather', html: pageHtml(), page: true,
    onClose: () => { alive = false; unsub(); },
  });
  const host = sheet.el.querySelector('[data-wx-page]');
  bindBack(sheet);
  const render = () => { if (alive) paint(host, snapshot(forecast)); };
  render();
  let raf = 0;
  unsub = subscribe((type, id) => {
    if (type !== 'entity') return;
    if (id && !(id.startsWith('weather.') || id.startsWith('climate.') || id === 'sun.sun')) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(render);
  });
  // The server answers from its cache and asks Home Assistant only when that is stale (about every 20 minutes).
  fetch('/api/weather?fresh=1', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && typeof j === 'object') { forecast = j; render(); } })
    .catch(() => {});
  return sheet;
}
