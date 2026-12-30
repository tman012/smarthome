// Rooms (v2.9.301): the list (a card a room, with the room's main switch and slider) and one room (the same at its top, a tile a light, then its
// devices), laid out like Taylor's pictures of the Hue app. The main switch and slider move only the lights the room has on it
// (settings.rooms.config: main.lights); its other lights keep a tile and a switch of their own.
import { store, withOverlays, call } from '../store.js';
import { toggle } from '../actions.js';
import { lightState, saturatedColor, setBrightness, fanState, setFanPercentage } from '../controls.js';
import { pickerKind, pickerModes, startMode, hsToPoint, pointToHs, kelvinToFrac, fracToKelvin } from '../alllights-model.js';
import { stripRoom, isMainId, setMainLight } from '../rooms.js';
import { rowKind, vacuumView, VACUUM_SERVICES, VACUUM_OPTIMISTIC, valueText, climateText as climateRowText, mediaText, coverText, roomTemp } from '../room-rows.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ } from './get-media.js';
import { addTv } from './tv-setup.js';

const isLightId = (id) => /^(light|switch)\./.test(String(id || ''));
export const isOn = (id, ents) => !!(ents && ents[id] && ents[id].state === 'on');
const dead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';

function prettyName(id, ents, room, fallback = '') {
  const v = ents && ents[id];
  const raw = fallback || (v && (v.full || v.fname || v.name)) || String(id || '').replace(/^[a-z_]+\./, '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
  return stripRoom(raw, room && room.name, room && room.area);
}

function avrControlHtml(id, label, ents) {
  const v = ents[id];
  const a = (v && v.attrs) || {};
  const on = !!v && !['off', 'standby', 'unavailable', 'unknown'].includes(v.state);
  const denon = /denon|marantz/i.test(id) || a.device_class === 'receiver';
  const lvl = Number(a.volume_level) || 0;
  const pct = denon ? Math.round(Math.min(1, lvl / 0.8) * 100) : Math.round(lvl * 100);
  const volText = denon ? `${Math.round(lvl * 100 - 80)} dB` : `${pct}%`;
  const sources = Array.isArray(a.source_list) ? a.source_list : [];
  const modes = Array.isArray(a.sound_mode_list) ? a.sound_mode_list : [];
  return `<div class="m-ctrl${on ? ' on' : ''}">
    <div class="m-ctrl-top">
      <div class="m-ctrl-info">
        <span class="m-ctrl-ico">${IC.speaker(20)}</span>
        <div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(on ? ([a.source, a.sound_mode].filter(Boolean).join(' · ') || 'On') : 'Off')}</small></div>
      </div>
      <button type="button" class="m-switch blue${on ? ' on' : ''}" data-avr-pwr="${esc(id)}" aria-pressed="${on}"><i></i></button>
    </div>
    ${on ? `<div class="m-slider-wrap">
      <button type="button" class="m-act-btn${a.is_volume_muted ? ' on' : ''}" data-avr-mute="${esc(id)}" aria-label="Mute">${a.is_volume_muted ? IC.mute(16) : IC.vol(16)}</button>
      <input type="range" class="m-range cool" min="0" max="100" value="${pct}" data-avr-vol="${esc(id)}" data-denon="${denon ? '1' : '0'}" aria-label="${esc(label)} volume">
      <span class="m-range-val" data-rval>${esc(volText)}</span>
    </div>
    ${(sources.length || modes.length) ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:10px">
      ${sources.length ? `<select class="m-select" data-avr-src="${esc(id)}" aria-label="Input">${sources.map((s) => `<option value="${esc(s)}"${s === a.source ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` : ''}
      ${modes.length ? `<select class="m-select" data-avr-mode="${esc(id)}" aria-label="Sound mode">${modes.map((m) => `<option value="${esc(m)}"${m === a.sound_mode ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>` : ''}
    </div>` : ''}` : ''}
  </div>`;
}

function itemControlHtml(id, label, ents) {
  const v = ents[id];
  const kind = rowKind(id);
  if (kind === 'fan') {
    const st = v ? fanState(v) : { on: false, speed: false, pct: 0, step: 1 };
    const pct = st.on ? Math.max(1, st.pct || 50) : 0;
    return `<div class="m-ctrl${st.on ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.fan(20)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${st.on ? (st.speed ? `${pct}%` : 'On') : 'Off'}</small></div></div>
        <button type="button" class="m-switch blue${st.on ? ' on' : ''}" data-tog="${esc(id)}" aria-pressed="${st.on}"><i></i></button>
      </div>
      ${st.speed ? `<div class="m-slider-wrap"><input type="range" class="m-range cool" min="1" max="100" step="${Math.max(1, Math.round(st.step || 1))}" value="${Math.max(1, pct)}" data-fan="${esc(id)}" aria-label="${esc(label)} speed"><span class="m-range-val" data-rval>${st.on ? `${pct}%` : 'Off'}</span></div>` : ''}
    </div>`;
  }
  if (kind === 'vacuum') {
    const vw = vacuumView(id, v, ents);
    return `<div class="m-ctrl${vw.cleaning ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.vacuum(20)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(vw.status)}</small></div></div>
        <div class="m-act-row">
          ${vw.primary ? `<button type="button" class="m-act-btn pri" data-svc="${esc(id)}|vacuum.${VACUUM_SERVICES[vw.primary]}|${VACUUM_OPTIMISTIC[vw.primary]}"${vw.canPrimary ? '' : ' disabled'}>${vw.primary === 'pause' ? IC.pause(15) : IC.play(15)}${vw.primary === 'pause' ? 'Pause' : 'Start'}</button>` : ''}
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|vacuum.${VACUUM_SERVICES.dock}|${VACUUM_OPTIMISTIC.dock}"${vw.canDock ? '' : ' disabled'} aria-label="Dock">${IC.dock(16)}</button>
        </div>
      </div>
    </div>`;
  }
  if (kind === 'cover') {
    const live = !!v && v.state !== 'unavailable';
    return `<div class="m-ctrl${v && v.state === 'open' ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.home(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(coverText(v))}</small></div></div>
        <div class="m-act-row">
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|cover.open_cover|open"${live ? '' : ' disabled'}>Open</button>
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|cover.close_cover|closed"${live ? '' : ' disabled'}>Close</button>
        </div>
      </div>
    </div>`;
  }
  if (kind === 'media') {
    const a = (v && v.attrs) || {};
    if (/denon|marantz|avr/i.test(id) || a.device_class === 'receiver' || (Array.isArray(a.source_list) && a.source_list.length > 2)) {
      return avrControlHtml(id, label, ents);
    }
    const st = v ? v.state : '';
    return `<div class="m-ctrl${st === 'playing' ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.tv(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(mediaText(v))}</small></div></div>
        ${(st === 'playing' || st === 'paused') ? `<button type="button" class="m-act-btn pri" data-svc="${esc(id)}|media_player.media_play_pause|">${st === 'playing' ? IC.pause(15) : IC.play(15)}</button>` : ''}
      </div>
    </div>`;
  }
  if (kind === 'switch') {
    const lit = !!v && v.state === 'on';
    return `<div class="m-ctrl${lit ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.power(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${v ? (lit ? 'On' : 'Off') : 'Unavailable'}</small></div></div>
        <button type="button" class="m-switch${lit ? ' on' : ''}" data-tog="${esc(id)}" aria-pressed="${lit}"${v ? '' : ' disabled'}><i></i></button>
      </div>
    </div>`;
  }
  if (kind === 'run') {
    const svc = `${id.split('.')[0]}.${/^(button|input_button)\./.test(id) ? 'press' : 'turn_on'}`;
    return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.sparkle(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b></div></div><button type="button" class="m-act-btn pri" data-svc="${esc(id)}|${esc(svc)}|">Run</button></div></div>`;
  }
  if (kind === 'climate') {
    return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.climate(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(climateRowText(v))}</small></div></div><button type="button" class="m-act-btn" data-open-climate>Open</button></div></div>`;
  }
  return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><div class="m-ctrl-tx"><b>${esc(label)}</b></div></div><span style="font-weight:600;color:var(--m-accent)">${esc(valueText(v))}</span></div></div>`;
}

// ---------- pictures ----------
const fi = (d) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${d}</svg>`;
const ROOM_ICONS = [
  [/kitchen|dining/, '<path d="M4.5 3h1.7v5.2h1.2V3h1.7v5.2h1.2V3H12v6.2a3.6 3.6 0 0 1-2.5 3.4V21H7v-8.4a3.6 3.6 0 0 1-2.5-3.4z"/><path d="M19 3v18h-2.5v-6.5h-2.3V8.5C14.2 5.5 16 3.3 19 3z"/>'],
  [/family/, '<path d="M6.5 4.5h11A2.5 2.5 0 0 1 20 7v2.3a3.3 3.3 0 0 0-2.7 3.2v1H6.7v-1A3.3 3.3 0 0 0 4 9.3V7a2.5 2.5 0 0 1 2.5-2.5z"/><path d="M3.3 10.6a2 2 0 0 1 2 2V15h13.4v-2.4a2 2 0 1 1 3.3 1.5v2.7a1.5 1.5 0 0 1-1.5 1.5v1.5h-2v-1.5h-13v1.5h-2v-1.5A1.5 1.5 0 0 1 2 16.8v-2.7a2 2 0 0 1 1.3-3.5z"/>'],
  [/living/, '<path d="M8 3h8l3 8.5h-5.9V19H16.5v2h-9v-2h3.4v-7.5H5z"/>'],
  [/foyer|hall|entry|porch/, '<path fill-rule="evenodd" d="M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15H21V21H3v-1.5h2.5v-15A1.5 1.5 0 0 1 7 3zm8 8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"/>'],
  [/nursery|emmie|emma/, '<path fill-rule="evenodd" d="M6.8 3a3.3 3.3 0 0 1 3.1 2.2 8 8 0 0 1 4.2 0 3.3 3.3 0 1 1 4.3 4.3 7.8 7.8 0 1 1-12.8 0A3.3 3.3 0 0 1 6.8 3zM9.3 11a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zm5.4 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zM12 14.8c-1.2 0-2 .6-2 1.4s.8 1.6 2 1.6 2-.8 2-1.6-.8-1.4-2-1.4z"/>'],
  [/mikey|kid|play/, '<path fill-rule="evenodd" d="M7.5 6.5h9a5.5 5.5 0 0 1 5.4 6.5l-.7 3.4a2.7 2.7 0 0 1-4.7 1.2L14.7 15.5H9.3l-1.8 2.1a2.7 2.7 0 0 1-4.7-1.2L2.1 13a5.5 5.5 0 0 1 5.4-6.5zM7.2 9v1.5H5.7V12h1.5v1.5h1.5V12h1.5v-1.5H8.7V9zm9 1a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"/>'],
  [/office/, '<path d="M4 4h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 16h-6.5v2.5H17v1.7H7v-1.7h3.5V16H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 4z"/>'],
  [/study|library/, '<path d="M11.2 6.5C9 4.9 6 4.5 3 5v13.5c3-.4 6 0 8.2 1.5zM12.8 6.5C15 4.9 18 4.5 21 5v13.5c-3-.4-6 0-8.2 1.5z"/>'],
  [/bed/, '<path fill-rule="evenodd" d="M6 4.5h12A1.5 1.5 0 0 1 19.5 6v4.5h-15V6A1.5 1.5 0 0 1 6 4.5zm1.3 2.7v1.6h3.7V7.2zm5.7 0v1.6h3.7V7.2z"/><path d="M4.5 11.7h15A2.5 2.5 0 0 1 22 14.2V18h-1.5v2h-2v-2h-13v2h-2v-2H2v-3.8a2.5 2.5 0 0 1 2.5-2.5z"/>'],
  [/basement|closet|attic/, '<path d="M3 20.5v-4h4.5v-4H12v-4h4.5v-4H21v16z"/>'],
];
const roomIcon = (r) => { const n = `${r.key} ${r.name}`.toLowerCase(); return fi((ROOM_ICONS.find(([re]) => re.test(n)) || ROOM_ICONS[2])[1]); };
const BULB = '<path d="M12 2.5c3.6 0 6 .8 6 2.4 0 1-.7 2.3-1.3 3.3H7.3C6.7 7.2 6 5.9 6 4.9c0-1.6 2.4-2.4 6-2.4zM7.6 9.6h8.8L15.2 17H8.8zM9.3 18.3h5.4l-1 2.4-1 .8h-1.4l-1-.8z"/>';
const LIGHT_ICONS = [
  [/strip|tv light|gradient|segment|mantel/, '<path fill-rule="evenodd" d="M4 3.5h13.5A3.5 3.5 0 0 1 21 7v2H4zM6.5 5.5a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zM5 10.8l14.5-1.3v4.4L5 15.2zm3 1.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4-.35a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4-.35a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zM3 15.5h17.5V21H6.5A3.5 3.5 0 0 1 3 17.5zm5 2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z"/>'],
  [/lamp/, '<path d="M8 3h8l3 8.5h-5.9V19H16.5v2h-9v-2h3.4v-7.5H5z"/>'],
  [/ceiling|chandelier|island|table|fan/, '<path d="M11 2.5h2V8a8 8 0 0 1 7.5 7.5h-17A8 8 0 0 1 11 8zM9 17h6a3 3 0 0 1-6 0z"/>'],
];
const lightIcon = (id, name) => fi(id.startsWith('switch.') ? '<path d="M8 2.5h2V7h4V2.5h2V7h2v5a6 6 0 0 1-5 5.9v3.6h-2v-3.6A6 6 0 0 1 6 12V7h2z"/>' : (LIGHT_ICONS.find(([re]) => re.test(name.toLowerCase())) || ['', BULB])[1]);
export const BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5.5M11 6l-6 6 6 6"/></svg>';
const DOTS = fi('<circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/>');

// ---------- a room as it is now ----------
const mainIds = (room, ents) => ((room.whole && room.whole.members) || []).filter((id) => isLightId(id) && ents[id]);
// its lights that are not on the main switch: in its list in Settings, placed on its photo (a WLED tree), or in its Home Assistant area
const ownIds = (room, ents) => {
  const main = new Set(mainIds(room, ents));
  const c = room.config || {};
  const all = [...(c.items || []).map((x) => x.id), ...(c.assets || []).filter((a) => a && a.show !== false).map((a) => a.entity), ...(room.switches || []).map((x) => x.entity)];
  return [...new Set(all)].filter((id) => String(id).startsWith('light.') && ents[id] && !main.has(id));
};
// The name given in Settings, else Home Assistant's
function nameIn(room, id, ents) {
  const c = room.config || {};
  const own = (c.items || []).find((x) => x.id === id) || (c.assets || []).find((a) => a && a.entity === id && a.name);
  return prettyName(id, ents, room, own && own.name);
}
const canDim = (id, ents) => {
  const v = ents[id];
  if (!v || v.domain !== 'light') return false;
  const k = pickerKind(v);
  return k === 'bri' || k === 'full' || lightState(v).dim;
};

function viewOf(room, ents) {
  const main = mainIds(room, ents);
  const lit = main.filter((id) => isOn(id, ents));
  const dims = main.filter((id) => canDim(id, ents) && !dead(ents[id]));
  const litDims = lit.filter((id) => dims.includes(id));
  const pct = !lit.length ? 0 : litDims.length ? Math.max(1, Math.round(litDims.reduce((s, id) => s + (lightState(ents[id]).pct || 0), 0) / litDims.length)) : 100;
  return { main, lit, dims, pct, on: lit.length > 0, live: main.some((id) => !dead(ents[id])), others: ownIds(room, ents).filter((id) => isOn(id, ents)).length };
}

// What a light shows: the Hue app's yellow for white light (a cool white is paler), else its color. deep: too dark for dark words, as is any card turned down low.
const GOLD = '#fae5a4';
const DIM = 40; // white words below this brightness, as in the Hue app
function hueRgb([h, sat]) {
  const f = (n) => { const k = (n + h / 60) % 6; return 1 - (sat / 100) * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)].map((x) => x * 0.88 + 0.12);
}
const mix = (list) => { // one color for the strip behind the clock
  const all = list.map((c) => (c[0] === '#' ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/\d+/g).map(Number)));
  return `rgb(${[0, 1, 2].map((i) => Math.round(all.reduce((n, c) => n + c[i], 0) / all.length)).join(', ')})`;
};
const shade = (rgb, pct) => `rgb(${rgb.match(/\d+/g).map((x) => Math.round(x * (0.62 + pct * 0.0036))).join(', ')})`; // as the top of .rm-head.on
const rgbCss = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;
const isDeep = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b < 0.52;
function tint(v) {
  const a = (v && v.attrs) || {};
  if (v && v.domain === 'light' && saturatedColor(v) && Array.isArray(a.hs_color)) { const c = hueRgb(a.hs_color); return { css: rgbCss(c), deep: isDeep(c) }; }
  return { css: Number(a.color_temp_kelvin) > 4500 ? '#f6f1dd' : GOLD, deep: false };
}
// -> the class and style of a card in the colors its lights are showing, side by side
function glow(ids, ents, pct) {
  if (!ids.length) return { hue: '', cls: '', style: '--p:0', cap: '#2b303b' };
  const all = ids.map((id) => tint(ents[id]));
  const css = [...new Set(all.map((t) => t.css))].slice(0, 3);
  const deep = all.filter((t) => t.deep).length * 2 > all.length;
  return { cap: mix(css), hue: deep ? 'deep' : '', cls: ` on${deep || pct < DIM ? ' deep' : ''}`, style: `--p:${pct};--lit:${(css.length > 1 ? css : [css[0], css[0]]).join(',')}` };
}

const swHtml = (attrs, on, name, off = false) => `<button type="button" class="hu-sw${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${esc(name)}" ${attrs}${off ? ' disabled' : ''}><i></i></button>`;
const slideHtml = (room, v) => (v.dims.length ? `<div class="hu-sl${v.on ? '' : ' off'}" data-slide="${esc(room.key)}"><i></i><input type="range" min="0" max="100" value="${v.pct}" aria-label="${esc(room.name)} brightness"></div>` : '');

// Turns the page into its new self piece by piece, so a switch slides and what is under a finger stays.
function morph(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName || (a.nodeType === 1 && a.getAttribute('data-k') !== b.getAttribute('data-k'))) { a.replaceWith(b); return; }
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  const from = [...a.childNodes]; const to = [...b.childNodes];
  to.forEach((n, i) => { if (from[i]) morph(from[i], n); else a.append(n); });
  from.slice(to.length).forEach((n) => n.remove());
  if ((a.nodeName === 'INPUT' || a.nodeName === 'SELECT') && a.value !== b.value) a.value = b.value;
}
function repaint(el, html) {
  if (el.querySelector('[data-hold]')) return false; // a slider is under the finger
  const t = document.createElement(el.nodeName);
  t.innerHTML = html;
  const from = [...el.childNodes]; const to = [...t.childNodes];
  to.forEach((n, i) => { if (from[i]) morph(from[i], n); else el.append(n); });
  from.slice(to.length).forEach((n) => n.remove());
  return true;
}

function switchRoom(room) {
  const ents = withOverlays();
  const v = viewOf(room, ents);
  const on = !v.on;
  for (const id of v.main) if (!dead(ents[id])) call(id, id.split('.')[0], on ? 'turn_on' : 'turn_off', {}, { state: on ? 'on' : 'off' });
}
function dimRoom(room, pct) {
  if (!pct) { if (viewOf(room, withOverlays()).on) switchRoom(room); return; }
  for (const id of viewOf(room, withOverlays()).dims) setBrightness(id, pct);
}

// The room slider: a sideways drag or a tap anywhere on it; a drag up or down still scrolls the page. The lights follow when it is let go.
function wireSlide(root, set, moved = () => {}) {
  let d = null;
  const at = (e) => { const b = d.el.getBoundingClientRect(); return Math.max(0, Math.min(100, Math.round(((e.clientX - b.left - 8) / (b.width - 16)) * 100))); };
  const show = (pct) => { d.pct = pct; d.el.classList.toggle('off', !pct); const g = d.el.closest('[data-glow]'); g.style.setProperty('--p', pct); g.classList.toggle('deep', pct < DIM || g.dataset.glow === 'deep'); const t = g.querySelector('[data-pct]'); if (t) t.textContent = `${pct}%`; d.el.querySelector('input').value = pct; if (g.dataset.lit) g.dataset.cap = shade(g.dataset.lit, pct); moved(); };
  const end = () => { if (d) delete d.el.dataset.hold; d = null; };
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-slide]');
    if (el && e.isPrimary && e.button <= 0) d = { el, id: e.pointerId, x: e.clientX, on: false, pct: 0 };
  });
  root.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    if (!d.on && Math.abs(e.clientX - d.x) < 5) return;
    if (!d.on) { d.on = true; d.el.dataset.hold = ''; try { d.el.setPointerCapture(e.pointerId); } catch { /* gone */ } }
    show(at(e));
  });
  root.addEventListener('pointerup', (e) => {
    if (!d || e.pointerId !== d.id) return;
    show(at(e));
    const { pct } = d; const key = d.el.dataset.slide;
    end();
    set(key, pct);
  });
  root.addEventListener('pointercancel', () => { const was = d && d.on; end(); if (was) root.dispatchEvent(new CustomEvent('hu-undo')); });
  root.addEventListener('change', (e) => { // by keyboard or a screen reader
    const el = e.target.closest('[data-slide]');
    if (!el) return;
    set(el.dataset.slide, Number(e.target.value));
    e.target.blur();
  });
}

// ---------- the list ----------
export function mountRooms(stage, ctx) {
  let armed = 0; // until when a second tap turns every light off
  let armT = 0;
  const html = () => {
    const ents = withOverlays();
    const rooms = ctx.getRooms();
    const any = rooms.some((r) => [...mainIds(r, ents), ...ownIds(r, ents)].some((id) => isOn(id, ents)));
    return `<div class="m-top"><h1 class="m-top-title">Rooms</h1></div>
    <div class="sh-rooms">${rooms.map((r) => {
      const v = viewOf(r, ents);
      const g = glow(v.lit, ents, v.pct);
      return `<div class="sh-room${g.cls}" data-k="${esc(r.key)}" data-glow="${g.hue}" data-open-room="${esc(r.key)}" style="${g.style}">
        <div class="sh-room-top"><span class="sh-room-ic">${roomIcon(r)}</span>
          <button type="button" class="sh-room-name"><b>${esc(r.name)}</b>${!v.on && v.others ? `<small>${v.others} light${v.others === 1 ? '' : 's'} on</small>` : ''}</button>
          ${v.main.length ? swHtml(`data-room-pwr="${esc(r.key)}"`, v.on, `${r.name} lights`, !v.live) : ''}</div>
        ${slideHtml(r, v)}
      </div>`;
    }).join('')}</div>
    ${any ? `<button type="button" class="sh-alloff${armed > Date.now() ? ' confirm' : ''}" data-all-off>${armed > Date.now() ? 'Tap again to turn off every light' : 'Turn off all lights'}</button>` : ''}`;
  };
  stage.innerHTML = '<div class="m-wrap" data-sh-root></div>';
  const root = stage.firstElementChild;
  const update = () => repaint(root, html());
  const roomOf = (key) => ctx.getRooms().find((r) => r.key === key);
  wireSlide(root, (key, pct) => { const r = roomOf(key); if (r) dimRoom(r, pct); });
  root.addEventListener('hu-undo', update);
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-all-off]')) {
      ctx.haptic(10);
      clearTimeout(armT);
      if (armed <= Date.now()) { armed = Date.now() + 4000; armT = setTimeout(update, 4050); update(); return; }
      armed = 0;
      update();
      const r = await fetch('/api/off', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'lights' }), credentials: 'same-origin' }).catch(() => null);
      ctx.toast(r && r.ok ? 'Turning off all lights' : 'Couldn’t turn off the lights. Try again.');
      return;
    }
    const pwr = e.target.closest('[data-room-pwr]');
    if (pwr) { ctx.haptic(8); const r = roomOf(pwr.dataset.roomPwr); if (r) switchRoom(r); return; }
    if (e.target.closest('[data-slide]')) return;
    const card = e.target.closest('[data-open-room]');
    if (card) { ctx.haptic(6); ctx.go('smarthome', 'room', { key: card.dataset.openRoom }); }
  });
  update();
  return { root, update, stop: () => clearTimeout(armT) };
}

// ---------- the rest of a room, by kind ----------
const isTv = (id) => /^media_player\./.test(id) || /^(switch|remote)\.(.*_)?(tv|receiver|avr|soundbar)$/.test(id);
const GROUPS = [
  ['Switches', (id) => /^(switch|input_boolean)\./.test(id)],
  ['A/V', isTv],
  ['Fans', (id) => id.startsWith('fan.')],
  ['Vacuums', (id) => id.startsWith('vacuum.')],
  ['Climate', (id) => id.startsWith('climate.')],
  ['Doors and Shades', (id) => /^(cover|lock)\./.test(id)],
  ['Scenes', (id) => /^(scene|script|button|input_button)\./.test(id)],
  ['Sensors', (id) => /^(sensor|binary_sensor)\./.test(id)],
  ['Other', () => true],
];
const groupOf = (id) => (isTv(id) ? 'A/V' : GROUPS.find(([, is]) => is(id))[0]);

// ---------- which lights the main switch has ----------
const draft = new Map(); // light -> on or off its room's main switch, until the server has it
let saving = Promise.resolve();
async function saveMain(room, id, on) {
  const got = await fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json());
  if (!got || !got.ok) throw new Error('no settings');
  const s = got.settings;
  s.rooms.v3 = true;
  s.rooms.config = s.rooms.config || {};
  const c = s.rooms.config[room.key] || (s.rooms.config[room.key] = structuredClone(room.config));
  setMainLight(c, id, on);
  const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(s) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error('not saved');
  if (j.settings) store.settings = j.settings;
}

// ---------- a room's TV ----------
// tvs: the TVs Home Assistant and Plex know, by room. plays: the rooms of Luma, where something can be started. null until each is known.
const tvInfo = { tvs: null, plays: null, at: 0 };
const roomSlug = (s) => String(s || '').toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
async function loadTvInfo(done, now = false) {
  if (!now && Date.now() - tvInfo.at < 10000) return;
  tvInfo.at = Date.now();
  const [t, p] = await Promise.all([getJ('/api/tvs').catch(() => null), getJ('/api/luma/rooms').catch(() => null)]);
  if (t && t.ok && Array.isArray(t.rooms)) tvInfo.tvs = t.rooms;
  if (p && Array.isArray(p.rooms)) tvInfo.plays = p.rooms;
  done();
}
// { row, add }: the room's TV, which opens its remote, and whether one can still be added
function roomTv(room) {
  const is = (key, name) => key === room.key || roomSlug(name) === roomSlug(room.name);
  const tv = (tvInfo.tvs || []).find((t) => is(t.room, t.name));
  const ready = tvInfo.plays && tvInfo.plays.some((r) => is(roomSlug(r.name), r.name) && (r.devices || []).length);
  if (!tv && !ready) return { row: '', add: !!tvInfo.plays };
  const now = !tv ? 'Ready to play' : [tv.state === 'off' ? 'Off' : tv.title || tv.app || 'On', tvInfo.plays && !ready ? 'Not connected to Luma' : ''].filter(Boolean).join(' · ');
  const inside = `<span class="m-ctrl-info"><span class="m-ctrl-ico">${IC.tv(19)}</span><span class="m-ctrl-tx"><b>TV</b><small>${esc(now)}</small></span></span>`;
  return { add: !!tvInfo.plays && !ready, row: tv ? `<button type="button" class="m-ctrl rm-tv${tv.state === 'playing' ? ' on' : ''}" data-k="tv" data-room-tv="${esc(tv.room)}" aria-label="TV, ${esc(now)}, open the remote">${inside}${IC.remote(20)}</button>` : `<div class="m-ctrl rm-tv" data-k="tv">${inside}</div>` };
}

// ---------- one room ----------
export function mountRoom(stage, ctx, key) {
  const theRoom = () => { const all = ctx.getRooms(); return all.find((r) => r.key === key) || all[0]; };
  let sheet = null; // { el, html }: a light's own controls, or the main switch's list

  const tile = (id, room, ents, picked) => {
    const v = ents[id];
    const on = isOn(id, ents);
    const name = nameIn(room, id, ents);
    const pct = on && canDim(id, ents) ? Math.max(1, lightState(v).pct || 100) : 100;
    const g = glow(on ? [id] : [], ents, pct);
    return `<div class="hu-light${g.cls}${picked ? ' picked' : ''}" data-k="${esc(id)}" data-light="${esc(id)}" style="${g.style}">
      <button type="button" class="hu-light-tx"${picked === undefined ? '' : ` aria-pressed="${picked}"`}${dead(v) ? ' disabled' : ''}>${lightIcon(id, name)}<b>${esc(name)}</b>${dead(v) ? '<small>Unreachable</small>' : ''}</button>
      <div class="hu-light-sw">${swHtml(`data-tog="${esc(id)}"`, on, name, dead(v))}</div></div>`;
  };
  const lightIds = (room, ents) => [...mainIds(room, ents), ...ownIds(room, ents)];

  const html = () => {
    const ents = withOverlays();
    const room = theRoom();
    if (!room) return '<div class="m-empty">No rooms yet.</div>';
    const v = viewOf(room, ents);
    const own = ownIds(room, ents);
    const rt = roomTemp(room.config, ents, room.name);
    // The rest of the room: its list in Settings, what is placed on its photo (a receiver, a tree), and its fans
    const lights = [...v.main, ...own];
    const seen = new Set(lights);
    const groups = new Map(GROUPS.map(([name]) => [name, []]));
    const add = (id) => { if (!id || seen.has(id)) return; seen.add(id); groups.get(groupOf(id)).push(`<div data-k="${esc(id)}">${itemControlHtml(id, nameIn(room, id, ents), ents)}</div>`); };
    for (const it of (room.config && room.config.items) || []) if (it) add(it.id);
    for (const a of (room.config && room.config.assets) || []) if (a && a.show !== false && ents[a.entity]) add(a.entity);
    for (const s of room.switches || []) if (ents[s.entity]) add(s.entity);
    const tv = roomTv(room); // A/V is in every room, with + until the room has a TV Luma can play on
    if (tv.row) groups.get('A/V').unshift(tv.row);
    const rest = [...groups].filter(([name, rows]) => rows.length || name === 'A/V');
    const head = (name) => (name === 'A/V' && tv.add ? `<div class="rm-av" data-k="h-${name}"><h2 class="hu-h">${name}</h2><button type="button" data-add-tv aria-label="Add a TV to ${esc(room.name)}">${IC.plus(20)}</button></div>` : `<h2 class="hu-h" data-k="h-${name}">${name}</h2>`);
    const none = `<p class="rm-none" data-k="none">${tvInfo.plays ? 'No TV yet. Tap + to add one.' : 'No TV yet.'}</p>`;
    const g = glow(v.lit, ents, v.pct);
    return `<div class="rm-head${g.cls}" data-glow="${g.hue}" data-lit="${v.on ? g.cap : ''}" data-cap="${v.on ? shade(g.cap, v.pct) : g.cap}" style="${g.style};--cap:${g.cap}">
        <div class="rm-bar"><button type="button" class="rm-btn" data-sheet-close aria-label="Back">${BACK}</button>
          <div class="rm-name"><h1>${esc(room.name)}</h1>${rt ? `<small>${esc(rt.text)}°</small>` : ''}</div>
          ${lights.length ? `<button type="button" class="rm-btn" data-rm-main aria-label="Choose the lights on the main switch">${DOTS}</button>` : ''}
          ${v.main.length ? swHtml('data-rd-all', v.on, `${room.name} lights`, !v.live) : ''}</div>
        ${slideHtml(room, v)}
      </div>
      ${lights.length ? `<h2 class="hu-h" data-k="h-lights">Lights</h2><div class="hu-lights" data-k="lights">${lights.map((id) => tile(id, room, ents)).join('')}</div>` : ''}
      ${rest.map(([name, rows]) => `${head(name)}<div class="m-list" data-k="${name}">${rows.join('') || none}</div>`).join('')}`;
  };

  stage.innerHTML = '<div class="m-wrap rm" data-rd-root></div>';
  const root = stage.firstElementChild;
  const update = () => { if (sheet && sheet.el.querySelector('[data-hold]')) return; repaint(root, html()); if (sheet) repaint(sheet.el, sheet.html()); ctx.syncCap(); };
  wireSlide(root, (key, pct) => dimRoom(theRoom(), pct), ctx.syncCap);
  root.addEventListener('hu-undo', update);

  const open = (title, body, screen = {}) => { // a full screen over the room
    const s = ctx.openSheet({ title, html: '<div></div>', screen, onClose: () => { sheet = null; root.classList.remove('lifted'); } });
    sheet = { el: s.body.firstElementChild, html: body };
    repaint(sheet.el, body());
    ctx.syncCap();
    return sheet.el;
  };
  // The room's lights on the Hue app's disc. Every light that is on has a pin; lights with the same color share one, with their number on it.
  // A light opens on its own, and a tap on another below picks that one instead. Those that share the picked one's color are a dot under its
  // pin; a tap there picks them all. Dragging a pin moves all of its lights, a tap on a numbered one opens a ring with a button per light, to pull one out or tap to pick it
  // (a tap anywhere else closes the ring), and a pin dropped on another joins it. What is outlined below is what moves, and what the brightness slider sets.
  const openLight = (tapped) => {
    // A Hue room or zone is a light of its own that stands for others here: it is opened as those, and has no pin or tile beside them
    const inGroup = (id, ents) => { const m = (ents[id] && ents[id].attrs && ents[id].attrs.members) || []; const here = lightIds(theRoom(), ents); return m.filter((x) => x !== id && here.includes(x) && pickerKind(ents[x]) !== 'none'); };
    const stands = inGroup(tapped, withOverlays());
    const first = stands.find((id) => isOn(id, withOverlays())) || stands[0] || tapped;
    const SAME = 0.025; const NEAR = 0.035; // of the disc's width: one color, and dropped on another pin
    let mode = startMode(withOverlays()[first]);
    let picked = new Set([first]);
    let ring = null; // the lights of the pin that is open
    const moved = new Map(); // id -> { hs | k, at, said }: where it was put here, kept until something else changes the light
    const side = new Map(); // id -> where its pin stands across the white disc, which means nothing to the light
    let drag = null; // { id, x, y, dx, dy, hit, on }
    const can = (id, what) => pickerModes(withOverlays()[id])[what];
    const all = (ents = withOverlays()) => lightIds(theRoom(), ents).filter((id) => pickerKind(ents[id]) !== 'none' && !inGroup(id, ents).length);
    const kRange = (id, ents) => { const a = (ents[id] && ents[id].attrs) || {}; return [Number(a.minK) || 2000, Number(a.maxK) || 6500]; };
    const range = (ents) => { const a = all(ents).filter((id) => can(id, 'white')).map((id) => kRange(id, ents)); return [Math.min(...a.map((x) => x[0])), Math.max(...a.map((x) => x[1]))]; };
    const discW = () => { const d = el && el.querySelector('.cp-disc'); return (d && d.clientWidth) || 330; };

    // Bulbs answer late, with colors they passed on the way, and round what they were asked for. So a pin stays where it was put; what the
    // light says once it has settled is only compared with what it says later, to notice a change made elsewhere (or one that never took).
    const SETTLE = 5000;
    const putAt = (id, ents) => {
      const m = moved.get(id);
      if (!m || Date.now() - m.at < SETTLE) return m;
      const a = ents[id].attrs || {};
      const says = m.k ? { k: a.color_mode === 'color_temp' ? Number(a.color_temp_kelvin) || 0 : 0 } : { hs: a.color_mode !== 'color_temp' && Array.isArray(a.hs_color) ? a.hs_color.map(Number) : null };
      const off = (p, q, k, d) => (m.k ? Math.abs(p.k - q.k) > k : !p.hs || !q.hs || !close(hsToPoint(...p.hs), hsToPoint(...q.hs), d));
      if (!m.said) { if (!off(says, m, 500, 0.2)) { m.said = says; return m; } } else if (!off(says, m.said, 80, 0.03)) return m;
      moved.delete(id);
      side.delete(id);
      return undefined;
    };
    // Where a light's pin points, as fractions of the disc
    const spot = (id, ents) => {
      const a = ents[id].attrs || {};
      const now = putAt(id, ents) || {};
      if (mode === 'white') { const k = now.k || Number(a.color_temp_kelvin) || 2700; return { x: side.has(id) ? side.get(id) : 0.5, y: kelvinToFrac(k, ...range(ents)), k }; }
      const hs = now.hs || (Array.isArray(a.hs_color) ? a.hs_color.map(Number) : [35, 45]);
      return { ...hsToPoint(hs[0], hs[1]), hs };
    };
    const close = (a, b, d) => Math.hypot(a.x - b.x, a.y - b.y) < d;
    const pins = () => {
      const ents = withOverlays();
      const shown = all(ents).filter((id) => can(id, mode) && (picked.has(id) || (isOn(id, ents) && (mode === 'color' || (putAt(id, ents) ? moved.get(id).k : (ents[id].attrs || {}).color_mode === 'color_temp')))));
      const out = [];
      for (const id of shown) {
        const at = spot(id, ents);
        const sel = picked.has(id);
        const with_ = out.find((p) => p.sel === sel && close(p, at, SAME));
        if (with_) with_.ids.push(id); else out.push({ ...at, ids: [id], sel, dot: false, size: sel ? 1 : 0.8 });
      }
      const held = (p) => drag && drag.on && p.sel;
      const top = out.find((p) => p.sel && !held(p));
      if (top) for (const p of out) p.dot = !p.sel && close(p, top, SAME);
      // On the white disc only up and down counts, so pins that would cover each other stand side by side
      if (mode === 'white') {
        const done = [];
        for (const p of out.filter((p) => !p.dot && !held(p)).concat(out.filter(held))) {
          const free = (x) => !done.some((q) => Math.abs(q.x - x) < 0.15 && Math.abs(q.y - p.y) < 0.18);
          const wide = Math.sqrt(Math.max(0, 0.25 - (p.y - 0.5) ** 2)) + 0.02;
          const put = side.get(p.ids[0]);
          if (put !== undefined) p.x = 0.5 + Math.max(-wide, Math.min(wide, put - 0.5));
          else { const d = [0, -0.16, 0.16, -0.32, 0.32].find((x) => Math.abs(x) <= wide && free(0.5 + x)); p.x = 0.5 + (d || 0); if (el) for (const id of p.ids) side.set(id, p.x); } // and stay there
          done.push(p);
        }
      }
      return out;
    };
    const fillOf = (p, c) => (c ? rgbCss(c) : p.y < 0.55 ? '#f6e6ae' : p.y < 0.85 ? '#fffbea' : '#dff5fc');
    const pinHtml = (p, room, ents) => {
      const c = mode === 'color' ? hueRgb(p.hs) : null;
      const fill = fillOf(p, c);
      const names = p.ids.map((id) => nameIn(room, id, ents));
      if (p.dot) return `<div class="cp-dot" data-k="dot" data-dot="${esc(p.ids.join(' '))}" role="img" aria-label="${esc(names.join(', '))}" style="left:${(p.x * 100).toFixed(2)}%;top:${(p.y * 100).toFixed(2)}%;background:${fill}"></div>`;
      return `<div class="cp-pin${p.sel ? ' sel' : ''}${c && isDeep(c) ? ' deep' : ''}" data-k="${esc(p.ids[0])}" data-pin="${esc(p.ids.join(' '))}" role="img" aria-label="${esc(names.join(', '))}" style="left:${(p.x * 100).toFixed(2)}%;top:${(p.y * 100).toFixed(2)}%;transform:scale(${p.size})"><svg viewBox="0 0 50 62" aria-hidden="true"><path d="M25 1a24 24 0 0 1 24 24c0 14-16 26-24 36C17 51 1 39 1 25A24 24 0 0 1 25 1z" fill="${fill}"/></svg><b>${p.ids.length > 1 ? p.ids.length : lightIcon(p.ids[0], names[0])}</b></div>`;
    };
    // The open ring: from the top clockwise, an eighth of a turn apart, closer when there are more than eight
    const RING = 0.2475; // its radius, of the disc's width
    const ringAt = () => ring.map((id, i) => { const t = (i * Math.min(45, 360 / ring.length) * Math.PI) / 180; return { id, x: 0.5 + RING * Math.sin(t), y: 0.5 - RING * Math.cos(t) }; });
    const ringHtml = () => {
      const room = theRoom(); const ents = withOverlays();
      const size = Math.min(15, 200 * RING * Math.sin(Math.PI / ring.length) || 15);
      return `<div class="cp-ring" data-k="ring"></div>${ringAt().map(({ id, x, y }) => {
        const p = spot(id, ents); const name = nameIn(room, id, ents);
        const c = mode === 'color' ? hueRgb(p.hs) : null;
        return `<div class="cp-one${c && isDeep(c) ? ' deep' : ''}" data-k="${esc(id)}" data-one="${esc(id)}" role="img" aria-label="${esc(name)}" style="left:${(x * 100).toFixed(2)}%;top:${(y * 100).toFixed(2)}%;width:${size.toFixed(1)}%;background:${fillOf(p, c)}">${lightIcon(id, name)}</div>`;
      }).join('')}`;
    };
    const pinsHtml = () => { if (ring) return ringHtml(); const room = theRoom(); const ents = withOverlays(); return pins().map((p) => pinHtml(p, room, ents)).join(''); };

    const body = () => {
      const ents = withOverlays();
      const room = theRoom();
      const has = (what) => [...picked].some((id) => can(id, what));
      const color = has('color'); const white = has('white');
      if (mode === 'color' ? !color : !white) mode = color ? 'color' : 'white';
      if (ring && !ring.every((id) => can(id, mode))) ring = null;
      const lit = [...picked].filter((id) => isOn(id, ents) && canDim(id, ents));
      const pct = lit.length ? Math.max(1, Math.round(lit.reduce((n, id) => n + (lightState(ents[id]).pct || 0), 0) / lit.length)) : 0;
      return `<div class="cp" data-cap="${white && mode === 'white' ? '#2e2926' : '#10141e'}"><div class="cp-bg cp-bg-${color || white ? mode : 'none'}" data-k="bg"></div>
        <div class="cp-top" data-k="top"><button type="button" class="cp-done" data-sheet-close>Done</button>
        ${color || white ? `<div class="cp-stage" data-stage data-k="stage"><div class="cp-disc cp-${mode}">${pinsHtml()}</div></div>` : '<div class="cp-gap" data-k="gap"></div>'}
        ${color && white ? `<div class="cp-modes" data-k="modes" role="group" aria-label="Color or white">${[['color', 'Color'], ['white', 'White']].map(([m, t]) => `<button type="button" class="cp-mode cp-${m}" data-cp-mode="${m}" aria-label="${t}" aria-pressed="${mode === m}"></button>`).join('')}</div>` : ''}
        ${[...picked].some((id) => canDim(id, ents)) ? `<div class="cp-level" data-k="level" data-glow style="--p:${pct}"><div class="hu-sl${pct ? '' : ' off'}" data-slide="picked"><i></i><input type="range" min="0" max="100" value="${pct}" aria-label="Brightness"></div><div class="cp-pct" data-pct>${pct}%</div></div>` : ''}</div>
        <div class="cp-row" data-k="row">${all(ents).map((id) => tile(id, room, ents, picked.has(id))).join('')}</div></div>`;
    };
    let el = null;
    picked = new Set(stands.length ? stands : [first]);
    // In and out: the row of lights glides between its place in the room and the bottom of the screen, the disc comes down from above it
    const fly = (out) => {
      const from = root.querySelector('.hu-lights'); const row = el.querySelector('.cp-row'); const top = el.querySelector('.cp-top');
      const id = out ? [...picked][0] : first;
      const find = (r) => r && [...r.children].find((x) => x.dataset.light === id);
      const a = find(from); const b = find(row);
      const left = (x) => x.getBoundingClientRect().left;
      if (!a || !b || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
      if (out) from.scrollLeft += left(a) - left(b); else row.scrollLeft += left(b) - left(a);
      const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
      const screen = el.closest('.m-screen');
      root.classList.add('lifted'); // the room's own row is out of sight meanwhile
      screen.classList.add('fly');
      const how = { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' };
      const run = (x, frames) => x.animate(out ? frames.reverse() : frames, how);
      const runs = [
        run(el.querySelector('.cp-bg'), [{ opacity: 0 }, { opacity: 1 }]),
        run(top, [{ transform: `translate3d(0, ${-top.offsetHeight}px, 0)` }, { transform: 'none' }]),
        run(row, [{ transform: `translate3d(${p.left - q.left}px, ${p.top - q.top}px, 0)` }, { transform: 'none' }]),
      ];
      if (!out) for (const x of el.querySelectorAll('.cp-pin')) x.animate([{ scale: 0 }, { scale: 1.12, offset: 0.6 }, { scale: 1 }], { duration: 260, delay: 300, easing: 'ease-out', fill: 'backwards' });
      return Promise.all(runs.map((r) => r.finished)).then(() => { if (!out) { screen.classList.remove('fly'); runs.forEach((r) => r.cancel()); } }, () => {});
    };
    el = open(nameIn(theRoom(), tapped, withOverlays()), body, { bare: true, leave: () => fly(true) });
    const redraw = () => { repaint(el, body()); ctx.syncCap(); };
    const showTile = (id) => {
      const row = el.querySelector('.cp-row'); const t = [...row.children].find((x) => x.dataset.light === id);
      if (t && (t.offsetLeft < row.scrollLeft || t.offsetLeft + t.offsetWidth > row.scrollLeft + row.clientWidth)) row.scrollTo({ left: t.offsetLeft - 16, behavior: 'smooth' });
    };

    // Every picked light to one place on the disc. Each at its own pace, slower with more of them: a Hue bridge takes about ten a second.
    const put = (x, y) => {
      const ents = withOverlays();
      const ids = [...picked].filter((id) => can(id, mode));
      const how = { mode: 'throttle', delay: Math.max(160, ids.length * 120) };
      const at = Date.now();
      const hs = pointToHs((x - 0.5) * 2, (y - 0.5) * 2);
      const want = mode === 'white' ? fracToKelvin(y, ...range(ents)) : 0;
      for (const id of ids) {
        if (mode === 'color') { moved.set(id, { hs, at }); call(id, 'light', 'turn_on', { hs_color: hs }, { state: 'on', attrs: { hs_color: hs, color_mode: 'hs' } }, how); continue; }
        const [lo, hi] = kRange(id, ents);
        const k = Math.max(lo, Math.min(hi, want));
        moved.set(id, { k, at });
        side.set(id, x);
        call(id, 'light', 'turn_on', { color_temp_kelvin: k }, { state: 'on', attrs: { color_temp_kelvin: k, color_mode: 'color_temp' } }, how);
      }
    };
    const point = (e) => { const b = el.querySelector('.cp-disc').getBoundingClientRect(); return { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }; };
    // The pin under a finger: the nearest round end within reach, or the nearest tip
    const pinAt = ({ x, y }) => {
      const W = discW();
      if (ring) { // its button comes off the ring as a pin, with its round end under the finger
        const one = ringAt().find((q) => Math.hypot(q.x - x, q.y - y) < Math.min(0.1, RING * Math.sin(Math.PI / Math.max(2, ring.length)) + 0.01));
        return one ? { x, y: y + 37 / W, ids: [one.id], one: true } : null;
      }
      let best = null; let far = 32;
      for (const p of pins()) {
        const tip = Math.hypot((p.x - x) * W, (p.y - y) * W);
        const d = p.dot ? tip : Math.min(Math.hypot((p.x - x) * W, (p.y - y) * W - 37 * p.size), tip + 18);
        if (d < far) { far = d; best = p; }
      }
      return best && best.dot ? { ...best, ids: [...picked, ...best.ids] } : best; // the dot stands for every light there
    };
    const follow = (e) => {
      const at = point(e);
      const x = at.x + drag.dx; const y = at.y + drag.dy;
      const r = Math.hypot(x - 0.5, y - 0.5); const f = r > 0.5 ? 0.5 / r : 1; // stays on the disc
      put(0.5 + (x - 0.5) * f, 0.5 + (y - 0.5) * f);
      el.querySelector('.cp-disc').innerHTML = pinsHtml();
    };
    const tapPin = (p) => {
      ring = p.ids.length > 1 && !p.dot ? p.ids : null;
      picked = new Set(p.ids);
    };
    const drop = () => { // on another pin: they go on as one
      const all_ = pins();
      const mine = all_.find((p) => p.sel);
      const onto = mine && all_.find((p) => !p.sel && close(p, mine, NEAR));
      if (!onto) return;
      const { x, y } = onto;
      for (const p of all_) if (!p.sel && close(p, onto, SAME)) for (const id of p.ids) picked.add(id);
      put(x, y);
      ctx.haptic(10);
    };

    el.addEventListener('pointerdown', (e) => {
      const stage_ = e.target.closest('[data-stage]');
      if (!stage_ || drag || !e.isPrimary || e.button > 0) return;
      const at = point(e);
      const hit = pinAt(at);
      if (!hit && !ring && Math.hypot(at.x - 0.5, at.y - 0.5) > 0.52) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: hit ? hit.x - at.x : 0, dy: hit ? hit.y - at.y : 0, hit, on: false };
      stage_.dataset.hold = '';
      try { stage_.setPointerCapture(e.pointerId); } catch { /* gone */ }
      ctx.haptic(6);
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.on) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
        if (ring && !drag.hit) return;
        if (drag.hit && (drag.hit.one || !drag.hit.sel)) picked = new Set(drag.hit.ids);
        drag.on = true;
        ring = null;
        for (const t of el.querySelectorAll('.cp-row .hu-light')) t.classList.toggle('picked', picked.has(t.dataset.light));
      }
      drag.last = e;
      if (!drag.frame) drag.frame = requestAnimationFrame(() => { if (drag) { drag.frame = 0; follow(drag.last); } });
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { on, hit } = drag;
      if (e.type === 'pointerup') {
        if (on) { follow(e); drop(); } else if (hit) tapPin(hit); else if (ring) ring = null; else { drag.on = true; follow(e); }
      }
      drag = null;
      const s = el.querySelector('[data-stage]'); if (s) delete s.dataset.hold;
      redraw();
      update();
      if (picked.size) showTile([...picked][0]);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    wireSlide(el, (key, pct) => {
      const ents = withOverlays();
      for (const id of picked) {
        if (pct && canDim(id, ents)) setBrightness(id, pct);
        else if (!pct && isOn(id, ents)) call(id, 'light', 'turn_off', {}, { state: 'off' });
      }
    });
    el.addEventListener('hu-undo', redraw);
    wireControls(el, ctx);
    el.addEventListener('click', (e) => {
      const m = e.target.closest('[data-cp-mode]');
      if (m) { ctx.haptic(6); mode = m.dataset.cpMode; ring = null; redraw(); return; }
      const t = e.target.closest('.hu-light-tx');
      if (!t) return;
      const id = t.closest('[data-light]').dataset.light;
      ctx.haptic(6);
      ring = null;
      picked = new Set([id]);
      redraw();
    });
    fly(false).then(() => showTile(first));
  };
  const openMain = () => {
    const el = open('Main Switch', () => {
      const ents = withOverlays();
      const room = theRoom();
      const main = new Set(mainIds(room, ents));
      const ids = [...new Set([...main, ...((room.config && room.config.items) || []).map((x) => x.id).filter((id) => isMainId(id) && ents[id]), ...ownIds(room, ents)])];
      const names = new Map(ids.map((id) => [id, nameIn(room, id, ents)]));
      return `<p class="rm-say">The room’s switch and slider move the lights turned on here. The others stay in the room with their own switch.</p>
        <div class="rm-picks">${ids.sort((a, b) => names.get(a).localeCompare(names.get(b))).map((id) => { const on = draft.has(id) ? draft.get(id) : main.has(id); return `<div class="rm-pick" data-k="${esc(id)}"><span>${esc(names.get(id))}</span><button type="button" class="m-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${esc(names.get(id))} on the main switch" data-main-pick="${esc(id)}"><i></i></button></div>`; }).join('')}</div>`;
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-main-pick]');
      if (!b) return;
      ctx.haptic(6);
      const id = b.dataset.mainPick;
      const on = b.getAttribute('aria-checked') !== 'true';
      const room = theRoom();
      draft.set(id, on);
      update();
      saving = saving.then(() => saveMain(room, id, on)).catch(() => ctx.toast('Couldn’t save that. Try again.')).then(() => { if (draft.get(id) === on) draft.delete(id); if (root.isConnected) update(); });
    });
  };

  wireControls(root, ctx);
  root.addEventListener('click', (e) => {
    const tv = e.target.closest('[data-room-tv]');
    if (tv) { ctx.haptic(6); ctx.go('smarthome', 'tvs', { room: tv.dataset.roomTv }); return; }
    if (e.target.closest('[data-add-tv]')) { ctx.haptic(6); const r = theRoom(); addTv(r, ctx, () => loadTvInfo(() => { if (root.isConnected) update(); }, true)); return; }
    if (e.target.closest('[data-rd-all]')) { ctx.haptic(8); switchRoom(theRoom()); return; }
    if (e.target.closest('[data-rm-main]')) { ctx.haptic(6); openMain(); return; }
    const l = e.target.closest('.hu-light-tx');
    if (!l) return;
    ctx.haptic(6);
    const { light } = l.closest('[data-light]').dataset;
    const v = withOverlays()[light];
    if (pickerKind(v) !== 'none') openLight(light); else if (v) toggle(v); // on and off is all it does
  });
  update();
  const look = () => { if (root.isConnected && !document.hidden) loadTvInfo(() => { if (root.isConnected) update(); }); };
  look();
  const tvT = setInterval(look, 15000);
  return { root, update, stop() { clearInterval(tvT); } };
}

// A device's or a light's own controls, wherever they are drawn.
function wireControls(root, ctx) {
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-climate]')) { ctx.go('smarthome', 'climate'); return; }
    const tog = e.target.closest('[data-tog]');
    if (tog) {
      ctx.haptic(8);
      const v = withOverlays()[tog.dataset.tog];
      if (v) toggle(v);
      return;
    }
    const svcBtn = e.target.closest('[data-svc]');
    if (svcBtn) {
      ctx.haptic(8);
      const [id, fullSvc, optState] = svcBtn.dataset.svc.split('|');
      const [dom, srv] = fullSvc.split('.');
      call(id, dom, srv, {}, optState ? { state: optState } : {});
      return;
    }
    const avrPwr = e.target.closest('[data-avr-pwr]');
    if (avrPwr) {
      ctx.haptic(8);
      const id = avrPwr.dataset.avrPwr;
      const v = withOverlays()[id];
      const on = v && !['off', 'standby', 'unavailable', 'unknown'].includes(v.state);
      call(id, 'media_player', on ? 'turn_off' : 'turn_on', {}, { state: on ? 'off' : 'on' });
      return;
    }
    const avrMute = e.target.closest('[data-avr-mute]');
    if (avrMute) {
      ctx.haptic(6);
      const id = avrMute.dataset.avrMute;
      const v = withOverlays()[id];
      const m = !(v && v.attrs && v.attrs.is_volume_muted);
      call(id, 'media_player', 'volume_mute', { is_volume_muted: m }, { attrs: { is_volume_muted: m } });
    }
  });

  const free = (e) => { const i = e.target.closest('.m-slider-wrap input'); if (i) setTimeout(() => delete i.dataset.hold, 0); };
  for (const t of ['change', 'pointerup', 'touchend']) root.addEventListener(t, free);
  root.addEventListener('input', (e) => {
    const inp = e.target;
    if (inp.closest('.m-slider-wrap')) inp.dataset.hold = '';
    if (inp.matches('input[type="range"]')) {
      const rv = inp.closest('.m-slider-wrap')?.querySelector('[data-rval]');
      if (rv) {
        if (inp.dataset.avrVol) {
          const p = Number(inp.value);
          rv.textContent = inp.dataset.denon === '1' ? `${Math.round((p / 100) * 80 - 80)} dB` : `${p}%`;
        } else {
          rv.textContent = `${inp.value}%`;
        }
      }
    }
  });

  root.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.closest('[data-slide]')) el.blur(); // the page holds still while a control has the focus
    if (el.dataset.fan) { setFanPercentage(el.dataset.fan, Number(el.value)); return; }
    if (el.dataset.avrVol) {
      const max = el.dataset.denon === '1' ? 0.8 : 1;
      const lvl = Math.round(((Number(el.value) / 100) * max) * 1000) / 1000;
      call(el.dataset.avrVol, 'media_player', 'volume_set', { volume_level: lvl }, { attrs: { volume_level: lvl } });
      return;
    }
    if (el.dataset.avrSrc) {
      call(el.dataset.avrSrc, 'media_player', 'select_source', { source: el.value }, { attrs: { source: el.value } });
      return;
    }
    if (el.dataset.avrMode) {
      call(el.dataset.avrMode, 'media_player', 'select_sound_mode', { sound_mode: el.value }, { attrs: { sound_mode: el.value } });
    }
  });
}
