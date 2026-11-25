import { esc } from './util.js';

const SVG = {
  close: '<path d="M6 6l12 12M18 6L6 18" />',
  plus: '<path d="M12 5v14M5 12h14" />',
  minus: '<path d="M5 12h14" />',
  swing: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4" />',
  cw: '<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" />',
  ccw: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5" />',
  play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />',
  prev: '<path d="M18.5 5.5v13l-9-6.5zM7 5H4.5v14H7z" fill="currentColor" stroke="none" />',
  next: '<path d="M5.5 5.5v13l9-6.5zM17 5h2.5v14H17z" fill="currentColor" stroke="none" />',
  backspace: '<path d="M21 6H9l-6 6 6 6h12zM13 10l4 4M17 10l-4 4" />',
  check: '<path d="M5.5 12.5l4.2 4.2L18.5 8" />',
  down: '<path d="M5.5 9.5l6.5 6.5 6.5-6.5" />',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5" />',
  search: '<circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" />',
  speaker: '<path d="M4 9.5v5h3.5l5 4v-13l-5 4z" fill="currentColor" stroke="none" /><path d="M16.2 9a4.2 4.2 0 0 1 0 6M18.8 6.4a8 8 0 0 1 0 11.2" />',
  shuffle: '<path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" fill="currentColor" stroke="none" />',
  repeat: '<path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" fill="currentColor" stroke="none" />',
  spotify: '<circle cx="12" cy="12" r="11" fill="currentColor" stroke="none" /><path d="M5.9 9.2c4.1-1.2 8.7-.9 12.5 1.3M6.6 12.5c3.4-1 7-.7 10 1.1M7.3 15.5c2.7-.8 5.4-.5 7.7.9" stroke="#14100b" stroke-width="1.7" />',
  quiet: '<path d="M6 9.5v5h3.5l5 4v-13l-5 4z" fill="currentColor" stroke="none" />',
};

export function svg(name, size = 22) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${SVG[name]}</svg>`;
}

// Both transport marks in one button; the button's data-m ('play' or 'pause') says which one shows, so a toggle never replaces a node.
export const playPauseIcons = (size = 22) => svg('play', size).replace('class="ic"', 'class="ic i-play"') + svg('pause', size).replace('class="ic"', 'class="ic i-pause"');

// The header every device popup shares: the device name, centered, and nothing else.
export const sheetHeader = (name) => `<header class="sh-head ctr"><b>${esc(name)}</b></header>`;

// The segmented row shared by the thermostat's modes and a fan's presets: one `.seg` of equal buttons, the selected one `.on`.
// items: [[key, label], ...]; attr: the data attribute that carries the key.
export const segButtons = (items, selected, attr) => items.map(([key, label]) => `<button type="button" ${attr}="${esc(key)}" class="${key === selected ? 'on' : ''}" aria-pressed="${key === selected}">${esc(label)}</button>`).join('');
export const segmented = (items, selected, attr, label) => `<div class="seg" ${attr}s role="group" aria-label="${esc(label)}">${segButtons(items, selected, attr)}</div>`;

// The on/off switch shared by device popups: unlabeled, centered below the slider and the secondary row.
export const toggleSwitch = (name) => `<div class="lt-top"><button type="button" class="tgl" data-power role="switch" aria-checked="false" aria-label="${esc(name)}"><span class="kb"></span></button></div>`;

export function paintToggle(btn, on, disabled = false) {
  btn.setAttribute('aria-checked', String(on));
  btn.classList.toggle('on', on);
  btn.disabled = disabled;
}

export const closeButton = () => `<button type="button" class="sx" data-close aria-label="Close">${svg('close', 18)}</button>`;

let active = null;
let replacing = false;

const FOCUSABLE = 'button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function sheetOpen() { return !!active; }

export function closeSheet(immediate = false) { if (active) active.close(immediate); }

// Opens one modal sheet. Closes on a tap outside, on any [data-close] control, and on Escape.
// opts: { cls, label, html, onClose }  ->  { el, scrim, close }
export function openSheet(opts) {
  if (active) { replacing = true; try { active.close(true); } finally { replacing = false; } }
  const prev = document.activeElement;
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const el = document.createElement('div');
  el.className = `sheet ${opts.cls || ''}`.trim();
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', opts.label || '');
  el.tabIndex = -1;
  if (opts.html) el.innerHTML = opts.html;
  scrim.append(el);
  document.body.append(scrim);
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => scrim.classList.add('in'));

  let closing = false;
  const finish = () => {
    if (opts.onClose) { try { opts.onClose(); } catch { /* sheet content already gone */ } }
    scrim.remove();
    document.removeEventListener('keydown', onKey, true);
    if (!document.querySelector('.scrim')) document.body.classList.remove('sheet-open');
    if (active === handle) active = null;
    document.dispatchEvent(new CustomEvent('sh:sheet-closed', { detail: { replaced: replacing } }));
    // Focus goes back where it was, unless another popup has opened in the meantime (it keeps focus).
    if (!active && prev && prev !== document.body && prev.isConnected && prev.focus) { try { prev.focus({ preventScroll: true }); } catch { /* not focusable */ } }
  };
  const close = (immediate) => {
    if (closing) { if (immediate) finish(); return; }
    closing = true;
    scrim.classList.remove('in');
    scrim.classList.add('out');
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (immediate || reduce) finish(); else setTimeout(finish, 110);
  };
  // A layer opened over the sheet (the Play To picker) sets handle.onEscape, which closes it and returns true, and handle.layer,
  // the element Tab is kept inside while it is open.
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (!(handle.onEscape && handle.onEscape())) close();
      return;
    }
    if (e.key !== 'Tab') return;
    const root = handle.layer && handle.layer.isConnected ? handle.layer : el;
    const items = [...root.querySelectorAll(FOCUSABLE)];
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0]; const last = items[items.length - 1];
    if (!root.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener('keydown', onKey, true);
  scrim.addEventListener('pointerdown', (e) => { scrim._inside = e.target !== scrim; });
  scrim.addEventListener('click', (e) => {
    const hit = e.target === scrim && !scrim._inside;
    scrim._inside = false;
    if (hit || (e.target.closest && e.target.closest('[data-close]'))) close();
  });
  const handle = { el, scrim, close, layer: null, onEscape: null };
  active = handle;
  el.focus({ preventScroll: true });
  return handle;
}
