// The Security popup: the front door and driveway cameras, then every lock and alarm panel Home Assistant has. A lock or an
// alarm button asks for a second tap ("Confirm") before it sends anything. When the device wants a code, the tap opens a keypad
// instead; the code lives in this closure while the keypad is open, goes to the server in the one request and is wiped, never
// written to storage, the page or the console.
import { store, subscribe, withOverlays, securityPost } from './store.js';
import { esc, ms } from './util.js';
import { openSheet, sheetHeader, svg } from './sheet.js';
import { SECURITY_CAMERAS, pickCameras, cameraLabel } from './layout.js';
import { locksOf, alarmsOf, alarmText, lockText } from './summary.js';
import { openCamera } from './cameras.js';

const CONFIRM_MS = 4000;
const STILL_MS = 3000;
const DEAD = (v) => v.state === 'unavailable' || v.state === 'unknown';
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

const ARM = [['arm_home', 'Arm Home', 'home'], ['arm_away', 'Arm Away', 'away'], ['arm_night', 'Arm Night', 'night']];

// Which buttons a device offers right now: [{ action, label }].
export function actionsFor(v) {
  if (DEAD(v)) return [];
  if (v.domain === 'lock') return v.state === 'locked' ? [{ action: 'unlock', label: 'Unlock' }] : [{ action: 'lock', label: 'Lock' }];
  const caps = (v.attrs && v.attrs.caps) || {};
  if (v.state === 'disarmed') return ARM.filter(([, , c]) => caps[c]).map(([action, label]) => ({ action, label }));
  return [{ action: 'disarm', label: 'Disarm' }];
}

// A code is needed when the device says it wants one; arming only if it says arming needs it too.
export function needsCode(v, action) {
  const a = v.attrs || {};
  if (!a.code_format) return false;
  if (v.domain === 'alarm_control_panel' && action !== 'disarm' && a.code_arm_required === false) return false;
  return true;
}

const camTile = (id, name) => `<button type="button" class="sc-cam nocam" data-cam="${esc(id)}" aria-label="${esc(`${name} camera`)}"><img alt=""><span class="off">${ms('videocam_off', 40)}</span><span class="cn">${esc(name)}</span></button>`;

const row = (v) => `<div class="sc-row" data-dev="${esc(v.id)}"><div class="sc-tx"><b class="sc-nm"></b><span class="sc-st"></span></div><div class="sc-acts" data-acts></div></div>`;

export function openSecurity() {
  const cams = pickCameras(SECURITY_CAMERAS, store.entities);
  const ents0 = withOverlays();
  const devices = () => [...locksOf(withOverlays()), ...alarmsOf(withOverlays())];
  const html = `
    ${sheetHeader('Security')}
    <div class="sc-body">
      ${cams.length ? `<div class="sc-cams">${cams.map((id) => camTile(id, cameraLabel(ents0[id].name))).join('')}</div>` : ''}
      <div class="sc-devs" data-devs></div>
    </div>`;
  let timer = 0; let pad = null; let armed = null; let armTimer = 0; let closed = false;
  const sheet = openSheet({ cls: 'security', label: 'Security', html, onClose: () => { closed = true; clearInterval(timer); clearTimeout(armTimer); wipe(); off(); } });
  const el = sheet.el;
  const devs = el.querySelector('[data-devs]');

  const stills = new Map();
  function refreshStill(tile) {
    const id = tile.dataset.cam;
    const img = new Image();
    img.onload = () => { if (closed || !img.naturalWidth) return; const shown = tile.querySelector('img'); shown.src = img.src; tile.classList.remove('nocam'); };
    img.src = `/api/camera/${id}?t=${Date.now()}`;
    stills.set(id, img);
  }
  const tiles = [...el.querySelectorAll('[data-cam]')];
  const tick = () => { for (const t of tiles) refreshStill(t); };
  if (tiles.length) { tick(); timer = setInterval(tick, STILL_MS); }

  function paintArmed() {
    for (const b of el.querySelectorAll('.sc-btn')) {
      const on = !!armed && armed.key === b.dataset.key;
      b.classList.toggle('confirm', on);
      const label = on ? 'Confirm' : b.dataset.label;
      setText(b, label);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  function disarmTap() { armed = null; clearTimeout(armTimer); paintArmed(); }

  function paint() {
    const list = devices();
    const ids = list.map((v) => v.id).join();
    if (devs.dataset.ids !== ids) {
      devs.dataset.ids = ids;
      devs.innerHTML = list.map(row).join('');
      for (const r of devs.children) setText(r.querySelector('.sc-nm'), (store.entities[r.dataset.dev] || {}).name || '');
    }
    for (const r of devs.children) {
      const v = list.find((x) => x.id === r.dataset.dev);
      if (!v) continue;
      setText(r.querySelector('.sc-st'), v.domain === 'lock' ? lockText(v) : alarmText(v));
      const acts = actionsFor(v);
      const sig = acts.map((a) => a.action).join();
      const box = r.querySelector('[data-acts]');
      if (box.dataset.sig !== sig) {
        box.dataset.sig = sig;
        box.innerHTML = acts.map((a) => `<button type="button" class="sc-btn" data-act="${a.action}" data-key="${esc(`${v.id}|${a.action}`)}" data-label="${esc(a.label)}">${esc(a.label)}</button>`).join('');
      }
    }
    paintArmed();
    if (pad && !pad.valid()) closePad();
  }

  function wipe() { if (pad) { pad.wipe(); } }

  function closePad() {
    if (!pad) return;
    pad.wipe();
    pad.layer.remove();
    el.classList.remove('padded');
    pad = null;
    sheet.layer = null;
    sheet.onEscape = null;
    el.focus({ preventScroll: true });
  }
  sheet.onEscape = () => { if (pad) { closePad(); return true; } return false; };

  function openPad(v, action, label) {
    const text = v.attrs.code_format === 'text';
    const layer = document.createElement('div');
    layer.className = 'sc-pad';
    layer.dataset.pad = '';
    layer.innerHTML = `
      <div class="sc-pad-in" role="group" aria-label="${esc(`${label} code`)}">
        <b class="sc-pt">${esc(label)}</b>
        ${text
    ? '<input type="password" class="sc-code" data-code autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="16" aria-label="Code">'
    : `<div class="sc-dots" data-dots aria-live="polite"></div>
        <div class="sc-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-key="${n}">${n}</button>`).join('')}<button type="button" data-back aria-label="Delete">${svg('backspace', 30)}</button><button type="button" data-key="0">0</button><button type="button" class="go" data-enter aria-label="Confirm">${svg('check', 32)}</button></div>`}
        ${text ? '<button type="button" class="sc-btn go" data-enter>Confirm</button>' : ''}
        <button type="button" class="sc-cancel" data-cancel>Cancel</button>
      </div>`;
    el.append(layer);
    el.classList.add('padded');
    let code = '';
    let busy = false;
    const input = layer.querySelector('[data-code]');
    const dots = layer.querySelector('[data-dots]');
    const showDots = () => { if (dots) dots.innerHTML = Array.from({ length: Math.max(4, code.length) }, (_, i) => `<i class="${i < code.length ? 'f' : ''}"></i>`).join(''); };
    showDots();
    const state = {
      layer, valid: () => { const cur = withOverlays()[v.id]; return !!cur && !DEAD(cur); },
      wipe() { code = ''; if (input) input.value = ''; showDots(); },
    };
    const submit = async () => {
      const value = input ? input.value : code;
      if (!value || busy) return;
      busy = true; layer.classList.add('busy');
      const ok = await securityPost({ action, entity: v.id, code: value });
      busy = false; layer.classList.remove('busy');
      state.wipe();
      if (ok) { if (pad === state) closePad(); return; }
      layer.classList.remove('err'); void layer.offsetWidth; layer.classList.add('err');
    };
    layer.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || busy) return;
      if (b.dataset.key !== undefined && code.length < 12) { code += b.dataset.key; showDots(); }
      else if (b.matches('[data-back]')) { code = code.slice(0, -1); showDots(); }
      else if (b.matches('[data-enter]')) submit();
      else if (b.matches('[data-cancel]')) closePad();
    });
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); return; }
      if (input) return;
      if (/^[0-9]$/.test(e.key) && code.length < 12) { code += e.key; showDots(); } else if (e.key === 'Backspace') { code = code.slice(0, -1); showDots(); }
    });
    layer.tabIndex = -1;
    pad = state;
    sheet.layer = layer;
    (input || layer).focus({ preventScroll: true });
  }

  el.addEventListener('click', (e) => {
    const cam = e.target.closest('[data-cam]');
    if (cam) { openCamera(cam.dataset.cam); return; }
    const b = e.target.closest('.sc-btn');
    if (!b || !b.dataset.act || pad) return;
    const r = b.closest('[data-dev]');
    const v = withOverlays()[r.dataset.dev];
    if (!v || DEAD(v)) return;
    const action = b.dataset.act;
    if (needsCode(v, action)) { disarmTap(); openPad(v, action, `${b.dataset.label}`); return; }
    if (!armed || armed.key !== b.dataset.key) {
      armed = { key: b.dataset.key };
      clearTimeout(armTimer);
      armTimer = setTimeout(disarmTap, CONFIRM_MS);
      paintArmed();
      return;
    }
    disarmTap();
    securityPost({ action, entity: v.id });
  });

  const off = subscribe((type, eid) => { if (type === 'snapshot' || (eid && (eid.startsWith('lock.') || eid.startsWith('alarm_control_panel.')))) paint(); });
  paint();
  return sheet;
}
