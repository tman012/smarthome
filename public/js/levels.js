import { clamp } from './util.js';

export const TIMING = { brightnessThrottleMs: 150, setpointDebounceMs: 700 };

export const pctOf = (brightness) => Math.round((Number(brightness == null ? 255 : brightness) / 255) * 100);

// Nearest speed the fan can actually run at, from percentage_step; never below the first step.
export function snapPct(p, step) {
  const s = Number(step) > 0 ? Number(step) : 1;
  return clamp(Math.round(Math.max(1, Math.round(p / s)) * s), 1, 100);
}
