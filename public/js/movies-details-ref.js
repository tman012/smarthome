// v2.9.214: reference-style Movie details on the app-wide blue background (no backdrop, no poster): left column with the title, meta line,
// the full plot and the button row (Watch, Trailer, Info, Reviews); Cast row of up to 8 cards at the bottom (no cast without a photo).
export function detailsRefHtml(m, { esc, ic, withW }) {
  const parts = [];
  if (m.rating) parts.push(`<span class="dr-badge">${esc(m.rating)}</span>`);
  if (m.year) parts.push(`<span>${esc(String(m.year))}</span>`);
  if (m.runtime) { const h = Math.floor(m.runtime / 60); const mm = m.runtime % 60; parts.push(`<span>${h ? `${h}h ` : ''}${mm}m</span>`); }
  const g = (m.genres || []).slice(0, 2);
  if (g.length) parts.push(`<span>${esc(g.join(' / '))}</span>`);
  const meta = parts.join('<i class="dr-dot">·</i>');
  const people = (m.cast || []).filter((p) => p && p.name && typeof p.photo === 'string' && p.photo.startsWith('/api/') && !p.job).slice(0, 8);
  const cast = people.map((p) => {
    const photo = p.photo;
    return `<div class="dr-person"><img class="dr-face" src="${esc(photo)}" alt=""><b>${esc(p.name)}</b>${p.role ? `<em>${esc(p.role)}</em>` : ''}</div>`;
  }).join('');
  return `<div class="mv-page dr-page">
    <button type="button" class="mv-round dr-back" data-back aria-label="Back">${ic('back')}</button>
    <span class="dr-kicker">MOVIES</span>
    <div class="dr-left">
      <h2 class="mv-caps dr-title" data-fit>${esc(m.title)}</h2>
      <div class="dr-meta">${meta}</div>
      ${m.summary ? `<p class="dr-plot">${esc(m.summary)}</p>` : ''}
      <div class="dr-acts">
        <button type="button" class="dr-btn pri" data-play="${esc(m.rk)}">${ic('play')}<span>Watch</span></button>
        ${m.plexTrailer ? `<button type="button" class="dr-btn" data-trailer="${esc(m.plexTrailer || '')}">${ic('trailer')}<span>Trailer</span></button>` : ''}
        <button type="button" class="dr-btn" data-info>${ic('info')}<span>Info</span></button>
        <button type="button" class="dr-btn" data-reviews>${ic('star')}<span>Reviews</span></button>
      </div>
    </div>
    ${cast ? `<section class="dr-cast"><h3>Cast</h3><div class="dr-people">${cast}</div></section>` : ''}
  </div>`;
}

// Hide cast members whose photo fails to load (inline onerror is blocked by the app's CSP), so no empty tiles show.
export function dropBlankCast(root) {
  root.querySelectorAll('img.dr-face').forEach((img) => {
    const drop = () => { const p = img.closest('.dr-person'); if (p) p.remove(); };
    if (img.complete) { if (!img.naturalWidth) drop(); } else img.addEventListener('error', drop, { once: true });
  });
  fitPlot(root);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => fitPlot(root));
  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (root.isConnected) fitPlot(root); });
}

// A plot longer than its space is trimmed to whole lines (never a sliced line) and ends with an ellipsis; the Info pop-up has the full plot.
export function fitPlot(root) {
  root.querySelectorAll('.dr-plot').forEach((el) => {
    if (el.dataset.full == null) el.dataset.full = el.textContent;
    const full = el.dataset.full;
    el.textContent = full;
    el.classList.remove('cut');
    const fits = () => el.scrollHeight <= el.clientHeight + 1;
    if (fits()) return;
    const words = full.split(/\s+/);
    let lo = 0; let hi = words.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      el.textContent = words.slice(0, mid).join(' ').replace(/[\s,;:.!?-]+$/, '') + '\u2026';
      if (fits()) lo = mid; else hi = mid - 1;
    }
    el.textContent = words.slice(0, lo).join(' ').replace(/[\s,;:.!?-]+$/, '') + '\u2026';
  });
}
