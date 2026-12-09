// v2.9.217: movie Details as a floating blue-glass modal on the app-wide background (--app-bg, or the uploaded App Background). The movie's
// backdrop shows only inside the modal's right side, fading into the glass. Poster on the left; title, year / rating / runtime, ratings with
// icons, genre pills, plot, button row (Watch, Trailer, Info, Reviews) and Plex quality badges beside it; a circular close at the modal's
// top right; a photos-only cast row (actors only, at most 8) along the bottom.
const STAR = '<svg class="dm-ri star" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3L12 17.3l-5.7 3 1.1-6.3L2.8 9.5l6.4-.9z" fill="#F5C518"/></svg>';
const tomato = (fresh) => `<svg class="dm-ri" viewBox="0 0 24 24" aria-hidden="true">${fresh !== false
  ? '<path d="M7.6 5.2c1.4-.9 3-.6 4.4.6 1.4-1.2 3-1.5 4.4-.6-.9.5-1.6 1-2 1.7 3 .6 5.1 3.1 5.1 6.3 0 4.1-3.4 7.3-7.5 7.3s-7.5-3.2-7.5-7.3c0-3.2 2.1-5.7 5.1-6.3-.4-.7-1.1-1.2-2-1.7z" fill="#FA320A"/><path d="M12 6.4c-.5-1.5-1.6-2.6-3.3-3.1 1.5-.6 3-.3 4 .8l-.3-1.6c.9.5 1.4 1.3 1.5 2.3.8-.9 2-1.3 3.3-1.1-1.2.8-2 1.7-2.3 2.8-1-.4-2-.4-2.9-.1z" fill="#3DB54A"/>'
  : '<path d="M4.2 9.6 7.6 9l1-3 2.4 2.5 3-2 .5 3.4 4 .6-2 2.9 2.4 2.9-3.9.6-.5 3.4-2.5-2-2.5 2.4-1-3-3.4-.5 2-2.9z" fill="#5BD64B"/>'}</svg>`;
const popcorn = (up) => `<svg class="dm-ri" viewBox="0 0 24 24" aria-hidden="true">${up !== false
  ? '<path d="M5.6 9.6h12.8l-1.7 11.6H7.3z" fill="#F4F1EA"/><path d="M9.2 9.6 8.6 21.2M12 9.6v11.6M14.8 9.6l.6 11.6" stroke="#E0322B" stroke-width="1.7"/><circle cx="7.6" cy="7.4" r="2.7" fill="#FFD75A"/><circle cx="12" cy="5.6" r="3.1" fill="#FFE58A"/><circle cx="16.4" cy="7.4" r="2.7" fill="#FFD75A"/>'
  : '<g transform="rotate(-14 12 14)"><path d="M5.6 9.6h12.8l-1.7 11.6H7.3z" fill="#F4F1EA"/><path d="M9.2 9.6 8.6 21.2M12 9.6v11.6M14.8 9.6l.6 11.6" stroke="#5BD64B" stroke-width="1.7"/></g><circle cx="5.4" cy="20.4" r="1.5" fill="#FFE58A"/><circle cx="18.8" cy="20.8" r="1.3" fill="#FFE58A"/>'}</svg>`;

export function detailsRefHtml(m, { esc, ic, withW }) {
  const bg = (u, w) => (u ? `background-image:url('${esc(withW(u, w))}')` : '');
  const meta = [];
  if (m.year) meta.push(`<span>${esc(String(m.year))}</span>`);
  if (m.rating) meta.push(`<span>${esc(m.rating)}</span>`);
  if (m.runtime) { const h = Math.floor(m.runtime / 60); const mm = m.runtime % 60; meta.push(`<span>${h ? `${h}h ` : ''}${mm}m</span>`); }
  const r = m.ratings || {};
  const rates = [];
  if (r.imdb && r.imdb.score != null) rates.push(`<span class="dm-rate">${STAR}<b>${esc(Number(r.imdb.score).toFixed(1))}</b></span>`);
  if (r.rtc && r.rtc.score != null) rates.push(`<span class="dm-rate">${tomato(r.rtc.fresh)}<b>${Math.round(r.rtc.score)}%</b></span>`);
  if (r.rta && r.rta.score != null) rates.push(`<span class="dm-rate">${popcorn(r.rta.upright)}<b>${Math.round(r.rta.score)}%</b></span>`);
  const genres = (m.genres || []).slice(0, 3).map((g) => `<span class="dm-genre">${esc(g)}</span>`).join('');
  const q = m.quality || {};
  const dd = '<svg viewBox="0 0 24 16" aria-hidden="true"><path d="M2 2h4.5a6 6 0 0 1 0 12H2zM22 2h-4.5a6 6 0 0 0 0 12H22z" fill="currentColor"/></svg>';
  const bd = [];
  if (q.uhd) bd.push('<span class="dm-bdg k">4K</span>');
  if (q.dv) bd.push(`<span class="dm-bdg">${dd}Dolby Vision</span>`);
  else if (q.hdr) bd.push('<span class="dm-bdg">HDR</span>');
  if (q.atmos) bd.push(`<span class="dm-bdg">${dd}Dolby Atmos</span>`);
  const poster = withW(m.poster, 342);
  const people = (m.cast || []).filter((p) => p && p.name && !p.job && typeof p.photo === 'string' && p.photo.startsWith('/api/')).slice(0, 8);
  const cast = people.map((p) => `<div class="dm-person"><img class="dm-face" src="${esc(p.photo)}" alt=""></div>`).join('');
  return `<div class="mv-page dm-page">
    <section class="dm-modal">
      <div class="dm-art" style="${bg(m.backdrop, 1280)}"></div>
      <div class="dm-tint"></div>
      <button type="button" class="dm-x" data-back aria-label="Close">${ic('x')}</button>
      <div class="dm-main">
        ${poster ? `<div class="dm-poster" style="${bg(poster, 342)}"></div>` : ''}
        <div class="dm-info">
          <h2 class="dm-title" data-fit>${esc(m.title)}</h2>
          ${meta.length ? `<div class="dm-meta">${meta.join('<i class="dm-dot">•</i>')}</div>` : ''}
          ${rates.length ? `<div class="dm-rates">${rates.join('<i class="dm-sep"></i>')}</div>` : ''}
          ${genres ? `<div class="dm-genres">${genres}</div>` : ''}
          ${m.summary ? `<p class="dm-plot">${esc(m.summary)}</p>` : ''}
          <div class="dm-acts">
            <button type="button" class="dm-btn pri" data-play="${esc(m.rk)}">${ic('play')}<span>Watch</span></button>
            ${m.plexTrailer ? `<button type="button" class="dm-btn" data-trailer="${esc(m.plexTrailer || '')}">${ic('trailer')}<span>Trailer</span></button>` : ''}
            <button type="button" class="dm-btn rnd" data-info aria-label="Info">${ic('info')}</button>
            <button type="button" class="dm-btn rnd" data-reviews aria-label="Reviews">${ic('star')}</button>
          </div>
          ${bd.length ? `<div class="dm-bdgs">${bd.join('')}</div>` : ''}
        </div>
      </div>
      ${cast ? `<section class="dm-cast"><div class="dm-people">${cast}</div></section>` : ''}
    </section>
  </div>`;
}

// Hide cast members whose photo fails to load (inline onerror is blocked by the app's CSP), so no empty tiles show.
export function dropBlankCast(root) {
  root.querySelectorAll('img.dm-face').forEach((img) => {
    const drop = () => { const p = img.closest('.dm-person'); if (p) p.remove(); };
    if (img.complete) { if (!img.naturalWidth) drop(); } else img.addEventListener('error', drop, { once: true });
  });
  fitPlot(root);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => fitPlot(root));
  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (root.isConnected) fitPlot(root); });
}

// A plot longer than its space is trimmed to whole lines (never a sliced line) and ends with an ellipsis; the Info pop-up has the full plot.
export function fitPlot(root) {
  root.querySelectorAll('.dm-plot').forEach((el) => {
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
