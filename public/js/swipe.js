// Swiping something down to close it: one behaviour for every sheet, on the phone and the tablet.
// It stays under the finger, a quick flick closes it however short, and a slow pull closes it past a quarter of its height.
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const FLICK = 0.25; // px per ms
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// How fast the finger is going, from its last 100 ms: one late or tiny last step does not hide a flick.
export function speed() {
  let pts = [];
  return {
    add(y, t) { pts.push([y, t]); while (pts.length > 2 && t - pts[0][1] > 100) pts.shift(); },
    at(t) {
      const a = pts[0]; const b = pts[pts.length - 1];
      return !a || t - b[1] > 80 || b[1] - a[1] < 8 ? 0 : (b[0] - a[0]) / (b[1] - a[1]); // it rested before it lifted: not a flick
    },
  };
}
export const closes = (dy, v, height) => (v > FLICK && dy > 14) || (dy > Math.min(110, height / 4) && v > -0.2);

// Redrawing the page waits while something is being swiped (app.js).
let held = 0; const waiting = new Set();
export const swiping = () => held > 0;
export const afterSwipe = (fn) => { waiting.add(fn); };
function hold() { held += 1; }
function free() { held -= 1; if (held > 0) return; const run = [...waiting]; waiting.clear(); for (const fn of run) fn(); }

// el follows drag(dy); release(dy, v) closes it or sends it back. dim: the layer behind it, faded as it closes. done(): it is off the screen.
export function slider(el, { dim = null, onShut = null, done }) {
  let y = 0; let base = null; let shut = false;
  const now = () => { const t = getComputedStyle(el).transform; return t && t !== 'none' ? Math.max(0, new DOMMatrixReadOnly(t).m42) : 0; };
  const put = (v) => { y = v; el.style.transform = v ? `translate3d(0, ${v}px, 0)` : ''; };
  const take = () => { // from wherever it is, also halfway through coming in or going back
    const at = now();
    el.style.transition = 'none';
    for (const a of el.getAnimations()) a.cancel();
    put(at);
    return at;
  };
  const finish = () => {
    done();
    if (!el.isConnected) return;
    shut = false; // it stays in the page (the tablet's music): ready for the next time
    for (const a of [...el.getAnimations(), ...(dim ? dim.getAnimations() : [])]) a.cancel();
    el.style.transform = ''; el.style.transition = '';
    if (dim) dim.style.pointerEvents = '';
  };
  const self = {
    get closing() { return shut; },
    drag(dy) {
      if (shut) return;
      if (base === null) { hold(); base = take(); }
      put(Math.max(0, base + dy));
    },
    release(dy, v) {
      if (base === null) return;
      const go = closes(dy, v, el.offsetHeight);
      base = null;
      if (go) self.close(v);
      else {
        const from = y;
        put(0);
        if (from && !still()) el.animate([{ transform: `translate3d(0, ${from}px, 0)` }, { transform: 'none' }], { duration: 260, easing: EASE });
      }
      free();
    },
    close(v = 0) {
      if (shut) return;
      shut = true;
      if (onShut) onShut();
      if (!el.isConnected || still()) { finish(); return; }
      hold();
      const from = take();
      const left = Math.max(1, el.offsetHeight - from);
      const duration = Math.round(Math.min(280, Math.max(140, left / Math.max(v, 1.6)) * 1.3));
      if (dim) { // a tap meant for what is under it is not lost on a sheet that is leaving
        dim.style.pointerEvents = 'none';
        dim.animate([{}, { backgroundColor: 'transparent', backdropFilter: 'none' }], { duration, fill: 'forwards' });
      }
      el.animate([{ transform: `translate3d(0, ${from}px, 0)` }, { transform: 'translate3d(0, calc(100% + 24px), 0)' }], { duration, easing: 'cubic-bezier(0.25, 0.5, 0.5, 1)', fill: 'forwards' });
      setTimeout(() => { finish(); free(); }, duration); // not the animation's own end, which a hidden page never reaches
    },
  };
  return self;
}

// Touches on el move the slider. grip: always pulls; elsewhere the list under the finger must be at its top. skip: never pulls.
export function swipeDown(el, move, { grip = '', skip = '' } = {}) {
  const may = (t) => {
    if (move.closing || (skip && t.closest(skip))) return false;
    if (grip && t.closest(grip)) return true;
    for (let n = t; n && n !== el.parentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.touchAction === 'none' && n !== el) return false; // a slider or a dial: the touch is its own
      if (n.scrollTop > 1 && /auto|scroll/.test(s.overflowY)) return false;
    }
    return true;
  };
  // iOS only lets a touchmove be cancelled if a listener that may do so was there before the touch began
  el.addEventListener('touchmove', () => {}, { passive: false });
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !may(e.target)) return;
    const { target } = e;
    const { identifier: id, clientX: x0, clientY: y0 } = e.touches[0];
    const v = speed(); v.add(y0, e.timeStamp);
    let from = null; let dy = 0;
    // On the touched element itself: when a live update redraws it mid-swipe, its touches still arrive there and nowhere else.
    const off = new AbortController();
    const end = (t, flick) => { off.abort(); if (from !== null) move.release(dy, flick ? v.at(t) : 0); };
    target.addEventListener('touchmove', (ev) => {
      const t = [...ev.touches].find((q) => q.identifier === id);
      if (!t || ev.touches.length > 1) { end(ev.timeStamp, false); return; }
      const down = t.clientY - y0; const side = Math.abs(t.clientX - x0);
      if (from === null) {
        if (down < -4 || (side > 6 && side > down)) { off.abort(); return; } // a scroll, or a swipe along a row
        if (down <= side || down < 2) return;
        if (ev.cancelable) ev.preventDefault(); // or the phone starts scrolling and the two fight over the finger
        if (down < 6) return;
        from = 6; // not all of it: a fast finger is far along by the first report
      }
      if (ev.cancelable) ev.preventDefault();
      dy = t.clientY - y0 - from;
      v.add(t.clientY, ev.timeStamp);
      move.drag(dy);
    }, { passive: false, signal: off.signal });
    target.addEventListener('touchend', (ev) => end(ev.timeStamp, true), { signal: off.signal });
    target.addEventListener('touchcancel', (ev) => end(ev.timeStamp, false), { signal: off.signal });
  }, { passive: true });
}
