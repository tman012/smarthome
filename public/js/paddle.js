import { snapPct, pctOf } from './levels.js';
import { clamp } from './util.js';

// What a paddle and its slider mean, as pure functions (no DOM, no network). The slider reads 0..1 from the bottom of the track.
// A light slider's bottom is 1% (never off). A fan slider's bottom is the lowest named speed (never off). Off is the paddle itself.

export const FAN_SPEEDS = ['low', 'medium', 'medium_high', 'high'];
export const FAN_LABELS = { low: 'LOW', medium: 'MED', medium_high: 'MED HI', high: 'HIGH' };
const LEGACY_SPEEDS = ['off', 'low', 'medium', 'high'];

const alias = {
  off: 'off', low: 'low', med: 'medium', medium: 'medium',
  mhi: 'medium_high', 'med hi': 'medium_high', 'med_hi': 'medium_high',
  medhi: 'medium_high', 'medium high': 'medium_high', medium_high: 'medium_high',
  hi: 'high', high: 'high',
};

const canon = (n) => alias[String(n || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')] || String(n || '').trim();
const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

// Names a rooms.json list asked for, minus Off. The legacy Off/Low/Medium/High list is treated as "use the fan's own steps".
export function requestedSpeeds(names) {
  if (!names || !names.length) return null;
  if (sameList(names, LEGACY_SPEEDS) || sameList(names, FAN_SPEEDS)) return null;
  const out = names.map(canon).filter((n) => n && n !== 'off');
  return out.length ? out : null;
}

const labelOf = (n) => FAN_LABELS[n] || String(n).replace(/_/g, ' ').toUpperCase();

// How many named speeds a fan with `nSteps` can honestly show, and the labels from lowest to highest.
export function speedNamesFor(nSteps, want) {
  if (want && want.length) return want;
  const n = Math.max(1, Math.round(Number(nSteps) || 1));
  if (n >= 4) return FAN_SPEEDS.slice();
  if (n === 3) return ['low', 'medium', 'high'];
  if (n === 2) return ['low', 'high'];
  return ['high'];
}

// The stops of a fan slider, bottom to top: Low, Medium, Medium High and High as speeds (snapped to the fan's own step) or,
// for a fan with only preset modes, the first presets in order. A fan with neither, or only one stop, has no slider (null).
export function fanStops(v, names = null) {
  const a = (v && v.attrs) || {};
  const caps = a.caps || {};
  const want = requestedSpeeds(names);
  const presets = Array.isArray(a.preset_modes) ? a.preset_modes.filter((p) => typeof p === 'string') : [];
  const stops = [];
  if (caps.speed || (!v && !presets.length)) {
    const step = Number(a.percentage_step) > 0 ? Number(a.percentage_step) : 1;
    const nSteps = Math.max(1, Math.round(100 / step));
    const labels = speedNamesFor(nSteps, want);
    for (let i = 0; i < labels.length; i++) {
      const n = labels[i];
      const share = (i + 1) / labels.length;
      const pct = (i === labels.length - 1) ? 100 : snapPct(share * 100, step);
      stops.push({ name: n, pct, label: labelOf(n) });
    }
  } else if (presets.length) {
    const named = presets.filter((p) => p !== 'auto');
    const list = want && want.length ? want : (named.length ? named : presets);
    for (const p of list.slice(0, 4)) {
      const key = canon(p);
      stops.push({ name: key, preset: want ? undefined : p, label: want ? labelOf(key) : String(p).toUpperCase(), ...(want ? {} : {}) });
      if (want) {
        // Custom speed names on a preset-only fan still set a preset if one matches; otherwise they cannot be sent as a percentage.
        const match = (named.length ? named : presets).find((x) => canon(x) === key || String(x).toLowerCase() === String(p).toLowerCase());
        if (match) stops[stops.length - 1].preset = match;
      }
    }
  }
  return stops.length >= 2 ? stops : null;
}

export const isDead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';

// Where a device sits on its slider: a light's brightness percent (0 when off), a fan's stop index (0 is the lowest speed, and also
// where the knob rests when the fan is off).
export function levelOf(gang, v) {
  if (isDead(v) || v.state !== 'on') return 0;
  if (gang.kind === 'switch') return 1;
  if (gang.kind === 'light') return Math.max(1, pctOf(v.attrs.brightness));
  const stops = fanStops(v, gang.speeds);
  if (!stops) return 0;
  const a = v.attrs || {};
  const preset = typeof a.preset_mode === 'string' ? stops.findIndex((s) => s.preset === a.preset_mode) : -1;
  if (preset >= 0) return preset;
  const pct = Number(a.percentage);
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  let best = 0;
  let bestD = Infinity;
  stops.forEach((s, i) => {
    if (s.pct == null) return;
    const d = Math.abs(s.pct - pct);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

export const stopCount = (gang, v) => (gang.kind === 'fan' ? (fanStops(v, gang.speeds) || []).length : 0);

// Level -> 0..1 along the track. A light at 1% sits just above empty; off (level 0) is empty at the bottom.
export function fracOf(gang, v, level) {
  if (gang.kind === 'light') return clamp(level, 0, 100) / 100;
  const n = stopCount(gang, v);
  return n > 1 ? clamp(level, 0, n - 1) / (n - 1) : 0;
}

// 0..1 along the track -> a level. The bottom of a light track is 1 percent (never off). A fan snaps to the nearest named speed
// (the bottom is the lowest speed, never off).
export function levelAt(gang, v, frac) {
  const f = clamp(frac, 0, 1);
  if (gang.kind === 'light') return Math.max(1, Math.round(f * 100));
  const n = stopCount(gang, v);
  return n > 1 ? Math.round(f * (n - 1)) : 0;
}

// The service call that puts a device at `level`. For a light, 0 (the paddle, not the slider) turns it off; anything above turns it
// on at that percent. For a fan, every slider level is a speed; Off is not a stop.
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
  const s = stops && stops[clamp(level, 0, (stops ? stops.length : 1) - 1)];
  if (!s) return { domain: 'fan', service: 'turn_on', data: {}, optimistic: { state: 'on' } };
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

// Tight ice-blue LED variables for the in-paddle readout. `frac` is 0..1 of the level; off is a faint unlit ghost (CSS).
export function ledVars(frac, on) {
  if (!on) return { '--led-core': '#6a7178', '--led-glow': 'transparent', '--core-blur': '0px', '--halo': '0px' };
  const t = 0.55 + 0.45 * Math.sqrt(Math.max(0.02, clamp(frac, 0, 1)));
  const r = Math.round(170 + (247 - 170) * t);
  const g = Math.round(210 + (252 - 210) * t);
  const b = Math.round(240 + (255 - 240) * t);
  const glowA = (0.70 + 0.22 * t).toFixed(2);
  const coreBlur = (0.8 + 0.6 * t).toFixed(1);
  const halo = (2.0 + 1.2 * t).toFixed(1);
  return {
    '--led-core': `rgb(${r},${g},${b})`,
    '--led-glow': `rgba(56,150,255,${glowA})`,
    '--core-blur': `${coreBlur}px`,
    '--halo': `${halo}px`,
  };
}

// D5 paddle readout: medium blue digit core, white glowing outline and a tight white halo.
export function d5LedVars(frac, on) {
  if (!on) {
    return {
      '--led-core': '#5e656c', '--led-glow': 'transparent',
      '--core-blur': '0px', '--halo': '0px',
      '--stroke': '0px', '--stroke-sm': '0px', '--under': '0px',
    };
  }
  const t = 0.55 + 0.45 * Math.sqrt(Math.max(0.02, clamp(frac, 0, 1)));
  const r = Math.round(36 + 18 * t);
  const g = Math.round(108 + 36 * t);
  const b = Math.round(228 + 20 * t);
  const glowA = (0.88 + 0.12 * t).toFixed(2);
  const coreBlur = (1.8 + 0.8 * t).toFixed(1);
  const halo = (6.0 + 2.4 * t).toFixed(1);
  const stroke = (1.05 + 0.2 * t).toFixed(2);
  const strokeSm = (0.85 + 0.15 * t).toFixed(2);
  const under = (2.0 + 0.3 * t).toFixed(2);
  return {
    '--led-core': `rgb(${r},${g},${b})`,
    '--led-glow': `rgba(255,255,255,${glowA})`,
    '--core-blur': `${coreBlur}px`,
    '--halo': `${halo}px`,
    '--stroke': `${stroke}px`,
    '--stroke-sm': `${strokeSm}px`,
    '--under': `${under}px`,
  };
}

function ghostLightPct(v) {
  const b = v && v.attrs && Number(v.attrs.brightness);
  if (!Number.isFinite(b) || b <= 0) return null;
  return Math.max(1, pctOf(b));
}

function ghostFanIndex(v, stops) {
  const a = (v && v.attrs) || {};
  if (typeof a.preset_mode === 'string') {
    const i = stops.findIndex((s) => s.preset === a.preset_mode);
    if (i >= 0) return i;
  }
  const pct = Number(a.percentage);
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  let best = 0;
  let bestD = Infinity;
  stops.forEach((s, i) => {
    if (s.pct == null) return;
    const d = Math.abs(s.pct - pct);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

// What the in-paddle LED should read. When `level` is passed (a live drag), that value is shown. When off, a faint ghost of the
// last brightness or speed is used when Home Assistant still has it.
export function readoutOf(gang, v, level = null) {
  const on = !!(v && v.state === 'on' && !isDead(v));
  if (gang.kind === 'light') {
    const pct = level != null ? clamp(Math.round(level), 1, 100) : (on ? Math.max(1, pctOf(v.attrs && v.attrs.brightness)) : ghostLightPct(v));
    if (pct == null) return { on, kind: 'pct', text: '', unit: '%', frac: 0 };
    const shownOn = on || level != null;
    return { on: shownOn && on, kind: 'pct', text: String(pct), unit: '%', frac: pct / 100, level: pct };
  }
  if (gang.kind === 'fan') {
    const stops = fanStops(v, gang.speeds);
    if (!stops) return { on: false, kind: 'word', text: '', unit: '', frac: 0 };
    const i = level != null
      ? clamp(Math.round(level), 0, stops.length - 1)
      : (on ? levelOf(gang, v) : ghostFanIndex(v, stops));
    const s = stops[i] || stops[0];
    const frac = s.pct ? s.pct / 100 : (i + 1) / stops.length;
    return { on, kind: 'word', text: s.label || labelOf(s.name), unit: '', frac, level: i };
  }
  return { on: false, kind: 'pct', text: '', unit: '', frac: 0 };
}
