// The Home "Now Available" card: the most recently released movie from the same Luma /home rail
// the Media page uses. Skipped when there is nothing to show. A newer title replaces the card
// automatically, without a page reload.
import { esc } from './util.js';
import { load } from './lazy.js';

export const AVAIL_MS = 5 * 60 * 1000;

let el = null;
let current = null;
let onChange = () => {};
let started = false;
let fetchTimer = 0;
let pollMs = AVAIL_MS;
let seq = 0;
let swapTimer = 0;

const ok = (p) => (typeof p === 'string' && p.startsWith('/api/luma/img/') ? p : '');

function yearOf(v) {
  const m = String(v == null ? '' : v).match(/\b(?:19|20)\d{2}\b/);
  return m ? m[0] : '';
}

function runtimeOf(mins) {
  const n = Number(mins);
  if (!Number.isFinite(n) || n < 1) return '';
  const h = Math.floor(n / 60);
  const m = Math.round(n % 60);
  if (h && m) return h + 'h ' + m + 'm';
  if (h) return h + 'h';
  return m + 'm';
}

function genreOf(m) {
  if (!m) return '';
  if (Array.isArray(m.genres)) {
    const g = m.genres.find((x) => typeof x === 'string' && x.trim());
    return g ? g.trim() : '';
  }
  return typeof m.genre === 'string' ? m.genre.trim() : '';
}

function creditOf(m) {
  const parts = [yearOf(m && m.year), genreOf(m), runtimeOf(m && m.runtime)].filter(Boolean);
  return parts.join('  ·  ');
}

async function get(path, timeout = 8000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch('/api/luma' + path, { credentials: 'same-origin', cache: 'no-store', signal: ac.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function htmlOf(m) {
  const art = ok(m.art) || ok(m.poster);
  const logo = ok(m.logo);
  const year = yearOf(m.year);
  const credit = creditOf(m);
  const artImg = art ? `<img class="na-art" src="${esc(art)}" alt="" decoding="async">` : '';
  const logoImg = logo ? `<img class="na-logo" src="${esc(logo)}" alt="" decoding="async">` : '';
  const title = `<span class="na-tt"${logo ? ' hidden' : ''}>${esc(m.title)}</span>`;
  const yr = credit ? `<span class="na-yr"><span>${esc(credit)}</span></span>` : '';
  const label = `${m.title}${year ? ` (${year})` : ''}`;
  return `<button type="button" class="na" aria-label="${esc(`Now Available: ${label}`)}">${artImg}<span class="na-shade"></span><i class="na-lbl"><span>Now Available</span></i><span class="na-meta">${logoImg}${title}</span>${yr}</button>`;
}

function bindImgs(root) {
  for (const i of root.querySelectorAll('img')) {
    const show = () => i.classList.add('in');
    const drop = () => {
      if (i.classList.contains('na-logo')) {
        const t = root.querySelector('.na-tt');
        if (t) t.hidden = false;
      }
      i.remove();
    };
    if (i.complete) {
      if (i.naturalWidth) show();
      else drop();
    } else {
      i.addEventListener('load', show, { once: true });
      i.addEventListener('error', drop, { once: true });
    }
  }
}

function paint(movie, { swap = false } = {}) {
  if (!el) return;
  clearTimeout(swapTimer);
  if (!movie) {
    el.innerHTML = '';
    return;
  }
  const html = htmlOf(movie);
  const apply = () => {
    el.innerHTML = html;
    bindImgs(el);
  };
  const vis = el.classList.contains('on') && el.querySelector('.na');
  if (swap && vis) {
    const inner = el.querySelector('.na');
    inner.classList.add('out');
    swapTimer = setTimeout(apply, 400);
  } else if (el.innerHTML !== html) {
    apply();
  }
}

function openTitle() {
  if (!current || !current.rk) return;
  const kind = current.kind || 'movie';
  const rk = current.rk;
  load('media').then((m) => m.openMedia({ kind, rk })).catch((err) => console.error(err));
}

function fromRail(x) {
  if (!x || x.kind !== 'movie' || !x.rk || !x.title) return null;
  return { kind: 'movie', rk: String(x.rk), title: x.title, year: yearOf(x.sub || x.year), art: ok(x.art) || '', poster: ok(x.poster) || '', logo: '', runtime: null, genres: [] };
}

function sameMovie(a, b) {
  return !!(a && b && a.rk === b.rk);
}

export function availReady() {
  return !!(el && current && current.rk && current.title && el.querySelector('.na'));
}

export function currentAvail() {
  return current;
}

async function loadAvail({ fresh = false } = {}) {
  if (!started) return;
  const my = ++seq;
  const d = await get(fresh ? '/home?fresh=1' : '/home');
  if (my !== seq || !started) return;
  const first = d && Array.isArray(d.released) ? d.released[0] : null;
  const next = fromRail(first);
  if (!next) {
    const had = !!current;
    current = null;
    paint(null);
    if (had) onChange();
    return;
  }
  const swapped = current && !sameMovie(current, next);
  current = next;
  paint(current, { swap: swapped });
  onChange();
  const det = await get(`/movie/${encodeURIComponent(next.rk)}`);
  if (my !== seq || !started || !current || current.rk !== next.rk) return;
  if (!det || !det.title) return;
  const enriched = {
    ...current,
    title: det.title || current.title,
    year: yearOf(det.year) || current.year,
    art: ok(det.backdrop) || current.art,
    poster: ok(det.poster) || current.poster,
    logo: ok(det.logo) || '',
    runtime: Number.isFinite(Number(det.runtime)) && Number(det.runtime) > 0 ? Number(det.runtime) : current.runtime,
    genres: Array.isArray(det.genres) ? det.genres : current.genres,
  };
  const changed = enriched.art !== current.art || enriched.logo !== current.logo || enriched.title !== current.title || enriched.year !== current.year || creditOf(enriched) !== creditOf(current);
  current = enriched;
  if (changed) paint(current, { swap: false });
}

function schedule() {
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => { loadAvail({ fresh: true }); schedule(); }, pollMs);
}

export function setAvailMs(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 1) return;
  pollMs = v;
  if (started) schedule();
}

export function refreshAvail() {
  return loadAvail({ fresh: true });
}

export function initAvail(root, opts = {}) {
  if (started || !root) return;
  started = true;
  el = root;
  onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
  el.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('.na')) return;
    if (document.body.dataset.view === 'home') return;
    e.preventDefault();
    openTitle();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loadAvail({ fresh: true });
  });
  loadAvail();
  schedule();
  window.__shAvail = {
    refresh: refreshAvail,
    data: () => current,
    setMs: setAvailMs,
    ready: availReady,
    show: (m) => {
      if (!el || !m || !m.title) return;
      current = { rk: m.rk || 'shot', title: m.title, year: m.year, art: m.art || '', logo: m.logo || '', runtime: m.runtime, genres: m.genres };
      const art = m.art ? `<img class="na-art" src="${esc(m.art)}" alt="" decoding="async">` : '';
      const logoImg = m.logo ? `<img class="na-logo" src="${esc(m.logo)}" alt="" decoding="async">` : '';
      const title = `<span class="na-tt"${m.logo ? ' hidden' : ''}>${esc(m.title)}</span>`;
      const credit = creditOf(current);
      const yr = credit ? `<span class="na-yr"><span>${esc(credit)}</span></span>` : '';
      el.innerHTML = `<button type="button" class="na" aria-label="${esc('Now Available: ' + m.title)}">${art}<span class="na-shade"></span><i class="na-lbl"><span>Now Available</span></i><span class="na-meta">${logoImg}${title}</span>${yr}</button>`;
      bindImgs(el);
      onChange();
    },
  };
}
