// The popups behind the Lights, Fans and Speakers & TVs pills. Rows are built once and patched in place from their own
// entity; a row stays until the popup closes even after its device turns off, so it can be turned back on.
import { get, subscribe, store, bulkOff } from './store.js';
import { esc, clamp } from './util.js';
import { openSheet, sheetHeader, paintToggle, svg, backRow, bindBack } from './sheet.js';
import * as A from './actions.js';
import * as C from './controls.js';
import { onList, listablePlayers, nowText } from './summary.js';

const TITLE = { lights: 'Lights', fans: 'Fans', media: 'Speakers & TVs' };
const DOMAIN = { lights: 'light', fans: 'fan' };

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

const toggleRow = (v) => `<div class="lr" data-id="${esc(v.id)}"><span class="ln"></span><button type="button" class="tgl sm" data-power role="switch" aria-checked="false"><span class="kb"></span></button></div>`;

const mediaRow = (v) => {
  const caps = v.attrs.caps || {};
  return `<div class="lr mr" data-id="${esc(v.id)}"><span class="ln"></span><span class="lm" hidden></span><div class="mc">${caps.pause ? `<button type="button" class="pp" data-pp aria-label="Play or pause"></button>` : ''}${caps.volume ? '<div class="hs" data-vol role="slider" tabindex="0" aria-label="Volume" aria-valuemin="0" aria-valuemax="100"><div class="hf"></div></div>' : ''}</div></div>`;
};

// `id` is an entity id, or a function returning the current one for a slider that follows a changing target.
export function mountVolume(row, target, set = C.setVolume) {
  const idOf = () => (typeof target === 'function' ? target() : target);
  const bar = row.querySelector('[data-vol]');
  if (!bar) return null;
  const fill = bar.firstChild;
  let dragging = false;
  let disabled = false;
  const show = (p) => { fill.style.width = `${p}%`; bar.setAttribute('aria-valuenow', String(p)); };
  const at = (e) => {
    const r = bar.getBoundingClientRect();
    const p = Math.round(clamp(((e.clientX - r.left) / r.width) * 100, 0, 100));
    show(p);
    const id = idOf();
    if (id) set(id, p / 100);
  };
  bar.addEventListener('pointerdown', (e) => { if (e.button || disabled) return; dragging = true; bar.setPointerCapture(e.pointerId); bar.classList.add('drag'); at(e); });
  bar.addEventListener('pointermove', (e) => { if (dragging) at(e); });
  const end = () => { dragging = false; bar.classList.remove('drag'); };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
  bar.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!d || disabled) return;
    e.preventDefault();
    const id = idOf();
    if (!id) return;
    const v = get(id);
    const cur = Math.round(Number((v && v.attrs.volume_level) || 0) * 100);
    const p = clamp(cur + d * 5, 0, 100);
    show(p);
    set(id, p / 100);
  });
  const disable = (on) => {
    on = !!on;
    if (on === disabled) return;
    disabled = on;
    dragging = false;
    bar.classList.toggle('dis', on);
    bar.setAttribute('aria-disabled', String(on));
    bar.tabIndex = on ? -1 : 0;
  };
  return { paint: (p) => { if (!dragging) show(p); }, disable };
}

export function openList(kind) {
  const media = kind === 'media';
  const domain = DOMAIN[kind];
  const entities = () => store.entities;
  const wanted = () => (media ? listablePlayers(entities()) : onList(entities(), domain));
  const html = `
    ${backRow(TITLE[kind])}
    ${media ? '' : '<div class="lt-top"><button type="button" class="pill-btn" data-alloff>All Off</button></div>'}
    <div class="ls" data-rows></div>`;
  let timer = 0;
  const sheet = openSheet({ cls: 'list', label: TITLE[kind], html, page: true, onClose: () => { off(); clearTimeout(timer); } });
  const el = sheet.el;
  bindBack(sheet);
  const rowsEl = el.querySelector('[data-rows]');
  const rows = new Map();

  function addRow(v) {
    const tmp = document.createElement('div');
    tmp.innerHTML = media ? mediaRow(v) : toggleRow(v);
    const row = tmp.firstChild;
    row._vol = media ? mountVolume(row, v.id) : null;
    rows.set(v.id, row);
    rowsEl.append(row);
  }

  function paintRow(id) {
    const row = rows.get(id);
    const v = get(id);
    if (!row || !v) return;
    setText(row.querySelector('.ln'), v.name);
    if (media) {
      const lm = row.querySelector('.lm');
      const now = nowText(v);
      setText(lm, now);
      if (lm.hidden === !!now) lm.hidden = !now;
      const pp = row.querySelector('[data-pp]');
      if (pp) {
        const playing = v.state === 'playing';
        const mark = playing ? 'pause' : 'play';
        if (pp.dataset.m !== mark) { pp.dataset.m = mark; pp.innerHTML = svg(mark, 22); }
        pp.disabled = v.state === 'unavailable';
      }
      if (row._vol) row._vol.paint(Math.round(Number(v.attrs.volume_level || 0) * 100));
    } else {
      const sw = row.querySelector('[data-power]');
      sw.setAttribute('aria-label', v.name);
      paintToggle(sw, v.state === 'on', v.state === 'unavailable');
    }
  }

  function paint() {
    for (const v of wanted()) if (!rows.has(v.id)) addRow(v);
    for (const id of [...rows.keys()]) {
      const v = get(id);
      if (!v || v.state === 'unavailable') { rows.get(id).remove(); rows.delete(id); } else paintRow(id);
    }
    const all = el.querySelector('[data-alloff]');
    if (all) all.disabled = !onList(entities(), domain).length;
  }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const row = b.closest('.lr');
    const v = row && get(row.dataset.id);
    if (b.matches('[data-alloff]')) {
      const ids = onList(entities(), domain).map((x) => x.id);
      if (!ids.length || timer) return;
      b.disabled = true;
      timer = setTimeout(() => { timer = 0; paint(); }, 1200);
      bulkOff(kind, ids);
    } else if (b.matches('[data-power]') && v) A.toggle(v);
    else if (b.matches('[data-pp]') && v) C.playPause(v);
  });

  const off = subscribe((type, id) => {
    if (type === 'snapshot') { paint(); return; }
    if (type !== 'entity') return;
    if (rows.has(id) && get(id) && get(id).state !== 'unavailable') { paintRow(id); const all = el.querySelector('[data-alloff]'); if (all && !timer) all.disabled = !onList(entities(), domain).length; return; }
    const v = get(id);
    if (v && (media ? v.domain === 'media_player' : v.domain === domain)) paint();
  });
  paint();
  return sheet;
}
