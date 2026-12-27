'use strict';
// v2.9.167: the Weather screen's data. Server side: /api/weather keeps the extra met.no fields (wind, humidity, amount, UV),
// serves from a ~20 minute cache and only asks Home Assistant again when the screen is opened on a stale cache (?fresh=1).
// Client side: the pure model that turns HA state + forecasts into screen facts never yields NaN/null/undefined/unknown.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWeather } = require('../lib/weather');
const { startStack } = require('./helpers');
const { metnoState, metnoForecasts, sunAttrs } = require('./wx-fixtures');

const lan = { Host: '192.168.1.62:5091' };
const quiet = { log() {}, warn() {}, error() {} };

test('/api/weather: met.no fields survive, 48 hours of hourly are trimmed to the cap, and the cache holds', async () => {
  const s = await startStack({ mockOptions: { forecasts: () => metnoForecasts() } });
  try {
    s.mock.addEntity(metnoState());
    await new Promise((r) => setTimeout(r, 150));
    const a = await s.req({ path: '/api/weather', headers: lan });
    assert.equal(a.status, 200);
    assert.equal(a.json.entity_id, 'weather.forecast_home');
    assert.equal(a.json.hourly.length, 30);
    assert.equal(a.json.daily.length, 6);
    const h = a.json.hourly[0];
    for (const k of ['temperature', 'wind_speed', 'wind_bearing', 'humidity', 'precipitation', 'uv_index', 'cloud_coverage']) assert.equal(typeof h[k], 'number', k);
    assert.ok(!('precipitation_probability' in h), 'a chance is not invented when the provider has none');
    assert.equal(typeof a.json.daily[1].templow, 'number');
    assert.ok(!/NaN|undefined|null/.test(JSON.stringify(a.json.hourly)));
    const calls = s.mock.forecastCalls.length;
    assert.equal(calls, 2, 'one hourly and one daily call');
    await s.req({ path: '/api/weather', headers: lan });
    await s.req({ path: '/api/weather?fresh=1', headers: lan });
    assert.equal(s.mock.forecastCalls.length, calls, 'inside the cache window neither a plain nor a fresh request reaches HA');
  } finally { await s.close(); }
});

test('get({ fresh }) waits for a refresh on a stale cache; a plain get answers from the cache and refreshes behind it', async () => {
  let n = 0;
  const calls = [];
  const ha = {
    states: new Map([['weather.forecast_home', { state: 'cloudy', attributes: { temperature: 50, temperature_unit: '°F' } }]]),
    redact: (x) => x,
    async callServiceResponse(d, sv, payload) {
      calls.push(payload.type);
      await new Promise((r) => setTimeout(r, 5));
      return { service_response: { 'weather.forecast_home': { forecast: [{ datetime: '2026-12-04T05:00:00+00:00', condition: 'cloudy', temperature: 40 + n }] } } };
    },
  };
  const w = createWeather({ ha, log: quiet, cacheMs: 120 });
  const first = await w.get();
  assert.equal(first.hourly[0].temperature, 40);
  n = 5;
  assert.equal(calls.length, 2);
  await new Promise((r) => setTimeout(r, 160));
  const plain = await w.get(); // stale: instant answer from the cache, refresh started behind it
  assert.equal(plain.hourly[0].temperature, 40);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls.length, 4);
  const cached = await w.get({ fresh: true });
  assert.equal(cached.hourly[0].temperature, 45, 'the behind-the-scenes refresh landed');
  n = 9;
  await new Promise((r) => setTimeout(r, 160));
  const fresh = await w.get({ fresh: true }); // stale and asked fresh: waits for HA
  assert.equal(fresh.hourly[0].temperature, 49);
  assert.equal(calls.length, 6);
});

test('weather entity and sun.sun reach the client with the attributes the screen needs (and nothing sensitive)', async () => {
  const s = await startStack({ mockOptions: { forecasts: () => metnoForecasts() } });
  try {
    s.mock.addEntity(metnoState());
    s.mock.setState('sun.sun', { state: 'below_horizon', attributes: sunAttrs() });
    await new Promise((r) => setTimeout(r, 200));
    const r = await s.req({ path: '/api/state', headers: lan });
    const e = r.json.entities;
    const w = e['weather.forecast_home'].attrs;
    for (const k of ['temperature', 'humidity', 'wind_speed', 'wind_bearing', 'pressure', 'pressure_unit', 'dew_point', 'uv_index', 'wind_speed_unit']) assert.ok(k in w, k);
    assert.ok('next_rising' in e['sun.sun'].attrs && 'next_setting' in e['sun.sun'].attrs);
    assert.ok(!('attribution' in w));
  } finally { await s.close(); }
});

// ---- the pure screen model -------------------------------------------------------------------------------------------------

const BAD = /NaN|undefined|null|unknown|\[object/;
const ent = (over, state = 'partlycloudy') => ({ state, attrs: metnoState(over).attributes });
// Every string value the screen could print (structural null fields are fine; the DOM test checks the page text itself).
const everything = (m) => { const out = []; const walk = (v) => { if (typeof v === 'string') out.push(v); else if (typeof v === 'number') out.push(String(v)); else if (v && typeof v === 'object') Object.values(v).forEach(walk); }; walk(m); return out.join(' | '); };

test('model: a full met.no feed gives temp, label, range, 9 tiles in order, 24 hours and a week; never a bad string', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const now = Date.now();
  const m = buildWeather({
    entity: ent({}), sun: { state: 'below_horizon', attrs: sunAttrs(new Date(now)) },
    climate: { state: 'heat', attrs: { current_temperature: 69 } }, forecast: metnoForecasts(new Date(now)), now,
  });
  assert.equal(m.ok, true);
  assert.equal(m.temp, 48);
  assert.equal(m.label, 'Partly Cloudy');
  assert.equal(m.night, true);
  assert.deepEqual(m.tiles.map((t) => t.key), ['wind', 'humidity', 'rain', 'uv', 'pressure', 'dew', 'sunrise', 'sunset', 'indoor']);
  const by = Object.fromEntries(m.tiles.map((t) => [t.key, t]));
  assert.equal(by.wind.value, '8'); assert.equal(by.wind.sub, 'mph SW');
  assert.equal(by.humidity.value, '84%');
  assert.equal(by.pressure.value, '30.23'); assert.equal(by.pressure.sub, 'inHg');
  assert.equal(by.uv.sub, 'Low');
  assert.equal(by.dew.value, '43°');
  assert.match(by.sunrise.value, /^\d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(by.indoor.value, '69°');
  assert.equal(m.hourly.length, 24);
  assert.equal(m.hourly[0].label, 'Now');
  assert.equal(m.hourly[0].temp, 48, 'the first hour carries the live temperature');
  assert.ok(m.hourly.slice(1).every((h) => /^\d{1,2} (AM|PM)$/.test(h.label)));
  assert.ok(m.week.length >= 5 && m.week.length <= 7);
  assert.equal(m.week[0].label, 'Today');
  assert.ok(m.week.every((d) => d.hi >= d.lo));
  assert.ok(m.range && m.range.hi > m.range.lo);
  assert.doesNotMatch(everything(m), BAD);
});

test('model: wind chill, heat index and a real feels-like; a negligible difference stays hidden', async () => {
  const { buildWeather, feelsLike, compass, uvLabel } = await import('../public/js/weather-model.js');
  assert.equal(Math.round(feelsLike(40, 15, 50)), 32);
  assert.equal(Math.round(feelsLike(90, 5, 70)), 106);
  assert.equal(feelsLike(65, 5, 50), null);
  assert.equal(feelsLike(40, 2, 50), null);
  assert.equal(feelsLike(40, 15, 50, '°C'), null);
  assert.equal(compass(0), 'N'); assert.equal(compass(230), 'SW'); assert.equal(compass(359), 'N'); assert.equal(compass(null), '');
  assert.equal(uvLabel(0), 'Low'); assert.equal(uvLabel(7), 'High'); assert.equal(uvLabel(12), 'Extreme'); assert.equal(uvLabel('x'), '');
  const chilly = buildWeather({ entity: ent({ temperature: 40, wind_speed: 15 }), now: Date.now() });
  assert.equal(chilly.feels, 32);
  const calm = buildWeather({ entity: ent({ temperature: 65, wind_speed: 3 }), now: Date.now() });
  assert.equal(calm.feels, null);
  const given = buildWeather({ entity: ent({ temperature: 60, apparent_temperature: 55 }), now: Date.now() });
  assert.equal(given.feels, 55);
});

test('model: unavailable fields vanish, no forecast still gives Now and tiles, a dead entity is not ok', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const bare = buildWeather({ entity: { state: 'cloudy', attrs: { temperature: 51 } }, now: Date.now() });
  assert.equal(bare.ok, true);
  assert.equal(bare.temp, 51);
  assert.deepEqual(bare.tiles, []);
  assert.deepEqual(bare.hourly, []);
  assert.deepEqual(bare.week, []);
  assert.equal(bare.feels, null); assert.equal(bare.range, null);
  assert.doesNotMatch(everything(bare), BAD);
  const noTemp = buildWeather({ entity: { state: 'sunny', attrs: { temperature: null, humidity: 'unknown', wind_speed: '' } }, now: Date.now() });
  assert.equal(noTemp.temp, null);
  assert.deepEqual(noTemp.tiles, []);
  assert.doesNotMatch(everything(noTemp), BAD);
  for (const entity of [null, undefined, { state: 'unavailable', attrs: {} }, { state: 'unknown', attrs: {} }]) {
    const m = buildWeather({ entity, forecast: metnoForecasts(), now: Date.now() });
    assert.equal(m.ok, false);
    assert.equal(m.label, '');
  }
  const junk = buildWeather({ entity: ent({}), forecast: { hourly: [{ datetime: 'nope', temperature: 3 }, null, { datetime: '2026-12-04T05:00:00+00:00' }], daily: 'x' }, now: Date.parse('2026-12-04T04:30:00Z') });
  assert.doesNotMatch(everything(junk), BAD);
  assert.equal(junk.week.length, 0);
});

test('model: day and night icons follow sun.sun, and the hours flip at sunrise and sunset', async () => {
  const { buildWeather, nightAt, conditionLabel } = await import('../public/js/weather-model.js');
  const now = Date.parse('2026-12-04T17:00:00Z'); // noon ET
  const sun = { next_rising: '2026-12-05T12:12:00+00:00', next_setting: '2026-12-04T21:43:00+00:00' };
  assert.equal(nightAt(now, sun), false);
  assert.equal(nightAt(Date.parse('2026-12-04T22:00:00Z'), sun), true);
  assert.equal(nightAt(Date.parse('2026-12-05T13:00:00Z'), sun), false);
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: { state: 'above_horizon', attrs: sun }, now }).night, false);
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: { state: 'below_horizon', attrs: sun }, now }).label, 'Clear');
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: { state: 'above_horizon', attrs: sun }, now }).label, 'Sunny');
  assert.equal(conditionLabel('clear-night', true), 'Clear');
  const m = buildWeather({ entity: ent({}), sun: { state: 'above_horizon', attrs: sun }, forecast: metnoForecasts(new Date(now)), now });
  assert.ok(m.hourly.some((h) => h.night) && m.hourly.some((h) => !h.night));
});

test('model: wet labels use a chance when there is one, else a measurable amount', async () => {
  const { wetLabel } = await import('../public/js/weather-model.js');
  assert.equal(wetLabel({ precipitation_probability: 40, precipitation: 0.2 }), '40%');
  assert.equal(wetLabel({ precipitation_probability: 0, precipitation: 0.12 }), '0.12"');
  assert.equal(wetLabel({ precipitation: 0.004 }), '');
  assert.equal(wetLabel({}), '');
  assert.equal(wetLabel({ precipitation: 1.26 }, 'mm'), '1.3 mm');
});

test('model (open layout): details line, five 3-hour slots, five days and the Today/Tonight eyebrow', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const now = Date.now();
  const m = buildWeather({
    entity: ent({}), sun: { state: 'below_horizon', attrs: sunAttrs(new Date(now)) },
    climate: { state: 'heat', attrs: { current_temperature: 69 } }, forecast: metnoForecasts(new Date(now)), now,
  });
  assert.deepEqual(m.details.map((d) => d.key), ['feels', 'wind', 'humidity', 'sunrise', 'sunset', 'indoor']);
  assert.equal(m.details[1].text, '8 mph SW');
  assert.equal(m.details[5].text, '69°');
  assert.equal(m.slots.length, 5);
  assert.match(m.sky, /^(night|dusk|day)$/);
  assert.ok(m.slots.every((x) => /^\d{1,2} (AM|PM)$/.test(x.label)), 'v2.9.176: the next five 3-hour slots, no Now');
  assert.equal(m.days.length, 5);
  assert.equal(m.days[0].label, 'Today');
  const at = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.getTime(); };
  assert.equal(buildWeather({ entity: ent({}), now: at(9) }).eyebrow, 'Today');
  assert.equal(buildWeather({ entity: ent({}), now: at(19) }).eyebrow, 'Tonight');
  assert.equal(buildWeather({ entity: ent({}), now: at(2) }).eyebrow, 'Tonight');
  const bare = buildWeather({ entity: { state: 'cloudy', attrs: { temperature: 51 } }, now });
  assert.deepEqual(bare.details, []); assert.deepEqual(bare.slots, []); assert.deepEqual(bare.days, []);
});

test('model (minimal morning-brief layout): briefing takeaway, up to 4 smart metrics, and 6-point hourly timeline', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const now = Date.now();
  const m = buildWeather({
    entity: ent({}), sun: { state: 'below_horizon', attrs: sunAttrs(new Date(now)) },
    climate: { state: 'heat', attrs: { current_temperature: 69 } }, forecast: metnoForecasts(new Date(now)), now,
  });
  assert.equal(m.timeline.length, 6);
  assert.equal(m.timeline[0].label, 'Now');
  assert.ok(m.metrics.length === 4, `up to 4 quiet essentials (${m.metrics.length})`);
  assert.equal(m.metrics[0].key, 'wind');
  assert.ok(m.briefing && typeof m.briefing.text === 'string' && m.briefing.text.length > 0);
  assert.equal(m.briefing.tone, 'wet');
  assert.doesNotMatch(everything(m), BAD);
  // Dry sunny daytime shows UV and a calm/warm briefing rather than rain.
  const dry = metnoForecasts(new Date(now));
  dry.hourly = dry.hourly.map((h) => ({ ...h, condition: 'sunny', precipitation: 0 }));
  const dayM = buildWeather({
    entity: ent({ temperature: 64, uv_index: 7, wind_speed: 6, humidity: 45 }, 'sunny'),
    sun: { state: 'above_horizon', attrs: sunAttrs(new Date(now)) },
    forecast: dry, now,
  });
  assert.ok(dayM.metrics.some((x) => x.key === 'uv'));
  assert.ok(!dayM.metrics.some((x) => x.key === 'rain'));
  assert.match(dayM.briefing.text, /Dry/i);
  // Bare entity with no forecast omits briefing and metrics cleanly.
  const bare = buildWeather({ entity: { state: 'cloudy', attrs: { temperature: 51 } }, now });
  assert.equal(bare.briefing, null);
  assert.deepEqual(bare.metrics, []);
  assert.deepEqual(bare.timeline, []);
});

test('location: a generic "Home" name is reverse-geocoded once to City, ST and cached on disk; a real name is used as is', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { createLocation, formatAddress } = require('../lib/location');
  assert.equal(formatAddress({ town: 'Manchester', county: 'Carroll County', state: 'Maryland', 'ISO3166-2-lvl4': 'US-MD' }), 'Manchester, MD');
  assert.equal(formatAddress({ city: 'Paris', state: 'Île-de-France', country: 'France' }), 'Paris, Île-de-France');
  assert.equal(formatAddress(null), '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxloc-'));
  const cfg = { location_name: 'Home', latitude: 39.6501049, longitude: -76.8918899 };
  const ha = { fetchPath: async () => ({ ok: true, json: async () => cfg, arrayBuffer: async () => new ArrayBuffer(0) }) };
  const urls = [];
  const geo = async (url, o) => { urls.push(url); assert.match(o.headers['User-Agent'], /SmartHome/); return { ok: true, json: async () => ({ address: { town: 'Manchester', state: 'Maryland', 'ISO3166-2-lvl4': 'US-MD' } }) }; };
  const log = { log() {}, warn() {} };
  const a = createLocation({ ha, dataDir: dir, fetch: geo, log });
  assert.equal(await a.get(), 'Manchester, MD'); assert.equal(await a.get(), 'Manchester, MD');
  assert.equal(urls.length, 1);
  assert.match(urls[0], /lat=39\.65&lon=-76\.89/, 'coordinates are rounded');
  // a fresh instance (a restart) answers from disk with no network call
  const b = createLocation({ ha, dataDir: dir, fetch: async () => { throw new Error('should not be called'); }, log });
  assert.equal(await b.get(), 'Manchester, MD');
  // a real HA name wins and never touches the network
  const named = createLocation({ ha: { fetchPath: async () => ({ ok: true, json: async () => ({ location_name: 'Lake House', latitude: 1, longitude: 2 }) }) }, dataDir: dir, fetch: async () => { throw new Error('no'); }, log });
  assert.equal(await named.get(), 'Lake House');
  // failures stay quiet: empty string, no throw, no retry storm
  let calls = 0;
  const bad = createLocation({ ha, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wxloc-')), fetch: async () => { calls++; throw new Error('offline'); }, log });
  assert.equal(await bad.get(), ''); assert.equal(await bad.get(), ''); assert.equal(calls, 1);
  const noCfg = createLocation({ ha: { fetchPath: async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }) }, dataDir: dir, fetch: geo, log });
  assert.equal(await noCfg.get(), '');
});

test('model: sky photo follows sun and weather; refresh is rate limited to once per two minutes on the server', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const now = Date.parse('2026-12-04T17:00:00Z');
  const sun = (state, rise, set) => ({ state, attrs: { next_rising: rise, next_setting: set } });
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: sun('above_horizon', '2026-12-05T12:12:00Z', '2026-12-04T21:43:00Z'), now }).sky, 'day');
  assert.equal(buildWeather({ entity: ent({}, 'cloudy'), sun: sun('above_horizon', '2026-12-05T12:12:00Z', '2026-12-04T21:43:00Z'), now }).skyKey, 'cloudy-day');
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: sun('below_horizon', '2026-12-05T12:12:00Z', '2026-12-05T21:43:00Z'), now }).sky, 'night');
  assert.equal(buildWeather({ entity: ent({}, 'sunny'), sun: sun('below_horizon', '2026-12-05T12:12:00Z', '2026-12-05T21:43:00Z'), now }).skyKey, 'clear-night');
});

test('refresh=1 reads Home Assistant only when the cache is at least the force window old; /api/weather reports when it was updated', async () => {
  let calls = 0;
  const ha = {
    states: new Map([['weather.forecast_home', { state: 'cloudy', attributes: { temperature: 50, temperature_unit: '°F' } }]]),
    redact: (x) => x,
    async callServiceResponse() { calls += 1; return { service_response: { 'weather.forecast_home': { forecast: [{ datetime: '2026-12-04T05:00:00+00:00', condition: 'cloudy', temperature: 40 }] } } }; },
  };
  const w = createWeather({ ha, log: quiet, forceMs: 150 });
  assert.equal(w.updatedAt(), null);
  await w.get();
  assert.equal(calls, 2);
  const at = w.updatedAt();
  assert.ok(Math.abs(Date.now() - at) < 2000);
  await w.get({ fresh: true, force: true });
  assert.equal(calls, 2, 'inside the window a forced read is answered from the cache');
  await new Promise((r) => setTimeout(r, 180));
  await w.get({ fresh: true, force: true });
  assert.equal(calls, 4, 'older than the window: a real read');
  assert.ok(w.updatedAt() > at);
  const s = await startStack({ mockOptions: { forecasts: () => metnoForecasts() } });
  try {
    s.mock.addEntity(metnoState());
    await new Promise((r) => setTimeout(r, 150));
    const a = await s.req({ path: '/api/weather?refresh=1', headers: lan });
    assert.equal(typeof a.json.updated, 'number');
    const n = s.mock.forecastCalls.length;
    await s.req({ path: '/api/weather?refresh=1', headers: lan });
    assert.equal(s.mock.forecastCalls.length, n, 'two quick refreshes do not reach HA twice');
  } finally { await s.close(); }
});
