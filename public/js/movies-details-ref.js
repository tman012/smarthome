// v2.9.225: movie Details, full-screen and cinematic. (v2.9.262: the title in Cinzel capitals instead of the logo; a much wider plot.) The first screen is the movie and nothing else: its backdrop edge to edge (melting into the app-wide
// background at the left and bottom), revealed only once fully decoded; the logo (or text title), one line of year / rating / runtime and
// the 4K / Dolby marks, ratings and genres, the plot trimmed to whole lines, and a white Watch (Resume from <time> once started) with
// Trailer, low on the left. Scrolling down: Cast (round photos with name and part), More Like This (Plex's similar titles in the library)
// and About (the full plot, director, and critics' quotes), reached with the centered More button or by scrolling. A round Back stays at the top left.
// v2.9.226: the real IMDb, Rotten Tomatoes (Fresh / Rotten) and Popcornmeter (upright / spilled) logos, from Luma's own images.
const logoImg = (file, cls, alt) => `<img class="dm-ri ${cls}" src="/img/ratings/${file}" alt="${alt}" width="48" height="24" decoding="async">`;
const IMDB = logoImg('imdb.png', 'imdb', 'IMDb');
const tomato = (fresh) => (fresh !== false ? logoImg('rt-fresh.png', 'rt', 'Rotten Tomatoes Fresh') : logoImg('rt-rotten.png', 'rt', 'Rotten Tomatoes Rotten'));
const popcorn = (up) => (up !== false ? logoImg('popcorn-up.png', 'pop', 'Popcornmeter upright') : logoImg('popcorn-down.png', 'pop down', 'Popcornmeter spilled'));
const DD = '<svg viewBox="0 0 24 16" aria-hidden="true"><path d="M2 2h4.5a6 6 0 0 1 0 12H2zM22 2h-4.5a6 6 0 0 0 0 12H22z" fill="currentColor"/></svg>';

// v2: pictures cached by the tablet before the server sized them (4K originals) are fetched again under a new address.
export const ART_V = '2';
export const artUrl = (u, w, withW) => { const x = withW(u, w); return x ? `${x}&v=${ART_V}` : ''; };
export const backdropOf = (m, withW) => artUrl(m && m.backdrop, 1280, withW);
export const logoOf = (m, withW) => artUrl(m && m.logo, 500, withW);

// IMDb, Rotten Tomatoes and Popcornmeter, each its real logo and score (also the Movies landing hero, v2.9.227).
export function rateCells(m, esc) {
  const r = (m && m.ratings) || {};
  const rates = [];
  if (r.imdb && r.imdb.score != null) rates.push(`<span class="dm-rate">${IMDB}<b>${esc(Number(r.imdb.score).toFixed(1))}</b></span>`);
  if (r.rtc && r.rtc.score != null) rates.push(`<span class="dm-rate">${tomato(r.rtc.fresh)}<b>${Math.round(r.rtc.score)}%</b></span>`);
  if (r.rta && r.rta.score != null) rates.push(`<span class="dm-rate">${popcorn(r.rta.upright)}<b>${Math.round(r.rta.score)}%</b></span>`);
  return rates;
}

// v2.9.243: the buttons. In the library: Watch (and the Plex trailer). Not in it (a TMDB title from Search): the movie gets Luma's
// Watchlist (Luma then looks for it on its own) and Sources (Luma's trackers: pick one to download); a show the same, through Luma's TV.
export function actsHtml(m, { esc, ic }) {
  if (m.rk) {
    return `<button type="button" class="dm-btn pri" data-play="${esc(m.rk)}">${ic('play')}<span data-watch>Watch</span></button>`
      + (m.plexTrailer ? `<button type="button" class="dm-btn" data-trailer="${esc(m.plexTrailer || '')}">${ic('trailer')}<span>Trailer</span></button>` : '');
  }
  if (m.kind === 'show') {
    // a show's Watchlist is Luma's TV: added with what to monitor, Luma then looks for those episodes; Sources is one season
    const lbl = m.inLuma ? 'In Watchlist' : 'Watchlist';
    return `<button type="button" class="dm-btn pri${m.inLuma ? ' on' : ''}" data-tvadd>${ic(m.inLuma ? 'check' : 'plus')}<span>${lbl}</span></button>`
      + `<button type="button" class="dm-btn" data-seasons>${ic('dl')}<span>Sources</span></button>`
      + (m.inLuma && m.monitorLabel ? `<span class="dm-notlib">${esc(m.monitorLabel)}</span>` : '');
  }
  return `<button type="button" class="dm-btn pri${m.inWatchlist ? ' on' : ''}" data-wl>${ic(m.inWatchlist ? 'check' : 'plus')}<span>${m.inWatchlist ? 'In Watchlist' : 'Watchlist'}</span></button>`
    + `<button type="button" class="dm-btn" data-sources>${ic('dl')}<span>Sources</span></button>`; // v2.9.257: no "Not in your library": + Watchlist says it
}

export function detailsRefHtml(m, { esc, ic, withW }) {
  const meta = [];
  if (m.year) meta.push(`<span>${esc(String(m.year))}</span>`);
  if (m.rating) meta.push(`<span class="dm-cert">${esc(m.rating)}</span>`);
  if (m.runtime) { const h = Math.floor(m.runtime / 60); const mm = m.runtime % 60; meta.push(`<span>${h ? `${h}h ` : ''}${mm}m</span>`); }
  const q = m.quality || {};
  const bd = [];
  if (q.uhd) bd.push('<span class="dm-bdg k">4K</span>');
  if (q.dv) bd.push(`<span class="dm-bdg">${DD}Vision</span>`);
  else if (q.hdr) bd.push('<span class="dm-bdg">HDR</span>');
  if (q.atmos) bd.push(`<span class="dm-bdg">${DD}Atmos</span>`);
  const rates = rateCells(m, esc);
  const genres = (m.genres || []).slice(0, 3).map((g) => esc(g)).join('<i class="dm-dot"></i>');
  const people = (m.cast || []).filter((p) => p && p.name && !p.job && typeof p.photo === 'string' && p.photo.startsWith('/api/')).slice(0, 12);
  const cast = people.map((p, i) => `<div class="dm-person" style="--i:${i}"><span class="dm-ph"><img class="dm-face" src="${esc(p.photo)}" alt="" decoding="async" loading="lazy"></span><b>${esc(p.name)}</b>${p.role ? `<small>${esc(p.role)}</small>` : ''}</div>`).join('');
  const director = (m.cast || []).filter((p) => p && p.job === 'Director').map((p) => esc(p.name)).slice(0, 2).join(', ');
  const quotes = (m.reviews || []).filter((v) => v && v.text).slice(0, 2).map((v) => `<blockquote class="dm-quote${v.fresh === true ? ' fresh' : v.fresh === false ? ' rotten' : ''}"><p>${esc(v.text)}</p><footer>${esc([v.critic, v.source].filter(Boolean).join(' · '))}</footer></blockquote>`).join('');
  const back = backdropOf(m, withW);
  // v2.9.262: no clear logo: the title in Cinzel capitals, the Where do you want to watch picker's face, sized to its length
  const tlen = String(m.title || '').length;
  const tsize = tlen <= 10 ? 'xl' : tlen <= 18 ? 'l' : tlen <= 30 ? 'm' : 's';
  return `<div class="mv-page dm-page">
    <div class="dm-scroll" data-dmscroll>
      <section class="dm-hero" aria-label="${esc(m.title)}">
        <div class="dm-art"${back ? ` data-src="${esc(back)}"` : ''}></div>
        <div class="dm-shade"></div>
        <div class="dm-info">
          <h2 class="dm-head"><span class="dm-title dm-cinzel ${tsize}">${esc(m.title)}</span></h2>
          ${meta.length || bd.length ? `<div class="dm-meta">${meta.join('<i class="dm-dot"></i>')}${bd.length ? `<span class="dm-bdgs">${bd.join('')}</span>` : ''}</div>` : ''}
          ${rates.length || genres ? `<div class="dm-line">${rates.length ? `<span class="dm-rates">${rates.join('')}</span>` : ''}${genres ? `<span class="dm-genres">${genres}</span>` : ''}</div>` : ''}
          ${m.summary ? `<p class="dm-plot">${esc(m.summary)}</p>` : ''}
          <div class="dm-acts">${actsHtml(m, { esc, ic })}</div>
        </div>
        <button type="button" class="dm-more" data-more aria-label="More about ${esc(m.title)}"><span>More</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </section>
      ${cast ? `<section class="dm-sec dm-first"><h3>Cast</h3><div class="dm-people">${cast}</div></section>` : ''}
      <section class="dm-sec dm-like" data-similar hidden><h3>More Like This</h3><div class="dm-posters" data-similar-row></div></section>
      ${m.summary || director || quotes ? `<section class="dm-sec dm-about"><h3>About</h3>
        <div class="dm-about-grid">
          <div>${m.tagline ? `<p class="dm-tag">${esc(m.tagline)}</p>` : ''}${m.summary ? `<p class="dm-full">${esc(m.summary)}</p>` : ''}
            ${director ? `<dl class="dm-facts"><dt>Director</dt><dd>${director}</dd>${(m.genres || []).length ? `<dt>Genres</dt><dd>${(m.genres || []).map((g) => esc(g)).join(', ')}</dd>` : ''}</dl>` : ''}</div>
          ${quotes ? `<div class="dm-quotes">${quotes}</div>` : ''}
        </div></section>` : ''}
    </div>
    <div class="dm-topband"></div>
    <button type="button" class="dm-back" data-back aria-label="Back">${ic('back')}</button>
  </div>`;
}

// More Like This: poster cards (opening a movie here opens its Details; Back returns to this one).
export function similarHtml(items, { esc, withW }) {
  return (items || []).map((it) => `<button type="button" class="dm-poster" data-rk="${esc(it.rk)}" aria-label="${esc(it.title)}"><span class="dm-pimg" style="background-image:url('${esc(withW(it.poster, 342))}')"></span><b>${esc(it.title)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`).join('');
}

// Pictures are fetched and decoded off screen, then shown in one step (a fade the first time, at once when the tablet already has them).
const decoded = new Map(); // url -> Promise<boolean>
export function preloadArt(url) {
  if (!url || typeof Image !== 'function') return Promise.resolve(false);
  if (decoded.has(url)) return decoded.get(url);
  const img = new Image();
  img.decoding = 'async';
  const p = new Promise((ok) => {
    img.onload = () => (img.decode ? img.decode().then(() => ok(true), () => ok(true)) : ok(true));
    img.onerror = () => { decoded.delete(url); ok(false); };
  });
  img.src = url;
  decoded.set(url, p);
  if (decoded.size > 60) decoded.delete(decoded.keys().next().value);
  return p;
}
export function revealArt(root) {
  const art = root.querySelector('.dm-art[data-src]');
  if (art) {
    const url = art.dataset.src;
    let ready = false;
    preloadArt(url).then((ok) => {
      ready = true;
      if (!ok || !art.isConnected) return;
      art.style.backgroundImage = `url('${url.replace(/'/g, '%27')}')`;
      art.classList.add('in');
    });
    // already decoded (read ahead on touch): no fade, it is simply there
    Promise.resolve().then(() => { if (ready) art.classList.add('now'); });
  }
  const logo = root.querySelector('img[data-logo]');
  if (logo) {
    const head = logo.closest('.dm-head');
    const show = () => { if (logo.naturalWidth) head.classList.add('logo-in'); else head.classList.remove('has-logo'); };
    if (logo.complete) show(); else { logo.addEventListener('load', show, { once: true }); logo.addEventListener('error', () => head.classList.remove('has-logo'), { once: true }); }
  }
}

// Hide cast members whose photo fails to load (inline onerror is blocked by the app's CSP), so no empty circles show; the rest fade in.
export function dropBlankCast(root) {
  root.querySelectorAll('img.dm-face').forEach((img) => {
    const drop = () => { const p = img.closest('.dm-person'); if (p) p.remove(); };
    const show = () => { const p = img.closest('.dm-ph'); if (p) p.classList.add('in'); };
    if (img.complete) { if (!img.naturalWidth) drop(); else show(); } else { img.addEventListener('error', drop, { once: true }); img.addEventListener('load', show, { once: true }); }
  });
  revealArt(root);
  // once the page scrolls, a dark band fades in at the top so sections pass under the Back button cleanly
  const sc = root.querySelector('[data-dmscroll]');
  const pg = sc && sc.closest('.dm-page');
  if (sc && pg) sc.addEventListener('scroll', () => { const on = sc.scrollTop > 40; if (on !== pg.classList.contains('scrolled')) pg.classList.toggle('scrolled', on); }, { passive: true });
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
      el.textContent = words.slice(0, mid).join(' ').replace(/[\s,;:.!?-]+$/, '') + '…';
      if (fits()) lo = mid; else hi = mid - 1;
    }
    el.textContent = words.slice(0, lo).join(' ').replace(/[\s,;:.!?-]+$/, '') + '…';
  });
}
