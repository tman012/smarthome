import { store, withOverlays, call, callMulti, cancelPending, subscribe, servicePost } from './store.js';
import { roomChoices, resolveRoom, plateGangs } from './rooms.js';
import { isDead, levelOf, fracOf, levelAt, actionFor, fanStops, stopCount, fullOnAction, wholeView, readoutOf, d5LedVars } from './paddle.js';
import { toggle, remember } from './actions.js';
import { TIMING } from './levels.js';
import { climateText, climateName, findClimate } from './summary.js';
import { CLIMATE_PILLS } from './layout.js';
import { load } from './lazy.js';
import { esc } from './util.js';
import { svg, sheetOpen, wakeSheets, sheetsSleeping } from './sheet.js';
import { initForecast, syncForecast } from './forecast.js';
import { tileLights } from './alllights-model.js';
import { xmasRoom, renderXmas, paintXmas, wireXmas, xmasWatches, xmasBusy, leaveXmas } from './xmas.js';

const HOLD_MS = 500;
const SLOP = 8;
const ROOM_KEY = 'sh.room';
const SEND_MS = 300;
const SETTLE_MS = 1500;
const GROW = 1.15;
const TAP_MS = 400;
const NEAR_SLIDER_MS = 700;

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

let picked = '';
let rooms = [];
let current = null;
let sig = '';
let gangs = [];
const rows = new Map();
let els = null;
let raf = 0;
let screen = 'home';
let pill = false; // the All Lights pill is under the plate
let memberIds = new Set(); // lights inside Main: their changes repaint it

const query = () => { try { return new URLSearchParams(location.search).get('room') || ''; } catch { return ''; } };

export const roomList = () => rooms;
export const currentRoom = () => (screen === 'room' ? current : null);
export const homeView = () => screen;

// Home is the default view: the wallpaper, bottom-left clock lockup, and the notification bell. A room's wall plate shows when one is picked from Rooms, or with ?room=.
export function showRoom(key) {
  picked = key;
  screen = 'room';
  renderHome();
  syncRoomBack();
  document.dispatchEvent(new CustomEvent('sh:room'));
}

function syncRoomBack() {
  if (!els || !els.hb) return;
  const fromRooms = sheetsSleeping();
  els.hb.classList.toggle('from-rooms', fromRooms);
  const span = els.hb.querySelector('span');
  if (span) span.textContent = fromRooms ? 'Rooms' : 'Home';
}

function exitRoom() {
  ignoreHomeTap = true;
  const wake = sheetsSleeping();
  showHome();
  if (wake) wakeSheets();
}

let ignoreHomeTap = false;
export const justLeftRoom = () => {
  if (!ignoreHomeTap) return false;
  ignoreHomeTap = false;
  return true;
};

export function showHome() {
  screen = 'home';
  picked = '';
  if (query()) { try { history.replaceState(null, '', location.pathname + location.hash); } catch { /* address unchanged */ } }
  renderHome();
  document.dispatchEvent(new CustomEvent('sh:room'));
}

function build(root) {
  root.innerHTML = `<section class="hv" id="hv" aria-label="Home"><div class="hs" id="hs"><button type="button" class="tp on" id="tp" hidden></button><div class="wxp off" id="wxHourly" aria-hidden="true"></div><div class="wxp off" id="wxDaily" aria-hidden="true"></div><div class="wxp na-wrap off" id="wxAvail" aria-hidden="true"></div><div class="wxp game-wrap off" id="wxGame1" aria-hidden="true"></div><div class="wxp game-wrap off" id="wxGame2" aria-hidden="true"></div><div class="idle-stack off" id="idleStack" hidden aria-hidden="true"><div class="is-hero" id="idleHero" hidden></div><div class="is-hours" id="idleHours" hidden></div><div class="is-sports" id="idleSports" hidden></div></div></div></section>
<section class="rv" id="rv" hidden><button type="button" class="hb" id="hb">${svg('back', 24)}<span>Home</span></button><div class="rn" id="rn"></div><div class="plate" id="plate" role="group" aria-label="Switches"></div><button type="button" class="alp" id="alp" hidden>All Lights</button><div class="rtv" id="rtv" hidden></div><div class="xv" id="xv" hidden></div></section>`;
  els = { hv: root.querySelector('#hv'), rv: root.querySelector('#rv'), rn: root.querySelector('#rn'), plate: root.querySelector('#plate'), alp: root.querySelector('#alp'), rtv: root.querySelector('#rtv'), xv: root.querySelector('#xv'), tp: root.querySelector('#tp'), hb: root.querySelector('#hb'), hourly: root.querySelector('#wxHourly'), daily: root.querySelector('#wxDaily'), avail: root.querySelector('#wxAvail'), game1: root.querySelector('#wxGame1'), game2: root.querySelector('#wxGame2'), stack: root.querySelector('#idleStack'), hero: root.querySelector('#idleHero'), hours: root.querySelector('#idleHours'), sports: root.querySelector('#idleSports') };
}

const gangHtml = (g, v) => {
  const slider = g.kind === 'light' ? g.dimmer : !!fanStops(v, g.speeds);
  const ro = slider ? '<span class="ro" aria-hidden="true"><span class="num"></span><span class="pct" data-t="%">%</span><span class="word"></span></span>' : '';
  return `<div class="gang${slider ? '' : ' ns'}" data-id="${esc(g.id)}" data-kind="${g.kind}">
  <button type="button" class="slot" role="switch" aria-checked="false" aria-label="${esc(g.label)}"><i class="tz"></i><span class="pd">${ro}<i class="led"></i></span></button>
  ${slider ? `<div class="sl" role="slider" tabindex="0" aria-label="${esc(g.label)}" aria-valuemin="${g.kind === 'light' ? 1 : 0}" aria-valuemax="${g.kind === 'light' ? 100 : stopCount(g, v) - 1}" aria-valuenow="0"><div class="tr"><i class="fi"></i><i class="tab"></i></div></div>` : ''}
  <div class="gl">${esc(g.label)}</div>
</div>`;
};

// A room has no clock or temperature above it, so the plate is as large as the screen allows (width and height) and sits centered,
// a little high, between the title row and the bottom edge. Switch labels hang below the plate, so their height is kept free.
function fitPlate() {
  const pl = els && els.plate;
  if (!pl || pl.hidden || !pl.isConnected || !gangs.length) return;
  pl.style.removeProperty('--s'); pl.style.removeProperty('top');
  if (split) pl.style.left = '25%'; else pl.style.removeProperty('left');
  const cs = getComputedStyle(pl);
  const base = parseFloat(cs.getPropertyValue('--s')) || 1.35;
  const r = pl.getBoundingClientRect();
  const u = Math.min(window.innerWidth * 0.00078125, window.innerHeight * 0.00125) || 1; // px per --u (see app.css)
  const W = window.innerWidth / u; const H = window.innerHeight / u;
  const w0 = r.width / u; const h0 = r.height / u;
  const Wp = split ? W / 2 : W; // with a TV the switches have the left half
  const label = 44 + (gangs.length >= 6 ? 28 : 0);
  const top0 = 72; const bottom = pill ? 102 : 28; // the 60px All Lights pill sits under the plate
  const fit = Math.min((base * (Wp - 72)) / w0, (base * (H - top0 - bottom - label)) / h0);
  const s = split ? Math.min(1.25, fit) : Math.max(base, Math.min(pill ? 1.72 : 2.1, fit)); // beside a TV the plate is a little smaller (M1)
  const k = s / base;
  if (split ? Math.abs(k - 1) > 0.005 : k > 1.005) pl.style.setProperty('--s', s.toFixed(3));
  const total = h0 * k + label;
  const top = top0 + Math.max(0, (H - top0 - bottom - total) * 0.42);
  pl.style.top = `${top.toFixed(1)}px`;
  if (split) pl.style.left = '25%'; else pl.style.removeProperty('left');
  els.rv.style.setProperty('--rtv-y', `${(top + (h0 * k) / 2).toFixed(1)}px`); // the TV's screen is centered on the switch plate
  for (const row of rows.values()) row.lvl = -1;
}

function rebuildPlate(ents) {
  els.plate.dataset.n = String(gangs.length);
  els.plate.innerHTML = gangs.map((g) => gangHtml(g, g.whole ? wholeView(g, ents) : ents[g.id])).join('');
  rows.clear();
  for (const el of els.plate.children) {
    const g = gangs.find((x) => x.id === el.dataset.id);
    rows.set(el.dataset.id, {
      g, el, slot: el.querySelector('.slot'), sl: el.querySelector('.sl'), tr: el.querySelector('.tr'),
      tab: el.querySelector('.tab'), fi: el.querySelector('.fi'), ro: el.querySelector('.ro'),
      num: el.querySelector('.ro .num'), pct: el.querySelector('.ro .pct'), word: el.querySelector('.ro .word'),
      drag: null, hold: false, unlock: 0, slAt: -1e9, cls: '', lvl: -1, roKey: '',
    });
  }
}

// The tab and the blue fill move by transform alone (translate3d and scaleY from the slot's bottom), so a drag never asks for layout.
// The fill reaches the tab's center, tucked under it, and is empty at zero. `m` is the track and knob size in px.

function applyLed(el, frac, on) {
  const vars = d5LedVars(frac, on);
  for (const [k, val] of Object.entries(vars)) el.style.setProperty(k, val);
}

function paintReadout(r, v, level, lit) {
  if (!r.ro) return;
  const info = readoutOf(r.g, v, level);
  const on = lit != null ? !!lit : info.on;
  const key = `${on ? '1' : '0'}|${info.kind}|${info.text}|${on ? info.frac : 0}`;
  if (r.roKey === key) return;
  r.roKey = key;
  const empty = !info.text;
  r.ro.classList.toggle('empty', empty);
  r.ro.classList.toggle('word-only', info.kind === 'word');
  r.ro.classList.toggle('pct-only', info.kind === 'pct');
  if (info.kind === 'word') {
    if (r.word && r.word.textContent !== info.text) r.word.textContent = info.text;
    if (r.word && r.word.getAttribute('data-t') !== info.text) r.word.setAttribute('data-t', info.text);
  } else if (r.num) {
    if (r.num.textContent !== info.text) r.num.textContent = info.text;
    if (r.num.getAttribute('data-t') !== info.text) r.num.setAttribute('data-t', info.text);
  }
  applyLed(r.ro, info.frac || 0, on && !empty);
}

function setPos(r, f, m, grow = 1) {
  const up = f * (m.h - m.tab);
  r.fi.style.transform = `scaleY(${f > 0 ? ((up + m.tab / 2) / m.h).toFixed(4) : 0})`;
  r.tab.style.transform = `translate3d(0, ${(-up).toFixed(2)}px, 0)${grow === 1 ? '' : ` scale(${grow})`}`;
}

const measure = (r) => ({ h: r.tr.offsetHeight, tab: r.tab.offsetHeight });

function place(r, v, level) {
  setPos(r, fracOf(r.g, v, level), measure(r));
  r.sl.setAttribute('aria-valuenow', String(level));
  r.sl.classList.toggle('lo', level <= 0);
  paintReadout(r, v, v && v.state === 'on' ? level : null, v && v.state === 'on');
}

const held = (r) => !!r && (!!r.drag || r.hold);
const anyHeld = () => { for (const r of rows.values()) if (held(r)) return true; return false; };

function paintGang(r, ents) {
  if (held(r)) return;
  const v = r.g.whole ? wholeView(r.g, ents) : ents[r.g.id];
  const dead = isDead(v);
  const on = !dead && v.state === 'on';
  const cls = dead ? 'na' : on ? 'on' : 'off';
  if (r.cls !== cls) {
    r.cls = cls;
    r.el.classList.remove('na', 'on', 'off');
    r.el.classList.add(cls);
    r.slot.setAttribute('aria-checked', String(on));
    r.slot.setAttribute('aria-disabled', String(dead));
    if (r.sl) r.sl.setAttribute('aria-disabled', String(dead));
  }
  if (v && r.g.kind === 'light') remember(v);
  if (r.sl && !r.drag) {
    const level = dead ? 0 : levelOf(r.g, v);
    const key = `${level}|${stopCount(r.g, v)}`;
    if (r.lvl !== key) { r.lvl = key; place(r, v, level); }
  }
}

function paintTemp(ents) {
  if (els && els.tp) {
    els.tp.hidden = true;
    els.tp.removeAttribute('aria-label');
    if ('id' in els.tp.dataset) delete els.tp.dataset.id;
  }
  return;
  const id = findClimate(ents, CLIMATE_PILLS[0], []);
  const text = id ? climateText(ents[id]) : '';
  const name = id && text ? climateName(ents[id]) : '';
  const m = /^(.+?)(°)$/.exec(text);
  const deg = m ? `<b class="tp-deg">${esc(m[1])}<i class="tp-sym">${esc(m[2])}</i></b>` : (text ? `<b class="tp-deg">${esc(text)}</b>` : '');
  const next = deg ? `${deg}${name ? `<span class="tp-name">${esc(name)}</span>` : ''}` : '';
  const hidden = !text;
  const changed = els.tp.hidden !== hidden || els.tp.innerHTML !== next;
  if (els.tp.hidden !== hidden) els.tp.hidden = hidden;
  els.tp.hidden = true;
  if (els.tp.innerHTML !== next) els.tp.innerHTML = next;
  const label = [text, name].filter(Boolean).join(', ');
  if (label) els.tp.setAttribute('aria-label', label);
  else els.tp.removeAttribute('aria-label');
  if (id) { if (els.tp.dataset.id !== id) els.tp.dataset.id = id; } else if ('id' in els.tp.dataset) delete els.tp.dataset.id;
  if (changed) syncForecast();
}

export function paintHome() {
  raf = 0;
  if (!els) return;
  const ents = withOverlays();
  for (const r of rows.values()) paintGang(r, ents);
  paintTemp(ents);
  if (!els.xv.hidden) paintXmas();
}

let needRender = false;
// A frame later: a patch, or a full render when a gang's own entity changed (its Home Assistant name may have too).
const schedule = (full) => {
  if (full) needRender = true;
  if (!raf) raf = requestAnimationFrame(() => { if (needRender && !anyHeld()) { needRender = false; renderHome(); } else paintHome(); });
};

// The room page's TV (roomtv.js): loaded when a room opens; it tells the page whether this room has one.
let split = false;
let rtvMod = null;
const tvRooms = () => { try { const a = JSON.parse(localStorage.getItem('sh.tvrooms') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
function setSplit(has) {
  if (has === split) return;
  split = has;
  els.rv.classList.toggle('rtv-on', has);
  sig = '';
  schedule(true);
}
function syncRoomTv(key) {
  if (!key) { if (rtvMod) rtvMod.detach(); return; }
  load('roomtv').then((m) => {
    rtvMod = m;
    if (screen === 'room' && current && current.key === key && els.xv.hidden) m.attach(els.rtv, key, setSplit);
  }).catch((err) => console.error(err));
}

// Rebuilds the plate only when the room or its gangs changed; everything else is a patch.
let shown = '';
export function renderHome() {
  if (!els) return;
  const ents = store.entities;
  rooms = roomChoices({ groups: store.groups, entities: ents, rooms: store.config.rooms || {}, settings: store.settings });
  const xr = xmasRoom(ents, store.settings);
  if (xr) rooms = [...rooms, xr];
  current = resolveRoom({ query: picked || query(), saved: read(ROOM_KEY), homeRoom: store.config.homeRoom, choices: rooms });
  const room = screen === 'room';
  if (shown !== screen) {
    shown = screen;
    els.hv.hidden = room; els.rv.hidden = !room;
    document.body.dataset.view = screen;
    sig = '';
  }
  const xm = !!(room && current && current.xmas);
  els.plate.hidden = xm; els.xv.hidden = !xm;
  // A room with no switches (a Home Assistant area with only a TV): no plate, its TV centered on the page.
  const bare = !!(room && !xm && current && !plateGangs(current, ents).length);
  els.rv.classList.toggle('rtv-solo', bare);
  if (bare) els.plate.hidden = true;
  els.rv.classList.toggle('xmas', xm);
  if (xm) renderXmas(els.xv, ents, store.settings);
  else if (els.xv.firstChild) { leaveXmas(); els.xv.textContent = ''; }
  gangs = room && !xm ? plateGangs(current, ents) : [];
  memberIds = new Set(gangs.flatMap((g) => g.members || []));
  pill = !!(room && !xm && current && tileLights(current, ents, (store.settings || {}).christmas).length);
  if (els.alp.hidden === pill) els.alp.hidden = !pill;
  // A room with a TV (the TV's room map) is laid out in two halves: the switches left, the TV right. Known from the last visit so the page never jumps.
  const wantTv = !!(room && !xm && current && tvRooms().includes(current.key));
  if (wantTv !== split) { split = wantTv; els.rv.classList.toggle('rtv-on', split); }
  syncRoomTv(room && !xm && current ? current.key : '');
  const next = `${split ? 't' : ''}${bare ? 'b' : ''}${pill ? 'p' : ''}${room && current ? current.key : ''}|${gangs.map((g) => `${g.id},${g.kind},${g.label},${g.dimmer},${(g.speeds || []).join('/')},${stopCount(g, ents[g.id])},${(g.members || []).join('+')}`).join(';')}`;
  const name = room && current ? current.name : '';
  if (els.rn.textContent !== name) els.rn.textContent = name;
  if (next !== sig) { sig = next; rebuildPlate(ents); fitPlate(); }
  paintHome();
}

const toRow = (e) => { const g = e.target.closest && e.target.closest('.gang'); return g ? rows.get(g.dataset.id) : null; };
const view = (r) => {
  const ents = withOverlays();
  return r.g.whole ? wholeView(r.g, ents) : ents[r.g.id];
};

const memberRows = (r) => (r.g.members || []).map((id) => rows.get(id)).filter(Boolean);

const wholeTargets = (r, ents) => (r.g.members || []).map((id) => ({ id, v: ents[id] })).filter((m) => m.v && !isDead(m.v));

function previewMembers(r, level) {
  const ents = withOverlays();
  for (const m of memberRows(r)) {
    if (!m.sl) continue;
    const v = ents[m.g.id];
    if (isDead(v)) continue;
    const lv = m.g.kind === 'light' ? level : levelOf(m.g, v);
    setPos(m, fracOf(m.g, v, lv), measure(m));
    m.sl.setAttribute('aria-valuenow', String(lv));
    m.sl.classList.toggle('lo', lv <= 0);
    const lit = lv > 0;
    if ((lit ? 'on' : 'off') !== m.cls && m.cls !== 'na') {
      m.cls = lit ? 'on' : 'off';
      m.el.classList.remove('on', 'off');
      m.el.classList.add(m.cls);
      m.slot.setAttribute('aria-checked', String(lit));
    }
    if (m.g.kind === 'light') paintReadout(m, v, lit ? lv : null, lit);
  }
}

function holdMembers(r, on) {
  for (const m of memberRows(r)) {
    m.hold = on;
    if (!on) m.lvl = -1;
  }
}

// Whole Room members are lights or switches.
const domainOf = (id) => (id.startsWith('switch.') ? 'switch' : 'light');

function postWholeCalls(r, level, data) {
  const ents = withOverlays();
  const targets = wholeTargets(r, ents);
  const off = level <= 0;
  const ids = targets.map((m) => m.id);
  const dimmable = targets.filter((m) => m.id.startsWith('light.') && m.v.attrs && m.v.attrs.caps && m.v.attrs.caps.dim).map((m) => m.id);
  const onoff = targets.filter((m) => !dimmable.includes(m.id)).map((m) => m.id);
  const jobs = off
    ? ids.map((id) => servicePost({ domain: domainOf(id), service: 'turn_off', entity_id: id }))
    : [
      ...dimmable.map((id) => servicePost({ domain: 'light', service: 'turn_on', entity_id: id, ...(data && Object.keys(data).length ? { data } : {}) })),
      ...onoff.map((id) => servicePost({ domain: domainOf(id), service: 'turn_on', entity_id: id })),
    ];
  return Promise.all(jobs).then((xs) => xs.every(Boolean));
}

function sendWhole(r, level, { send } = {}) {
  const ents = withOverlays();
  const targets = wholeTargets(r, ents);
  if (!targets.length) return;
  const off = level <= 0;
  const ids = targets.map((m) => m.id);
  for (const id of ids) cancelPending(id);
  const pct = Math.max(1, Math.min(100, Math.round(level)));
  const optimistic = (id) => {
    const t = targets.find((m) => m.id === id);
    const dim = t && t.v.attrs && t.v.attrs.caps && t.v.attrs.caps.dim;
    if (off) return { state: 'off' };
    if (dim) return { state: 'on', attrs: { brightness: Math.max(1, Math.round(pct * 2.55)) } };
    return { state: 'on' };
  };
  const data = off ? {} : { brightness_pct: pct };
  callMulti(ids, optimistic, `whole|${r.g.id}`, data, send || ((d) => postWholeCalls(r, level, d)));
}

// The slider. A tap on the track jumps to that level and a drag follows the finger. While a finger is down nothing is re-rendered and
// no app state is touched: pointermove only stores the latest position, one animation frame per frame moves the knob and fill by
// transform, and a light or fan is sent at most once every 300 ms (never to zero) with one exact final call on release. The gang then
// ignores state echoes until that call has settled plus a short grace, so the knob cannot jump back; after that the real state wins.
const levelFrom = (d, y) => levelAt(d.r.g, d.v, (d.rect.bottom - y - d.tab / 2) / Math.max(1, d.rect.height - d.tab));

function pump(d) {
  const r0 = d.r;
  if (d.timer || d.ended || d.level === d.sentLevel) return;
  if (r0.g.kind !== 'fan' && d.level <= 0) return;
  const wait = d.lastSent + SEND_MS - performance.now();
  if (wait > 0) { d.timer = setTimeout(() => { d.timer = 0; pump(d); }, wait); return; }
  d.sentLevel = d.level;
  d.lastSent = performance.now();
  const r = d.r;
  if (r.g.whole) {
    const prev = d.inflight;
    const level = d.level;
    d.inflight = (async () => {
      await prev;
      return postWholeCalls(r, level, level <= 0 ? {} : { brightness_pct: Math.max(1, Math.min(100, Math.round(level))) });
    })().catch(() => false);
    return;
  }
  const a = actionFor(r.g, d.v, d.level);
  d.inflight = servicePost({ domain: a.domain, service: a.service, entity_id: r.g.id, ...(Object.keys(a.data).length ? { data: a.data } : {}) }).catch(() => false);
}

function frame(d) {
  d.raf = 0;
  const r = d.r;
  if (r.drag !== d) return;
  const level = levelFrom(d, d.y);
  if (level === d.level) return;
  d.level = level;
  setPos(r, fracOf(r.g, d.v, level), d, GROW);
  const lit = level > 0;
  if (lit !== d.lit && r.cls !== 'na') {
    d.lit = lit;
    r.slot.setAttribute('aria-checked', String(lit));
    r.cls = lit ? 'on' : 'off';
    r.el.classList.remove('on', 'off');
    r.el.classList.add(r.cls);
  }
  if (r.g.whole) previewMembers(r, level);
  const liveOn = r.g.kind === 'fan' ? true : level > 0;
  paintReadout(r, d.v, r.g.kind === 'light' ? Math.max(1, level) : level, liveOn);
  if (d.moved) pump(d);
}

function release(r, y) {
  const d = r.drag;
  if (!d) return;
  r.drag = null;
  d.ended = true;
  r.slAt = performance.now();
  cancelAnimationFrame(d.raf);
  clearTimeout(d.timer);
  if (y !== undefined) d.y = y;
  d.level = levelFrom(d, d.y);
  const f = fracOf(r.g, d.v, d.level);
  r.el.classList.remove('dragging');
  setPos(r, f, d, 1);
  if (r.g.kind !== 'fan' && d.level <= 0) d.level = 1;
  r.sl.setAttribute('aria-valuenow', String(d.level));
  r.sl.classList.toggle('lo', d.level <= 0);
  r.lvl = `${d.level}|${stopCount(r.g, d.v)}`;
  paintReadout(r, d.v, d.level, r.g.kind === 'fan' ? true : d.level > 0);
  const id = r.g.id;
  const unlock = () => {
    r.unlock = 0;
    r.hold = false;
    r.lvl = -1;
    holdMembers(r, false);
    schedule();
  };
  if (d.level === d.start && d.sentLevel === null) { r.hold = false; holdMembers(r, false); schedule(); return; }
  r.hold = true;
  if (r.g.whole) {
    previewMembers(r, d.level);
    sendWhole(r, d.level, {
      send: async (data) => {
        await d.inflight;
        const ok = await postWholeCalls(r, d.level, data);
        clearTimeout(r.unlock);
        r.unlock = setTimeout(unlock, SETTLE_MS);
        return ok;
      },
    });
    return;
  }
  const a = actionFor(r.g, d.v, d.level);
  cancelPending(id);
  call(id, a.domain, a.service, a.data, a.optimistic, {
    send: async (data) => {
      await d.inflight;
      const ok = await servicePost({ domain: a.domain, service: a.service, entity_id: id, ...(data && Object.keys(data).length ? { data } : {}) });
      clearTimeout(r.unlock);
      r.unlock = setTimeout(unlock, SETTLE_MS);
      return ok;
    },
  });
}

function wirePlate() {
  const down = (e) => {
    const r = toRow(e);
    if (!r || !r.sl || !e.target.closest('.sl')) return;
    if (!e.isPrimary || e.button > 0 || isDead(view(r))) return;
    if (r.drag) release(r);
    r.slAt = performance.now();
    clearTimeout(r.unlock);
    r.unlock = 0;
    r.hold = true;
    if (r.g.whole) holdMembers(r, true);
    const v = view(r);
    const m = measure(r);
    const rect = r.tr.getBoundingClientRect();
    const start = levelOf(r.g, v);
    const d = { r, v, pid: e.pointerId, rect, tab: m.tab, h: m.h, y: e.clientY, level: start, start, lit: start > 0, sentLevel: null, lastSent: 0, timer: 0, raf: 0, inflight: null, ended: false, moved: false };
    r.drag = d;
    try { r.sl.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    r.el.classList.add('dragging');
    setPos(r, fracOf(r.g, v, start), m, GROW);
    d.level = -1;
    frame(d);
  };
  window.addEventListener('resize', () => { fitPlate(); for (const r of rows.values()) r.lvl = -1; schedule(); });
  els.plate.addEventListener('pointerdown', down);
  els.plate.addEventListener('pointermove', (e) => {
    const r = toRow(e);
    const d = r && r.drag;
    if (!d || d.pid !== e.pointerId) return;
    d.y = e.clientY;
    d.moved = true;
    if (!d.raf) d.raf = requestAnimationFrame(() => frame(d));
  });
  const end = (e, useY) => {
    const r = toRow(e);
    if (!r || !r.drag || r.drag.pid !== e.pointerId) return;
    release(r, useY ? e.clientY : undefined);
  };
  els.plate.addEventListener('pointerup', (e) => end(e, true));
  els.plate.addEventListener('pointercancel', (e) => end(e, false));
  els.plate.addEventListener('lostpointercapture', (e) => end(e, false));

  let hold = null;
  const cancelHold = () => { if (hold) { clearTimeout(hold.t); hold = null; } };
  let swallow = 0;
  els.plate.addEventListener('pointerdown', (e) => {
    cancelHold();
    const slot = e.target.closest && e.target.closest('.slot');
    const r = slot && toRow(e);
    if (!r || !e.isPrimary || e.button > 0 || r.g.whole) return;
    hold = { x: e.clientX, y: e.clientY, t: setTimeout(() => {
      hold = null;
      const v = view(r);
      if (isDead(v)) return;
      swallow = Date.now();
      load('sheets').then((m) => m.openDetail(v)).catch((err) => console.error(err));
    }, HOLD_MS) };
  });
  els.plate.addEventListener('pointermove', (e) => { if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > SLOP) cancelHold(); });
  for (const t of ['pointerup', 'pointercancel']) els.plate.addEventListener(t, cancelHold);
  els.plate.addEventListener('contextmenu', (e) => e.preventDefault());

  // Only the foot of the paddle (.tz) toggles, and only on a real tap: a quick release with little movement that began and ended in the
  // zone and did not follow a slider touch. A drag, a near-miss of the slider and a tap on the upper paddle do nothing. A click with no
  // pointer behind it (the keyboard or assistive technology) still toggles.
  let tap = null;
  els.plate.addEventListener('pointerdown', (e) => {
    tap = null;
    const z = e.target.closest && e.target.closest('.tz');
    const r = z && toRow(e);
    if (!r || !e.isPrimary || e.button > 0 || performance.now() - r.slAt < NEAR_SLIDER_MS) return;
    tap = { pid: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), ok: true, fire: false };
  });
  els.plate.addEventListener('pointermove', (e) => {
    if (tap && tap.pid === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > SLOP) tap.ok = false;
  });
  els.plate.addEventListener('pointerup', (e) => {
    if (!tap || tap.pid !== e.pointerId) return;
    tap.fire = tap.ok && performance.now() - tap.t <= TAP_MS && !!(e.target.closest && e.target.closest('.tz')) && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= SLOP;
  });
  els.plate.addEventListener('pointercancel', () => { tap = null; });

  els.plate.addEventListener('click', (e) => {
    const slot = e.target.closest && e.target.closest('.slot');
    if (!slot) return;
    if (e.detail !== 0) {
      const ok = tap && tap.fire && e.target.closest('.tz');
      tap = null;
      if (!ok) return;
    }
    if (Date.now() - swallow < 800) return;
    const r = toRow(e);
    const v = r && view(r);
    if (!v || isDead(v)) return;
    if (r.g.whole) { sendWhole(r, v.state === 'on' ? 0 : 100); return; }
    cancelPending(r.g.id);
    if (v.state === 'on') { toggle(v); return; }
    const a = fullOnAction(r.g, v);
    call(r.g.id, a.domain, a.service, a.data, a.optimistic);
  });
  els.plate.addEventListener('keydown', (e) => {
    const sl = e.target.closest && e.target.closest('.sl');
    if (!sl || !['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    const r = toRow(e);
    const v = r && view(r);
    if (!v || isDead(v)) return;
    e.preventDefault();
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1;
    const now = levelOf(r.g, v);
    const on = v.state === 'on';
    if (!on && dir < 0) return;
    let level;
    if (r.g.kind === 'light') level = Math.max(1, Math.min(100, (on ? now : 0) + dir * 10));
    else level = Math.max(0, Math.min(stopCount(r.g, v) - 1, (on ? now : -1) + dir));
    if (r.g.whole) { sendWhole(r, level); return; }
    const a = actionFor(r.g, v, level);
    if (a.service === 'turn_off') cancelPending(r.g.id);
    call(r.g.id, a.domain, a.service, a.data, a.optimistic);
  });
}

function onRoomControl(e) {
  if (e.target.closest && e.target.closest('.plate, .xp, .alp, .rtv')) return true;
  const x = e.clientX, y = e.clientY;
  for (const el of document.querySelectorAll('.gl')) {
    const b = el.getBoundingClientRect();
    if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true;
  }
  return false;
}

function onRoomOverlay(e) {
  return !!(e.target.closest && e.target.closest('.scrim, .sheet, #npo, #mpo, #glo, .mini, input, textarea, select, [data-close]'));
}

function wireLeaveRoom() {
  let tap = null;
  document.addEventListener('pointerdown', (e) => {
    tap = null;
    if (screen !== 'room' || !e.isPrimary || e.button > 0) return;
    if (sheetOpen() || onRoomOverlay(e) || onRoomControl(e)) return;
    tap = { pid: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), ok: true };
  });
  document.addEventListener('pointermove', (e) => {
    if (tap && tap.pid === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > SLOP) tap.ok = false;
  });
  document.addEventListener('pointerup', (e) => {
    if (!tap || tap.pid !== e.pointerId) return;
    const fire = tap.ok && performance.now() - tap.t <= TAP_MS && !onRoomControl(e) && !onRoomOverlay(e) && !sheetOpen()
      && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= SLOP;
    tap = null;
    if (!fire || screen !== 'room') return;
    exitRoom();
  });
  document.addEventListener('pointercancel', () => { tap = null; });
}

function wireButtons() {
  els.tp.addEventListener('click', () => { const id = els.tp.dataset.id; if (id) load('nest').then((m) => m.openThermostats()).catch((err) => console.error(err)); });
  els.hb.addEventListener('click', () => exitRoom());
  els.alp.addEventListener('click', () => { const r = current; if (r) load('alllights').then((m) => m.openAllLights(r)).catch((err) => console.error(err)); });
}

const watched = (id) => rows.has(id) || memberIds.has(id) || id.startsWith('climate.') || (!els.xv.hidden && xmasWatches(id));

export function initHome(root) {
  if (query()) screen = 'room';
  build(root);
  wirePlate();
  wireButtons();
  wireXmas(els.xv);
  wireLeaveRoom();
  subscribe((type, id) => {
    if (type === 'snapshot' || type === 'settings') { if (anyHeld() || xmasBusy()) needRender = true; else renderHome(); }
    else if (type === 'entity' && watched(id)) { if (!held(rows.get(id))) schedule(rows.has(id)); }
  });
  renderHome();
  initForecast({ tp: els.tp, hourly: els.hourly, daily: els.daily, avail: els.avail, game1: els.game1, game2: els.game2, stack: els.stack, hero: els.hero, hours: els.hours, sports: els.sports });
}
