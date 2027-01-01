// v2.9.317: what sits over a camera in its large view, on the tablet and the phone: the sound button and, for a Reolink camera that
// turns, the arrows, home and zoom. Arrows turn the camera while they are held. Zoom only shows on the camera's second lens, so the
// picture moves to that lens above 1x and back at 1x.
const KEY = 'sh.cam.sound';
const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6];
const BEAT_MS = 1000; // "still holding"; the server stops a camera it has not heard about for 2.5 s
const NUDGE_MS = 250; // what one press of Enter turns it

const sv = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const CONE = '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/>';
const ON = sv(`${CONE}<path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>`);
const OFF = sv(`${CONE}<path d="m16 9.5 5 5M21 9.5l-5 5"/>`);
const ARROW = { up: 'm6 15 6-6 6 6', left: 'm15 6-6 6 6 6', right: 'm9 6 6 6-6 6', down: 'm6 9 6 6 6-6' };
const HOME = sv('<path d="M4 11 12 4.5 20 11v8a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z"/>');

const saved = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const save = (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private window */ } };

// host: the element the controls are laid over. -> { refresh, close }
export function cameraControls(host, { id, player }) {
  const el = document.createElement('div');
  el.className = 'cc';
  el.innerHTML = '<p class="cc-say" role="status"></p><button type="button" class="cc-b cc-snd" hidden></button>';
  host.append(el);
  const snd = el.querySelector('.cc-snd');
  const note = el.querySelector('.cc-say');
  let open = true; let silent = false; let held = null; let beat = 0; let noteT = 0;

  const say = (t) => { note.textContent = t; clearTimeout(noteT); noteT = setTimeout(() => { note.textContent = ''; }, 3500); };
  const post = async (body, keepalive = false) => {
    try {
      const r = await fetch(`/api/camera/${id}/ptz`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store', keepalive });
      if (r.ok) return true;
    } catch { /* said below */ }
    if (open) say('The camera didn’t answer');
    return false;
  };

  const refresh = () => {
    snd.hidden = !player.hasAudio;
    const on = player.sound && !silent;
    snd.innerHTML = on ? ON : OFF;
    snd.classList.toggle('on', on);
    snd.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on');
  };
  snd.addEventListener('click', () => {
    if (silent) { say('This camera’s microphone is turned off'); return; }
    const on = !player.sound;
    save(on);
    player.setSound(on);
    refresh();
  });

  // ---------- arrows ----------
  const release = () => {
    if (!held) return;
    clearInterval(beat);
    held.classList.remove('on');
    held = null;
    post({ action: 'stop' }, true);
  };
  const hold = (b) => {
    release();
    held = b;
    b.classList.add('on');
    const go = () => post({ action: 'move', dir: b.dataset.dir });
    go();
    beat = setInterval(go, BEAT_MS);
  };
  const hidden = () => { if (document.hidden) release(); };
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('pagehide', release);

  function pad(ptz) {
    const btn = (d) => `<button type="button" class="cc-b cc-${d}" data-dir="${d}" aria-label="Turn ${d}">${sv(`<path d="${ARROW[d]}"/>`)}</button>`;
    const box = document.createElement('div');
    box.className = 'cc-ptz';
    box.innerHTML = `${ptz.zoom ? '<div class="cc-zoom"><button type="button" class="cc-b" data-z="1" aria-label="Zoom in">' + sv('<path d="M12 5v14M5 12h14"/>') + '</button><b></b><button type="button" class="cc-b" data-z="-1" aria-label="Zoom out">' + sv('<path d="M5 12h14"/>') + '</button></div>' : ''}
      <div class="cc-pad">${['up', 'left', 'right', 'down'].map(btn).join('')}${ptz.home ? `<button type="button" class="cc-b cc-home" aria-label="Go to home position">${HOME}</button>` : ''}</div>`;
    el.append(box);
    box.querySelectorAll('[data-dir]').forEach((b) => {
      b.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        e.preventDefault();
        try { b.setPointerCapture(e.pointerId); } catch { /* gone */ }
        hold(b);
      });
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => { if (held === b) release(); });
      b.addEventListener('click', (e) => { if (!e.detail) { hold(b); setTimeout(() => { if (held === b) release(); }, NUDGE_MS); } }); // the keyboard
    });
    box.addEventListener('contextmenu', (e) => e.preventDefault());
    const home = box.querySelector('.cc-home');
    if (home) home.addEventListener('click', async () => { if (await post({ action: 'home' })) say('Going to its home position'); });
    if (ptz.zoom) zoomer(box.querySelector('.cc-zoom'), ptz.zoom);
  }

  // ---------- zoom ----------
  function zoomer(box, { max, cam }) {
    const steps = STEPS.filter((s) => s <= max);
    const label = box.querySelector('b');
    const [plus, minus] = box.querySelectorAll('button');
    let at = 0; let sent = 0; let busy = false;
    const draw = () => { label.textContent = `${steps[at]}×`; plus.disabled = at === steps.length - 1; minus.disabled = !at; };
    const send = async () => { // the camera takes about 3 s: taps meanwhile add up to one more call
      if (busy) return;
      busy = true;
      while (open && sent !== at) {
        const to = at;
        if (await post({ action: 'zoom', value: steps[to] })) sent = to;
        else { if (at === to) at = sent; draw(); player.use(at ? cam : id); }
      }
      busy = false;
    };
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-z]');
      if (!b) return;
      at = Math.max(0, Math.min(steps.length - 1, at + Number(b.dataset.z)));
      draw();
      player.use(at ? cam : id);
      send();
    });
    draw();
  }

  player.onSound = refresh;
  player.setSound(saved());
  refresh();
  fetch(`/api/camera/${id}/info`, { cache: 'no-store', credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : {})).then((i) => {
    if (!open) return;
    silent = !!i.soundOff;
    if (i.ptz) pad(i.ptz);
    refresh();
  }).catch(() => {});

  return {
    refresh,
    close() {
      if (!open) return;
      open = false;
      release();
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', release);
      clearTimeout(noteT);
      player.onSound = null;
      player.setSound(false);
      player.use(id);
      el.remove();
    },
  };
}
