import { esc } from './util.js';

// The room picker (v2.9.124), one look everywhere a TV room is chosen: Favorites' Party Mode, Watch and Shuffle on a show,
// movie or episode, and Live TV's Watch on TV. A header (the backdrop when there is one, the poster or logo, an action and
// what it plays), then one button per room: a cream icon square, the name, an arrow. The caller owns the layer and the clicks
// ([data-room] on each button).

const PATHS = {
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="m4 4 5 5"/>',
  show: '<rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m10.5 8.5 4 2-4 2z" fill="currentColor"/>',
  sofa: '<path d="M5 11V8.5A2.5 2.5 0 0 1 7.5 6h9A2.5 2.5 0 0 1 19 8.5V11"/><path d="M3 13a2 2 0 0 1 4 0v1.5h10V13a2 2 0 0 1 4 0v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M6 19v1.5M18 19v1.5"/>',
  tv: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8 20.5h8"/><path d="M12 16.5v4"/>',
  bed: '<path d="M2.5 19V6"/><path d="M2.5 15h19v4"/><path d="M21.5 15v-2.5a3 3 0 0 0-3-3H11V15"/><circle cx="6.75" cy="11.75" r="2"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  fav: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/>',
  unfav: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/><path d="M3.5 3.5l17 17"/>',
};
export const fxIc = (n, size = 24, cls = '') => `<svg class="fx-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[n]}</svg>`;
export const roomIcon = (name) => (/bed/i.test(name) ? 'bed' : /family|den|basement|lounge|play/i.test(name) ? 'sofa' : 'tv');
const initials = (n) => String(n || '').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

// art and poster are finished <img> markup from the caller (it knows which URLs are safe and how its pictures fade in)
export function heroHtml({ art = '', poster = '', mark = '', wide = false, short = false, meta = '' }) {
  return `<div class="fx-hero${short ? ' short' : ''}${art ? '' : ' noart'}"><span class="fx-art" data-fx-art>${art}</span><i class="fx-scrim"></i><span class="fx-poster${wide ? ' wide' : ''}">${poster && wide ? '' : `<b>${esc(initials(mark))}</b>`}${poster}</span><div class="fx-meta">${meta}</div></div>`;
}

export function roomPickHtml({ key = '', action, title = '', art = '', poster = '', wide = false, rooms, extra = () => '' }) {
  const meta = `<b class="fx-h">${esc(action)}</b>${title ? `<span class="fx-sub">${esc(title)}</span>` : ''}`;
  const rows = rooms.map((r) => `<button type="button" class="fx-room" data-room="${esc(r.id)}"${extra(r)}><span class="fx-chip">${fxIc(roomIcon(r.name))}</span><b>${esc(r.name)}</b>${fxIc('chev', 22, 'fx-chev')}</button>`).join('');
  return `<div class="fx-card fx-pick" data-rk="${esc(key)}">${heroHtml({ art, poster, mark: title, wide, short: true, meta })}<div class="fx-rooms">${rows}</div></div>`;
}
