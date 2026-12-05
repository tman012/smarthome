// v2.9.184: the selected sidebar nav highlight. Defaults and CSS variables must match
// cleanTheme in lib/settings.js.
export const THEME_DEFAULTS = {
  color: '#8EC4F0',
  fill: 28,
  outline: true,
  glow: false,
};

export const THEME_SWATCHES = [
  { color: '#8EC4F0', name: 'Light blue' },
  { color: '#5BA3E0', name: 'Sky' },
  { color: '#B9E0F2', name: 'Ice' },
  { color: '#F6D78B', name: 'Gold' },
  { color: '#F2E6C8', name: 'Ivory' },
  { color: '#9DCCB0', name: 'Sage' },
  { color: '#C4B5E8', name: 'Lilac' },
  { color: '#E8B4C4', name: 'Blush' },
];

const HEX = /^#([0-9a-fA-F]{6})$/;

export function hexRgb(hex) {
  const m = HEX.exec(String(hex || ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function normalizeTheme(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const m = HEX.exec(String(src.color || ''));
  const color = m ? `#${m[1].toUpperCase()}` : THEME_DEFAULTS.color;
  const fillN = Number(src.fill);
  const fill = Number.isFinite(fillN) ? Math.min(100, Math.max(0, Math.round(fillN))) : THEME_DEFAULTS.fill;
  return {
    color,
    fill,
    outline: src.outline !== false,
    glow: src.glow === true,
  };
}

export function applyTheme(raw) {
  const t = normalizeTheme(raw);
  const rgb = hexRgb(t.color) || hexRgb(THEME_DEFAULTS.color);
  const root = document.documentElement;
  const fill = t.fill / 100;
  root.style.setProperty('--cp-sel-rgb', rgb.join(', '));
  root.style.setProperty('--cp-sel-hex', t.color);
  root.style.setProperty('--cp-sel-fill', String(fill));
  root.style.setProperty('--cp-sel-fill-lo', String(Math.round(fill * 45) / 100));
  root.style.setProperty('--cp-sel-line', t.outline ? '0.85' : '0');
  root.style.setProperty('--cp-sel-glow', t.glow ? '0.32' : '0');
  return t;
}

export function themeFromSettings(settings) {
  const theme = settings && settings.theme && typeof settings.theme === 'object' ? settings.theme : {};
  return normalizeTheme(theme.selector);
}
