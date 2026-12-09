// Music room picker: the full-screen "Where do you want to listen?" screen, laid out like Movies' "Where do you want to watch?":
// the sidebar steps aside, the app-wide blue background fills the screen with a centered heading and the item's title beneath, and every speaker is a card on its Home room photo
// (custom uploads included). Everywhere is a strip of the room photos; a speaker group or a room with no photo gets a soft glass card.
// Each card keeps its volume stepper. A tap on a card is the one explicit action: it moves the music there, or, with nothing playing,
// only sets the speaker Resume uses. Opening this screen plays nothing.
import { esc } from './util.js';
import { roomPhotoUrl } from './room-photos.js';
import { mountStepper, stepperHtml } from './volstep.js';

const FAILED_MS = 3500;
const slug = (s) => String(s || '').toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const svg = (d, cls = '') => `<svg class="mr-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;
const ICON = {
  speaker: svg('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  group: svg('<path d="M3.5 9.5v5h3L10 17.5v-11L6.5 9.5z"/><path d="M13 9.2a3.6 3.6 0 0 1 0 5.6"/><path d="M15.4 6.6a7 7 0 0 1 0 10.8"/><path d="M17.8 4.2a10.4 10.4 0 0 1 0 15.6"/>'),
  check: svg('<path d="m6.5 12.5 3.6 3.6 7.4-8"/>', 'mr-tick'),
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
};
// What each speaker is (from the Echo behind it); anything else reads as a plain speaker.
const DEVICE = { everywhere: 'All speakers', kitchen: 'Echo Show 10', office: 'Echo Show', living_room: 'Echo', basement: 'Echo', family_room: 'Denon receiver' };
const deviceOf = (id) => DEVICE[id] || (String(id).startsWith('group:') ? 'Speaker group' : 'Speaker');

// opts: { rooms: [[id, label, meta?]], sel, current(): id|null, play(id): Promise<boolean>, volume: { info(id), set(ids, level) },
//   head: title string, onClose() }  ->  { el, paint(), close() }
export function openMusicRooms(sheet, opts) {
  const root = document.documentElement;
  const layer = document.createElement('div');
  layer.className = 'mr-modal';
  layer.dataset.mr = '';
  const rooms = opts.rooms || [];
  const photoRooms = rooms.filter(([id]) => id !== 'everywhere' && !String(id).startsWith('group:')).map(([id, label]) => roomPhotoUrl({ key: slug(id), name: label })).filter(Boolean);
  const photoOf = (id, label) => {
    if (id === 'everywhere') return photoRooms.slice(0, 4);
    return String(id).startsWith('group:') ? [] : [roomPhotoUrl({ key: slug(id), name: label })].filter(Boolean);
  };
  const nrows = Math.max(1, Math.ceil(rooms.length / 2));
  const rh = Math.min(179, Math.floor((730 - 211 - 28 - (nrows - 1) * 20) / nrows));
  const sh = 211 + nrows * rh + (nrows - 1) * 20 + 28;
  const title = typeof opts.head === 'string' ? opts.head : '';
  layer.innerHTML = `<div class="mr-sheet${rh < 140 ? ' dense' : ''}" role="dialog" aria-modal="true" aria-label="Where do you want to listen?" tabindex="-1" style="--rh:${rh}; --sh:${sh}">
      <h2 class="mr-h2">Where do you want to listen?</h2>
      ${title ? `<div class="mr-caps" data-fit>${esc(title)}</div>` : ''}
      <button type="button" class="mr-x" data-mr-close aria-label="Close">${ICON.x}</button>
      <div class="mr-rooms" role="radiogroup" aria-label="Speaker">${rooms.map(([id, label], i) => {
        const ph = photoOf(id, label);
        const img = ph.length ? `<span class="mr-img${ph.length > 1 ? ' strip' : ''}">${ph.map((u) => `<i style="background-image:url('${esc(u)}')"></i>`).join('')}</span>` : '<span class="mr-img none"></span>';
        const lone = rooms.length % 2 === 1 && i === rooms.length - 1 ? ' lone' : '';
        return `<div class="mr-room${lone}" data-mr-room="${esc(id)}">${img}
          <button type="button" class="mr-hit" role="radio" aria-checked="false" aria-label="${esc(label)}" data-pick="${esc(id)}"><span class="mr-txt">${id === 'everywhere' || String(id).startsWith('group:') ? ICON.group : ICON.speaker}<b>${esc(label)}</b><em data-sub>${esc(deviceOf(id))}</em></span></button>
          <i class="mr-check">${ICON.check}</i>${stepperHtml('mr-vol')}</div>`;
      }).join('')}</div>
    </div>`;

  const cards = [...layer.querySelectorAll('.mr-room')];
  const steppers = new Map();
  for (const c of cards) {
    const key = c.dataset.mrRoom;
    const ids = () => { const i = opts.volume && opts.volume.info(key); return i ? i.ids : []; };
    steppers.set(key, { card: c, ctl: mountStepper(c, () => ids()[0] || null, (id, level) => opts.volume.set([id], level)) });
  }

  const prevFocus = document.activeElement;
  let sel = opts.sel || null;
  let sending = null;
  let failed = null;
  let failTimer = 0;
  let closed = false;

  function fit() {
    const el = layer.querySelector('[data-fit]');
    if (!el || !el.clientWidth) return;
    el.style.letterSpacing = ''; el.style.fontSize = '';
    const fs0 = parseFloat(getComputedStyle(el).fontSize);
    let ls = parseFloat(getComputedStyle(el).letterSpacing) || 0;
    let guard = 0;
    while (el.scrollWidth > el.clientWidth + 1 && ls > fs0 * 0.08 && guard++ < 80) { ls -= fs0 * 0.01; el.style.letterSpacing = `${ls}px`; }
    let fs = fs0;
    while (el.scrollWidth > el.clientWidth + 1 && fs > fs0 * 0.6 && guard++ < 160) { fs -= 0.5; el.style.fontSize = `${fs}px`; }
  }

  function paint() {
    if (closed) return;
    if (opts.current && !sending) { const now = opts.current(); if (now && rooms.some(([k]) => k === now)) sel = now; }
    for (const { card, ctl } of steppers.values()) {
      const key = card.dataset.mrRoom;
      const on = key === sel;
      card.classList.toggle('sel', on);
      card.classList.toggle('busy', sending === key);
      const hit = card.querySelector('.mr-hit');
      hit.setAttribute('aria-checked', String(on));
      hit.tabIndex = on || (!sel && card === cards[0]) ? 0 : -1;
      hit.disabled = !!sending;
      const meta = rooms.find(([k]) => k === key)[2];
      if (meta && meta.off) hit.disabled = true;
      card.classList.toggle('off', !!(meta && meta.off));
      const sub = card.querySelector('[data-sub]');
      const text = failed === key ? "Couldn't switch" : sending === key ? 'Starting…' : deviceOf(key);
      if (sub.textContent !== text) sub.textContent = text;
      card.classList.toggle('bad', failed === key);
      const info = opts.volume && opts.volume.info(key);
      const bar = card.querySelector('[data-vol]');
      const none = !info || info.hidden;
      if (bar.hidden !== none) bar.hidden = none;
      if (!none) { ctl.disable(info.disabled); ctl.paint(); }
    }
  }

  function close() {
    if (closed) return true;
    closed = true;
    clearTimeout(failTimer);
    layer.remove();
    root.classList.remove('mr-full');
    window.removeEventListener('resize', fit);
    if (sheet.layer === layer) { sheet.layer = null; sheet.onEscape = null; }
    if (prevFocus && prevFocus.isConnected && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch { /* not focusable */ } }
    if (opts.onClose) opts.onClose();
    return true;
  }

  async function choose(room) {
    if (sending) return;
    const was = sel;
    sel = room; failed = null; sending = room;
    paint();
    const ok = await opts.play(room);
    if (closed) return;
    sending = null;
    if (ok) { close(); return; }
    sel = (opts.current && opts.current()) || was;
    failed = room;
    clearTimeout(failTimer);
    failTimer = setTimeout(() => { failed = null; paint(); }, FAILED_MS);
    paint();
  }

  layer.addEventListener('click', (ev) => {
    if (ev.target.closest("[data-mr-close]") || ev.target === layer) { close(); return; }
    const b = ev.target.closest('[data-pick]');
    if (b && !b.disabled) choose(b.dataset.pick);
  });
  layer.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const all = [...layer.querySelectorAll('.mr-hit')];
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    ev.preventDefault();
    const step = ev.key === 'ArrowDown' ? 2 : ev.key === 'ArrowUp' ? -2 : ev.key === 'ArrowRight' ? 1 : -1;
    const to = at + step;
    if (to >= 0 && to < all.length) all[to].focus();
  });

  sheet.el.append(layer);
  sheet.layer = layer;
  sheet.onEscape = close;
  root.classList.add('mr-full');
  paint();
  fit();
  window.addEventListener('resize', fit);
  (layer.querySelector('.mr-room.sel .mr-hit') || layer.querySelector('.mr-hit') || layer.firstElementChild).focus({ preventScroll: true });
  requestAnimationFrame(() => layer.classList.add('in'));
  return { el: layer, paint, close };
}
