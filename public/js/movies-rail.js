// Movies landing rails (v2.9.204): every rail shows up to 10 movies, then a View All tile that opens the same page as the header's View All link.
export const RAIL_MAX = 10;

// railHtml({ title, items, key, progress, esc, ic, card }) -> the <section> markup for one rail ('' when the rail is empty).
export function railHtml({ title, items, key, progress = true, esc, ic, card }) {
  if (!items || !items.length) return '';
  const shown = items.slice(0, RAIL_MAX);
  const more = `<button type="button" class="mv-card mv-more" data-all="${esc(key)}" aria-label="View All ${esc(title)}">
    <span class="mv-more-ic">${ic('chev')}</span><span class="mv-more-tx">View All</span></button>`;
  return `<section class="mv-row" data-rail="${esc(key)}"><header><h3>${esc(title)}</h3><button type="button" class="mv-all" data-all="${esc(key)}">View All${ic('chev')}</button></header>
    <div class="mv-cards">${shown.map((it) => card(it, { progress })).join('')}${more}</div></section>`;
}
