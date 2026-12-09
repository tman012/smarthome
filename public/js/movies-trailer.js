// v2.9.218: the tablet's trailer player. A full-screen video on the app background's black: a close X (back to the movie's Details), a big
// play / pause, a progress bar you can tap to seek, and the title. A tap on the picture shows or hides the controls (they hide by
// themselves 3 seconds into playback). The video is the server's stream (/api/luma/trailer/<rk>, H.264 + AAC mp4 with Range), so the
// Plex token never reaches the browser. While it plays the idle timer is kept awake so the panel does not go Home mid-trailer.
import { touchIdle } from './idle.js';

const clock = (s) => { s = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function trailerPlayerHtml({ src, title, ic, esc }) {
  return `<div class="mv-tp on busy" data-tp role="dialog" aria-modal="true" aria-label="${esc(title)} Trailer">
    <video class="mv-tp-v" playsinline preload="auto" src="${esc(src)}"></video>
    <div class="mv-tp-ui">
      <button type="button" class="mv-round mv-tp-x" data-tpx aria-label="Close">${ic('x')}</button>
      <div class="mv-tp-title">${esc(title)}</div>
      <button type="button" class="mv-tp-pp" data-tppp aria-label="Pause">${ic('pause')}</button>
      <div class="mv-tp-bar"><span class="mv-tp-t" data-tpcur>0:00</span><div class="mv-tp-track" data-tptrack><i></i></div><span class="mv-tp-t" data-tpdur>0:00</span></div>
    </div>
    <i class="mv-tp-spin" aria-hidden="true"></i>
    <div class="mv-tp-err">Couldn't play</div>
  </div>`;
}

export function openTrailerPlayer({ host, src, title, ic, esc, onClose }) {
  host.insertAdjacentHTML('beforeend', trailerPlayerHtml({ src, title, ic, esc }));
  const root = host.lastElementChild;
  const v = root.querySelector('video');
  const pp = root.querySelector('[data-tppp]');
  const fill = root.querySelector('.mv-tp-track i');
  const cur = root.querySelector('[data-tpcur]');
  const dur = root.querySelector('[data-tpdur]');
  let timer = 0; let keep = 0; let closed = false;

  const icons = { play: ic('play'), pause: ic('pause') };
  const paint = () => {
    const playing = !v.paused && !v.ended;
    pp.innerHTML = playing ? icons.pause : icons.play;
    pp.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  };
  const showUi = () => {
    root.classList.add('on');
    clearTimeout(timer);
    if (!v.paused && !v.ended && !root.classList.contains('err')) timer = setTimeout(() => root.classList.remove('on'), 3000);
  };
  const tick = () => {
    const d = v.duration; const t = v.currentTime;
    cur.textContent = clock(t); dur.textContent = clock(d);
    fill.style.width = `${d > 0 ? Math.min(100, (t / d) * 100).toFixed(2) : 0}%`;
  };
  const close = () => {
    if (closed) return; closed = true;
    clearTimeout(timer); clearInterval(keep);
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* gone */ }
    root.remove();
    if (onClose) onClose();
  };
  const toggle = () => {
    if (v.ended) v.currentTime = 0;
    if (v.paused || v.ended) { const p = v.play(); if (p && p.catch) p.catch(() => { paint(); showUi(); }); } else v.pause();
  };

  v.addEventListener('loadedmetadata', tick);
  v.addEventListener('durationchange', tick);
  v.addEventListener('timeupdate', tick);
  v.addEventListener('waiting', () => root.classList.add('busy'));
  v.addEventListener('playing', () => { root.classList.remove('busy', 'err'); paint(); showUi(); });
  v.addEventListener('canplay', () => root.classList.remove('busy'));
  v.addEventListener('pause', () => { paint(); showUi(); });
  v.addEventListener('ended', () => { paint(); root.classList.add('on'); });
  v.addEventListener('error', () => { root.classList.remove('busy'); root.classList.add('err', 'on'); paint(); });

  root.addEventListener('click', (e) => {
    e.stopPropagation();
    const t = e.target.closest('button, [data-tptrack]');
    if (t && t.matches('[data-tpx]')) { close(); return; }
    if (t && t.matches('[data-tppp]')) { toggle(); showUi(); return; }
    if (t && t.matches('[data-tptrack]')) {
      const r = t.getBoundingClientRect();
      if (v.duration > 0 && r.width > 0) { v.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * v.duration; tick(); }
      showUi(); return;
    }
    // a tap on the picture shows or hides the controls
    if (root.classList.contains('on') && !v.paused && !v.ended) { clearTimeout(timer); root.classList.remove('on'); } else showUi();
  });

  keep = setInterval(() => { if (!v.paused) touchIdle(); }, 15000);
  paint();
  const p = v.play();
  if (p && p.catch) p.catch(() => { root.classList.remove('busy'); paint(); root.classList.add('on'); });
  return { close, el: root, video: v };
}
