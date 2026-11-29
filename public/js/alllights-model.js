import { gangsOf } from './rooms.js';
import { roomLayout } from './xmas-model.js';

// All Lights: which lights a room's tiles list, and what the color picker means for each. Pure: no DOM, no store, no network.

const HOLIDAY_RE = /christmas|xmas|holiday|holliday|wreath|garland/i;
const STRIP_RE = /strip|cabinet|segment|gradient|tape|under|\btv\b|backlight/i;

// The Christmas Lights room's own entities (every section) are never tiles.
export function christmasIds(entities = {}, cfg = {}) {
  const lay = roomLayout(entities, cfg || {});
  const out = new Set();
  for (const k of ['outdoor', 'indoor', 'outSw', 'inSw']) for (const c of lay[k]) out.add(c.id);
  return out;
}

export const iconKind = (id, label) => (STRIP_RE.test(`${label || ''} ${String(id).split('.')[1] || ''}`) ? 'strip' : 'bulb');

// Every light on the room's plate today (its switches, Settings applied), minus the Christmas lights. -> [{ id, label, icon }]
export function tileLights(room, entities, christmasCfg) {
  if (!room) return [];
  const xmas = christmasIds(entities, christmasCfg);
  return gangsOf(room, entities)
    .filter((g) => g.kind === 'light')
    .filter((g) => { const v = entities[g.id]; return !xmas.has(g.id) && !HOLIDAY_RE.test(`${g.id} ${(v && (v.full || v.name)) || ''}`); })
    .map((g) => ({ id: g.id, label: g.label, icon: iconKind(g.id, g.label) }));
}

// ---- the picker -------------------------------------------------------------------------------------------------------------

const caps = (v) => (v && v.attrs && v.attrs.caps) || {};

// 'full' (color and/or white, plus brightness), 'bri' (brightness only) or 'none' (on/off only, or not there): none does not open.
export function pickerKind(v) {
  if (!v || v.state === 'unavailable' || v.state === 'unknown') return 'none';
  const c = caps(v);
  if (c.color || c.ct) return 'full';
  return c.dim ? 'bri' : 'none';
}

export const pickerModes = (v) => ({ color: !!caps(v).color, white: !!caps(v).ct });

// Opens on white when the light is in color temperature mode (or can only do white), else on the color wheel.
export function startMode(v) {
  const m = pickerModes(v);
  const cm = v && v.attrs && v.attrs.color_mode;
  if (m.white && (cm === 'color_temp' || !m.color)) return 'white';
  return m.color ? 'color' : 'white';
}

// The wheel has red at 330 degrees clockwise from the top (the Hue app's orientation); hue = clock angle + 30.
export const WHEEL_SKEW = 30;
const rad = (d) => (d * Math.PI) / 180;

// Hue 0..360 and saturation 0..100 -> a point as fractions (0..1) of the wheel's box.
export function hsToPoint(h, s) {
  const clock = rad((Number(h) || 0) - WHEEL_SKEW);
  const r = (Math.max(0, Math.min(100, Number(s) || 0)) / 100) * 0.5;
  return { x: 0.5 + r * Math.sin(clock), y: 0.5 - r * Math.cos(clock) };
}

// A point as -1..1 from the wheel's center (1 is the edge) -> [hue 0..359, saturation 0..100]. Past the edge stays on the edge.
export function pointToHs(nx, ny) {
  const r = Math.min(1, Math.hypot(nx, ny));
  const clock = (Math.atan2(nx, -ny) * 180) / Math.PI;
  return [(Math.round(clock + WHEEL_SKEW + 360) % 360), Math.round(r * 100)];
}

// Warm at the top of the white disc, cool at the bottom.
export const kelvinToFrac = (k, minK, maxK) => (maxK > minK ? Math.max(0, Math.min(1, (k - minK) / (maxK - minK))) : 0.5);
export const fracToKelvin = (f, minK, maxK) => Math.max(minK, Math.min(maxK, Math.round((minK + Math.max(0, Math.min(1, f)) * (maxK - minK)) / 50) * 50));
