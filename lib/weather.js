'use strict';
// Forecasts from Home Assistant weather.get_forecasts, cached so the Home screen can
// rotate through hourly and daily views without asking HA on every paint.
const PREFERRED = 'weather.forecast_home';
const CACHE_MS = 20 * 60 * 1000;
const FAIL_MS = 60 * 1000;
const HOURLY_MAX = 30;
const DAILY_MAX = 7;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const okState = (st) => st && typeof st.state === 'string' && st.state !== 'unavailable' && st.state !== 'unknown';

function pickEntity(states, preferred = PREFERRED) {
  const get = (id) => (states && typeof states.get === 'function' ? states.get(id) : (states || {})[id]);
  if (preferred && okState(get(preferred))) return preferred;
  const ids = states && typeof states.keys === 'function' ? [...states.keys()] : Object.keys(states || {});
  const found = ids.filter((id) => id.startsWith('weather.') && okState(get(id))).sort();
  return found[0] || null;
}

function shapeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const datetime = typeof raw.datetime === 'string' ? raw.datetime : '';
  if (!datetime) return null;
  const condition = typeof raw.condition === 'string' ? raw.condition : '';
  const out = { datetime, condition, temperature: num(raw.temperature) };
  const low = num(raw.templow);
  if (low != null) out.templow = low;
  const p = num(raw.precipitation_probability);
  if (p != null) out.precipitation_probability = Math.max(0, Math.min(100, Math.round(p)));
  // The Weather screen also shows these when the provider sends them (met.no: no chance or feels-like, but amounts and wind).
  for (const k of ['apparent_temperature', 'precipitation', 'wind_speed', 'wind_bearing', 'wind_gust_speed', 'humidity', 'uv_index', 'cloud_coverage', 'dew_point', 'pressure', 'visibility']) {
    const v = num(raw[k]);
    if (v != null) out[k] = Math.round(v * 100) / 100;
  }
  if (typeof raw.is_daytime === 'boolean') out.is_daytime = raw.is_daytime;
  return out;
}

function shapeList(list, max) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const row of list) {
    const item = shapeItem(row);
    if (item) out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function extractForecast(raw, entityId) {
  if (!raw || typeof raw !== 'object') return [];
  const resp = raw.service_response && typeof raw.service_response === 'object' ? raw.service_response : raw;
  const block = (entityId && resp[entityId]) || Object.values(resp).find((v) => v && typeof v === 'object' && Array.isArray(v.forecast));
  return block && Array.isArray(block.forecast) ? block.forecast : [];
}

function currentOf(st) {
  const a = (st && st.attributes) || {};
  return {
    state: st && typeof st.state === 'string' ? st.state : '',
    temperature: num(a.temperature),
    unit: typeof a.temperature_unit === 'string' ? a.temperature_unit : '°F',
    humidity: num(a.humidity),
  };
}

function emptyPayload(id, st) {
  return { ok: true, entity_id: id || null, ...currentOf(st), hourly: [], daily: [] };
}

// The Weather screen's refresh button: HA is asked again only when the cache is at least this old (no spamming).
const FORCE_MS = 2 * 60 * 1000;

function createWeather(opts = {}) {
  const ha = opts.ha;
  const log = opts.log || console;
  let preferred = opts.preferred || PREFERRED;
  const cacheMs = opts.cacheMs != null ? opts.cacheMs : CACHE_MS;
  const forceMs = opts.forceMs != null ? opts.forceMs : FORCE_MS;
  const failMs = opts.failMs != null ? opts.failMs : FAIL_MS;
  let cache = null;
  let inflight = null;

  const warn = (msg) => {
    try { (log.warn || log.log).call(log, `[weather] ${ha && ha.redact ? ha.redact(String(msg)) : msg}`); } catch { /* a log bug must not break a request */ }
  };

  async function fetchType(id, type) {
    const raw = await ha.callServiceResponse('weather', 'get_forecasts', { entity_id: id, type });
    return shapeList(extractForecast(raw, id), type === 'daily' ? DAILY_MAX : HOURLY_MAX);
  }

  async function refresh() {
    const id = ha && ha.states ? pickEntity(ha.states, preferred) : null;
    if (!id) {
      const payload = emptyPayload(null, null);
      cache = { at: Date.now(), payload, failed: false };
      return payload;
    }
    const st = ha.states.get(id);
    let hourly;
    let daily;
    try { hourly = await fetchType(id, 'hourly'); } catch (e) { warn(`hourly failed: ${e.message}`); hourly = null; }
    try { daily = await fetchType(id, 'daily'); } catch (e) { warn(`daily failed: ${e.message}`); daily = null; }
    const failed = hourly === null && daily === null;
    const prev = cache && cache.payload && cache.payload.entity_id === id ? cache.payload : null;
    const payload = {
      ok: true,
      entity_id: id,
      ...currentOf(st),
      hourly: hourly != null ? hourly : (prev && prev.hourly) || [],
      daily: daily != null ? daily : (prev && prev.daily) || [],
    };
    cache = { at: Date.now(), payload, failed };
    return payload;
  }

  // get({ fresh: true }) (the Weather screen being opened) waits for a refresh when the cache is stale; a plain get() answers from
  // the cache and refreshes behind it. Either way HA is asked at most once per TTL, never on a timer.
  function get(o = {}) {
    const now = Date.now();
    if (cache) {
      const ttl = cache.failed ? failMs : cacheMs;
      const forced = !!(o && o.force) && now - cache.at >= forceMs;
      if (!forced && now - cache.at < ttl) return Promise.resolve(cache.payload);
      if (o && (o.fresh || forced)) {
        if (!inflight) {
          inflight = refresh().catch((e) => {
            warn(`refresh failed: ${e.message}`);
            cache = { at: Date.now(), payload: cache.payload, failed: true };
            return cache.payload;
          }).finally(() => { inflight = null; });
        }
        return inflight;
      }
      if (!inflight) {
        inflight = refresh().catch((e) => {
          warn(`refresh failed: ${e.message}`);
          cache = { at: Date.now(), payload: cache.payload, failed: true };
          return cache.payload;
        }).finally(() => { inflight = null; });
      }
      return Promise.resolve(cache.payload);
    }
    if (inflight) return inflight;
    inflight = refresh().catch((e) => {
      warn(`refresh failed: ${e.message}`);
      const payload = emptyPayload(null, null);
      cache = { at: Date.now(), payload, failed: true };
      return payload;
    }).finally(() => { inflight = null; });
    return inflight;
  }

  function stop() { cache = null; inflight = null; }
  function peek() { return cache ? cache.payload : null; }
  function updatedAt() { return cache && !cache.failed ? cache.at : (cache ? cache.at : null); }

  function setPreferred(id) {
    const next = (typeof id === 'string' && /^weather\.[a-z0-9_]{1,80}$/.test(id)) ? id : PREFERRED;
    if (next === preferred) return;
    preferred = next;
    cache = null;
    inflight = null;
  }

  return { get, stop, peek, setPreferred, updatedAt };
}

module.exports = { createWeather, pickEntity, shapeList, shapeItem, extractForecast, currentOf, PREFERRED, CACHE_MS };
