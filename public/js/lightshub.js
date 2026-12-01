// Lights hub — Option B accordion: collapsed rooms, on/off rows, dimmer popup (no inline sliders).
import { withOverlays, subscribe, call } from './store.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { roomList } from './home.js';
import { gangsOf, stripRoom } from './rooms.js';
import { toggle } from './actions.js';
import { esc, clamp } from './util.js';
import { roomStyle, iconSvg } from './roomstyle.js';
import { iconKind } from './alllights-model.js';
import { lightState, setBrightness, setColorTemp, setColor, COLOR_SWATCHES, temperatureSwatches, kelvinCss, hsCss } from './controls.js';

function isLightId(id) {
  const s = String(id || '');
  return s.startsWith('light.') || s.startsWith('switch.');
}

const ENTITY_ID_RE = /^(light|switch|fan|media_player|binary_sensor|sensor)\.[a-z0-9_]+$/i;
const RAW_SLUG_RE = /^[a-z0-9]+(?:[._][a-z0-9]+)+$/;
const ACRONYMS = new Set(['tv', 'rgb', 'led', 'ha', 'wled', 'p1s', 'os', 'am', 'pm', 'wifi', 'wiz', 'adb']);

export function looksLikeEntityId(value) {
  const s = String(value || '').trim();
  if (!s) return true;
  if (ENTITY_ID_RE.test(s)) return true;
  if (/_/.test(s) && !/\s/.test(s) && RAW_SLUG_RE.test(s)) return true;
  return false;
}

function titleCaseName(s) {
  return String(s || '').split(/\s+/).filter(Boolean).map((w) => {
    const m = w.match(/^([a-z0-9]+)('s)$/i);
    if (m) return m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + m[2].toLowerCase();
    const low = w.toLowerCase();
    if (ACRONYMS.has(low)) return low === 'wiz' ? 'WiZ' : low.toUpperCase();
    return low.charAt(0).toUpperCase() + low.slice(1);
  }).join(' ');
}

export function humanizeEntityId(id) {
  let s = String(id || '').trim();
  s = s.replace(/^(light|switch|fan|media_player|binary_sensor|sensor)\./i, '');
  s = s.replace(/holliday/gi, 'holiday');
  s = s.replace(/_s_/g, "'s ");
  s = s.replace(/[._]+/g, ' ');
  return titleCaseName(s);
}

export function prettyLightLabel(id, ents, room, fallback) {
  const v = ents && ents[id];
  const candidates = [fallback, v && v.full, v && v.fname, v && v.name];
  let name = '';
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s && !looksLikeEntityId(s)) { name = s; break; }
  }
  if (!name) name = humanizeEntityId(id);
  return stripRoom(name, room && room.name, room && room.area);
}

function lightEntries(room, ents) {
  const out = [];
  const seen = new Set();
  const gangs = gangsOf(room, ents || {});
  const byId = new Map(gangs.map((g) => [g.id, g]));
  for (const s of (room && room.switches) || []) {
    const id = s.entity || s.id;
    if (!isLightId(id) || seen.has(id)) continue;
    const g = byId.get(id);
    if (g && g.kind === 'fan') continue;
    seen.add(id);
    out.push({ id, label: prettyLightLabel(id, ents, room, s.label), icon: iconKind(id, prettyLightLabel(id, ents, room, s.label)) });
  }
  return out;
}

function switchableLights(room, ents) {
  return lightEntries(room, ents).map((e) => e.id);
}

function isLit(id, ents) {
  return !!(ents && ents[id] && ents[id].state === 'on');
}

function pillsOn(entries, ents) {
  return (entries || []).filter((e) => isLit(e.id, ents)).length;
}

function roomsWithLights(list, ents) {
  return (list || []).filter((r) => switchableLights(r, ents).length);
}

function roomOn(room, ents) {
  return pillsOn(lightEntries(room, ents), ents) > 0;
}

function sortRooms(list, ents) {
  return roomsWithLights(list, ents).slice().sort((a, b) => {
    const ao = roomOn(a, ents) ? 0 : 1;
    const bo = roomOn(b, ents) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function totalOn(list, ents) {
  let n = 0;
  for (const r of roomsWithLights(list, ents)) n += pillsOn(lightEntries(r, ents), ents);
  return n;
}

function allOnIds(list, ents) {
  const ids = [];
  for (const r of roomsWithLights(list, ents)) {
    for (const id of switchableLights(r, ents)) {
      const v = ents[id];
      if (v && v.state === 'on') ids.push(id);
    }
  }
  return ids;
}

const ICON = {
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17h6"/><path d="M10 20h4"/><path d="M12 3a6.2 6.2 0 0 0-3.3 11.2c.55.65 1.05 1.5 1.05 2.5h4.5c0-1 .5-1.85 1.05-2.5A6.2 6.2 0 0 0 12 3z"/></svg>',
  strip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="9" width="20" height="6" rx="1.2"/><circle cx="5.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="9.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="13.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="17.5" cy="12" r="1.15" fill="currentColor" stroke="none"/></svg>',
};

const CHEV = '<svg class="lh-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 9.5l6.5 6.5 6.5-6.5"/></svg>';

function switchHtml(on, attrs) {
  return `<button type="button" class="lh-sw${on ? ' on' : ''}" ${attrs} aria-pressed="${on ? 'true' : 'false'}"><i></i></button>`;
}

function wellStyle(v) {
  if (!v || v.state !== 'on') return '';
  const st = lightState(v);
  return st.fill ? ` style="--c:${esc(st.fill)}"` : '';
}

function rowHtml(entry, ents) {
  const v = ents && ents[entry.id];
  const lit = !!(v && v.state === 'on');
  const st = v ? lightState(v) : { dim: false, pct: 0 };
  const pct = lit && st.dim && st.pct > 0 ? `<span class="lh-pct">${st.pct}%</span>` : '';
  return `<div class="lh-row${lit ? ' on' : ''}" data-light="${esc(entry.id)}">
    <span class="lh-well${lit ? ' on' : ''}"${wellStyle(v)} aria-hidden="true">${ICON[entry.icon] || ICON.bulb}</span>
    <span class="lh-label">${esc(entry.label)}</span>
    ${pct}
    ${switchHtml(lit, `data-light-tog="${esc(entry.id)}"`)}
  </div>`;
}

function cardHtml(room, ents, open) {
  const entries = lightEntries(room, ents);
  const n = pillsOn(entries, ents);
  const on = n > 0;
  const style = roomStyle(room);
  const count = `<span class="lh-n">${n} of ${entries.length} on</span>`;
  const rows = open ? `<div class="lh-lights">${entries.map((e) => rowHtml(e, ents)).join('')}</div>` : '';
  return `<article class="lh-card${on ? ' on' : ''}${open ? ' open' : ''}" data-room="${esc(room.key)}" aria-expanded="${open ? 'true' : 'false'}">
    <header class="lh-hd" data-hd>
      <span class="lh-ric" aria-hidden="true">${iconSvg(style.icon)}</span>
      <div class="lh-meta"><b class="lh-name">${esc(room.name)}</b>${count}</div>
      ${CHEV}
      ${switchHtml(on, 'data-master')}
    </header>
    ${rows}
  </article>`;
}

function membersOf(room, ents) {
  const m = room && room.whole && Array.isArray(room.whole.members) ? room.whole.members : switchableLights(room, ents);
  return m.filter((id) => isLightId(id) && !String(id).startsWith('fan.'));
}

function setRoom(room, on, ents) {
  const ids = membersOf(room, ents);
  const service = on ? 'turn_on' : 'turn_off';
  for (const id of ids) {
    const domain = String(id).split('.')[0];
    call(id, domain, service, {}, { state: on ? 'on' : 'off' });
  }
}

function entityOf(id) {
  const v = withOverlays()[id];
  return v || null;
}

function flip(id) {
  const v = entityOf(id);
  if (v) toggle(v);
}

function dimmable(v) {
  if (!v || v.domain !== 'light') return false;
  const caps = (v.attrs && v.attrs.caps) || {};
  return !!caps.dim;
}

function openDimmer(root, entry, closeBtn) {
  closeDimmer(root);
  const v0 = entityOf(entry.id);
  const st0 = v0 ? lightState(v0) : { on: false, dim: false, ct: false, color: false, pct: 0, fill: '#FFD27A' };
  const canDim = dimmable(v0);
  const canCt = !!(st0.ct);
  const canColor = !!(st0.color);
  const attrs = (v0 && v0.attrs) || {};
  const temps = canCt ? temperatureSwatches(attrs, 5) : [];
  const panel = document.createElement('div');
  panel.className = 'lh-dim';
  panel.setAttribute('data-lh-dim', '');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', entry.label);
  const bri = canDim ? `<div class="lh-dim-bri" data-bri role="slider" tabindex="0" aria-label="Brightness" aria-valuemin="1" aria-valuemax="100" aria-valuenow="${st0.pct}"><i class="lh-dim-fill"></i><i class="lh-dim-knob"></i></div>` : '';
  const temp = temps.length ? `<div class="lh-dim-temps" data-temps>${temps.map((k) => `<button type="button" class="lh-chip" data-k="${k}" aria-label="${k} kelvin" style="--c:${kelvinCss(k)}"></button>`).join('')}</div>` : '';
  const colors = canColor ? `<div class="lh-dim-colors" data-colors>${COLOR_SWATCHES.map((hs) => `<button type="button" class="lh-chip" data-hs="${hs[0]},${hs[1]}" aria-label="Color" style="--c:${hsCss(hs[0], hs[1])}"></button>`).join('')}</div>` : '';
  panel.innerHTML = `<div class="lh-dim-card">
    <button type="button" class="lh-dim-x" data-lh-dim-close aria-label="Close">${closeBtn}</button>
    <div class="lh-dim-top">
      <span class="lh-well${st0.on ? ' on' : ''}" data-dim-well${st0.on && st0.fill ? ` style="--c:${esc(st0.fill)}"` : ''} aria-hidden="true">${ICON[entry.icon] || ICON.bulb}</span>
      <div class="lh-dim-meta"><b data-dim-name>${esc(entry.label)}</b><span class="lh-dim-pct" data-dim-pct>${canDim ? `${st0.on ? st0.pct : 0}%` : ''}</span></div>
      ${switchHtml(st0.on, 'data-lh-dim-tog')}
    </div>
    ${bri}${temp}${colors}
  </div>`;
  panel.dataset.id = entry.id;
  root.append(panel);
  paintDimmer(panel, v0);
  const track = panel.querySelector('[data-bri]');
  if (track) {
    const at = (e) => {
      const r = track.getBoundingClientRect();
      return ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
    };
    const set = (p) => {
      const next = clamp(Math.round(p), 1, 100);
      setBrightness(entry.id, next);
      const fill = track.querySelector('.lh-dim-fill');
      const knob = track.querySelector('.lh-dim-knob');
      const pct = panel.querySelector('[data-dim-pct]');
      if (fill) fill.style.width = `${next}%`;
      if (knob) knob.style.left = `${next}%`;
      if (pct) pct.textContent = `${next}%`;
      track.setAttribute('aria-valuenow', String(next));
    };
    let drag = false;
    track.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button > 0) return;
      drag = true;
      try { track.setPointerCapture(e.pointerId); } catch { /* capture unavailable */ }
      e.preventDefault();
      set(at(e));
    });
    track.addEventListener('pointermove', (e) => { if (drag) set(at(e)); });
    const end = () => { drag = false; };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    track.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 5 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -5 : 0;
      if (!d) return;
      e.preventDefault();
      const cur = Number(track.getAttribute('aria-valuenow') || 0);
      set(cur + d);
    });
  }
  return panel;
}

function paintDimmer(panel, v) {
  if (!panel) return;
  const st = v ? lightState(v) : { on: false, dim: false, pct: 0, fill: '#FFD27A' };
  const well = panel.querySelector('[data-dim-well]');
  if (well) {
    well.classList.toggle('on', st.on);
    if (st.on && st.fill) well.style.setProperty('--c', st.fill);
    else well.style.removeProperty('--c');
  }
  const pct = panel.querySelector('[data-dim-pct]');
  if (pct && panel.querySelector('[data-bri]')) pct.textContent = `${st.on ? st.pct : 0}%`;
  const sw = panel.querySelector('[data-lh-dim-tog]');
  if (sw) {
    sw.classList.toggle('on', st.on);
    sw.setAttribute('aria-pressed', String(!!st.on));
  }
  const track = panel.querySelector('[data-bri]');
  if (track) {
    const p = st.on ? st.pct : 0;
    const fill = track.querySelector('.lh-dim-fill');
    const knob = track.querySelector('.lh-dim-knob');
    if (fill) fill.style.width = `${p}%`;
    if (knob) knob.style.left = `${p}%`;
    track.setAttribute('aria-valuenow', String(p));
  }
}

function closeDimmer(root) {
  const el = root && root.querySelector('[data-lh-dim]');
  if (el) el.remove();
}

function paint(root, expanded) {
  const ents = withOverlays();
  const list = sortRooms(roomList(), ents);
  const n = totalOn(list, ents);
  const count = root.querySelector('[data-lh-count]');
  if (count) {
    count.hidden = n === 0;
    count.innerHTML = n ? `<i></i>${n} On` : '';
  }
  const off = root.querySelector('[data-lh-off]');
  if (off) off.disabled = n === 0;
  const grid = root.querySelector('[data-lh-grid]');
  if (grid) grid.innerHTML = list.map((r) => cardHtml(r, ents, expanded.has(r.key))).join('');
  const dim = root.querySelector('[data-lh-dim]');
  if (dim && dim.dataset.id) paintDimmer(dim, ents[dim.dataset.id]);
}

export function openLightsHub() {
  const expanded = new Set();
  const html = `
    <div class="hub-bg hub-bg-home" data-hub-bg><img src="/img/wallpaper-blur.jpg" alt="" decoding="async"></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <div class="lh-head">
      ${backRow('Lights')}
      <span class="lh-count" data-lh-count hidden></span>
      <button type="button" class="lh-alloff" data-lh-off>All Off</button>
    </div>
    <div class="lh-grid" data-lh-grid></div>`;
  const sheet = openSheet({ cls: 'lightshub', label: 'Lights', html, page: true });
  bindBack(sheet);
  const root = sheet.el;
  const img = root.querySelector('[data-hub-bg] img');
  if (img) {
    const show = () => img.classList.add('in');
    if (img.complete && img.naturalWidth) show();
    else img.addEventListener('load', show, { once: true });
  }
  paint(root, expanded);
  const off = subscribe((type) => {
    if (!root.isConnected) { off(); return; }
    if (type === 'snapshot' || type === 'entity') paint(root, expanded);
  });
  const closeX = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const prevEsc = sheet.onEscape;
  sheet.onEscape = () => {
    if (root.querySelector('[data-lh-dim]')) { closeDimmer(root); return true; }
    return prevEsc ? prevEsc() : false;
  };
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-lh-dim-close]') || (e.target.closest('[data-lh-dim]') && !e.target.closest('.lh-dim-card'))) {
      closeDimmer(root);
      return;
    }
    const dimTog = e.target.closest('[data-lh-dim-tog]');
    if (dimTog) {
      const dim = root.querySelector('[data-lh-dim]');
      if (dim && dim.dataset.id) flip(dim.dataset.id);
      return;
    }
    const chipK = e.target.closest('[data-k]');
    if (chipK) {
      const dim = root.querySelector('[data-lh-dim]');
      if (dim && dim.dataset.id) setColorTemp(dim.dataset.id, Number(chipK.dataset.k));
      return;
    }
    const chipHs = e.target.closest('[data-hs]');
    if (chipHs) {
      const dim = root.querySelector('[data-lh-dim]');
      if (dim && dim.dataset.id) {
        const [h, s] = chipHs.dataset.hs.split(',').map(Number);
        setColor(dim.dataset.id, [h, s]);
      }
      return;
    }
    if (e.target.closest('[data-lh-dim]')) return;
    if (e.target.closest('[data-lh-off]')) {
      const ents = withOverlays();
      const ids = allOnIds(roomList(), ents);
      if (ids.length) {
        for (const id of ids) {
          const domain = String(id).split('.')[0] || 'light';
          call(id, domain, 'turn_off', {}, { state: 'off' });
        }
      }
      return;
    }
    const lightTog = e.target.closest('[data-light-tog]');
    if (lightTog) {
      e.stopPropagation();
      flip(lightTog.getAttribute('data-light-tog'));
      return;
    }
    const row = e.target.closest('[data-light]');
    if (row) {
      const id = row.dataset.light;
      const card = row.closest('[data-room]');
      const room = roomList().find((r) => r.key === (card && card.dataset.room));
      const entry = lightEntries(room, withOverlays()).find((x) => x.id === id);
      if (entry) openDimmer(root, entry, closeX);
      return;
    }
    const master = e.target.closest('[data-master]');
    if (master) {
      const card = master.closest('[data-room]');
      if (!card) return;
      const room = roomList().find((r) => r.key === card.dataset.room);
      if (!room) return;
      setRoom(room, !master.classList.contains('on'), withOverlays());
      return;
    }
    const hd = e.target.closest('[data-hd]');
    if (!hd) return;
    const card = hd.closest('[data-room]');
    if (!card) return;
    const key = card.dataset.room;
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    paint(root, expanded);
  });
  return sheet;
}
