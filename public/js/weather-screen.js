// Weather (v2.9.267 minimal morning-brief layout over the live condition sky): current conditions come from Home Assistant's
// live weather entity, the hourly and weekly forecasts from /api/weather (cached ~20 minutes on the server, never polled).
import { esc } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { store, subscribe } from './store.js';
import { WEATHER, CLIMATE_PILLS } from './layout.js';
import { weatherArt } from './wx.js';
import { findClimate } from './summary.js';
import { buildWeather } from './weather-model.js';
import { applySky, skyKey } from './sky.js';
import { loadWeatherBackgrounds } from './weather-backgrounds.js';

const PIN = '<svg class="wx-pin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5a6.8 6.8 0 0 0-6.8 6.8c0 5 6.8 12.2 6.8 12.2s6.8-7.2 6.8-12.2A6.8 6.8 0 0 0 12 2.5zm0 9.3a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>';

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
  const meta = [];
  if (m.range) meta.push(`<span class="wx-hl" data-wx-hl><span>H <b>${m.range.hi}°</b></span><span>L <b>${m.range.lo}°</b></span></span>`);
  if (m.feels != null) meta.push(`<span class="wx-feels">Feels like ${m.feels}°</span>`);
  const brief = m.briefing && m.briefing.text
    ? `<div class="wx-brief" data-wx-brief data-tone="${esc(m.briefing.tone || 'calm')}"><i class="wx-dot" aria-hidden="true"></i><span>${esc(m.briefing.text)}</span></div>`
    : '';
  return `<div class="wx-hero" data-wx-hero>
    <div class="wx-hero-top">
      ${m.temp != null ? `<div class="wx-temp" data-wx-temp>${m.temp}<span class="deg">°</span></div>` : ''}
      <div class="wx-hero-art" data-wx-hero-art>${weatherArt(m.condition, m.night)}</div>
    </div>
    <div class="wx-hero-tx">
      ${m.label ? `<div class="wx-cond">${esc(m.label)}</div>` : ''}
      ${meta.length ? `<div class="wx-sub2">${meta.join('<i class="wx-sep" aria-hidden="true"></i>')}</div>` : ''}
      ${brief}
    </div>
  </div>`;
}

function metricsHtml(m) {
  const items = (m.metrics || []).slice(0, 4);
  if (!items.length) return '';
  return `<div class="wx-metrics" data-wx-metrics style="--m:${items.length}">${items.map((t) => `<div class="wx-metric" data-wx-metric="${esc(t.key)}">
      <span class="wx-ml">${esc(t.label)}</span>
      <b class="wx-mv">${esc(t.value)}${t.sub ? `<small>${esc(t.sub)}</small>` : ''}</b>
    </div>`).join('')}</div>`;
}

// Smooth cubic temperature trend line aligned to the center of each hourly column.
function curveSvg(hrs) {
  const temps = hrs.map((h) => h.temp);
  if (temps.length < 3 || temps.some((t) => t == null)) return '';
  const W = 540;
  const H = 36;
  const padY = 7;
  const min = Math.min(...temps);
  const max = Math.max(...temps);
  const span = Math.max(2, max - min);
  const pts = temps.map((t, i) => ({
    x: +(((i + 0.5) / temps.length) * W).toFixed(1),
    y: +(H - padY - ((t - min) / span) * (H - padY * 2)).toFixed(1),
  }));
  let line = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = +(p1.x + (p2.x - p0.x) / 6).toFixed(1);
    const c1y = +(p1.y + (p2.y - p0.y) / 6).toFixed(1);
    const c2x = +(p2.x - (p3.x - p1.x) / 6).toFixed(1);
    const c2y = +(p2.y - (p3.y - p1.y) / 6).toFixed(1);
    line += ` C${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  const area = `${line} L${pts[pts.length - 1].x},${H} L${pts[0].x},${H} Z`;
  const dots = pts.map((p, i) => (i === 0
    ? `<circle cx="${p.x}" cy="${p.y}" r="4" fill="#fff"/><circle cx="${p.x}" cy="${p.y}" r="7.5" fill="rgba(255,255,255,0.22)"/>`
    : `<circle cx="${p.x}" cy="${p.y}" r="2.6" fill="rgba(255,255,255,0.85)"/>`)).join('');
  return `<svg class="wx-curve" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <defs><linearGradient id="wxCurveFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(255,255,255,0.18)"/>
      <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
    </linearGradient></defs>
    <path d="${area}" fill="url(#wxCurveFill)"/>
    <path d="${line}" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width="2" stroke-linecap="round"/>
    ${dots}
  </svg>`;
}

function hoursHtml(m) {
  const hrs = m.timeline || [];
  if (!hrs.length) return '';
  const wet = hrs.some((h) => h.wet);
  return `<div class="wx-hours wx-glass" data-wx-strip aria-label="Hourly forecast">
    <div class="wx-sec-h">Hourly</div>
    <div class="wx-hr-grid" style="--n:${hrs.length}">${hrs.map((h) => `<div class="wx-hr${h.label === 'Now' ? ' now' : ''}" data-wx-hour>
      <span class="when">${esc(h.label)}</span>
      <span class="wx-hi">${weatherArt(h.condition, h.night)}</span>
      <b>${h.temp != null ? `${h.temp}°` : '&nbsp;'}</b>
      ${wet ? `<small class="wx-hw">${esc(h.wet || '')}</small>` : ''}
    </div>`).join('')}</div>
    ${curveSvg(hrs)}
  </div>`;
}

function weekHtml(m) {
  const days = (m.week || []).slice(0, 7);
  if (!days.length) return '';
  const lo = Math.min(...days.map((d) => d.lo));
  const hi = Math.max(...days.map((d) => d.hi));
  const span = Math.max(1, hi - lo);
  const pct = (v) => Math.max(0, Math.min(100, Math.round(((v - lo) / span) * 1000) / 10));
  const anyWet = days.some((d) => d.wet);
  return `<div class="wx-week wx-glass${anyWet ? ' has-wet' : ''}" data-wx-days aria-label="Daily forecast">
    <div class="wx-sec-h">${days.length}-Day Forecast</div>
    <div class="wx-week-list">${days.map((d) => {
    const left = pct(d.lo);
    const right = +(100 - pct(d.hi)).toFixed(1);
    const nowDot = d.today && m.temp != null
      ? `<em class="wx-now-dot" style="left:${Math.max(left, Math.min(pct(d.hi), pct(m.temp)))}%"></em>`
      : '';
    return `<div class="wx-day${d.today ? ' today' : ''}" data-wx-day>
      <span class="wx-dn">${esc(d.label)}</span>
      <span class="wx-di-col"><span class="wx-di">${weatherArt(d.condition, false)}</span>${d.wet ? `<small class="wx-dw">${esc(d.wet)}</small>` : ''}</span>
      <span class="wx-dl">${d.lo}°</span>
      <span class="wx-bar" aria-hidden="true"><i style="left:${left}%;right:${right}%"></i>${nowDot}</span>
      <b class="wx-dh">${d.hi}°</b>
    </div>`;
  }).join('')}</div>
  </div>`;
}

function pageHtml() {
  return `<div class="wx-sky" data-wx-sky aria-hidden="true"></div>${backRow('Weather')}
    <div class="wx-loc" data-wx-loc hidden>${PIN}<span data-wx-loc-t></span></div>
    <div class="wx-page" data-wx-page></div>`;
}

export function paint(host, m) {
  const hasHourly = m.ok && (m.timeline || []).length > 0;
  const hasWeek = m.ok && (m.week || []).length > 0;
  if (!m.ok) {
    host.innerHTML = heroHtml(m);
  } else {
    host.innerHTML = `<div class="wx-main">${heroHtml(m)}${metricsHtml(m)}${hasHourly ? hoursHtml(m) : ''}</div>${hasWeek ? weekHtml(m) : ''}`;
  }
  host.classList.toggle('no-hourly', !hasHourly);
  host.classList.toggle('no-week', !hasWeek);
  host.classList.toggle('wx-is-empty', !m.ok);
  host.dataset.night = m.night ? '1' : '0';
  const sheet = host.closest('.sheet');
  const sky = sheet && sheet.querySelector('[data-wx-sky]');
  if (sky) applySky(sky, m.skyKey || skyKey(m.condition, m.night));
}

export function openWeather() {
  let forecast = null;
  let alive = true;
  let unsub = () => {};
  let busy = false;
  const sheet = openSheet({
    cls: 'hub weather', label: 'Weather', html: pageHtml(), page: true,
    onClose: () => { alive = false; unsub(); },
  });
  const q = (sel) => sheet.el.querySelector(sel);
  const host = q('[data-wx-page]');
  const locEl = q('[data-wx-loc]');
  bindBack(sheet);
  const render = () => { if (alive) paint(host, snapshot(forecast)); };
  render();
  loadWeatherBackgrounds().then((j) => { if (j && j.ok) render(); });
  let raf = 0;
  unsub = subscribe((type, id) => {
    if (type !== 'entity') return;
    if (id && !(id.startsWith('weather.') || id.startsWith('climate.') || id === 'sun.sun')) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(render);
  });
  // The server answers from its cache and asks Home Assistant only when that is stale (about every 20 minutes). Opening
  // the screen always requests a fresh payload; there is no in-page refresh control.
  const load = () => {
    if (busy) return Promise.resolve();
    busy = true;
    return fetch('/api/weather?fresh=1', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || typeof j !== 'object' || !alive) return;
        forecast = j; render();
        const place = typeof j.location === 'string' ? j.location.trim() : '';
        if (place) { q('[data-wx-loc-t]').textContent = place; locEl.hidden = false; }
      })
      .catch(() => {})
      .then(() => { busy = false; });
  };
  load();
  return sheet;
}
