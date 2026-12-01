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

export function svg(name, size = 22, sw = 2.4) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" aria-hidden="true">${SVG[name]}</svg>`;
}

export const playPauseIcons = (size = 22) => svg('play', size).replace('class="ic"', 'class="ic i-play"') + svg('pause', size).replace('class="ic"', 'class="ic i-pause"');

export const sheetHeader = (name) => `<header class="sh-head ctr"><b>${esc(name)}</b></header>`;

export const segButtons = (items, selected, attr) => items.map(([key, label]) => `<button type="button" ${attr}="${esc(key)}" class="${key === selected ? 'on' : ''}" aria-pressed="${key === selected}">${esc(label)}</button>`).join('');
export const segmented = (items, selected, attr, label) => `<div class="seg" ${attr}s role="group" aria-label="${esc(label)}">${segButtons(items, selected, attr)}</div>`;

export const toggleSwitch = (name) => `<div class="lt-top"><button type="button" class="tgl" data-power role="switch" aria-checked="false" aria-label="${esc(name)}"><span class="kb"></span></button></div>`;

export function paintToggle(btn, on, disabled = false) {
  btn.setAttribute('aria-checked', String(on));
  btn.classList.toggle('on', on);
  btn.disabled = disabled;
}

export const closeButton = () => `<button type="button" class="sx" data-close aria-label="Close">${svg('close', 18)}</button>`;

// The same back control on Video Home, the Home hub, and every full-screen card: large chevron, wide gap, Ember Bold caps.
// Pass an empty label for movie/show detail (chevron only, same size and position).
export function backRow(label, attrs = 'data-hub-back') {
  const text = label ? `<span>${esc(label)}</span>` : '';
  const aria = (!label && !/\baria-label=/.test(attrs)) ? ' aria-label="Back"' : '';
  return `<button type="button" class="hub-back" ${attrs}${aria}>${svg('back', 42, 2.9)}${text}</button>`;
}

export function setBackLabel(root, label) {
  const btn = root && (root.querySelector(':scope > [data-hub-back]') || root.querySelector('[data-hub-back]'));
  if (btn) {
    let span = btn.querySelector('span');
    if (label) {
      if (!span) {
        span = document.createElement('span');
        btn.appendChild(span);
      }
      span.textContent = label;
      if (btn.getAttribute('aria-label') === 'Back') btn.removeAttribute('aria-label');
    } else if (span) {
      span.remove();
      if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', 'Back');
    }
  }
  const sheet = root && (root.closest ? root.closest('.sheet') : root);
  if (sheet && sheet.setAttribute && label) sheet.setAttribute('aria-label', label);
}

export function bindBack(sheet, onBack) {
  const btn = sheet.el.querySelector('[data-hub-back]');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof onBack === 'function') onBack(e);
    else sheet.close();
  });
}

let active = null;
const stack = [];
let sleeping = [];
let replacing = false;

const FOCUSABLE = 'button:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PAGE_RE = /\b(hub|page|media|audio|cams|camview|climate|rooms|livetv|list)\b/;
const isPageOpts = (opts) => !!(opts && (opts.page || (opts.cls && PAGE_RE.test(opts.cls))));

export function sheetOpen() { return !!active; }

export function closeSheet(immediate = false) { if (active) active.close(immediate); }

function dropHandle(h) {
  try { if (h._onClose) h._onClose(); } catch { /* already gone */ }
  try { h.scrim.remove(); } catch { /* already gone */ }
  document.removeEventListener('keydown', h._onKey, true);
}

export function closeAllSheets(immediate = false) {
  for (const h of [...sleeping, ...stack]) dropHandle(h);
  sleeping = [];
  stack.length = 0;
  if (active) {
    const h = active;
    active = null;
    h.close(immediate);
  }
}

// Hide every open page without destroying it (the Game Day wrap sits on top, then Back wakes this stack).
export function sheetsSleeping() { return sleeping.length > 0; }

export function sleepSheets() {
  const all = [];
  if (active) all.push(active);
  while (stack.length) all.unshift(stack.shift());
  active = null;
  for (const h of all) {
    h.scrim.classList.remove('in');
    h.scrim.classList.add('under');
  }
  sleeping = all.concat(sleeping);
}

export function wakeSheets() {
  if (!sleeping.length) return false;
  const all = sleeping.splice(0);
  const top = all.pop();
  stack.push(...all);
  active = top;
  if (top) {
    top.scrim.classList.remove('under', 'out');
    requestAnimationFrame(() => top.scrim.classList.add('in'));
  }
  if (document.querySelector('.scrim')) document.body.classList.add('sheet-open');
  return true;
}

export function openSheet(opts) {
  const page = isPageOpts(opts);
  if (active && page && active.page) {
    document.removeEventListener('keydown', active._onKey, true);
    active.scrim.classList.add('under');
    active.scrim.classList.remove('in');
    stack.push(active);
    active = null;
  } else if (active) {
    replacing = true;
    try {
      for (const h of [...sleeping, ...stack]) dropHandle(h);
      sleeping = [];
      stack.length = 0;
      const cur = active;
      active = null;
      cur.close(true);
    } finally { replacing = false; }
  }
  const prev = document.activeElement;
  const scrim = document.createElement('div');
  scrim.className = page ? 'scrim page' : 'scrim';
  const el = document.createElement('div');
  el.className = `sheet ${opts.cls || ''}`.trim() + (page ? ' page' : '');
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
    if (active === handle) {
      active = stack.length ? stack.pop() : null;
      if (active) {
        if (active.scrim && active.scrim.isConnected) {
          document.addEventListener('keydown', active._onKey, true);
          active.scrim.classList.remove('under', 'out');
          requestAnimationFrame(() => active.scrim.classList.add('in'));
        } else {
          active = stack.length ? stack.pop() : null;
        }
      }
    } else {
      const i = stack.indexOf(handle);
      if (i >= 0) stack.splice(i, 1);
    }
    if (!document.querySelector('.scrim')) document.body.classList.remove('sheet-open');
    document.dispatchEvent(new CustomEvent('sh:sheet-closed', { detail: { replaced: replacing, remaining: !!active } }));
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
  function onKey(e) {
    if (active !== handle) return;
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
    if (e.target.closest && e.target.closest('[data-close]')) { close(); return; }
    // Full-screen pages have no "outside"; only small popups close on a scrim tap.
    if (page) return;
    const hit = e.target === scrim && !scrim._inside;
    scrim._inside = false;
    if (hit) close();
  });
  const handle = { el, scrim, close, layer: null, onEscape: null, page, _onClose: opts.onClose, _onKey: onKey };
  active = handle;
  el.focus({ preventScroll: true });
  return handle;
}
