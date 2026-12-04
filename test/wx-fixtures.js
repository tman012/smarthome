'use strict';
// met.no-shaped Home Assistant weather data (what weather.forecast_home really provides: no feels-like, no chance of rain,
// no visibility; hourly has amounts, wind and humidity; daily has only 6 days starting with a partial "today").
const HOUR = 3600000;

function metnoState(over = {}) {
  return {
    entity_id: 'weather.forecast_home', state: 'partlycloudy',
    attributes: {
      temperature: 48, dew_point: 43, temperature_unit: '°F', humidity: 84, cloud_coverage: 82.8, uv_index: 0, pressure: 30.23, pressure_unit: 'inHg',
      wind_bearing: 230, wind_speed: 8.08, wind_speed_unit: 'mph', visibility_unit: 'mi', precipitation_unit: 'in', friendly_name: 'Home', supported_features: 3,
      ...over,
    },
  };
}

function metnoForecasts(now = new Date()) {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  const conds = ['partlycloudy', 'cloudy', 'cloudy', 'rainy', 'rainy', 'cloudy', 'partlycloudy', 'clear-night', 'sunny', 'sunny', 'partlycloudy'];
  const hourly = [];
  for (let i = 0; i < 48; i++) {
    const t = new Date(start.getTime() + i * HOUR);
    const h = t.getHours();
    const rainy = conds[Math.floor(i / 2) % conds.length] === 'rainy';
    hourly.push({
      datetime: t.toISOString().replace('Z', '+00:00'), condition: rainy ? 'rainy' : conds[Math.floor(i / 3) % conds.length],
      wind_bearing: 233.5, cloud_coverage: 82.8, uv_index: h >= 9 && h <= 15 ? 2 : 0,
      temperature: Math.round(46 + 8 * Math.sin(((h - 9) / 24) * Math.PI * 2)), wind_speed: 7.15, precipitation: rainy ? 0.04 : 0, humidity: 84,
    });
  }
  const day0 = new Date(start); day0.setHours(12, 0, 0, 0);
  const hi = [49, 55, 52, 47, 58, 61];
  const lo = [49, 41, 38, 36, 40, 44];
  const cond = ['partlycloudy', 'rainy', 'cloudy', 'rainy', 'sunny', 'partlycloudy'];
  const rain = [0, 0.18, 0.02, 0.22, 0, 0];
  const daily = hi.map((t, i) => ({
    datetime: new Date(day0.getTime() + i * 24 * HOUR).toISOString().replace('Z', '+00:00'), condition: cond[i], wind_bearing: 230, uv_index: 1,
    temperature: t, templow: lo[i], wind_speed: 8, precipitation: rain[i], humidity: 80,
  }));
  return { hourly, daily };
}

// sun.sun with the next events a few hours out, like HA reports them.
function sunAttrs(now = new Date()) {
  const d = new Date(now);
  const rise = new Date(d); rise.setHours(7, 12, 0, 0); if (rise <= d) rise.setDate(rise.getDate() + 1);
  const set = new Date(d); set.setHours(16, 43, 0, 0); if (set <= d) set.setDate(set.getDate() + 1);
  return { next_rising: rise.toISOString(), next_setting: set.toISOString(), friendly_name: 'Sun' };
}

module.exports = { metnoState, metnoForecasts, sunAttrs };
