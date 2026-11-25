import { get, subscribe, store, call, servicePost } from './store.js';
import { esc, ms } from './util.js';
import { openSheet, sheetHeader, backRow, bindBack } from './sheet.js';
import { CLIMATE_PILLS } from './layout.js';
import { findClimate } from './summary.js';
import * as D from './dial.js';

const HEAT = '#FF7A1A';
const COOL = '#2E9BFF';
const LEAF = '<svg class="lf" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19c0-8 5-13 14-14 0 9-4 14-12 14M5 19c2-5 5-8 9-10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const fmt = (n) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toFixed(1));
const haptic = () => { try { if (navigator.vibrate) navigator.vibrate(6); } catch { /* no vibration motor */ } };

const HC = `<span class="ic">${ms('thermostat', 36)}<i class="au">A</i></span>`;
const ICON = {
  heat: () => ms('mode_heat', 36), cool: () => ms('ac_unit', 36), heat_cool: () => HC, auto: () => HC,
  off: () => ms('power_settings_new', 36), eco: () => LEAF, fan: () => ms('mode_fan', 30),
};
const CHIP_ICON = { heat: () => ms('mode_heat', 26), cool: () => ms('ac_unit', 26), heat_cool: () => ms('thermostat', 26), auto: () => ms('thermostat', 26), off: () => ms('power_settings_new', 26) };
const MODE_LABEL = { heat: 'Heat', cool: 'Cool', heat_cool: 'Heat\u00B7Cool', auto: 'Heat\u00B7Cool', off: 'Off', fan_only: 'Fan', dry: 'Dry' };

// One Nest-style thermostat: a metal ring around a black glass face. Turning the ring (12 degrees = one detent = one step)
// moves the setpoint; nothing is sent until the finger has been up for 800 ms. The face opens its own mode menu.
const nestHtml = (id, label) => `<section class="nz" data-id="${esc(id)}">${sheetHeader(label)}
    <div class="nest" data-nest>
      <div class="nr-ring" data-ring role="slider" tabindex="0" aria-label="${esc(label)} setpoint" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="nr-metal" data-metal></div><div class="nr-knurl" data-knurl></div></div>
      <div class="nr-bevel"></div>
      <div class="nf" data-face>
        <svg class="nf-svg" viewBox="0 0 436 436" aria-hidden="true" data-svg></svg>
        <div class="nf-c" data-center></div>
        <div class="nm" data-menu hidden></div>
      </div>
      <div class="nkl">${['target', 'low', 'high'].map((k) => `<i class="nkb ${k}" data-knob="${k}" hidden></i>`).join('')}</div>
    </div>
  </section>`;

// The Climate popup: both floors side by side, Main Floor on the left and Second Floor on the right, each a full Nest with its
// own ring, setpoint timer and mode menu. The names are the explicit labels in CLIMATE_PILLS; the entities are found the same way
// the side panel finds them. A floor with no thermostat is left out.
export function openThermostats() {
  const taken = [];
  const floors = [];
  for (const cfg of CLIMATE_PILLS) {
    const id = findClimate(store.entities, cfg, taken);
    if (id) { taken.push(id); floors.push({ id, label: cfg.name }); }
  }
  if (!floors.length) return null;
  let parts = [];
  const sheet = openSheet({
    cls: `climate${floors.length > 1 ? ' two' : ''}`, label: 'Climate',
    html: `${backRow('Climate')}<div class="nests">${floors.map((f) => nestHtml(f.id, f.label)).join('')}</div>`,
    onClose: () => parts.forEach((x) => x.destroy()),
    page: true,
  });
  bindBack(sheet);
  sheet.scrim.classList.add('nest-scrim');
  parts = floors.map((f, i) => mountNest(sheet.el.querySelectorAll('.nz')[i], f.id));
  return sheet;
}

function mountNest(el, id) {
  const v0 = get(id);
  const unit = (store.config && store.config.tempUnit) || '\u00B0F';
  const $ = (q) => el.querySelector(q);
  const nest = $('[data-nest]'); const ring = $('[data-ring]'); const face = $('[data-face]'); const menu = $('[data-menu]');
  const knobs = Object.fromEntries([...el.querySelectorAll('[data-knob]')].map((k) => [k.dataset.knob, k]));
  const svgEl = $('[data-svg]'); const center = $('[data-center]'); const metal = $('[data-metal]'); const knurl = $('[data-knurl]');

  let shown = null;
  let drag = null;
  let pend = null;
  let awaiting = null;
  let menuTimer = 0;
  let menuOpen = false;
  let sig = '';
  let lastWhich = 'high';

  const state = () => D.thermoState(get(id) || v0, unit);
  const live = (s) => {
    if (!shown) return {};
    return s.range ? { low: shown.low, high: shown.high } : { target: shown.target };
  };
  const val = (s, k) => (shown && shown[k] !== undefined ? shown[k] : s[k]);

  function shake() {
    nest.classList.remove('shake');
    void nest.offsetWidth;
    nest.classList.add('shake');
  }

  function send() {
    if (!pend) return;
    clearTimeout(pend.timer);
    pend = null;
    const s = state();
    if (!shown || s.dead || s.off) { shown = null; paint(); return; }
    const a = D.setpointAction(s, s.range ? { low: shown.low, high: shown.high } : { target: shown.target });
    const sent = a.data;
    shown = null;
    awaiting = sent;
    call(id, 'climate', a.service, a.data, a.optimistic, {
      mode: 'now',
      send: (d) => servicePost({ domain: 'climate', service: a.service, entity_id: id, data: d }),
    });
  }
  function flush() { if (pend) send(); }

  function paint() {
    const v = get(id);
    if (!v) return;
    const s = D.thermoState(v, unit);
    if (awaiting && !v.pending) {
      const real = store.entities[id] ? D.thermoState(store.entities[id], unit) : s;
      const same = Object.entries(awaiting).every(([k, x]) => Math.abs(Number(real[{ temperature: 'target', target_temp_low: 'low', target_temp_high: 'high' }[k]]) - x) < 0.01);
      if (!same) shake();
      awaiting = null;
    }
    const sh = live(s);
    const status = D.statusOf(s, sh);
    const t = val(s, 'target'); const lo = val(s, 'low'); const hi = val(s, 'high');
    const key = [s.dead, s.off, s.range, s.mode, s.min, s.max, s.current, t, lo, hi, status, s.action, drag ? 1 : 0, shown ? `${shown.target}|${shown.low}|${shown.high}` : '', v.name].join('~');
    if (key !== sig) {
      sig = key;
      const ref = s.range ? lo : t;
      const rot = s.dead || s.off || ref === undefined ? 0 : (ref / s.step) * D.DETENT_DEG;
      metal.style.transform = `rotate(${rot}deg)`;
      knurl.style.transform = `rotate(${rot}deg)`;
      nest.classList.toggle('off', s.off);
      nest.classList.toggle('dead', s.dead);
      const tint = D.tintOf(s, status);
      nest.classList.toggle('m-heat', tint.mode === 'heat');
      nest.classList.toggle('m-cool', tint.mode === 'cool');
      nest.classList.toggle('m-hc', tint.mode === 'hc');
      nest.classList.toggle('lv-1', tint.heatEnd);
      nest.classList.toggle('lv-2', tint.coolEnd);
      paintFace(s, status, t, lo, hi);
      paintKnobs(s, t, lo, hi);
      ring.setAttribute('aria-disabled', String(s.dead || s.off));
      ring.setAttribute('aria-valuemin', String(s.min));
      ring.setAttribute('aria-valuemax', String(s.max));
      ring.setAttribute('aria-valuenow', String(s.range ? (lastWhich === 'low' ? lo : hi) : (t ?? '')));
    }
    if (menuOpen) paintMenu(s);
  }

  function paintKnobs(s, t, lo, hi) {
    const at = s.dead || s.off ? {} : s.range ? { low: lo, high: hi } : { target: t };
    for (const [k, node] of Object.entries(knobs)) {
      const v = at[k];
      const hide = v === undefined;
      if (node.hidden !== hide) node.hidden = hide;
      if (hide) continue;
      const [x, y] = D.knobAt(v, s.min, s.max);
      node.style.setProperty('--kx', x.toFixed(1));
      node.style.setProperty('--ky', y.toFixed(1));
      node.classList.toggle('grab', !!drag && drag.which === k);
    }
  }

  function paintFace(s, status, t, lo, hi) {
    const { min, max } = s;
    const parts = [`<path class="nk" d="${D.tickPath({ min, max, len: 14 })}"/>`];
    if (!s.dead) {
      const tint = D.tintOf(s, status);
      const point = s.range ? null : t;
      if (s.range) {
        parts.push(`<path class="nb" d="${D.arcPath(lo, hi, min, max)}"/>`);
        if (tint.mode === 'hc') {
          const mid = (lo + hi) / 2;
          parts.push(arcStack(lo, mid, HEAT, min, max, tint.heatEnd));
          parts.push(arcStack(mid, hi, COOL, min, max, tint.coolEnd));
          if (s.current < lo) parts.push(arcStack(s.current, lo, HEAT, min, max, true));
          else if (s.current > hi) parts.push(arcStack(hi, s.current, COOL, min, max, true));
        }
      } else if (tint.mode && point !== undefined) {
        const [a, b] = s.current < point ? [s.current, point] : [point, s.current];
        const pad = Math.max(0, 1 - (b - a)) / 2;
        parts.push(arcStack(a - pad, b + pad, tint.mode === 'heat' ? HEAT : COOL, min, max, tint.heatEnd));
      }
      const marks = s.range ? [lo, hi] : point !== undefined ? [point] : [];
      for (const m of marks) parts.push(`<path class="nk em" d="${D.tickPath({ min, max, from: m - 2, to: m + 2, len: 18 })}"/>`);
      if (marks.length === 1 && s.current !== undefined) {
        const [a, b] = s.current < marks[0] ? [s.current, marks[0]] : [marks[0], s.current];
        parts.push(`<path class="nk rg" d="${D.tickPath({ min, max, from: a, to: b, len: 22 })}"/>`);
      }
      if (s.range) parts.push(`<path class="nk rg" d="${D.tickPath({ min, max, from: lo, to: hi, len: 22 })}"/>`);
      parts.push(`<path class="nk cu" d="${D.tickAt(s.current, min, max, 28)}"/>`);
      const [lx, ly] = D.pointAt(s.current, min, max, 160);
      parts.push(`<text class="cn" x="${lx.toFixed(1)}" y="${(ly + 7).toFixed(1)}" text-anchor="middle">${fmt(s.current)}</text>`);
      if (marks.length) {
        marks.forEach((m, i) => parts.push(`<path class="nk sp${s.range ? (i ? ' hi' : ' lo') : ''}" d="${D.tickAt(m, min, max, 40)}"/>`));
        const orig = s.range ? null : drag && drag.from;
        if (orig !== undefined && orig !== null && orig !== point) { const [gx, gy] = D.pointAt(orig, min, max, 178); parts.push(`<circle class="gd" cx="${gx.toFixed(1)}" cy="${gy.toFixed(1)}" r="4.5"/>`); }
      }
    }
    svgEl.innerHTML = parts.join('');

    let inner;
    if (s.dead) inner = '<span class="big dash">\u2014</span>';
    else if (s.off) inner = '<span class="big offw">Off</span>';
    else {
      const tint = D.tintOf(s, status);
      const label = status === 'heating' ? 'Heating' : status === 'cooling' ? 'Cooling' : tint.mode ? MODE_LABEL[s.mode] : 'Idle';
      const big = s.range
        ? `<span class="big two"><b class="lo">${fmt(lo)}</b><i>\u2013</i><b class="hi">${fmt(hi)}</b></span>`
        : `<span class="big">${t !== undefined ? fmt(t) : ''}<sup>\u00B0</sup></span>`;
      inner = `<span class="st ${status} t-${tint.mode || 'none'}${tint.live ? ' live' : ''}">${label}</span>${big}`;
    }
    const chip = s.dead ? '' : `<span class="chip" data-chip>${(CHIP_ICON[s.mode] || (() => ''))()}<span>${esc(MODE_LABEL[s.mode] || s.mode)}</span></span>`;
    center.innerHTML = `${inner}${chip}`;
  }

  const arcStack = (a, b, color, min, max, live) => {
    const d = D.arcPath(a, b, min, max);
    return `<g${live ? '' : ' class="dm"'}><path class="ng h1" style="stroke:${color}" d="${d}"/><path class="ng h2" style="stroke:${color}" d="${d}"/><path class="ng h3" style="stroke:${color}" d="${d}"/><path class="ng sd" style="stroke:${color}" d="${d}"/></g>`;
  };

  function paintMenu(s) {
    const items = D.menuItems(s);
    const sigM = items.map((i) => `${i.key}${i.on ? '*' : ''}`).join(',');
    if (menu.dataset.sig === sigM) return;
    menu.dataset.sig = sigM;
    const btn = (i, cls) => `<button type="button" class="mi ${cls}${i.on ? ' on' : ''}" ${i.kind === 'mode' ? `data-mode="${esc(i.key)}"` : i.kind === 'eco' ? 'data-preset="eco"' : 'data-fan'} aria-pressed="${i.on}">${(ICON[i.key] || (() => ''))()}<span>${esc(i.label)}</span></button>`;
    const modes = items.filter((i) => i.kind === 'mode'); const extra = items.filter((i) => i.kind !== 'mode');
    menu.innerHTML = `<span class="mh">Mode</span><div class="mg">${modes.map((i) => btn(i, `m m-${i.key}`)).join('')}</div>${extra.length ? `<div class="mx">${extra.map((i) => btn(i, `x x-${i.key}`)).join('')}</div>` : ''}`;
  }

  function setMenu(open) {
    menuOpen = open;
    clearTimeout(menuTimer);
    menu.hidden = !open;
    face.classList.toggle('menu', open);
    if (open) { delete menu.dataset.sig; paintMenu(state()); menuTimer = setTimeout(() => setMenu(false), D.MENU_IDLE_MS); }
  }

  face.addEventListener('pointerdown', () => { if (menuOpen) { clearTimeout(menuTimer); menuTimer = setTimeout(() => setMenu(false), D.MENU_IDLE_MS); } });
  face.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.mi');
    if (b) {
      const s = state();
      const item = D.menuItems(s).find((i) => (i.kind === 'mode' ? b.dataset.mode === i.key : i.kind === 'eco' ? b.dataset.preset === 'eco' : 'fan' in b.dataset));
      if (item) {
        const a = D.menuAction(item, s);
        flush();
        call(id, 'climate', a.service, a.data, a.optimistic);
      }
      setMenu(false);
      return;
    }
    if (menuOpen) { setMenu(false); return; }
    if (state().dead) return;
    setMenu(true);
  });

  const degAt = (e) => {
    const r = nest.getBoundingClientRect();
    return (Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180) / Math.PI;
  };

  // The ring turns the setpoint in 12 degree detents; a knob follows the finger along the track instead. Either one starts here.
  const start = (e, holder, knob) => {
    if (e.button) return;
    const s = state();
    if (s.dead || s.off) return;
    e.stopPropagation();
    setMenu(false);
    if (pend) { clearTimeout(pend.timer); pend = null; }
    const cur = { target: val(s, 'target'), low: val(s, 'low'), high: val(s, 'high') };
    const deg = degAt(e);
    const which = knob || (s.range ? D.nearerEnd(deg, cur.low, cur.high, s) : 'target');
    if (s.range) lastWhich = which;
    drag = { turn: D.createTurn(deg), which, base: cur[which], from: cur[which], s, perStep: knob ? D.trackDegPerStep(s) : D.DETENT_DEG };
    shown = s.range ? { low: cur.low, high: cur.high } : { target: cur.target };
    try { holder.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    nest.classList.add('turning');
    sig = '';
    paint();
  };
  const move = (e) => {
    if (!drag) return;
    const { s, which } = drag;
    const next = D.turnedValue(drag.base, drag.turn(degAt(e)), s, drag.perStep);
    if (s.range) {
      const r = D.movedRange(which, next, shown.low, shown.high, s);
      if (r.low === shown.low && r.high === shown.high) return;
      shown = r;
    } else {
      if (next === shown.target) return;
      shown = { target: next };
    }
    haptic();
    paint();
  };
  const end = () => {
    if (!drag) return;
    const s = drag.s;
    const changed = s.range ? shown.low !== s.low || shown.high !== s.high : shown.target !== s.target;
    drag = null;
    nest.classList.remove('turning');
    sig = '';
    if (changed) pend = { timer: setTimeout(send, D.SEND_DELAY_MS) }; else shown = null;
    paint();
  };
  ring.addEventListener('pointerdown', (e) => start(e, ring, null));
  for (const [k, node] of Object.entries(knobs)) node.addEventListener('pointerdown', (e) => start(e, node, k));
  for (const node of [ring, ...Object.values(knobs)]) {
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  ring.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const s = state();
    if (s.dead || s.off) return;
    if (pend) { clearTimeout(pend.timer); pend = null; }
    const cur = { target: val(s, 'target'), low: val(s, 'low'), high: val(s, 'high') };
    if (s.range) shown = D.movedRange(lastWhich, cur[lastWhich] + dir * s.step, cur.low, cur.high, s);
    else shown = { target: D.turnedValue(cur.target, dir * D.DETENT_DEG, s) };
    pend = { timer: setTimeout(send, D.SEND_DELAY_MS) };
    sig = '';
    paint();
  });

  const off = subscribe((type, eid) => { if (type === 'snapshot' || eid === id) paint(); });
  paint();
  return { destroy() { off(); flush(); clearTimeout(menuTimer); } };
}
