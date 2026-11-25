import { get, subscribe, store, withOverlays, callMulti, lightsPost } from './store.js';
import { lightsState } from './summary.js';
import { esc, clamp } from './util.js';
import { openSheet, sheetHeader, toggleSwitch, paintToggle, svg, segmented } from './sheet.js';
import * as A from './actions.js';
import * as C from './controls.js';

const bind = (id, paint) => {
  const off = subscribe((type, eid) => { if (type === 'snapshot' || eid === id) paint(); });
  return off;
};

const sliderHtml = (label) => `<div class="bar" data-bar role="slider" tabindex="0" aria-orientation="vertical" aria-label="${label}" aria-valuemin="0" aria-valuemax="100"><div class="fill" data-fill><div class="pct" data-pct></div></div><div class="pct" data-pct></div></div>`;

// The tall vertical slider shared by lights and fans. `snap` maps a raw 0-100 value to what is sent; `change` sends it.
function mountSlider(el, { snap, change, keyStep, current, fill }) {
  const bar = el.querySelector('[data-bar]');
  const fillEl = el.querySelector('[data-fill]');
  let dragging = false;
  const show = (p, on) => {
    fillEl.style.height = `${p}%`;
    fillEl.style.background = on ? fill() : 'transparent';
    for (const t of el.querySelectorAll('[data-pct]')) t.textContent = `${p}%`;
    bar.setAttribute('aria-valuenow', String(p));
  };
  const drag = (e) => {
    const r = bar.getBoundingClientRect();
    const p = snap(clamp(((r.bottom - e.clientY) / r.height) * 100, 1, 100));
    show(p, true);
    change(p);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('drag');
    drag(e);
  });
  bar.addEventListener('pointermove', (e) => { if (dragging) drag(e); });
  const end = () => { if (!dragging) return; dragging = false; bar.classList.remove('drag'); bar.dispatchEvent(new CustomEvent('sh:repaint')); };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
  bar.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    change(snap(clamp(current() + dir * keyStep, 1, 100)));
  });
  return { paint: (p, on) => { if (!dragging) show(p, on); }, bar };
}

// Round swatches: no text, each named for assistive technology only.
const ball = (attrs, label, css) => `<button type="button" class="ball" ${attrs} aria-label="${esc(label)}" aria-pressed="false" style="background:${css}"></button>`;
const ballRow = (attr, label, balls) => `<div class="balls" ${attr} role="group" aria-label="${label}">${balls.join('')}</div>`;

// The light popup, for one light or a group: name, slider, color rows, then the toggle. `src` supplies what to show and what to send.
//   src.read() -> { unavailable, on, pct, fill, kelvin, hs } | null     src.caps -> { dim, ct, color }     src.range -> { minK, maxK }
//   src.act -> { toggle(), brightness(pct), temp(kelvin), color(hs) }    src.watch(eid) -> true for entities that repaint it
function lightPopup(src) {
  const { name, caps } = src;
  const ks = caps.ct ? ballRow('data-ks', 'Color temperature', C.temperatureSwatches(src.range).map((k) => ball(`data-k="${k}"`, `${k} kelvin`, C.kelvinCss(k)))) : '';
  const colors = caps.color ? ballRow('data-colors', 'Color', C.COLOR_SWATCHES.map(([h, sat]) => ball(`data-h="${h}" data-s="${sat}"`, `Hue ${h}`, C.hsCss(h, sat)))) : '';
  const dim = !!caps.dim;
  const both = ks || colors ? `${ks}${colors}` : '';
  const html = `
    ${sheetHeader(name)}
    ${dim ? `<div class="lt-body${both ? ' lt-3' : ''}">${both ? `<div class="lt-side">${ks}</div>` : ''}${sliderHtml('Brightness')}${both ? `<div class="lt-side">${colors}</div>` : ''}</div>` : ''}
    ${!dim && both ? `<div class="cl-body sec-pre">${both}</div>` : ''}
    ${toggleSwitch(name)}`;
  const sheet = openSheet({ cls: 'light', label: name, html, onClose: () => off() });
  const el = sheet.el;
  const $ = (q) => el.querySelector(q);
  const slider = dim ? mountSlider(el, {
    snap: Math.round, change: (p) => src.act.brightness(p), keyStep: 5,
    current: () => (src.read() || { pct: 0 }).pct, fill: () => (src.read() || { fill: '#FFD27A' }).fill,
  }) : null;

  function paint() {
    const s = src.read();
    if (!s) { sheet.close(); return; }
    paintToggle($('[data-power]'), s.on, s.unavailable);
    if (slider) slider.paint(s.pct, s.on);
    const stops = [...el.querySelectorAll('[data-k]')];
    if (stops.length) {
      const near = s.kelvin !== undefined && s.on ? stops.reduce((best, b) => (Math.abs(Number(b.dataset.k) - s.kelvin) < Math.abs(Number(best.dataset.k) - s.kelvin) ? b : best)) : null;
      for (const b of stops) { b.classList.toggle('on', b === near); b.setAttribute('aria-pressed', String(b === near)); }
    }
    for (const b of el.querySelectorAll('[data-colors] [data-h]')) {
      const hs = s.hs;
      const sel = !!hs && s.on && Math.abs(Number(b.dataset.h) - hs[0]) < 14 && hs[1] > 40;
      b.classList.toggle('on', sel);
      b.setAttribute('aria-pressed', String(sel));
    }
  }
  if (slider) slider.bar.addEventListener('sh:repaint', paint);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('[data-power]')) src.act.toggle(); else if (b.dataset.k) src.act.temp(Number(b.dataset.k));
    else if (b.dataset.h) src.act.color([Number(b.dataset.h), Number(b.dataset.s)]);
  });
  const off = subscribe((type, eid) => { if (type === 'snapshot' || src.watch(eid)) paint(); });
  paint();
  return sheet;
}

export function openLight(id) {
  const v0 = get(id);
  if (!v0) return null;
  return lightPopup({
    name: v0.name, caps: v0.attrs.caps || {}, range: v0.attrs, watch: (eid) => eid === id,
    read: () => { const v = get(id); return v ? { ...C.lightState(v), unavailable: v.state === 'unavailable' } : null; },
    act: {
      toggle: () => { const v = get(id); if (v) A.toggle(v); },
      brightness: (p) => C.setBrightness(id, p), temp: (k) => C.setColorTemp(id, k), color: (hs) => C.setColor(id, hs),
    },
  });
}

// The Lights pill's group (a whole-house group when Home Assistant has one, else the Kitchen's): the same popup as a single
// light, over lightsState().
export function openLights() {
  const s0 = lightsState(withOverlays(), store.lights);
  if (!s0.exists) return null;
  const read = () => {
    const s = lightsState(withOverlays(), store.lights);
    if (!s.exists) return null;
    const fill = s.hs ? C.hsCss(s.hs[0], s.hs[1]) : s.kelvin ? C.kelvinCss(s.kelvin) : '#FFD27A';
    return { unavailable: s.unavailable, on: s.on, pct: s.pct, fill, kelvin: s.kelvin, hs: s.hs };
  };
  const targets = (cap) => { const s = lightsState(withOverlays(), store.lights); const all = s.group ? [s.group, ...s.liveIds] : s.liveIds; return all.filter((id) => { const v = get(id); return v && (!cap || (v.attrs.caps || {})[cap]); }); };
  const send = (body) => lightsPost(body);
  return lightPopup({
    name: 'Lights', caps: { dim: s0.dim, ct: s0.ct, color: s0.color }, range: s0.range, read,
    watch: (eid) => { const s = lightsState(withOverlays(), store.lights); return eid === s.group || s.ids.includes(eid) || eid.startsWith('light.'); },
    act: {
      toggle: () => {
        const on = !lightsState(withOverlays(), store.lights).on;
        callMulti(targets(), (id) => { const v = get(id); return { state: on ? 'on' : 'off', attrs: on && v.attrs.caps && v.attrs.caps.dim ? { brightness: v.attrs.brightness || 255 } : {} }; }, 'power', { action: 'power', on }, send);
      },
      brightness: (p) => callMulti(targets('dim'), () => ({ state: 'on', attrs: { brightness: Math.max(1, Math.round(clamp(p, 1, 100) * 2.55)) } }), 'brightness', { action: 'brightness', pct: clamp(Math.round(p), 1, 100) }, send, { mode: 'throttle', delay: C.TIMING.brightnessThrottleMs }),
      temp: (k) => callMulti(targets('ct'), () => ({ state: 'on', attrs: { color_temp_kelvin: Math.round(k), color_mode: 'color_temp' } }), 'color_temp', { action: 'color_temp', kelvin: Math.round(k) }, send),
      color: (hs) => callMulti(targets('color'), () => ({ state: 'on', attrs: { hs_color: hs, color_mode: 'hs' } }), 'color', { action: 'color', hs }, send),
    },
  });
}

const presetLabel = (m) => String(m).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export function openFan(id) {
  const v0 = get(id);
  if (!v0) return null;
  const f0 = C.fanState(v0);
  const fnRow = f0.oscillate || f0.direction
    ? `<div class="fn-row">${f0.oscillate ? `<button type="button" class="rb" data-osc aria-label="Oscillate" aria-pressed="false">${svg('swing', 28)}</button>` : ''}${f0.direction ? `<button type="button" class="rb" data-dir aria-label="Direction">${svg('cw', 28)}</button>` : ''}</div>`
    : '';
  const below = [fnRow, f0.preset ? segmented(f0.presets.map((m) => [m, presetLabel(m)]), '', 'data-preset', 'Preset') : ''].filter(Boolean);
  const html = `
    ${sheetHeader(v0.name)}
    ${f0.speed ? `<div class="lt-body">${sliderHtml('Speed')}</div>` : ''}
    ${below.length ? `<div class="cl-body sec-pre">${below.join('')}</div>` : ''}
    ${toggleSwitch(v0.name)}`;
  const sheet = openSheet({ cls: 'fan', label: v0.name, html, onClose: () => off() });
  const el = sheet.el;
  const $ = (q) => el.querySelector(q);
  const slider = f0.speed ? mountSlider(el, {
    snap: (p) => C.snapPct(p, f0.step), change: (p) => C.setFanPercentage(id, p), keyStep: f0.step,
    current: () => C.fanState(get(id) || v0).pct, fill: () => '#8FD8FF',
  }) : null;

  function paint() {
    const v = get(id);
    if (!v) { sheet.close(); return; }
    const s = C.fanState(v);
    paintToggle($('[data-power]'), s.on, v.state === 'unavailable');
    if (slider) slider.paint(s.pct, s.on);
    const osc = $('[data-osc]');
    if (osc) { osc.classList.toggle('on', s.oscillating); osc.setAttribute('aria-pressed', String(s.oscillating)); }
    const dir = $('[data-dir]');
    if (dir) { dir.dataset.dir = s.dir; dir.innerHTML = svg(s.dir === 'reverse' ? 'ccw' : 'cw', 28); dir.setAttribute('aria-label', `Direction ${s.dir}`); }
    for (const b of el.querySelectorAll('[data-preset]')) {
      const sel = s.on && s.presetMode === b.dataset.preset;
      b.classList.toggle('on', sel);
      b.setAttribute('aria-pressed', String(sel));
    }
  }
  if (slider) slider.bar.addEventListener('sh:repaint', paint);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const v = get(id);
    if (!v) return;
    const s = C.fanState(v);
    if (b.matches('[data-power]')) A.toggle(v);
    else if (b.matches('[data-osc]')) C.setFanOscillate(id, !s.oscillating);
    else if (b.matches('[data-dir]')) C.setFanDirection(id, s.dir === 'reverse' ? 'forward' : 'reverse');
    else if (b.dataset.preset) C.setFanPreset(id, b.dataset.preset);
  });
  const off = bind(id, paint);
  paint();
  return sheet;
}

// Any other device: the shared header and, where on/off applies, the same switch.
export function openGeneric(id) {
  const v0 = get(id);
  if (!v0) return null;
  const html = `${sheetHeader(v0.name)}${C.genericToggle(v0) ? toggleSwitch(v0.name) : ''}`;
  const sheet = openSheet({ cls: 'generic', label: v0.name, html, onClose: () => off() });
  const sw = sheet.el.querySelector('[data-power]');
  function paint() {
    const v = get(id);
    if (!v) { sheet.close(); return; }
    const t = C.genericToggle(v);
    if (sw && t) paintToggle(sw, t.on, v.state === 'unavailable');
  }
  if (sw) sw.addEventListener('click', () => { const v = get(id); if (v) A.power(v); });
  const off = bind(id, paint);
  paint();
  return sheet;
}

// The Climate popup is the pair of Nest-style dials in nest.js, whichever thermostat was asked for.
export function openClimate() {
  return import('./nest.js').then((m) => m.openThermostats());
}

export function openDetail(v) {
  if (v.domain === 'light') { openLight(v.id); return true; }
  if (v.domain === 'fan') { openFan(v.id); return true; }
  if (v.domain === 'climate') { openClimate(v.id); return true; }
  openGeneric(v.id);
  return true;
}
