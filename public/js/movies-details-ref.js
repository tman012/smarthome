// MOCKUP ONLY (not deployed): reference-style Movie details. Blurred, darkened backdrop with a warm glow from the art on the right;
// left column with title, meta line, 2-line plot and the button row; tall poster on the right; Cast row of 8 cards at the bottom.
export function detailsRefHtml(m, { esc, ic, withW }) {
  const poster = withW(m.poster, 342) || withW(m.backdrop, 780);
  const bd = withW(m.backdrop, 1280) || poster;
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
        ${m.plexTrailer !== '' ? `<button type="button" class="dr-btn" data-trailer="${esc(m.plexTrailer || '')}">${ic('trailer')}<span>Trailer</span></button>` : ''}
        <button type="button" class="dr-btn" data-info>${ic('info')}<span>Info</span></button>
        <button type="button" class="dr-btn" data-reviews>${ic('star')}<span>Reviews</span></button>
      </div>
      <img class="dr-poster" src="${esc(poster)}" alt="">
    </div>
    ${cast ? `<section class="dr-cast"><h3>Cast</h3><div class="dr-people">${cast}</div></section>` : ''}
  </div>`;
}

// MOCKUP ONLY: hide cast members whose photo fails to load (inline onerror is blocked by the app's CSP), so no empty tiles show.
export function dropBlankCast(root) {
  root.querySelectorAll('img.dr-face').forEach((img) => {
    const drop = () => { const p = img.closest('.dr-person'); if (p) p.remove(); };
    if (img.complete) { if (!img.naturalWidth) drop(); } else img.addEventListener('error', drop, { once: true });
  });
}
