// v2.9.227: the Movies and TV Shows landing pages, one design for both.
// Hero: a full-bleed billboard (no box): the backdrop melts into the app-wide background at the left and bottom, with the title logo
// (text title if there is none), one meta line, ratings, genres, two lines of plot, Play and Details. It moves on to the next featured
// title every 9 seconds while it is on screen and untouched; a swipe or a dot changes it by hand. A slide's details, backdrop and logo
// are fetched and fully decoded before it shows, so nothing ever trickles in.
// Rows: swipeable rails under the hero. Continue Watching (and New This Week) are wide stills with the title underneath; the rest
// are posters. Each picture is sized for the tablet, starts on a quiet placeholder and fades in once decoded (at once when cached).
// The landing stays alive behind the other views (see keepLanding in movies.js / tvshows.js), so Back returns to it instantly with
// every scroll position as it was.
import { preloadArt } from './movies-details-ref.js';

export const HERO_MS = 9000;
const TOUCH_QUIET_MS = 9000;

// ---- markup
// Back on a landing, the same round glass chevron as Live TV (data-back: the page's own goBack, which returns to the Media hub)
export const backBtn = (ic) => `<button type="button" class="mv-round ml-back" data-back aria-label="Back">${ic('back')}</button>`;
export function landingShell({ label, searchLabel, browseLabel, browseAttr = 'data-all="browse"', rows, esc, ic, slides }) {
  const dots = slides.length > 1 ? `<div class="ml-dots" role="tablist">${slides.map((_, i) => `<button type="button" class="ml-dot${i ? '' : ' on'}" data-dot="${i}" aria-label="Featured ${i + 1}"><i></i></button>`).join('')}</div>` : '';
  const hero = slides.length ? `<section class="ml-hero" data-hero>
      <div class="ml-bds"></div>
      <div class="ml-infos"></div>
      ${dots}
    </section>` : '';
  return `<div class="mv-page mv-landing ml-landing${hero ? '' : ' no-hero'}">
    <header class="ml-head"><h1>${backBtn(ic)}<span>${esc(label)}</span></h1><div class="ml-head-btns"><button type="button" class="ml-round" data-search aria-label="${esc(searchLabel)}">${ic('search')}</button><button type="button" class="ml-round" ${browseAttr} aria-label="${esc(browseLabel)}">${ic('grid')}</button></div></header>
    ${hero}
    <div class="ml-rows">${rows.join('')}</div>
  </div>`;
}

const imgTag = (src, esc) => (src ? `<img class="ml-img" src="${esc(src)}" alt="" decoding="async" loading="lazy" draggable="false">` : '');

// wide: { attrs, title, sub, img, badge, progress }   poster: { attrs, title, img }
export function wideCard(c, esc) {
  const pct = c.progress > 0.01 ? Math.max(3, Math.round(c.progress * 100)) : 0;
  return `<button type="button" class="ml-card wide" ${c.attrs} aria-label="${esc(c.title)}">
    <span class="ml-frame"><span class="ml-ph">${esc(c.title)}</span>${imgTag(c.img, esc)}${c.badge ? `<span class="ml-badge">${esc(c.badge)}</span>` : ''}${pct ? `<span class="ml-prog"><i style="width:${pct}%"></i></span>` : ''}</span>
    <span class="ml-cap"><b>${esc(c.title)}</b>${c.sub ? `<i>${esc(c.sub)}</i>` : ''}</span></button>`;
}
export function posterCard(c, esc) {
  return `<button type="button" class="ml-card poster" ${c.attrs} aria-label="${esc(c.title)}">
    <span class="ml-frame"><span class="ml-ph">${esc(c.title)}</span>${imgTag(c.img, esc)}</span></button>`;
}
// One rail: a heading (with See All when there is a list page for it), the cards, and for poster rails a last See All card.
export function rail({ title, key = '', all = '', shape = 'poster', cards, esc, ic }) {
  if (!cards || !cards.length) return '';
  const tail = all && shape === 'poster' ? `<button type="button" class="ml-card poster ml-all-card" data-all="${esc(all)}" aria-label="See all ${esc(title)}"><span class="ml-frame"><span class="ml-all-ic">${ic('chev')}</span><span class="ml-all-tx">See All</span></span></button>` : '';
  return `<section class="ml-row ${shape}"${key ? ` data-rail="${esc(key)}"` : ''}>
    <header><h3>${esc(title)}</h3>${all ? `<button type="button" class="ml-see" data-all="${esc(all)}">See All${ic('chev')}</button>` : ''}</header>
    <div class="ml-cards">${cards.join('')}${tail}</div></section>`;
}

function infoHtml(d, esc, ic) {
  const brand = d.logo
    ? `<div class="ml-brand wait"><img class="ml-logo" src="${esc(d.logo)}" alt="${esc(d.title)}" draggable="false"><h2 class="ml-title" hidden>${esc(d.title)}</h2></div>`
    : `<div class="ml-brand"><h2 class="ml-title">${esc(d.title)}</h2></div>`;
  const genres = (d.genres || []).slice(0, 3).map((g) => `<span>${esc(g)}</span>`).join('');
  return `${brand}
    <div class="ml-meta">${d.meta}${d.rates && d.rates.length ? `<span class="ml-rates">${d.rates.join('')}</span>` : ''}</div>
    ${genres ? `<div class="ml-genres">${genres}</div>` : ''}
    ${d.summary ? `<p class="ml-plot">${esc(d.summary)}</p>` : ''}
    <div class="ml-acts"><button type="button" class="ml-btn pri" ${d.play}>${ic('play')}<span>Play</span></button><button type="button" class="ml-btn" ${d.info}>${ic('info')}<span>Details</span></button></div>`;
}

// ---- pictures: fade in once decoded; a picture already in the cache is simply there
export function wirePictures(root) {
  const done = (img) => { img.classList.add('in'); };
  root.addEventListener('load', (e) => { if (e.target && e.target.classList && e.target.classList.contains('ml-img')) done(e.target); }, true);
  root.addEventListener('error', (e) => { const t = e.target; if (t && t.classList && t.classList.contains('ml-img')) t.remove(); }, true);
}
export function settlePictures(root) {
  for (const img of root.querySelectorAll('img.ml-img:not(.in)')) if (img.complete && img.naturalWidth) img.classList.add('in', 'now');
}

// ---- the hero carousel
// slides: [{ data, load }] where data is the slide ({ key, title, logo, backdrop, meta, rates, genres, summary, play, info }) or null
// until load() (a Promise of it) answers. Returns { stop }.
export function mountHero(hero, slides, { esc, ic, scroller, isActive }) {
  const bds = hero.querySelector('.ml-bds');
  const infos = hero.querySelector('.ml-infos');
  const dots = [...hero.querySelectorAll('.ml-dot')];
  const layers = new Map(); // i -> { bd, info }
  let cur = -1;
  let timer = 0;
  let busy = false;
  let touchedAt = 0;
  let stopped = false;

  function wireLogo(info) {
    const brand = info.querySelector('.ml-brand.wait');
    const img = brand && brand.querySelector('.ml-logo');
    if (!img) return;
    const ok = () => { brand.classList.remove('wait'); };
    const bad = () => { img.remove(); brand.querySelector('.ml-title').hidden = false; brand.classList.remove('wait'); };
    if (img.complete) { if (img.naturalWidth) ok(); else bad(); return; }
    img.addEventListener('load', ok, { once: true });
    img.addEventListener('error', bad, { once: true });
    setTimeout(() => { if (brand.classList.contains('wait')) bad(); }, 2500); // a logo that never answers falls back to the title
  }
  function build(i, d) {
    const bd = document.createElement('span');
    bd.className = 'ml-bd';
    const info = document.createElement('div');
    info.className = 'ml-info';
    info.innerHTML = infoHtml(d, esc, ic);
    bds.appendChild(bd); infos.appendChild(info);
    wireLogo(info);
    const L = { bd, info, src: d.backdrop };
    layers.set(i, L);
    return L;
  }
  function paintBd(L, instant) {
    if (!L.src || L.painted) return;
    L.painted = true;
    L.bd.style.backgroundImage = `url('${L.src.replace(/'/g, '%27')}')`;
    if (instant) L.bd.classList.add('now');
    requestAnimationFrame(() => L.bd.classList.add('lit'));
  }
  async function ensure(i) {
    const s = slides[i];
    if (!s || s.dead) return null;
    if (layers.has(i)) return layers.get(i);
    if (!s.data) { try { s.data = await s.load(); } catch { s.data = null; } }
    if (!s.data || !s.data.backdrop) { s.dead = true; if (dots[i]) dots[i].hidden = true; return null; }
    const pics = [preloadArt(s.data.backdrop)];
    if (s.data.logo) pics.push(preloadArt(s.data.logo));
    await Promise.all(pics);
    if (stopped) return null;
    return layers.get(i) || build(i, s.data);
  }
  function activate(i, L) {
    const prev = layers.get(cur);
    if (prev) { prev.bd.classList.remove('on'); prev.info.classList.remove('on'); }
    L.bd.classList.add('on'); L.info.classList.add('on');
    paintBd(L, false);
    cur = i;
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
    hero.classList.remove('tick'); void hero.offsetWidth; hero.classList.add('tick'); // restarts the dot's progress line
  }
  const live = () => slides.map((s, k) => (s.dead ? -1 : k)).filter((k) => k >= 0);
  const step = (dir) => { const l = live(); if (l.length < 2) return -1; const at = l.indexOf(cur); return l[(at + dir + l.length) % l.length]; };
  async function go(i) {
    if (busy || i < 0 || i === cur || stopped) return;
    busy = true;
    try {
      const L = await ensure(i);
      if (L && !stopped) activate(i, L);
      else if (!stopped) { busy = false; const n = step(1); if (n >= 0 && n !== cur) return go(n); }
    } finally { busy = false; }
    if (!stopped) { schedule(); const n = step(1); if (n >= 0) ensure(n); } // the next one is read ahead and decoded while this one shows
  }
  const onScreen = () => !document.hidden && hero.isConnected && (!isActive || isActive()) && (!scroller || scroller.scrollTop < hero.offsetHeight * 0.45);
  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => {
      if (stopped || !hero.isConnected) return stop();
      if (!onScreen() || Date.now() - touchedAt < TOUCH_QUIET_MS) { hero.classList.add('held'); return schedule(); }
      hero.classList.remove('held');
      go(step(1));
    }, HERO_MS);
  }
  function stop() { stopped = true; clearTimeout(timer); }

  // swipe left / right to change the slide; a swipe never counts as a tap on a button underneath
  let sx = 0; let sy = 0; let swiped = false;
  hero.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; swiped = false; touchedAt = Date.now(); }, { passive: true });
  hero.addEventListener('pointerup', (e) => {
    const dx = e.clientX - sx; const dy = e.clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) { swiped = true; touchedAt = Date.now(); go(step(dx < 0 ? 1 : -1)); }
  }, { passive: true });
  hero.addEventListener('click', (e) => {
    if (swiped) { swiped = false; e.stopPropagation(); e.preventDefault(); return; }
    const d = e.target.closest('[data-dot]');
    if (d) { e.stopPropagation(); touchedAt = Date.now(); go(Number(d.dataset.dot)); }
  }, true);

  // the first slide is there from the start: its backdrop fades in once decoded (at once when the tablet already has it)
  const s0 = slides[0];
  if (s0 && s0.data) {
    const L = build(0, s0.data);
    L.bd.classList.add('on'); L.info.classList.add('on');
    cur = 0;
    let ready = false;
    preloadArt(L.src).then((ok) => { ready = true; if (ok && !stopped) paintBd(L, false); });
    Promise.resolve().then(() => { if (ready && !L.painted) paintBd(L, true); });
    hero.classList.add('tick');
    schedule();
    const n = step(1); if (n >= 0) setTimeout(() => { if (!stopped) ensure(n); }, 1200);
  }
  return { stop, resume: () => { touchedAt = 0; if (!stopped) schedule(); } };
}
