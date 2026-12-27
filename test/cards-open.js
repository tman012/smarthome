'use strict';
// v2.9.245: an open room starts with its controls hidden; a tap on the room's name (bottom middle) shows them. Tests written before that,
// which go straight to the controls, add this to their browser context: each time a room opens it taps the name once, as a person would.
const OPEN_CARDS = () => {
  let done = '';
  const tick = () => {
    const root = document.querySelector('.cp-root');
    if (!root) return;
    const sel = root.dataset.cpSel || '';
    if (!sel) { done = ''; return; }
    if (sel !== done && root.classList.contains('cards-off')) { const b = document.querySelector('[data-cards-show]'); if (b) { done = sel; b.click(); } }
  };
  new MutationObserver(tick).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'data-cp-sel'] });
};
module.exports = { OPEN_CARDS };
