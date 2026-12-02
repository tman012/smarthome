import { store, withOverlays, subscribe } from './store.js';
import { ms, esc } from './util.js';
import { SECURITY_CAMERAS, pickCameras, homeCameras } from './layout.js';
import { pillStates } from './summary.js';
import { load } from './lazy.js';
import { roomList, currentRoom, showRoom, justLeftRoom } from './home.js';
import { openSheet, sheetHeader, closeSheet, sheetOpen, backRow, bindBack, sleepSheets } from './sheet.js';
import { roomStyle, iconSvg, lightsOn, colsFor, rowsFor, accentVars, BULB } from './roomstyle.js';

// The menu's buttons, in order. Video opens Video Home (Movies, TV, Sports, Live TV). Home opens the
// Climate and Cameras hub. The menu button itself is labeled Menu, not Home, so this Home label is unique
// in the menu. The room view's Home back control stays hidden (LP-18).
const ROWS = [
  { key: 'home', ic: 'home', color: '#30D158', name: 'Home' },
  { key: 'audio', ic: 'speaker', color: '#BF5AF2', name: 'Music' },
  { key: 'video', ic: 'movie', color: '#0A84FF', name: 'Video' },
];

const popup = (name, open) => { load(name).then(open).catch((err) => console.error(err)); };

// -> { [key]: { html?, value, hidden, id?, id2? } } for the menu. A button with nothing real behind it is hidden.
export function panelStates(ents, lights) {
  const st = pillStates(ents, pickCameras(SECURITY_CAMERAS, ents), lights);
  const main = st.main; const second = st.second;
  const floors = [main, second].filter((s) => !s.hidden);
  const camIds = homeCameras(ents, store.settings);
  const live = camIds.filter((id) => ents[id].state !== 'unavailable').length;
  const climate = {
    hidden: !floors.length,
    value: floors.map((s) => s.value).join(' / '),
    html: [main, second].map((s, i) => (s.hidden ? '' : `<i data-floor="${i ? 'second' : 'main'}">${esc(s.value)}</i>`)).filter(Boolean).join(' / '),
    id: floors.length ? floors[0].id : '', floors: { main: main.hidden ? '' : main.id, second: second.hidden ? '' : second.id },
  };
  const cameras = { hidden: !camIds.length, value: camIds.length ? (live ? `${live} Live` : 'Offline') : '' };
  return {
    climate, lights: st.lights, audio: st.audio, security: st.security, cameras,
    home: { hidden: false, value: '' },
    video: { hidden: false, value: '' },
    rooms: { hidden: false, value: '' },
  };
}

function roomCard(r, ents, cur) {
  const st = roomStyle(r);
  const on = lightsOn(r, ents);
  const sel = !!(cur && cur.key === r.key);
  const badge = on ? `<span class="rm-badge">${BULB}<span>${on}</span></span>` : '';
  return `<button type="button" class="rm${sel ? ' sel' : ''}${on ? ' on' : ''}" role="option" aria-selected="${sel}" data-room="${esc(r.key)}" style="${accentVars(st.accent)}"><i class="rm-edge" aria-hidden="true"></i>${badge}<span class="rm-wrap">${iconSvg(st.icon)}</span><span class="rm-name">${esc(r.name)}</span></button>`;
}

function paintRooms(rms) {
  const list = roomList();
  const ents = withOverlays();
  const cur = currentRoom();
  const n = list.length;
  const cols = colsFor(n);
  const rows = rowsFor(n);
  rms.style.setProperty('--cols', String(cols));
  rms.dataset.n = String(n);
  rms.dataset.rows = String(rows);
  const keys = list.map((r) => r.key).join('|');
  if (rms.dataset.keys !== keys) {
    rms.dataset.keys = keys;
    rms.innerHTML = list.map((r) => roomCard(r, ents, cur)).join('');
    return;
  }
  for (const r of list) {
    const el = rms.querySelector(`.rm[data-room="${r.key}"]`);
    if (!el) continue;
    const on = lightsOn(r, ents);
    const sel = !!(cur && cur.key === r.key);
    el.classList.toggle('on', on > 0);
    el.classList.toggle('sel', sel);
    el.setAttribute('aria-selected', sel ? 'true' : 'false');
    let badge = el.querySelector('.rm-badge');
    if (on > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'rm-badge';
        badge.innerHTML = `${BULB}<span></span>`;
        const wrap = el.querySelector('.rm-wrap');
        el.insertBefore(badge, wrap);
      }
      const num = badge.querySelector('span');
      if (num) num.textContent = String(on);
    } else if (badge) {
      badge.remove();
    }
  }
}

// The rooms: Kitchen and the others from rooms.json and Home Assistant's areas. Picking one shows its wall plate.
export function openRooms() {
  let unsub = () => {};
  const sheet = openSheet({
    cls: 'rooms', label: 'Rooms', page: true,
    html: `${backRow('Rooms')}<div class="rms" role="listbox" aria-label="Rooms"></div>`,
    onClose: () => unsub(),
  });
  bindBack(sheet);
  const rms = sheet.el.querySelector('.rms');
  paintRooms(rms);
  unsub = subscribe(() => { if (sheet.el.isConnected) paintRooms(rms); });
  sheet.el.addEventListener('click', (e) => {
    const el = e.target.closest('.rm[data-room]');
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    // Keep Home hub + Rooms on a sleeping stack so Back from the room returns to Rooms,
    // instead of closing Rooms and revealing the Home hub on top of the room plate.
    sleepSheets();
    showRoom(el.dataset.room);
  });
  return sheet;
}

const act = (key) => {
  if (key === 'home') popup('video', (m) => m.openHomeHub());
  else if (key === 'audio') popup('audio', (m) => m.openAudio());
  else if (key === 'video') popup('video', (m) => m.openVideoHome());
  else if (key === 'rooms') openRooms();
};

// The menu: one centered popup of big buttons. Closes on a tap outside, like every popup.
export function openMenu() {
  const st = panelStates(withOverlays(), store.lights);
  const rows = ROWS.filter((r) => !st[r.key].hidden);
  const html = `<nav class="hm-grid${rows.length === 3 ? ' three' : rows.length > 4 ? '' : ' few'}" aria-label="Menu">${rows.map((r) => `<button type="button" class="hm-b" data-pill="${r.key}"><span class="pi" style="background:${r.color}">${ms(r.ic, 28)}</span><b>${esc(r.name)}</b></button>`).join('')}</nav>`;
  const btn = document.getElementById('homeBtn');
  const sheet = openSheet({ cls: 'menu', label: 'Menu', html, onClose: () => btn.setAttribute('aria-expanded', 'false') });
  btn.setAttribute('aria-expanded', 'true');
  sheet.el.addEventListener('click', (e) => {
    const el = e.target.closest('.hm-b[data-pill]');
    if (!el) return;
    act(el.dataset.pill);
  });
  return sheet;
}

const pinOpen = () => !!document.getElementById('dots');
const gloOpen = () => { const n = document.getElementById('glo'); return !!n && !n.hidden; };
const npoOpen = () => { const n = document.getElementById('npo'); const m = document.getElementById('mpo'); return (!!n && !n.hidden) || (!!m && !m.hidden); };

function toggleMenu() {
  if (document.querySelector('.sheet.menu')) { closeSheet(); return; }
  openMenu();
}

function onHomeTap(e) {
  // The dedicated House button is gone; tapping anywhere on the idle Home background now
  // opens the Lights-first control panel, as long as nothing else (a sheet, the pin pad,
  // the glow, Now Playing) is already up front. Specific controls (bell, bottom Menu
  // button) stop propagation on their own clicks, so they never reach here.
  if (document.body.dataset.view !== 'home') return;
  if (pinOpen() || gloOpen() || npoOpen()) return;
  if (sheetOpen()) return;
  const panel = window.__shPanel;
  if (!panel || !panel.open) return;
  if (panel.isOpen && panel.isOpen()) return;
  panel.open('lights');
}

export function initSidebar() {
  const btn = document.getElementById('homeBtn');
  btn.innerHTML = ms('dock_to_right', 26, 0).replace('<span class="ms"', '<span class="ms" style="transform:scaleX(-1)"');
  btn.setAttribute('aria-label', 'Menu');
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', (e) => { e.stopPropagation(); });
  document.addEventListener('click', onHomeTap);
}

