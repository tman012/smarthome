// Lights hub — Option A: room cards with a master toggle and inline light pills.
import { withOverlays, subscribe, call } from './store.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { roomList } from './home.js';
import { gangsOf, stripRoom } from './rooms.js';
import { lightsOn } from './roomstyle.js';
import { toggle } from './actions.js';
import { esc } from './util.js';

function isLightId(id) {
  const s = String(id || '');
  return s.startsWith('light.') || s.startsWith('switch.');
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
    out.push({ id, label: (g && g.label) || s.label || stripRoom(id, room.name, room.area) });
  }
  return out;
}

function switchableLights(room, ents) {
  return lightEntries(room, ents).map((e) => e.id);
}

function roomsWithLights(list, ents) {
  return (list || []).filter((r) => switchableLights(r, ents).length);
}

function roomOn(room, ents) {
  return lightsOn(room, ents) > 0;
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
  for (const r of roomsWithLights(list, ents)) n += lightsOn(r, ents);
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

function pillLabel(g, room) {
  return g.label || stripRoom(g.id, room.name, room.area);
}

function switchHtml(on) {
  return `<button type="button" class="lh-sw${on ? ' on' : ''}" data-master aria-pressed="${on ? 'true' : 'false'}"><i></i></button>`;
}

function cardHtml(room, ents) {
  const n = lightsOn(room, ents);
  const on = n > 0;
  const pills = lightEntries(room, ents).map((g) => {
    const lit = !!(ents[g.id] && ents[g.id].state === 'on');
    return `<button type="button" class="lh-pill${lit ? ' on' : ''}" data-ent="${esc(g.id)}">${esc(pillLabel(g, room))}</button>`;
  }).join('');
  return `<article class="lh-card${on ? ' on' : ''}" data-room="${esc(room.key)}"><header class="lh-hd"><div class="lh-title"><b>${esc(room.name)}</b><span class="lh-n">${n} On</span></div>${switchHtml(on)}</header><div class="lh-pills">${pills}</div></article>`;
}

function paint(root) {
  const ents = withOverlays();
  const list = sortRooms(roomList(), ents);
  const n = totalOn(list, ents);
  const count = root.querySelector('[data-lh-count]');
  if (count) count.textContent = `${n} On`;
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
    ${backRow('Lights')}
    <div class="lh-tools">
      <span class="lh-count" data-lh-count></span>
      <button type="button" class="lh-alloff" data-lh-off>All Off</button>
    </div>
    <div class="lh-grid" data-lh-grid></div>`;
  const sheet = openSheet({ cls: 'lightshub', label: 'Lights', html, page: true });
  bindBack(sheet);
  const root = sheet.el;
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

