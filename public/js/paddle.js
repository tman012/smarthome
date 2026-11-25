import { snapPct, pctOf } from './levels.js';
import { clamp } from './util.js';

// What a paddle and its slider mean, as pure functions (no DOM, no network). The slider reads 0..1 from the bottom of the track.

export const FAN_STOPS = ['off', 'low', 'medium', 'high'];
const FAN_SHARE = { low: 1 / 3, medium: 2 / 3, high: 1 };

export const isDead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';

// The stops of a fan slider, bottom to top: Off first, then Low, Medium and High as speeds (snapped to the fan's own step) or,
// for a fan with only preset modes, the first presets in order. A fan with neither has no slider (null).
export function fanStops(v, names = null) {
  const a = (v && v.attrs) || {};
  const caps = a.caps || {};
  const want = names && names.length >= 2 ? names : FAN_STOPS;
  const stops = [{ name: 'off' }];
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes.filter((p) => typeof p === 'string') : [];
  if (caps.speed || (!v && !presets.length)) {
    const step = Number(a.percentage_step) > 0 ? Number(a.percentage_step) : 1;
    for (const n of want) if (FAN_SHARE[n]) stops.push({ name: n, pct: n === 'high' ? 100 : snapPct(FAN_SHARE[n] * 100, step) });
  } else if (presets.length) {
    const named = presets.filter((p) => p !== 'auto');
    for (const p of (named.length ? named : presets).slice(0, want.length - 1)) stops.push({ name: p, preset: p });
  }
  return stops.length >= 2 ? stops : null;
}

// Where a device sits on its slider: a light's brightness percent (0 when off), a fan's stop index (0 when off).
export function levelOf(gang, v) {
  if (isDead(v) || v.state !== 'on') return 0;
  if (gang.kind === 'switch') return 1;
  if (gang.kind === 'light') return Math.max(1, pctOf(v.attrs.brightness));
  const stops = fanStops(v, gang.speeds);
  if (!stops) return 0;
  const a = v.attrs || {};
  const preset = typeof a.preset_mode === 'string' ? stops.findIndex((s) => s.preset === a.preset_mode) : -1;
  if (preset > 0) return preset;
  const pct = Number(a.percentage);
  if (!Number.isFinite(pct) || pct <= 0) return 1;
  let best = 0;
  stops.forEach((s, i) => { if (s.pct && (!best || Math.abs(s.pct - pct) < Math.abs(stops[best].pct - pct))) best = i; });
  return best || 1;
}

export const stopCount = (gang, v) => (gang.kind === 'fan' ? (fanStops(v, gang.speeds) || []).length : 0);

// Level -> 0..1 along the track.
export function fracOf(gang, v, level) {
  if (gang.kind === 'light') return clamp(level, 0, 100) / 100;
  const n = stopCount(gang, v);
  return n > 1 ? clamp(level, 0, n - 1) / (n - 1) : 0;
}

// 0..1 along the track -> a level. The bottom of a light track is 0 (off) and every step above it is at least 1 percent; a fan
// snaps to the nearest stop.
export function levelAt(gang, v, frac) {
  const f = clamp(frac, 0, 1);
  if (gang.kind === 'light') return Math.round(f * 100);
  const n = stopCount(gang, v);
  return n > 1 ? Math.round(f * (n - 1)) : 0;
}

// The service call that puts a device at `level`: 0 (or Off) turns it off, anything above turns it on at that level.
export function actionFor(gang, v, level) {
  if (gang.kind === 'switch') {
    if (level <= 0) return { domain: 'switch', service: 'turn_off', data: {}, optimistic: { state: 'off' } };
    return { domain: 'switch', service: 'turn_on', data: {}, optimistic: { state: 'on' } };
  }
  if (gang.kind === 'light') {
    if (level <= 0) return { domain: 'light', service: 'turn_off', data: {}, optimistic: { state: 'off' } };
    const p = clamp(Math.round(level), 1, 100);
    return { domain: 'light', service: 'turn_on', data: { brightness_pct: p }, optimistic: { state: 'on', attrs: { brightness: Math.max(1, Math.round(p * 2.55)) } } };
  }
  const stops = fanStops(v, gang.speeds);
  const s = stops && stops[level];
  if (!s || s.name === 'off') return { domain: 'fan', service: 'turn_off', data: {}, optimistic: { state: 'off' } };
  if (s.preset) return { domain: 'fan', service: 'set_preset_mode', data: { preset_mode: s.preset }, optimistic: { state: 'on', attrs: { preset_mode: s.preset } } };
  return { domain: 'fan', service: 'set_percentage', data: { percentage: s.pct }, optimistic: { state: 'on', attrs: { percentage: s.pct, preset_mode: null } } };
}

// A tap that turns a device on always goes to full: a light at 100 percent, a fan at its highest stop. A light that cannot dim and a
// fan with no speeds just turn on.
export function fullOnAction(gang, v) {
  if (gang.kind === 'switch') return { domain: 'switch', service: 'turn_on', data: {}, optimistic: { state: 'on' } };
  if (gang.kind === 'light') {
    if (!(v && v.attrs && v.attrs.caps && v.attrs.caps.dim)) return { domain: 'light', service: 'turn_on', data: {}, optimistic: { state: 'on' } };
    return actionFor(gang, v, 100);
  }
  const n = stopCount(gang, v);
  if (n < 2) return { domain: 'fan', service: 'turn_on', data: {}, optimistic: { state: 'on' } };
  return actionFor(gang, v, n - 1);
}

// The virtual Whole Room paddle: on when any member light is on, off when all are off, unavailable when none can be
// reached. Brightness is the average of the lights that are on and can dim.
export function wholeView(gang, ents) {
  const ids = (gang && gang.members) || [];
  const views = ids.map((id) => ents && ents[id]).filter(Boolean);
  const live = views.filter((v) => !isDead(v));
  const dim = views.some((v) => v.attrs && v.attrs.caps && v.attrs.caps.dim);
  if (!live.length) return { id: gang && gang.id, domain: 'light', state: 'unavailable', attrs: { caps: { dim }, brightness: 0 } };
  const on = live.filter((v) => v.state === 'on');
  const bri = on.filter((v) => v.attrs && v.attrs.caps && v.attrs.caps.dim && Number(v.attrs.brightness) > 0);
  const brightness = bri.length ? Math.round(bri.reduce((s, v) => s + Number(v.attrs.brightness), 0) / bri.length) : (on.length ? 255 : 0);
  return { id: gang && gang.id, domain: 'light', state: on.length ? 'on' : 'off', attrs: { caps: { dim }, brightness } };
}
