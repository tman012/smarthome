import { GLYPH } from './icons.js';

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// What a TV's screen shows when it has no picture: the app's own mark and name (VLC, NostalgiaTV, Live TV), so a card is never blank.
// It sits under the picture, which covers it once it has loaded.
export const tileHtml = (c) => `<div class="tvc-tile"><span class="ic"><i class="tvc-ab ${esc(c.ab || 'tv')}"></i></span>${c.app ? `<b>${esc(c.app)}</b>` : ''}</div>`;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Material Symbols Rounded glyph; the font's optical size axis starts at 20.
export function ms(name, size = 24, fill = 1) {
  const g = GLYPH[name] || '';
  return `<span class="ms" aria-hidden="true" style="font-variation-settings:'FILL' ${fill},'opsz' ${clamp(size, 20, 28)};font-size:calc(${size}px * var(--k, 1))">${g}</span>`;
}
