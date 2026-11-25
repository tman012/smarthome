// Menus that sit on top of the Music popup: the ⋯ actions, Add to Playlist, a name field, and a confirm.
// Confirmation, name and pickers are centered; a tap outside or Escape closes them. No helper text.
import { esc } from './util.js';

const GAP = 8;

function mount(sheet, { cls = '', label, html, center = true, onClose }) {
  const layer = document.createElement('div');
  layer.className = `pt${center ? ' center' : ''} am${cls ? ` ${cls}` : ''}`;
  layer.dataset.am = '';
  layer.innerHTML = `<div class="pt-card am-card" role="dialog" aria-modal="true" aria-label="${esc(label)}" tabindex="-1">${html}</div>`;
  const card = layer.querySelector('.am-card');
  const prevFocus = document.activeElement;
  let closed = false;

  function close() {
    if (closed) return true;
    closed = true;
    layer.remove();
    window.removeEventListener('resize', place);
    if (sheet.layer === layer) { sheet.layer = null; sheet.onEscape = null; }
    if (prevFocus && prevFocus.isConnected && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch { /* not focusable */ } }
    if (onClose) onClose();
    return true;
  }

  function place() {
    if (closed || center) return;
    const host = sheet.el.getBoundingClientRect();
    const a = layer._anchor && layer._anchor.isConnected ? layer._anchor.getBoundingClientRect() : null;
    const w = Math.min(300, host.width - 2 * GAP);
    card.style.width = `${w}px`;
    const h = card.offsetHeight || 0;
    if (!a) {
      card.style.left = `${Math.round((host.width - w) / 2)}px`;
      card.style.top = `${Math.round(Math.max(GAP, (host.height - h) / 2))}px`;
      return;
    }
    const left = Math.max(GAP, Math.min(a.right - host.left - w, host.width - w - GAP));
    const below = a.bottom - host.top + 6;
    const above = a.top - host.top - 6 - h;
    let top = below + h <= host.height - GAP ? below : above >= GAP ? above : Math.max(GAP, host.height - h - GAP);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(Math.max(GAP, top))}px`;
  }

  layer.addEventListener('click', (ev) => { if (ev.target === layer) close(); });
  sheet.el.append(layer);
  sheet.layer = layer;
  sheet.onEscape = close;
  requestAnimationFrame(() => layer.classList.add('in'));
  return { layer, card, close, place, closed: () => closed };
}

function listHtml(title, items) {
  const head = title ? `<div class="ph">${esc(title)}</div>` : '';
  const rows = items.map((it) => `<button type="button" class="po${it.danger ? ' am-danger' : ''}" data-act="${esc(it.id)}"${it.disabled ? ' disabled' : ''}><span class="pn">${esc(it.label)}</span></button>`).join('');
  return `${head}<div class="pt-list" data-am-list>${rows}</div>`;
}

// opts: { title?, items: [{ id, label, danger?, disabled? }], anchor?, center?, onPick(id), onClose() }
export function openActions(sheet, opts) {
  const items = (opts.items || []).filter((it) => it && it.id && it.label);
  const center = opts.center !== false && !opts.anchor;
  const ui = mount(sheet, { label: opts.title || 'Actions', html: listHtml(opts.title || '', items), center, onClose: opts.onClose });
  ui.layer._anchor = opts.anchor || null;
  ui.place();
  window.addEventListener('resize', ui.place);
  ui.layer.querySelector('[data-am-list]').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const id = b.dataset.act;
    ui.close();
    if (opts.onPick) opts.onPick(id);
  });
  const first = ui.layer.querySelector('[data-act]:not([disabled])');
  (first || ui.card).focus({ preventScroll: true });
  return { close: ui.close };
}

// Centered confirm: title, Cancel and a confirm button. opts: { title, confirm, danger?, onOk(), onClose() }
export function openConfirm(sheet, opts) {
  const html = `<div class="ph">${esc(opts.title)}</div>
    <div class="am-btns"><button type="button" class="po" data-am-cancel>Cancel</button><button type="button" class="po${opts.danger ? ' am-danger' : ''} on" data-am-ok>${esc(opts.confirm)}</button></div>`;
  const ui = mount(sheet, { cls: 'am-ask', label: opts.title, html, center: true, onClose: opts.onClose });
  ui.layer.querySelector('[data-am-cancel]').addEventListener('click', () => ui.close());
  ui.layer.querySelector('[data-am-ok]').addEventListener('click', () => { const fn = opts.onOk; ui.close(); if (fn) fn(); });
  ui.layer.querySelector('[data-am-ok]').focus({ preventScroll: true });
  return { close: ui.close };
}

// Centered name field: title, input, Cancel and a confirm button. opts: { title, value?, confirm, placeholder?, maxlength?, onOk(name), onClose() }
export function openName(sheet, opts) {
  const max = Number(opts.maxlength) > 0 ? Number(opts.maxlength) : 80;
  const html = `<div class="ph">${esc(opts.title)}</div>
    <input type="text" class="am-name" data-am-name value="${esc(opts.value || '')}" maxlength="${max}"${opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : ''} autocomplete="off" spellcheck="false">
    <div class="am-btns"><button type="button" class="po" data-am-cancel>Cancel</button><button type="button" class="po on" data-am-ok>${esc(opts.confirm)}</button></div>`;
  const ui = mount(sheet, { cls: 'am-ask', label: opts.title, html, center: true, onClose: opts.onClose });
  const input = ui.layer.querySelector('[data-am-name]');
  const ok = ui.layer.querySelector('[data-am-ok]');
  const send = () => {
    const name = String(input.value || '').replace(/\s+/g, ' ').trim();
    if (!name) { input.focus(); return; }
    const fn = opts.onOk;
    ui.close();
    if (fn) fn(name);
  };
  ui.layer.querySelector('[data-am-cancel]').addEventListener('click', () => ui.close());
  ok.addEventListener('click', send);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); send(); } });
  input.focus({ preventScroll: true });
  input.select();
  return { close: ui.close };
}

// Centered picker of labeled rows, optional leading action. opts: { title, items: [{ id, label }], leading?: { id, label }, onPick(id), onClose() }
export function openPick(sheet, opts) {
  const leading = opts.leading ? [opts.leading] : [];
  const items = [...leading, ...(opts.items || [])];
  const ui = mount(sheet, { label: opts.title, html: listHtml(opts.title, items), center: true, onClose: opts.onClose });
  ui.layer.querySelector('[data-am-list]').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const id = b.dataset.act;
    ui.close();
    if (opts.onPick) opts.onPick(id);
  });
  const first = ui.layer.querySelector('[data-act]');
  (first || ui.card).focus({ preventScroll: true });
  return { close: ui.close };
}
