// Pieces the two Now Playing views share: the art-tinted backdrop and the progress scrubber.
import { store } from './store.js';
import * as C from './controls.js';

// The soft color wash behind the artwork: the picture shrunk to a few pixels and drawn on a 48 px canvas that the page stretches
// across the panel, under a dark overlay. Shrinking does the blurring once per album (the result is kept for the last few); there
// is no live blur filter.
export function blurredBackdrop(root, { size = 6, dark = 0.38 } = {}) {
  const [a, b] = root.querySelectorAll('canvas');
  const tiny = document.createElement('canvas');
  tiny.width = size;
  tiny.height = size;
  const baked = new Map();
  let front = a;
  let back = b;
  let shown = '';
  function bake(img) {
    const out = document.createElement('canvas');
    out.width = 48;
    out.height = 48;
    const t = tiny.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(img, 0, 0, tiny.width, tiny.height);
    const g = out.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if ('filter' in g) g.filter = 'saturate(1.6)';
    g.drawImage(tiny, 0, 0, out.width, out.height);
    g.filter = 'none';
    g.fillStyle = `rgba(0, 0, 0, ${dark})`;
    g.fillRect(0, 0, out.width, out.height);
    return out;
  }
  return {
    show(img, url) {
      if (url && url === shown) return;
      let pic = baked.get(url);
      if (!pic) {
        try { pic = bake(img); } catch { return; }
        baked.set(url, pic);
        if (baked.size > 6) baked.delete(baked.keys().next().value);
      }
      back.getContext('2d').drawImage(pic, 0, 0);
      shown = url || '';
      back.classList.add('show');
      front.classList.remove('show');
      [front, back] = [back, front];
    },
    clear() { shown = ''; a.classList.remove('show'); b.classList.remove('show'); },
  };
}


const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
export const mmss = (n) => {
  const t = Math.max(0, Math.floor(n));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const two = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
};

// A thin scrubber with the elapsed and remaining time under it. `root` holds [data-bar] (.pg-rail > .pg-fill, .pg-knob),
// [data-el] and [data-du]. It counts forward once a second from where the server last put the track, only while `live()` and
// the page is visible. -> { set(dev), wake(), stop() }
export function mountProgress(root, { live = () => true, knob = 14, total = false } = {}) {
  const bar = root.querySelector('[data-bar]');
  const fill = root.querySelector('.pg-fill');
  const dot = root.querySelector('.pg-knob');
  const elEl = root.querySelector('[data-el]');
  const duEl = root.querySelector('[data-du]');
  let dev = null;
  let anchor = null;
  let anchorRaw = null;
  let tick = 0;
  let barW = 0;
  let scrubbing = false;
  const elapsed = () => {
    if (!anchor) return 0;
    const t = anchor.playing ? anchor.pos + (performance.now() - anchor.at) / 1000 : anchor.pos;
    return Math.max(0, Math.min(anchor.dur, t));
  };
  function draw(t) {
    const dur = anchor ? anchor.dur : 0;
    const p = dur ? Math.min(1, t / dur) : 0;
    setText(elEl, mmss(t));
    setText(duEl, total ? mmss(dur) : `-${mmss(Math.max(0, dur - Math.floor(t)))}`);
    if (!barW) barW = bar.clientWidth;
    const travel = Math.max(0, barW - knob);
    fill.style.transform = `scaleX(${barW ? ((knob / 2 + p * travel) / barW).toFixed(4) : 0})`;
    dot.style.transform = `translate3d(${(p * travel).toFixed(1)}px, 0, 0)`;
    const now = String(Math.floor(t));
    if (bar.getAttribute('aria-valuenow') !== now) { bar.setAttribute('aria-valuenow', now); bar.setAttribute('aria-valuemax', String(dur)); }
  }
  function run() {
    clearTimeout(tick);
    tick = 0;
    if (!live() || document.hidden || !anchor) return;
    if (!scrubbing) draw(elapsed());
    if (anchor.playing) { const t = elapsed(); tick = setTimeout(run, (1 - (t - Math.floor(t))) * 1000 + 15); }
  }
  const canSeek = () => !!(dev && anchor && dev.attrs.caps && dev.attrs.caps.seek);
  const seekAt = (x) => {
    const r = bar.getBoundingClientRect();
    return anchor ? Math.max(0, Math.min(1, (x - r.left - knob / 2) / Math.max(1, r.width - knob))) * anchor.dur : 0;
  };
  function commit(to) {
    if (!canSeek()) return;
    anchor = { pos: to, dur: anchor.dur, at: performance.now(), playing: anchor.playing };
    C.seekTo(dev.id, to);
    run();
  }
  bar.addEventListener('pointerdown', (ev) => {
    if (ev.button || !canSeek()) return;
    scrubbing = true;
    barW = bar.clientWidth;
    bar.setPointerCapture(ev.pointerId);
    bar.classList.add('drag');
    draw(seekAt(ev.clientX));
  });
  bar.addEventListener('pointermove', (ev) => { if (scrubbing) draw(seekAt(ev.clientX)); });
  bar.addEventListener('pointerup', (ev) => { if (!scrubbing) return; scrubbing = false; bar.classList.remove('drag'); commit(seekAt(ev.clientX)); });
  bar.addEventListener('pointercancel', () => { scrubbing = false; bar.classList.remove('drag'); run(); });
  bar.addEventListener('keydown', (ev) => {
    const d = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -1 : 0;
    if (!d || !canSeek()) return;
    ev.preventDefault();
    commit(Math.max(0, Math.min(anchor.dur, elapsed() + d * 10)));
  });
  const onResize = () => { barW = 0; if (anchor) draw(elapsed()); };
  const onVis = () => { if (!document.hidden) run(); };
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVis);
  return {
    // -> true when the device reports a position, so the bar has something to show.
    set(d) {
      dev = d;
      if (!d) { anchor = null; anchorRaw = null; clearTimeout(tick); tick = 0; return false; }
      const a = d.attrs;
      const raw = store.entities[d.id];
      const playing = d.state === 'playing';
      if (typeof a.dur === 'number' && typeof a.pos === 'number' && a.dur > 0) {
        if (raw !== anchorRaw) { anchorRaw = raw; anchor = { pos: a.pos, dur: a.dur, at: performance.now(), playing }; }
        else if (anchor && anchor.playing !== playing) anchor = { pos: elapsed(), dur: anchor.dur, at: performance.now(), playing };
      } else { anchor = null; anchorRaw = raw; }
      bar.classList.toggle('ro', !canSeek());
      if (anchor) { barW = 0; draw(elapsed()); run(); }
      return !!anchor;
    },
    wake() { barW = 0; run(); },
    stop() { clearTimeout(tick); tick = 0; window.removeEventListener('resize', onResize); document.removeEventListener('visibilitychange', onVis); },
  };
}
