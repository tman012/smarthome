import { call, audioPost } from './store.js';
import { clamp } from './util.js';
import { TIMING, pctOf, snapPct } from './levels.js';

export { TIMING, pctOf, snapPct };
export const STEP_SEND_MS = 300;

export const COLOR_SWATCHES = [[0, 100], [35, 100], [125, 70], [215, 90], [285, 75]];


// Warm to cool white as sRGB, close enough for swatches (Tanner Helland's approximation).
export function kelvinRgb(k) {
  const t = clamp(k, 1000, 12000) / 100;
  const r = t <= 66 ? 255 : clamp(329.698727446 * (t - 60) ** -0.1332047592, 0, 255);
  const g = t <= 66 ? clamp(99.4708025861 * Math.log(t) - 161.1195681661, 0, 255) : clamp(288.1221695283 * (t - 60) ** -0.0755148492, 0, 255);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307, 0, 255);
  return [Math.round(r), Math.round(g), Math.round(b)];
}

export const kelvinCss = (k) => `rgb(${kelvinRgb(k).join(',')})`;
export const hsCss = (h, s) => `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(62 - s * 0.12)}%)`;

export function temperatureSwatches(a, count = 5) {
  const lo = Number(a.minK) || 2000; const hi = Number(a.maxK) || 6500;
  return Array.from({ length: count }, (_, i) => Math.round((lo + ((hi - lo) * i) / (count - 1)) / 50) * 50);
}

// What the light sheet shows for one light view.
export function lightState(v) {
  const a = v.attrs || {};
  const caps = a.caps || {};
  const on = v.state === 'on';
  const mode = a.color_mode;
  let fill = '#FFD27A';
  if (mode === 'hs' && Array.isArray(a.hs_color)) fill = hsCss(a.hs_color[0], a.hs_color[1]);
  else if (a.color_temp_kelvin) fill = kelvinCss(a.color_temp_kelvin);
  return {
    on, dim: !!caps.dim, ct: !!caps.ct, color: !!caps.color,
    pct: on ? pctOf(a.brightness) : 0,
    fill,
    kelvin: mode === 'color_temp' ? a.color_temp_kelvin : undefined,
    hs: mode === 'hs' ? a.hs_color : undefined,
  };
}

// True when the light is actually showing a saturated color (not white / color_temp).
export function saturatedColor(v) {
  const a = (v && v.attrs) || {};
  const mode = String(a.color_mode || '');
  if (!mode || mode === 'color_temp' || mode === 'white' || mode === 'brightness' || mode === 'onoff') return false;
  if (Array.isArray(a.hs_color) && a.hs_color.length >= 2) return Number(a.hs_color[1]) > 25;
  if (Array.isArray(a.rgb_color) && a.rgb_color.length >= 3) {
    const r = Number(a.rgb_color[0]) || 0, g = Number(a.rgb_color[1]) || 0, b = Number(a.rgb_color[2]) || 0;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : ((max - min) / max) * 100;
    return sat > 25;
  }
  return mode === 'hs' || mode === 'xy' || mode === 'rgb' || mode === 'rgbw' || mode === 'rgbww';
}

export function setBrightness(id, pct) {
  const p = clamp(Math.round(pct), 1, 100);
  return call(id, 'light', 'turn_on', { brightness_pct: p }, { state: 'on', attrs: { brightness: Math.max(1, Math.round(p * 2.55)) } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs });
}

export function setColorTemp(id, kelvin) {
  return call(id, 'light', 'turn_on', { color_temp_kelvin: Math.round(kelvin) }, { state: 'on', attrs: { color_temp_kelvin: Math.round(kelvin), color_mode: 'color_temp' } });
}

export function setColor(id, hs) {
  return call(id, 'light', 'turn_on', { hs_color: hs }, { state: 'on', attrs: { hs_color: hs, color_mode: 'hs' } });
}

// { on } for the domains whose popup carries the on/off switch; null where on/off does not apply.
export function genericToggle(v) {
  const a = v.attrs || {};
  switch (v.domain) {
    case 'switch': case 'input_boolean': case 'light': case 'fan': return { on: v.state === 'on' };
    case 'cover': return { on: v.state !== 'closed' && v.state !== 'closing' };
    case 'lock': return { on: v.state === 'locked' || v.state === 'locking' };
    case 'media_player': return a.caps && a.caps.power ? { on: v.state !== 'off' } : null;
    default: return null;
  }
}

// What the fan sheet shows for one fan view; only advertised controls are on.
export function fanState(v) {
  const a = v.attrs || {};
  const caps = a.caps || {};
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes : [];
  const step = Number(a.percentage_step) > 0 ? Number(a.percentage_step) : 1;
  const on = v.state === 'on';
  return {
    on, step, presets,
    speed: !!caps.speed,
    oscillate: !!caps.oscillate,
    direction: !!caps.direction,
    preset: !!caps.preset && presets.length > 0,
    pct: on ? clamp(Math.round(Number(a.percentage) || 0), 0, 100) : 0,
    oscillating: !!a.oscillating,
    dir: a.direction === 'reverse' ? 'reverse' : 'forward',
    presetMode: a.preset_mode || null,
  };
}

export function setFanPercentage(id, pct) {
  const p = clamp(Math.round(pct), 1, 100);
  return call(id, 'fan', 'set_percentage', { percentage: p }, { state: 'on', attrs: { percentage: p, preset_mode: null } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs });
}

export const setFanPreset = (id, mode) => call(id, 'fan', 'set_preset_mode', { preset_mode: mode }, { state: 'on', attrs: { preset_mode: mode } });
export const setFanOscillate = (id, on) => call(id, 'fan', 'oscillate', { oscillating: !!on }, { attrs: { oscillating: !!on } });
export const setFanDirection = (id, dir) => call(id, 'fan', 'set_direction', { direction: dir }, { attrs: { direction: dir } });

const DEFAULTS = { '°F': { min: 50, max: 90, step: 1 }, '°C': { min: 10, max: 32, step: 0.5 } };
const RANGE_MODES = new Set(['heat_cool', 'auto']);
export const MODE_ORDER = ['off', 'heat', 'cool', 'heat_cool', 'auto', 'fan_only', 'dry'];
export const MODE_NAME = { off: 'Off', heat: 'Heat', cool: 'Cool', heat_cool: 'Auto', auto: 'Auto', fan_only: 'Fan', dry: 'Dry' };

const num = (x) => (x === undefined || x === null || Number.isNaN(Number(x)) ? undefined : Number(x));

// What the thermostat sheet shows for one climate view. `range` is true when the entity uses a low/high pair in its current mode.
export function climateState(v, unit = '°F') {
  const a = v.attrs || {};
  const d = DEFAULTS[unit] || DEFAULTS['°F'];
  const min = num(a.min_temp) ?? d.min; const max = num(a.max_temp) ?? d.max;
  const step = num(a.target_temp_step) ?? d.step;
  const off = v.state === 'off';
  const caps = a.caps || {};
  const pair = num(a.target_temp_low) !== undefined && num(a.target_temp_high) !== undefined;
  const range = !off && RANGE_MODES.has(v.state) && (pair || !!caps.range);
  const single = num(a.temperature);
  const current = num(a.current_temperature);
  let low; let high;
  if (range) {
    const base = single ?? current ?? (min + max) / 2;
    low = num(a.target_temp_low) ?? base - 3;
    high = num(a.target_temp_high) ?? base + 3;
  }
  const modes = (a.hvac_modes || []).slice().sort((x, y) => {
    const i = MODE_ORDER.indexOf(x); const j = MODE_ORDER.indexOf(y);
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j);
  });
  return {
    off, mode: v.state, modes, range, min, max, step, unit,
    target: single ?? (off || range ? undefined : (current ?? min)),
    low, high, current, action: a.hvac_action, humidity: num(a.current_humidity),
    unavailable: v.state === 'unavailable',
  };
}

const snap = (x, step, min, max) => clamp(Math.round(x / step) * step, min, max);
const clean = (x) => Math.round(x * 100) / 100;

// One service call per burst of changes: the last value wins after a quiet moment.
export function setTarget(id, s, value) {
  const t = clean(snap(value, s.step, s.min, s.max));
  return call(id, 'climate', 'set_temperature', { temperature: t }, { attrs: { temperature: t } }, { mode: 'debounce', delay: TIMING.setpointDebounceMs });
}

export function setRange(id, s, low, high) {
  const lo = clean(snap(low, s.step, s.min, s.max - s.step));
  const hi = clean(snap(Math.max(high, lo + s.step), s.step, s.min + s.step, s.max));
  return call(id, 'climate', 'set_temperature', { target_temp_low: lo, target_temp_high: hi }, { attrs: { target_temp_low: lo, target_temp_high: hi } }, { mode: 'debounce', delay: TIMING.setpointDebounceMs });
}

export function setMode(id, mode) {
  return call(id, 'climate', 'set_hvac_mode', { hvac_mode: mode }, { state: mode });
}

// Speakers & TVs list rows.
export const setVolume = (id, level) => call(id, 'media_player', 'volume_set', { volume_level: Math.round(clamp(level, 0, 1) * 100) / 100 }, { attrs: { volume_level: clamp(level, 0, 1) } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs });
// The same volume slider for the Music rows, sent through the audio endpoint.
export const setAudioVolume = (id, level) => {
  const v = clamp(level, 0, 1);
  return call(id, 'media_player', 'volume_set', { level: Math.round(v * 100) / 100 }, { attrs: { volume_level: v } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs, send: (d) => audioPost({ action: 'volume', entity: id, level: d.level }) });
};
// One volume step: the number moves at once, and a burst of taps sends only the last value, a moment after the last tap.
export const setAudioStep = (id, level) => {
  const v = clamp(level, 0, 1);
  return call(id, 'media_player', 'volume_set', { level: Math.round(v * 1000) / 1000 }, { attrs: { volume_level: v } }, { mode: 'debounce', delay: STEP_SEND_MS, send: (d) => audioPost({ action: 'volume', entity: id, level: d.level }) });
};
// Shuffle and repeat show their new value at once; the server sends them to the one entity the Now Playing view follows.
export const setShuffle = (id, on) => call(id, 'media_player', 'shuffle_set', { shuffle: !!on }, { attrs: { shuffle: !!on } }, { send: (d) => audioPost({ action: 'shuffle', entity: id, shuffle: d.shuffle }) });
export const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' };
export const setRepeat = (id, mode) => call(id, 'media_player', 'repeat_set', { repeat: mode }, { attrs: { repeat: mode } }, { send: (d) => audioPost({ action: 'repeat', entity: id, repeat: d.repeat }) });
export const seekTo = (id, seconds) => audioPost({ action: 'seek', entity: id, position: Math.max(0, Math.round(seconds)) });
export const playPause = (v) => call(v.id, 'media_player', 'media_play_pause', {}, { state: v.state === 'playing' ? 'paused' : 'playing' });
