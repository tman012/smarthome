// v2.9.277: the phone app's Cameras page (Security or 3D Printer), its Security page, and the full-screen picture both use. The pages stay
// mounted while the home's state changes (smarthome.js only calls update()), so a video never restarts.
import { speed, closes } from '../swipe.js';
import { store, withOverlays, securityPost } from '../store.js';
import { homeCameras, cameraLabel } from '../layout.js';
import { locksOf, alarmsOf, lockText, alarmText } from '../summary.js';
import { actionsFor, needsCode } from '../security.js';
import { createPlayer } from '../camstream.js';
import { cameraControls } from '../camctl.js';
import { stillUrl } from '../camstill.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getStatus, view } from './p1s.js';

// One picture as a blob: address, or it throws.
export async function stillImage(url) {
  const r = await fetch(`${url}?t=${Date.now()}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!r.ok) throw new Error('no picture');
  return URL.createObjectURL(await r.blob());
}
const put = (img, url) => { const old = img.src; img.src = url; img.style.opacity = '1'; if (old.startsWith('blob:')) URL.revokeObjectURL(old); };

// ---------- Cameras: Security or 3D Printer ----------
function security() {
  const ents = withOverlays();
  const ids = homeCameras(ents, store.settings);
  return { ids, line: [ids.length ? `${ids.length} ${ids.length === 1 ? 'camera' : 'cameras'}` : 'No cameras', ...locksOf(ents).slice(0, 1).map(lockText), ...alarmsOf(ents).slice(0, 1).map(alarmText)].join(' · ') };
}

const lastStill = {};
export function mountCameraPicker(stage, ctx) {
  const card = (key, name, icon) => `<button type="button" class="px-pick" data-pick="${key}">
    <img alt="" decoding="async" data-pick-img>
    <span class="px-pick-tx"><span class="px-pick-ic">${icon}</span><span><b>${name}</b><small data-pick-line></small></span>${IC.chev(20)}</span>
  </button>`;
  stage.innerHTML = `<div class="m-wrap" data-cam-pick>
    <div class="m-top"><h1 class="m-top-title">Cameras</h1></div>
    <div class="px-picks">${card('security', 'Security', IC.shield(22))}${card('printer', '3D Printer', IC.printer(22))}</div>
  </div>`;
  const root = stage.firstElementChild;
  const part = (key, q) => root.querySelector(`[data-pick="${key}"] ${q}`);
  const update = () => { part('security', '[data-pick-line]').textContent = security().line; };
  for (const k in lastStill) put(part(k, 'img'), lastStill[k]); // back from one of them: the pictures are there at once
  const show = (key, url) => { if (root.isConnected) { lastStill[key] = url; put(part(key, 'img'), url); } else URL.revokeObjectURL(url); };
  const pictures = async () => {
    if (document.hidden) return;
    stillImage('/api/p1s/webcam/snapshot').then((url) => show('printer', url), () => {});
    for (const id of security().ids) { // the first camera that gives a still (the Nest ones only stream)
      const url = await stillImage(stillUrl(id)).catch(() => '');
      if (url) { show('security', url); return; }
    }
  };
  const printer = async () => {
    if (document.hidden) return;
    const s = await getStatus();
    if (!root.isConnected) return;
    const v = view(s);
    part('printer', '[data-pick-line]').textContent = v.active ? `${v.label} · ${v.pct}%` : v.state;
  };
  const both = () => { pictures(); printer(); };
  root.addEventListener('click', (e) => {
    const p = e.target.closest('[data-pick]');
    if (p) { ctx.haptic(6); ctx.go('smarthome', p.dataset.pick); }
  });
  update();
  both();
  const t = setInterval(both, 10000);
  document.addEventListener('visibilitychange', both);
  return { root, update, stop() { clearInterval(t); document.removeEventListener('visibilitychange', both); } };
}

// ---------- Full-screen picture ----------
// Pinch 1x-5x at the pinch point, drag to pan, double-tap for 2.5x, pull down at 1x to close.
// size() gives the picture's own [width, height]; cap is a line of text in the corner (returned as capEl).
export function openViewer(img, { cls = '', label, cap = '', size = () => [img.naturalWidth, img.naturalHeight], onClose }) {
  const box = document.createElement('div');
  box.className = `px-full ${cls}`;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', label);
  box.innerHTML = `<div class="px-full-slot"></div><button type="button" class="m-notch px-full-x" aria-label="Close"><i></i></button>${cap ? `<div class="px-full-cap"><b>${esc(cap)}</b><span></span></div>` : ''}`;
  const slot = box.firstElementChild;
  slot.append(img);
  document.body.append(box);
  const off = new AbortController();
  const on = (el, type, fn, o = {}) => el.addEventListener(type, fn, { signal: off.signal, ...o });
  let z = 1; let tx = 0; let ty = 0; let pull = 0;
  let pinch = null; let pan = null; let tap = null; let moved = false;
  const pts = new Map();

  const frame = () => { const r = slot.getBoundingClientRect(); return { x: r.left + img.offsetLeft, y: r.top + img.offsetTop, w: img.offsetWidth, h: img.offsetHeight }; };
  const clampAxis = (t, off0, len, full) => (len * z <= full ? (full - len * z) / 2 - off0 * z : Math.min(-off0 * z, Math.max(full - (off0 + len) * z, t)));
  const draw = (smooth) => {
    const f = frame();
    if (z <= 1.001) { z = 1; tx = 0; ty = 0; } else {
      const [nw, nh] = size().map((v, i) => v || (i ? f.h : f.w));
      const k = Math.min(f.w / nw, f.h / nh);
      const w = nw * k; const h = nh * k;
      tx = clampAxis(tx, (f.w - w) / 2, w, f.w);
      ty = clampAxis(ty, (f.h - h) / 2, h, f.h);
    }
    img.classList.toggle('smooth', !!smooth);
    img.style.transform = z === 1 ? '' : `translate3d(${tx}px, ${ty}px, 0) scale(${z})`;
  };
  const setPull = (dy, smooth) => {
    pull = dy;
    img.classList.toggle('smooth', !!smooth);
    img.style.transform = dy ? `translate3d(0, ${dy}px, 0)` : '';
    box.style.opacity = dy ? String(Math.max(0.35, 1 - dy / 450)) : '';
  };
  const zoomAt = (to, x, y, smooth) => {
    const f = frame(); const n = Math.min(5, Math.max(1, to));
    tx = x - f.x - (x - f.x - tx) * (n / z);
    ty = y - f.y - (y - f.y - ty) * (n / z);
    z = n;
    draw(smooth);
  };
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    off.abort();
    img.classList.remove('smooth');
    img.style.transform = '';
    onClose(img);
    box.remove();
  };

  const fling = () => { // carries on down and fades, then it is closed
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { close(); return; }
    box.style.pointerEvents = 'none';
    box.animate([{ opacity: box.style.opacity || 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
    const a = img.animate([{ transform: `translate3d(0, ${pull}px, 0)` }, { transform: `translate3d(0, ${pull + 260}px, 0)` }], { duration: 180, easing: 'ease-out', fill: 'forwards' });
    setTimeout(() => { a.cancel(); close(); }, 180);
  };

  on(slot, 'pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button) return;
    e.preventDefault();
    try { slot.setPointerCapture(e.pointerId); } catch { /* gone */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()]; const f = frame();
      if (pull) setPull(0);
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z, qx: ((a.x + b.x) / 2 - f.x - tx) / z, qy: ((a.y + b.y) / 2 - f.y - ty) / z };
      pan = null;
    } else if (pts.size === 1) { moved = false; pan = { x: e.clientX, y: e.clientY, tx, ty, down: null, v: speed() }; pan.v.add(e.clientY, e.timeStamp); }
  });
  on(slot, 'pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()]; const f = frame();
      moved = true;
      z = Math.min(5, Math.max(1, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      tx = (a.x + b.x) / 2 - f.x - pinch.qx * z;
      ty = (a.y + b.y) / 2 - f.y - pinch.qy * z;
      draw();
    } else if (pan) {
      const dx = e.clientX - pan.x; const dy = e.clientY - pan.y;
      if (pan.v) pan.v.add(e.clientY, e.timeStamp);
      if (Math.hypot(dx, dy) > 8) moved = true;
      if (z > 1) { tx = pan.tx + dx; ty = pan.ty + dy; draw(); } else {
        if (pan.down === null && moved) pan.down = dy > Math.abs(dx);
        if (pan.down) setPull(Math.max(0, dy));
      }
    }
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size === 1) { const [p] = [...pts.values()]; pinch = null; pan = { x: p.x, y: p.y, tx, ty, down: false }; return; }
    if (pts.size) return;
    const pinched = !!pinch;
    const v = pan && pan.v ? pan.v.at(e.timeStamp) : 0;
    pinch = null; pan = null;
    if (pull) { if (e.type === 'pointerup' && closes(pull, v, slot.offsetHeight)) { fling(); return; } setPull(0, true); }
    if (z < 1.05 && z !== 1) { z = 1; draw(true); }
    if (e.type !== 'pointerup' || pinched || moved) { tap = null; return; }
    const now = performance.now();
    if (tap && now - tap.t < 320 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 40) {
      tap = null;
      if (z > 1) { z = 1; draw(true); } else zoomAt(2.5, e.clientX, e.clientY, true);
    } else tap = { t: now, x: e.clientX, y: e.clientY };
  };
  on(slot, 'pointerup', up);
  on(slot, 'pointercancel', up);
  on(slot, 'wheel', (e) => { e.preventDefault(); zoomAt(z * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY); }, { passive: false });
  for (const g of ['gesturestart', 'gesturechange']) on(box, g, (e) => e.preventDefault(), { passive: false });
  on(window, 'resize', () => draw());
  on(document, 'keydown', (e) => { if (e.key === 'Escape') close(); });
  on(box.querySelector('.px-full-x'), 'click', close);
  return { close, box, capEl: box.querySelector('.px-full-cap span') };
}

// ---------- Security: cameras, locks and the alarm ----------
export const TILE_MS = 8000;

// One camera: its still refreshed every few seconds, or live video when the camera gives no stills (Nest), or whenever it is full screen.
export function makeCam(tile) {
  const id = tile.dataset.cam;
  const media = tile.querySelector('.cam-media');
  const [img, video] = media.children;
  video.muted = true;
  let wantLive = false; let full = null; let controls = null; let seen = false; let mode = ''; let busy = false; let gone = false;
  const paint = () => {
    const live = mode === 'webrtc' || mode === 'hls';
    media.classList.toggle('vid', live);
    const tag = tile.querySelector('.cam-live');
    tag.hidden = !live && mode !== 'none';
    tag.classList.toggle('off', !live);
    tag.lastChild.textContent = live ? 'Live' : 'Offline';
    tile.classList.toggle('waiting', !live && mode !== 'none' && !img.src);
    if (full && full.capEl) full.capEl.textContent = live ? 'Live' : mode === 'none' ? 'Offline' : mode === 'still' ? 'Pictures every few seconds' : 'Connecting…';
    if (controls) controls.refresh();
  };
  const player = createPlayer({
    id, video,
    fetchStill: (cam) => stillImage(stillUrl(cam)),
    showStill: (url) => put(img, url),
    discardStill: (url) => URL.revokeObjectURL(url),
    onAuth: () => location.replace('/pin.html?next=/mobile'),
    hold() { // the last frame stays up while the video changes source
      if (!media.classList.contains('vid') || !video.videoWidth) return;
      const c = document.createElement('canvas');
      const k = Math.min(1, 1280 / video.videoWidth);
      c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k);
      try { c.getContext('2d').drawImage(video, 0, 0, c.width, c.height); put(img, c.toDataURL('image/jpeg', 0.8)); } catch { return; }
      media.classList.remove('vid');
    },
    release: () => paint(),
    onState(state, m) { mode = state === 'live' ? m : state === 'none' ? 'none' : ''; paint(); },
  });
  const sync = () => { if (!gone && !document.hidden && (full || (wantLive && seen))) player.start(); else player.stop(); };
  const still = async () => {
    if (busy || gone || wantLive || full || !seen || document.hidden) return;
    busy = true;
    try { put(img, await stillImage(stillUrl(id))); mode = 'still'; paint(); } catch { if (!img.src) { wantLive = true; sync(); } } finally { busy = false; }
  };
  return {
    tile, sync, still,
    see(v) { seen = v; sync(); still(); },
    open(name) {
      if (full) return;
      full = openViewer(media, { label: name, cap: name, size: () => (media.classList.contains('vid') ? [video.videoWidth, video.videoHeight] : [img.naturalWidth, img.naturalHeight]),
        onClose() { controls.close(); controls = null; tile.prepend(media); full = null; sync(); if (!gone && wantLive) video.play().catch(() => {}); paint(); } });
      controls = cameraControls(full.box, { id, player });
      if (player.running) video.play().catch(() => {}); // moving a video pauses it
      paint();
      sync();
    },
    stop() { if (full) full.close(); gone = true; player.stop(); if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); },
  };
}

export function mountSecurity(stage, ctx) {
  stage.innerHTML = `<div class="m-wrap" data-sec>
    <div class="m-top"><h1 class="m-top-title">Security</h1></div>
    <div data-sec-devs></div>
    <div class="m-list" data-sec-cams></div>
  </div>`;
  const root = stage.firstElementChild;
  const devs = root.querySelector('[data-sec-devs]');
  const list = root.querySelector('[data-sec-cams]');
  let cams = []; let camKey = null; let devHtml = ''; let armed = ''; let armTimer = 0;
  const seen = new IntersectionObserver((all) => { for (const e of all) { const c = cams.find((x) => x.tile === e.target); if (c) c.see(e.isIntersecting); } }, { root: root.closest('.m-page-body'), rootMargin: '150px 0px' });

  function paintDevices() {
    const rows = [...locksOf(withOverlays()), ...alarmsOf(withOverlays())];
    const html = rows.length ? `<div class="m-sec-h" style="margin-top:6px"><h2>Locks &amp; Alarm</h2></div><div class="m-list" style="margin-bottom:14px">${rows.map((v) => {
      const safe = v.domain === 'lock' ? v.state === 'locked' : v.state !== 'disarmed';
      return `<div class="m-ctrl${safe ? '' : ' on'}"><div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${v.domain !== 'lock' ? IC.shield(19) : safe ? IC.lock(19) : IC.unlock(19)}</span><div class="m-ctrl-tx"><b>${esc(v.name)}</b><small>${esc(v.domain === 'lock' ? lockText(v) : alarmText(v))}</small></div></div></div>
        <div class="px-secacts">${actionsFor(v).map((a) => { const key = `${v.id}|${a.action}`; return `<button type="button" class="m-act-btn${armed === key ? ' danger' : ''}" data-sec-act="${esc(key)}">${armed === key ? 'Tap to Confirm' : esc(a.label)}</button>`; }).join('')}</div>
      </div>`;
    }).join('')}</div>` : '';
    if (html !== devHtml) { devHtml = html; devs.innerHTML = html; }
  }
  function paintCams() {
    const ents = withOverlays();
    const ids = homeCameras(ents, store.settings);
    const key = ids.join();
    if (key === camKey) return;
    camKey = key;
    seen.disconnect();
    cams.forEach((c) => c.stop());
    list.innerHTML = ids.length ? ids.map((id) => {
      const name = cameraLabel((ents[id] && ents[id].name) || id);
      return `<button type="button" class="cam-card waiting" data-cam="${esc(id)}" data-name="${esc(name)}" aria-label="${esc(name)}, full screen">
        <div class="px-img cam-media"><img alt="" decoding="async"><video muted autoplay playsinline disablepictureinpicture tabindex="-1"></video></div>
        <div class="cam-cap"><b>${esc(name)}</b><span class="cam-live" hidden><i></i><span>Live</span></span></div>
      </button>`;
    }).join('') : '<div class="m-empty">No cameras configured.</div>';
    cams = [...list.querySelectorAll('[data-cam]')].map(makeCam);
    cams.forEach((c) => seen.observe(c.tile));
  }
  const update = () => { paintDevices(); paintCams(); };

  const disarmTap = () => { clearTimeout(armTimer); armed = ''; paintDevices(); };
  function askCode(v, action, label) {
    const sheet = ctx.openSheet({ title: `${label} ${v.name}`, html: `<form class="px-code"><input type="password" ${v.attrs.code_format === 'text' ? '' : 'inputmode="numeric" '}maxlength="16" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Code" placeholder="Code"><button type="submit" class="m-act-btn pri">${esc(label)}</button></form>` });
    const form = sheet.body.querySelector('form');
    const [input, btn] = form.elements;
    input.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input.value || btn.disabled) return;
      btn.disabled = true;
      const ok = await securityPost({ action, entity: v.id, code: input.value });
      input.value = ''; btn.disabled = false;
      if (!form.isConnected) return;
      if (ok) ctx.closeSheet(); else { ctx.toast('That didn’t work. Check the code.'); input.focus(); }
    });
  }
  root.addEventListener('click', async (e) => {
    const tile = e.target.closest('[data-cam]');
    if (tile) { ctx.haptic(6); cams.find((c) => c.tile === tile).open(tile.dataset.name); return; }
    const b = e.target.closest('[data-sec-act]');
    if (!b) return;
    ctx.haptic(10);
    const [id, action] = b.dataset.secAct.split('|');
    const v = withOverlays()[id];
    if (!v) return;
    if (needsCode(v, action)) { disarmTap(); askCode(v, action, actionsFor(v).find((a) => a.action === action).label); return; }
    if (armed !== b.dataset.secAct) { clearTimeout(armTimer); armed = b.dataset.secAct; armTimer = setTimeout(disarmTap, 4000); paintDevices(); return; } // a second tap sends it
    disarmTap();
    if (!await securityPost({ action, entity: id })) ctx.toast('That didn’t work. Try again.');
  });
  const shown = () => cams.forEach((c) => { c.sync(); c.still(); });
  document.addEventListener('visibilitychange', shown);
  const timer = setInterval(() => cams.forEach((c) => c.still()), TILE_MS);
  update();
  return { root, update, stop() { clearInterval(timer); clearTimeout(armTimer); seen.disconnect(); document.removeEventListener('visibilitychange', shown); cams.forEach((c) => c.stop()); cams = []; } };
}
