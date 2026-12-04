// Weather (v2.9.167, open layout v2.9.168): the More hub's Weather page. Current conditions come from the live Home Assistant weather entity,
// the hourly and 7-day forecasts from this server's cached /api/weather (one HA call per ~20 minutes, never on a timer).
import { esc } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { store, subscribe } from './store.js';
import { WEATHER, CLIMATE_PILLS } from './layout.js';
import { weatherArt } from './wx.js';
import { findClimate } from './summary.js';
import { buildWeather } from './weather-model.js';

const DETAIL_ICON = {
  feels: '<path d="M12 3.5s5 5.2 5 9a5 5 0 0 1-10 0c0-3.8 5-9 5-9z"/>',
  wind: '<path d="M3 9h10a3 3 0 1 0-3-3M3 15h14a3 3 0 1 1-3 3M3 12h7"/>',
  humidity: '<path d="M12 3.5s6 6.2 6 10.5a6 6 0 0 1-12 0C6 9.7 12 3.5 12 3.5z"/>',
  sunrise: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 6v4.5M9.5 8.5 12 6l2.5 2.5"/>',
  sunset: '<path d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 10.5V6M9.5 8 12 10.5 14.5 8"/>',
  indoor: '<path d="M4 11 12 4.5 20 11v9H4z"/><path d="M10 20v-5.5h4V20"/>',
};
const ic = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DETAIL_ICON[k] || ''}</svg>`;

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

function heroHtml(m) {
  if (!m.ok) return '<div class="wx-hero wx-empty"><b>Weather unavailable</b></div>';
  const hl = m.range ? `<div class="wx-hl" data-wx-hl><span>H<b>${m.range.hi}°</b></span><span>L<b>${m.range.lo}°</b></span></div>` : '';
  return `<div class="wx-hero" data-wx-hero>
    <div class="wx-eyebrow">${esc(m.eyebrow)}</div>
    ${m.temp != null ? `<div class="wx-temp" data-wx-temp>${m.temp}<span class="deg">°</span></div>` : ''}
    ${m.label ? `<div class="wx-cond">${esc(m.label)}</div>` : ''}${hl}
  </div>`;
}

const weekHtml = (m) => (m.days.length
  ? `<div class="wx-week" data-wx-days aria-label="Daily forecast">${m.days.map((d) => `<div class="wx-day${d.today ? ' today' : ''}" data-wx-day>
      <span class="wx-dn">${esc(d.label)}</span><span class="wx-di">${weatherArt(d.condition, false)}</span><b class="wx-dh">${d.hi}°</b><span class="wx-dl">${d.lo}°</span></div>`).join('')}</div>`
  : '<div class="wx-week wx-none"></div>');

const detailsHtml = (m) => (m.details.length
  ? `<div class="wx-meta" data-wx-details>${m.details.map((d) => `<i data-wx-detail="${esc(d.key)}">${ic(d.key)}${esc(d.text)}</i>`).join('')}</div>`
  : '');

const hoursHtml = (m) => (m.slots.length
  ? `<div class="wx-hours" data-wx-strip aria-label="Hourly forecast">${m.slots.map((h) => `<div class="wx-hr${h.label === 'Now' ? ' now' : ''}" data-wx-hour>
      <span class="when">${esc(h.label)}</span>${weatherArt(h.condition, h.night)}<b>${h.temp != null ? `${h.temp}°` : '&nbsp;'}</b></div>`).join('')}</div>`
  : '');

function pageHtml() {
  return `${backRow('Weather')}<div class="wx-loc" data-wx-loc hidden></div><div class="wx-page" data-wx-page></div>`;
}

export function paint(host, m) {
  host.innerHTML = `${heroHtml(m)}${m.ok ? weekHtml(m) : ''}${m.ok ? detailsHtml(m) : ''}${m.ok ? hoursHtml(m) : ''}`;
  host.classList.toggle('no-hourly', !m.slots.length);
  host.classList.toggle('no-details', !m.details.length);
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
  const locEl = sheet.el.querySelector('[data-wx-loc]');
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
    .then((j) => {
      if (!j || typeof j !== 'object' || !alive) return;
      forecast = j; render();
      const place = typeof j.location === 'string' ? j.location.trim() : '';
      if (locEl && place) { locEl.textContent = place; locEl.hidden = false; }
    })
    .catch(() => {});
  return sheet;
}
