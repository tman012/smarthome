// Lights hub — Option A: room cards with a master toggle and inline light pills.
import { withOverlays, subscribe, call } from './store.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { roomList } from './home.js';
import { gangsOf, stripRoom } from './rooms.js';
import { toggle } from './actions.js';
import { esc } from './util.js';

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
    out.push({ id, label: prettyLightLabel(id, ents, room, s.label) });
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

function pillLabel(g, room, ents) {
  return prettyLightLabel(g.id, ents, room, g.label);
}

function switchHtml(on) {
  return `<button type="button" class="lh-sw${on ? ' on' : ''}" data-master aria-pressed="${on ? 'true' : 'false'}"><i></i></button>`;
}

function cardHtml(room, ents) {
  const entries = lightEntries(room, ents);
  const n = pillsOn(entries, ents);
  const on = n > 0;
  const pills = entries.map((g) => {
    const lit = isLit(g.id, ents);
    return `<button type="button" class="lh-pill${lit ? ' on' : ''}" data-ent="${esc(g.id)}">${esc(pillLabel(g, room, ents))}</button>`;
  }).join('');
  const count = on ? `<span class="lh-n">${n} On</span>` : '';
  const wide = entries.length > 8 ? ' lh-wide' : '';
  return `<article class="lh-card${on ? ' on' : ''}${wide}" data-room="${esc(room.key)}"><header class="lh-hd"><b class="lh-name">${esc(room.name)}</b><div class="lh-right">${count}${switchHtml(on)}</div></header><div class="lh-pills">${pills}</div></article>`;
}

function paint(root) {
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
  if (grid) grid.innerHTML = list.map((r) => cardHtml(r, ents)).join('');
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

export function openLightsHub() {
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
  paint(root);
  const off = subscribe((type) => {
    if (!root.isConnected) { off(); return; }
    if (type === 'snapshot' || type === 'entity') paint(root);
  });
  root.addEventListener('click', (e) => {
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
    const pill = e.target.closest('[data-ent]');
    if (pill) {
      toggle(pill.dataset.ent);
      return;
    }
    const sw = e.target.closest('[data-master]');
    if (!sw) return;
    const card = sw.closest('[data-room]');
    if (!card) return;
    const room = roomList().find((r) => r.key === card.dataset.room);
    if (!room) return;
    setRoom(room, !sw.classList.contains('on'), withOverlays());
  });
  return sheet;
}

