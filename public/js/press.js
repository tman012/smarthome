// A pressed state on the first frame. Chrome sets :active for touch only after a short delay, so a pointerdown handler marks
// the control itself with data-pr (the CSS styles it exactly like :active). The mark comes off on release, cancel, scroll, or
// when the finger moves past the tap slop, so a scroll or drag never looks like a press and never becomes a tap.
const PRESSABLE = [
  '.tz', '.hb', '.hm-b', '.tp', '.hc', '.sx', '.ball', '.rb', '.pill-btn', '.pp', '.au-go', '.au-rb', '.sheet.audio .chip',
  '.ptb', '.sr-main', '.mb', '.po', '.mn-room', '.tb', '.npo-room', '.nb', '.nr', '.rm', '.strip .cm', '.mi', 'button.md-ep',
  '.xpw', '.xc', '.xt', '.xpre', '.xpk', '.tvr-b', '.tvc', '.rtv-card', '.sheet.mu button', '.sheet.mu [role="button"]', '.mh-page button', '.shw-ep', '.dm-page button', '.ml-landing button', '.mv-grid .ml-card', '.sp-root button',
].join(',');
const SLOP = 8;

let held = null;
let x0 = 0;
let y0 = 0;

function release() {
  if (!held) return;
  held.removeAttribute('data-pr');
  held = null;
}

export function initPress() {
  document.addEventListener('pointerdown', (e) => {
    release();
    if (!e.isPrimary || e.button > 0 || !e.target.closest) return;
    const el = e.target.closest(PRESSABLE);
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    held = el;
    x0 = e.clientX;
    y0 = e.clientY;
    el.setAttribute('data-pr', '');
  }, { capture: true, passive: true });
  document.addEventListener('pointermove', (e) => {
    if (held && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > SLOP) release();
  }, { passive: true });
  for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu', 'blur']) document.addEventListener(type, release, { capture: true, passive: true });
  document.addEventListener('scroll', release, { capture: true, passive: true });
}
