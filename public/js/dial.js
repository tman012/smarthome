import { clamp } from './util.js';

// The Nest-style thermostat, as numbers: where a temperature sits on the dial, how far the ring has to turn for one detent, and
// what the mode menu offers. No DOM here, so Node can test it.

export const SWEEP = 280;
export const START = -140;
export const DETENT_DEG = 12;
export const RANGE_GAP = 3;
export const SEND_DELAY_MS = 800;
export const MENU_IDLE_MS = 6000;
export const SETTLE_MS = 5000;

const num = (x) => (x === undefined || x === null || x === '' || Number.isNaN(Number(x)) ? undefined : Number(x));
const snap = (x, step) => Math.round(x / step) * step;
export const clean = (x) => Math.round(x * 100) / 100;

// Degrees from straight up (clockwise positive) for a temperature; the 280 degree sweep leaves the gap at the bottom.
export function angleOf(value, min, max) {
  return START + ((clamp(value, min, max) - min) / (max - min)) * SWEEP;
}

// One drag around the ring. Each pointer angle goes in, the total turn (unwrapped, clockwise positive) comes out, so a turn can
// pass straight over the bottom of the dial without jumping.
export function createTurn(startDeg) {
  let last = startDeg; let total = 0;
  return (deg) => {
    let d = deg - last;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    total += d; last = deg;
    return total;
  };
}

// The value after the ring has turned `totalDeg` from `start`: one detent per 12 degrees, one step per detent, held at the ends.
export function turnedValue(start, totalDeg, { step = 1, min = 50, max = 90 } = {}, perStep = DETENT_DEG) {
  const detents = Math.round(totalDeg / perStep);
  return clean(clamp(snap(start + detents * step, step), min, max));
}

// The pair after one end moves: `which` is 'low' or 'high', and the ends stay at least RANGE_GAP apart inside min..max.
export function movedRange(which, value, low, high, { step = 1, min = 50, max = 90 } = {}) {
  const gap = Math.max(RANGE_GAP, step);
  if (which === 'low') return { low: clean(clamp(snap(value, step), min, Math.min(max, high) - gap)), high };
  return { low, high: clean(clamp(snap(value, step), Math.max(min, low) + gap, max)) };
}

// Which end of a range the touch is nearer to, by angle on the dial.
export function nearerEnd(deg, low, high, { min = 50, max = 90 } = {}) {
  return Math.abs(deg - angleOf(low, min, max)) <= Math.abs(deg - angleOf(high, min, max)) ? 'low' : 'high';
}

// What the dial reads from a thermostat view. `a` is the view's attrs (climateView() keeps the preset and fan lists).
export function thermoState(v, unit = '°F') {
  const a = (v && v.attrs) || {};
  const f = unit !== '°C';
  const min = num(a.min_temp) ?? (f ? 50 : 10);
  const max = num(a.max_temp) ?? (f ? 90 : 32);
  const step = num(a.target_temp_step) ?? (f ? 1 : 0.5);
  const state = v ? v.state : 'unavailable';
  const current = num(a.current_temperature);
  const dead = !v || state === 'unavailable' || state === 'unknown' || current === undefined;
  const off = state === 'off';
  const pairOk = num(a.target_temp_low) !== undefined && num(a.target_temp_high) !== undefined;
  const caps = a.caps || {};
  const range = !dead && !off && (state === 'heat_cool' || state === 'auto') && (pairOk || !!caps.range);
  const single = num(a.temperature);
  let low; let high;
  if (range) {
    const base = single ?? current ?? (min + max) / 2;
    low = num(a.target_temp_low) ?? base - RANGE_GAP;
    high = num(a.target_temp_high) ?? base + RANGE_GAP;
  }
  const target = range || off || dead ? undefined : (single ?? current);
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes.filter((p) => typeof p === 'string') : [];
  const fans = Array.isArray(a.fan_modes) ? a.fan_modes.filter((p) => typeof p === 'string') : [];
  return {
    dead, off, range, mode: state, min, max, step, unit, current, target, low, high, action: a.hvac_action,
    modes: Array.isArray(a.hvac_modes) ? a.hvac_modes : [],
    eco: presets.includes('eco'), preset: a.preset_mode, noPreset: presets.includes('none') ? 'none' : null,
    fan: fans.length > 0, fanMode: a.fan_mode, fanModes: fans,
  };
}

// 'heating', 'cooling' or 'idle' for the label and the arc color. `shown` overrides the setpoint while the ring is being turned,
// so the arc follows the finger before Home Assistant has heard anything.
export function statusOf(s, shown = {}) {
  if (s.dead || s.off) return 'idle';
  const t = shown.target ?? s.target; const lo = shown.low ?? s.low; const hi = shown.high ?? s.high;
  const turning = shown.target !== undefined || shown.low !== undefined || shown.high !== undefined;
  if (s.range) {
    if (turning) return s.current < lo ? 'heating' : s.current > hi ? 'cooling' : 'idle';
    return s.action === 'heating' ? 'heating' : s.action === 'cooling' ? 'cooling' : 'idle';
  }
  if (turning || s.action === undefined) {
    if (t === undefined) return 'idle';
    if (s.mode === 'heat') return t > s.current ? 'heating' : 'idle';
    if (s.mode === 'cool') return t < s.current ? 'cooling' : 'idle';
    return 'idle';
  }
  return s.action === 'heating' ? 'heating' : s.action === 'cooling' ? 'cooling' : 'idle';
}

// Which mode color a dial wears and how bright it is. Off and unavailable (and modes with no heat or cool meaning) get no tint;
// heat and cool are tinted always, and live (full brightness) only while heating or cooling. Heat\u00B7Cool has an orange end and a
// blue end, each live on its own.
export function tintOf(s, status) {
  if (s.dead || s.off) return { mode: null, heatEnd: false, coolEnd: false, live: false };
  const live = status === 'heating' || status === 'cooling';
  if (s.mode === 'heat') return { mode: 'heat', heatEnd: live, coolEnd: live, live };
  if (s.mode === 'cool') return { mode: 'cool', heatEnd: live, coolEnd: live, live };
  if (s.range) return { mode: 'hc', heatEnd: status === 'heating', coolEnd: status === 'cooling', live };
  return { mode: null, heatEnd: false, coolEnd: false, live: false };
}

// The in-face menu: Heat, Cool, Heat·Cool and Off in a 2x2 grid when Home Assistant lists them, then Eco and Fan only when it
// returned preset_modes with eco and fan_modes.
export function menuItems(s) {
  const has = (m) => s.modes.includes(m);
  const out = [];
  if (has('heat')) out.push({ key: 'heat', label: 'Heat', kind: 'mode', on: s.mode === 'heat' });
  if (has('cool')) out.push({ key: 'cool', label: 'Cool', kind: 'mode', on: s.mode === 'cool' });
  const auto = has('heat_cool') ? 'heat_cool' : has('auto') ? 'auto' : null;
  if (auto) out.push({ key: auto, label: 'Heat\u00B7Cool', kind: 'mode', on: s.mode === 'heat_cool' || s.mode === 'auto' });
  if (has('off')) out.push({ key: 'off', label: 'Off', kind: 'mode', on: s.mode === 'off' });
  if (s.eco) out.push({ key: 'eco', label: 'Eco', kind: 'eco', on: s.preset === 'eco' });
  if (s.fan) out.push({ key: 'fan', label: 'Fan', kind: 'fan', on: s.fanMode === 'on' });
  return out;
}

// The service call a menu item turns into.
export function menuAction(item, s) {
  if (item.kind === 'mode') return { service: 'set_hvac_mode', data: { hvac_mode: item.key }, optimistic: { state: item.key } };
  if (item.kind === 'eco') {
    const next = item.on ? (s.noPreset || 'none') : 'eco';
    return { service: 'set_preset_mode', data: { preset_mode: next }, optimistic: { attrs: { preset_mode: next } } };
  }
  const offMode = s.fanModes.includes('off') ? 'off' : (s.fanModes.find((m) => m !== 'on') || 'auto');
  const mode = item.on ? offMode : 'on';
  return { service: 'set_fan_mode', data: { fan_mode: mode }, optimistic: { attrs: { fan_mode: mode } } };
}

// The call that sets the temperature(s): { temperature } or { target_temp_low, target_temp_high }.
export function setpointAction(s, shown) {
  if (s.range) {
    const data = { target_temp_low: clean(shown.low), target_temp_high: clean(shown.high) };
    return { service: 'set_temperature', data, optimistic: { attrs: data } };
  }
  const data = { temperature: clean(shown.target) };
  return { service: 'set_temperature', data, optimistic: { attrs: data } };
}

// Tick marks along the sweep: one path string per kind, built from the value ranges so a repaint is a few attribute writes.
const pt = (deg, r, cx, cy) => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)];
const seg = (deg, r1, r2, cx, cy) => {
  const [x1, y1] = pt(deg, r1, cx, cy); const [x2, y2] = pt(deg, r2, cx, cy);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`;
};

export function tickPath({ min, max, from = min, to = max, len, outer = 204, cx = 218, cy = 218 }) {
  const n = Math.round((max - min) * 4);
  const a = Math.max(from, min); const b = Math.min(to, max);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const v = min + i / 4;
    if (v < a - 1e-6 || v > b + 1e-6) continue;
    out.push(seg(angleOf(v, min, max), outer, outer - len, cx, cy));
  }
  return out.join('');
}

export const tickAt = (value, min, max, len, outer = 204, cx = 218, cy = 218) => seg(angleOf(value, min, max), outer, outer - len, cx, cy);

// A circular arc between two values on the glow radius.
export function arcPath(v1, v2, min, max, r = 192, cx = 218, cy = 218) {
  const a = angleOf(Math.min(v1, v2), min, max); const b = angleOf(Math.max(v1, v2), min, max);
  const [x1, y1] = pt(a, r, cx, cy); const [x2, y2] = pt(b, r, cx, cy);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

// Dragging a knob follows the finger along the track, so one step is the degrees of track one step covers.
export const trackDegPerStep = ({ min = 50, max = 90, step = 1 } = {}) => (SWEEP * step) / (max - min);
export const KNOB_R = 197;
export const knobAt = (value, min, max) => pt(angleOf(value, min, max), KNOB_R, 218, 218);

export const pointAt = (value, min, max, r, cx = 218, cy = 218) => pt(angleOf(value, min, max), r, cx, cy);
