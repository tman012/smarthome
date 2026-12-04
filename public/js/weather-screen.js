// Weather (v2.9.167; v2.9.169 frosted-glass layout over a sky photo): the More hub's Weather page. Current conditions come from the live Home Assistant weather entity,
// the hourly and 7-day forecasts from this server's cached /api/weather (one HA call per ~20 minutes, never on a timer).
import { esc } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { store, subscribe } from './store.js';
import { WEATHER, CLIMATE_PILLS } from './layout.js';
import { weatherArt } from './wx.js';
import { findClimate } from './summary.js';
import { buildWeather, clock12 } from './weather-model.js';

const PIN = '<svg class="wx-pin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5a6.8 6.8 0 0 0-6.8 6.8c0 5 6.8 12.2 6.8 12.2s6.8-7.2 6.8-12.2A6.8 6.8 0 0 0 12 2.5zm0 9.3a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>';
const REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/></svg>';
const MIN_REFRESH_MS = 2 * 60 * 1000;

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
  const hl = m.range ? `<div class="wx-hl" data-wx-hl><span>H <b>${m.range.hi}°</b></span><span>L <b>${m.range.lo}°</b></span></div>` : '';
  // A quiet line of the most useful details sits under H / L; whatever the feed lacks is simply left out.
  const keep = m.details.filter((d) => d.key === 'feels' || d.key === 'wind' || d.key === 'humidity');
  const sub = keep.length ? `<div class="wx-sub" data-wx-sub>${keep.map((d) => `<span data-wx-detail="${esc(d.key)}">${esc(d.text)}</span>`).join('')}</div>` : '';
  return `<div class="wx-hero" data-wx-hero>
    <div class="wx-hero-row">
      <div class="wx-hero-art" data-wx-hero-art>${weatherArt(m.condition, m.night)}</div>
      <div class="wx-hero-tx">
        ${m.temp != null ? `<div class="wx-temp" data-wx-temp>${m.temp}<span class="deg">°</span></div>` : ''}
        ${m.label ? `<div class="wx-cond">${esc(m.label)}</div>` : ''}${hl}
      </div>
    </div>${sub}
  </div>`;
}

const weekHtml = (m) => (m.days.length
  ? `<div class="wx-week wx-glass" data-wx-days aria-label="Daily forecast">${m.days.map((d) => `<div class="wx-day${d.today ? ' today' : ''}" data-wx-day>
      <span class="wx-dn">${esc(d.label)}</span><span class="wx-di">${weatherArt(d.condition, false)}</span><b class="wx-dh">${d.hi}°</b><span class="wx-dl">${d.lo}°</span></div>`).join('')}</div>`
  : '');

const hoursHtml = (m) => (m.slots.length
  ? `<div class="wx-hours wx-glass" data-wx-strip aria-label="Hourly forecast" style="--n:${m.slots.length}">${m.slots.map((h) => `<div class="wx-hr${h.label === 'Now' ? ' now' : ''}" data-wx-hour>
      <span class="when">${esc(h.label)}</span>${weatherArt(h.condition, h.night)}<b>${h.temp != null ? `${h.temp}°` : '&nbsp;'}</b></div>`).join('')}</div>`
  : '');

function pageHtml() {
  return `<div class="wx-sky" data-wx-sky data-sky="night" data-bleed="/img/weather/sky-night.jpg" aria-hidden="true"></div>${backRow('Weather')}
    <div class="wx-loc" data-wx-loc hidden>${PIN}<span data-wx-loc-t></span></div>
    <div class="wx-upd" data-wx-upd hidden><span data-wx-upd-t></span><button type="button" class="wx-refresh" data-wx-refresh aria-label="Refresh weather">${REFRESH}</button></div>
    <div class="wx-page" data-wx-page></div>`;
}

export function paint(host, m) {
  host.innerHTML = `${heroHtml(m)}${m.ok ? weekHtml(m) : ''}${m.ok ? hoursHtml(m) : ''}`;
  host.classList.toggle('no-hourly', !m.ok || !m.slots.length);
  host.classList.toggle('no-week', !m.ok || !m.days.length);
  host.dataset.night = m.night ? '1' : '0';
  const sheet = host.closest('.sheet');
  const sky = sheet && sheet.querySelector('[data-wx-sky]');
  if (sky) { sky.dataset.sky = m.sky || 'night'; sky.dataset.bleed = `/img/weather/sky-${sky.dataset.sky}.jpg`; }
}

export function openWeather() {
  let forecast = null;
  let alive = true;
  let unsub = () => {};
  let busy = false;
  let fetchedAt = 0;
  const sheet = openSheet({
    cls: 'hub weather', label: 'Weather', html: pageHtml(), page: true,
    onClose: () => { alive = false; unsub(); },
  });
  const q = (sel) => sheet.el.querySelector(sel);
  const host = q('[data-wx-page]');
  const locEl = q('[data-wx-loc]');
  const updEl = q('[data-wx-upd]');
  const btn = q('[data-wx-refresh]');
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
  // The server answers from its cache and asks Home Assistant only when that is stale (about every 20 minutes). The refresh
  // button asks for a new read only when the cache is at least two minutes old, so tapping it never spams Home Assistant.
  const load = (refresh) => {
    if (busy) return Promise.resolve();
    busy = true;
    btn.classList.add('spin');
    const spinUntil = Date.now() + 700;
    return fetch(`/api/weather?${refresh ? 'refresh' : 'fresh'}=1`, { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || typeof j !== 'object' || !alive) return;
        forecast = j; fetchedAt = Date.now(); render();
        const place = typeof j.location === 'string' ? j.location.trim() : '';
        if (place) { q('[data-wx-loc-t]').textContent = place; locEl.hidden = false; }
        const at = Number(j.updated) > 0 ? Number(j.updated) : Date.now();
        q('[data-wx-upd-t]').textContent = `Updated ${clock12(at)}`;
        updEl.hidden = false;
      })
      .catch(() => {})
      .then(() => new Promise((res) => setTimeout(res, Math.max(0, spinUntil - Date.now()))))
      .then(() => { busy = false; if (alive) btn.classList.remove('spin'); });
  };
  btn.addEventListener('click', () => {
    if (Date.now() - fetchedAt < MIN_REFRESH_MS) { btn.classList.add('spin'); setTimeout(() => btn.classList.remove('spin'), 700); return; }
    load(true);
  });
  load(false);
  return sheet;
}
