// Christmas Lights room (X3): an Outdoor glass panel (the house icon button as the header, a slim Preset bar, the live LED tape,
// Brightness / Speed / Intensity, then Switches and Controllers) and an Indoor panel (tree icon header, then tiles). Each card
// scrolls inside its frame. The Outdoor and Indoor buttons are master switches for every enabled switch in that section, never
// controllers. The Preset bar opens
// a centered popup. State comes from the store's live events; nothing polls. The Outdoor preset pill follows the Garage WLED controller's current preset (via the shared live websocket), and a pick on this panel is still sent to Home Assistant exactly as it spells the name.
import { withOverlays, call, cancelPending } from './store.js';
import { ledVars } from './paddle.js';
import { esc } from './util.js';
import { openSheet } from './sheet.js';
import * as X from './xmas-model.js';

const SEND_MS = 300;

const ICO = {
  house: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M8 22 L24 9 L40 22 V40 H8 Z" fill="currentColor" fill-opacity=".28"/><path d="M8 22 L24 9 L40 22 V40 H8 Z"/><path d="M20 40 V30 H28 V40"/><path d="M10 22.5 Q24 16 38 22.5" stroke-width="1.4"/><circle cx="13" cy="21.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="18.6" r="1.4" fill="#fff" stroke="none"/><circle cx="24" cy="17.4" r="1.4" fill="currentColor" stroke="none"/><circle cx="29" cy="18.6" r="1.4" fill="#fff" stroke="none"/><circle cx="35" cy="21.2" r="1.4" fill="currentColor" stroke="none"/></svg>',
  tree: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M24 5 L35 18 H31 L38 28 H33 L41 39 H7 L15 28 H10 L17 18 H13 Z" fill="currentColor" fill-opacity=".14"/><path d="M24 5 L35 18 H31 L38 28 H33 L41 39 H7 L15 28 H10 L17 18 H13 Z"/><path d="M21 39 h6 v4 h-6z" fill="currentColor" stroke="none"/><circle cx="24" cy="14" r="1.35" fill="#fff" stroke="none"/><circle cx="19" cy="22" r="1.35" fill="currentColor" stroke="none"/><circle cx="29" cy="21" r="1.35" fill="#fff" stroke="none"/><circle cx="16" cy="31" r="1.35" fill="#fff" stroke="none"/><circle cx="24" cy="28" r="1.35" fill="currentColor" stroke="none"/><circle cx="32" cy="32" r="1.35" fill="#fff" stroke="none"/></svg>',
  string: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 12 Q15 6 24 14 Q33 22 44 11"/><g fill="currentColor" fill-opacity=".9"><path d="M8 12.2 V20"/><path d="M8 24.8 c-2.1 0-3.3-2.5-2-4.1 A3.3 3.3 0 0 1 8 19.6 A3.3 3.3 0 0 1 10 20.7 c1.3 1.6.1 4.1-2 4.1z"/><path d="M16.4 9.8 V18"/><path d="M16.4 22.8 c-2.1 0-3.3-2.5-2-4.1 a3.3 3.3 0 0 1 2-1.1 a3.3 3.3 0 0 1 2 1.1 c1.3 1.6.1 4.1-2 4.1z"/><path d="M24 14 V22"/><path d="M24 26.8 c-2.1 0-3.3-2.5-2-4.1 A3.3 3.3 0 0 1 24 21.6 A3.3 3.3 0 0 1 26 22.7 c1.3 1.6.1 4.1-2 4.1z"/><path d="M31.6 18.4 V26.2"/><path d="M31.6 31 c-2.1 0-3.3-2.5-2-4.1 a3.3 3.3 0 0 1 2-1.1 a3.3 3.3 0 0 1 2 1.1 c1.3 1.6.1 4.1-2 4.1z"/><path d="M39.8 12.6 V20.4"/><path d="M39.8 25.2 c-2.1 0-3.3-2.5-2-4.1 a3.3 3.3 0 0 1 2-1.1 a3.3 3.3 0 0 1 2 1.1 c1.3 1.6.1 4.1-2 4.1z"/></g></svg>',
  wreath: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="24" cy="26" r="13.5" fill="currentColor" fill-opacity=".12" stroke-width="5"/><g fill="currentColor" stroke="none"><circle cx="24" cy="12.6" r="1.4"/><circle cx="33.4" cy="17.6" r="1.3"/><circle cx="36.8" cy="26" r="1.4"/><circle cx="33" cy="35" r="1.3"/><circle cx="24" cy="39.4" r="1.4"/><circle cx="15" cy="35" r="1.3"/><circle cx="11.2" cy="26" r="1.4"/><circle cx="14.6" cy="17.6" r="1.3"/></g><path d="M21 9.5 C21 6.5 24 6 24 9.5 C24 6 27 6.5 27 9.5" stroke-width="1.8" fill="currentColor" fill-opacity=".35"/></svg>',
  star: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M24 6 L27.4 18.2 H40 L29.8 25.6 L33.2 38 L24 30.8 L14.8 38 L18.2 25.6 L8 18.2 H20.6 Z" fill="currentColor" fill-opacity=".18"/><path d="M24 6 L27.4 18.2 H40 L29.8 25.6 L33.2 38 L24 30.8 L14.8 38 L18.2 25.6 L8 18.2 H20.6 Z"/><path d="M10 42 H38" stroke-width="1.7" stroke-linecap="round"/><path d="M14 42 V38 M24 42 V34 M34 42 V38" stroke-width="1.6" stroke-linecap="round"/></svg>',
  projector: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="22" width="20" height="14" rx="3" fill="currentColor" fill-opacity=".14"/><rect x="6" y="22" width="20" height="14" rx="3"/><circle cx="16" cy="29" r="3.2"/><path d="M10 36 V40 M22 36 V40"/><path d="M26 26 L42 16 M26 29 L42 29 M26 32 L42 42" opacity=".9"/><circle cx="42" cy="16" r="1.4" fill="currentColor" stroke="none"/><circle cx="42" cy="29" r="1.4" fill="#fff" stroke="none"/><circle cx="42" cy="42" r="1.4" fill="currentColor" stroke="none"/></svg>',
  tv: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><rect x="6" y="10" width="36" height="24" rx="3.5" fill="currentColor" fill-opacity=".12"/><rect x="6" y="10" width="36" height="24" rx="3.5"/><path d="M18 40 H30 M24 34 V40"/><path d="M8 8 Q24 3 40 8" stroke-width="1.4"/><g fill="currentColor" stroke="none"><circle cx="10" cy="7.6" r="1.3"/><circle cx="17" cy="5.8" r="1.3"/><circle cx="24" cy="5.2" r="1.3"/><circle cx="31" cy="5.8" r="1.3"/><circle cx="38" cy="7.6" r="1.3"/></g></svg>',
  mantel: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 28 H42 V32 H6 Z" fill="currentColor" fill-opacity=".16"/><path d="M6 28 H42 V32 H6 Z"/><path d="M10 32 V40 H16 V32 M21 32 V40 H27 V32 M32 32 V40 H38 V32"/><path d="M8 24 Q24 14 40 24" stroke-width="1.5"/><g fill="currentColor" stroke="none"><circle cx="12" cy="22.4" r="1.35"/><circle cx="18" cy="19.2" r="1.35"/><circle cx="24" cy="18" r="1.35"/><circle cx="30" cy="19.2" r="1.35"/><circle cx="36" cy="22.4" r="1.35"/></g></svg>',
  cabinet: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><rect x="8" y="14" width="32" height="26" rx="2.5" fill="currentColor" fill-opacity=".12"/><rect x="8" y="14" width="32" height="26" rx="2.5"/><path d="M24 14 V40"/><circle cx="20" cy="28" r="1.2" fill="currentColor" stroke="none"/><circle cx="28" cy="28" r="1.2" fill="currentColor" stroke="none"/><path d="M10 11 Q24 6 38 11" stroke-width="1.5"/><g fill="currentColor" stroke="none"><circle cx="13" cy="10.4" r="1.3"/><circle cx="24" cy="8.2" r="1.3"/><circle cx="35" cy="10.4" r="1.3"/></g></svg>',
  window: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><rect x="10" y="12" width="28" height="30" rx="2" fill="currentColor" fill-opacity=".12"/><rect x="10" y="12" width="28" height="30" rx="2"/><path d="M24 12 V42 M10 27 H38"/><path d="M8 10 Q24 4 40 10" stroke-width="1.4"/><g fill="currentColor" stroke="none"><circle cx="11" cy="9" r="1.3"/><circle cx="18" cy="7" r="1.3"/><circle cx="24" cy="6.3" r="1.3"/><circle cx="30" cy="7" r="1.3"/><circle cx="37" cy="9" r="1.3"/></g></svg>',
  rail: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M6 40 L40 14" stroke-width="2.6"/><path d="M12 36 V44 M20 30 V44 M28 24 V44 M36 17 V44"/><path d="M6 34 Q14 34 18 28 Q22 24 28 22 Q34 20 40 9" stroke-width="1.4"/><g fill="currentColor" stroke="none"><circle cx="10" cy="34" r="1.35"/><circle cx="17" cy="29.5" r="1.35"/><circle cx="24" cy="23.6" r="1.35"/><circle cx="31" cy="20.8" r="1.35"/><circle cx="37" cy="14.5" r="1.35"/></g></svg>',
  bulb: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 28.5 C14.5 25 14 19.5 18 15.5 C22 11.4 26 11.4 30 15.5 C34 19.5 33.5 25 30 28.5 L28 32 H20 Z" fill="currentColor" fill-opacity=".16"/><path d="M18 28.5 C14.5 25 14 19.5 18 15.5 C22 11.4 26 11.4 30 15.5 C34 19.5 33.5 25 30 28.5 L28 32 H20 Z"/><path d="M20 32 H28 M20.5 35 H27.5 M21.5 38 H26.5"/></svg>',
};
const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

export function iconFor(id, name) {
  const s = `${id} ${name}`.toLowerCase();
  if (/projector/.test(s)) return 'projector';
  if (/topper|star/.test(s)) return 'star';
  if (/tree/.test(s)) return 'tree';
  if (/wreath/.test(s)) return 'wreath';
  if (/\btv\b|_tv_|tv stand|tv_stand/.test(s)) return 'tv';
  if (/mantel/.test(s)) return 'mantel';
  if (/cabinet/.test(s)) return 'cabinet';
  if (/window/.test(s)) return 'window';
  if (/rail|stair/.test(s)) return 'rail';
  if (/roof|garage|door|house/.test(s)) return 'house';
  return 'string';
}

// The synthetic room for the Rooms list, or null when Settings turned every Christmas entity off.
export function xmasRoom(entities = {}, settings = {}) {
  const lay = X.roomLayout(entities, (settings && settings.christmas) || {});
  const ids = [...lay.outdoor, ...lay.indoor, ...lay.outSw, ...lay.inSw].map((c) => c.id);
  if (!ids.length) return null;
  return { key: X.XMAS_KEY, name: X.XMAS_NAME, switches: ids.map((entity) => ({ entity })), scene: null, whole: null, xmas: true };
}

let host = null;
let sig = '';
let picked = ''; let pickedAt = 0; let wledSnap = null;
let lay = { outdoor: [], indoor: [], outSw: [], inSw: [] };
let watch = new Set();
let drag = null;
let sheet = null;
let cfgNow = {};
const sliderOf = new Map();

const isDead = (v) => !v || v.state === 'unavailable';
// The entity that says on or off for a configured light: its Main light when it has one (see xmas-model masterOf).
const mid = (id, ents) => X.masterOf(id, ents);
const nm = (c, v) => String(c.label || (v && (v.full || v.fname || v.name)) || c.name || c.id).trim();
const outLights = (ents) => lay.outdoor.map((c) => mid(c.id, ents)).filter((id) => X.dims(ents[id]) && !isDead(ents[id]));
const outIds = (ents) => [...lay.outdoor, ...lay.outSw].map((c) => mid(c.id, ents)).filter((id) => !isDead(ents[id]));
const swIds = (key) => (key === 'in' ? lay.inSw : lay.outSw).map((c) => c.id);
const outAll = (ents) => [...lay.outdoor, ...lay.outSw].map((c) => mid(c.id, ents));

function ledHtml(cls = '') {
  return `<span class="xled ledrow ${cls}"><span class="ledn"></span><span class="ledp">%</span></span>`;
}
function setLed(el, pct, on) {
  if (!el) return;
  const n = el.querySelector('.ledn');
  const t = String(Math.round(pct));
  if (n.textContent !== t) n.textContent = t;
  el.classList.toggle('ghost', !on);
  for (const [k, val] of Object.entries(ledVars(Math.max(0.01, pct / 100), on))) el.style.setProperty(k, val);
}

function sliderHtml(key, label, id = '') {
  return `<div class="xs" data-xs="${key}"${id ? ` data-id="${esc(id)}"` : ''}><div class="xs-top"><span class="xs-lab">${esc(label)}</span>${ledHtml()}</div><div class="xtr" role="slider" tabindex="0" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100"><i class="xfi"></i><i class="xrail"><i class="xth"></i></i></div></div>`;
}

// Chip rows: a fixed tall chip (60 px) so two-line names fit. The card itself scrolls if the rows overflow.
function chipRows(nSw, nCh) {
  const colsSw = nSw ? (nSw <= 3 ? nSw : 3) : 0;
  const colsCh = nCh ? (nCh <= 9 ? 3 : 4) : 0;
  return { colsSw, colsCh, h: 60 };
}

// The Switches row: the Kasa plugs that power the controllers, as glass toggle chips. The Holiday Projector is an action
// chip (starts the show automation), not a plug toggle, and has no red/green status LED. The section header button is the master switch.
function switchRow(list, key, cols, h, ents) {
  if (!list.length) return '';
  const names = list.map((c) => nm(c, ents[c.id]));
  const chips = list.map((c, i) => {
    if (X.isProjectorSwitch(c.id)) {
      return `<button type="button" class="xc xsw xproj" data-xid="${esc(c.id)}" aria-pressed="false" aria-label="${esc(names[i])}"><span class="xc-t"><b>${esc(names[i])}</b><i class="xc-when"></i></span></button>`;
    }
    return `<button type="button" class="xc xsw" data-xid="${esc(c.id)}" aria-pressed="false" aria-label="${esc(names[i])}"><i class="xc-led"></i><span>${esc(names[i])}</span></button>`;
  }).join('');
  return `<div class="xcg xswg" style="--cols:${cols};--ch:${h}">${chips}</div>`;
}

// Indoor tiles fill the panel: the column count that gives the largest tiles, scrolling only past four short rows.
export function tileGrid(n, w = 560, h = 526, gap = 10) {
  let best = { cols: 3, tw: 176, th: 172, score: -1 };
  for (let cols = 2; cols <= 5; cols++) {
    const rows = Math.max(1, Math.ceil(n / cols));
    const tw = (w - gap * (cols - 1)) / cols;
    const th = Math.min(196, (h - gap * (rows - 1)) / rows);
    const score = Math.min(tw * 0.95, th);
    if (score > best.score) best = { cols, tw, th, score };
  }
  best.th = Math.max(96, Math.floor(best.th));
  return best;
}

function build(ents) {
  const out = lay.outdoor; const ind = lay.indoor; const oSw = lay.outSw; const iSw = lay.inSw;
  sliderOf.clear();
  let html = '<div class="xbk" aria-hidden="true"><i style="--x:180;--y:120;--s:90;--c:rgba(255,70,70,.16)"></i><i style="--x:1100;--y:160;--s:110;--c:rgba(255,200,80,.14)"></i><i style="--x:640;--y:720;--s:140;--c:rgba(80,160,90,.12)"></i><i style="--x:980;--y:640;--s:80;--c:rgba(255,80,80,.12)"></i><i style="--x:240;--y:680;--s:100;--c:rgba(255,210,120,.13)"></i><i style="--x:820;--y:90;--s:70;--c:rgba(255,255,255,.08)"></i></div>';
  const dots = Array.from({ length: 11 }, (_, i) => `<circle cx="${10 + i * 26}" cy="${(4 + Math.sin(i * 0.7) * 3).toFixed(2)}" r="2.1" fill="${['#e8a0a0', '#f0d090', '#b8d8b0', '#f0d090', '#e8a0a0'][i % 5]}" opacity=".7"/>`).join('');
  html += `<svg class="xgar" viewBox="0 0 280 14" aria-hidden="true"><path d="M4 8 Q70 2 140 8 Q210 14 276 8" fill="none" stroke="rgba(255,220,160,.28)" stroke-width="1.1"/>${dots}</svg>`;
  html += `<div class="xrow${(out.length || oSw.length) && (ind.length || iSw.length) ? '' : ' one'}">`;
  if (out.length || oSw.length) {
    const hasBri = out.some((c) => X.dims(ents[c.id]));
    const hasSpd = !!ents[X.SPEED_ENTITY] && out.some((c) => c.id === X.PRIMARY);
    const hasInt = !!ents[X.INTENSITY_ENTITY] && out.some((c) => c.id === X.PRIMARY);
    const hasPre = !!ents[X.PRESET_ENTITY] && out.some((c) => c.id === X.PRIMARY);
    const hasLive = out.some((c) => c.id === X.PRIMARY);
    const g = chipRows(oSw.length, out.length);
    const chipNames = out.map((c) => nm(c, ents[c.id]));
    html += `<section class="xp xo" aria-label="Outdoor"><div class="xp-scroll"><div class="xpw-head"><div class="xpw-col"><button type="button" class="xpw" data-xpw="out" aria-label="Outdoor" aria-pressed="false">${ICO.house}</button><div class="xpw-lab">Outdoor</div></div></div>
${hasPre ? `<button type="button" class="xpre" data-xpre aria-haspopup="dialog" aria-label="Select Preset"><span class="xpre-n"></span><i class="xpre-chev">${CHEV}</i></button>` : ''}${hasLive ? '<div class="xlv" aria-hidden="true"><canvas></canvas></div>' : ''}<div class="xo-top">
<div class="xsls">${hasBri ? sliderHtml('bri', 'Brightness') : ''}${hasSpd ? sliderHtml('spd', 'Speed') : ''}${hasInt ? sliderHtml('int', 'Intensity') : ''}</div></div>
${oSw.length ? `<div class="xsub xsub-p">Switches</div>${switchRow(oSw, 'out', g.colsSw, g.h, ents)}` : ''}
${out.length ? `<div class="xsub xsub-p">Controllers</div>
<div class="xcg" style="--cols:${g.colsCh};--ch:${g.h}">${out.map((c, i) => `<button type="button" class="xc" data-xid="${esc(c.id)}" aria-pressed="false" aria-label="${esc(chipNames[i])}"><i class="xc-led"></i><span class="xc-t"><b>${esc(chipNames[i])}</b><i class="xc-p"></i></span></button>`).join('')}</div>` : ''}
</div></section>`;
  }
  if (ind.length || iSw.length) {
    const ic = iSw.length ? (iSw.length <= 3 ? iSw.length : 3) : 0;
    const irows = iSw.length ? Math.ceil(iSw.length / ic) : 0;
    const ih = 60;
    const swBlock = iSw.length ? 18 + 8 + irows * ih + (irows - 1) * 8 + 14 : 0;
    const t = tileGrid(Math.max(1, ind.length), 560, 510 - swBlock);
    html += `<section class="xp xi" aria-label="Indoor"><div class="xp-scroll"><div class="xpw-head"><div class="xpw-col"><button type="button" class="xpw" data-xpw="in" aria-label="Indoor" aria-pressed="false">${ICO.tree}</button><div class="xpw-lab">Indoor</div></div></div>
${iSw.length ? `<div class="xsub xsub-i">Switches</div>${switchRow(iSw, 'in', ic, ih, ents)}` : ''}
${ind.length ? `<div class="xtg" style="--cols:${t.cols};--th:${t.th}">${ind.map((c) => {
      const v = ents[c.id];
      const dim = X.dims(v);
      const cool = c.id.startsWith('light.');
      const proj = X.isProjectorSwitch(c.id);
      return `<div class="xt${cool ? ' cool' : ''}${dim ? ' dim' : ''}${proj ? ' xproj' : ''}" data-xid="${esc(c.id)}" role="button" tabindex="0" aria-pressed="false"><i class="xig"></i><i class="xico">${ICO[iconFor(c.id, nm(c, v))]}</i><span class="xnm">${esc(nm(c, v))}</span>${proj ? '<i class="xt-when"></i>' : ''}${dim ? `${ledHtml('xt-led')}<div class="xs xs-t" data-xs="tile" data-id="${esc(c.id)}"><div class="xtr" role="slider" tabindex="0" aria-label="${esc(nm(c, v))}" aria-valuemin="1" aria-valuemax="100"><i class="xfi"></i><i class="xrail"><i class="xth"></i></i></div></div>` : ''}</div>`;
    }).join('')}</div>` : ''}</div></section>`;
  }
  html += '</div>';
  host.innerHTML = html;
  for (const el of host.querySelectorAll('.xs')) {
    const key = el.dataset.xs === 'tile' ? `tile:${el.dataset.id}` : el.dataset.xs;
    sliderOf.set(key, { el, tr: el.querySelector('.xtr'), fi: el.querySelector('.xfi'), rail: el.querySelector('.xrail'), th: el.querySelector('.xth'), led: el.querySelector('.xled') || (el.closest('.xt') && el.closest('.xt').querySelector('.xt-led')) });
  }
}

function setSlider(s, pct, on) {
  const f = Math.max(0, Math.min(1, pct / 100));
  s.fi.style.transform = `scaleX(${f.toFixed(4)})`;
  s.rail.style.transform = `translateX(${(f * 100).toFixed(2)}%)`;
  s.tr.setAttribute('aria-valuenow', String(Math.round(pct)));
  s.el.classList.toggle('off', !on);
  setLed(s.led, pct, on);
}

function sliderValue(key, ents) {
  if (drag && drag.armed && drag.key === key) return { pct: drag.pct, on: true };
  if (key === 'bri') { const ids = lay.outdoor.map((c) => mid(c.id, ents)); const p = X.outdoorBrightness(ids, ents, mid(X.PRIMARY, ents)); return { pct: p, on: p > 0 }; }
  if (key === 'spd' || key === 'int') {
    // Display only: when the Garage is off (or nothing is on) show 0% and an empty fill, like Brightness. Do not write the number entities.
    const ids = lay.outdoor.map((c) => mid(c.id, ents));
    if (X.outdoorBrightness(ids, ents, mid(X.PRIMARY, ents)) <= 0) return { pct: 0, on: false };
    const v = ents[key === 'spd' ? X.SPEED_ENTITY : X.INTENSITY_ENTITY];
    const n = v ? Number(v.state) : NaN;
    return { pct: Number.isFinite(n) ? X.pctOf255(n) : 0, on: Number.isFinite(n) };
  }
  const id = mid(key.slice(5), ents); const v = ents[id];
  const p = X.briPct(v);
  return { pct: p || 0, on: p > 0 };
}

export function paintXmas() {
  if (!host || !host.isConnected) return;
  const ents = withOverlays();
  for (const [key, s] of sliderOf) {
    const { pct, on } = sliderValue(key, ents);
    setSlider(s, pct, on);
  }
  for (const pw of host.querySelectorAll('[data-xpw]')) {
    const zone = pw.dataset.xpw === 'in' ? 'indoor' : 'outdoor';
    const ids = X.buttonSwitches(ents, cfgNow, zone).map((c) => mid(c.id, ents));
    const on = X.anyOn(ids, ents);
    pw.classList.toggle('on', on);
    pw.setAttribute('aria-pressed', String(on));
  }
  for (const el of host.querySelectorAll('[data-xid]')) {
    if (X.isProjectorSwitch(el.dataset.xid)) {
      const show = X.projectorShow(ents);
      const running = X.projectorShowRunning(show, ents);
      const when = X.formatLastTriggered(show && ents[show.id] && ents[show.id].attrs && ents[show.id].attrs.last_triggered);
      el.classList.toggle('on', running);
      el.classList.toggle('na', !show);
      el.setAttribute('aria-pressed', String(running));
      const label = nm({ id: el.dataset.xid }, ents[el.dataset.xid]);
      el.setAttribute('aria-label', when ? `${label}, ${when}` : label);
      const whenEl = el.querySelector('.xc-when, .xt-when');
      if (whenEl) {
        if (whenEl.textContent !== when) whenEl.textContent = when;
        whenEl.hidden = !when;
      }
      continue;
    }
    const v = ents[mid(el.dataset.xid, ents)];
    const on = !!v && v.state === 'on';
    el.classList.toggle('on', on);
    el.classList.toggle('na', isDead(v));
    el.setAttribute('aria-pressed', String(on));
    const pl = el.querySelector('.xc-p');
    if (pl) {
      const txt = X.presetOf(el.dataset.xid, ents);
      if (pl.textContent !== txt) pl.textContent = txt;
      pl.hidden = !txt;
      if (txt) for (const [k, val] of Object.entries(ledVars(1, true))) pl.style.setProperty(k, val);
    }
  }
  const pre = host.querySelector('[data-xpre]');
  if (pre) {
    const v = ents[X.PRESET_ENTITY];
    const act = X.activePreset(v && v.state, v && v.attrs && v.attrs.options, picked, presetExtra(ents));
    const n = pre.querySelector('.xpre-n');
    const text = act || 'Select Preset';
    if (n.textContent !== text) n.textContent = text;
    pre.setAttribute('aria-label', text);
    pre.classList.toggle('set', !!act);
    for (const [k, val] of Object.entries(ledVars(1, !!act))) n.style.setProperty(k, val);
  }
  if (sheet && sheet.el.isConnected) paintSheet(ents);
  syncLive();
}

export function renderXmas(el, entities, settings) {
  host = el;
  cfgNow = (settings && settings.christmas) || {};
  lay = X.roomLayout(entities, cfgNow);
  const ids = [...lay.outdoor, ...lay.indoor, ...lay.outSw, ...lay.inSw].map((c) => c.id);
  const show = X.projectorShow(entities);
  watch = new Set([...ids, ...ids.map((id) => X.masterOf(id, entities)), ...ids.map((id) => (entities[id] && entities[id].preset) || ''), X.PRESET_ENTITY, X.masterOf(X.PRIMARY, entities), X.PRIMARY, X.SPEED_ENTITY, X.INTENSITY_ENTITY, show && show.id]);
  watch.delete('');
  watch.delete(undefined);
  const sigOf = (tag, list) => list.map((c) => `${tag}:${c.id}:${nm(c, entities[c.id])}:${X.dims(entities[c.id]) ? 1 : 0}`);
  const next = [...sigOf('o', lay.outdoor), ...sigOf('i', lay.indoor), ...sigOf('os', lay.outSw), ...sigOf('is', lay.inSw),
    `${!!entities[X.PRESET_ENTITY]}${!!entities[X.SPEED_ENTITY]}${!!entities[X.INTENSITY_ENTITY]}`].join('|');
  if (next !== sig || !host.firstChild) { if (!drag) { sig = next; build(entities); } }
  paintXmas();
}

export const xmasWatches = (id) => watch.has(id);
export const xmasBusy = () => !!drag;
export function leaveXmas() {
  if (sheet) { try { sheet.close(true); } catch { /* gone */ } sheet = null; }
  drag = null;
  if (liveRo) { try { liveRo.disconnect(); } catch { /* gone */ } liveRo = null; }
  stopLive();
}

// --- live LED peek (Garage): a read-only stream from the server's shared WLED websocket; connected only while this room is open,
// the page is visible and the Garage is on. Dark dots when it is off or the stream is down. No polling. ---
let liveEs = null; let liveFrame = null; let liveRaf = 0; let liveAt = 0; let liveRo = null; let liveN = 0; let livePreview = false;
const LIVE_GAP = 60;
function liveWanted() {
  const cv = host && host.isConnected ? host.querySelector('.xlv canvas') : null;
  if (!cv || document.hidden) return false;
  const ents = withOverlays();
  const v = ents[mid(X.PRIMARY, ents)];
  return !!v && v.state === 'on';
}
function stopLive() {
  if (liveEs) { try { liveEs.close(); } catch { /* gone */ } liveEs = null; }
  liveFrame = null;
  if (liveRaf) { cancelAnimationFrame(liveRaf); liveRaf = 0; }
  drawLive();
}
function watchLiveSize() {
  const el = host && host.isConnected ? host.querySelector('.xlv') : null;
  if (!el) {
    if (liveRo) { try { liveRo.disconnect(); } catch { /* gone */ } liveRo = null; }
    return;
  }
  if (typeof ResizeObserver !== 'function') return;
  if (!liveRo) liveRo = new ResizeObserver(() => {
    if (!liveRaf) liveRaf = requestAnimationFrame(() => { liveRaf = 0; drawLive(); });
  });
  liveRo.disconnect();
  liveRo.observe(el);
}
function syncLive() {
  const want = liveWanted();
  if (want && !liveEs && typeof EventSource === 'function') {
    liveEs = new EventSource('/api/wled-live');
    liveEs.addEventListener('led', (e) => {
      try { const s = atob(e.data); const f = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) f[i] = s.charCodeAt(i); liveFrame = f; } catch { return; }
      if (!liveRaf) liveRaf = requestAnimationFrame(() => { liveRaf = 0; const n = performance.now(); if (n - liveAt >= LIVE_GAP) { liveAt = n; drawLive(); } else liveRaf = requestAnimationFrame(() => { liveRaf = 0; liveAt = performance.now(); drawLive(); }); });
    });
    liveEs.addEventListener('state', (e) => {
      try { wledSnap = { ...JSON.parse(e.data), at: Date.now() }; } catch { return; }
      paintXmas();
    });
    liveEs.addEventListener('down', () => { liveFrame = null; drawLive(); });
  } else if (!want && liveEs) stopLive();
  else if (!want) drawLive();
  watchLiveSize();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) stopLive(); else syncLive(); });

// A WS2815-style tape: dark flexible PCB, large square 5050 packages that fill the bar height and run
// edge to edge. Trailing unused dark LEDs are dropped, then the active frame is sampled evenly across
// those packages so the first and last packages map to the first and last active LEDs. Colors are
// boosted so dim effects stay vivid. Off, or no stream, is unlit packages. Square housings stay muted
// gray; only the round lens glows, with a tight halo around the dot.
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, max === 0 ? 0 : d / max, max];
}
function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r; let g; let b;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}
function boostLive(f) {
  const out = new Uint8Array(f.length);
  let any = false;
  for (let i = 0; i < f.length; i += 3) {
    const r = f[i]; const g = f[i + 1]; const b = f[i + 2];
    if (Math.max(r, g, b) <= 8) continue;
    any = true;
    let [h, s] = rgbToHsv(r, g, b);
    if (s < 0.16) s = 0;
    else s = 1;
    const c = hsvToRgb(h, s, 1);
    out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2];
  }
  return any ? out : null;
}
function liveCount(f) {
  let n = Math.floor(f.length / 3);
  while (n > 1) {
    const i = (n - 1) * 3;
    if (f[i] + f[i + 1] + f[i + 2] > 18) break;
    n--;
  }
  return Math.max(1, n);
}
function sampleLive(f, nSrc, i, nDst) {
  if (nSrc <= 0) return [0, 0, 0];
  if (nDst <= 1 || nSrc === 1) return [f[0], f[1], f[2]];
  const a = Math.floor((i * nSrc) / nDst);
  const b = i === nDst - 1 ? nSrc : Math.max(a + 1, Math.floor(((i + 1) * nSrc) / nDst));
  let best = -1; let r = 0; let g = 0; let bl = 0;
  for (let k = a; k < b; k++) {
    const R = f[k * 3]; const G = f[k * 3 + 1]; const B = f[k * 3 + 2];
    const lum = R + G + B;
    if (lum > best) { best = lum; r = R; g = G; bl = B; }
  }
  return [r, g, bl];
}
function smdRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawLive() {
  const cv = host && host.isConnected ? host.querySelector('.xlv canvas') : null;
  if (!cv) return;
  const el = cv.parentNode;
  const dpr = window.devicePixelRatio || 1;
  const cssW = el.clientWidth; const cssH = el.clientHeight;
  if (cssW < 2 || cssH < 2) return;
  const w = Math.max(1, Math.round(cssW * dpr)); const h = Math.max(1, Math.round(cssH * dpr));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const ctx = cv.getContext('2d');
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-over';
  const pcb = ctx.createLinearGradient(0, 0, 0, h);
  pcb.addColorStop(0, '#1a1814');
  pcb.addColorStop(0.12, '#0e1210');
  pcb.addColorStop(0.5, '#0a0e0c');
  pcb.addColorStop(0.88, '#0e1210');
  pcb.addColorStop(1, '#161410');
  ctx.fillStyle = pcb;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, 0, w, Math.max(1, Math.round(h * 0.07)));
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(0, h - Math.max(1, Math.round(h * 0.08)), w, Math.max(1, Math.round(h * 0.08)));
  const pkg = Math.max(6, Math.round(h * 0.52));
  const pad = Math.max(dpr, Math.round(pkg * 0.08));
  const span = Math.max(pkg, w - pad * 2);
  const n = Math.max(8, Math.round(span / (pkg * 1.38)));
  const step = n > 1 ? (span - pkg) / (n - 1) : 0;
  const x0 = pad + pkg / 2;
  const cy = h / 2;
  const rad = Math.max(1, pkg * 0.12);
  const lr = pkg * 0.42;
  const f = liveFrame; const boosted = (f && (liveEs || livePreview)) ? boostLive(f) : null;
  const nSrc = boosted ? liveCount(boosted) : 0;
  if (nSrc) liveN = nSrc;
  for (let i = 0; i < n; i++) {
    const x = x0 + i * step;
    const left = x - pkg / 2; const top = cy - pkg / 2;
    if (pkg >= 6) {
      const pw = Math.max(1, pkg * 0.16); const ph = Math.max(1, pkg * 0.2);
      ctx.fillStyle = 'rgba(150, 96, 42, 0.4)';
      ctx.fillRect(x - pkg / 2 - pw * 1.15, cy - ph / 2, pw, ph);
      ctx.fillRect(x + pkg / 2 + pw * 0.15, cy - ph / 2, pw, ph);
    }
    if (i && i % 5 === 0 && n <= 40) {
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(Math.round(x - step / 2), Math.round(h * 0.16), 1, Math.round(h * 0.68));
    }
    let R = 0; let G = 0; let B = 0; let lit = false;
    if (boosted && nSrc) {
      const c = sampleLive(boosted, nSrc, i, n);
      R = c[0]; G = c[1]; B = c[2];
      lit = R + G + B > 18;
    }
    // Square 5050 housing is always a muted off-white/gray package. It never fills with the LED color or white.
    smdRect(ctx, left, top, pkg, pkg, rad);
    const house = ctx.createLinearGradient(left, top, left, top + pkg);
    house.addColorStop(0, '#d2d0cb');
    house.addColorStop(0.45, '#c3c1bc');
    house.addColorStop(1, '#aea9a2');
    ctx.fillStyle = house;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = Math.max(1, pkg * 0.04);
    smdRect(ctx, left, top, pkg, pkg, rad);
    ctx.stroke();
    // Only the round lens glows: a larger saturated fill, a white-hot core, and a stronger colored
    // bloom drawn with additive blending so the square housing stays neutral gray.
    if (lit) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const glowR = Math.min(lr * 1.7, pkg * 0.48);
      const glow = ctx.createRadialGradient(x, cy, lr * 0.55, x, cy, glowR);
      glow.addColorStop(0, 'rgba(' + R + ',' + G + ',' + B + ',0.95)');
      glow.addColorStop(0.45, 'rgba(' + R + ',' + G + ',' + B + ',0.5)');
      glow.addColorStop(1, 'rgba(' + R + ',' + G + ',' + B + ',0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, cy, glowR, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      const wr = Math.min(255, R + 80); const wg = Math.min(255, G + 80); const wb = Math.min(255, B + 80);
      const lens = ctx.createRadialGradient(x - lr * 0.2, cy - lr * 0.24, 0, x, cy, lr);
      lens.addColorStop(0, '#ffffff');
      lens.addColorStop(0.18, 'rgb(' + wr + ',' + wg + ',' + wb + ')');
      lens.addColorStop(0.42, 'rgb(' + R + ',' + G + ',' + B + ')');
      lens.addColorStop(1, 'rgb(' + R + ',' + G + ',' + B + ')');
      ctx.fillStyle = lens;
      ctx.beginPath(); ctx.arc(x, cy, lr, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x - lr * 0.18, cy - lr * 0.22, lr * 0.16, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(x, cy, lr + Math.max(0.6, pkg * 0.04), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40,40,38,0.45)';
      ctx.fill();
      ctx.beginPath(); ctx.arc(x, cy, lr, 0, Math.PI * 2);
      const lens = ctx.createRadialGradient(x - lr * 0.2, cy - lr * 0.25, 0, x, cy, lr);
      lens.addColorStop(0, '#2a2a28');
      lens.addColorStop(0.65, '#161615');
      lens.addColorStop(1, '#0e0e0d');
      ctx.fillStyle = lens;
      ctx.fill();
      ctx.beginPath(); ctx.arc(x - lr * 0.2, cy - lr * 0.25, lr * 0.14, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.1)';
      ctx.fill();
    }
  }
}

if (typeof window !== 'undefined' && window.__SMARTHOME_TEST) {
  window.__previewLiveFrame = (arr) => {
    const bytes = arr instanceof Uint8Array ? arr : new Uint8Array(arr);
    if (bytes.length < 3) return;
    liveFrame = bytes;
    livePreview = true;
    drawLive();
  };
}

// --- actions (each one a single allowlisted service call; optimistic state through the store overlay) ---
function startProjectorShow(ents) {
  const show = X.projectorShow(ents);
  const job = X.projectorShowCall(show);
  if (!job) return;
  const prev = ents[job.id] || {};
  const attrs = { ...(prev.attrs || {}), last_triggered: new Date().toISOString() };
  if (job.domain === 'script') call(job.id, job.domain, job.service, job.data, { state: 'on', attrs });
  else call(job.id, job.domain, job.service, job.data, { state: prev.state || 'on', attrs: { ...attrs, current: 1 } });
}

function setOn(id, on) {
  const domain = id.startsWith('switch.') ? 'switch' : 'light';
  if (!on) cancelPending(id);
  call(id, domain, on ? 'turn_on' : 'turn_off', {}, { state: on ? 'on' : 'off' });
}

function sendSlider(key, pct, final) {
  const ents = withOverlays();
  if (key === 'bri') {
    const p = Math.max(1, Math.round(pct));
    for (const id of outLights(ents)) call(id, 'light', 'turn_on', { brightness_pct: p }, { state: 'on', attrs: { brightness: Math.round(p * 2.55) } }, { mode: 'throttle', delay: final ? 0 : SEND_MS });
    return;
  }
  if (key === 'spd' || key === 'int') {
    const id = key === 'spd' ? X.SPEED_ENTITY : X.INTENSITY_ENTITY;
    const value = X.to255(pct);
    call(id, 'number', 'set_value', { value }, { state: String(value) }, { mode: 'throttle', delay: final ? 0 : SEND_MS });
    return;
  }
  const id = mid(key.slice(5), ents);
  const p = Math.max(1, Math.round(pct));
  call(id, 'light', 'turn_on', { brightness_pct: p }, { state: 'on', attrs: { brightness: Math.round(p * 2.55) } }, { mode: 'throttle', delay: final ? 0 : SEND_MS });
}

// --- preset popup ---
function presetExtra(ents) {
  const v = ents[X.masterOf(X.PRIMARY, ents)] || ents[X.PRIMARY];
  return { garageOn: !!v && v.state === 'on', wled: wledSnap, pickedAt };
}

function presetState(ents) {
  const v = ents[X.PRESET_ENTITY];
  const options = (v && v.attrs && v.attrs.options) || [];
  return { list: X.includedPresets(options, cfgNow), act: X.activePreset(v && v.state, options, picked, presetExtra(ents)) };
}

function paintSheet(ents) {
  const { act } = presetState(ents);
  for (const b of sheet.el.querySelectorAll('[data-xi]')) {
    const on = sheet.list[Number(b.dataset.xi)] === act;
    b.classList.toggle('act', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

function openPresets() {
  const ents = withOverlays();
  const { list, act } = presetState(ents);
  const html = `<div class="xgh"><i class="xdot"></i>Preset</div><div class="xpg">${list.map((o, i) => `<button type="button" class="xpk${o === act ? ' act' : ''}" data-xi="${i}" aria-pressed="${o === act}">${esc(o)}</button>`).join('')}</div>`;
  const h = openSheet({ cls: 'xsheet', label: 'Preset', html, onClose: () => { if (sheet === h) sheet = null; } });
  h.list = list;
  sheet = h;
  h.el.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-xi]');
    if (!b) return;
    const option = h.list[Number(b.dataset.xi)];
    if (typeof option !== 'string') return;
    picked = option;
    pickedAt = Date.now();
    call(X.PRESET_ENTITY, 'select', 'select_option', { option }, { state: option });
    paintXmas();
    h.close();
  });
}

// --- input ---
function pctAt(s, x) {
  const r = s.tr.getBoundingClientRect();
  const pad = s.th ? s.th.getBoundingClientRect().width / 2 : 10;
  const left = r.left + pad;
  const w = Math.max(1, r.width - pad * 2);
  return Math.max(0, Math.min(100, ((x - left) / w) * 100));
}

// A press counts as on the knob if it lands in a 44 CSS-px box around the thumb's center.
function onKnob(s, x, y) {
  const th = s && s.th;
  if (!th) return false;
  const r = th.getBoundingClientRect();
  const half = 22;
  return Math.abs(x - (r.left + r.width / 2)) <= half && Math.abs(y - (r.top + r.height / 2)) <= half;
}

export function wireXmas(el) {
  const THRESH = 8;
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const s = sliderOf.get(drag.key);
    if (!s) return;
    if (!drag.armed) {
      const dx = e.clientX - drag.x0;
      const dy = e.clientY - drag.y0;
      if (Math.abs(dx) < THRESH && Math.abs(dy) < THRESH) return;
      if (Math.abs(dy) >= Math.abs(dx)) { drag = null; return; }
      drag.armed = true;
      try { e.preventDefault(); } catch { /* ignore */ }
      try { drag.tr.setPointerCapture(e.pointerId); } catch { /* fine */ }
    }
    try { e.preventDefault(); } catch { /* ignore */ }
    drag.pct = Math.max(drag.floor, pctAt(s, e.clientX));
    setSlider(s, drag.pct, true);
    sendSlider(drag.key, drag.pct, false);
  };
  const end = (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const armed = drag.armed;
    drag = null;
    if (armed) setTimeout(paintXmas, 0);
  };
  el.addEventListener('pointerdown', (e) => {
    const tr = e.target.closest && e.target.closest('.xtr');
    if (!tr || !e.isPrimary || e.button > 0) return;
    const box = tr.closest('.xs');
    const key = box.dataset.xs === 'tile' ? `tile:${box.dataset.id}` : box.dataset.xs;
    const s = sliderOf.get(key);
    if (!s || !onKnob(s, e.clientX, e.clientY)) return;
    const floor = key === 'spd' || key === 'int' ? 0 : 1;
    // Do not preventDefault or capture yet: a vertical move must be able to scroll the card.
    drag = { key, pid: e.pointerId, pct: 0, floor, x0: e.clientX, y0: e.clientY, armed: false, tr };
  });
  el.addEventListener('pointermove', onMove);
  document.addEventListener('pointermove', onMove, { passive: false });
  el.addEventListener('pointerup', end);
  document.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  document.addEventListener('pointercancel', end);
  el.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.xs')) return;
    const ents = withOverlays();
    const pw = e.target.closest('[data-xpw]');
    if (pw) {
      const zone = pw.dataset.xpw === 'in' ? 'indoor' : 'outdoor';
      const ids = X.buttonSwitches(ents, cfgNow, zone).map((c) => mid(c.id, ents)).filter((id) => !isDead(ents[id]));
      if (ids.length) {
        const on = X.anyOn(ids, ents);
        const turningOn = !on;
        for (const id of ids) {
          if (X.isProjectorSwitch(id) && turningOn) startProjectorShow(ents);
          else setOn(id, turningOn);
        }
        paintXmas();
      }
      return;
    }
    if (e.target.closest('[data-xpre]')) { openPresets(); return; }
    const t = e.target.closest('[data-xid]');
    if (t) {
      if (X.isProjectorSwitch(t.dataset.xid)) {
        startProjectorShow(ents);
        paintXmas();
        return;
      }
      const id = mid(t.dataset.xid, ents);
      const v = ents[id];
      if (isDead(v)) return;
      setOn(id, v.state !== 'on');
      paintXmas();
    }
  });
  el.addEventListener('keydown', (e) => {
    const t = e.target.closest && e.target.closest('.xt');
    if (t && e.target === t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.click(); }
  });
}
