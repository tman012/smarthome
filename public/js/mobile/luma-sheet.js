// Exact Luma DetailSheet + PlexBlur + ambientGradient + 4-Phase Staged Reveal + pointerdown Prefetch.
// Ported faithfully from Luma's DetailSheet.tsx, PlexBlur.tsx, ambientGradient.ts, sheetReveal.ts,
// modalColors.ts, modalPrefetch.ts, and theme/motion.ts.
import { esc } from '../util.js';
import { IC } from './icons.js';

const API = '/api/luma';

// ---- Motion tokens (exact Luma theme/motion.ts) ----
const SHEET_ENTER_MS = 520;
const SHEET_ENTER_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SHEET_EXIT_MS = 360;
const SHEET_EXIT_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
const REVEAL_MS = 320;
const REVEAL_EASE = 'cubic-bezier(0.33, 0, 0.2, 1)';
const HERO_FADE_MS = 600;
const LOGO_FADE_MS = 480;
const DETAIL_REVEAL_MS = 820;
const DETAIL_REVEAL_DELAY_MS = 60;

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function animateOnce(el, frames, timing) {
  if (!el || reducedMotion() || typeof el.animate !== 'function') return null;
  try {
    el.getAnimations?.().forEach((a) => a.cancel());
    const a = el.animate(frames, { ...timing, fill: 'both' });
    a.finished.then(() => { try { a.cancel(); } catch { /* noop */ } }, () => {});
    return a;
  } catch { return null; }
}

// ---- Decoded image cache (exact Luma imageLoader pattern) ----
const decodedImgs = new Map(); // url -> HTMLImageElement
const loadingImgs = new Map(); // url -> Promise<HTMLImageElement | null>

export function decodedImage(url) {
  return url ? (decodedImgs.get(url) || null) : null;
}

export function loadImage(url) {
  if (!url) return Promise.resolve(null);
  const hit = decodedImgs.get(url);
  if (hit) return Promise.resolve(hit);
  if (loadingImgs.has(url)) return loadingImgs.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const done = () => {
        if (img.naturalWidth > 0) {
          decodedImgs.set(url, img);
          if (decodedImgs.size > 160) decodedImgs.delete(decodedImgs.keys().next().value);
          resolve(img);
        } else resolve(null);
      };
      if (typeof img.decode === 'function') img.decode().then(done, done);
      else done();
    };
    img.onerror = () => resolve(null);
    img.src = url;
  }).finally(() => { loadingImgs.delete(url); });
  loadingImgs.set(url, p);
  return p;
}

// ---- Exact Luma ambientGradient.ts ----
function hexToRgb(hex) {
  if (!hex || typeof hex !== 'string') return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function dampenedRgb(rgb) {
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const scale = lum > 0.65 ? 0.62 : lum > 0.45 ? 0.78 : 0.92;
  return [Math.round(rgb[0] * scale), Math.round(rgb[1] * scale), Math.round(rgb[2] * scale)];
}

function rgba(rgb, alpha, fallback) {
  if (!rgb) return fallback;
  const [r, g, b] = dampenedRgb(rgb);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyAmbientGradient(el, colors) {
  if (!el) return;
  const tl = hexToRgb(colors && colors.topLeft);
  const tr = hexToRgb(colors && colors.topRight);
  const br = hexToRgb(colors && colors.bottomRight);
  const bl = hexToRgb(colors && colors.bottomLeft);
  if (!(tl || tr || br || bl)) {
    el.style.backgroundColor = '#10141e';
    el.style.backgroundImage = [
      'radial-gradient(ellipse 85% 65% at 15% 12%, rgba(38, 58, 88, 0.58) 0%, transparent 70%)',
      'radial-gradient(ellipse 80% 60% at 88% 18%, rgba(36, 52, 86, 0.52) 0%, transparent 68%)',
      'radial-gradient(ellipse 90% 70% at 78% 85%, rgba(24, 34, 54, 0.55) 0%, transparent 72%)',
      'radial-gradient(ellipse 85% 65% at 18% 88%, rgba(28, 40, 62, 0.5) 0%, transparent 72%)',
      'linear-gradient(180deg, #141a27 0%, #10141e 100%)',
    ].join(', ');
    return;
  }
  const cTL = rgba(tl || tr || bl, 0.72, 'rgba(30, 44, 66, 0.6)');
  const cTR = rgba(tr || tl || br, 0.64, 'rgba(30, 42, 68, 0.55)');
  const cBR = rgba(br || bl || tr, 0.68, 'rgba(24, 28, 48, 0.6)');
  const cBL = rgba(bl || br || tl, 0.68, 'rgba(24, 33, 50, 0.6)');
  const baseMix = rgba(bl || br || tl, 0.34, '#121722');
  el.style.backgroundColor = '#10141e';
  el.style.backgroundImage = [
    `radial-gradient(ellipse 90% 68% at 12% 10%, ${cTL} 0%, transparent 72%)`,
    `radial-gradient(ellipse 85% 65% at 88% 14%, ${cTR} 0%, transparent 70%)`,
    `radial-gradient(ellipse 95% 75% at 84% 86%, ${cBR} 0%, transparent 74%)`,
    `radial-gradient(ellipse 90% 72% at 14% 88%, ${cBL} 0%, transparent 74%)`,
    `linear-gradient(180deg, ${baseMix} 0%, #10141e 100%)`,
  ].join(', ');
}

// ---- Exact Luma PlexBlur.tsx (Plex 48x104 UltraBlur PNG + GPU signed grain GRAIN_STD 0.74) ----
const GRAIN_SCALE = 1.36;
const TILE = 128;
const BLUR_SCALE = 0.5;
let grainTiles;

function grainNoise(n) {
  let s = 0x9e3779b9;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  const out = new Int8Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.round((rnd() + rnd() + rnd() - 1.5) * GRAIN_SCALE);
  return out;
}

function makeGrainTiles() {
  const noise = grainNoise(TILE * TILE * 3);
  const part = (sign) => {
    const c = document.createElement('canvas');
    c.width = c.height = TILE;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const d = ctx.createImageData(TILE, TILE);
    for (let q = 0, i = 0; q < TILE * TILE; q += 1, i += 4) {
      for (let ch = 0; ch < 3; ch += 1) { const v = noise[q * 3 + ch] * sign; d.data[i + ch] = v > 0 ? v : 0; }
      d.data[i + 3] = 255;
    }
    ctx.putImageData(d, 0, 0);
    return c;
  };
  const neg = part(-1);
  const pos = part(1);
  grainTiles = neg && pos ? { neg, pos } : null;
}

function drawPlexBlur(ctx, img, w, h) {
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'low';
  ctx.drawImage(img, 0, 0, w, h);
  if (!grainTiles) return;
  for (const [tile, op] of [[grainTiles.neg, 'difference'], [grainTiles.pos, 'lighter']]) {
    const pat = ctx.createPattern(tile, 'repeat');
    if (!pat) continue;
    ctx.globalCompositeOperation = op;
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalCompositeOperation = 'source-over';
}

export function plexBlurUrl(c) {
  const hex = (v) => (typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().replace(/^#/, '').toLowerCase() : null);
  const tl = hex(c && c.topLeft); const tr = hex(c && c.topRight);
  const br = hex(c && c.bottomRight); const bl = hex(c && c.bottomLeft);
  if (!tl || !tr || !br || !bl) return '';
  return `${API}/ultrablur/image?topLeft=${tl}&topRight=${tr}&bottomRight=${br}&bottomLeft=${bl}`;
}

function hasColors(c) {
  return !!(c && (c.topLeft || c.topRight || c.bottomRight || c.bottomLeft));
}

// ---- Cached detail + color prefetch (exact Luma modalPrefetch + modalColors) ----
const DETAIL_TTL = 5 * 60e3;
const detailCache = new Map(); // key -> { at, p }
const colorCache = new Map(); // key -> Promise<UltraBlurColors | null>
const colorAnswered = new Map(); // key -> UltraBlurColors | null

function colorKey(kind, rk, tmdb) {
  return rk ? `rk:${rk}` : tmdb ? `tm:${kind}:${tmdb}` : '';
}

export function primeColors(kind, rk, tmdb, c) {
  const k = colorKey(kind, rk, tmdb);
  if (!k || !hasColors(c)) return;
  colorAnswered.set(k, c);
  colorCache.set(k, Promise.resolve(c));
  const u = plexBlurUrl(c);
  if (u) loadImage(u);
}

export function peekColors(kind, rk, tmdb) {
  const k = colorKey(kind, rk, tmdb);
  return k ? colorAnswered.get(k) : undefined;
}

export function fetchColors(kind, rk, tmdb) {
  const k = colorKey(kind, rk, tmdb);
  if (!k) return Promise.resolve(null);
  if (colorCache.has(k)) return colorCache.get(k);
  const url = rk ? `${API}/ultrablur/${encodeURIComponent(rk)}` : `${API}/tmdb-colors/${encodeURIComponent(tmdb)}${kind === 'tv' ? '?type=tv' : ''}`;
  const p = fetch(url, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => {
      const ok = hasColors(c) ? c : null;
      colorAnswered.set(k, ok);
      if (ok) { const u = plexBlurUrl(ok); if (u) loadImage(u); }
      return ok;
    })
    .catch(() => { colorCache.delete(k); return null; });
  colorCache.set(k, p);
  if (colorCache.size > 200) {
    const first = colorCache.keys().next().value;
    colorCache.delete(first); colorAnswered.delete(first);
  }
  return p;
}

export function fetchDetail(kind, rk, tmdb) {
  const url = rk
    ? `${API}/${kind === 'show' ? 'show' : 'movie'}/${encodeURIComponent(rk)}`
    : `${API}/${kind === 'show' ? 'tshow' : 'tmovie'}/${encodeURIComponent(tmdb)}`;
  const hit = detailCache.get(url);
  if (hit && Date.now() - hit.at < DETAIL_TTL) return hit.p;
  const p = fetch(url, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d) {
        if (d.ultrablur) primeColors(kind === 'show' ? 'tv' : 'movie', rk || d.rk, tmdb || d.tmdb, d.ultrablur);
        if (d.backdrop) loadImage(d.backdrop);
        if (d.logo) loadImage(d.logo);
      } else {
        detailCache.delete(url);
      }
      return d;
    })
    .catch(() => { detailCache.delete(url); return null; });
  detailCache.set(url, { at: Date.now(), p });
  if (detailCache.size > 100) detailCache.delete(detailCache.keys().next().value);
  return p;
}

// After Fix Match: this title is asked for again, and so is any title opened by its TMDB id.
export function forgetTitle(rk) {
  for (const k of detailCache.keys()) if (k.endsWith(`/${rk}`) || /\/t(movie|show)\//.test(k)) detailCache.delete(k);
  colorCache.delete(`rk:${rk}`);
  colorAnswered.delete(`rk:${rk}`);
}

// Called on pointerdown on any poster/card so the sheet opens with metadata, UltraBlur, hero & logo already decoding!
export function prefetchTitle(seed) {
  if (!seed) return;
  const kind = seed.kind === 'show' ? 'show' : 'movie';
  const cKind = kind === 'show' ? 'tv' : 'movie';
  if (seed.ultrablur) primeColors(cKind, seed.rk, seed.tmdb, seed.ultrablur);
  else fetchColors(cKind, seed.rk, seed.tmdb);
  if (seed.backdrop) loadImage(seed.backdrop);
  if (seed.logo) loadImage(seed.logo);
  fetchDetail(kind, seed.rk, seed.tmdb);
}

// ---- Exact Luma 4-Layer DetailSheet Mount ----
export function openLumaDetailSheet({ title = '', seed = {}, ctx, stack = false, onClose }) {
  let closed = false;
  let settled = false;
  let settledCbs = [];
  let blurUrlShown = '';
  let heroUrlShown = '';
  let logoUrlShown = '';
  let idleGrain = 0;

  const initColors = (seed && seed.ultrablur) || peekColors(seed.kind === 'show' ? 'tv' : 'movie', seed.rk, seed.tmdb) || null;
  const initBlurUrl = plexBlurUrl(initColors);
  const initBlurReady = !!(initBlurUrl && decodedImage(initBlurUrl));

  const sheet = ctx.openSheet({
    title: title || seed.title || 'Details',
    luma: true,
    stack,
    onClose: () => {
      closed = true;
      if (idleGrain) clearTimeout(idleGrain);
      if (onClose) onClose();
    },
  });

  const card = sheet.el;
  const ambientEl = sheet.ambient;
  const heroEl = sheet.hero;
  const scrollEl = sheet.body;

  // Apply Luma's exact enter animation (520ms cubic-bezier(0.22, 1, 0.36, 1))
  card.style.animation = 'none';
  if (!reducedMotion()) {
    const enterAnim = card.animate(
      [{ transform: 'translate3d(0, 100%, 0)', opacity: 0.45 }, { transform: 'translate3d(0, 0, 0)', opacity: 1 }],
      { duration: SHEET_ENTER_MS, delay: 40, easing: SHEET_ENTER_EASE, fill: 'both' },
    );
    enterAnim.finished.then(() => {
      try { enterAnim.cancel(); } catch { /* noop */ }
      markSettled();
    }, () => markSettled());
  } else {
    markSettled();
  }

  // Smooth Luma swipe-down-from-top-to-dismiss
  let dragStartY = 0;
  let dragging = false;
  let dragDy = 0;
  let free = false; // held by the notch: it can be pulled wherever the list is
  card.addEventListener('touchstart', (e) => {
    free = !scrollEl.contains(e.target);
    if ((free || scrollEl.scrollTop <= 0) && e.touches.length === 1) {
      dragStartY = e.touches[0].clientY;
      dragging = true;
      dragDy = 0;
    }
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    if (!dragging || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - dragStartY;
    if (dy > 0 && (free || scrollEl.scrollTop <= 0)) {
      dragDy = dy;
      card.style.transform = `translate3d(0, ${Math.round(dy * 0.85)}px, 0)`;
    } else if (dy < -6) {
      dragging = false;
      card.style.transform = '';
    }
  }, { passive: true });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    if (dragDy > 110) {
      dismissSmooth();
    } else {
      animateOnce(card, [{ transform: card.style.transform || 'none' }, { transform: 'translate3d(0,0,0)' }], { duration: 240, easing: SHEET_ENTER_EASE });
      card.style.transform = '';
    }
    dragDy = 0;
  };
  card.addEventListener('touchend', endDrag, { passive: true });
  card.addEventListener('touchcancel', endDrag, { passive: true });

  function dismissSmooth() {
    if (closed) return;
    if (reducedMotion()) { ctx.closeSheet(); return; }
    const a = card.animate(
      [{ transform: card.style.transform || 'translate3d(0,0,0)', opacity: 1 }, { transform: 'translate3d(0, 100%, 0)', opacity: 0.65 }],
      { duration: SHEET_EXIT_MS, easing: SHEET_EXIT_EASE, fill: 'forwards' },
    );
    a.finished.then(() => ctx.closeSheet(), () => ctx.closeSheet());
  }
  const closeBtn = card.querySelector('[data-sheet-close]');
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      dismissSmooth();
    }, true);
  }

  function markSettled() {
    if (settled || closed) return;
    settled = true;
    const cbs = settledCbs;
    settledCbs = [];
    for (const fn of cbs) fn();
  }

  // ---- Layer 0: Ambient Gradient + PlexBlur Canvas ----
  function paintBlurCanvas(url, img, instant) {
    if (closed || !ambientEl.isConnected) return;
    const cv = document.createElement('canvas');
    cv.className = 'ld-plexblur-cv';
    cv.setAttribute('aria-hidden', 'true');
    const w = Math.max(1, Math.round(card.clientWidth || window.innerWidth));
    const h = Math.max(1, Math.round(card.clientHeight || window.innerHeight));
    const sw = Math.ceil(w * BLUR_SCALE);
    const sh = Math.ceil(h * BLUR_SCALE);
    cv.width = sw;
    cv.height = sh;
    const g = cv.getContext('2d');
    if (!g) return;
    drawPlexBlur(g, img, sw, sh);
    ambientEl.appendChild(cv);
    if (!instant) {
      animateOnce(cv, [{ opacity: 0 }, { opacity: 1 }], { duration: REVEAL_MS, easing: REVEAL_EASE });
    }
    // Remove previous blur canvas after crossfade
    const prev = ambientEl.querySelectorAll('.ld-plexblur-cv');
    if (prev.length > 1) {
      const old = prev[0];
      setTimeout(() => { if (old.isConnected) old.remove(); }, instant ? 0 : REVEAL_MS + 40);
    }
    if (grainTiles === undefined) {
      idleGrain = setTimeout(() => {
        if (grainTiles === undefined) makeGrainTiles();
        if (!closed && cv.isConnected && grainTiles) drawPlexBlur(g, img, sw, sh);
      }, 280);
    }
  }

  function setColors(c) {
    if (closed) return;
    applyAmbientGradient(ambientEl, c);
    const u = plexBlurUrl(c);
    if (!u || u === blurUrlShown) return;
    blurUrlShown = u;
    const dec = decodedImage(u);
    if (dec) {
      paintBlurCanvas(u, dec, initBlurReady && u === initBlurUrl);
    } else {
      loadImage(u).then((img) => {
        if (img && !closed && blurUrlShown === u) paintBlurCanvas(u, img, false);
      });
    }
  }

  // Paint frame-0 Layer 0 immediately
  setColors(initColors);

  // ---- Layer 1: Hero Artwork (48dvh, independent crossfade with CSS mask into PlexBlur) ----
  function setHero(src) {
    if (closed || !src || src === heroUrlShown) return;
    heroUrlShown = src;
    const show = (img) => {
      if (closed || !img || heroUrlShown !== src) return;
      let el = heroEl.querySelector('.ld-hero-img');
      if (!el) {
        el = document.createElement('img');
        el.className = 'ld-hero-img';
        el.alt = '';
        el.draggable = false;
        heroEl.prepend(el);
      }
      const already = !!decodedImage(src);
      el.src = src;
      animateOnce(el, [{ opacity: 0 }, { opacity: 1 }], { duration: already ? 280 : HERO_FADE_MS, easing: SHEET_ENTER_EASE });
    };
    const dec = decodedImage(src);
    if (dec) show(dec);
    else loadImage(src).then(show);
  }
  heroEl.innerHTML = '<div class="ld-hero-scrim" aria-hidden="true"></div>';
  if (seed.backdrop) setHero(seed.backdrop);

  // ---- Layer 2: Staged Hydration (Phase 1 Meta + Phase 2 ClearLogo + Phase 3 DetailStackReveal) ----
  scrollEl.innerHTML = `<div class="ld-body">
    <div class="ld-logo-slot" data-ld-logo></div>
    <div class="ld-meta" data-ld-meta></div>
    <div class="ld-stack" data-ld-stack></div>
  </div>`;
  const logoSlot = scrollEl.querySelector('[data-ld-logo]');
  const metaSlot = scrollEl.querySelector('[data-ld-meta]');
  const stackSlot = scrollEl.querySelector('[data-ld-stack]');

  function setLogo({ logoUrl, titleText, settledLogo = false }) {
    if (closed) return;
    if (logoUrl && logoUrl !== logoUrlShown) {
      logoUrlShown = logoUrl;
      const show = (img) => {
        if (closed || logoUrlShown !== logoUrl) return;
        if (!img) {
          if (titleText) setLogo({ logoUrl: '', titleText, settledLogo: true });
          return;
        }
        logoSlot.innerHTML = `<img src="${esc(logoUrl)}" alt="${esc(titleText || '')}" draggable="false">`;
        const im = logoSlot.querySelector('img');
        animateOnce(im, [{ opacity: 0, transform: 'translate3d(0,5px,0)' }, { opacity: 1, transform: 'none' }], { duration: LOGO_FADE_MS, easing: SHEET_ENTER_EASE });
      };
      const dec = decodedImage(logoUrl);
      if (dec) show(dec);
      else loadImage(logoUrl).then(show);
    } else if (!logoUrl && settledLogo && titleText && !logoSlot.querySelector('img')) {
      logoSlot.innerHTML = `<h1>${esc(titleText)}</h1>`;
      const h1 = logoSlot.querySelector('h1');
      animateOnce(h1, [{ opacity: 0, transform: 'translate3d(0,5px,0)' }, { opacity: 1, transform: 'none' }], { duration: LOGO_FADE_MS, easing: SHEET_ENTER_EASE });
    }
  }

  function setMeta(parts, cert) {
    if (closed) return;
    const clean = (parts || []).filter(Boolean);
    const dots = clean.map((p, i) => `${i > 0 ? '<span class="ld-meta-dot">•</span>' : ''}<span>${esc(String(p))}</span>`).join('');
    const c = cert ? `${clean.length ? '<span class="ld-meta-dot">•</span>' : ''}<span class="ld-cert">${esc(cert)}</span>` : '';
    metaSlot.innerHTML = `${dots}${c}`;
  }

  // Phase 1 frame-0 pre-hydrated seed!
  if (seed.logo) setLogo({ logoUrl: seed.logo, titleText: seed.title, settledLogo: false });
  if (seed.year || seed.genres || seed.rating) {
    setMeta([seed.year, ...((seed.genres || []).slice(0, 2))], seed.rating || '');
  }

  // Phase 3: mount & dissolve lower detail stack ONLY after sheet settled AND data arrived (zero pop, zero "Loading..." flash!)
  function revealStack(html, onMounted) {
    const mount = () => {
      if (closed || !stackSlot.isConnected) return;
      stackSlot.innerHTML = html;
      animateOnce(
        stackSlot,
        [{ opacity: 0, transform: 'translate3d(0, 6px, 0)' }, { opacity: 1, transform: 'none' }],
        { duration: DETAIL_REVEAL_MS, delay: DETAIL_REVEAL_DELAY_MS, easing: REVEAL_EASE },
      );
      if (onMounted) onMounted(stackSlot);
    };
    if (settled) mount();
    else settledCbs.push(mount);
  }

  return {
    sheet,
    body: scrollEl,
    stackSlot,
    isClosed: () => closed,
    setColors,
    setHero,
    setLogo,
    setMeta,
    revealStack,
    close: dismissSmooth,
  };
}
