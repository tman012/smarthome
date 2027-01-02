// Flagship Control Panel: now THE main screen. It boots open on Rooms and any "go home"
// (idle, wake, leaving a room) returns here. Sidebar: live clock, weather + Main Floor temp, Rooms, Climate, Media,
// Security, More, and Settings. There is no Home screen, house icon, or Home nav item.
import { withOverlays, subscribe, call, store } from './store.js';
import { awayIds, isUp } from './xmas-model.js';
import { roomList, homeView } from './home.js';
import { prettyLightLabel } from './lightshub.js';
import { toggle } from './actions.js';
import { esc, clamp } from './util.js';
import { WEATHER, CLIMATE_PILLS, AUDIO_ROOMS } from './layout.js';
import { nowPlayingFor, roomMediaIds } from './room-media.js';
import { WEATHER_LABEL, weatherLineSvg, weatherArt, isNightAt } from './wx.js';
import { findClimate, climateText } from './summary.js';
import { lightState, setBrightness, COLOR_SWATCHES, setColor, saturatedColor, fanState, setFanPercentage } from './controls.js';
import { pickerKind } from './alllights-model.js';
import { roomPhotoUrl, setRoomImages, customPhotoUrl } from './room-photos.js';
import { logoHtml, setAppLogos } from './app-logos.js';
import { closeAllSheets, sheetOpen } from './sheet.js';
import { load } from './lazy.js';
import { stripRoom } from './rooms.js';
import { rowKind, vacuumView, VACUUM_SERVICES, VACUUM_OPTIMISTIC, valueText, climateText as climateRowText, mediaText, coverText, roomTemp } from './room-rows.js';

const ICO = {
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21h6M10 17h4"/><path d="M8.2 14.2A6.2 6.2 0 1 1 15.8 14.2C14.7 15.4 14 16.6 14 17H10c0-.4-.7-1.6-1.8-2.8z"/></svg>',
  bulbFill: '<svg viewBox="0 0 24 24" aria-hidden="true" overflow="visible"><defs><linearGradient id="cpbGlass" x1="50%" y1="4%" x2="50%" y2="100%"><stop offset="0%" stop-color="#FFF4D6" stop-opacity=".16"/><stop offset="28%" stop-color="#E8B86A" stop-opacity=".38"/><stop offset="50%" stop-color="#F6D78B" stop-opacity=".92"/><stop offset="70%" stop-color="#FFF8E8" stop-opacity="1"/><stop offset="100%" stop-color="#F0C25E" stop-opacity="1"/></linearGradient><radialGradient id="cpbSheen" cx="32%" cy="26%" r="48%"><stop offset="0%" stop-color="#FFFDF8" stop-opacity=".5"/><stop offset="60%" stop-color="#FFF4D6" stop-opacity="0"/></radialGradient></defs><path fill="url(#cpbGlass)" stroke="#FFF4D6" stroke-width="1.35" stroke-linejoin="round" d="M12 2.85c-3.5 0-6.25 2.78-6.25 6.25 0 2.2 1.08 4.08 2.74 5.22.5.34.86.84 1 1.42h5.02c.14-.58.5-1.08 1-1.42 1.66-1.14 2.74-3.02 2.74-5.22 0-3.47-2.75-6.25-6.25-6.25z"/><path fill="url(#cpbSheen)" d="M8.7 5.05c-1.2 1.2-1.75 2.7-1.55 4.35.15-1.8 1.25-3.3 3.05-4.15.18-.1.28-.35.12-.5C10 4.6 9.3 4.75 8.7 5.05z"/><g fill="none" stroke="#FFF4D6" stroke-width="1.28" stroke-linecap="round"><path d="M9.05 16.85h5.9"/><path d="M8.9 18.15h6.2"/><path d="M9.25 19.45h5.5"/></g><path fill="#FFF4D6" d="M10.85 20.15c.18.9.55 1.35 1.15 1.35s.97-.45 1.15-1.35z"/></svg>',
  bulbOff: '<svg viewBox="0 0 24 24" fill="none" stroke="rgba(220,228,240,0.7)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21h6M10 17h4"/><path d="M8.2 14.2A6.2 6.2 0 1 1 15.8 14.2C14.7 15.4 14 16.6 14 17H10c0-.4-.7-1.6-1.8-2.8z"/></svg>',
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v9"/><path d="M7.2 5.6a7.4 7.4 0 1 0 9.6 0"/></svg>',
  climate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 3v11.5"/><path d="M12 8h2.2M12 11h2.2"/><circle cx="12" cy="17.5" r="3.4"/></svg>',
  weather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8.6" cy="8.2" r="3"/><path d="M8.6 2.6v1.4M3 8.2h1.4M4.6 4.2l1 1M12.6 4.2l-1 1"/><path d="M7.6 19.4h9.2a3.5 3.5 0 0 0 .3-7 4.6 4.6 0 0 0-8.8-1.1 3.6 3.6 0 0 0-.7 8.1z"/></svg>',
  media: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 8.8v6.4l5.4-3.2z" fill="currentColor" stroke="none"/></svg>',
  security: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 6.2v5.6c0 4.3 3 7.3 7 8.7 4-1.4 7-4.4 7-8.7V6.2L12 3z"/><path d="M9 12.1 11 14l4-4.2"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h10a1 1 0 0 1 1 1v16l-6-3.8-6 3.8v-16a1 1 0 0 1 1-1z"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>',
  activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v11m-4.5-4.5L12 14.5l4.5-4.5"/><path d="M4 15.5v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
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
  therm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 9v7.2"/></svg>',
  table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 21V12"/><path d="M7 12h10l-1.4-5.2A3.4 3.4 0 0 0 8.4 6.8L7 12z"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7"/></svg>',
};

const NAV = [
  { key: 'lights', label: 'Rooms', icon: 'bulb' },
  { key: 'calendar', label: 'Calendar', icon: 'calendar' }, // v2.9.259: Calendar replaces Climate here (Climate opens from the temperature)
  { key: 'weather', label: 'Weather', icon: 'weather', weather: true },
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
// v2.9.231: rooms whose Main row is opened out to show each light (cleared when the room closes)
const lightsOpen = new Set();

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
  const away = awayIds(ents, (store.settings || {}).christmas || {});
  const ok = (id) => isLightId(id) && !isFanId(id) && !away.has(id) && isUsablePaddle(id, ents) && !/christmas|xmas|holiday|holliday/i.test(id);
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
  if (homeWaitUntil) { // the Home screen's room, once it exists
    if (homeRoomPref && rooms.some((r) => r.key === homeRoomPref)) { selected = homeRoomPref; homeWaitUntil = 0; }
    else if (Date.now() > homeWaitUntil) homeWaitUntil = 0;
  }
  if (selected && !rooms.some((r) => r.key === selected)) selected = '';
  const sel = rooms.find((r) => r.key === selected) || null;
  root.classList.toggle('detail', !!sel);
  const main = root.querySelector('.cp-main');
  if (!main) return;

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
    // v2.9.265: the room's temperature in the card's top right corner (its own sensor, else its floor's)
    const rt = roomTemp(r.config, ents, r.name);
    const tmp = rt ? `<span class="cp-room-t" aria-label="${esc(rt.text)} degrees">${esc(rt.text)}°</span>` : '';
    const st = !np && slOn ? `${ICO.bulb}<span>${slOn} ${slOn === 1 ? 'light' : 'lights'} on</span>` : '';
    return `<div class="cp-room${on ? ' on' : ''}${r.key === selected ? ' sel' : ''}${np ? ' np' : ''}" data-room="${esc(r.key)}" role="button" tabindex="0">
      <span class="cp-room-img"${bg}></span>${tmp}
      <span class="cp-room-cap"><span class="cp-room-name">${esc(r.name)}</span>${st ? `<span class="cp-room-st lit">${st}</span>` : ''}</span>${mini}
    </div>`;
  }).join('');

  let detailInner = '';
  if (sel) {
    const photo = roomPhotoUrl(sel);
    // v2.9.233: with a lights-off photo (Settings > Room Photos) and lights placed on it, the open room is drawn dark and each light that is on
    // brings back its own patch of the lit photo; no markers, the lamp itself is the button.
    const offPhoto = customPhotoUrl(`${sel.key}__off`);
    const lit = !!offPhoto && !!((sel.config && sel.config.spots) || []).some((sp) => ents[sp.id]);
    const items = ((sel.config && sel.config.items) || []).map((it) => itemRow(it, sel, ents)).join('');
    let rows = mainRow(sel, ents) + items;
    if (!rows) rows = '<div class="cp-empty-rows">Nothing in this room yet</div>';
    // v2.9.241: with the TV placed in the photo, what plays is shown on the TV (title on its screen); the card only where there is no TV
    const strip = tvShows(sel, ents, photo) ? '' : npCard(sel, ents);
    const heroPic = lit ? offPhoto : photo;
    // v2.9.241: the photo's layers are kept between repaints while this key is the same (only the lights changed), so a light switching
    // fades smoothly instead of the pictures being rebuilt (they flashed while they were decoded again)
    const hk = JSON.stringify([sel.key, heroPic, photo, lit, ((sel.config && sel.config.spots) || []).filter((sp) => ents[sp.id]), (sel.config && sel.config.screen) || null, (sel.config && sel.config.cap) || null, ((sel.config && sel.config.assets) || []).map((a) => [a.id, a.x, a.y, a.w, a.h, a.v, a.show, a.entity, a.hasOn, a.hasOff, !!ents[a.entity], a.rot, a.turn, a.follow])]);
    // v2.9.237: the open room fills the screen beside the sidebar: the photo (its lamps are buttons) behind everything, a top bar with
    // Back, the room's name and its temperature, a Now Playing card top right, and a row of glass cards along the bottom.
    detailInner = `<div class="cp-dhero${strip ? ' has-line' : ''}${lit ? ' lit-photo' : ''}" data-hk="${esc(hk)}" ${heroPic ? `style="background-image:url('${esc(heroPic)}')"` : ''}>
        ${spotsHtml(sel, ents, photo, lit)}
      </div>
      <!-- v2.9.259: no back arrow on a room: the sidebar's Rooms button goes back to every room -->
      ${floorBadge(sel, ents)}
      <button type="button" class="cp-voice" id="cpVoice" data-voice-btn aria-label="Voice Assistant" hidden>${ICO.mic}</button>
      ${strip}
      <div class="cp-dcards"><div class="cp-rows">
        ${rows}
      </div></div>
      <button type="button" class="cp-dshow" data-cards-show aria-label="${esc(sel.name)}: show or hide the controls"><span>${esc(sel.name)}</span></button>`;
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
  const oldHero = main.querySelector('.cp-dhero[data-hk]');
  const keep = {
    grid: oldGrid ? oldGrid.scrollTop : 0,
    rows: oldRows ? oldRows.scrollTop : 0,
    detail: root.dataset.cpSel || '',
  };
  main.innerHTML = html;
  const newHero = main.querySelector('.cp-dhero[data-hk]');
  if (oldHero && newHero && oldHero.dataset.hk === newHero.dataset.hk) { mergeHero(oldHero, newHero); newHero.replaceWith(oldHero); }
  main.__cpHtml = html;
  main.__cpFirst = main.firstElementChild;
  if (keep.detail !== (selected || '')) { closeLpop(); clearTimeout(cardsT); if (selected) root.classList.add('cards-off'); else root.classList.remove('cards-off'); }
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
  placeSpots();
  refreshAvr();
  revealAssets(main.querySelector('[data-spots][data-art-wait="1"]'));
  warmRoomArt(rooms);
  if (typeof window.__shAssistSync === 'function') window.__shAssistSync();
  return true;
}

// v2.9.232: lights placed on the room's photo (Settings > Room Photos > Place lights). Each is a tap target that turns its light on and off,
// glowing while the light is on. Positions are fractions of the picture; the photo is drawn with background-size: cover (centered), so the
// target's place on screen is worked out from the picture's own size once it is known.
const photoSize = new Map(); // url -> { w, h } | 'loading'
const SPOT_R = 0.1; // a light's glow and tap area, as a fraction of the picture's width, unless set in Settings
// v2.9.235: how strong a light's glow is: its brightness (a light that only switches is full). 1% still shows; the curve follows the eye.
function glowLevel(id, ents) {
  const v = ents[id];
  if (!v || v.state !== 'on') return 0;
  const st = v.domain === 'light' ? lightState(v) : null;
  const pct = st && st.pct > 0 ? st.pct : 100;
  return glowOf(pct);
}
const glowOf = (pct) => +(0.15 + 0.85 * Math.sqrt(Math.min(100, Math.max(1, pct)) / 100)).toFixed(3);
// While a slider is dragged (the panel does not repaint then), the glows it moves follow it.
function liveGlow(el, pct) {
  const box = root && root.querySelector('[data-spots].ghost');
  if (!box) return;
  let ids = [];
  if (el.dataset.slider) ids = [el.dataset.slider];
  else if (el.dataset.roomBri) { const room = roomList().find((r) => r.key === el.dataset.roomBri); if (room) ids = dimmableIds(room, withOverlays()); }
  for (const id of ids) {
    for (const g of box.querySelectorAll(`.cp-glow[data-glow="${CSS.escape(id)}"]`)) { // v2.9.239: every place the light is
      g.style.setProperty('--gl', String(glowOf(pct)));
      g.dataset.on = '1'; g.classList.add('on');
    }
  }
  paintAmb(box);
}
const ROOM_FILL = 0.45;
const ambWas = new Map(); // room -> the room light as last drawn, so a new paint starts from it
// v2.9.240: the room light: 1 - the product of (1 - fill x level) over the lights that are on (each light counted once, however many
// places it has); masked so a light that is off keeps its dark patch.
function paintAmb(box) {
  const amb = box && box.querySelector('[data-amb]');
  if (!amb) return;
  const seen = new Set(); let dark = 1; const holes = [];
  for (const g of box.querySelectorAll('.cp-glow')) {
    const gx = g.style.getPropertyValue('--gx'); const gy = g.style.getPropertyValue('--gy'); const gr = parseFloat(g.style.getPropertyValue('--gr')) || 0;
    if (g.dataset.on === '1') {
      if (seen.has(g.dataset.glow)) continue;
      seen.add(g.dataset.glow);
      dark *= 1 - Math.min(1, Math.max(0, Number(g.dataset.f))) * (parseFloat(g.style.getPropertyValue('--gl')) || 1);
    }
    // v2.9.245: no cut-outs around lights that are off (they drew dark orbs): the room light is the lights-off photo brightened, which has
    // no lamp glowing in it, so a lamp that is off simply stays off
  }
  amb.style.setProperty('--amb', (1 - dark).toFixed(3));
  const m = holes.length ? holes.join(', ') : 'none';
  ambWas.set(box.dataset.ambRoom, { amb: (1 - dark).toFixed(3), mask: m });
  amb.style.webkitMaskImage = m; amb.style.maskImage = m;
  amb.style.webkitMaskComposite = 'source-in'; amb.style.maskComposite = 'intersect';
}
const glowWas = new Map(); // light id -> on, as last drawn (so a fresh paint can fade from the old state to the new)
function spotsHtml(room, ents, photo, lit = false) {
  const placed = ((room.config && room.config.spots) || []).filter((sp) => ents[sp.id]);
  const spots = placed.filter((sp) => LAMP_RE.test(sp.id));
  // v2.9.244: devices placed on the photo (the vacuum, a fan, a blind): a small status chip that is also the device's main button
  const devs = placed.filter((sp) => !LAMP_RE.test(sp.id)).map((sp) => devChip(sp, ents, room)).join('');
  const scr = tvScreenHtml(room, ents);
  const arts = assetsHtml(room, ents);
  if (!photo || (!spots.length && !scr && !devs && !arts)) return '';
  // v2.9.240: the room light. Each light that is on also brings the whole lit photo up by its share (Settings: Room light, 45% unless set),
  // so ceiling lights light the room, not just a halo. v2.9.245: that room light is the lights-off photo brightened (no lamp glows in it),
  // so lights that are off just stay off, and the TV keeps its dark screen (.cp-tvoff) unless something plays on it.
  const scrPts = room.config && room.config.screen;
  const aw = ambWas.get(room.key) || { amb: 0, mask: 'none' };
  const amb = lit ? `<span class="cp-amb off-fill" data-amb style="background-image:url('${esc(customPhotoUrl(`${room.key}__off`) || photo)}');--amb:${aw.amb};-webkit-mask-image:${esc(aw.mask)};mask-image:${esc(aw.mask)};-webkit-mask-composite:source-in;mask-composite:intersect"></span>` : '';
  const tvoff = lit && Array.isArray(scrPts) && scrPts.length === 4 ? `<span class="cp-tvoff" data-tvoff="${scrPts.map((p) => p.join(' ')).join(',')}" style="background-image:url('${esc(customPhotoUrl(`${room.key}__off`))}')"></span>` : '';
  const glows = lit ? spots.map((sp) => `<span class="cp-glow${glowWas.get(sp.id) ? ' on' : ''}" data-glow="${esc(sp.id)}" data-on="${isOn(sp.id, ents) ? 1 : 0}" data-f="${sp.f != null ? sp.f : ROOM_FILL}" data-sx="${sp.x}" data-sy="${sp.y}" data-sr="${sp.r || SPOT_R}" style="background-image:url('${esc(photo)}');--gl:${glowLevel(sp.id, ents) || 1}"></span>`).join('') : '';
  const artWait = arts && !artShown.has(room.key);
  return `<div class="cp-spots${lit ? ' ghost' : ''}${artWait ? '' : ' art-in'}" data-spots data-amb-room="${esc(room.key)}" data-art-wait="${artWait ? 1 : 0}" data-photo="${esc(photo)}">${amb}${glows}${tvoff}${arts}${spots.map((sp) => {
    const on = isOn(sp.id, ents);
    const label = prettyLightLabel(sp.id, ents, room);
    return `<button type="button" class="cp-spot${on ? ' on' : ''}" data-tog="${esc(sp.id)}" data-sx="${sp.x}" data-sy="${sp.y}" data-sr="${sp.r || SPOT_R}" aria-label="${esc(label)}, ${on ? 'on' : 'off'}" aria-pressed="${on}"><i></i><em>${esc(label)}</em></button>`;
  }).join('')}${devs}${scr}</div>`;
}
const LAMP_RE = /^(light|switch)\./;
// v2.9.245: room assets (Settings > Room Photos): a picture over the photo (a Christmas tree) in its on or off version, following its entity;
// a tap toggles the entity. Hidden ones (out of season) are left out.
const ON_STATES = new Set(['on', 'open', 'playing', 'cleaning', 'unlocked', 'home', 'heat', 'cool', 'heat_cool', 'auto']);
// the angle and the turn (both set in Settings), about the picture's middle
const assetTf = (a) => (a.rot || a.turn ? `transform:perspective(900px) rotateY(${Number(a.turn) || 0}deg) rotate(${Number(a.rot) || 0}deg)` : '');
// v2.9.246: an asset's picture at the size it is shown (the server makes it once from the upload; see lib/room-assets.js sizeFor)
const ASSET_SIZES = [256, 384, 512, 768];
const assetSize = (frac) => { const want = Math.max(0.05, Math.min(1, Number(frac) || 0.25)) * 1500; return ASSET_SIZES.find((x) => x >= want) || 768; };
const assetSrc = (a, side) => `/api/room-assets/${encodeURIComponent(a.id)}-${side}?v=${encodeURIComponent(a.v || '0')}&w=${assetSize(a.w)}`;
// Every room's pictures are fetched and decoded ahead, when the tablet is idle, and kept (so opening a room shows them at once, together)
const artKept = new Map(); // url -> Image
let artSig = '';
function warmRoomArt(rooms) {
  const urls = [];
  for (const r of rooms) {
    const photo = roomPhotoUrl(r); if (photo) urls.push(photo);
    const off = customPhotoUrl(`${r.key}__off`); if (off) urls.push(off);
    for (const a of (r.config && r.config.assets) || []) {
      if (a.show === false || !(a.w > 0)) continue;
      if (a.hasOff) urls.push(assetSrc(a, 'off'));
      if (a.hasOn) urls.push(assetSrc(a, 'on'));
    }
  }
  const sig = urls.join('|');
  if (sig === artSig) return;
  artSig = sig;
  const want = new Set(urls);
  for (const u of [...artKept.keys()]) if (!want.has(u)) artKept.delete(u);
  const todo = urls.filter((u) => !artKept.has(u));
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
  const next = () => {
    const u = todo.shift(); if (!u) return;
    const im = new Image(); im.decoding = 'async'; artKept.set(u, im);
    const go = () => idle(next, { timeout: 1500 });
    im.onload = () => { (im.decode ? im.decode() : Promise.resolve()).catch(() => {}).then(go); };
    im.onerror = go;
    im.src = u;
  };
  // two at a time, after the first paint has settled
  setTimeout(() => { next(); next(); }, 600);
}
// The assets of the open room appear together, once their pictures are decoded (never one by one); a room whose pictures are already
// in memory shows them at once. At most 2.5 s is waited.
const artShown = new Set(); // room key
function revealAssets(box) {
  if (!box || box.dataset.artWait !== '1') return;
  const key = box.dataset.ambRoom || '';
  const imgs = [...box.querySelectorAll('.cp-asset > img')];
  const done = () => { box.dataset.artWait = '0'; box.classList.add('art-in'); artShown.add(key); };
  if (!imgs.length || imgs.every((i) => i.complete && i.naturalWidth)) { done(); return; }
  box.dataset.artWait = 'p';
  const t = setTimeout(done, 2500);
  Promise.all(imgs.map((i) => (i.complete && i.naturalWidth ? (i.decode ? i.decode().catch(() => {}) : null) : new Promise((ok) => { i.addEventListener('load', () => (i.decode ? i.decode().catch(() => {}).then(ok) : ok()), { once: true }); i.addEventListener('error', ok, { once: true }); })))).then(() => { clearTimeout(t); if (box.isConnected) done(); });
}
function assetsHtml(room, ents) {
  const all = (room.config && room.config.assets) || [];
  const list = all.filter((a) => a.show !== false && a.w > 0 && a.h > 0 && (a.hasOn || a.hasOff));
  return list.map((a0) => {
    // v2.9.245: an asset may turn on with another one (a person reaching for the tree): it takes that asset's device
    const lead = a0.follow ? all.find((x) => x.id === a0.follow && !x.follow) : null;
    const a = lead ? { ...a0, entity: lead.entity } : a0;
    const v = a.entity ? ents[a.entity] : null;
    const mp = /^media_player\./.test(a.entity || '');
    const on = !!v && (mp ? !['off', 'standby', 'unavailable', 'unknown'].includes(v.state) : ON_STATES.has(v.state));
    const src = (side) => assetSrc(a, side);
    const offSrc = src(a.hasOff ? 'off' : 'on'); const onSrc = src(a.hasOn ? 'on' : 'off');
    const pos = `data-sx="${a.x}" data-sy="${a.y}" data-sw="${a.w}" data-sh="${a.h}" style="${assetTf(a)}"`;
    const imgs = `<img class="off" src="${esc(offSrc)}" alt="" draggable="false" decoding="async"><img class="on" src="${esc(onSrc)}" alt="" draggable="false" decoding="async">`;
    const name = a.name || (a.entity ? itemLabel({ id: a.entity }, room, ents) : 'Asset');
    return a.entity && v
      ? `<button type="button" class="cp-asset${on ? ' on' : ''}" ${pos} data-asset="${esc(a.id)}" ${mp ? `data-avr="${esc(a.entity)}" data-avr-name="${esc(name)}"` : `data-tog="${esc(a.entity)}"`}${v.state === 'unavailable' ? ' disabled' : ''} aria-label="${esc(name)}, ${on ? 'on' : 'off'}${mp ? '. Open its controls' : ''}">${imgs}</button>`
      : `<span class="cp-asset${on ? ' on' : ''}" ${pos} data-asset="${esc(a.id)}" aria-hidden="true">${imgs}</span>`;
  }).join('');
}
// v2.9.244: a device may have an area drawn in Settings (the vacuum where it docks, say): the whole area is its button, the chip at its middle
function devChip(sp, ents, room) {
  let chip = devChipBtn(sp, ents, room);
  // v2.9.245: name and status hidden (Settings): with a box, the box alone is the button; without one, just the icon
  if (sp.t === false) chip = chip.replace('class="cp-dev', 'class="cp-dev bare').replace(/<span class="cp-dev-t">[\s\S]*?<\/span><\/button>$/, '</button>');
  if (!(sp.w > 0 && sp.h > 0)) return chip;
  if (sp.t === false) return chip.slice(0, chip.indexOf('>') + 1).replace(/class="cp-dev[^"]*"/, 'class="cp-devhit solo"').replace('<button ', `<button data-sw="${sp.w}" data-sh="${sp.h}" `) + '</button>';
  const open = chip.slice(0, chip.indexOf('>') + 1).replace(/class="cp-dev[^"]*"/, 'class="cp-devhit"').replace(/ aria-label="[^"]*"/, '')
    .replace('<button ', `<button tabindex="-1" aria-hidden="true" data-sw="${sp.w}" data-sh="${sp.h}" `);
  return `${open}</button>${chip}`;
}
function devChipBtn(sp, ents, room) {
  const id = sp.id; const v = ents[id]; const label = itemLabel({ id }, room, ents);
  const pos = `data-sx="${sp.x}" data-sy="${sp.y}"`;
  const dom = id.split('.')[0];
  if (dom === 'vacuum') {
    const vw = vacuumView(id, v, ents);
    const svc = vw.primary ? `vacuum.${VACUUM_SERVICES[vw.primary]}` : '';
    // text only: the status and the battery (no vacuum icon, no battery icon)
    const bat = vw.battery != null ? `<span class="cp-dev-bat${vw.battery <= 20 ? ' low' : ''}">${vw.battery}%</span>` : '';
    return `<button type="button" class="cp-dev vac${vw.cleaning ? ' on' : ''}${vw.error ? ' err' : ''}" ${pos} data-dev="${esc(id)}"${svc ? ` data-act="${esc(id)}" data-svc="${esc(svc)}"` : ''}${svc && vw.canPrimary ? '' : ' disabled'} aria-label="${esc(label)}: ${esc(vw.label)}${vw.battery != null ? `, battery ${vw.battery}%` : ''}. ${vw.primary === 'pause' ? 'Pause' : 'Start'}"><span class="cp-dev-t"><b>${esc(vw.label)}</b>${bat}</span></button>`;
  }
  if (dom === 'cover') {
    const open = !!v && v.state === 'open'; const live = !!v && v.state !== 'unavailable';
    return `<button type="button" class="cp-dev${open ? ' on' : ''}" ${pos} data-dev="${esc(id)}" data-act="${esc(id)}" data-svc="${open ? 'cover.close_cover' : 'cover.open_cover'}"${live ? '' : ' disabled'} aria-label="${esc(label)}: ${esc(coverText(v))}. ${open ? 'Close' : 'Open'}">${open ? ICO.down : ICO.up}<span class="cp-dev-t"><b>${esc(coverText(v))}</b></span></button>`;
  }
  const on = !!v && (v.state === 'on' || v.state === 'open' || v.state === 'unlocked'); const live = !!v && v.state !== 'unavailable';
  return `<button type="button" class="cp-dev${on ? ' on' : ''}" ${pos} data-dev="${esc(id)}" data-tog="${esc(id)}"${live ? '' : ' disabled'} aria-label="${esc(label)}: ${on ? 'on' : 'off'}">${dom === 'fan' ? ICO.fan : ICO.bulb}<span class="cp-dev-t"><b>${esc(label)}</b><em>${!live ? 'Unavailable' : on ? 'On' : 'Off'}</em></span></button>`;
}
// v2.9.238: what the room's TV is playing, drawn on the TV in the photo (its four corners placed in Settings > Room Photos > Place lights).
// The picture is a 16:9 box bent onto those corners (a perspective transform), so it follows the TV's angle. A tap opens the remote.
const TVSCR_W = 480; const TVSCR_H = 270;
function tvShows(room, ents, photo) {
  const pts = room.config && room.config.screen;
  if (!photo || !Array.isArray(pts) || pts.length !== 4) return false;
  const np = npFor(room, ents);
  return !!np && np.kind === 'video';
}
// The kept photo takes the new states: each glow's on and brightness (it fades on the next frame), the tap targets, the TV.
function mergeHero(o, n) {
  o.className = n.className;
  const og = o.querySelectorAll('.cp-glow'); const ng = n.querySelectorAll('.cp-glow');
  ng.forEach((g, i) => { const x = og[i]; if (!x) return; x.dataset.on = g.dataset.on; x.dataset.f = g.dataset.f; if (g.dataset.on === '1') x.style.setProperty('--gl', g.style.getPropertyValue('--gl')); });
  const ob = o.querySelectorAll('.cp-spot'); const nb = n.querySelectorAll('.cp-spot');
  nb.forEach((b, i) => { if (ob[i]) ob[i].replaceWith(b); });
  const oa = o.querySelectorAll('.cp-asset'); const na = n.querySelectorAll('.cp-asset');
  na.forEach((b, i) => { const x = oa[i]; if (!x) return; x.className = b.className; for (const k of ['aria-label', 'disabled']) { if (b.hasAttribute(k)) x.setAttribute(k, b.getAttribute(k)); else x.removeAttribute(k); } });
  const oh = o.querySelectorAll('.cp-devhit'); const nh = n.querySelectorAll('.cp-devhit');
  nh.forEach((b, i) => { if (oh[i]) { b.style.cssText = oh[i].style.cssText; oh[i].replaceWith(b); } });
  const od = o.querySelectorAll('.cp-dev'); const nd = n.querySelectorAll('.cp-dev');
  nd.forEach((b, i) => { if (od[i]) { if (od[i].outerHTML.replace(/ style="[^"]*"/, '').replace(' placed', '') !== b.outerHTML) { b.style.cssText = od[i].style.cssText; b.classList.add('placed'); od[i].replaceWith(b); } } });
  const box = o.querySelector('[data-spots]'); const nbox = n.querySelector('[data-spots]');
  const ot = o.querySelector('.cp-tvscr'); const nt = n.querySelector('.cp-tvscr');
  if (ot && nt && !!ot.querySelector('img') === !!nt.querySelector('img')) {
    // v2.9.242: the same screen, kept: a new picture (a fresh screen capture) is loaded first and then swapped in, so the TV never goes
    // black while it loads; the caption and states are copied over
    ot.className = `${nt.className} placed`;
    for (const a of ['aria-label', 'data-np-kind', 'data-np-id', 'data-np-room']) ot.setAttribute(a, nt.getAttribute(a) || '');

    const oi = ot.querySelector('img'); const ni = nt.querySelector('img');
    if (oi && ni && oi.getAttribute('src') !== ni.getAttribute('src')) {
      const want = ni.getAttribute('src'); const pre = new Image();
      pre.onload = () => { if (oi.isConnected) oi.setAttribute('src', want); };
      pre.src = want;
    }
  } else {
    if (ot) ot.remove();
    if (nt && box) box.appendChild(nt);
  }
  const oc = o.querySelector('.cp-tvcap'); const nc = n.querySelector('.cp-tvcap');
  // v2.9.245: the same caption is kept (its place and its scrolling title carry on); only a different one replaces it
  const capKey = (el) => el.outerHTML.replace(/<span class="mq2"[^>]*>[\s\S]*?<\/span>/, '').replace(/<\/?span class="mq1">|<\/span>(?=<\/span><\/b>)/g, '').replace(/ style="[^"]*"/g, '').replace(/ (placed|scroll)\b/g, '');
  if (oc && nc) { if (capKey(oc) !== capKey(nc)) oc.replaceWith(nc); else oc.className = `${nc.className}${oc.classList.contains('placed') ? ' placed' : ''}${oc.classList.contains('scroll') ? ' scroll' : ''}`; } else if (oc) oc.remove(); else if (nc && box) box.appendChild(nc);
  if (!box && nbox) o.appendChild(nbox);
}
// v2.9.245: a title wider than its caption scrolls (out to its end, a pause, back to the start); one that fits stands still
// One way only, like a ticker: the title slides left and a copy follows it a gap behind, so it comes round to the start seamlessly (a short
// pause there each time). It runs on the page's own clock (a Web Animation started at time 0), so the room repainting (which lifts the photo
// out and puts it back, restarting CSS animations) never makes it jump. The pace follows the letters: about two letter-heights a second.
function capScroll(t) {
  const b = t.querySelector('b'); const mq = b && b.querySelector('.mq');
  if (!mq) return;
  const first = mq.querySelector('.mq1') || (() => { const x = document.createElement('span'); x.className = 'mq1'; while (mq.firstChild) x.appendChild(mq.firstChild); mq.appendChild(x); return x; })();
  t.classList.add('scroll'); // measured with the scrolling layout (the title takes the room left)
  const copy = mq.querySelector('.mq2'); if (copy) copy.hidden = true;
  const over = Math.ceil(first.offsetWidth - b.clientWidth);
  if (over <= 2) { t.classList.remove('scroll'); if (copy) copy.remove(); if (mq.__anim) { mq.__anim.cancel(); mq.__anim = null; mq.__key = ''; } return; }
  const fs = parseFloat(getComputedStyle(t).fontSize) || 14;
  const gap = Math.round(fs * 3);
  let c2 = copy;
  if (!c2) { c2 = document.createElement('span'); c2.className = 'mq2'; c2.setAttribute('aria-hidden', 'true'); mq.appendChild(c2); }
  if (c2.textContent !== first.textContent) c2.textContent = first.textContent;
  c2.hidden = false; c2.style.marginLeft = `${gap}px`;
  const dist = first.offsetWidth + gap;
  const speed = Math.max(10, fs * 2.2); // px a second
  const move = (dist / speed) * 1000; const hold = 2200;
  const total = hold + move;
  const key = `${dist}|${Math.round(total)}`;
  if (mq.__key === key && mq.__anim && mq.__anim.playState !== 'idle') return;
  if (mq.__anim) mq.__anim.cancel();
  if (!mq.animate) return;
  mq.__anim = mq.animate([
    { transform: 'translateX(0)', offset: 0 }, { transform: 'translateX(0)', offset: hold / total },
    { transform: `translateX(${-dist}px)`, offset: 1 },
  ], { duration: total, iterations: Infinity, easing: 'linear' });
  try { mq.__anim.startTime = 0; } catch { /* older engines: starts now */ }
  mq.__key = key;
}
function tvScreenHtml(room, ents) {
  const pts = room.config && room.config.screen;
  if (!Array.isArray(pts) || pts.length !== 4) return '';
  const np = npFor(room, ents);
  if (!np || np.kind !== 'video') return '';
  const pic = np.wide || np.art;
  const { title } = playLineParts(np);
  return `<span class="cp-tvscr${np.state === 'playing' ? '' : ' paused'}" role="button" tabindex="0" data-tvscr="${pts.map((p) => p.join(' ')).join(',')}" ${npAttrs(room, np)} aria-label="${esc(title)} on the TV. Open the remote" style="width:${TVSCR_W}px;height:${TVSCR_H}px">`
    + `${pic ? `<img src="${esc(pic)}" alt="" decoding="async" draggable="false">` : ''}<i class="cp-tvscr-pause" aria-hidden="true">${ICO.pause}</i>`
    // v2.9.241: the title on the screen (it replaces the Now Playing card): app logo and name, the title
    + '</span>'
    // v2.9.243: what plays, as one centered row under the TV in the photo ([logo] App · Title); placed in placeSpots
    + (() => { const app = playLineParts(np).app || ''; const solo = !title || !app || title.toLowerCase() === app.toLowerCase();
      const cb = room.config && room.config.cap; // v2.9.245: placed in Settings like an asset
      const boxed = cb && cb.w > 0 ? ` data-sx="${cb.x}" data-sy="${cb.y}" data-sw="${cb.w}" data-sh="${cb.h}" style="${assetTf(cb)}"` : '';
      return `<span class="cp-tvcap${boxed ? ' boxed' : ''}${np.state === 'playing' ? '' : ' paused'}" role="button" tabindex="0" data-tvcap="${pts.map((p) => p.join(' ')).join(',')}"${boxed} ${npAttrs(room, np)} aria-label="${esc(title)}. Open the remote">${logoHtml(np.appKey)}${app ? `<em>${esc(app)}</em>` : ''}${solo && app ? '' : `${app ? '<i class="sep">\u00b7</i>' : ''}<b><span class="mq">${esc(title)}</span></b>`}</span>`; })();
}
// The CSS matrix that maps a w x h box onto the quad p (TL, TR, BR, BL), in pixels.
function quadMatrix(w, h, p) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  const dx1 = x1 - x2; const dx2 = x3 - x2; const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2; const dy2 = y3 - y2; const dy3 = y0 - y1 + y2 - y3;
  let g = 0; let hh = 0;
  const den = dx1 * dy2 - dx2 * dy1;
  if ((Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) && Math.abs(den) > 1e-9) { g = (dx3 * dy2 - dx2 * dy3) / den; hh = (dx1 * dy3 - dx3 * dy1) / den; }
  const a = x1 - x0 + g * x1; const b = x3 - x0 + hh * x3; const c = x0;
  const d = y1 - y0 + g * y1; const e = y3 - y0 + hh * y3; const f = y0;
  const n = (v) => +v.toFixed(8);
  return `matrix3d(${n(a / w)},${n(d / w)},0,${n(g / w)},${n(b / h)},${n(e / h)},0,${n(hh / h)},0,0,1,0,${n(c)},${n(f)},0,1)`;
}
function placeSpots() {
  const box = root && root.querySelector('[data-spots]');
  if (!box) return;
  const url = box.getAttribute('data-photo');
  const size = photoSize.get(url);
  if (!size) {
    photoSize.set(url, 'loading');
    const img = new Image();
    img.onload = () => { photoSize.set(url, { w: img.naturalWidth, h: img.naturalHeight }); placeSpots(); };
    img.onerror = () => photoSize.delete(url);
    img.src = url;
    return;
  }
  if (size === 'loading') return;
  const W = box.clientWidth; const H = box.clientHeight;
  if (!W || !H) return;
  const k = Math.max(W / size.w, H / size.h);
  const dx = (W - size.w * k) / 2; const dy = (H - size.h * k) / 2;
  const ghost = box.classList.contains('ghost');
  for (const b of box.querySelectorAll('.cp-spot')) {
    const x = dx + Number(b.dataset.sx) * size.w * k; const y = dy + Number(b.dataset.sy) * size.h * k;
    b.style.left = `${x}px`; b.style.top = `${y}px`;
    // lit photo: the tap area is the lamp's glow (at least a finger wide)
    if (ghost) { const d = Math.max(44, Number(b.dataset.sr) * size.w * k * 1.2); b.style.width = `${d}px`; b.style.height = `${d}px`; }
    b.hidden = x < 0 || x > W || y < 0 || y > H; // cropped off this view of the photo
  }
  for (const b of box.querySelectorAll('.cp-devhit, .cp-asset')) {
    const w = Number(b.dataset.sw) * size.w * k; const h = Number(b.dataset.sh) * size.h * k;
    const x = dx + Number(b.dataset.sx) * size.w * k - w / 2; const y = dy + Number(b.dataset.sy) * size.h * k - h / 2;
    b.style.left = `${x.toFixed(1)}px`; b.style.top = `${y.toFixed(1)}px`; b.style.width = `${w.toFixed(1)}px`; b.style.height = `${h.toFixed(1)}px`;
  }
  for (const b of box.querySelectorAll('.cp-dev')) {
    const x = dx + Number(b.dataset.sx) * size.w * k; const y = dy + Number(b.dataset.sy) * size.h * k;
    b.style.left = `${x.toFixed(1)}px`; b.style.top = `${y.toFixed(1)}px`; b.hidden = x < 0 || x > W || y < 0 || y > H;
    b.classList.add('placed');
  }
  for (const t of box.querySelectorAll('.cp-tvoff')) {
    const q = t.dataset.tvoff.split(',').map((s) => s.split(' ').map(Number)).map(([u, v]) => `${(dx + u * size.w * k).toFixed(1)}px ${(dy + v * size.h * k).toFixed(1)}px`);
    t.style.clipPath = `polygon(${q.join(',')})`; t.style.webkitClipPath = t.style.clipPath;
  }
  for (const t of box.querySelectorAll('.cp-tvcap.boxed')) {
    const w = Number(t.dataset.sw) * size.w * k; const h = Number(t.dataset.sh) * size.h * k;
    t.style.left = `${(dx + Number(t.dataset.sx) * size.w * k - w / 2).toFixed(1)}px`; t.style.top = `${(dy + Number(t.dataset.sy) * size.h * k - h / 2).toFixed(1)}px`;
    t.style.width = `${w.toFixed(1)}px`; t.style.height = `${h.toFixed(1)}px`; t.style.setProperty('--ch', `${h.toFixed(1)}px`);
    t.classList.add('placed');
    capScroll(t);
  }
  for (const t of box.querySelectorAll('.cp-tvcap:not(.boxed)')) {
    const q = t.dataset.tvcap.split(',').map((s) => s.split(' ').map(Number)).map(([u, v]) => [dx + u * size.w * k, dy + v * size.h * k]);
    t.style.left = `${((q[2][0] + q[3][0]) / 2).toFixed(1)}px`;
    t.style.top = `${(Math.max(q[2][1], q[3][1]) + 10).toFixed(1)}px`;
    t.classList.add('placed');
  }
  for (const t of box.querySelectorAll('.cp-tvscr')) {
    const q = t.dataset.tvscr.split(',').map((s) => s.split(' ').map(Number)).map(([u, v]) => [dx + u * size.w * k, dy + v * size.h * k]);
    t.style.transform = quadMatrix(TVSCR_W, TVSCR_H, q);
    t.classList.add('placed');
  }
  const glows = [...box.querySelectorAll('.cp-glow')];
  for (const g of glows) {
    g.style.setProperty('--gx', `${dx + Number(g.dataset.sx) * size.w * k}px`);
    g.style.setProperty('--gy', `${dy + Number(g.dataset.sy) * size.h * k}px`);
    g.style.setProperty('--gr', `${Number(g.dataset.sr) * size.w * k}px`);
  }
  // each glow was drawn in its last state; move it to the new one on the next frame so it fades (the room light too)
  requestAnimationFrame(() => { for (const g of glows) { const on = g.dataset.on === '1'; g.classList.toggle('on', on); glowWas.set(g.dataset.glow, on); } paintAmb(box); });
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
// v2.9.231: the open room shows the same playing line as its Rooms tile ([logo] App · Title (year), equalizer), under the room name.
// v2.9.237: in the full-screen room, a Now Playing card top right: poster, app (logo and name), the title, what it plays on. A tap opens the
// TV remote or the Music page, as the playing line did.
function npCard(room, ents) {
  const np = npFor(room, ents);
  if (!np) return '';
  const { app, title } = playLineParts(np);
  const art = np.art ? `<img class="cp-npc-art" src="${esc(np.art)}" alt="" decoding="async">` : `<span class="cp-npc-art ph">${np.kind === 'video' ? ICO.tvs : ICO.music}</span>`;
  const sub = String(np.line || '').trim();
  const playing = np.state === 'playing';
  return `<div class="cp-dplay cp-npc${playing ? '' : ' paused'}"><span class="cp-npc-in" role="button" tabindex="0" data-tile-np="${np.kind}" ${npAttrs(room, np)} aria-label="${esc(title)}. Open ${np.kind === 'video' ? 'the remote' : 'Music'}">`
    + `${art}<span class="cp-npc-meta"><span class="cp-npc-app">${logoHtml(np.appKey)}<span>${esc(app || (np.kind === 'video' ? 'TV' : 'Music'))}</span>${playing ? EQ_BARS : ''}</span>`
    + `<b class="cp-npc-title">${esc(title)}</b>${sub && sub !== title ? `<span class="cp-npc-sub">${esc(sub)}</span>` : ''}</span></span></div>`;
}
const rowIco = (ico) => `<i class="cp-row-ico" aria-hidden="true">${ico}</i>`;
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
  const title = String(np.lineTitle || np.title || '').trim();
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
    // music: the Music page on its Now Playing view (v2.9.226; the old full-screen overlay is gone)
    await load('musicland').then((m) => m.openMusic({ now: AUDIO_ROOMS.some((r) => r.entity === id) }));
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
  // v2.9.231: with more than one light, "N lights" under Main opens out a row for each (its own slider and switch).
  const many = ids.length > 1;
  const isOpen = many && lightsOpen.has(room.key);
  const more = many ? `<button type="button" class="cp-lights-more${isOpen ? ' open' : ''}" data-lights-more="${esc(room.key)}" aria-expanded="${isOpen}">${c.on ? `${c.on} of ${ids.length} on` : `${ids.length} lights`}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : '';
  const subs = isOpen ? `<div class="cp-sub-lights">${ids.map((id) => lightRow(id, prettyLightLabel(id, ents, room), ents)).join('')}</div>` : '';
  return `<div class="cp-mainwrap"><div class="cp-row cp-main-row${lit ? ' on' : ''}${many ? ' has-more' : ''}" data-main="${esc(room.key)}">
        <span class="cp-row-meta">${rowIco(ICO.bulb)}<b><em class="cp-row-name">${esc(label)}</em></b>${dim ? '' : `<span>${status}</span>`}${more}</span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>${subs}</div>`;
}

// v2.9.172: every slider row is the same grid: name column, then slider with its read-out (50%, Off) centered directly beneath it, then the
// toggle in a fixed column, so all sliders have one width and line up from row to row.
const sliderCtrl = (slider, status, toggle) => `<div class="cp-row-dim"><div class="cp-sl-col">${slider}<span class="cp-val">${status}</span></div>${toggle}</div>`;

const haName = (id, ents) => { const v = ents[id]; return (v && (v.full || v.name || v.fname)) || String(id.split('.')[1] || id).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()); };

// v2.9.172: the room's floor temperature, big and thin in the middle of the photo with the floor's name small beneath. Nothing when the
// room has no floor or the reading is unavailable.
function floorBadge(room, ents) {
  const ft = roomTemp(room.config, ents, room.name); // v2.9.264: the room's own sensor, else its floor
  // v2.9.231: a tap on the number opens Climate to change it.
  // v2.9.236: small, just right of the room name and a little raised (it was a big number in the middle of the photo).
  // v2.9.237: a pill with a thermometer in the full-screen room's top bar.
  // v2.9.244: the number alone in the top right corner (no thermometer, no pill), a little bigger.
  return ft ? `<button type="button" class="cp-dtemp-sm cp-dtemp-tr" data-floor-temp data-open-climate aria-label="${esc(ft.label)} ${esc(ft.text)} degrees. Open Climate"><span>${esc(ft.text)}°</span></button>` : '';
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
  const name = `${ico ? rowIco(ico) : ''}<b>${esc(label)}</b>`;
  return `<div class="cp-row${cls ? ` ${cls}` : ''}${lit ? ' on' : ''}" data-id="${esc(id)}" data-kind="${esc(rowKind(id))}">
        <span class="cp-row-meta">${name}<span>${esc(status)}</span></span>
        <span class="cp-row-ctrl">${ctrl}</span>
      </div>`;
}

function lightRow(id, label, ents, ico = '') {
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
        <span class="cp-row-meta">${ico ? rowIco(ico) : ''}<b>${esc(label)}</b>${dim ? '' : `<span>${status}</span>`}</span>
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
  // v2.9.237: a battery meter beside the buttons
  const bat = vw.battery != null ? `<span class="cp-vac-bat${vw.battery <= 20 ? ' low' : ''}" style="--b:${Math.max(0, Math.min(100, vw.battery))}" aria-label="Battery ${vw.battery}%"><i></i><em>${vw.battery}%</em></span>` : '';
  return plainRow(id, label, vw.label, `<div class="cp-acts">${primary}${dock}${bat}</div>`, { lit: vw.cleaning, ico: ICO.vacuum, cls: `cp-vac-row${vw.error ? ' err' : ''}${vw.cleaning ? ' busy' : ''}` });
}

// Any entity Settings put in the room: a sensible control for its kind, a plain value for the rest.
function itemRow(it, room, ents) {
  const id = it.id;
  const v = ents[id];
  const label = itemLabel(it, room, ents);
  switch (rowKind(id)) {
    case 'light': return lightRow(id, label, ents, ICO.bulb);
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
        <span class="cp-row-meta">${rowIco(ICO.fan)}<b><em class="cp-row-name">${esc(e.label)}</em></b>${st.speed ? '' : `<span>${status}</span>`}</span>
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
  { key: 'watchlist', label: 'Watchlist', img: '', icon: 'bookmark' }, // v2.9.259: from Luma: movies on the watchlist and TV premieres
  { key: 'activity', label: 'Activity', img: '', icon: 'activity' }, // v2.9.259: from Luma: downloading now and recent downloads
  { key: 'missing', label: 'Missing movies', img: '', icon: 'sparkle' }, // v2.9.261: every well-rated movie the library doesn't have (Luma)
  { key: 'weather', label: 'Weather', img: '/img/more/weather.jpg' },
  { key: 'settings', label: 'Settings', img: '' },
];

function hubCard(c) {
  if (c.key === 'calendar') { const d = new Date(); return `<button type="button" class="cp-mcard cp-mcard-calendar" data-hub="calendar" aria-label="Calendar"><span class="cp-mcard-img"></span><span class="cp-mcard-lbl"><span class="cal-glyph"><span class="cal-glyph-m">${esc(d.toLocaleDateString([], { month: 'short' }).toUpperCase())}</span><span class="cal-glyph-d">${d.getDate()}</span></span><b>${esc(c.label)}</b></span></button>`; }
  if (c.icon) return `<button type="button" class="cp-mcard cp-mcard-settings cp-mcard-sm cp-mcard-${esc(c.key)}" data-hub="${esc(c.key)}" aria-label="${esc(c.label)}"><span class="cp-mcard-img"></span><span class="cp-mcard-lbl"><i class="cp-mcard-ico">${ICO[c.icon]}</i><b>${esc(c.label)}</b></span></button>`;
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
    // v2.9.223: the Media hub (public/js/mediahub.js): section tiles, Continue Watching, New Movies, New on TV and Browse.
    document.documentElement.classList.remove('mv-open', 'mv-full');
    import('./mediahub.js').then((m) => { if (tab === 'media') m.mountHub(main); }).catch((err) => console.error(err));
    return;
  }
  // No "More" heading: a balanced grid of large artwork cards (2 + 2 + a wide Weather banner), text only, matching Media.
  main.innerHTML = `<div class="cp-col cp-more-col">
    <div class="cp-mhub cp-morehub">${MORE_CARDS.filter((c) => c.key !== 'xmas' || isUp((store.settings || {}).christmas)).map(hubCard).join('')}</div>
  </div>`;
}

// v2.9.196: no blurred room photo behind the panel any more; every tab sits on the shared navy backdrop (--app-bg in css/app-bg.css).
function setTab(next) {
  closeLeavePad();
  if (tab === 'calendar' && next !== 'calendar') import('./calendar.js').then((m) => m.unmountCalendar()).catch(() => {});
  import('./luma-pages.js').then((m) => m.unmountLumaPage()).catch(() => {});
  document.documentElement.classList.remove('mv-open', 'mv-full');
  tab = next;
  selected = tab === 'lights' ? selected : '';
  (sideEl || root).querySelectorAll('.cp-nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  closeXmasPanel();
  syncSide();
  if (tab === 'lights') paintLights();
  else {
    // v2.9.145: the ambient room photo stays behind the glass sidebar on every tab. Removing it here is
    // what left the sidebar reading as a flat black bar on Media, Movies and TV.
    if (tab === 'media' || tab === 'more') paintHub(tab);
    else if (tab === 'climate') openExisting(() => import('./nest.js').then((m) => m.openThermostats()));
    else if (tab === 'calendar') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); import('./calendar.js').then((m) => { if (tab === 'calendar') m.mountCalendar(main, {}); }).catch((err) => console.error(err)); }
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
    if (key === 'music') await load('musicland').then((m) => m.openMusicLanding());
    else if (key === 'movies') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); await import('./movies.js').then((m) => m.mountMovies(main, { exit: () => { if (tab === 'media') paintHub('media'); } })); }
    else if (key === 'shows') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); await import('./tvshows.js').then((m) => m.mountTv(main, { exit: () => { if (tab === 'media') paintHub('media'); } })); }
    else if (key === 'livetv') await import('./livetv.js').then((m) => m.openLiveTv());
    else if (key === 'sports') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); await import('./sports.js').then((m) => m.mountSports(main, { exit: () => { if (tab === 'media') paintHub('media'); } })); } // v2.9.228: native page on Game Day's data
    else if (key === 'tvs') await import('./tvs.js').then((m) => m.openTvs());
    else if (key === 'printer') await import('./printer.js').then((m) => m.openPrinter());
    else if (key === 'rooms') await import('./sidebar.js').then((m) => m.openRooms());
    else if (key === 'xmas') await openXmasPanel();
    else if (key === 'weather') await import('./weather-screen.js').then((m) => m.openWeather());
    else if (key === 'calendar') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); await import('./calendar.js').then((m) => m.mountCalendar(main, { exit: () => { if (tab === 'more') paintHub('more'); } })); }
    else if (key === 'watchlist' || key === 'activity' || key === 'missing') { root.classList.remove('detail'); const main = root.querySelector('.cp-main'); await import('./luma-pages.js').then((m) => m.mountLumaPage(main, key, { exit: () => { if (tab === 'more') paintHub('more'); } })); }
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
    liveGlow(el, lastPct);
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
      zeroOk: false, // v2.9.231: stops at 1% like the single lights; the switch turns Main off
      commit: (p) => {
        const ents = withOverlays();
        const room = roomList().find((r) => r.key === el.dataset.roomBri);
        if (room) setRoomBrightness(room, p, ents);
      },
    });
  });
}

// ---------- v2.9.244: the open room's controls hide by themselves after a while; only the Controls button brings them back ----------
const CARDS_HIDE_MS = 10000;
let cardsT = 0;
function cardsBusy() { return dragLock || lightsOpen.size > 0 || !!(root && root.querySelector('.cp-lpop')) || !!(root && root.querySelector('.cp-sub-lights')); }
function armCards() {
  clearTimeout(cardsT);
  if (!root || !selected) return;
  cardsT = setTimeout(() => { if (!selected) return; if (cardsBusy()) { armCards(); return; } root.classList.add('cards-off'); }, CARDS_HIDE_MS);
}
function showCards() { if (!root) return; const c = root.querySelector('.cp-dcards'); if (c) root.style.setProperty('--cards-h', `${c.offsetHeight}px`); root.classList.remove('cards-off'); armCards(); }
function hideCards() { if (!root) return; clearTimeout(cardsT); root.classList.add('cards-off'); }

// ---------- v2.9.244: a long press on a lamp in the photo opens a dimmer for it ----------
const LP_MS = 450;
let lpDone = 0;
function canDim(id, ents) {
  const v = ents[id];
  if (!v || v.domain !== 'light') return false;
  const kind = pickerKind(v);
  return kind === 'bri' || kind === 'full' || !!lightState(v).dim;
}
// v2.9.245: a long press on a fan placed on the photo: its speed
function openFanPop(spot, id, ents) {
  const v = ents[id]; if (!v || v.state === 'unavailable') return false;
  const fs = fanState(v);
  closeLpop();
  const room = roomList().find((r) => r.key === selected);
  const label = room ? itemLabel({ id }, room, ents) : haName(id, ents);
  const det = root.querySelector('.cp-detail'); if (!det) return false;
  const r0 = root.getBoundingClientRect(); const d = det.getBoundingClientRect(); const s = spot.getBoundingClientRect();
  const w = Math.min(380, d.width - 40);
  const left = d.left - r0.left + Math.max(20, Math.min(d.width - w - 20, s.left + s.width / 2 - d.left - w / 2));
  const above = s.top - d.top > 150;
  const top = d.top - r0.top + (above ? Math.max(70, s.top - d.top - 120) : Math.min(d.height - 140, s.bottom - d.top + 12));
  const txt = (p) => (p > 0 ? `${p}%` : 'Off');
  root.insertAdjacentHTML('beforeend', `<div class="cp-lpop cp-fanpop" data-lpop="${esc(id)}" style="left:${left}px;top:${top}px;width:${w}px" role="dialog" aria-label="${esc(label)} speed">
    <div class="cp-lpop-h"><b>${esc(label)}</b><span data-lpop-pct>${txt(fs.pct)}</span></div>
    <div class="cp-slider" data-fanpop-slider="${esc(id)}" style="--pct:${fs.pct}"><i class="cp-track"><i class="cp-fill"></i></i><i class="cp-thumb"></i></div></div>`);
  const pop = root.querySelector('.cp-lpop'); const sl = pop.querySelector('.cp-slider'); const out = pop.querySelector('[data-lpop-pct]');
  sl.__cpBound = true;
  bindDimSlider(sl, { zeroOk: true, commit: (p) => { if (p <= 0) call(id, 'fan', 'turn_off', {}, { state: 'off' }); else setFanPercentage(id, p); } });
  pop.__mo = new MutationObserver(() => { out.textContent = txt(Math.round(Number(sl.style.getPropertyValue('--pct')) || 0)); });
  pop.__mo.observe(sl, { attributes: true, attributeFilter: ['style'] });
  try { navigator.vibrate && navigator.vibrate(12); } catch { /* none */ }
  return true;
}
function closeLpop() { const p = root && root.querySelector('.cp-lpop'); if (p) { if (p.__mo) p.__mo.disconnect(); p.remove(); } }
// ---------- v2.9.245: a receiver (or any media player) placed as an asset: a tap opens its controls. Power, volume and mute, its inputs and
// its sound modes. A Denon's volume is shown in dB and stops at 0 dB (Home Assistant's level 0.8), like the rest of the app. ----------
const isDenon = (id, v) => /denon|marantz/i.test(id) || (v && v.attrs && v.attrs.device_class === 'receiver');
const AVR_OFF = new Set(['off', 'standby', 'unavailable', 'unknown']);
function avrVol(id, v) {
  const lvl = Number(v && v.attrs && v.attrs.volume_level) || 0;
  if (isDenon(id, v)) return { pct: Math.round(Math.min(1, lvl / 0.8) * 100), text: `${Math.round(lvl * 100 - 80)} dB`, max: 0.8 };
  return { pct: Math.round(lvl * 100), text: `${Math.round(lvl * 100)}%`, max: 1 };
}
// Input and Sound mode: a dropdown each (the tablet's own picker list)
const avrSelect = (id, kind, label, list, cur) => `<label class="cp-avr-sel"><span>${label}</span><select data-avr-sel="${kind}" data-avr-id="${esc(id)}" aria-label="${label}">${cur && !list.includes(cur) ? `<option selected>${esc(cur)}</option>` : ''}${cur ? '' : '<option value="" selected disabled>Choose…</option>'}${list.map((x) => `<option value="${esc(x)}"${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select><i aria-hidden="true">${ICO.down}</i></label>`;
function avrBody(id, name, v) {
  const a = (v && v.attrs) || {}; const caps = a.caps || {};
  const on = !!v && !AVR_OFF.has(v.state);
  const vol = avrVol(id, v);
  const sub = !v ? 'Not available' : !on ? 'Off' : [a.source, a.sound_mode].filter(Boolean).join(' · ') || 'On';
  const power = `<button type="button" class="cp-avr-pwr${on ? ' on' : ''}" data-avr-cmd="power" data-avr-id="${esc(id)}" aria-label="Turn ${esc(name)} ${on ? 'off' : 'on'}"${v && v.state !== 'unavailable' ? '' : ' disabled'}>${ICO.power || '⏻'}</button>`;
  if (!on) return `<div class="cp-avr-h"><span><b>${esc(name)}</b><em data-avr-sub>${esc(sub)}</em></span>${power}</div>`;
  const sources = Array.isArray(a.source_list) ? a.source_list : [];
  const modes = Array.isArray(a.sound_mode_list) ? a.sound_mode_list : [];
  return `<div class="cp-avr-h"><span><b>${esc(name)}</b><em data-avr-sub>${esc(sub)}</em></span>${power}</div>`
    + (caps.volume !== false ? `<div class="cp-avr-vol">${caps.mute ? `<button type="button" class="cp-avr-mute${a.is_volume_muted ? ' on' : ''}" data-avr-cmd="mute" data-avr-id="${esc(id)}" aria-label="${a.is_volume_muted ? 'Unmute' : 'Mute'}">${a.is_volume_muted ? 'Muted' : 'Mute'}</button>` : ''}<div class="cp-slider" data-avr-vol="${esc(id)}" style="--pct:${vol.pct}"><i class="cp-track"><i class="cp-fill"></i></i><i class="cp-thumb"></i></div><span class="cp-avr-v" data-avr-v>${esc(vol.text)}</span></div>` : '')
    + (sources.length || modes.length ? `<div class="cp-avr-sels">${sources.length ? avrSelect(id, 'source', 'Input', sources, a.source) : ''}${modes.length ? avrSelect(id, 'mode', 'Sound mode', modes, a.sound_mode) : ''}</div>` : '');
}
function bindAvrVol(pop, id) {
  const sl = pop.querySelector('[data-avr-vol]'); if (!sl) return;
  sl.__cpBound = true;
  const out = pop.querySelector('[data-avr-v]');
  bindDimSlider(sl, { zeroOk: true, commit: (p) => {
    const v = withOverlays()[id]; const max = avrVol(id, v).max;
    const lvl = Math.round(Math.max(0, Math.min(max, (p / 100) * max)) * 1000) / 1000;
    call(id, 'media_player', 'volume_set', { volume_level: lvl }, { attrs: { volume_level: lvl } });
  } });
  pop.__mo = new MutationObserver(() => {
    const p = Number(sl.style.getPropertyValue('--pct')) || 0; const v = withOverlays()[id]; const max = avrVol(id, v).max;
    if (out) out.textContent = avrVol(id, { ...(v || {}), attrs: { ...((v && v.attrs) || {}), volume_level: (p / 100) * max } }).text;
  });
  pop.__mo.observe(sl, { attributes: true, attributeFilter: ['style'] });
}
function openAvr(btn) {
  const id = btn.dataset.avr; const name = btn.dataset.avrName || haName(id, withOverlays());
  closeLpop();
  const det = root.querySelector('.cp-detail'); if (!det) return;
  const r0 = root.getBoundingClientRect(); const d = det.getBoundingClientRect();
  const w = Math.min(620, d.width - 60);
  root.insertAdjacentHTML('beforeend', `<div class="cp-lpop cp-avr" data-avr-pop="${esc(id)}" data-name="${esc(name)}" style="left:${d.left - r0.left + (d.width - w) / 2}px;top:${d.top - r0.top + 70}px;width:${w}px;max-height:${d.height - 100}px" role="dialog" aria-label="${esc(name)}">${avrBody(id, name, withOverlays()[id])}</div>`);
  const pop = root.querySelector('.cp-avr');
  bindAvrVol(pop, id);
  pop.addEventListener('change', (e) => {
    const sel = e.target.closest && e.target.closest('[data-avr-sel]'); if (!sel || !sel.value) return;
    avrCmd({ dataset: { avrId: sel.dataset.avrId, avrCmd: sel.dataset.avrSel, val: sel.value } });
    sel.blur();
  });
  try { navigator.vibrate && navigator.vibrate(10); } catch { /* none */ }
}
// the state changed: the popup follows it (the volume is left alone while it is being dragged)
function refreshAvr() {
  const pop = root && root.querySelector('.cp-avr'); if (!pop) return;
  const id = pop.dataset.avrPop; const v = withOverlays()[id];
  if (pop.querySelector('.cp-slider.drag') || (document.activeElement && document.activeElement.matches && pop.contains(document.activeElement) && document.activeElement.matches('select'))) return; // dragging, or a list open
  const html = avrBody(id, pop.dataset.name, v);
  if (pop.__html === html) return;
  pop.__html = html;
  const st = pop.scrollTop;
  if (pop.__mo) pop.__mo.disconnect();
  pop.innerHTML = html; pop.scrollTop = st;
  bindAvrVol(pop, id);
}
function avrCmd(b) {
  const id = b.dataset.avrId; const v = withOverlays()[id]; if (!v) return;
  const cmd = b.dataset.avrCmd;
  if (cmd === 'power') { const on = !AVR_OFF.has(v.state); call(id, 'media_player', on ? 'turn_off' : 'turn_on', {}, { state: on ? 'off' : 'on' }); }
  else if (cmd === 'mute') { const m = !v.attrs.is_volume_muted; call(id, 'media_player', 'volume_mute', { is_volume_muted: m }, { attrs: { is_volume_muted: m } }); }
  else if (cmd === 'source') call(id, 'media_player', 'select_source', { source: b.dataset.val }, { attrs: { source: b.dataset.val } });
  else if (cmd === 'mode') call(id, 'media_player', 'select_sound_mode', { sound_mode: b.dataset.val }, { attrs: { sound_mode: b.dataset.val } });
  setTimeout(refreshAvr, 0);
}
function openLpop(spot) {
  const id = spot.dataset.tog; const ents = withOverlays();
  if (/^fan\./.test(id)) return openFanPop(spot, id, ents);
  if (!canDim(id, ents)) return false;
  closeLpop();
  const room = roomList().find((r) => r.key === selected);
  const st = lightState(ents[id]); const pct = st.on ? Math.max(1, st.pct || 0) : 0;
  const label = room ? prettyLightLabel(id, ents, room) : haName(id, ents);
  const color = saturatedColor(ents[id]);
  // in the panel's root, not the room's markup: a light's change repaints the room, and the dimmer must stay while it is dragged
  const det = root.querySelector('.cp-detail'); if (!det) return false;
  const r0 = root.getBoundingClientRect(); const d = det.getBoundingClientRect(); const s = spot.getBoundingClientRect();
  const w = Math.min(380, d.width - 40);
  const left = d.left - r0.left + Math.max(20, Math.min(d.width - w - 20, s.left + s.width / 2 - d.left - w / 2));
  const above = s.top - d.top > 150;
  const top = d.top - r0.top + (above ? Math.max(70, s.top - d.top - 120) : Math.min(d.height - 140, s.bottom - d.top + 12));
  root.insertAdjacentHTML('beforeend', `<div class="cp-lpop" data-lpop="${esc(id)}" style="left:${left}px;top:${top}px;width:${w}px" role="dialog" aria-label="Dim ${esc(label)}">
    <div class="cp-lpop-h"><b>${esc(label)}</b><span data-lpop-pct>${pct ? `${pct}%` : 'Off'}</span></div>
    <div class="cp-slider" data-lpop-slider="${esc(id)}" style="--pct:${pct}"><i class="cp-track"><i class="cp-fill${color ? ' rgb' : ''}"></i></i><i class="cp-thumb"></i></div></div>`);
  const pop = root.querySelector('.cp-lpop'); const sl = pop.querySelector('.cp-slider'); const out = pop.querySelector('[data-lpop-pct]');
  sl.dataset.slider = id; sl.__cpBound = true; // liveGlow follows it in the photo; bindLights leaves it alone
  bindDimSlider(sl, { zeroOk: false, commit: (p) => setBrightness(id, p) });
  pop.__mo = new MutationObserver(() => { const v = Math.round(Number(sl.style.getPropertyValue('--pct')) || 0); out.textContent = v > 0 ? `${v}%` : 'Off'; });
  pop.__mo.observe(sl, { attributes: true, attributeFilter: ['style'] });
  try { navigator.vibrate && navigator.vibrate(12); } catch { /* none */ }
  return true;
}
function bindRoomPress() {
  let t = 0; let sx = 0; let sy = 0;
  const cancel = () => { clearTimeout(t); t = 0; };
  // a tap anywhere outside the dimmer (the sidebar too) closes it
  document.addEventListener('pointerdown', (e) => {
    const pop = root.querySelector('.cp-lpop');
    if (pop && !pop.contains(e.target)) { closeLpop(); if (e.target.closest && e.target.closest('.cp-spot, .cp-asset, .cp-dev, .cp-devhit')) lpDone = Date.now(); }
  }, true);
  root.addEventListener('pointerdown', (e) => {
    if (!selected) return;
    if (e.target.closest('.cp-detail') && !root.classList.contains('cards-off')) armCards();
    const spot = e.target.closest('.cp-spot[data-tog], .cp-asset[data-tog], .cp-dev[data-tog^="fan."], .cp-devhit[data-tog^="fan."]');
    if (!spot || e.button) return;
    sx = e.clientX; sy = e.clientY; cancel();
    t = setTimeout(() => { t = 0; if (openLpop(spot)) lpDone = Date.now(); }, LP_MS);
  });
  root.addEventListener('pointermove', (e) => { if (t && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) cancel(); });
  root.addEventListener('pointerup', cancel);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener('contextmenu', (e) => { if (e.target.closest('.cp-spot, .cp-dev, .cp-asset, .cp-devhit')) e.preventDefault(); });
}

function onRootClick(e) {
  // v2.9.245: a receiver asset's controls
  const avb = e.target.closest('[data-avr-cmd]'); if (avb) { avrCmd(avb); return; }
  const avr = e.target.closest('[data-avr]'); if (avr) { if (Date.now() - lpDone < 800) return; openAvr(avr); return; }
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
  if (e.target.closest('[data-open-climate]')) { e.preventDefault(); e.stopPropagation(); setTab('climate'); return; }
  const more = e.target.closest('[data-lights-more]');
  if (more) {
    e.preventDefault(); e.stopPropagation();
    const k = more.getAttribute('data-lights-more');
    if (lightsOpen.has(k)) lightsOpen.delete(k); else lightsOpen.add(k);
    paintLights(); bindLights();
    return;
  }
  const card = e.target.closest('[data-room]');
  if (card && !e.target.closest('[data-room-pwr]')) {
    const key = card.getAttribute('data-room');
    selected = selected === key ? '' : key;
    if (!selected) lightsOpen.clear();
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
  // v2.9.245: the room's name at the bottom shows the controls, and hides them again
  if (e.target.closest('[data-cards-show]')) { if (root.classList.contains('cards-off')) showCards(); else hideCards(); return; }
  const tog = e.target.closest('[data-tog]');
  if (tog && lpDone && Date.now() - lpDone < 800) { lpDone = 0; return; } // that press opened the dimmer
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
  const home = homeRoomKey();
  return open && tab === 'lights' && (home ? selected === home : !selected) && !sheetOpen() && !(root && root.querySelector('.cp-xmas-col'));
}
// v2.9.243: the Home screen (Settings > Idle): a room opened full screen, or '' for the Rooms list. Rooms arrive after boot, so the
// wish waits (up to 15 s) for the room to exist.
let homeRoomPref = '';
let homeWaitUntil = 0;
let homeFirst = true;
export function setHomeRoom(key) {
  homeRoomPref = /^[a-z0-9_]{1,60}$/.test(String(key || '')) ? String(key) : '';
  // the settings land after boot opened the panel: the first time, go to the Home room if the Rooms list is still showing untouched
  if (homeFirst) { homeFirst = false; if (homeRoomPref && root && open && tab === 'lights' && !selected) { homeWaitUntil = Date.now() + 15000; paintLights(); bindLights(); } }
}
function homeRoomKey() { return homeRoomPref && roomList().some((r) => r.key === homeRoomPref) ? homeRoomPref : ''; }
function openHome() {
  openControlPanel('lights');
  if (homeRoomPref) { homeWaitUntil = Date.now() + 15000; lightsOpen.clear(); paintLights(); bindLights(); }
}

// Back to the main screen: Lights, nothing selected, every sheet closed. Used on boot, idle, wake,
// and whenever the app returns from a room.
export function showLightsMain() {
  if (!root) return;
  closeXmasPanel();
  openHome();
}

let hubWarm = false;
export function openControlPanel(startTab = 'lights') {
  if (!root) return;
  // v2.9.223: the Media hub's data is read a few seconds after start, so the first visit is already filled.
  if (!hubWarm) { hubWarm = true; setTimeout(() => import('./mediahub.js').then((m) => m.prefetchHub()).catch(() => {}), 4000); }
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
  window.addEventListener('resize', () => placeSpots());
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
      <div class="cp-side-top">
        <button type="button" class="cp-side-clock" data-tab="lights" id="cpClock" aria-label="Time"><span class="cp-ck-row"><span class="cp-ck-t" id="cpClockT"></span><span class="cp-ck-ap" id="cpClockAp"></span></span><span class="cp-ck-d" id="cpClockD"></span></button>
        <button type="button" class="sd-mini" id="cpWx" data-open-weather tabindex="0" aria-label="Outside, open Weather"></button>
      </div>
      <nav class="cp-nav">${NAV.map((n) => `<button type="button" data-tab="${n.key}"${n.weather ? ' data-open-weather' : ''}>${ICO[n.icon]}<span>${esc(n.label)}</span></button>`).join('')}</nav>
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
    if (e.target.closest('[data-voice-btn]')) {
      import('./assist.js').then((m) => m.triggerAssist()).catch((err) => console.error(err));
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
    // v2.9.243: the clock goes to the Home screen
    if (e.target.closest('#cpClock')) { if (sheetOpen()) closeAllSheets(true); showLightsMain(); return; }
    const nav = e.target.closest('[data-tab]');
    if (nav) {
      if (sheetOpen()) closeAllSheets(true);
      // v2.9.259: Rooms always shows every room (it is the way back out of a room now)
      if (nav.dataset.tab === 'lights') { selected = ''; lightsOpen.clear(); root.classList.remove('detail'); }
      setTab(nav.dataset.tab);
      if (tab === 'lights') bindLights();
      return;
    }
    onRootClick(e);
  };
  root.addEventListener('click', onShellClick);
  sideEl.addEventListener('click', onShellClick);
  bindRoomPress();
  padEl.addEventListener('click', onShellClick);
  window.__shPanel = { open: openControlPanel, close: closeControlPanel, isOpen: isControlPanelOpen, home: showLightsMain };
  startClock();
  loadRoomImages();
  setInterval(loadRoomImages, 5 * 60000);
  loadAppLogos();
  setInterval(loadAppLogos, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadRoomImages(); });
  // The panel is the main screen: boot straight into Lights (unless ?room= asked for a room's wall plate).
  if (homeView() === 'home') openHome();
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
  if (root && !open && homeView() === 'home') openHome();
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
let wxHtml = '';
// Mockup (sidebar compact weather): the Outside card and the Upstairs / Main Floor rows are gone. The Outside readout is a small icon and
// temperature at the top right of the clock; the same button keeps data-open-weather, so a tap still opens the Weather screen.
function paintSideWx() {
  const el = document.getElementById('cpWx');
  if (!el) return;
  const out = outdoorWx();
  const w = weatherEntity();
  const html = out
    ? `<span class="sd-mini-art">${weatherArt(out.cond, isNightNow()).replace('/img/weather/', '/img/weather-trim/')}</span><b class="sd-mini-t" data-wx-out>${out.temp}</b>`
    : '';
  if (wxHtml !== html) { wxHtml = html; el.innerHTML = html; }
  el.classList.toggle('none', !out);
  el.setAttribute('aria-label', out ? `Outside ${out.temp}${w && WEATHER_LABEL[w.state] ? `, ${WEATHER_LABEL[w.state]}` : ''}. Open Weather` : 'Outside');
}

// The cards are on the home page only: the Rooms grid with no room open and nothing opened over it.
function syncSide() {
  if (!sideEl || !root) return;
  const home = open && tab === 'lights' && !root.classList.contains('detail') && !sheetOpen();
  if (sideEl.classList.contains('home') !== home) {
    sideEl.classList.toggle('home', home);
    document.documentElement.classList.toggle('cp-home', home);
  }
  paintClock();
  syncWeatherNav();
}

// v2.9.207: the sidebar's Weather item is selected while the Weather screen (a sheet) is open; otherwise the current tab is.
function weatherScreenOpen() {
  return !!document.querySelector('.scrim .sheet.weather, .sheet.weather');
}
function syncWeatherNav() {
  if (!sideEl) return;
  const wx = weatherScreenOpen();
  sideEl.querySelectorAll('.cp-nav button').forEach((b) => {
    const on = wx ? b.dataset.tab === 'weather' : b.dataset.tab === tab;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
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
  const ds = dateLine(new Date(), false); // v2.9.212: one narrow rail everywhere, so the short date everywhere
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
