// Weather screen model (v2.9.167): turns Home Assistant's live weather entity, sun.sun and the cached /api/weather forecasts
// into plain facts the screen draws. Pure functions: every field is optional and anything missing is simply left out, so the
// screen never prints NaN, null, undefined or unknown.
import { WEATHER_LABEL, nightFromSun } from './wx.js';
import { skyKey } from './sky.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;

export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round = (v) => (v == null ? null : Math.round(v));
const when = (s) => {
  const t = typeof s === 'string' && s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : null;
};

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function compass(bearing) {
  const b = num(bearing);
  if (b == null) return '';
  return COMPASS[Math.round((((b % 360) + 360) % 360) / 22.5) % 16];
}

export function uvLabel(uv) {
  const n = num(uv);
  if (n == null) return '';
  if (n < 3) return 'Low';
  if (n < 6) return 'Moderate';
  if (n < 8) return 'High';
  if (n < 11) return 'Very High';
  return 'Extreme';
}

// NWS wind chill (<= 50°F, wind >= 3 mph) and heat index (>= 80°F); '' when neither applies. °F and mph only.
export function feelsLike(temp, wind, humidity, unit = '°F', windUnit = 'mph') {
  const t = num(temp);
  if (t == null || unit !== '°F') return null;
  const w = windUnit === 'mph' ? num(wind) : null;
  if (t <= 50 && w != null && w >= 3) {
    return 35.74 + 0.6215 * t - 35.75 * w ** 0.16 + 0.4275 * t * w ** 0.16;
  }
  const h = num(humidity);
  if (t >= 80 && h != null && h >= 40) {
    return -42.379 + 2.04901523 * t + 10.14333127 * h - 0.22475541 * t * h - 0.00683783 * t * t - 0.05481717 * h * h
      + 0.00122874 * t * t * h + 0.00085282 * t * h * h - 0.00000199 * t * t * h * h;
  }
  return null;
}

// Is the sun down at time t? next_rising/next_setting are the next two events; the day repeats every 24 hours.
export function nightAt(t, sun, fallbackHour) {
  const n = nightFromSun(t, sun);
  if (n != null) return n;
  const h = new Date(t).getHours();
  return h < 6 || h >= 19;
}

export function conditionLabel(cond, night) {
  if (night && (cond === 'sunny' || cond === 'clear-night')) return 'Clear';
  return WEATHER_LABEL[cond] || '';
}

export const hour12 = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric' }).replace(/\s/g, ' ');
export const clock12 = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

// The wet part of a row: a chance when the provider sends one, otherwise the amount when it is measurable.
export function wetLabel(row, unit = 'in') {
  const p = num(row && row.precipitation_probability);
  if (p != null && p > 0) return `${Math.round(p)}%`;
  const a = num(row && row.precipitation);
  if (a != null && a >= (unit === 'mm' ? 0.2 : 0.01)) return unit === 'mm' ? `${a.toFixed(1)} mm` : `${a.toFixed(2)}"`;
  return '';
}

export function buildWeather({ entity, sun, climate, forecast, now = Date.now() } = {}) {
  const a = (entity && entity.attrs) || {};
  const bad = !entity || entity.state === 'unavailable' || entity.state === 'unknown';
  const sunAttrs = (sun && sun.attrs) || null;
  const sunState = sun && sun.state;
  const night = sunState === 'below_horizon' ? true : sunState === 'above_horizon' ? false : nightAt(now, sunAttrs);
  const unit = typeof a.temperature_unit === 'string' && a.temperature_unit ? a.temperature_unit : '°F';
  const windUnit = typeof a.wind_speed_unit === 'string' && a.wind_speed_unit ? a.wind_speed_unit : 'mph';
  const pressUnit = typeof a.pressure_unit === 'string' && a.pressure_unit ? a.pressure_unit : 'inHg';
  const visUnit = typeof a.visibility_unit === 'string' && a.visibility_unit ? a.visibility_unit : 'mi';
  const precipUnit = typeof a.precipitation_unit === 'string' && a.precipitation_unit ? a.precipitation_unit : 'in';

  const temp = round(num(a.temperature));
  const cond = bad ? '' : String(entity.state || '');

  const hourlyAll = (forecast && Array.isArray(forecast.hourly) ? forecast.hourly : [])
    .filter((r) => r && typeof r === 'object').map((r) => ({ ...r, t: when(r.datetime) })).filter((r) => r.t != null).sort((x, y) => x.t - y.t);
  const hourly = hourlyAll.filter((r) => r.t > now - HOUR).slice(0, 24).map((r, i) => {
    const bySun = nightFromSun(r.t, sunAttrs);
    const isNight = bySun != null ? bySun : (r.is_daytime === true ? false : r.is_daytime === false ? true : nightAt(r.t, sunAttrs));
    const first = i === 0;
    return {
      t: r.t, label: first ? 'Now' : hour12(r.t), night: first && !bad ? night : isNight,
      condition: (first && cond) || r.condition || '', temp: first && temp != null ? temp : round(num(r.temperature)), wet: wetLabel(r, precipUnit),
    };
  });

  const dailyAll = (forecast && Array.isArray(forecast.daily) ? forecast.daily : [])
    .filter((r) => r && typeof r === 'object').map((r) => ({ ...r, t: when(r.datetime) })).filter((r) => r.t != null).sort((x, y) => x.t - y.t);
  const todayKey = dayKey(now);
  const startToday = new Date(now); startToday.setHours(0, 0, 0, 0);
  const daily = dailyAll.filter((r) => r.t >= startToday.getTime() - 6 * HOUR).slice(0, 7);


  // Today's range: the day's forecast row, widened by the rest of today's hours and the next night's low.
  let hi = null;
  let lo = null;
  const today = daily.find((r) => dayKey(r.t) === todayKey);
  if (today) { hi = num(today.temperature); lo = num(today.templow); }
  const rest = hourlyAll.filter((r) => r.t >= now - HOUR && r.t < now + 12 * HOUR).map((r) => num(r.temperature)).filter((v) => v != null);
  if (rest.length) {
    const rmin = Math.min(...rest);
    const rmax = Math.max(...hourlyAll.filter((r) => dayKey(r.t) === todayKey && r.t >= now - HOUR).map((r) => num(r.temperature)).filter((v) => v != null).concat(temp != null ? [temp] : []));
    lo = lo == null ? rmin : Math.min(lo, rmin);
    hi = hi == null ? rmax : Math.max(hi, rmax);
  }
  if (temp != null) { if (hi != null && temp > hi) hi = temp; if (lo != null && temp < lo) lo = temp; }
  hi = round(hi); lo = round(lo);
  const range = hi != null && lo != null && hi !== lo ? { hi, lo } : null;

  const wind = num(a.wind_speed);
  const hum = num(a.humidity);
  const apparent = num(a.apparent_temperature);
  const fl = round(apparent != null ? apparent : feelsLike(a.temperature, wind, hum, unit, windUnit));
  const feels = temp != null && fl != null && Math.abs(fl - temp) >= 1 ? fl : null;

  // Rain over the next 24 hours: the best chance if the provider has one, else the total measurable amount.
  const next24 = hourlyAll.filter((r) => r.t >= now - HOUR && r.t < now + 24 * HOUR);
  const chances = next24.map((r) => num(r.precipitation_probability)).filter((v) => v != null);
  const amounts = next24.map((r) => num(r.precipitation)).filter((v) => v != null);
  let rain = '';
  if (chances.length) rain = `${Math.round(Math.max(...chances))}%`;
  else if (amounts.length) {
    const total = amounts.reduce((x, y) => x + y, 0);
    rain = precipUnit === 'mm' ? `${total.toFixed(1)} mm` : `${total.toFixed(2)} in`;
  }

  const rise = sunAttrs && when(sunAttrs.next_rising);
  const set = sunAttrs && when(sunAttrs.next_setting);
  const ca = (climate && climate.attrs) || {};
  const indoor = climate && climate.state !== 'unavailable' && climate.state !== 'unknown' ? round(num(ca.current_temperature)) : null;

  const tiles = [];
  const add = (key, label, value, sub = '') => { if (value !== '' && value != null) tiles.push({ key, label, value: String(value), sub }); };
  add('wind', 'Wind', wind != null ? `${Math.round(wind)}` : '', wind != null ? [windUnit, compass(a.wind_bearing)].filter(Boolean).join(' ') : '');
  add('humidity', 'Humidity', hum != null ? `${Math.round(hum)}%` : '');
  add('rain', chances.length ? 'Chance of Rain' : 'Rain, 24 hr', rain);
  const uv = num(a.uv_index);
  add('uv', 'UV Index', uv != null ? String(Math.round(uv)) : '', uvLabel(uv));
  const press = num(a.pressure);
  add('pressure', 'Pressure', press != null ? `${pressUnit === 'inHg' ? press.toFixed(2) : Math.round(press)}` : '', press != null ? pressUnit : '');
  const dew = round(num(a.dew_point));
  add('dew', 'Dew Point', dew != null ? `${dew}°` : '');
  add('sunrise', 'Sunrise', rise != null ? clock12(rise) : '');
  add('sunset', 'Sunset', set != null ? clock12(set) : '');
  const vis = num(a.visibility);
  add('visibility', 'Visibility', vis != null ? `${Math.round(vis * 10) / 10} ${visUnit}` : '');
  const cloud = num(a.cloud_coverage);
  add('clouds', 'Cloud Cover', cloud != null ? `${Math.round(cloud)}%` : '');
  add('indoor', 'Main Floor', indoor != null ? `${indoor}°` : '', 'Indoor');
  // Nine tiles fill the 3 x 3 block; the optional extras only appear when something above is missing.
  const order = ['wind', 'humidity', 'rain', 'uv', 'pressure', 'dew', 'sunrise', 'sunset', 'indoor', 'visibility', 'clouds'];
  tiles.sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key));
  tiles.length = Math.min(tiles.length, 9);

  const weekMin = daily.length ? Math.min(...daily.map((r) => num(r.templow) ?? num(r.temperature)).filter((v) => v != null)) : null;
  const weekMax = daily.length ? Math.max(...daily.map((r) => num(r.temperature) ?? num(r.templow)).filter((v) => v != null)) : null;
  const week = daily.map((r) => {
    const isToday = dayKey(r.t) === todayKey;
    let h = round(num(r.temperature));
    let l = round(num(r.templow));
    if (isToday) { if (hi != null) h = hi; if (lo != null) l = lo; }
    if (h == null && l != null) h = l;
    if (l == null && h != null) l = h;
    return {
      t: r.t, label: isToday ? 'Today' : new Date(r.t).toLocaleDateString('en-US', { weekday: 'short' }), today: isToday,
      condition: r.condition || '', hi: h, lo: l, wet: wetLabel(r, precipUnit),
    };
  }).filter((r) => r.hi != null);
  const lows = week.map((r) => r.lo); const highs = week.map((r) => r.hi);
  const scaleMin = lows.length ? Math.min(...lows) : weekMin;
  const scaleMax = highs.length ? Math.max(...highs) : weekMax;

  // v2.9.168 layout: one quiet line of details, five 3-hour slots (the next five after now) and five days.
  const tile = Object.fromEntries(tiles.map((t) => [t.key, t]));
  const details = [];
  const det = (key, text) => { if (text) details.push({ key, text }); };
  det('feels', feels != null ? `Feels like ${feels}°` : '');
  det('wind', tile.wind ? [`${tile.wind.value} ${tile.wind.sub}`.trim()].join('') : '');
  det('humidity', tile.humidity ? tile.humidity.value : '');
  det('sunrise', tile.sunrise ? tile.sunrise.value : '');
  det('sunset', tile.sunset ? tile.sunset.value : '');
  det('indoor', tile.indoor ? tile.indoor.value : '');
  const slots = [3, 6, 9, 12, 15].map((i) => hourly[i]).filter(Boolean);
  // v2.9.229 layout: Now and then every two hours, eight in all (about the next 16 hours)
  const strip = [0, 2, 4, 6, 8, 10, 12, 14].map((i) => hourly[i]).filter(Boolean);
  // Clean 6-point timeline: Now + every 3 hours across the next 15 hours (full commute + day/evening).
  const timeline = hourly.length >= 16 ? [0, 3, 6, 9, 12, 15].map((i) => hourly[i]).filter(Boolean)
    : hourly.length >= 6 ? [0, 2, 4, 6, 8, 10].map((i) => hourly[i]).filter(Boolean)
      : hourly.slice(0, 6);
  const localHour = new Date(now).getHours();
  const eyebrow = localHour >= 18 || localHour < 5 ? 'Tonight' : 'Today';

  // Out-the-door briefing: one calm, factual takeaway from the live state and next 12 hours.
  const WET_COND = new Set(['rainy', 'pouring', 'lightning', 'lightning-rainy', 'snowy', 'snowy-rainy', 'hail']);
  const wetKind = (c) => {
    if (c === 'lightning' || c === 'lightning-rainy') return 'Storms';
    if (c === 'snowy') return 'Snow';
    if (c === 'snowy-rainy' || c === 'hail') return 'Wintry mix';
    if (c === 'pouring') return 'Heavy rain';
    return 'Rain';
  };
  const next12Rows = hourlyAll.filter((r) => r.t > now - HOUR).slice(0, 13);
  const isRowWet = (r, idx) => {
    const c = (idx === 0 && cond) || (r && r.condition) || '';
    if (WET_COND.has(c)) return true;
    const p = num(r && r.precipitation_probability);
    if (p != null && p >= 35) return true;
    const amt = num(r && r.precipitation);
    if (amt != null && amt >= (precipUnit === 'mm' ? 0.3 : 0.015)) return true;
    return false;
  };
  let briefing = null;
  if (!bad && next12Rows.length) {
    const wetIdx = next12Rows.findIndex((r, i) => isRowWet(r, i));
    if (wetIdx === 0) {
      const k = wetKind(cond || next12Rows[0].condition);
      const dryIdx = next12Rows.findIndex((r, i) => i > 0 && !isRowWet(r, i));
      const text = dryIdx > 0 ? `${k} clearing around ${hour12(next12Rows[dryIdx].t)}` : `${k} continuing through the ${night ? 'night' : 'day'}`;
      briefing = { text, tone: 'wet' };
    } else if (wetIdx > 0) {
      const k = wetKind(next12Rows[wetIdx].condition);
      briefing = { text: `${k} expected around ${hour12(next12Rows[wetIdx].t)}`, tone: 'wet' };
    } else if (wind != null && wind >= 15) {
      briefing = { text: `Dry ${night ? 'tonight' : 'today'} · Breezy ${Math.round(wind)} ${windUnit}`, tone: 'wind' };
    } else if (!night && uv != null && uv >= 6) {
      briefing = { text: `Dry today · UV ${Math.round(uv)} (${uvLabel(uv)})`, tone: 'warm' };
    } else if (next12Rows.length >= 3) {
      if (!night && range && range.hi != null && temp != null && range.hi - temp >= 6) {
        briefing = { text: `Dry today · Warming to ${range.hi}°`, tone: 'calm' };
      } else if (night && range && range.lo != null && temp != null && temp - range.lo >= 5) {
        briefing = { text: `Dry overnight · Low near ${range.lo}°`, tone: 'calm' };
      } else {
        briefing = { text: night ? 'Dry and calm overnight' : 'Dry through the day', tone: 'calm' };
      }
    }
  }

  // Up to 4 quiet essentials for the inline strip (no 6-tile wall): Wind, Rain or UV, Humidity, and the next sun event.
  const rainZero = !rain || /^0(\.0+)?( ?(in|mm|%))?$/.test(rain.trim());
  const nextSunKey = rise != null && set != null ? (rise < set ? 'sunrise' : 'sunset') : (rise != null ? 'sunrise' : set != null ? 'sunset' : null);
  const metricOrder = [];
  metricOrder.push('wind');
  if (!rainZero) metricOrder.push('rain');
  else if (!night && uv != null) metricOrder.push('uv');
  if (!rainZero && !night && uv != null && uv >= 3) metricOrder.push('uv');
  metricOrder.push('humidity');
  if (nextSunKey) metricOrder.push(nextSunKey);
  metricOrder.push('indoor', 'dew', 'pressure');
  const seenMetric = new Set();
  const metrics = [];
  for (const k of metricOrder) {
    if (seenMetric.has(k) || !tile[k]) continue;
    if (k === 'rain' && rainZero) continue;
    if (k === 'uv' && night) continue;
    seenMetric.add(k);
    const t = tile[k];
    const label = k === 'indoor' ? 'Inside' : k === 'rain' ? (chances.length ? 'Rain' : 'Rain 24h') : k === 'uv' ? 'UV' : t.label;
    let value = t.value;
    let sub = k === 'indoor' ? '' : t.sub;
    // Split trailing units (AM/PM, in, mm) into sub so every metric shares the same bold-number + quiet-unit rhythm.
    if (!sub && (k === 'sunrise' || k === 'sunset' || k === 'rain')) {
      const m = String(value).match(/^(.+?)\s+(AM|PM|in|mm)$/);
      if (m) { value = m[1]; sub = m[2]; }
    }
    metrics.push({ key: k, label, value, sub });
    if (metrics.length >= 4) break;
  }

  // The sky behind the screen follows the condition and day or night: 'clear-night' is always night; otherwise the sun decides.
  const skyNight = night || cond === 'clear-night';
  const sky = skyNight ? 'night' : 'day';
  const skyId = skyKey(cond, skyNight);
  return {
    details, slots, strip, timeline, metrics, briefing, days: week.slice(0, 5), eyebrow, sky, skyKey: skyId,
    ok: !bad && (temp != null || !!cond),
    night, unit, temp, condition: cond, label: conditionLabel(cond, night), feels, range, tiles, hourly, week, scaleMin, scaleMax,
  };
}
