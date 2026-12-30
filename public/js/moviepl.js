// The Now Playing screen for movies. The server reads the owner's movie session from Plex (/api/plex/now), so it follows whatever
// client is playing, Plezy included. It is the same full-screen view as music, with the movie's backdrop, its logo (or title),
// year and runtime, the room, and a progress bar with the time played and the time left. It shows status only: Plezy takes no
// remote control from the server, so there are no transport buttons. It comes up when a movie starts (never over a popup or
// sheet), goes down on a tap, a swipe down or Escape, comes back after 60 seconds with no input while the movie plays, and a
// paused or stopped movie never keeps it up. The entry in Video Home opens it by hand.
import { speed, closes } from './swipe.js';
import { sheetOpen, svg } from './sheet.js';
import { mountArt, artHtml } from './art.js';
import { overlayOn as overlayPref } from './panel-prefs.js';

const POLL_MS = 5000;
const STALE_MS = 25000;
const OUT_MS = 240;
const HOLD_MS = 60000;
const EQ = '<em class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></em>';
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const okImg = (p) => (typeof p === 'string' && p.startsWith('/api/luma/img/plex?') ? p : '');

const clock = (n) => {
  const t = Math.max(0, Math.floor(n));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const two = (x) => String(x).padStart(2, '0');
  return `${h}:${two(m)}:${two(s)}`;
};
const runtimeText = (min) => {
  const m = Math.round(Number(min) || 0);
  if (!m) return '';
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
};

const OVERLAY = `
  <div class="npo-panel mpo-panel" role="dialog" aria-label="Now Playing">
    <div class="mpo-bg" data-mbg>${artHtml}</div>
    <div class="mpo-shade"></div>
    <div class="npo-room mpo-room live" data-mroom>${EQ}<span></span></div>
    <div class="npo-body mpo-body">
      <div class="mpo-top">
        <div class="mpo-brand"><img class="mpo-logo" alt="" hidden><b class="mpo-title"></b></div>
        <span class="mpo-sub"></span>
      </div>
      <div class="mpo-state" data-mstate aria-hidden="true">${svg('pause', 44)}</div>
      <div class="npo-prog mpo-prog">
        <div class="mpo-times"><span class="mpo-el"><i class="mpo-ic" data-mic></i><span data-mel>0:00:00</span></span><span data-mleft>-0:00:00</span></div>
        <div class="npo-bar ro mpo-bar" role="progressbar" aria-label="Position" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
          <div class="npo-rail"><div class="npo-fill" data-mfill></div></div>
        </div>
      </div>
    </div>
  </div>`;

let api = null;
let current = null;
let episodes = [];
const listeners = new Set();

// -> the movie playing now: { rk, title, year, runtime, state, pos, dur, room, backdrop, logo } or null
export const movieNow = () => current;
// -> the owner's TV episodes playing now: [{ rk, show, season, episode, title, state, room, art, ... }]. They never open the movie screen.
export const episodesNow = () => episodes;
export const moviePlaying = () => !!current && current.state === 'playing';
export const movieNowOpen = () => !!(api && api.isOpen());
export const showMovieNow = (byHand = true) => { if (api) api.show(byHand); };
export const hideMovieNow = (immediate = false) => { if (api) api.hide(immediate); };
export const onMovieNow = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function initMovieNow() {
  if (api) return;
  const root = document.createElement('div');
  root.className = 'npo mpo';
  root.id = 'mpo';
  root.hidden = true;
  root.innerHTML = OVERLAY;
  document.body.append(root);

  const panel = root.querySelector('.npo-panel');
  const $ = (s) => root.querySelector(s);
  const art = mountArt($('[data-mbg]'), { hideEmpty: false });
  const logo = $('.mpo-logo');
  const title = $('.mpo-title');
  const sub = $('.mpo-sub');
  const roomEl = $('[data-mroom]');
  const roomText = roomEl.querySelector('span');
  const stateEl = $('[data-mstate]');
  const ic = $('[data-mic]');
  const fill = $('[data-mfill]');
  const bar = $('.mpo-bar');
  const [elEl, leftEl] = [$('[data-mel]'), $('[data-mleft]')];

  let overlayOn = false;
  let manual = false;
  let pending = false;
  let outTimer = 0;
  let tick = 0;
  let pollTimer = 0;
  let lastGood = 0;
  let anchor = null;
  let seenKey = '';
  let wasPlaying = false;
  let heldAt = 0;
  let holdTimer = 0;
  let logoUrl = '';

  const elapsed = () => {
    if (!anchor) return 0;
    const t = anchor.playing ? anchor.pos + (performance.now() - anchor.at) / 1000 : anchor.pos;
    return Math.max(0, Math.min(anchor.dur || t, t));
  };
  function drawProgress() {
    const dur = anchor ? anchor.dur : 0;
    const t = elapsed();
    setText(elEl, clock(t));
    setText(leftEl, `-${clock(Math.max(0, dur - t))}`);
    fill.style.transform = `scaleX(${dur ? Math.min(1, t / dur).toFixed(4) : 0})`;
    const now = String(Math.floor(t));
    if (bar.getAttribute('aria-valuenow') !== now) { bar.setAttribute('aria-valuenow', now); bar.setAttribute('aria-valuemax', String(dur)); }
  }
  function runTick() {
    clearTimeout(tick);
    tick = 0;
    if (!overlayOn || document.hidden) return;
    drawProgress();
    if (anchor && anchor.playing) { const t = elapsed(); tick = setTimeout(runTick, (1 - (t - Math.floor(t))) * 1000 + 15); }
  }

  function showOverlay(on, immediate = false) {
    if (on === overlayOn) {
      if (!on && immediate) { clearTimeout(outTimer); root.hidden = true; }
      return;
    }
    overlayOn = on;
    if (!on) manual = false;
    clearTimeout(outTimer);
    if (on) {
      const m = document.getElementById('npo');
      if (m && !m.hidden) import('./nowplaying.js').then((mod) => mod.hideNowPlaying(true)).catch(() => {});
      root.hidden = false;
      root.removeAttribute('aria-hidden');
      panel.style.removeProperty('--dy');
      if (reduced()) root.classList.add('in'); else requestAnimationFrame(() => requestAnimationFrame(() => { if (overlayOn) root.classList.add('in'); }));
      requestAnimationFrame(runTick);
    } else {
      root.classList.remove('in');
      root.setAttribute('aria-hidden', 'true');
      clearTimeout(tick);
      tick = 0;
      if (immediate || reduced()) root.hidden = true;
      else outTimer = setTimeout(() => { if (!overlayOn) root.hidden = true; }, OUT_MS);
    }
  }

  const blocked = () => sheetOpen() || !!document.getElementById('dots');
  function tryShow() {
    if (overlayOn) return true;
    if (!overlayPref('movie')) return true; // this panel keeps the movie screen off: nothing takes it over
    if (blocked()) return false;
    showOverlay(true);
    return true;
  }

  function setLogo(url, name) {
    const u = okImg(url);
    if (u === logoUrl) { title.hidden = !!(u && !logo.hidden); return; }
    logoUrl = u;
    logo.hidden = true;
    title.hidden = false;
    if (!u) return;
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => { if (logoUrl !== u) return; logo.src = u; logo.alt = name || ''; logo.decode().catch(() => null).then(() => { if (logoUrl !== u) return; logo.hidden = false; title.hidden = true; }); };
    probe.onerror = () => { if (logoUrl === u) { logo.hidden = true; title.hidden = false; } };
    probe.src = u;
  }

  function paint() {
    const n = current;
    const live = !!n && n.state === 'playing';
    const t = performance.now();
    if (live) heldAt = 0; else if (wasPlaying && overlayOn) heldAt = t;
    wasPlaying = live;
    clearTimeout(holdTimer);
    const holding = !!n && !live && heldAt > 0 && t - heldAt < HOLD_MS;
    if (holding) holdTimer = setTimeout(paint, HOLD_MS - (t - heldAt) + 20);
    if (!n) { pending = false; showOverlay(false); } else if (!live && !holding && !manual) showOverlay(false);
    if (!n) return;
    setText(title, n.title);
    setLogo(n.logo, n.title);
    setText(sub, [n.year ? String(n.year) : '', runtimeText(n.runtime)].filter(Boolean).join('  ·  '));
    sub.hidden = !sub.textContent;
    setText(roomText, n.room || 'TV');
    roomEl.classList.toggle('live', live);
    art.set(okImg(n.backdrop));
    panel.classList.toggle('paused', !live);
    stateEl.hidden = live;
    const icon = live ? 'play' : 'pause';
    if (ic.dataset.k !== icon) { ic.dataset.k = icon; ic.innerHTML = svg(icon, 20); }
    if (anchor && overlayOn) runTick();
  }

  function apply(next) {
    const prev = current;
    current = next;
    if (next) {
      const playing = next.state === 'playing';
      const key = `${next.rk}`;
      const fresh = !anchor || key !== seenKey;
      const drift = anchor ? Math.abs(next.pos - elapsed()) : 0;
      if (fresh || anchor.playing !== playing || drift > 15 || anchor.dur !== next.dur) {
        anchor = { pos: next.pos, dur: next.dur, at: performance.now(), playing };
      }
      if (playing && (!prev || prev.rk !== next.rk)) pending = true;
      seenKey = key;
    } else { anchor = null; seenKey = ''; }
    if (pending && next && next.state === 'playing' && tryShow()) pending = false;
    paint();
    for (const fn of listeners) { try { fn(current); } catch (err) { console.error(err); } }
  }

  async function poll() {
    pollTimer = 0;
    if (!document.hidden) {
      try {
        const r = await fetch('/api/plex/now', { cache: 'no-store', credentials: 'same-origin' });
        const j = r.ok ? await r.json() : null;
        if (j && j.ok) { lastGood = Date.now(); episodes = Array.isArray(j.episodes) ? j.episodes.filter((x) => x && typeof x === 'object').slice(0, 6) : []; apply(j.now && typeof j.now === 'object' ? j.now : null); }
        else if (Date.now() - lastGood > STALE_MS && (current || episodes.length)) { episodes = []; apply(null); }
      } catch { if (Date.now() - lastGood > STALE_MS && (current || episodes.length)) { episodes = []; apply(null); } }
    }
    pollTimer = setTimeout(poll, POLL_MS);
  }

  function dismiss() { pending = false; showOverlay(false); }

  root.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    dismiss();
  });

  let drag = null;
  let dragged = false;
  panel.addEventListener('pointerdown', (ev) => {
    if (ev.button) return;
    drag = { id: ev.pointerId, y: ev.clientY, dy: 0, v: speed() };
    drag.v.add(ev.clientY, ev.timeStamp);
    panel.setPointerCapture(ev.pointerId);
  });
  panel.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = Math.max(0, ev.clientY - drag.y);
    drag.v.add(ev.clientY, ev.timeStamp);
    drag.dy = dy;
    panel.classList.add('drag');
    panel.style.setProperty('--dy', `${dy}px`);
  });
  const release = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const { dy, v } = drag;
    drag = null;
    dragged = dy > 8;
    panel.classList.remove('drag');
    if (closes(dy, ev.type === 'pointerup' ? v.at(ev.timeStamp) : 0, panel.offsetHeight)) dismiss(); else panel.style.removeProperty('--dy');
  };
  panel.addEventListener('pointerup', release);
  panel.addEventListener('pointercancel', release);

  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && overlayOn && !sheetOpen()) dismiss(); });
  document.addEventListener('sh:sheet-closed', () => { if (pending && moviePlaying() && !sheetOpen()) requestAnimationFrame(() => { if (pending && tryShow()) pending = false; }); });
  document.addEventListener('sh:idle-home', () => { pending = false; showOverlay(false); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    clearTimeout(pollTimer);
    poll();
    runTick();
  });
  window.addEventListener('resize', () => { if (overlayOn) drawProgress(); });

  api = {
    isOpen: () => overlayOn,
    show(byHand) { if (current) { pending = false; showOverlay(true); manual = byHand !== false; paint(); } },
    hide(immediate) { pending = false; showOverlay(false, immediate); },
  };
  poll();
}
