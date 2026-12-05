'use strict';
// v2.9.182: the Weather sky follows the condition and day/night; hourly forecast icons use the night (moon) art between sunset and sunrise.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const ALL = ['sunny', 'clear-night', 'exceptional', 'partlycloudy', 'windy', 'cloudy', 'windy-variant', 'rainy', 'pouring', 'snowy', 'snowy-rainy', 'hail', 'lightning', 'lightning-rainy', 'fog'];

// 7:32 PM Eastern on Dec 4, 2026: the sun set at 4:42 PM and rises again at 7:13 AM.
const NOW = Date.parse('2026-12-05T00:32:00Z');
const SUN = { state: 'below_horizon', attrs: { next_rising: '2026-12-05T12:13:23+00:00', next_setting: '2026-12-05T21:42:56+00:00' } };
const ent = (state = 'cloudy') => ({ state, attrs: { temperature: 51, temperature_unit: '°F' } });
const hourlyRows = (cond, extra = {}) => Array.from({ length: 30 }, (_, i) => ({
  datetime: new Date(Date.parse('2026-12-05T01:00:00Z') + i * 3600000).toISOString().replace('Z', '+00:00'), condition: cond, temperature: 51 + (i % 5), ...extra,
}));

test('every Home Assistant condition maps to one of seven looks, each with a day and a night sky', async () => {
  const { skyKind, skyKey, SKY_KINDS, SKY_KEYS } = await import('../public/js/sky.js');
  assert.deepEqual(SKY_KINDS, ['clear', 'partly', 'cloudy', 'rain', 'snow', 'storm', 'fog']);
  assert.equal(SKY_KEYS.length, 14);
  const want = {
    sunny: 'clear', 'clear-night': 'clear', exceptional: 'clear', partlycloudy: 'partly', windy: 'partly', cloudy: 'cloudy', 'windy-variant': 'cloudy',
    rainy: 'rain', pouring: 'rain', snowy: 'snow', 'snowy-rainy': 'snow', hail: 'snow', lightning: 'storm', 'lightning-rainy': 'storm', fog: 'fog',
  };
  for (const c of ALL) assert.equal(skyKind(c), want[c], c);
  assert.equal(skyKind(''), 'partly'); assert.equal(skyKind(undefined), 'partly'); assert.equal(skyKind('something-new'), 'partly');
  assert.equal(skyKey('cloudy', true), 'cloudy-night');
  assert.equal(skyKey('cloudy', false), 'cloudy-day');
  assert.equal(skyKey('sunny', true), 'clear-night', 'a sunny condition after sunset still gets the night sky');
  assert.equal(skyKey('clear-night', false), 'clear-night', "'clear-night' maps to the clear night sky whatever the sun says");
  assert.equal(skyKey('rainy', true), 'rain-night');
  assert.equal(skyKey('lightning-rainy', false), 'storm-day');
  for (const c of ALL) for (const n of [true, false]) assert.ok(SKY_KEYS.includes(skyKey(c, n)), `${c} ${n}`);
});

test('all fourteen skies ship bundled in the repo, full size and small, as local files only', async () => {
  const { SKY_KEYS, skyUrl } = await import('../public/js/sky.js');
  for (const k of SKY_KEYS) {
    for (const small of [false, true]) {
      const u = skyUrl(k, small);
      assert.match(u, /^\/img\/sky\/[a-z]+-(day|night)(-sm)?\.jpg$/, 'a same-origin path, never an external URL');
      const f = path.join(PUB, u);
      assert.ok(fs.existsSync(f), `${u} ships`);
      const b = fs.readFileSync(f);
      assert.equal(b[0], 0xff); assert.equal(b[1], 0xd8);
      // JPEG size marker: 1280x800 full, 480x300 small
      let off = 2; let dim = null;
      while (off < b.length) { if (b[off] !== 0xff) { off++; continue; } const m = b[off + 1]; if (m >= 0xc0 && m <= 0xc3) { dim = [b.readUInt16BE(off + 7), b.readUInt16BE(off + 5)]; break; } off += 2 + b.readUInt16BE(off + 2); }
      assert.deepEqual(dim, small ? [480, 300] : [1280, 800], u);
      assert.ok(b.length > 4000 && b.length < 400 * 1024, `${u} is ${b.length} bytes`);
    }
  }
  // no external fetching in the sky code or its CSS
  const code = fs.readFileSync(path.join(PUB, 'js', 'sky.js'), 'utf8');
  assert.ok(!/https?:\/\//.test(code), 'sky.js never reaches outside');
});

test('hourly forecast: at 7:32 PM every hour from sunset to sunrise (11 PM, 2 AM, 5 AM) uses the night icon, 8 AM and 11 AM the day icon', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const m = buildWeather({ entity: ent('cloudy'), sun: SUN, forecast: { hourly: hourlyRows('partlycloudy'), daily: [] }, now: NOW });
  const slot = Object.fromEntries(m.slots.map((s) => [s.label, s.night]));
  assert.deepEqual(m.slots.map((s) => s.label), ['11 PM', '2 AM', '5 AM', '8 AM', '11 AM']);
  assert.equal(slot['11 PM'], true); assert.equal(slot['2 AM'], true); assert.equal(slot['5 AM'], true);
  assert.equal(slot['8 AM'], false); assert.equal(slot['11 AM'], false);
  // the whole day: sunset 4:42 PM to sunrise 7:13 AM is night, nothing else
  const day = buildWeather({ entity: ent('cloudy'), sun: SUN, forecast: { hourly: hourlyRows('partlycloudy'), daily: [] }, now: NOW }).hourly;
  for (const h of day) {
    const hr = new Date(h.t).getHours(); const mins = hr * 60 + new Date(h.t).getMinutes();
    const night = mins >= 16 * 60 + 43 || mins < 7 * 60 + 13;
    assert.equal(h.night, night, `${h.label} (${new Date(h.t).toISOString()})`);
  }
});

test("hourly night follows the sun's own times, not a forecast flag that disagrees; the flag is used only when the sun's times are unknown", async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  // a provider that marks every hour daytime: the sun still decides
  let m = buildWeather({ entity: ent('cloudy'), sun: SUN, forecast: { hourly: hourlyRows('partlycloudy', { is_daytime: true }), daily: [] }, now: NOW });
  assert.deepEqual(m.slots.map((s) => s.night), [true, true, true, false, false]);
  // no sun times at all: the provider's flag
  m = buildWeather({ entity: ent('cloudy'), sun: { state: 'below_horizon', attrs: {} }, forecast: { hourly: hourlyRows('partlycloudy', { is_daytime: false }), daily: [] }, now: NOW });
  assert.ok(m.slots.every((s) => s.night === true));
  m = buildWeather({ entity: ent('cloudy'), sun: { state: 'below_horizon', attrs: {} }, forecast: { hourly: hourlyRows('partlycloudy', { is_daytime: true }), daily: [] }, now: NOW });
  assert.ok(m.slots.every((s) => s.night === false));
});

test('the night art file is picked for night hours: partly cloudy and sunny become the moon variants, rain and cloudy their night variants', async () => {
  const { weatherArtFile } = await import('../public/js/wx.js');
  assert.equal(weatherArtFile('partlycloudy', true), 'partly-cloudy-night.png');
  assert.equal(weatherArtFile('partlycloudy', false), 'partly-cloudy-day.png');
  assert.equal(weatherArtFile('sunny', true), 'clear-night.png');
  assert.equal(weatherArtFile('cloudy', true), 'cloudy-night.png');
  assert.equal(weatherArtFile('rainy', true), 'rainy-night.png');
  assert.equal(weatherArtFile('clear-night', false), 'clear-night.png');
});

test('daily icons stay day icons', async () => {
  const { buildWeather } = await import('../public/js/weather-model.js');
  const daily = [0, 1, 2, 3, 4].map((i) => ({ datetime: new Date(Date.parse('2026-12-05T17:00:00Z') + i * 86400000).toISOString().replace('Z', '+00:00'), condition: 'partlycloudy', temperature: 55, templow: 44 }));
  const m = buildWeather({ entity: ent('cloudy'), sun: SUN, forecast: { hourly: [], daily }, now: NOW });
  assert.ok(m.days.length > 0 && m.days.every((d) => d.condition === 'partlycloudy'));
  const src = fs.readFileSync(path.join(PUB, 'js', 'weather-screen.js'), 'utf8');
  assert.match(src, /weatherArt\(d\.condition, false\)/, 'the daily row is always drawn with the day art');
});

test('nightFromSun: day repeats; null when the sun times are unknown', async () => {
  const { nightFromSun } = await import('../public/js/wx.js');
  assert.equal(nightFromSun(NOW, SUN.attrs), true);
  assert.equal(nightFromSun(Date.parse('2026-12-04T17:00:00Z'), SUN.attrs), false);
  assert.equal(nightFromSun(NOW, {}), null);
  assert.equal(nightFromSun(NOW, null), null);
  assert.equal(nightFromSun(NOW, { next_rising: 'bad', next_setting: 'bad' }), null);
});

test('root cause of the sun-and-cloud icon after dark: no condition at night ever falls back to the day partly-cloudy art; every art file ships', async () => {
  const { weatherArtFile } = await import('../public/js/wx.js');
  for (const c of ALL) {
    for (const night of [true, false]) {
      const f = weatherArtFile(c, night);
      assert.ok(fs.existsSync(path.join(PUB, 'img', 'weather', f)), `${c} ${night ? 'night' : 'day'} -> ${f} ships`);
      if (night && c !== 'partlycloudy' && c !== 'windy') assert.notEqual(f, 'partly-cloudy-day.png', `${c} at night must not use the sun-and-cloud art`);
      if (night && (c === 'partlycloudy' || c === 'windy')) assert.ok(f === 'partly-cloudy-night.png' || f === 'wind.png', `${c} night -> ${f}`);
    }
  }
  assert.equal(weatherArtFile('rainy', true), 'rainy-night.png');
  assert.equal(weatherArtFile('pouring', true), 'rainy-night.png');
});
