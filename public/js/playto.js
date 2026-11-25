// The Play To picker: a speaker list that opens beside the ⋯ (or play) button that was tapped. One list of speakers (the same as
// the audio pill's), single-select, with the last-used speaker checked. Opening it plays nothing; a tap on a speaker is the one
// explicit action that starts playback there. Closes on a tap outside, on Escape, and once playback has been started.
import { esc } from './util.js';
import { ai, roomIcon } from './aicons.js';
import { mountVolume } from './lists.js';

const FAILED_MS = 3500;
const GAP = 8;

// sheet: the open audio sheet. opts: { item: { key, title, sub?, thumb? }, anchor: Element, list: [[id, label]], sel, busy(): boolean,
// play(room): Promise<boolean>, onClose(), foot?: Element, volume?: { info(key) -> { ids, disabled, hidden, level } | null, set(ids, level) } }  ->  { el, paint(list, busy), close() }
export function openPlayTo(sheet, opts) {
  const layer = document.createElement('div');
  layer.className = `${opts.center ? 'pt center' : 'pt'}${opts.volume ? ' vol' : ''}`;
  layer.dataset.pt = '';
  layer.innerHTML = `
    <div class="pt-card" role="dialog" aria-modal="true" aria-label="${opts.center ? 'Room' : 'Play To'}" tabindex="-1">
      ${opts.item ? '<div class="ph">PLAY</div>' : ''}
      <div class="pt-list" data-pt-list role="radiogroup" aria-label="Speaker"></div>
    </div>`;
  const card = layer.querySelector('.pt-card');
  const list = layer.querySelector('[data-pt-list]');
  // An extra control under the speakers (the room picker's Stop All). It belongs to the caller and leaves with the card.
  if (opts.foot) { const f = document.createElement('div'); f.className = 'pt-foot'; f.append(opts.foot); card.append(f); }

  const prevFocus = document.activeElement;
  let sel = opts.sel || null;
  let rooms = [];
  let sending = null;
  let closed = false;
  let failTimer = 0;
  let failed = null;
  const sliders = new Map();
  const buttons = () => [...list.querySelectorAll('.po')];

  function paint(next, busy) {
    if (closed) return;
    if (next) {
      rooms = next;
      if (sel && !rooms.some(([k]) => k === sel)) sel = null;
    }
    if (opts.current && !sending) {
      const now = opts.current();
      if (now && rooms.some(([k]) => k === now)) sel = now;
    }
    const keys = rooms.map(([k]) => k).join();
    if (list.dataset.keys !== keys) {
      list.dataset.keys = keys;
      sliders.clear();
      list.innerHTML = rooms.map(([k, label]) => `${opts.volume ? `<div class="po-row" data-pt-row="${esc(k)}">` : ''}<button type="button" class="po" role="radio" data-pt-room="${esc(k)}" aria-checked="false"><span class="ic">${roomIcon(k, 20)}</span><span class="pn">${esc(label)}</span><span class="st"></span><span class="ck">${ai('check', 22)}</span></button>${opts.volume ? '<div class="hs po-vol" data-vol role="slider" tabindex="0" aria-label="Volume" aria-valuemin="0" aria-valuemax="100"><div class="hf"></div></div></div>' : ''}`).join('');
      if (opts.volume) {
        for (const row of list.querySelectorAll('.po-row')) {
          const key = row.dataset.ptRow;
          const ids = () => { const i = opts.volume.info(key); return i ? i.ids : []; };
          sliders.set(key, { row, ctl: mountVolume(row, () => ids()[0] || null, (_id, level) => opts.volume.set(ids(), level)) });
        }
      }
      place();
    }
    for (const b of buttons()) {
      const k = b.dataset.ptRoom;
      const on = k === sel;
      const wait = sending === k;
      const bad = failed === k;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.classList.toggle('busy', wait);
      b.classList.toggle('bad', bad);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on || (!sel && b === list.querySelector('.po')) ? 0 : -1;
      const meta = rooms.find(([key]) => key === k)[2];
      const off = !!sending || !!busy || !!(meta && meta.off);
      if (b.disabled !== off) b.disabled = off;
      const st = wait ? 'Starting…' : bad ? 'Failed' : '';
      const node = b.querySelector('.st');
      if (node.textContent !== st) node.textContent = st;
    }
    for (const [key, { row, ctl }] of sliders) {
      const info = opts.volume.info(key);
      const bar = row.querySelector('[data-vol]');
      const none = !info || info.hidden;
      if (bar.hidden !== none) bar.hidden = none;
      if (none) continue;
      ctl.disable(info.disabled);
      if (!info.disabled || info.level !== null) ctl.paint(info.level === null ? 0 : info.level);
    }
  }

  // Beside the button that opened it: right edges aligned, below it when there is room and above it when not, and always inside
  // the sheet.
  function place() {
    if (closed || opts.center || !opts.anchor || !opts.anchor.isConnected) return;
    const host = sheet.el.getBoundingClientRect();
    const a = opts.anchor.getBoundingClientRect();
    const w = Math.min(300, host.width - 2 * GAP);
    card.style.width = `${w}px`;
    const h = card.offsetHeight || 0;
    const left = Math.max(GAP, Math.min(a.right - host.left - w, host.width - w - GAP));
    const below = a.bottom - host.top + 6;
    const above = a.top - host.top - 6 - h;
    let top = below + h <= host.height - GAP ? below : above >= GAP ? above : Math.max(GAP, host.height - h - GAP);
    top = Math.max(GAP, top);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  function close() {
    if (closed) return true;
    closed = true;
    clearTimeout(failTimer);
    layer.remove();
    window.removeEventListener('resize', place);
    if (sheet.layer === layer) { sheet.layer = null; sheet.onEscape = null; }
    if (prevFocus && prevFocus.isConnected && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch { /* not focusable */ } }
    if (opts.onClose) opts.onClose();
    return true;
  }

  async function choose(room) {
    if (sending || opts.busy()) return;
    const was = sel;
    sel = room;
    failed = null;
    sending = room;
    paint(null, false);
    const ok = await opts.play(room);
    if (closed) return;
    sending = null;
    if (ok) { close(); return; }
    sel = opts.current && opts.current() || was;
    failed = room;
    clearTimeout(failTimer);
    failTimer = setTimeout(() => { failed = null; paint(null, opts.busy()); }, FAILED_MS);
    paint(null, opts.busy());
  }

  list.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-pt-room]');
    if (b && !b.disabled) choose(b.dataset.ptRoom);
  });
  list.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const all = buttons();
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    ev.preventDefault();
    const next = all[(at + (ev.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
    next.focus();
  });
  layer.addEventListener('click', (ev) => { if (ev.target === layer) close(); });

  sheet.el.append(layer);
  sheet.layer = layer;
  sheet.onEscape = close;
  paint(opts.list, opts.busy());
  place();
  window.addEventListener('resize', place);
  const first = list.querySelector('.on') || list.querySelector('.po');
  (first || card).focus({ preventScroll: true });
  requestAnimationFrame(() => layer.classList.add('in'));
  return { el: layer, paint, close };
}
