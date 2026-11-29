import { withOverlays, call, subscribe, store } from './store.js';
import { openSheet, closeButton } from './sheet.js';
import { toggle, remember } from './actions.js';
import { setBrightness, kelvinCss } from './controls.js';
import { isDead } from './paddle.js';
import { TIMING, pctOf } from './levels.js';
import { esc, clamp } from './util.js';
import { tileLights, pickerKind, pickerModes, startMode, hsToPoint, pointToHs, kelvinToFrac, fracToKelvin } from './alllights-model.js';

// All Lights: a centered popup of gold tiles (icon, name, toggle) for the lights on a room's plate, and from a tile's icon the
// near-full-screen color picker (HSV wheel, warm to cool white, vertical brightness). Closes on X or an outside tap; the picker on DONE.

const WHEEL = 580;
const TRAVEL = 260; // px of vertical drag for the full 1..100% range of the brightness control
const HOLD_MS = 2500; // after a touch, state echoes do not move the pin or the level

const ICON = {
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17h6"/><path d="M10 20h4"/><path d="M12 3a6.2 6.2 0 0 0-3.3 11.2c.55.65 1.05 1.5 1.05 2.5h4.5c0-1 .5-1.85 1.05-2.5A6.2 6.2 0 0 0 12 3z"/></svg>',
  strip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="9" width="20" height="6" rx="1.2"/><circle cx="5.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="9.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="13.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="17.5" cy="12" r="1.15" fill="currentColor" stroke="none"/></svg>',
};
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="#F4F1EA" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.2M12 19v2.2M2.8 12h2.2M19 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>';
const DROP = '<svg class="al-drop" viewBox="0 0 56 68" aria-hidden="true"><path d="M30 5c-12.4 0-22.5 10.1-22.5 22.6 0 14.8 18 32.4 21.6 36.2a1.4 1.4 0 0 0 1.8 0c3.6-3.8 21.6-21.4 21.6-36.2C52.5 15.1 42.4 5 30 5z" fill="rgba(0,0,0,.28)"/><path d="M28 2.5c-12.4 0-22.5 10.1-22.5 22.6 0 14.8 18 32.4 21.6 36.2a1.4 1.4 0 0 0 1.8 0c3.6-3.8 21.6-21.4 21.6-36.2C50.5 12.6 40.4 2.5 28 2.5z" fill="#F3EFE4"/></svg>';

const sendColor = (id, hs) => call(id, 'light', 'turn_on', { hs_color: hs }, { state: 'on', attrs: { hs_color: hs, color_mode: 'hs' } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs });
const sendWhite = (id, k) => call(id, 'light', 'turn_on', { color_temp_kelvin: k }, { state: 'on', attrs: { color_temp_kelvin: k, color_mode: 'color_temp' } }, { mode: 'throttle', delay: TIMING.brightnessThrottleMs });

const tileHtml = (t) => `<div class="al-tile off" data-id="${esc(t.id)}"><div class="al-body">
  <button type="button" class="al-icon" data-pick aria-label="${esc(t.label)} color and brightness"><span class="al-well">${ICON[t.icon]}</span><span class="al-name">${esc(t.label)}</span></button>
  <button type="button" class="al-band" data-tog role="switch" aria-checked="false" aria-label="${esc(t.label)}"><i class="al-sw"><i class="al-kb"></i></i></button>
</div></div>`;

let live = null;

export function closeAllLights() { if (live) live.sheet.close(true); }

export function openAllLights(room) {
  const tiles = tileLights(room, store.entities, (store.settings || {}).christmas);
  if (!tiles.length) return null;
  const ids = new Set(tiles.map((t) => t.id));
  const n = Math.min(3, tiles.length);
  const html = `<div class="al-head"><b>All Lights</b>${closeButton()}</div><div class="al-grid">${tiles.map(tileHtml).join('')}</div>`;
  let raf = 0;
  let picker = null;
  const sheet = openSheet({
    cls: 'alights', label: 'All Lights', html,
    onClose: () => { unsub(); cancelAnimationFrame(raf); picker = null; if (live && live.sheet === sheet) live = null; },
  });
  sheet.el.style.setProperty('--n', String(n));
  const grid = sheet.el.querySelector('.al-grid');
  const byId = new Map(tiles.map((t) => [t.id, { t, el: grid.querySelector(`.al-tile[data-id="${CSS.escape(t.id)}"]`) }]));

  function paintTiles() {
    raf = 0;
    const ents = withOverlays();
    for (const { t, el } of byId.values()) {
      const v = ents[t.id];
      const dead = isDead(v);
      const on = !dead && v.state === 'on';
      const cls = dead ? 'na' : on ? 'on' : 'off';
      if (v && !dead) remember(v);
      el.classList.remove('on', 'off', 'na');
      el.classList.add(cls);
      el.classList.toggle('nopick', pickerKind(v) === 'none');
      const sw = el.querySelector('[data-tog]');
      sw.setAttribute('aria-checked', String(on));
      sw.setAttribute('aria-disabled', String(dead));
    }
    if (picker) picker.sync();
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paintTiles); };
  const unsub = subscribe((type, id) => { if (type === 'snapshot' || ids.has(id)) schedule(); });

  sheet.onEscape = () => { if (picker) { picker.close(); return true; } return false; };
  sheet.el.addEventListener('click', (e) => {
    const tog = e.target.closest && e.target.closest('[data-tog]');
    const pick = e.target.closest && e.target.closest('[data-pick]');
    const tile = e.target.closest && e.target.closest('.al-tile');
    if (!tile || !(tog || pick)) return;
    const id = tile.dataset.id;
    const v = withOverlays()[id];
    if (isDead(v)) return;
    if (tog) { toggle(v); return; }
    if (pickerKind(v) === 'none' || picker) return;
    picker = openPicker(sheet, byId.get(id).t, () => { picker = null; sheet.layer = null; });
  });
  paintTiles();
  live = { sheet };
  return sheet;
}

function openPicker(sheet, t, onClosed) {
  const id = t.id;
  const v0 = withOverlays()[id];
  const kind = pickerKind(v0);
  const modes = pickerModes(v0);
  const a0 = (v0 && v0.attrs) || {};
  const minK = Number(a0.minK) || 2000;
  const maxK = Number(a0.maxK) || 6500;
  const st = {
    mode: startMode(v0), pct: 0, hs: [0, 0], kelvin: Math.round((minK + maxK) / 2), touched: 0,
  };
  const read = () => {
    const v = withOverlays()[id];
    const a = (v && v.attrs) || {};
    st.pct = v && v.state === 'on' ? pctOf(a.brightness) : 0;
    if (Array.isArray(a.hs_color) && a.hs_color.length === 2) st.hs = [Number(a.hs_color[0]) || 0, Number(a.hs_color[1]) || 0];
    if (a.color_temp_kelvin) st.kelvin = clamp(Number(a.color_temp_kelvin), minK, maxK);
  };
  read();

  const stops = Array.from({ length: 9 }, (_, i) => `${kelvinCss(Math.round(minK + ((maxK - minK) * i) / 8))} ${i * 12.5}%`).join(',');
  const stage = kind === 'full' ? `<div class="al-stage" data-stage><i class="al-wheel"></i><i class="al-white" style="background:linear-gradient(180deg,${stops})"></i><div class="al-pin" aria-hidden="true">${DROP}<span class="al-pico">${ICON[t.icon]}</span><i class="al-dot"></i></div></div>`
    : `<div class="al-solo"><span class="al-solowell">${ICON[t.icon]}</span><b>${esc(t.label)}</b></div>`;
  const both = modes.color && modes.white;
  const modeBtns = kind === 'full' ? `<div class="al-modes" role="group" aria-label="Mode">${modes.color ? '<button type="button" class="al-mode" data-pm="color" aria-label="Color" aria-pressed="false"><i class="al-mini"></i></button>' : ''}${modes.white ? '<button type="button" class="al-mode" data-pm="white" aria-label="White" aria-pressed="false"><i class="al-swatch"></i></button>' : ''}</div>` : '';
  const el = document.createElement('div');
  el.className = 'al-pickscrim';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', t.label);
  el.tabIndex = -1;
  el.innerHTML = `<div class="al-picker${kind === 'full' ? '' : ' solo'}">
    <button type="button" class="al-done" data-done>DONE</button>
    ${stage}${modeBtns}
    <div class="al-bri"><span class="al-pct">0%</span><div class="al-btn" data-bri role="slider" tabindex="0" aria-label="Brightness" aria-valuemin="1" aria-valuemax="100" aria-valuenow="0"><i class="al-fill"></i><span class="al-sun">${SUN}</span></div></div>
  </div>`;
  sheet.scrim.append(el);
  sheet.layer = el;
  const q = (s) => el.querySelector(s);
  const pin = q('.al-pin'); const stageEl = q('[data-stage]'); const fill = q('.al-fill'); const pct = q('.al-pct'); const bri = q('[data-bri]');
  const wheel = q('.al-wheel'); const white = q('.al-white');

  const paint = () => {
    if (stageEl) {
      const white_ = st.mode === 'white';
      wheel.hidden = white_; white.hidden = !white_;
      const p = white_ ? { x: 0.5, y: kelvinToFrac(st.kelvin, minK, maxK) } : hsToPoint(st.hs[0], st.hs[1]);
      pin.style.setProperty('--x', `${(p.x * WHEEL).toFixed(1)}px`);
      pin.style.setProperty('--y', `${(p.y * WHEEL).toFixed(1)}px`);
      for (const b of el.querySelectorAll('[data-pm]')) {
        const sel = both ? b.dataset.pm === st.mode : true;
        b.classList.toggle('sel', sel);
        b.setAttribute('aria-pressed', String(sel));
      }
    }
    fill.style.height = `${st.pct}%`;
    pct.textContent = `${st.pct}%`;
    bri.setAttribute('aria-valuenow', String(st.pct));
    const solo = q('.al-solowell');
    if (solo) solo.style.opacity = String(0.35 + 0.65 * (st.pct / 100));
  };

  const unit = (e) => {
    const r = stageEl.getBoundingClientRect();
    return { nx: ((e.clientX - r.left) / r.width - 0.5) * 2, ny: ((e.clientY - r.top) / r.height - 0.5) * 2, fy: (e.clientY - r.top) / r.height };
  };
  const place = (e) => {
    const { nx, ny, fy } = unit(e);
    if (st.mode === 'white') {
      st.kelvin = fracToKelvin(clamp(fy, 0, 1), minK, maxK);
      sendWhite(id, st.kelvin);
    } else {
      st.hs = pointToHs(nx, ny);
      sendColor(id, st.hs);
    }
    paint();
  };
  let dragging = false;
  if (stageEl) {
    stageEl.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button > 0) return;
      const { nx, ny } = unit(e);
      if (Math.hypot(nx, ny) > 1.06) return;
      dragging = true; st.touched = performance.now();
      try { stageEl.setPointerCapture(e.pointerId); } catch { /* capture unavailable */ }
      e.preventDefault();
      place(e);
    });
    stageEl.addEventListener('pointermove', (e) => { if (dragging) { st.touched = performance.now(); place(e); } });
    const end = () => { dragging = false; st.touched = performance.now(); };
    stageEl.addEventListener('pointerup', end);
    stageEl.addEventListener('pointercancel', end);
  }

  // Brightness: a vertical drag moves the level relative to where it started (never below 1%); arrow keys step by 5.
  let bd = null;
  const setLevel = (p) => {
    const next = clamp(Math.round(p), 1, 100);
    if (next === st.pct) return;
    st.pct = next; st.touched = performance.now();
    setBrightness(id, next);
    paint();
  };
  bri.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button > 0) return;
    bd = { y: e.clientY, p: st.pct };
    st.touched = performance.now();
    try { bri.setPointerCapture(e.pointerId); } catch { /* capture unavailable */ }
    e.preventDefault();
  });
  bri.addEventListener('pointermove', (e) => { if (bd) setLevel(bd.p + ((bd.y - e.clientY) / TRAVEL) * 100); });
  const bend = () => { bd = null; st.touched = performance.now(); };
  bri.addEventListener('pointerup', bend);
  bri.addEventListener('pointercancel', bend);
  bri.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 5 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -5 : 0;
    if (!d) return;
    e.preventDefault();
    setLevel((st.pct || 0) + d);
  });

  el.addEventListener('click', (e) => {
    const mode = e.target.closest && e.target.closest('[data-pm]');
    if (mode) { if (both) { st.mode = mode.dataset.pm; paint(); } return; }
    if ((e.target.closest && e.target.closest('[data-done]')) || e.target === el) { e.stopPropagation(); close(); }
  });

  function close() {
    if (!el.isConnected) return;
    el.remove();
    onClosed();
  }
  // State echoes update the picker only when no finger has touched it lately, so the pin never fights the drag.
  const sync = () => {
    if (!el.isConnected || dragging || bd || performance.now() - st.touched < HOLD_MS) return;
    read();
    paint();
  };
  paint();
  el.focus({ preventScroll: true });
  return { close, sync };
}
