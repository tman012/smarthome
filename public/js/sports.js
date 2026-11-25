// Sports: Game Day, full screen from Video Home. The server serves it same-origin under /gd/ (behind SmartHome's own
// PIN), so it works on the LAN and remotely without Game Day's PIN. The frame stays dark until Game Day has painted,
// then fades in once. Back returns to Video Home.
import { openSheet, backRow, bindBack } from './sheet.js';
import { touchIdle } from './idle.js';

export function openSports() {
  const html = `<iframe class="gd-frame" src="/gd/" title="Game Day" allow="autoplay; fullscreen; picture-in-picture"></iframe>${backRow('Sports')}`;
  let watch = 0;
  const sheet = openSheet({ cls: 'hub gdsports', label: 'Sports', html, page: true, onClose: () => clearInterval(watch) });
  bindBack(sheet);
  const frame = sheet.el.querySelector('.gd-frame');
  let shown = false;
  const show = () => { if (shown) return; shown = true; frame.classList.add('in'); };
  frame.addEventListener('load', () => {
    // Taps and scrolls inside Game Day count as activity, so the idle minute does not close Sports mid-use.
    try {
      const w = frame.contentWindow;
      for (const type of ['pointerdown', 'touchstart', 'keydown']) w.document.addEventListener(type, touchIdle, { capture: true, passive: true });
      for (const type of ['scroll', 'wheel']) w.addEventListener(type, touchIdle, { capture: true, passive: true });
    } catch { /* not readable */ }
    // Wait for Game Day's first list paint (or give up after a moment) so the fade lands on content, not skeletons.
    let n = 0;
    const tick = () => {
      let ready = true;
      try { const d = frame.contentDocument; ready = !d || !d.querySelector('#content > .skeleton'); } catch { /* not readable */ }
      if (ready || ++n > 40) show(); else setTimeout(tick, 50);
    };
    tick();
  });
  setTimeout(show, 4000);
  // A game playing inside Game Day is activity too.
  watch = setInterval(() => {
    try { const v = frame.contentDocument && frame.contentDocument.querySelector('video'); if (v && !v.paused && !v.ended) touchIdle(); } catch { /* not readable */ }
  }, 15000);
  return sheet;
}
