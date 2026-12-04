'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWeather, pickEntity, shapeItem, shapeList, extractForecast } = require('../lib/weather');
const { startStack } = require('./helpers');

const lan = { Host: '192.168.1.62:5091' };

test('pickEntity prefers weather.forecast_home and skips a dead entity', () => {
  const states = new Map([
    ['weather.home', { state: 'sunny', attributes: {} }],
    ['weather.forecast_home', { state: 'partlycloudy', attributes: {} }],
  ]);
  assert.equal(pickEntity(states), 'weather.forecast_home');
  states.set('weather.forecast_home', { state: 'unavailable', attributes: {} });
  assert.equal(pickEntity(states), 'weather.home');
  states.set('weather.home', { state: 'unknown', attributes: {} });
  assert.equal(pickEntity(states), null);
});

test('shapeItem keeps only forecast fields and drops the rest', () => {
  const row = shapeItem({
    datetime: '2026-11-23T20:00:00-05:00',
    condition: 'rainy',
    temperature: 51.4,
    templow: 39.6,
    precipitation_probability: 40.2,
    entity_picture: '/api/camera_proxy/camera.front_door?token=secret-token-value',
    humidity: 88,
    junk: { n: 1 },
  });
  assert.deepEqual(row, {
    datetime: '2026-11-23T20:00:00-05:00',
    condition: 'rainy',
    temperature: 51.4,
    templow: 39.6,
    precipitation_probability: 40,
    humidity: 88, // v2.9.167: the Weather screen's wind/humidity/amount fields are kept; pictures and unknown keys still are not
  });
  assert.equal(shapeItem({ condition: 'sunny', temperature: 70 }), null);
  assert.deepEqual(shapeList(null, 3), []);
  assert.equal(shapeList([row, row, row, row], 2).length, 2);
});

test('extractForecast reads HA return_response and a bare map', () => {
  const forecast = [{ datetime: '2026-11-23T00:00:00-05:00', condition: 'sunny', temperature: 60 }];
  const wrapped = { changed_states: [], service_response: { 'weather.home': { forecast } } };
  assert.deepEqual(extractForecast(wrapped, 'weather.home'), forecast);
  assert.deepEqual(extractForecast({ 'weather.home': { forecast } }, 'weather.home'), forecast);
  assert.deepEqual(extractForecast({ other: { forecast } }, 'weather.home'), forecast);
  assert.deepEqual(extractForecast({}, 'weather.home'), []);
});

test('createWeather caches get_forecasts, keeps daily when hourly is missing, and does not keep leftover attributes', async () => {
  const hourly = [{ datetime: '2026-11-23T20:00:00-05:00', condition: 'partlycloudy', temperature: 50, precipitation_probability: 10, entity_picture: '/secret' }];
  const daily = [{ datetime: '2026-11-23T00:00:00-05:00', condition: 'sunny', temperature: 58, templow: 42 }];
  const calls = [];
  const ha = {
    states: new Map([['weather.home', { state: 'partlycloudy', attributes: { temperature: 49.5, temperature_unit: '°F', humidity: 62, entity_picture: '/nope' } }]]),
    redact: (s) => s,
    async callServiceResponse(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (payload.type === 'hourly') return { changed_states: [], service_response: { 'weather.home': { forecast: hourly } } };
      return { changed_states: [], service_response: { 'weather.home': { forecast: daily } } };
    },
  };
  const w = createWeather({ ha, log: { log() {}, warn() {}, error() {} }, cacheMs: 60_000 });
  const a = await w.get();
  assert.equal(a.ok, true);
  assert.equal(a.entity_id, 'weather.home');
  assert.equal(a.unit, '°F');
  assert.equal(a.temperature, 49.5);
  assert.equal(a.hourly.length, 1);
  assert.equal(a.hourly[0].temperature, 50);
  assert.ok(!JSON.stringify(a).includes('entity_picture') && !JSON.stringify(a).includes('/secret') && !JSON.stringify(a).includes('/nope'));
  assert.equal(calls.length, 2);
  const b = await w.get();
  assert.equal(b, a);
  assert.equal(calls.length, 2, 'a fresh request inside the cache window does not hit HA again');

  let fail = new Set(['hourly']);
  ha.callServiceResponse = async (domain, service, payload) => {
    calls.push({ domain, service, payload });
    if (fail.has(payload.type)) throw new Error('no hourly');
    return { changed_states: [], service_response: { 'weather.home': { forecast: daily } } };
  };
  const w2 = createWeather({ ha, log: { log() {}, warn() {}, error() {} }, cacheMs: 1, failMs: 1 });
  const c = await w2.get();
  assert.deepEqual(c.hourly, []);
  assert.equal(c.daily.length, 1);
  assert.equal(c.daily[0].templow, 42);
});

test('GET /api/weather returns the mock forecast for the Home weather entity', async () => {
  const s = await startStack();
  try {
    const r = await s.req({ path: '/api/weather', headers: lan });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.entity_id, 'weather.home');
    assert.equal(r.json.unit, '°F');
    assert.ok(r.json.hourly.length >= 8);
    assert.ok(r.json.daily.length >= 5);
    assert.match(r.json.hourly[0].datetime, /T/);
    assert.equal(typeof r.json.hourly[0].temperature, 'number');
    assert.equal(typeof r.json.daily[0].templow, 'number');
    assert.ok(!r.text.includes('entity_picture'));
    const wx = s.mock.forecastCalls;
    assert.deepEqual(wx.map((c) => c.data.type).sort(), ['daily', 'hourly']);
    const again = await s.req({ path: '/api/weather', headers: lan });
    assert.equal(again.status, 200);
    assert.equal(s.mock.forecastCalls.length, 2, 'the second request is served from cache');
  } finally { await s.close(); }
});

test('GET /api/weather still returns daily when hourly is unavailable', async () => {
  const s = await startStack({ mockOptions: { failForecasts: ['hourly'] } });
  try {
    const r = await s.req({ path: '/api/weather', headers: lan });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.hourly, []);
    assert.ok(r.json.daily.length >= 5);
  } finally { await s.close(); }
});
