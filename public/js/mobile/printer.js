// v2.9.277: the P1S app (p1s.tflixapp.com) as a page of the phone app. Fed by /api/p1s
// (lib/p1s.js). It stays mounted while the home's state changes (smarthome.js only calls update()), so the video never restarts.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';
import { API, num, getStatus, view } from './p1s.js';
import { openViewer, stillImage } from './cameras.js';
import { b64, canPush, sameKey, whyNoPush } from './push.js';

const STATUS_MS = 2000;
const SNAP_MS = 400;
const RECYCLE_MS = 10 * 60 * 1000; // a long MJPEG grows Safari's memory: reconnect now and then
const LOST_MS = 10000;
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const SPEEDS = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };
const TZ = 'America/New_York';

const hex = (c) => (/^[0-9A-F]{6}$/i.test(c || '') ? `#${c}` : '');

const STOP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const EXPAND = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
const CUBE = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>';

export function timeLeft(min) {
  if (num(min) === null) return '—';
  if (min < 1) return '<1 min';
  const m = Math.round(min);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`;
}

export function doneAt(min, now = Date.now()) {
  const end = new Date(now + min * 60000);
  const day = (d) => d.toLocaleDateString('en-US', { timeZone: TZ });
  const at = end.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  return day(end) === day(new Date(now)) ? `Done at ${at}` : `Done ${end.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' })} ${at}`;
}

// The plate picture without its wide clear margins, so the model fills the viewer.
function trimmed(im) {
  try {
    const w = im.naturalWidth; const h = im.naturalHeight;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(im, 0, 0);
    const d = cx.getImageData(0, 0, w, h).data;
    let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < x0) return im.src;
    const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.06);
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  } catch { return im.src; }
}

// ---------- 3D Printer ----------
const PAGE = `<div class="m-wrap px" data-px>
  <div class="px-head">
    <div class="px-bar"><button type="button" class="m-icon-btn" data-px-back aria-label="Back to Cameras">${IC.back(20)}</button><h1 data-px-name>3D Printer</h1><span class="px-state" data-px-state><i class="px-dot dim"></i>Connecting…</span></div>
    <div class="px-cam" data-px-cam role="button" tabindex="0" aria-label="Camera, full screen">
      <img class="px-img" alt="Printer camera" data-px-img>
      <div class="px-off" data-px-off hidden>${IC.camera(38)}<span>Camera offline</span><button type="button" class="m-act-btn" data-px-retry>Retry</button></div>
      <span class="px-live off" data-px-live><i class="px-dot red"></i>LIVE</span>
      <span class="px-expand">${EXPAND}</span>
    </div>
  </div>
  <section class="px-card" data-px-job><p class="px-none">No active print job</p></section>
  <h2 class="px-h">Device Control</h2>
  <div class="px-grid">
    <div class="px-card"><small>Nozzle</small><p data-px-nozzle>—</p></div>
    <div class="px-card"><small>Bed</small><p data-px-bed>—</p></div>
    <div class="px-card"><small>Speed</small><p class="word" data-px-speed>—</p></div>
    <div class="px-card"><small>Light</small><p class="word"><span data-px-light-t>—</span><button type="button" class="m-switch" role="switch" aria-checked="false" aria-label="Chamber light" data-px-light disabled><i></i></button></p></div>
  </div>
  <h2 class="px-h">Filament</h2>
  <section class="px-card"><b class="px-ams-t">AMS</b><div class="px-ams" data-px-ams></div><div class="px-fil" data-px-fil hidden></div></section>
  <section class="px-card px-notif">${IC.bell(19)}<span><b>Notifications</b><small data-px-push-note>Started, finished, paused, failed and errors</small></span><button type="button" class="m-switch" role="switch" aria-checked="false" aria-label="3D printer notifications" data-px-push disabled><i></i></button></section>
  <footer class="px-foot"><span data-px-conn><i class="px-dot dim"></i>Waiting for the printer</span><span data-px-ago></span></footer>
</div>`;

export function mountPrinter(stage, ctx) {
  stage.innerHTML = PAGE;
  const root = stage.firstElementChild;
  const $ = (q) => root.querySelector(q);
  const drawn = new WeakMap();
  const set = (q, html) => { const el = $(q); if (el && drawn.get(el) !== html) { drawn.set(el, html); el.innerHTML = html; } }; // only what changed
  let alive = true;
  let last = null; let lastAt = 0;
  let viewer = null;

  // Camera: the live stream, or quick stills when it fails. One <img>: full screen borrows it, so there is never a second stream.
  const cam = $('[data-px-cam]');
  const img = $('[data-px-img]');
  let tries = 0; let retry = 0; let recycle = 0; let snaps = 0; let snapping = false; let running = 0;
  const picture = (ok) => { $('[data-px-off]').hidden = ok; $('[data-px-live]').classList.toggle('off', !ok); };
  const shape = () => { if (img.naturalWidth > 1) cam.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`; };
  const cut = () => { // Safari only closes an MJPEG connection when the picture gets another source
    clearTimeout(retry); clearTimeout(recycle); clearInterval(snaps);
    running++;
    img.onload = null; img.onerror = null;
    if (img.getAttribute('src')) img.src = BLANK;
  };
  const snap = (run) => {
    if (snapping) return;
    snapping = true;
    stillImage(`${API}/webcam/snapshot`).then((url) => {
      snapping = false;
      if (!alive || run !== running) { URL.revokeObjectURL(url); return; }
      const old = img.src;
      img.onload = shape; img.src = url; picture(true);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
    }, () => { snapping = false; if (alive && run === running) picture(false); });
  };
  const stream = () => {
    cut();
    img.onload = () => { shape(); picture(true); tries = 0; };
    img.onerror = () => {
      cut();
      const run = running;
      if (++tries <= 3) { retry = setTimeout(stream, 1500 * tries); return; }
      snap(run);
      snaps = setInterval(() => snap(run), SNAP_MS);
      recycle = setTimeout(() => { tries = 0; stream(); }, 60000); // then the live stream again
    };
    img.src = `${API}/webcam/stream?t=${Date.now()}`;
    recycle = setTimeout(stream, RECYCLE_MS);
  };
  const expand = () => {
    if (viewer || !$('[data-px-off]').hidden) return;
    ctx.haptic(6);
    viewer = openViewer(img, { label: 'Printer camera', onClose: () => { cam.prepend(img); viewer = null; } });
  };

  // Plate picture
  let plateKey = ''; let plate = null; let plateAt = 0;
  const loadPlate = (key) => {
    if (key !== plateKey) { plateKey = key; plate = null; plateAt = 0; }
    if (!key || plate || Date.now() - plateAt < 30000) return;
    plateAt = Date.now();
    const im = new Image();
    im.onload = () => { if (alive && key === plateKey) { plate = trimmed(im); if (last) paint(last); } };
    im.src = `${API}/preview?k=${encodeURIComponent(key)}&t=${plateAt}`;
  };
  const showPlate = () => {
    if (viewer || !plate) return;
    ctx.haptic(6);
    const im = new Image();
    im.className = 'px-img'; im.alt = 'Plate preview'; im.src = plate;
    viewer = openViewer(im, { cls: 'plate', label: 'Plate preview', onClose: () => { viewer = null; } });
  };

  // Status
  let light = null; let lightUntil = 0; let sending = false;
  const temp = (now, to, on) => (on && num(now) !== null ? `${Math.round(now)}<small>/${num(to) === null ? '—' : Math.round(to)}°C</small>` : '—');
  function paintJob(s, v) {
    set('[data-px-job]', v.job ? '<div class="px-job"><button type="button" class="px-thumb" data-px-plate aria-label="Plate preview"></button><div class="px-job-tx" data-px-job-tx></div></div><div data-px-acts></div>' : '<p class="px-none">No active print job</p>');
    if (!v.job) return;
    set('[data-px-plate]', plate ? `<img src="${esc(plate)}" alt="">` : CUBE);
    $('[data-px-plate]').disabled = !plate;
    const paused = v.state === 'Paused';
    const left = v.active ? (v.state === 'Preparing' && !(s.remainingMin > 0) ? 'Preparing…' : timeLeft(s.remainingMin)) : v.state === 'Finished' ? 'Done' : '—';
    const done = v.state === 'Printing' && s.remainingMin > 0 ? ` · ${doneAt(s.remainingMin)}` : '';
    const specs = [s.plateType, s.quality].filter(Boolean).join(' · ');
    const plateNo = s.plateIdx || s.previewPlate;
    set('[data-px-job-tx]', `<h2>${esc(s.displayName || s.printName || 'Print job')}</h2>
        <p class="px-sub"><b class="${v.active && !paused ? 'green' : v.tone}">${esc(v.label)}</b>${plateNo ? `<span>Plate ${Number(plateNo)}</span>` : ''}</p>
        ${specs ? `<p class="px-spec">${esc(specs)}</p>` : ''}
        <p class="px-meta"><b>${v.pct}%</b><span>${esc(left + done)}</span></p>
        <div class="px-prog" role="progressbar" aria-valuenow="${v.pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${v.pct}%"></i></div>
        ${s.totalLayers > 0 ? `<p class="px-spec">Layer ${num(s.layerNum) || 0} / ${s.totalLayers}</p>` : ''}`);
    set('[data-px-acts]', v.active ? `<div class="px-acts"><button type="button" class="m-act-btn" data-px-cmd="${paused ? 'resume' : 'pause'}"${sending ? ' disabled' : ''}>${paused ? `${IC.play(16)}Resume` : `${IC.pause(16)}Pause`}</button><button type="button" class="m-act-btn danger" data-px-cmd="stop"${sending ? ' disabled' : ''}>${STOP}Stop</button></div>` : '');
  }
  function paint(s) {
    last = s;
    const v = view(s);
    set('[data-px-state]', `<i class="px-dot ${v.tone}"></i>${esc(v.state)}`);
    loadPlate(v.job && s.printName ? [s.printName, s.subtaskId, s.plateIdx, s.previewPlate].join('|') : '');
    paintJob(s, v);
    set('[data-px-nozzle]', temp(s.nozzleTemp, s.nozzleTarget, v.on));
    set('[data-px-bed]', temp(s.bedTemp, s.bedTarget, v.on));
    set('[data-px-speed]', v.on ? SPEEDS[s.speed] || 'Standard' : '—');
    if (light !== null && (Date.now() > lightUntil || !!s.lightsOn === light)) light = null;
    const lit = v.on && (light !== null ? light : !!s.lightsOn);
    const sw = $('[data-px-light]');
    sw.classList.toggle('on', lit); sw.setAttribute('aria-checked', String(lit)); sw.disabled = !v.on;
    set('[data-px-light-t]', v.on ? (lit ? 'On' : 'Off') : '—');
    const ams = Array.isArray(s.ams) ? s.ams.slice() : [];
    while (ams.length < 4) ams.push({ tray: ams.length });
    set('[data-px-ams]', ams.map((t, i) => `<div class="px-slot${v.on && t.active ? ' on' : ''}${t.type ? '' : ' empty'}"><span class="px-spool" style="--c:${t.type && hex(t.color) ? hex(t.color) : '#55556a'}"><em>${'ABCD'[Math.floor((num(t.tray) ?? i) / 4)] || 'A'}${((num(t.tray) ?? i) % 4) + 1}</em></span><span>${esc(t.type || 'Empty')}${num(t.remain) !== null && t.remain >= 0 ? ` ${Math.round(t.remain)}%` : ''}</span></div>`).join(''));
    const fil = v.job ? (s.jobFilaments || []).filter((f) => f.type) : [];
    $('[data-px-fil]').hidden = !fil.length;
    set('[data-px-fil]', fil.map((f) => `<p><i style="background:${hex(f.color) || '#55556a'}"></i>${esc([f.type, f.slot, f.usedG > 0 ? `${Math.round(f.usedG)} g` : '', num(f.remain) !== null && f.remain >= 0 ? `${Math.round(f.remain)}% left` : ''].filter(Boolean).join(' · '))}</p>`).join(''));
    set('[data-px-conn]', v.on ? '<i class="px-dot green"></i>Printer connected' : `<i class="px-dot dim"></i>${s.reachable === false ? 'P1S app not reachable' : 'Waiting for the printer'}`);
    const ago = s.lastUpdate ? Math.round((Date.now() - new Date(s.lastUpdate).getTime()) / 1000) : NaN;
    set('[data-px-ago]', !Number.isFinite(ago) ? '' : ago < 5 ? 'just now' : ago < 60 ? `${ago}s ago` : `${Math.floor(ago / 60)}m ago`);
  }
  let timer = 0;
  async function poll() {
    clearTimeout(timer);
    if (document.hidden) return;
    const s = await getStatus();
    if (!alive) return;
    if (s) { lastAt = Date.now(); paint(s); } else if (Date.now() - lastAt > LOST_MS) paint({ reachable: false }); // one missed answer changes nothing
    clearTimeout(timer);
    timer = setTimeout(poll, STATUS_MS);
  }
  const send = async (action) => {
    const r = await postJ(`${API}/command`, { action }).catch(() => null);
    if (!(r && r.ok) && alive) ctx.toast('The printer didn’t take that. Try again.');
    return !!(r && r.ok);
  };

  // Notifications: their own worker, so they sit beside Luma's on the same phone (one worker can only be signed up to one sender).
  const pushSw = $('[data-px-push]');
  const note = (t) => { $('[data-px-push-note]').textContent = t || 'Started, finished, paused, failed and errors'; };
  const pushUi = (on, can = true) => { pushSw.classList.toggle('on', on); pushSw.setAttribute('aria-checked', String(on)); pushSw.disabled = !can; };
  const worker = async (make) => {
    const all = await navigator.serviceWorker.getRegistrations();
    let reg = all.find((r) => new URL(r.scope).pathname === '/printer-push/');
    if (!reg && make) reg = await navigator.serviceWorker.register('/printer-push.js', { scope: '/printer-push/' });
    if (!reg || reg.active) return reg;
    await new Promise((ok, no) => {
      const w = reg.installing || reg.waiting;
      const done = () => { if (reg.active || w.state === 'activated') ok(); else if (w.state === 'redundant') no(new Error('worker')); };
      if (!w) { no(new Error('worker')); return; }
      w.addEventListener('statechange', done);
      done();
      setTimeout(() => no(new Error('worker')), 10000);
    });
    return reg;
  };
  const signUp = (sub) => { const j = sub.toJSON(); return postJ(`${API}/push/subscribe`, { endpoint: j.endpoint, keys: j.keys }); };
  async function initPush() {
    if (!canPush()) { note(whyNoPush()); return; }
    if (Notification.permission === 'denied') { note('Blocked in your phone’s Settings'); return; }
    let sub = null;
    try { const reg = await worker(false); sub = reg && Notification.permission === 'granted' ? await reg.pushManager.getSubscription() : null; } catch { /* off */ }
    if (!alive) return;
    pushUi(!!sub);
    if (!sub) return;
    const st = await postJ(`${API}/push/status`, { endpoint: sub.endpoint }).catch(() => null);
    if (st && st.ok && !st.subscribed) signUp(sub).catch(() => {}); // the P1S app lost it: say it again
  }
  async function togglePush() {
    const on = !pushSw.classList.contains('on');
    pushUi(on, false);
    note('');
    try {
      if (on) {
        if (await Notification.requestPermission() !== 'granted') { const no = Notification.permission === 'denied'; pushUi(false, !no); if (no) note('Blocked in your phone’s Settings'); return; }
        const k = await getJ(`${API}/push/key`);
        if (!k || !k.key) throw new Error('key');
        const key = b64(k.key);
        const reg = await worker(true);
        let sub = await reg.pushManager.getSubscription();
        if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
        sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const r = await signUp(sub);
        if (!r || !r.ok) { await sub.unsubscribe().catch(() => {}); throw new Error('save'); }
      } else {
        const reg = await worker(false);
        const sub = reg && await reg.pushManager.getSubscription();
        if (sub) { await postJ(`${API}/push/unsubscribe`, { endpoint: sub.endpoint }).catch(() => null); await sub.unsubscribe(); }
      }
      pushUi(on);
    } catch { pushUi(!on); note('Couldn’t change notifications. Try again.'); }
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-px-back]')) { ctx.haptic(6); ctx.go('smarthome', 'cameras'); return; }
    if (e.target.closest('[data-px-retry]')) { ctx.haptic(6); tries = 0; stream(); return; }
    if (e.target.closest('[data-px-cam]')) { expand(); return; }
    if (e.target.closest('[data-px-plate]')) { showPlate(); return; }
    if (e.target.closest('[data-px-push]')) { ctx.haptic(6); togglePush(); return; }
    if (e.target.closest('[data-px-light]')) {
      ctx.haptic(10);
      const want = !$('[data-px-light]').classList.contains('on');
      light = want; lightUntil = Date.now() + 6000;
      paint(last);
      if (!await send(want ? 'light_on' : 'light_off') && alive) { light = null; paint(last); }
      return;
    }
    const b = e.target.closest('[data-px-cmd]');
    if (!b || sending) return;
    if (b.dataset.pxCmd === 'stop' && !window.confirm('Stop the current print?')) return;
    ctx.haptic(10);
    sending = true; paint(last);
    await send(b.dataset.pxCmd);
    sending = false;
    if (alive) { paint(last); poll(); }
  });
  cam.addEventListener('keydown', (e) => { if (e.target === cam && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); expand(); } });

  const shown = () => { // an iPhone freezes the stream in the background
    if (document.hidden) { cut(); clearTimeout(timer); } else { tries = 0; stream(); poll(); }
  };
  document.addEventListener('visibilitychange', shown);
  lastAt = Date.now();
  stream();
  poll();
  initPush();
  getJ(`${API}/name`).then((d) => { if (alive && d && d.name) $('[data-px-name]').textContent = d.name; }).catch(() => {});
  return {
    root,
    update() {},
    stop() {
      if (!alive) return;
      if (viewer) viewer.close();
      alive = false;
      cut();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', shown);
    },
  };
}
