import { store, withOverlays } from './store.js';
import { ms, esc } from './util.js';
import { SECURITY_CAMERAS, pickCameras, homeCameras } from './layout.js';
import { pillStates } from './summary.js';
import { load } from './lazy.js';
import { roomList, currentRoom, showRoom, justLeftRoom } from './home.js';
import { openSheet, sheetHeader, closeSheet, sheetOpen, backRow, bindBack } from './sheet.js';

// The menu's buttons, in order. Video opens Video Home (Movies, TV, Sports, Live TV). Home opens the
// Climate and Cameras hub. The menu button itself is labeled Menu, not Home, so this Home label is unique
// in the menu. The room view's Home back control stays hidden (LP-18).
const ROWS = [
  { key: 'home', ic: 'home', color: '#30D158', name: 'Home' },
  { key: 'audio', ic: 'speaker', color: '#BF5AF2', name: 'Music' },
  { key: 'video', ic: 'movie', color: '#0A84FF', name: 'Video' },
  { key: 'rooms', ic: 'door_front', color: '#64D2FF', name: 'Rooms' },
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
    home: { hidden: climate.hidden && cameras.hidden, value: '' },
    video: { hidden: false, value: '' },
    rooms: { hidden: false, value: '' },
  };
}

// The rooms: Kitchen and the others from rooms.json and Home Assistant's areas. Picking one shows its wall plate.
export function openRooms() {
  const list = roomList(); const cur = currentRoom();
  const html = `${backRow('Rooms')}<div class="rms" role="listbox" aria-label="Rooms">${list.map((r) => `<button type="button" class="rm${cur && cur.key === r.key ? ' sel' : ''}" role="option" aria-selected="${!!cur && cur.key === r.key}" data-room="${esc(r.key)}">${ms('door_front', 26, 0)}<span>${esc(r.name)}</span></button>`).join('')}</div>`;
  const sheet = openSheet({ cls: 'rooms', label: 'Rooms', html, page: true });
  bindBack(sheet);
  sheet.el.addEventListener('click', (e) => {
    const el = e.target.closest('.rm[data-room]');
    if (!el) return;
    sheet.close(true);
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
  const html = `<nav class="hm-grid${rows.length > 4 ? '' : ' few'}" aria-label="Menu">${rows.map((r) => `<button type="button" class="hm-b" data-pill="${r.key}"><span class="pi" style="background:${r.color}">${ms(r.ic, 28)}</span><b>${esc(r.name)}</b></button>`).join('')}</nav>`;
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
  if (document.body.dataset.view !== 'home') return;
  if (justLeftRoom()) return;
  if (sheetOpen() || pinOpen() || gloOpen()) return;
  if (npoOpen() && e.target.closest && e.target.closest('#npo, #mpo')) return;
  if (e.target.closest && e.target.closest('.scrim, .sheet, .tp, #homeBtn, #npo, #mpo, #glo, input, textarea, select, [data-close]')) return;
  openMenu();
}

export function initSidebar() {
  const btn = document.getElementById('homeBtn');
  btn.innerHTML = ms('dock_to_right', 26, 0).replace('<span class="ms"', '<span class="ms" style="transform:scaleX(-1)"');
  btn.setAttribute('aria-label', 'Menu');
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener('click', onHomeTap);
}

