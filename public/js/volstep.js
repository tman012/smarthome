// Music volume as steps: a minus button, the number, and a plus button. An Alexa device runs 0 to 10 (Home Assistant's volume_level
// times ten, rounded) and each tap moves one. The Family Room is the Denon receiver: it shows its level in dB, the way the receiver's
// own display does (the denonavr integration maps HA's 0..1 level to dB as level * 100 - 80), and each tap moves exactly 1 dB, capped
// at 0 dB. Rapid taps add up on the number on screen and one volume_set with the final value goes out after a short quiet.
import { get } from './store.js';
import * as C from './controls.js';
import { AUDIO_DENON } from './layout.js';

export const DB_MAX = 0;
export const DB_MIN = -80;
export const ALEXA_MAX = 10;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const isReceiver = (id) => id === AUDIO_DENON;
// The receiver's volume in dB, to the half dB it keeps.
export const dbOf = (level) => Math.round((level * 100 - 80) * 2) / 2;
export const levelOfDb = (db) => Math.round(((db + 80) / 100) * 1000) / 1000;
export const alexaOf = (level) => clamp(Math.round(level * 10), 0, ALEXA_MAX);

// -> { text, lo, hi } for an entity view, null when it has no volume to show. lo and hi say whether a step down or up is possible.
export function readout(view) {
  if (!view) return null;
  const level = num(view.attrs && view.attrs.volume_level);
  if (level === null) return { text: '–', lo: false, hi: false };
  if (isReceiver(view.id)) {
    const db = dbOf(level);
    return { text: `${db} dB`, lo: db > DB_MIN, hi: db < DB_MAX };
  }
  const n = alexaOf(level);
  return { text: String(n), lo: n > 0, hi: n < ALEXA_MAX };
}

// The level one step from this view, or null when it cannot move that way.
export function nextLevel(view, dir) {
  const r = readout(view);
  if (!r || (dir > 0 ? !r.hi : !r.lo)) return null;
  const level = view.attrs.volume_level;
  if (isReceiver(view.id)) return levelOfDb(clamp(dbOf(level) + (dir > 0 ? 1 : -1), DB_MIN, DB_MAX));
  return (alexaOf(level) + (dir > 0 ? 1 : -1)) / 10;
}

export const stepperHtml = (cls = '') => `<div class="vs${cls ? ` ${cls}` : ''}" data-vol role="group" aria-label="Volume"><button type="button" class="vs-b" data-vs="-1" aria-label="Volume down"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button><span class="vs-n" aria-live="polite"></span><button type="button" class="vs-b" data-vs="1" aria-label="Volume up"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div>`;

// Wires the stepper inside `row`. `target()` is the id it moves now (or null); `set(id, level)` sends it (default: the audio endpoint,
// debounced). `paint()` shows the number from the entity as the page has it, taps included, until Home Assistant reports.
export function mountStepper(row, target, set = C.setAudioStep) {
  const el = row.matches && row.matches('[data-vol]') ? row : row.querySelector('[data-vol]');
  if (!el) return null;
  const [down, up] = el.querySelectorAll('.vs-b');
  const out = el.querySelector('.vs-n');
  let disabled = false;
  const idOf = () => (typeof target === 'function' ? target() : target);
  function paint() {
    const id = idOf();
    const r = id ? readout(get(id)) : null;
    const text = r ? r.text : '–';
    if (out.textContent !== text) out.textContent = text;
    const noDown = disabled || !r || !r.lo;
    const noUp = disabled || !r || !r.hi;
    if (down.disabled !== noDown) down.disabled = noDown;
    if (up.disabled !== noUp) up.disabled = noUp;
  }
  function tap(dir) {
    if (disabled) return;
    const id = idOf();
    if (!id) return;
    const level = nextLevel(get(id), dir);
    if (level === null) return;
    set(id, level);
    paint();
  }
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('.vs-b');
    if (b && !b.disabled) tap(Number(b.dataset.vs));
  });
  el.addEventListener('keydown', (ev) => {
    const d = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -1 : 0;
    if (!d) return;
    ev.preventDefault();
    tap(d);
  });
  function disable(on) {
    on = !!on;
    if (on === disabled) return;
    disabled = on;
    el.classList.toggle('dis', on);
    el.setAttribute('aria-disabled', String(on));
    paint();
  }
  return { paint, disable, el };
}
