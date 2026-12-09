// Flagship Control Panel: now THE main screen. It boots open on Rooms and any "go home"
// (idle, wake, leaving a room) returns here. Sidebar: live clock, weather + Main Floor temp, Rooms, Climate, Media,
// Security, More, and Settings. There is no Home screen, house icon, or Home nav item.
import { withOverlays, subscribe, call, store } from './store.js';
import { roomList, homeView } from './home.js';
import { prettyLightLabel } from './lightshub.js';
import { toggle } from './actions.js';
import { esc, clamp } from './util.js';
import { WEATHER, CLIMATE_PILLS, AUDIO_ROOMS } from './layout.js';
import { nowPlayingFor, roomMediaIds } from './room-media.js';
import { WEATHER_LABEL, weatherLineSvg, weatherArt, isNightAt } from './wx.js';
import { applySky, skyKey } from './sky.js';
import { findClimate, climateText } from './summary.js';
import { lightState, setBrightness, COLOR_SWATCHES, setColor, saturatedColor, fanState, setFanPercentage } from './controls.js';
import { pickerKind } from './alllights-model.js';
import { roomPhotoUrl, setRoomImages } from './room-photos.js';
import { logoHtml, setAppLogos } from './app-logos.js';
import { closeAllSheets, sheetOpen } from './sheet.js';
import { load } from './lazy.js';
import { stripRoom } from './rooms.js';
import { rowKind, vacuumView, VACUUM_SERVICES, VACUUM_OPTIMISTIC, valueText, climateText as climateRowText, mediaText, coverText, floorTemp } from './room-rows.js';

const ICO = {
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21h6M10 17h4"/><path d="M8.2 14.2A6.2 6.2 0 1 1 15.8 14.2C14.7 15.4 14 16.6 14 17H10c0-.4-.7-1.6-1.8-2.8z"/></svg>',
  bulbFill: '<svg viewBox="0 0 24 24" aria-hidden="true" overflow="visible"><defs><linearGradient id="cpbGlass" x1="50%" y1="4%" x2="50%" y2="100%"><stop offset="0%" stop-color="#FFF4D6" stop-opacity=".16"/><stop offset="28%" stop-color="#E8B86A" stop-opacity=".38"/><stop offset="50%" stop-color="#F6D78B" stop-opacity=".92"/><stop offset="70%" stop-color="#FFF8E8" stop-opacity="1"/><stop offset="100%" stop-color="#F0C25E" stop-opacity="1"/></linearGradient><radialGradient id="cpbSheen" cx="32%" cy="26%" r="48%"><stop offset="0%" stop-color="#FFFDF8" stop-opacity=".5"/><stop offset="60%" stop-color="#FFF4D6" stop-opacity="0"/></radialGradient></defs><path fill="url(#cpbGlass)" stroke="#FFF4D6" stroke-width="1.35" stroke-linejoin="round" d="M12 2.85c-3.5 0-6.25 2.78-6.25 6.25 0 2.2 1.08 4.08 2.74 5.22.5.34.86.84 1 1.42h5.02c.14-.58.5-1.08 1-1.42 1.66-1.14 2.74-3.02 2.74-5.22 0-3.47-2.75-6.25-6.25-6.25z"/><path fill="url(#cpbSheen)" d="M8.7 5.05c-1.2 1.2-1.75 2.7-1.55 4.35.15-1.8 1.25-3.3 3.05-4.15.18-.1.28-.35.12-.5C10 4.6 9.3 4.75 8.7 5.05z"/><g fill="none" stroke="#FFF4D6" stroke-width="1.28" stroke-linecap="round"><path d="M9.05 16.85h5.9"/><path d="M8.9 18.15h6.2"/><path d="M9.25 19.45h5.5"/></g><path fill="#FFF4D6" d="M10.85 20.15c.18.9.55 1.35 1.15 1.35s.97-.45 1.15-1.35z"/></svg>',
  bulbOff: '<svg viewBox="0 0 24 24" fill="none" stroke="rgba(220,228,240,0.7)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21h6M10 17h4"/><path d="M8.2 14.2A6.2 6.2 0 1 1 15.8 14.2C14.7 15.4 14 16.6 14 17H10c0-.4-.7-1.6-1.8-2.8z"/></svg>',
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v9"/><path d="M7.2 5.6a7.4 7.4 0 1 0 9.6 0"/></svg>',
  climate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 3v11.5"/><path d="M12 8h2.2M12 11h2.2"/><circle cx="12" cy="17.5" r="3.4"/></svg>',
  media: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 8.8v6.4l5.4-3.2z" fill="currentColor" stroke="none"/></svg>',
  security: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6.2v5.6c0 4.3 3 7.3 7 8.7 4-1.4 7-4.4 7-8.7V6.2L12 3z"/><path d="M9 12.1 11 14l4-4.2"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.7"/></svg>',
  leave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.5 4H6.8A1.8 1.8 0 0 0 5 5.8v12.4A1.8 1.8 0 0 0 6.8 20h3.7"/><path d="M10 12h9.5"/><path d="m16.2 8.4 3.6 3.6-3.6 3.6"/></svg>',
  leaveDone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.6 4.2 4.2 8.8-9.4"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.63.06-.94 0-.31-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.61l-1.92-3.32a.5.5 0 0 0-.59-.22l-2.39.96a7.2 7.2 0 0 0-1.62-.94L14.4 2.81a.5.5 0 0 0-.48-.41h-3.84a.5.5 0 0 0-.47.41L9.25 5.35c-.59.24-1.13.57-1.62.94l-2.39-.96a.5.5 0 0 0-.59.22L2.74 8.87a.5.5 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.5.5 0 0 0-.12-.61l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5 8 12l7 7"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 21s6.5-5.2 6.5-10.2A6.5 6.5 0 0 0 5.5 10.8C5.5 15.8 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.2"/></svg>',
  music: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
  movies: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/></svg>',
  shows: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M7 12h3l1.5-3 2 6 1.5-3H17"/></svg>',
  sports: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3c2.4 2.4 3.6 5.6 3.6 9s-1.2 6.6-3.6 9c-2.4-2.4-3.6-5.6-3.6-9s1.2-6.6 3.6-9zM3 12h18"/></svg>',
  tvs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  printer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="1.5"/><path d="M7 16h10v4H7z"/></svg>',
  rooms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 11.5 12 5l8 6.5V20H4z"/><path d="M10 20v-6h4v6"/></svg>',
  xmas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 3 18 10h-2l4 6h-3l4 5H3l4-5H4l4-6H6z" fill="currentColor" fill-opacity=".2"/><path d="M12 3 18 10h-2l4 6h-3l4 5H3l4-5H4l4-6H6z"/><path d="M10 21h4"/><circle cx="12" cy="8" r="0.85" fill="currentColor" stroke="none"/><circle cx="9.5" cy="13" r="0.85" fill="currentColor" stroke="none"/><circle cx="14.5" cy="14" r="0.85" fill="currentColor" stroke="none"/></svg>',
  chand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 4v3M8 9c0 2.4 1.8 4 4 4s4-1.6 4-4"/><path d="M7 13.5c-1.4.4-2.4 1.5-2.4 3.1 0 .2 0 .3.1.5"/><path d="M17 13.5c1.4.4 2.4 1.5 2.4 3.1 0 .2 0 .3-.1.5"/><path d="M9.2 16.8c0-1.3 1.2-2.2 2.8-2.2s2.8.9 2.8 2.2"/><circle cx="6.6" cy="18.2" r="1.3" fill="currentColor" stroke="none"/><circle cx="17.4" cy="18.2" r="1.3" fill="currentColor" stroke="none"/></svg>',
  strip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="4" y="8.5" width="16" height="7" rx="1.6"/><path d="M7 10.5h.1M10 10.5h.1M13 10.5h.1M16 10.5h.1M8.5 13.2h.1M11.5 13.2h.1M14.5 13.2h.1"/></svg>',
  tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="11" rx="1.6"/><path d="M9 19.5h6"/></svg>',
  floor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 21V11"/><path d="M7.5 11h9L15 6.2A3.2 3.2 0 0 0 9 6.2L7.5 11z"/></svg>',
  fan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1.9"/><path d="M12 10.1c-.4-2.6.2-5.6 2.4-6.6 2-.9 3.9.6 3.3 2.5-.6 1.9-2.9 3.3-5.7 4.1z"/><path d="M13.7 12.9c2.4 1 4.6 3.1 4.3 5.5-.3 2.2-2.6 2.9-4 1.5-1.4-1.4-1.4-4.1-.3-7z"/><path d="M10.3 13c-2 1.6-4.9 2.6-6.8 1.1-1.7-1.4-1.3-3.7.6-4.2 1.9-.5 4.3.8 6.2 3.1z"/></svg>',
  vacuum: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="3.1"/><path d="M6.4 7.6h11.2"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.5 6.2v11.6c0 .6.66.97 1.17.65l9.1-5.8a.77.77 0 0 0 0-1.3l-9.1-5.8a.77.77 0 0 0-1.17.65z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="6" width="3.6" height="12" rx="1.2"/><rect x="13.4" y="6" width="3.6" height="12" rx="1.2"/></svg>',
  dock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11.2 12 4.8l8 6.4"/><path d="M6.2 9.6V19h11.6V9.6"/><path d="M10 19v-4.6h4V19"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 14.5 12 8.5l6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5 12 15.5l6-6"/></svg>',
  table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 21V12"/><path d="M7 12h10l-1.4-5.2A3.4 3.4 0 0 0 8.4 6.8L7 12z"/></svg>',
};

const NAV = [
  { key: 'lights', label: 'Rooms', icon: 'bulb' },
  { key: 'climate', label: 'Climate', icon: 'climate' },
  { key: 'media', label: 'Media', icon: 'media' },
  { key: 'security', label: 'Security', icon: 'security' },
  { key: 'more', label: 'More', icon: 'more' },
];

const ROOM_ORDER = ['living_room', 'family_room', 'kitchen', 'dining_room', 'basement', 'master_bedroom', 'primary_bedroom', 'nursery', 'mikeys_room', 'kids_bedroom', 'spare_bedroom', 'office', 'foyer'];

let root = null;
let sideEl = null;
let padEl = null;
let stopSub = null;
let tab = 'lights';
let selected = '';
let open = false;

function isLightId(id) {
  const s = String(id || '');
  return s.startsWith('light.') || s.startsWith('switch.');
}

const isFanId = (id) => String(id || '').startsWith('fan.');

// The rows of a room's detail card: its lights and switches, then (v2.9.146) its fans. Fans come from the same
// Settings room list as the lights (a room's own Home Assistant area, or one added in Settings > Rooms).
function isUsablePaddle(id, ents) {
  if (!isLightId(id) && !isFanId(id)) return false;
  const v = ents && ents[id];
  if (v && (v.hidden || (v.attrs && v.attrs.group))) return false;
  return true;
}

function pushEntry(out, fans, seen, id, ents, room, label) {
  if (seen.has(id) || !isUsablePaddle(id, ents)) return;
  seen.add(id);
  if (isFanId(id)) fans.push({ id, fan: true, label: fanLabel(prettyLightLabel(id, ents, room, label), label) });
  else out.push({ id, label: prettyLightLabel(id, ents, room, label) });
}

function entriesOf(room, ents) {
  const out = [];
  const fans = [];
  const seen = new Set();
  for (const s of (room && room.switches) || []) {
    pushEntry(out, fans, seen, s.entity || s.id, ents, room, s.label);
  }
  if (out.length || fans.length) return out.concat(fans);
  // Selected room whose only paddles were turned off in Settings (common for a switch-only
  // room after seed, which hides switches that are not on the default lights/fans plate).
  const key = room && room.key;
  const block = ((((store.settings || {}).rooms || {}).entities || {})[key]) || {};
  for (const id of [...(block.order || []), ...(block.added || [])]) {
    pushEntry(out, fans, seen, id, ents, room);
  }
  return out.concat(fans);
}

// Home Assistant names a fan after its device ("Emma's Fan Ceiling Fan"); the room card already names the room, so a
// plain "Ceiling Fan" reads better. A label set in Settings is shown exactly.
function fanLabel(name, custom) {
  const n = String(name || '').trim();
  if (custom) return n;
  return /\S\s+ceiling fan$/i.test(n) ? 'Ceiling Fan' : n;
}

function membersOf(room, ents) {
  const m = room && room.whole && Array.isArray(room.whole.members) ? room.whole.members : entriesOf(room, ents).map((e) => e.id);
  return m.filter((id) => isLightId(id) && !isFanId(id));
}

function isOn(id, ents) { return !!(ents && ents[id] && ents[id].state === 'on'); }

function isXmasRoom(r) {
  return !!(r && (r.xmas || String(r.key || '').toLowerCase() === 'christmas_lights' || /christmas/i.test(r.name || '')));
}

// Every room turned on in Settings belongs on the Lights grid, even a room that has no
// lights, switches or fans yet (v2.9.157). Christmas Lights stays on its own tab.
function roomsForLights(list) {
  return (list || []).filter((r) => !isXmasRoom(r));
}

function sortRooms(list) {
  const rooms = roomsForLights(list);
  const saved = ((((store.settings || {}).rooms || {}).order) || []).filter(Boolean);
  const fallback = ROOM_ORDER;
  const order = saved.length ? saved : fallback;
  const rank = (r) => {
    const key = String(r.key || '').toLowerCase();
    const i = order.indexOf(r.key);
    if (i >= 0) return i;
    const j = order.indexOf(key);
    if (j >= 0) return j;
    if (!saved.length) {
      const n = String(r.name || '').toLowerCase();
      const k = fallback.findIndex((x) => n.replace(/\s+/g, '_') === x || n.includes(x.replace(/_/g, ' ')));
      return k >= 0 ? k : 200;
    }
    return order.length;
  };
  return rooms.slice().sort((a, b) => rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || '')));
}

function counts(room, ents) {
  const ids = membersOf(room, ents);
  return { on: ids.filter((id) => isOn(id, ents)).length, all: ids.length };
}

// v2.9.192c: the lights behind the Home tile's status line. The room's Main lights; when Settings left Main empty (Mikey's Room), the lights
// and switches Settings lists for the room, hidden ones included, and otherwise the room's own Home Assistant area. -> ids
function statusLightIds(room, ents) {
  const main = membersOf(room, ents);
  if (main.length) return main;
  const ok = (id) => isLightId(id) && !isFanId(id) && isUsablePaddle(id, ents) && !/christmas|xmas|holiday|holliday/i.test(id);
  const block = ((((store.settings || {}).rooms || {}).entities || {})[room && room.key]) || {};
  const listed = [...new Set([...(block.order || []), ...(block.added || []), ...(block.hidden || [])])].filter(ok);
  if (listed.length) return listed;
  const group = ((store.groups || [])).find((g) => g && g.kind === 'area' && (g.key === `area:${room.key}` || g.id === room.key));
  return group ? [...(group.ids || [])].filter(ok) : [];
}

function setRoom(room, on, ents) {
  const service = on ? 'turn_on' : 'turn_off';
  const jobs = [];
  for (const id of membersOf(room, ents)) {
    jobs.push(call(id, String(id).split('.')[0], service, {}, { state: on ? 'on' : 'off' }));
  }
  return Promise.all(jobs);
}

function dimmableIds(room, ents) {
  return membersOf(room, ents).filter((id) => {
    const v = ents[id];
    if (!v || v.domain !== 'light') return false;
    const kind = pickerKind(v);
    const st = lightState(v);
    return kind === 'bri' || kind === 'full' || st.dim;
  });
}

function roomBrightness(room, ents) {
  const on = dimmableIds(room, ents).filter((id) => isOn(id, ents));
  if (!on.length) return 0;
  const sum = on.reduce((s, id) => s + (lightState(ents[id]).pct || 0), 0);
  return Math.round(sum / on.length);
}

function setRoomBrightness(room, pct, ents) {
  const ids = dimmableIds(room, ents);
  const p = Math.round(clamp(pct, 0, 100));
  const jobs = [];
  for (const id of ids) {
    if (p <= 0) jobs.push(call(id, 'light', 'turn_off', {}, { state: 'off' }));
    else jobs.push(setBrightness(id, p));
  }
  return Promise.all(jobs);
}

// The DOM was changed by hand (a drag, an optimistic power tap): the next paint must not skip as "unchanged".
function forgetPaint() {
  const m = root && root.querySelector('.cp-main');
  if (m) m.__cpHtml = '';
}

function lightPowerBtn(btn, on) {
  if (!btn) return;
  forgetPaint();
  btn.classList.toggle('on', !!on);
  btn.classList.toggle('off', !on);
  btn.setAttribute('aria-pressed', String(!!on));
  const card = btn.closest('.cp-room');
  if (card) card.classList.toggle('on', !!on);
}

function paintLights() {
  if (!root || tab !== 'lights') return;
  const ents = withOverlays();
  const rooms = sortRooms(roomList(), ents);
  if (selected && !rooms.some((r) => r.key === selected)) selected = '';
  const sel = rooms.find((r) => r.key === selected) || null;
  root.classList.toggle('detail', !!sel);
  const main = root.querySelector('.cp-main');
  if (!main) return;

  const bgRoom = sel || rooms.find((r) => roomPhotoUrl(r));
  const bgPhoto = bgRoom ? roomPhotoUrl(bgRoom) : '';
  root.style.setProperty('--cp-photo', bgPhoto ? `url('${bgPhoto}')` : 'none');
  root.classList.toggle('has-bg', !!bgPhoto);

  const grid = rooms.map((r) => {
    const c = counts(r, ents);
    const on = c.on > 0;
    const photo = roomPhotoUrl(r);
    const bg = photo ? ` style="background-image:url('${esc(photo)}')"` : '';
    const np = npFor(r, ents);
    const mini = np ? tileStrip(r, np) : '';
    // v2.9.192: the small status line under the name; only what is true (lights on or off), nothing for a room with no lights.
    const sl = statusLightIds(r, ents);
    const slOn = sl.filter((id) => isOn(id, ents)).length;
    // v2.9.194: only when a light is on ("All off" and its power icon are gone).
    const st = !np && slOn ? `${ICO.bulb}<span>${slOn} ${slOn === 1 ? 'light' : 'lights'} on</span>` : '';
    return `<div class="cp-room${on ? ' on' : ''}${r.key === selected ? ' sel' : ''}${np ? ' np' : ''}" data-room="${esc(r.key)}" role="button" tabindex="0">
      <span class="cp-room-img"${bg}></span>
      <span class="cp-room-cap"><span class="cp-room-name">${esc(r.name)}</span>${st ? `<span class="cp-room-st lit">${st}</span>` : ''}</span>${mini}
    </div>`;
  }).join('');

  let detailInner = '';
  if (sel) {
    const photo = roomPhotoUrl(sel);
    const items = ((sel.config && sel.config.items) || []).map((it) => itemRow(it, sel, ents)).join('');
    let rows = mainRow(sel, ents) + items;
    if (!rows) rows = '<div class="cp-empty-rows">Nothing in this room yet</div>';
    const strip = npStrip(sel, ents);
    detailInner = `<div class="cp-dhero${strip ? ' has-np' : ''}" ${photo ? `style="background-image:url('${esc(photo)}')"` : ''}>
        ${floorBadge(sel, ents)}<div class="cp-dfoot"><b>${esc(sel.name)}</b></div>${strip}
      </div>
      <div class="cp-rows">
        ${rows}
      </div>`;
  }
  const detail = `<aside class="cp-detail" data-detail>${detailInner}</aside>`;
  const html = `<div class="cp-col">
    <div class="cp-grid">${grid}</div>
  </div>${detail}`;

  // v2.9.146: every Home Assistant event (any of ~1,150 entities, several a second) lands here. Re-setting the same
  // markup tore down the scrolling room grid and put it back at the top, so Foyer (the 7th room, below the 2x3 fold)
  // could never be scrolled to: it snapped back up within a second. Unchanged markup is now left alone, and a real
  // change keeps the grid's and the detail rows' scroll positions.
  if (main.__cpHtml === html && main.__cpFirst && main.firstElementChild === main.__cpFirst) return false;
  const oldGrid = main.querySelector('.cp-grid');
  const oldRows = main.querySelector('.cp-rows');
  const keep = {
    grid: oldGrid ? oldGrid.scrollTop : 0,
    rows: oldRows ? oldRows.scrollTop : 0,
    detail: root.dataset.cpSel || '',
  };
  main.innerHTML = html;
  main.__cpHtml = html;
  main.__cpFirst = main.firstElementChild;
  root.dataset.cpSel = selected || '';
  const grid2 = main.querySelector('.cp-grid');
  if (grid2) {
    grid2.scrollTop = keep.grid;
    // Opening (or switching) a room shrinks the cards into the compact column: keep the picked card in view.
    if (keep.detail !== (selected || '')) {
      const card = selected && grid2.querySelector(`.cp-room[data-room="${CSS.escape(selected)}"]`);
      if (card) {
        const g = grid2.getBoundingClientRect(); const c = card.getBoundingClientRect();
        if (c.top < g.top) grid2.scrollTop -= g.top - c.top;
        else if (c.bottom > g.bottom) grid2.scrollTop += c.bottom - g.bottom;
      }
    }
  }
  const rows2 = main.querySelector('.cp-rows');
  if (rows2 && keep.detail === (selected || '')) rows2.scrollTop = keep.rows;
  setupMarquees(main);
  return true;
}

// v2.9.175: the Now Playing strip along the foot of the open room's photo: art, title, a second line (TV: device and app; music: artist) and
// play/pause. Nothing is drawn when nothing plays. A tap on the strip opens that room's TV page with the remote (video) or Music (music); the
// button only plays or pauses. A player paused from the strip stays on screen for 90 s so it can be resumed.
let movieMod = null;
let npHold = null;
function npFor(room, ents) {
  return nowPlayingFor({
    ids: roomMediaIds(room.key, room.config && room.config.media), entities: ents, roomKey: room.key, roomName: room.name || '',
    movie: movieMod && typeof movieMod.movieNow === 'function' ? movieMod.movieNow() : null,
    episodes: movieMod && typeof movieMod.episodesNow === 'function' ? movieMod.episodesNow() : null,
    hold: npHold && npHold.room === room.key ? npHold : null,
  });
}
// v2.9.178: a video (movie or show) and a song at once share one strip; each side opens its own page. With one item the whole strip opens it.
const npAttrs = (room, np) => `data-np-room="${esc(room.key)}" data-np-kind="${np.kind}" data-np-id="${esc(np.id)}"`;
const npPic = (np, cls) => (np.art ? `<img class="${cls}" src="${esc(np.art)}" alt="" decoding="async">` : `<span class="${cls} ph">${np.kind === 'video' ? ICO.tvs : ICO.music}</span>`);
function npStrip(room, ents) {
  const np = npFor(room, ents);
  if (!np) return '';
  const meta = (n) => `<div class="meta"><b>${esc(n.title)}</b>${n.sub ? `<span>${esc(n.sub)}</span>` : ''}</div>`;
  if (np.also) {
    const m = np.also;
    return `<div class="np-strip duo" data-np-duo>
      <span class="np-c" ${npAttrs(room, np)} role="button" tabindex="0" aria-label="${esc(np.title)}">${npPic(np, 'np-art')}${meta(np)}</span>
      <i class="np-vr" aria-hidden="true"></i>
      <span class="np-c mu" ${npAttrs(room, m)} role="button" tabindex="0" aria-label="${esc(m.title)}">${npPic(m, 'np-art sm')}${meta(m)}</span>
    </div>`;
  }
  return `<div class="np-strip" ${npAttrs(room, np)} role="button" tabindex="0" aria-label="${esc(np.title)}">
      ${npPic(np, 'np-art')}
      ${meta(np)}
    </div>`;
}
// v2.9.195: marquee only when the title overflows its box. The text is repeated once with a gap so the loop is seamless; the
// scroll distance is one copy plus the gap. Reduced motion: no marquee, the title ends in an ellipsis.
const REDUCED_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
function setupMarquees(scope) {
  if (!scope) return;
  const reduced = !!(REDUCED_MOTION && REDUCED_MOTION.matches);
  for (const box of scope.querySelectorAll('.tile-strip.pl .pl-title')) {
    const run = box.querySelector('.pl-run');
    if (!run) continue;
    box.classList.remove('scroll');
    const gap = run.querySelector('.pl-gap');
    if (gap) { const copy = gap.nextSibling; if (copy) copy.remove(); gap.remove(); }
    if (reduced) continue;
    const over = run.scrollWidth - box.clientWidth;
    if (over <= 2) continue;
    const w = run.scrollWidth;
    const g = document.createElement('span'); g.className = 'pl-gap'; g.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span'); copy.textContent = run.textContent; copy.setAttribute('aria-hidden', 'true');
    run.append(g, copy);
    const shift = w + g.getBoundingClientRect().width;
    run.style.setProperty('--pl-shift', `${Math.round(shift)}px`);
    run.style.setProperty('--pl-dur', `${Math.max(8, Math.round(shift / 28) + 3)}s`);
    box.classList.add('scroll');
  }
}

// v2.9.195: the Home tile's playing line, one line under the room name: [app logo] App · Title, and small equalizer bars at the right
// while it plays. The title scrolls (marquee) only when it overflows. No "Playing · device" line.
const EQ_BARS = '<span class="pl-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
function playLineParts(np) {
  const app = String(np.appLabel || np.app || '').trim();
  const title = String(np.title || '').trim();
  const showApp = !!app && app.toLowerCase() !== title.toLowerCase();
  return { app: showApp ? app : '', title };
}
function homePlayLine(room, np) {
  const { app, title } = playLineParts(np);
  const song = np.also ? `<span class="ts-note" ${npAttrs(room, np.also)} aria-label="${esc(np.also.title)}">${ICO.music}<em>${esc(np.also.title)}</em></span>` : '';
  const eq = np.state === 'playing' ? EQ_BARS : '';
  return `<span class="tile-strip pl${np.also ? ' duo' : ''}${np.state === 'playing' ? '' : ' paused'}" data-tile-np="${np.kind}" ${npAttrs(room, np)}>`
    + `${logoHtml(np.appKey)}<span class="pl-text">${app ? `<span class="pl-app">${esc(app)}</span><span class="pl-sep">\u00b7</span>` : ''}`
    + `<span class="pl-title"><span class="pl-run">${esc(title)}</span></span></span>${song}${eq}</span>`;
}
function tileStrip(room, np) {
  if (open && tab === 'lights' && !selected && !sheetOpen()) return homePlayLine(room, np);
  if (np.also) {
    const m = np.also;
    return `<span class="tile-strip duo" data-tile-np="${np.kind}" ${npAttrs(room, np)}>${npPic(np, 'ts-art')}<span class="meta both"><span class="row1"><b>${esc(np.title)}</b><span class="ts-note" ${npAttrs(room, m)} aria-label="${esc(m.title)}">${ICO.music}<em>${esc(m.title)}</em></span></span>${np.line ? `<span>${ICO.media}${esc(np.line)}</span>` : ''}</span></span>`;
  }
  return `<span class="tile-strip" data-tile-np="${np.kind}" ${npAttrs(room, np)}>${npPic(np, 'ts-art')}<span class="meta"><b>${esc(np.title)}</b>${np.line ? `<span>${ICO.media}${esc(np.line)}</span>` : ''}</span></span>`;
}
async function openNowPlaying(el) {
  const key = el.getAttribute('data-np-room');
  const id = el.getAttribute('data-np-id');
  try {
    if (el.getAttribute('data-np-kind') === 'video') {
      const tvs = await import('./tvs.js');
      const j = await tvs.fetchTvs(3000);
      const card = j && j.rooms.find((x) => x.room === key);
      if (card) {
        const remote = await import('./tvremote.js');
        remote.openRemote(key, card.name || '', { state: card.state, title: card.title, sub: card.sub, app: card.app, ab: card.ab, art: card.art, pos: card.pos, dur: card.dur });
      } else tvs.openTvs();
      return;
    }
    if (AUDIO_ROOMS.some((r) => r.entity === id)) {
      const m = await load('nowplaying');
      m.initNowPlaying();
      m.showNowPlaying();
    } else await load('audio').then((m) => m.openAudio());
  } catch (err) { console.error(err); }
}

// v2.9.171: Main, the room's lights together (the slider and power that used to sit on the photo). Hidden when Main has no lights.
function mainRow(room, ents) {
  const ids = membersOf(room, ents);
  if (!ids.length) return '';
  const c = counts(room, ents);
  const lit = c.on > 0;
  const dim = dimmableIds(room, ents).length > 0;
  const bri = roomBrightness(room, ents);
  const label = (room.whole && room.whole.label) || 'Main';
  const status = !lit ? 'Off' : dim && bri > 0 ? `${bri}%` : 'On';
  const toggle = `<button type="button" class="cp-tog${lit ? ' on' : ''}" data-room-pwr="${esc(room.key)}" aria-label="Toggle ${esc(label)}" aria-pressed="${lit}"><i></i></button>`;
  const ctrl = dim
    ? sliderCtrl(`<div class="cp-slider" data-room-bri="${esc(room.key)}" style="--pct:${lit ? bri : 0}"><i class="cp-track"><i class="cp-fill"></i></i><i class="cp-thumb"></i></div>`, status, toggle)
    : toggle;
  return `<div class="cp-row cp-main-row${lit ? ' on' : ''}" data-main="${esc(room.key)}">
        <span class="cp-row-meta"><b><em class="cp-row-name">${esc(label)}</em></b>${dim ? '' : `<span>${status}</span>`}</span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>`;
}

// v2.9.172: every slider row is the same grid: name column, then slider with its read-out (50%, Off) centered directly beneath it, then the
// toggle in a fixed column, so all sliders have one width and line up from row to row.
const sliderCtrl = (slider, status, toggle) => `<div class="cp-row-dim"><div class="cp-sl-col">${slider}<span class="cp-val">${status}</span></div>${toggle}</div>`;

const haName = (id, ents) => { const v = ents[id]; return (v && (v.full || v.name || v.fname)) || String(id.split('.')[1] || id).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()); };

// v2.9.172: the room's floor temperature, big and thin in the middle of the photo with the floor's name small beneath. Nothing when the
// room has no floor or the reading is unavailable.
function floorBadge(room, ents) {
  const ft = floorTemp(room.config && room.config.floor, ents);
  return ft ? `<div class="cp-dtemp" data-floor-temp role="img" aria-label="${esc(ft.label)} ${esc(ft.text)} degrees"><span class="t">${esc(ft.text)}<i class="deg">°</i></span></div>` : '';
}

function itemLabel(it, room, ents) {
  if (it.name) return it.name;
  const kind = rowKind(it.id);
  if (kind === 'light') return prettyLightLabel(it.id, ents, room);
  if (kind === 'fan') return fanLabel(prettyLightLabel(it.id, ents, room), '');
  return stripRoom(haName(it.id, ents), room.name, room.area);
}

const actBtn = (id, svc, ico, label, { on = false, disabled = false, cls = '' } = {}) => `<button type="button" class="cp-act${on ? ' on' : ''}${cls ? ` ${cls}` : ''}" data-act="${esc(id)}" data-svc="${esc(svc)}" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}>${ico}</button>`;

function plainRow(id, label, status, ctrl, { lit = false, ico = '', cls = '' } = {}) {
  const name = `<b>${esc(label)}</b>`;
  return `<div class="cp-row${cls ? ` ${cls}` : ''}${lit ? ' on' : ''}" data-id="${esc(id)}" data-kind="${esc(rowKind(id))}">
        <span class="cp-row-meta">${name}<span>${esc(status)}</span></span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>`;
}

function lightRow(id, label, ents) {
  const v = ents[id];
  const st = v && v.domain === 'light' ? lightState(v) : { on: isOn(id, ents), dim: false, color: false, pct: 0 };
  const lit = !!st.on;
  const kind = pickerKind(v);
  const dim = !!v && v.domain === 'light' && (kind === 'bri' || kind === 'full' || st.dim);
  const color = !!v && saturatedColor(v);
  const status = !v ? 'Unavailable' : !lit ? 'Off' : dim ? `${Math.max(1, st.pct || 0)}%` : 'On';
  const toggle = `<button type="button" class="cp-tog${lit ? ' on' : ''}" data-tog="${esc(id)}" aria-label="Toggle ${esc(label)}"${v ? '' : ' disabled'}><i></i></button>`;
  const ctrl = dim
    ? sliderCtrl(`<div class="cp-slider" data-slider="${esc(id)}" data-color="${color ? '1' : ''}" style="--pct:${lit ? st.pct : 0}"><i class="cp-track"><i class="cp-fill${color ? ' rgb' : ''}"></i></i><i class="cp-thumb"></i></div>`, status, toggle)
    : toggle;
  return `<div class="cp-row${lit ? ' on' : ''}" data-id="${esc(id)}">
        <span class="cp-row-meta"><b>${esc(label)}</b>${dim ? '' : `<span>${status}</span>`}</span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>`;
}

// A robot vacuum: its status (Docked, Cleaning, Returning, Error) with the battery, one Start / Pause button and Return to dock.
function vacuumRow(id, label, ents) {
  const vw = vacuumView(id, ents[id], ents);
  const primary = vw.primary
    ? actBtn(id, `vacuum.${VACUUM_SERVICES[vw.primary]}`, vw.primary === 'pause' ? ICO.pause : ICO.play, vw.primary === 'pause' ? 'Pause' : 'Start', { on: vw.cleaning, disabled: !vw.canPrimary, cls: 'pri' })
    : '';
  const dock = actBtn(id, `vacuum.${VACUUM_SERVICES.dock}`, ICO.dock, 'Return to dock', { disabled: !vw.canDock });
  return plainRow(id, label, vw.status, `<div class="cp-acts">${primary}${dock}</div>`, { lit: vw.cleaning, cls: `cp-vac-row${vw.error ? ' err' : ''}${vw.cleaning ? ' busy' : ''}` });
}

// Any entity Settings put in the room: a sensible control for its kind, a plain value for the rest.
function itemRow(it, room, ents) {
  const id = it.id;
  const v = ents[id];
  const label = itemLabel(it, room, ents);
  switch (rowKind(id)) {
    case 'light': return lightRow(id, label, ents);
    case 'fan': return fanRow({ id, label }, v);
    case 'vacuum': return vacuumRow(id, label, ents);
    case 'switch': {
      const lit = !!v && v.state === 'on';
      return plainRow(id, label, !v ? 'Unavailable' : lit ? 'On' : 'Off', `<button type="button" class="cp-tog${lit ? ' on' : ''}" data-tog="${esc(id)}" aria-label="Toggle ${esc(label)}"${v ? '' : ' disabled'}><i></i></button>`, { lit });
    }
    case 'cover': {
      const live = !!v && v.state !== 'unavailable';
      return plainRow(id, label, coverText(v), `<div class="cp-acts">${actBtn(id, 'cover.open_cover', ICO.up, 'Open', { disabled: !live })}${actBtn(id, 'cover.close_cover', ICO.down, 'Close', { disabled: !live })}</div>`, { lit: !!v && v.state === 'open' });
    }
    case 'media': {
      const st = v ? v.state : '';
      const ctrl = st === 'playing' || st === 'paused' ? `<div class="cp-acts">${actBtn(id, 'media_player.media_play_pause', st === 'playing' ? ICO.pause : ICO.play, st === 'playing' ? 'Pause' : 'Play', { on: st === 'playing', cls: 'pri' })}</div>` : '';
      return plainRow(id, label, mediaText(v), ctrl, { lit: st === 'playing' });
    }
    case 'climate': return plainRow(id, label, v && v.state !== 'off' ? 'On' : 'Off', `<span class="cp-row-val">${esc(climateRowText(v))}</span>`);
    case 'run': {
      const svc = `${id.split('.')[0]}.${/^(button|input_button)\./.test(id) ? 'press' : 'turn_on'}`;
      return plainRow(id, label, '', `<button type="button" class="cp-run" data-act="${esc(id)}" data-svc="${esc(svc)}"${v ? '' : ' disabled'}>Run</button>`);
    }
    default: return plainRow(id, label, '', `<span class="cp-row-val">${esc(valueText(v))}</span>`, { cls: 'cp-val-row' });
  }
}

// A fan row in the room card: fan icon, name, On/Off or speed %, the same on/off pill as a light and, when the fan
// has speeds, the same drag slider (fan.set_percentage, snapped to the fan's own speed steps).
function fanRow(e, v) {
  const st = v ? fanState(v) : { on: false, speed: false, pct: 0, step: 1 };
  const lit = !!st.on;
  const pct = lit ? Math.max(1, st.pct || 0) : 0;
  const status = !v ? 'Unavailable' : !lit ? 'Off' : st.speed ? `${pct}%` : 'On';
  const toggle = `<button type="button" class="cp-tog${lit ? ' on' : ''}" data-tog="${esc(e.id)}" aria-label="Toggle ${esc(e.label)}"${v ? '' : ' disabled'}><i></i></button>`;
  const ctrl = st.speed
    ? sliderCtrl(`<div class="cp-slider cp-fan-slider" data-fan-slider="${esc(e.id)}" data-step="${esc(String(st.step || 1))}" style="--pct:${pct}"><i class="cp-track"><i class="cp-fill"></i></i><i class="cp-thumb"></i></div>`, status, toggle)
    : toggle;
  return `<div class="cp-row cp-fan-row${lit ? ' on' : ''}" data-id="${esc(e.id)}" data-kind="fan">
        <span class="cp-row-meta"><b><em class="cp-row-name">${esc(e.label)}</em></b>${st.speed ? '' : `<span>${status}</span>`}</span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>`;
}

// Snap a dragged fan percentage to the fan's own speed steps (e.g. 8.33% on a 12-speed fan); never 0 from a drag.
export function fanStepPct(p, step) {
  const s = Number(step) > 0 ? Number(step) : 1;
  const n = Math.max(1, Math.round(clamp(p, 0, 100) / s));
  return clamp(Math.round(n * s), 1, 100);
}

// Media hub cards carry their own warm photo (public/img/media/<key>.jpg) like the Lights room cards.
export const MEDIA_CARDS = [
  { key: 'music', label: 'Music', img: '/img/media/music.jpg' },
  { key: 'movies', label: 'Movies', img: '/img/media/movies.jpg' },
  { key: 'shows', label: 'TV Shows', img: '/img/media/shows.jpg' },
  { key: 'livetv', label: 'Live TV', img: '/img/media/livetv.jpg' },
  { key: 'sports', label: 'Sports', img: '/img/media/sports.jpg' },
];

// More hub cards use the same photo-card treatment as Media (public/img/more/<key>.jpg).
export const MORE_CARDS = [
  { key: 'tvs', label: 'TVs', img: '/img/more/tvs.jpg' },
  { key: 'printer', label: '3D Printer', img: '/img/more/printer.jpg' },
  { key: 'rooms', label: 'Rooms', img: '/img/more/rooms.jpg' },
  { key: 'xmas', label: 'Christmas Lights', img: '/img/more/christmas.jpg' },
  { key: 'weather', label: 'Weather', img: '/img/more/weather.jpg' },
  { key: 'settings', label: 'Settings', img: '' },
];

function hubCard(c) {
  if (c.key === 'settings') return `<button type="button" class="cp-mcard cp-mcard-settings" data-hub="settings" aria-label="Settings"><span class="cp-mcard-img"></span><span class="cp-mcard-lbl"><i class="cp-mcard-ico">${ICO.gear}</i><b>${esc(c.label)}</b></span></button>`;
  return `<button type="button" class="cp-mcard cp-mcard-${esc(c.key)}" data-hub="${esc(c.key)}" aria-label="${esc(c.label)}">
      <span class="cp-mcard-img" style="background-image:url('${esc(c.img)}')"></span>
      <span class="cp-mcard-lbl"><b>${esc(c.label)}</b></span>
    </button>`;
}

function paintHub(kind) {
  if (!root) return;
  root.classList.remove('detail');
  const main = root.querySelector('.cp-main');
  if (kind === 'media') {
    // No "Media" heading: five big photo cards fill the pane the way the Lights room cards do.
    // v2.9.188: Favorites and the curated genre pills sit under the cards (the same row Video Home used to show).
    main.innerHTML = `<div class="cp-col cp-media-col">
    <div class="cp-mhub">${MEDIA_CARDS.map(hubCard).join('')}</div>
    <div class="cp-genres" data-hub-genres></div>
  </div>`;
    import('./video.js').then((m) => m.mountMediaPills(main.querySelector('[data-hub-genres]'))).catch((err) => console.error(err));
    return;
  }
  // No "More" heading: a balanced grid of large artwork cards (2 + 2 + a wide Weather banner), text only, matching Media.
  main.innerHTML = `<div class="cp-col cp-more-col">
    <div class="cp-mhub cp-morehub">${MORE_CARDS.map(hubCard).join('')}</div>
  </div>`;
}

// The warm, blurred room photo behind the glass sidebar stays up on EVERY tab (Climate, Media, Movies,
// TV, Music, Live TV, Security, More), not just Lights, so the sidebar always has something to frost.
const AMBIENT_FALLBACK = '/img/wallpaper-blur.jpg';
function keepAmbient() {
  if (!root) return;
  const cur = root.style.getPropertyValue('--cp-photo');
  if (!cur || cur === 'none') {
    let photo = '';
    try {
      const rooms = sortRooms(roomList(), withOverlays());
      const r = rooms.find((x) => roomPhotoUrl(x));
      photo = r ? roomPhotoUrl(r) : '';
    } catch { photo = ''; }
    root.style.setProperty('--cp-photo', `url('${photo || AMBIENT_FALLBACK}')`);
  }
  root.classList.add('has-bg');
}

function setTab(next) {
  closeLeavePad();
  tab = next;
  selected = tab === 'lights' ? selected : '';
  (sideEl || root).querySelectorAll('.cp-nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  closeXmasPanel();
  syncSide();
  if (tab === 'lights') paintLights();
  else {
    // v2.9.145: the ambient room photo stays behind the glass sidebar on every tab. Removing it here is
    // what left the sidebar reading as a flat black bar on Media, Movies and TV.
    keepAmbient();
    if (tab === 'media' || tab === 'more') paintHub(tab);
    else if (tab === 'climate') openExisting(() => import('./nest.js').then((m) => m.openThermostats()));
    else if (tab === 'security') openExisting(() => import('./cameras.js').then((m) => m.openCameras()));
  }
}

function openExisting(fn) {
  root.classList.remove('detail');
  root.querySelector('.cp-main').innerHTML = `<div class="cp-col"></div>`;
  Promise.resolve(fn()).catch((err) => console.error(err));
}

async function openHubCard(key) {
  try {
    if (key === 'music') await load('audio').then((m) => m.openAudio());
    else if (key === 'movies') await load('media').then((m) => m.openMedia());
    else if (key === 'shows') await load('media').then((m) => m.openMedia({ shows: true }));
    else if (key === 'livetv') await import('./livetv.js').then((m) => m.openLiveTv());
    else if (key === 'sports') await import('./sports.js').then((m) => m.openSports()); // v2.9.187: Game Day (ported under /gd/), not the Ravens schedule
    else if (key === 'tvs') await import('./tvs.js').then((m) => m.openTvs());
    else if (key === 'printer') await import('./printer.js').then((m) => m.openPrinter());
    else if (key === 'rooms') await import('./sidebar.js').then((m) => m.openRooms());
    else if (key === 'xmas') await openXmasPanel();
    else if (key === 'weather') await import('./weather-screen.js').then((m) => m.openWeather());
    else if (key === 'settings') location.assign('/settings');
  } catch (err) { console.error(err); }
}

async function openXmasPanel() {
  if (!root) return;
  if (sheetOpen()) closeAllSheets(true);
  root.classList.remove('detail');
  const main = root.querySelector('.cp-main');
  main.innerHTML = `<div class="cp-col cp-xmas-col">
    <button type="button" class="cp-subback" data-back-more>More</button>
    <div class="cp-xmas-wrap"><div class="cp-xmas-host xv" id="cpXmas"></div></div>
  </div>`;
  const host = main.querySelector('#cpXmas');
  const xmas = await import('./xmas.js');
  xmas.openXmas(host);
}

function closeXmasPanel() {
  import('./xmas.js').then((m) => m.closeXmasPanel && m.closeXmasPanel()).catch(() => {});
}

let dragLock = false;
let dragHoldTimer = null;
const DRAG_HOLD_MS = 1200;
const BRIGHTNESS_THROTTLE_MS = 250;

function paintBlocked() {
  return dragLock || !!(root && root.querySelector('.cp-slider[data-dragging="1"]'));
}

function holdPaint(ms = DRAG_HOLD_MS) {
  dragLock = true;
  clearTimeout(dragHoldTimer);
  dragHoldTimer = setTimeout(() => { dragLock = false; }, ms);
}

function sliderPctFromEvent(el, e, zeroOk) {
  const r = el.getBoundingClientRect();
  const x = (e.clientX != null ? e.clientX : (e.touches && e.touches[0] && e.touches[0].clientX) || 0);
  const min = zeroOk ? 0 : 1;
  return Math.round(clamp(((x - r.left) / Math.max(1, r.width)) * 100, min, 100));
}

function paintSliderEl(el, p, zeroOk) {
  const min = zeroOk ? 0 : 1;
  const pct = Math.round(clamp(p, min, 100));
  el.style.setProperty('--pct', String(pct));
  const fill = el.querySelector('.cp-fill');
  if (fill) fill.style.width = '';
  const roomRead = el.closest('.cp-room-bri') && el.closest('.cp-room-bri').querySelector('.cp-room-bri-pct');
  if (roomRead) roomRead.textContent = `${pct}%`;
  const rowRead = el.closest('.cp-row') && el.closest('.cp-row').querySelector('.cp-val, .cp-row-meta span');
  if (rowRead) rowRead.textContent = pct <= 0 ? 'Off' : `${Math.max(1, pct)}%`;
  return pct;
}

function bindDimSlider(el, { zeroOk, commit }) {
  let lastSent = -1;
  let lastPct = Number(el.style.getPropertyValue('--pct')) || 0;
  let throttleT = null;
  const flush = (final) => {
    if (throttleT) { clearTimeout(throttleT); throttleT = null; }
    if (final || lastSent !== lastPct) {
      lastSent = lastPct;
      commit(lastPct);
    }
  };
  const apply = (e, isFinal) => {
    lastPct = paintSliderEl(el, sliderPctFromEvent(el, e, zeroOk), zeroOk);
    if (isFinal) flush(true);
    else if (!throttleT) {
      throttleT = setTimeout(() => { throttleT = null; flush(false); }, BRIGHTNESS_THROTTLE_MS);
    }
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    // Touch: a vertical swipe starting on a slider must scroll the list, not drag the
    // slider, so we wait for a little movement and let direction decide (CSS touch-action:
    // pan-y backs this up by letting the browser's own vertical pan win when we stay out
    // of its way). Mouse/pen have no such ambiguity and engage immediately, as before.
    const isTouch = e.pointerType === 'touch';
    const startX = e.clientX, startY = e.clientY;
    let engaged = false;
    const engage = () => {
      if (engaged) return;
      engaged = true;
      try { el.setPointerCapture(e.pointerId); } catch { /* capture optional */ }
      el.dataset.dragging = '1';
      el.classList.add('drag');
      dragLock = true;
      clearTimeout(dragHoldTimer);
    };
    if (!isTouch) { e.preventDefault(); engage(); apply(e, false); }
    const move = (ev) => {
      if (!engaged) {
        const dx = Math.abs(ev.clientX - startX);
        const dy = Math.abs(ev.clientY - startY);
        if (dx < 8 && dy < 8) return;
        if (dy > dx) { cleanup(); return; }
        engage();
      }
      ev.preventDefault();
      apply(ev, false);
    };
    const up = (ev) => {
      cleanup();
      if (!engaged) return;
      apply(ev, true);
      el.dataset.dragging = '';
      el.classList.remove('drag');
      forgetPaint();
      holdPaint(DRAG_HOLD_MS);
    };
    function cleanup() {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    }
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

function bindLights() {
  if (!root) return;
  // paintLights now leaves unchanged markup in place, so the same slider can be seen here more than once.
  const fresh = (el) => { if (el.__cpBound) return false; el.__cpBound = true; return true; };
  root.querySelectorAll('[data-fan-slider]').forEach((el) => {
    if (!fresh(el)) return;
    bindDimSlider(el, {
      zeroOk: false,
      commit: (p) => setFanPercentage(el.dataset.fanSlider, fanStepPct(p, el.dataset.step)),
    });
  });
  root.querySelectorAll('[data-slider]').forEach((el) => {
    if (!fresh(el)) return;
    bindDimSlider(el, {
      zeroOk: false,
      commit: (p) => setBrightness(el.dataset.slider, p),
    });
  });
  root.querySelectorAll('[data-room-bri]').forEach((el) => {
    if (!fresh(el)) return;
    bindDimSlider(el, {
      zeroOk: true,
      commit: (p) => {
        const ents = withOverlays();
        const room = roomList().find((r) => r.key === el.dataset.roomBri);
        if (room) setRoomBrightness(room, p, ents);
      },
    });
  });
}

function onRootClick(e) {
  const rp = e.target.closest('[data-room-pwr]');
  if (rp) {
    e.preventDefault();
    e.stopPropagation();
    const key = rp.getAttribute('data-room-pwr');
    const ents = withOverlays();
    const room = roomList().find((r) => r.key === key);
    if (room) {
      const wantOn = counts(room, ents).on === 0;
      root.querySelectorAll(`[data-room-pwr="${key}"]`).forEach((btn) => lightPowerBtn(btn, wantOn));
      const job = setRoom(room, wantOn, ents);
      if (job && job.then) job.then((results) => {
        const ok = !results || results.every((v) => v !== false);
        if (!ok) {
          root.querySelectorAll(`[data-room-pwr="${key}"]`).forEach((btn) => lightPowerBtn(btn, !wantOn));
          if (!paintBlocked()) { paintLights(); bindLights(); }
        }
      });
    }
    return;
  }
  const act = e.target.closest('[data-act]');
  if (act) {
    e.preventDefault();
    if (act.disabled) return;
    const id = act.getAttribute('data-act');
    const [domain, service] = String(act.getAttribute('data-svc') || '').split('.');
    if (!id || !domain || !service || id.split('.')[0] !== domain) return;
    const vacKey = domain === 'vacuum' ? Object.keys(VACUUM_SERVICES).find((k) => VACUUM_SERVICES[k] === service) : '';
    const optimistic = vacKey ? { state: VACUUM_OPTIMISTIC[vacKey] } : {};
    act.classList.add('pressed');
    setTimeout(() => act.classList.remove('pressed'), 260);
    const npEl = act.closest('.np-strip');
    if (npEl) npHold = { room: npEl.getAttribute('data-np-room'), id, until: Date.now() + 90000 };
    call(id, domain, service, {}, optimistic);
    return;
  }
  const card = e.target.closest('[data-room]');
  if (card && !e.target.closest('[data-room-pwr]')) {
    const key = card.getAttribute('data-room');
    selected = selected === key ? '' : key;
    paintLights();
    bindLights();
    return;
  }
  const close = e.target.closest('[data-detail-close]');
  if (close) {
    selected = '';
    root.classList.remove('detail');
    paintLights();
    bindLights();
    return;
  }
  const tog = e.target.closest('[data-tog]');
  if (tog) {
    const v = withOverlays()[tog.getAttribute('data-tog')];
    if (v) toggle(v);
    return;
  }
  const well = e.target.closest('.cp-row.on [data-slider], .cp-row .cp-row-meta');
  const row = e.target.closest('.cp-row');
  if (row && well && row.querySelector('.cp-fill.rgb') && e.target.closest('.cp-row-meta')) {
    const id = row.getAttribute('data-id');
    const sw = COLOR_SWATCHES && COLOR_SWATCHES[0];
    if (id && sw && sw.hs) setColor(id, sw.hs);
    return;
  }
  const hub = e.target.closest('[data-hub]');
  if (hub) { openHubCard(hub.dataset.hub); return; }
  const emptyRooms = e.target.closest('.cp-col') && !e.target.closest('.cp-room');
  if (emptyRooms && selected) {
    selected = '';
    paintLights();
    bindLights();
  }
}

// v2.9.174: Leaving. The button opens a 4-digit keypad; only the server-checked code runs the list.
let leaveBusy = false;
let leaveBuf = '';

function leavePad() { return padEl; }
function leaveBtn() { return sideEl && sideEl.querySelector('[data-leaving]'); }

function paintLeaveDots() {
  const pad = leavePad();
  if (!pad) return;
  pad.querySelectorAll('[data-leave-dots] i').forEach((el, i) => el.classList.toggle('on', i < leaveBuf.length));
}

function closeLeavePad() {
  const pad = leavePad();
  if (!pad || pad.hidden) return;
  pad.hidden = true;
  pad.querySelector('.cp-pad-card')?.classList.remove('nope');
  leaveBuf = '';
  paintLeaveDots();
}

function openLeavePad() {
  const pad = leavePad();
  if (!pad) return;
  leaveBuf = '';
  pad.hidden = false;
  pad.querySelector('.cp-pad-card')?.classList.remove('nope');
  paintLeaveDots();
}

function shakeLeavePad() {
  const card = leavePad() && leavePad().querySelector('.cp-pad-card');
  if (!card) return;
  card.classList.remove('nope');
  void card.offsetWidth;
  card.classList.add('nope');
  leaveBuf = '';
  paintLeaveDots();
  setTimeout(() => card.classList.remove('nope'), 450);
}

async function submitLeaveCode(code) {
  if (leaveBusy) return;
  leaveBusy = true;
  const btn = leaveBtn();
  const swap = (cls, ico, ms) => {
    if (!btn) return;
    btn.classList.add(cls); btn.innerHTML = ico;
    setTimeout(() => { btn.classList.remove(cls); btn.innerHTML = ICO.leave; }, ms);
  };
  try {
    const res = await fetch('/api/leaving', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) { location.replace('/pin.html'); return; }
    const j = await res.json().catch(() => null);
    if (res.ok && j && j.ok && !j.empty) { closeLeavePad(); swap('done', ICO.leaveDone, 2200); }
    else { shakeLeavePad(); }
  } catch { shakeLeavePad(); }
  finally { leaveBusy = false; }
}

function onLeaveKey(key) {
  if (leaveBusy) return;
  if (key === 'del') { leaveBuf = leaveBuf.slice(0, -1); paintLeaveDots(); return; }
  if (!/^[0-9]$/.test(key) || leaveBuf.length >= 4) return;
  leaveBuf += key;
  paintLeaveDots();
  if (leaveBuf.length === 4) {
    const code = leaveBuf;
    leaveBuf = '';
    submitLeaveCode(code);
  }
}

export function isControlPanelOpen() { return open; }

export function closeControlPanel() {
  if (!open) return;
  closeLeavePad();
  open = false;
  document.documentElement.classList.remove('cp-open');
  if (sheetOpen()) closeAllSheets(true);
  closeXmasPanel();
  if (stopSub) { stopSub(); stopSub = null; }
}

// True when the panel is already showing the plain Lights screen (nothing selected, no sheet, no
// sub-panel), so an idle "go home" has nothing to put back.
export function controlPanelAtRest() {
  return open && tab === 'lights' && !selected && !sheetOpen() && !(root && root.querySelector('.cp-xmas-col'));
}

// Back to the main screen: Lights, nothing selected, every sheet closed. Used on boot, idle, wake,
// and whenever the app returns from a room.
export function showLightsMain() {
  if (!root) return;
  closeXmasPanel();
  openControlPanel('lights');
}

export function openControlPanel(startTab = 'lights') {
  if (!root) return;
  if (sheetOpen()) closeAllSheets(true);
  open = true;
  document.documentElement.classList.add('cp-open');
  tab = startTab || 'lights';
  selected = '';
  setTab(tab);
  if (tab === 'lights') bindLights();
  if (stopSub) stopSub();
  stopSub = subscribe((type) => {
    if (!open || tab !== 'lights') return;
    if (type === 'snapshot' || type === 'entity' || type === 'settings') {
      if (paintBlocked()) return;
      paintLights();
      bindLights();
    }
  });
}

export function initControlPanel() {
  if (root) return;
  root = document.createElement('div');
  root.className = 'cp-root';
  root.id = 'cpRoot';
  root.innerHTML = `
    <div class="cp-bg" data-cp-bg></div>
    <div class="cp-main"></div>
`;
  document.body.appendChild(root);
  // v2.9.176: the sidebar and the Leaving keypad are their own layers on the page, above every screen (the screens run full-viewport
  // beneath the glass); each screen's backdrop is what the glass frosts, so it is always the backdrop right beside it.
  sideEl = document.createElement('aside');
  sideEl.className = 'cp-side';
  sideEl.id = 'cpSide';
  sideEl.innerHTML = `
      <button type="button" class="cp-side-clock" data-tab="lights" id="cpClock" aria-label="Time"><span class="cp-ck-row"><span class="cp-ck-t" id="cpClockT"></span><span class="cp-ck-ap" id="cpClockAp"></span></span><span class="cp-ck-d" id="cpClockD"></span></button>
      <div class="sd-box" id="cpWxBox" aria-hidden="true">
        <button type="button" class="sd-card sd-out" id="cpWx" data-open-weather tabindex="-1" aria-label="Outside, open Weather"></button>
        <button type="button" class="sd-card sd-floor" data-tab="climate" data-floor="upstairs" tabindex="-1" aria-label="Upstairs, open Climate"></button>
        <button type="button" class="sd-card sd-floor" data-tab="climate" data-floor="main" tabindex="-1" aria-label="Main Floor, open Climate"></button>
        <i class="sd-rule" aria-hidden="true"></i>
      </div>
      <nav class="cp-nav">${NAV.map((n) => `<button type="button" data-tab="${n.key}">${ICO[n.icon]}<span>${esc(n.label)}</span></button>`).join('')}</nav>
      <button type="button" class="cp-leave" data-leaving aria-label="Leaving">${ICO.leave}</button>
`;
  document.body.appendChild(sideEl);
  padEl = document.createElement('div');
  padEl.className = 'cp-pad';
  padEl.id = 'cpPad';
  padEl.setAttribute('data-leave-pad', '');
  padEl.hidden = true;
  padEl.innerHTML = `
      <div class="cp-pad-scrim" data-leave-pad-close></div>
      <div class="cp-pad-card" role="dialog" aria-label="Leaving">
        <div class="cp-pad-dots" data-leave-dots><i></i><i></i><i></i><i></i></div>
        <div class="cp-pad-keys">${[1,2,3,4,5,6,7,8,9,'blank',0,'del'].map((k) => k === 'blank' ? '<button type="button" tabindex="-1" data-leave-blank></button>' : k === 'del' ? '<button type="button" data-leave-key="del" aria-label="Delete"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.4 6H20v12H9.4L4 12z"/><path d="m16.2 9.5-5 5"/><path d="m11.2 9.5 5 5"/></svg></button>' : `<button type="button" data-leave-key="${k}">${k}</button>`).join('')}</div>
      </div>`;
  document.body.appendChild(padEl);
  load('moviepl').then((m) => {
    movieMod = m;
    m.onMovieNow(() => { if (open && tab === 'lights' && !paintBlocked()) { paintLights(); bindLights(); } });
  }).catch(() => {});
  document.addEventListener('keydown', (e) => {
    const strip = document.activeElement && document.activeElement.hasAttribute && document.activeElement.hasAttribute('data-np-kind') ? document.activeElement : null;
    if (strip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openNowPlaying(strip); return; }
    const pad = leavePad();
    if (!pad || pad.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeLeavePad(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); onLeaveKey('del'); return; }
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); onLeaveKey(e.key); }
  });
  const onShellClick = (e) => {
    // The idle Home background now opens this same panel on any tap (see sidebar.js's
    // onHomeTap), via a document-level listener. Nothing inside the panel should bubble
    // up to that or it re-opens itself the instant you close it.
    e.stopPropagation();
    if (e.target.closest('[data-leave-pad-close]')) { closeLeavePad(); return; }
    const npTap = e.target.closest('[data-np-kind]');
    if (npTap && !e.target.closest('[data-act]')) { openNowPlaying(npTap); return; }
    const lk = e.target.closest('[data-leave-key]');
    if (lk) { onLeaveKey(lk.dataset.leaveKey); return; }
    const lv = e.target.closest('[data-leaving]');
    if (lv) {
      const pad = leavePad();
      if (pad && !pad.hidden) closeLeavePad();
      else openLeavePad();
      return;
    }
    if (e.target.closest('[data-leave-pad]')) return;
    const backMore = e.target.closest('[data-back-more]');
    if (backMore) {
      if (sheetOpen()) closeAllSheets(true);
      closeXmasPanel();
      setTab('more');
      return;
    }
    if (e.target.closest('[data-open-weather]')) {
      if (sheetOpen()) closeAllSheets(true);
      openHubCard('weather');
      return;
    }
    const nav = e.target.closest('[data-tab]');
    if (nav) {
      if (sheetOpen()) closeAllSheets(true);
      setTab(nav.dataset.tab);
      if (tab === 'lights') bindLights();
      return;
    }
    onRootClick(e);
  };
  root.addEventListener('click', onShellClick);
  sideEl.addEventListener('click', onShellClick);
  padEl.addEventListener('click', onShellClick);
  window.__shPanel = { open: openControlPanel, close: closeControlPanel, isOpen: isControlPanelOpen, home: showLightsMain };
  startClock();
  loadRoomImages();
  setInterval(loadRoomImages, 5 * 60000);
  loadAppLogos();
  setInterval(loadAppLogos, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadRoomImages(); });
  // The panel is the main screen: boot straight into Lights (unless ?room= asked for a room's wall plate).
  if (homeView() === 'home') openControlPanel('lights');
}

// v2.9.192: the photos picked in Settings. A change repaints the Rooms grid; nothing is drawn differently when there are none.
async function loadAppLogos() {
  try {
    const res = await fetch('/api/app-logos', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    if (j && j.ok && setAppLogos(j.logos) && root && tab === 'lights') { forgetPaint(); paintLights(); }
  } catch { /* offline: keep what is shown */ }
}

async function loadRoomImages() {
  try {
    const res = await fetch('/api/room-images', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    if (j && j.ok && setRoomImages(j.images) && root && tab === 'lights') { forgetPaint(); paintLights(); }
  } catch { /* offline: keep what is shown */ }
}

// Leaving a room (or any other path that lands on the old Home view) returns to the Lights main screen.
document.addEventListener('sh:room', () => {
  if (root && !open && homeView() === 'home') openControlPanel('lights');
});

const WX_HOUSE = '<svg class="cp-wx-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 10.8 12 4.2l8 6.6V20H4z"/><path d="M10 20v-6h4v6"/></svg>';

function weatherEntity() {
  const prefer = (store.settings && store.settings.weather && store.settings.weather.entity) || WEATHER;
  return store.entities[prefer] || store.entities[WEATHER] || Object.values(store.entities).find((e) => e && e.domain === 'weather') || null;
}

function isNightNow() {
  const sun = store.entities['sun.sun'];
  if (sun) return sun.state === 'below_horizon';
  return isNightAt(new Date());
}

function outdoorWx() {
  const w = weatherEntity();
  if (!w || w.state === 'unavailable' || w.state === 'unknown') return null;
  const raw = w.attrs && w.attrs.temperature;
  const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(n)) return null;
  const temp = `${Math.round(n)}°`;
  const cond = w.state || '';
  return { temp, cond, icon: weatherLineSvg(cond, isNightNow()), label: [temp, WEATHER_LABEL[cond] || ''].filter(Boolean).join(' ') };
}

function indoorWx() {
  const cfg = CLIMATE_PILLS[0];
  const id = cfg && findClimate(store.entities, cfg, []);
  const v = id && store.entities[id];
  if (!v || v.state === 'unavailable' || v.state === 'unknown') return null;
  const temp = climateText(v);
  if (!temp) return null;
  return { temp, label: `${cfg.name} ${temp}` };
}

// v2.9.176: the sidebar's weather and thermostat cards (Outside, Upstairs, Main Floor) are drawn only on the Rooms grid (the home page), in a box
// that always keeps its height, so the navigation below never moves between screens.
const HOUSE = (hi) => `<svg class="sd-hs" viewBox="0 0 40 36" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${hi === 'up'
  ? '<path class="hi" d="M5 17 20 5l15 12M9 15v4h22v-4"/><path d="M9 19v11h22V19"/><path d="M9 24.5h22"/>'
  : '<path d="M5 17 20 5l15 12"/><path d="M9 14v16h22V14"/><path class="hi" d="M9 22.5v7.5h22v-7.5z"/>'}</svg>`;
const ARROW = (dir) => `<svg class="sd-ar" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${dir === 'up' ? 'M6 10V2M2.5 5.5 6 2l3.5 3.5' : 'M6 2v8M2.5 6.5 6 10l3.5-3.5'}"/></svg>`;
let sideForecast = null;
let sideForecastAt = 0;
let sideForecastBusy = false;
function loadSideForecast() {
  if (sideForecastBusy || Date.now() - sideForecastAt < 15 * 60000) return;
  sideForecastBusy = true;
  fetch('/api/weather', { credentials: 'same-origin', cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && typeof j === 'object') { sideForecast = j; sideForecastAt = Date.now(); paintSideWx(); } })
    .catch(() => {}).then(() => { sideForecastBusy = false; });
}
let hiLoMod = null;
function outsideRange() {
  if (!sideForecast) return null;
  if (!hiLoMod) { import('./weather-screen.js').then((m) => { hiLoMod = m; paintSideWx(); }).catch(() => {}); return null; }
  try { const m = hiLoMod.snapshot(sideForecast); return m && m.range ? m.range : null; } catch { return null; }
}

let wxHtml = '';
let floorHtml = '';
function paintSideWx() {
  const el = document.getElementById('cpWx');
  const box = document.getElementById('cpWxBox');
  if (!el || !box) return;
  const out = outdoorWx();
  const w = weatherEntity();
  const rng = out ? outsideRange() : null;
  const html = out
    ? `<span class="sd-art">${weatherArt(out.cond, isNightNow())}</span><i class="sd-vr" aria-hidden="true"></i><span class="sd-ot"><span class="sd-lb">Outside</span><b data-wx-out>${out.temp}</b></span>${rng ? `<span class="sd-hl"><span class="hi"><i>H</i>${rng.hi}°</span><span class="lo"><i>L</i>${rng.lo}°</span></span>` : ''}`
    : '';
  // The card keeps its own sky layers (they crossfade when the weather or the sun changes); only the text and art are rewritten.
  if (wxHtml !== html) {
    wxHtml = html;
    [...el.children].forEach((c) => { if (!c.classList.contains('sd-sky')) c.remove(); });
    el.insertAdjacentHTML('beforeend', html);
  }
  let sk = el.querySelector(':scope > .sd-sky');
  if (!sk) { sk = document.createElement('span'); sk.className = 'sd-sky'; sk.setAttribute('aria-hidden', 'true'); el.insertBefore(sk, el.firstChild); }
  if (out) applySky(sk, skyKey(out.cond, isNightNow()), { small: true, fade: 1200 });
  el.classList.toggle('none', !out);
  el.setAttribute('aria-label', out ? `Outside ${out.temp}${w && WEATHER_LABEL[w.state] ? `, ${WEATHER_LABEL[w.state]}` : ''}. Open Weather` : 'Outside');
  let fh = '';
  box.querySelectorAll('.sd-floor').forEach((c) => {
    const key = c.dataset.floor;
    const ft = floorTemp(key, store.entities);
    const h = `${HOUSE(key === 'upstairs' ? 'up' : 'main')}<i class="sd-vr" aria-hidden="true"></i><span class="sd-lb">${key === 'upstairs' ? 'Upstairs' : 'Main Floor'}</span><b data-floor-t>${ft ? `${ft.text}°` : ''}</b>`;
    fh += h;
    if (c.dataset.h !== h) { c.dataset.h = h; c.innerHTML = h; }
    c.classList.toggle('none', !ft);
    c.setAttribute('aria-label', `${key === 'upstairs' ? 'Upstairs' : 'Main Floor'}${ft ? ` ${ft.text} degrees` : ''}. Open Climate`);
  });
  floorHtml = fh;
}

// The cards are on the home page only: the Rooms grid with no room open and nothing opened over it.
function syncSide() {
  if (!sideEl || !root) return;
  const home = open && tab === 'lights' && !root.classList.contains('detail') && !sheetOpen();
  if (sideEl.classList.contains('home') !== home) {
    sideEl.classList.toggle('home', home);
    document.documentElement.classList.toggle('cp-home', home);
    const box = document.getElementById('cpWxBox');
    if (box) { box.setAttribute('aria-hidden', String(!home)); box.querySelectorAll('button').forEach((b) => { b.tabIndex = home ? 0 : -1; }); }
  }
  if (home) loadSideForecast();
  paintClock();
}

// Sidebar clock, e.g. "11:32" with a smaller "AM", local time, no leading zero. Wakes once a minute on the
// minute, and repaints at once when the page becomes visible again.
let clockTimer = 0;
export function clockParts(now = new Date()) {
  const h = now.getHours();
  return { t: `${h % 12 || 12}:${String(now.getMinutes()).padStart(2, '0')}`, ap: h < 12 ? 'AM' : 'PM' };
}
export function dateLine(now = new Date(), long = false) {
  return now.toLocaleDateString('en-US', long ? { weekday: 'long', month: 'long', day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' });
}
function paintClock() {
  const t = document.getElementById('cpClockT');
  const ap = document.getElementById('cpClockAp');
  if (!t || !ap) return;
  const c = clockParts();
  if (t.textContent !== c.t) t.textContent = c.t;
  if (ap.textContent !== c.ap) ap.textContent = c.ap;
  const d = document.getElementById('cpClockD');
  // v2.9.192: the Home rail has room for the full date ("Tuesday, December 8"); the narrow rail keeps the short one.
  const ds = dateLine(new Date(), !!(sideEl && sideEl.classList.contains('home')));
  if (d && d.textContent !== ds) d.textContent = ds;
  const b = document.getElementById('cpClock');
  if (b) b.setAttribute('aria-label', `${c.t} ${c.ap}, ${ds}`);
}
function tickClock() {
  clearTimeout(clockTimer);
  paintClock();
  clockTimer = setTimeout(tickClock, 60000 - (Date.now() % 60000) + 25);
}
function startClock() {
  tickClock();
  paintSideWx();
  syncSide();
  const mo = new MutationObserver(syncSide);
  mo.observe(root, { attributes: true, attributeFilter: ['class'] });
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  subscribe((type, id) => {
    if (type === 'snapshot' || type === 'settings') paintSideWx();
    else if (type === 'entity' && (!id || id.startsWith('weather.') || id.startsWith('climate.') || id === 'sun.sun')) paintSideWx();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tickClock(); });
}
