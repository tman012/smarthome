// Smart Home Mobile Module:
// - Rooms (photo grid with live temp, lights-on count, quick toggle) + Room Detail (lights + RGB/CT swatches,
//   fans, vacuums, covers, switches, Denon AVR receiver controls, sensors)
// - Climate (mobile thermal glass cards with stepper, range support, Heat/Cool/Auto/Off/Eco/Fan)
// - Cameras & Security (live stills + fullscreen WebRTC/HLS live stream viewer + Locks & Alarm PIN)
// - TVs & Mobile TV Remote (room list + one-handed D-Pad, volume, media, app launcher)
// - 3D Printer (Bambu P1S live camera, progress, temps, Pause/Resume/Stop/Light)
// - Christmas Lights (Indoor/Outdoor masters, WLED presets, individual switches)
import { store, withOverlays, call, servicePost, securityPost } from '../store.js';
import { toggle } from '../actions.js';
import { lightState, setBrightness, setColor, setColorTemp, COLOR_SWATCHES, temperatureSwatches, kelvinCss, hsCss, fanState, setFanPercentage } from '../controls.js';
import { pickerKind } from '../alllights-model.js';
import { stripRoom } from '../rooms.js';
import { roomPhotoUrl } from '../room-photos.js';
import { rowKind, vacuumView, VACUUM_SERVICES, VACUUM_OPTIMISTIC, valueText, climateText as climateRowText, mediaText, coverText, roomTemp } from '../room-rows.js';
import { CLIMATE_PILLS, homeCameras, cameraLabel } from '../layout.js';
import { findClimate, locksOf, alarmsOf, lockText, alarmText } from '../summary.js';
import * as D from '../dial.js';
import { createPlayer } from '../camstream.js';
import { CANDIDATES, PRESET_ENTITY, PRIMARY, isProjectorSwitch, projectorAction, masterAction } from '../xmas-model.js';
import { esc, clamp } from '../util.js';
import { IC } from './icons.js';

const SUBS = [
  { key: 'rooms', label: 'Rooms', icon: () => IC.bulb(15) },
  { key: 'climate', label: 'Climate', icon: () => IC.climate(15) },
  { key: 'cameras', label: 'Cameras', icon: () => IC.camera(15) },
  { key: 'tvs', label: 'TV Remote', icon: () => IC.remote(15) },
  { key: 'printer', label: '3D Printer', icon: () => IC.printer(15) },
  { key: 'xmas', label: 'Holiday', icon: () => IC.xmas(15) },
];

let cleanupFns = [];
let allOffArmed = false;
let allOffTimer = 0;
let activeRoomKey = '';
let climateDraft = new Map(); // id -> { target, low, high, timer }
let tvListCache = null;
let selectedTvRoom = '';
let tvCtrlState = null;

export function unmountSmartHome() {
  for (const fn of cleanupFns) { try { fn(); } catch { /* ignore */ } }
  cleanupFns = [];
  allOffArmed = false;
  clearTimeout(allOffTimer);
}

const isLightId = (id) => /^(light|switch)\./.test(String(id || ''));
const isOn = (id, ents) => !!(ents && ents[id] && ents[id].state === 'on');

function prettyName(id, ents, room, fallback = '') {
  const v = ents && ents[id];
  const raw = fallback || (v && (v.full || v.fname || v.name)) || String(id || '').replace(/^[a-z_]+\./, '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
  return stripRoom(raw, room && room.name, room && room.area);
}

function roomMembers(room, ents) {
  const m = room && room.whole && Array.isArray(room.whole.members) && room.whole.members.length
    ? room.whole.members
    : ((room && room.switches) || []).map((s) => s.entity || s.id);
  return m.filter((id) => isLightId(id) && ents[id]);
}

function roomCounts(room, ents) {
  const ids = roomMembers(room, ents);
  return { on: ids.filter((id) => isOn(id, ents)).length, all: ids.length, ids };
}

function dimmableIds(room, ents) {
  return roomMembers(room, ents).filter((id) => {
    const v = ents[id];
    if (!v || v.domain !== 'light') return false;
    const k = pickerKind(v);
    return k === 'bri' || k === 'full' || lightState(v).dim;
  });
}

function subNavHtml(sub) {
  return `<div class="m-top">
    <div class="m-top-l"><button type="button" class="m-icon-btn" data-sh-home aria-label="Back to Home">${IC.back(20)}</button><h1 class="m-top-title">Smart Home</h1></div>
  </div>
  <div class="m-chips" role="tablist">${SUBS.map((s) => `<button type="button" class="m-chip${sub === s.key ? ' on' : ''}" data-sh-sub="${s.key}" role="tab" aria-selected="${sub === s.key}">${s.icon()}<span>${s.label}</span></button>`).join('')}</div>`;
}

// ---------- ROOMS LIST ----------
function paintRoomsList(stage, ctx) {
  const ents = withOverlays();
  const rooms = ctx.getRooms();
  const allLightIds = new Set();
  for (const r of rooms) for (const id of roomMembers(r, ents)) allLightIds.add(id);
  const totalOn = [...allLightIds].filter((id) => isOn(id, ents)).length;

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('rooms')}
    <div class="sh-summary">
      <div class="sh-summary-l">
        ${IC.bulb(22)}
        <div>
          <b>${totalOn ? `${totalOn} ${totalOn === 1 ? 'light' : 'lights'} on` : 'All lights are off'}</b>
          <small>${rooms.length} rooms configured</small>
        </div>
      </div>
      ${totalOn ? `<button type="button" class="sh-alloff${allOffArmed ? ' confirm' : ''}" data-all-off>${allOffArmed ? 'Tap to Confirm' : 'All Off'}</button>` : ''}
    </div>
    <div class="sh-rooms">
      ${rooms.map((r) => {
        const c = roomCounts(r, ents);
        const on = c.on > 0;
        const photo = roomPhotoUrl(r);
        const rt = roomTemp(r.config, ents, r.name);
        return `<div class="sh-room${on ? ' on' : ''}" data-open-room="${esc(r.key)}" role="button" tabindex="0">
          ${photo ? `<span class="sh-room-bg" style="background-image:url('${esc(photo)}')"></span>` : ''}
          <div class="sh-room-top">
            ${rt ? `<span class="sh-room-temp">${esc(rt.text)}°</span>` : '<span></span>'}
            ${c.all ? `<button type="button" class="sh-room-pwr${on ? ' on' : ''}" data-room-pwr="${esc(r.key)}" aria-label="Toggle ${esc(r.name)} lights">${IC.power(15)}</button>` : ''}
          </div>
          <div class="sh-room-foot">
            <span class="sh-room-name">${esc(r.name)}</span>
            <span class="sh-room-meta${on ? ' lit' : ''}">${on ? `${c.on} of ${c.all} on` : c.all ? 'Off' : 'Tap to view'}</span>
          </div>
        </div>`;
      }).join('')}
    </div>
  </div>`;

  wireShell(stage, ctx);
  stage.querySelector('[data-sh-root]').addEventListener('click', async (e) => {
    const ao = e.target.closest('[data-all-off]');
    if (ao) {
      ctx.haptic(10);
      if (!allOffArmed) {
        allOffArmed = true;
        clearTimeout(allOffTimer);
        allOffTimer = setTimeout(() => { allOffArmed = false; if (ctx.route.tab === 'smarthome') paintRoomsList(stage, ctx); }, 4000);
        paintRoomsList(stage, ctx);
        return;
      }
      allOffArmed = false;
      clearTimeout(allOffTimer);
      await fetch('/api/off', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: 'lights' }), credentials: 'same-origin' }).catch(() => {});
      ctx.toast('Turning off all lights');
      return;
    }
    const pwr = e.target.closest('[data-room-pwr]');
    if (pwr) {
      e.stopPropagation();
      ctx.haptic(8);
      const r = rooms.find((x) => x.key === pwr.dataset.roomPwr);
      if (!r) return;
      const c = roomCounts(r, ents);
      const wantOn = c.on === 0;
      const svc = wantOn ? 'turn_on' : 'turn_off';
      for (const id of c.ids) call(id, id.split('.')[0], svc, {}, { state: wantOn ? 'on' : 'off' });
      return;
    }
    const card = e.target.closest('[data-open-room]');
    if (card) {
      ctx.haptic(6);
      activeRoomKey = card.dataset.openRoom;
      ctx.go('smarthome', 'room', { key: activeRoomKey });
    }
  });
}

// ---------- ROOM DETAIL (Mobile-native replacement for tablet photo hotspots + drawer) ----------
function lightControlHtml(id, label, ents) {
  const v = ents[id];
  const st = v && v.domain === 'light' ? lightState(v) : { on: isOn(id, ents), dim: false, color: false, ct: false, pct: 0 };
  const lit = !!st.on;
  const kind = pickerKind(v);
  const dim = !!v && v.domain === 'light' && (kind === 'bri' || kind === 'full' || st.dim);
  const pct = lit ? Math.max(1, st.pct || 100) : 0;
  const status = !v ? 'Unavailable' : !lit ? 'Off' : dim ? `${pct}%` : 'On';
  const hasColor = !!v && v.domain === 'light' && (st.color || st.ct);
  const swatches = hasColor && lit
    ? `<div class="m-swatches">${(st.ct ? temperatureSwatches(v.attrs || {}, 4).map((k) => `<button type="button" class="m-swatch" data-ct="${esc(id)}" data-k="${k}" style="background:${kelvinCss(k)}" aria-label="${k}K"></button>`).join('') : '')}${st.color ? COLOR_SWATCHES.map(([h, s]) => `<button type="button" class="m-swatch" data-hs="${esc(id)}" data-h="${h}" data-s="${s}" style="background:${hsCss(h, s)}" aria-label="Color ${h}"></button>`).join('') : ''}</div>`
    : '';
  return `<div class="m-ctrl${lit ? ' on' : ''}" data-eid="${esc(id)}">
    <div class="m-ctrl-top">
      <div class="m-ctrl-info">
        <span class="m-ctrl-ico">${IC.bulb(20)}</span>
        <div class="m-ctrl-tx"><b>${esc(label)}</b><small data-val>${esc(status)}</small></div>
      </div>
      <button type="button" class="m-switch${lit ? ' on' : ''}" data-tog="${esc(id)}" aria-label="Toggle ${esc(label)}" aria-pressed="${lit}"${v ? '' : ' disabled'}><i></i></button>
    </div>
    ${dim ? `<div class="m-slider-wrap"><input type="range" class="m-range" min="1" max="100" value="${Math.max(1, pct)}" data-dim="${esc(id)}" aria-label="${esc(label)} brightness"><span class="m-range-val" data-rval>${lit ? `${pct}%` : 'Off'}</span></div>` : ''}
    ${swatches}
  </div>`;
}

function avrControlHtml(id, label, ents) {
  const v = ents[id];
  const a = (v && v.attrs) || {};
  const on = !!v && !['off', 'standby', 'unavailable', 'unknown'].includes(v.state);
  const denon = /denon|marantz/i.test(id) || a.device_class === 'receiver';
  const lvl = Number(a.volume_level) || 0;
  const pct = denon ? Math.round(Math.min(1, lvl / 0.8) * 100) : Math.round(lvl * 100);
  const volText = denon ? `${Math.round(lvl * 100 - 80)} dB` : `${pct}%`;
  const sources = Array.isArray(a.source_list) ? a.source_list : [];
  const modes = Array.isArray(a.sound_mode_list) ? a.sound_mode_list : [];
  return `<div class="m-ctrl${on ? ' on' : ''}">
    <div class="m-ctrl-top">
      <div class="m-ctrl-info">
        <span class="m-ctrl-ico">${IC.speaker(20)}</span>
        <div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(on ? ([a.source, a.sound_mode].filter(Boolean).join(' · ') || 'On') : 'Off')}</small></div>
      </div>
      <button type="button" class="m-switch blue${on ? ' on' : ''}" data-avr-pwr="${esc(id)}" aria-pressed="${on}"><i></i></button>
    </div>
    ${on ? `<div class="m-slider-wrap">
      <button type="button" class="m-act-btn${a.is_volume_muted ? ' on' : ''}" data-avr-mute="${esc(id)}" aria-label="Mute">${a.is_volume_muted ? IC.mute(16) : IC.vol(16)}</button>
      <input type="range" class="m-range cool" min="0" max="100" value="${pct}" data-avr-vol="${esc(id)}" data-denon="${denon ? '1' : '0'}" aria-label="${esc(label)} volume">
      <span class="m-range-val" data-rval>${esc(volText)}</span>
    </div>
    ${(sources.length || modes.length) ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:10px">
      ${sources.length ? `<select class="m-select" data-avr-src="${esc(id)}" aria-label="Input">${sources.map((s) => `<option value="${esc(s)}"${s === a.source ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` : ''}
      ${modes.length ? `<select class="m-select" data-avr-mode="${esc(id)}" aria-label="Sound mode">${modes.map((m) => `<option value="${esc(m)}"${m === a.sound_mode ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>` : ''}
    </div>` : ''}` : ''}
  </div>`;
}

function itemControlHtml(id, label, ents) {
  const v = ents[id];
  const kind = rowKind(id);
  if (kind === 'light') return lightControlHtml(id, label, ents);
  if (kind === 'fan') {
    const st = v ? fanState(v) : { on: false, speed: false, pct: 0, step: 1 };
    const pct = st.on ? Math.max(1, st.pct || 50) : 0;
    return `<div class="m-ctrl${st.on ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.fan(20)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${st.on ? (st.speed ? `${pct}%` : 'On') : 'Off'}</small></div></div>
        <button type="button" class="m-switch blue${st.on ? ' on' : ''}" data-tog="${esc(id)}" aria-pressed="${st.on}"><i></i></button>
      </div>
      ${st.speed ? `<div class="m-slider-wrap"><input type="range" class="m-range cool" min="1" max="100" step="${Math.max(1, Math.round(st.step || 1))}" value="${Math.max(1, pct)}" data-fan="${esc(id)}" aria-label="${esc(label)} speed"><span class="m-range-val" data-rval>${st.on ? `${pct}%` : 'Off'}</span></div>` : ''}
    </div>`;
  }
  if (kind === 'vacuum') {
    const vw = vacuumView(id, v, ents);
    return `<div class="m-ctrl${vw.cleaning ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.vacuum(20)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(vw.status)}</small></div></div>
        <div class="m-act-row">
          ${vw.primary ? `<button type="button" class="m-act-btn pri" data-svc="${esc(id)}|vacuum.${VACUUM_SERVICES[vw.primary]}|${VACUUM_OPTIMISTIC[vw.primary]}"${vw.canPrimary ? '' : ' disabled'}>${vw.primary === 'pause' ? IC.pause(15) : IC.play(15)}${vw.primary === 'pause' ? 'Pause' : 'Start'}</button>` : ''}
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|vacuum.${VACUUM_SERVICES.dock}|${VACUUM_OPTIMISTIC.dock}"${vw.canDock ? '' : ' disabled'} aria-label="Dock">${IC.dock(16)}</button>
        </div>
      </div>
    </div>`;
  }
  if (kind === 'cover') {
    const live = !!v && v.state !== 'unavailable';
    return `<div class="m-ctrl${v && v.state === 'open' ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.home(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(coverText(v))}</small></div></div>
        <div class="m-act-row">
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|cover.open_cover|open"${live ? '' : ' disabled'}>Open</button>
          <button type="button" class="m-act-btn" data-svc="${esc(id)}|cover.close_cover|closed"${live ? '' : ' disabled'}>Close</button>
        </div>
      </div>
    </div>`;
  }
  if (kind === 'media') {
    const a = (v && v.attrs) || {};
    if (/denon|marantz|avr/i.test(id) || a.device_class === 'receiver' || (Array.isArray(a.source_list) && a.source_list.length > 2)) {
      return avrControlHtml(id, label, ents);
    }
    const st = v ? v.state : '';
    return `<div class="m-ctrl${st === 'playing' ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.tv(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(mediaText(v))}</small></div></div>
        ${(st === 'playing' || st === 'paused') ? `<button type="button" class="m-act-btn pri" data-svc="${esc(id)}|media_player.media_play_pause|">${st === 'playing' ? IC.pause(15) : IC.play(15)}</button>` : ''}
      </div>
    </div>`;
  }
  if (kind === 'switch') {
    const lit = !!v && v.state === 'on';
    return `<div class="m-ctrl${lit ? ' on' : ''}">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.power(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${v ? (lit ? 'On' : 'Off') : 'Unavailable'}</small></div></div>
        <button type="button" class="m-switch${lit ? ' on' : ''}" data-tog="${esc(id)}" aria-pressed="${lit}"${v ? '' : ' disabled'}><i></i></button>
      </div>
    </div>`;
  }
  if (kind === 'run') {
    const svc = `${id.split('.')[0]}.${/^(button|input_button)\./.test(id) ? 'press' : 'turn_on'}`;
    return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.sparkle(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b></div></div><button type="button" class="m-act-btn pri" data-svc="${esc(id)}|${esc(svc)}|">Run</button></div></div>`;
  }
  if (kind === 'climate') {
    return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.climate(19)}</span><div class="m-ctrl-tx"><b>${esc(label)}</b><small>${esc(climateRowText(v))}</small></div></div><button type="button" class="m-act-btn" data-open-climate>Open</button></div></div>`;
  }
  return `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-info"><div class="m-ctrl-tx"><b>${esc(label)}</b></div></div><span style="font-weight:600;color:var(--m-accent)">${esc(valueText(v))}</span></div></div>`;
}

function paintRoomDetail(stage, ctx, key) {
  const ents = withOverlays();
  const rooms = ctx.getRooms();
  const room = rooms.find((r) => r.key === key) || rooms[0];
  if (!room) { paintRoomsList(stage, ctx); return; }
  const photo = roomPhotoUrl(room);
  const rt = roomTemp(room.config, ents, room.name);
  const c = roomCounts(room, ents);
  const dims = dimmableIds(room, ents);
  const avgBri = dims.length ? Math.round(dims.filter((id) => isOn(id, ents)).reduce((s, id) => s + (lightState(ents[id]).pct || 0), 0) / Math.max(1, dims.filter((id) => isOn(id, ents)).length)) : 0;

  // Gather all controls cleanly: Main lights, configured room items, plus any receiver/asset devices placed on the tablet photo
  const seen = new Set();
  const lightRows = [];
  for (const id of c.ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    lightRows.push(lightControlHtml(id, prettyName(id, ents, room), ents));
  }
  const extraRows = [];
  const cfgItems = (room.config && room.config.items) || [];
  for (const it of cfgItems) {
    if (!it || !it.id || seen.has(it.id)) continue;
    seen.add(it.id);
    extraRows.push(itemControlHtml(it.id, it.name || prettyName(it.id, ents, room), ents));
  }
  // Surface receiver/devices placed as photo assets on the tablet (like Denon AVR or Christmas tree)
  for (const a of (room.config && room.config.assets) || []) {
    if (!a || !a.entity || a.show === false || seen.has(a.entity) || !ents[a.entity]) continue;
    seen.add(a.entity);
    extraRows.push(itemControlHtml(a.entity, a.name || prettyName(a.entity, ents, room), ents));
  }
  // Surface fans from room switches if not yet included
  for (const sw of room.switches || []) {
    const id = sw.entity || sw.id;
    if (!id || seen.has(id) || !ents[id]) continue;
    seen.add(id);
    extraRows.push(itemControlHtml(id, sw.label || prettyName(id, ents, room), ents));
  }

  stage.innerHTML = `<div class="m-wrap" data-rd-root>
    <div class="rd-hero">
      ${photo ? `<div class="rd-hero-bg" style="background-image:url('${esc(photo)}')"></div>` : ''}
      <div class="rd-hero-top">
        <button type="button" class="m-icon-btn" data-rd-back aria-label="Back to Rooms" style="background:rgba(8,18,34,0.62)">${IC.back(20)}</button>
        ${rt ? `<button type="button" class="rd-temp-pill" data-open-climate>${esc(rt.text)}°</button>` : ''}
      </div>
      <div class="rd-hero-bot">
        <div>
          <h2>${esc(room.name)}</h2>
          <small>${c.on ? `${c.on} of ${c.all} lights on` : c.all ? 'All lights off' : 'Room controls'}</small>
        </div>
        ${c.all ? `<button type="button" class="m-switch${c.on > 0 ? ' on' : ''}" data-rd-all aria-label="All ${esc(room.name)} lights" aria-pressed="${c.on > 0}"><i></i></button>` : ''}
      </div>
    </div>

    ${dims.length > 1 ? `<div class="m-ctrl${c.on > 0 ? ' on' : ''}" style="margin-bottom:14px">
      <div class="m-ctrl-top">
        <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.bulb(20)}</span><div class="m-ctrl-tx"><b>All Room Lights</b><small>${c.on ? `${avgBri || 100}% brightness` : 'Off'}</small></div></div>
      </div>
      <div class="m-slider-wrap"><input type="range" class="m-range" min="1" max="100" value="${Math.max(1, avgBri)}" data-rd-bri aria-label="Room brightness"><span class="m-range-val" data-rval>${c.on ? `${avgBri || 100}%` : 'Off'}</span></div>
    </div>` : ''}

    ${lightRows.length ? `<div class="m-sec-h"><h2>Lights</h2></div><div class="m-list">${lightRows.join('')}</div>` : ''}
    ${extraRows.length ? `<div class="m-sec-h"><h2>Devices</h2></div><div class="m-list">${extraRows.join('')}</div>` : ''}
    ${(!lightRows.length && !extraRows.length) ? '<div class="m-empty">No devices configured in this room yet.</div>' : ''}
  </div>`;

  const root = stage.querySelector('[data-rd-root]');
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-rd-back]')) { ctx.go('smarthome', 'rooms'); return; }
    if (e.target.closest('[data-open-climate]')) { ctx.go('smarthome', 'climate'); return; }
    if (e.target.closest('[data-rd-all]')) {
      ctx.haptic(8);
      const wantOn = c.on === 0;
      const svc = wantOn ? 'turn_on' : 'turn_off';
      for (const id of c.ids) call(id, id.split('.')[0], svc, {}, { state: wantOn ? 'on' : 'off' });
      return;
    }
    const tog = e.target.closest('[data-tog]');
    if (tog) {
      ctx.haptic(8);
      const v = withOverlays()[tog.dataset.tog];
      if (v) toggle(v);
      return;
    }
    const ct = e.target.closest('[data-ct]');
    if (ct) { ctx.haptic(6); setColorTemp(ct.dataset.ct, Number(ct.dataset.k)); return; }
    const hs = e.target.closest('[data-hs]');
    if (hs) { ctx.haptic(6); setColor(hs.dataset.hs, [Number(hs.dataset.h), Number(hs.dataset.s)]); return; }
    const svcBtn = e.target.closest('[data-svc]');
    if (svcBtn) {
      ctx.haptic(8);
      const [id, fullSvc, optState] = svcBtn.dataset.svc.split('|');
      const [dom, srv] = fullSvc.split('.');
      call(id, dom, srv, {}, optState ? { state: optState } : {});
      return;
    }
    const avrPwr = e.target.closest('[data-avr-pwr]');
    if (avrPwr) {
      ctx.haptic(8);
      const id = avrPwr.dataset.avrPwr;
      const v = withOverlays()[id];
      const on = v && !['off', 'standby', 'unavailable', 'unknown'].includes(v.state);
      call(id, 'media_player', on ? 'turn_off' : 'turn_on', {}, { state: on ? 'off' : 'on' });
      return;
    }
    const avrMute = e.target.closest('[data-avr-mute]');
    if (avrMute) {
      ctx.haptic(6);
      const id = avrMute.dataset.avrMute;
      const v = withOverlays()[id];
      const m = !(v && v.attrs && v.attrs.is_volume_muted);
      call(id, 'media_player', 'volume_mute', { is_volume_muted: m }, { attrs: { is_volume_muted: m } });
    }
  });

  root.addEventListener('input', (e) => {
    const inp = e.target;
    if (inp.matches('input[type="range"]')) {
      const rv = inp.closest('.m-slider-wrap')?.querySelector('[data-rval]');
      if (rv) {
        if (inp.dataset.avrVol) {
          const p = Number(inp.value);
          rv.textContent = inp.dataset.denon === '1' ? `${Math.round((p / 100) * 80 - 80)} dB` : `${p}%`;
        } else {
          rv.textContent = `${inp.value}%`;
        }
      }
    }
  });

  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.dim) { setBrightness(el.dataset.dim, Number(el.value)); return; }
    if (el.dataset.rdBri !== undefined) {
      const p = Number(el.value);
      for (const id of dims) setBrightness(id, p);
      return;
    }
    if (el.dataset.fan) { setFanPercentage(el.dataset.fan, Number(el.value)); return; }
    if (el.dataset.avrVol) {
      const max = el.dataset.denon === '1' ? 0.8 : 1;
      const lvl = Math.round(((Number(el.value) / 100) * max) * 1000) / 1000;
      call(el.dataset.avrVol, 'media_player', 'volume_set', { volume_level: lvl }, { attrs: { volume_level: lvl } });
      return;
    }
    if (el.dataset.avrSrc) {
      call(el.dataset.avrSrc, 'media_player', 'select_source', { source: el.value }, { attrs: { source: el.value } });
      return;
    }
    if (el.dataset.avrMode) {
      call(el.dataset.avrMode, 'media_player', 'select_sound_mode', { sound_mode: el.value }, { attrs: { sound_mode: el.value } });
    }
  });
}

// ---------- CLIMATE (Mobile Thermal Cards) ----------
function paintClimate(stage, ctx) {
  const ents = withOverlays();
  const unit = (store.config && store.config.tempUnit) || '°F';
  const taken = [];
  const floors = [];
  for (const cfg of CLIMATE_PILLS) {
    const id = findClimate(ents, cfg, taken);
    if (id) { taken.push(id); floors.push({ id, name: cfg.name, v: ents[id] }); }
  }

  const fmt = (n) => (Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toFixed(1)) : '—');
  const MODE_META = {
    heat: { label: 'Heat', cls: 'heat', ico: IC.flame(14) },
    cool: { label: 'Cool', cls: 'cool', ico: IC.snow(14) },
    heat_cool: { label: 'Auto', cls: '', ico: IC.climate(14) },
    auto: { label: 'Auto', cls: '', ico: IC.climate(14) },
    off: { label: 'Off', cls: '', ico: IC.power(14) },
  };

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('climate')}
    ${floors.length ? `<div class="m-list">${floors.map((f) => {
      const s = D.thermoState(f.v, unit);
      const draft = climateDraft.get(f.id);
      const target = draft && draft.target != null ? draft.target : s.target;
      const low = draft && draft.low != null ? draft.low : s.low;
      const high = draft && draft.high != null ? draft.high : s.high;
      const tone = s.action === 'heating' || s.mode === 'heat' ? ' heat' : (s.action === 'cooling' || s.mode === 'cool' ? ' cool' : '');
      const statusTxt = s.dead ? 'Offline' : s.off ? 'Off' : s.action === 'heating' ? 'Heating' : s.action === 'cooling' ? 'Cooling' : (MODE_META[s.mode]?.label || s.mode);
      const modes = (s.modes || []).filter((m) => MODE_META[m]);
      const controls = s.off || s.dead
        ? `<div class="cl-dial"><div class="cl-readout"><div class="cl-target" style="opacity:.5">${s.dead ? '—' : 'Off'}</div><div class="cl-cur">Inside ${fmt(s.current)}°</div></div></div>`
        : s.range
          ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 12px">
              <div style="text-align:center;padding:10px;border-radius:16px;background:rgba(255,122,26,0.12);border:1px solid rgba(255,138,61,0.3)">
                <small style="font-size:11.5px;color:#FFB37A;font-weight:600">HEAT TO</small>
                <div style="font-size:32px;font-weight:600;margin:4px 0">${fmt(low)}°</div>
                <div style="display:flex;justify-content:center;gap:10px">
                  <button type="button" class="m-act-btn" data-cl-step="${esc(f.id)}|low|-1">${IC.minus(16)}</button>
                  <button type="button" class="m-act-btn" data-cl-step="${esc(f.id)}|low|1">${IC.plus(16)}</button>
                </div>
              </div>
              <div style="text-align:center;padding:10px;border-radius:16px;background:rgba(46,155,255,0.12);border:1px solid rgba(77,166,255,0.3)">
                <small style="font-size:11.5px;color:#8DD0FF;font-weight:600">COOL TO</small>
                <div style="font-size:32px;font-weight:600;margin:4px 0">${fmt(high)}°</div>
                <div style="display:flex;justify-content:center;gap:10px">
                  <button type="button" class="m-act-btn" data-cl-step="${esc(f.id)}|high|-1">${IC.minus(16)}</button>
                  <button type="button" class="m-act-btn" data-cl-step="${esc(f.id)}|high|1">${IC.plus(16)}</button>
                </div>
              </div>
            </div><div class="cl-cur" style="text-align:center;margin-bottom:10px">Inside ${fmt(s.current)}°${s.humidity != null ? ` · ${s.humidity}% humidity` : ''}</div>`
          : `<div class="cl-dial">
              <button type="button" class="cl-step" data-cl-step="${esc(f.id)}|target|-1" aria-label="Decrease temperature">${IC.minus(24)}</button>
              <div class="cl-readout">
                <div class="cl-target">${fmt(target)}°</div>
                <div class="cl-cur">Inside ${fmt(s.current)}°${s.humidity != null ? ` · ${s.humidity}% humidity` : ''}</div>
              </div>
              <button type="button" class="cl-step" data-cl-step="${esc(f.id)}|target|1" aria-label="Increase temperature">${IC.plus(24)}</button>
            </div>`;
      return `<section class="cl-card${tone}" data-cl-id="${esc(f.id)}">
        <div class="cl-head"><h3>${esc(f.name)}</h3><span class="cl-status">${esc(statusTxt)}</span></div>
        ${controls}
        <div class="cl-modes">${modes.map((m) => `<button type="button" class="cl-mode ${MODE_META[m].cls}${s.mode === m ? ' on' : ''}" data-cl-mode="${esc(f.id)}|${m}">${MODE_META[m].ico}<span>${MODE_META[m].label}</span></button>`).join('')}</div>
      </section>`;
    }).join('')}</div>` : '<div class="m-empty">No thermostats found in Home Assistant.</div>'}
  </div>`;

  wireShell(stage, ctx);
  stage.querySelector('[data-sh-root]').addEventListener('click', (e) => {
    const step = e.target.closest('[data-cl-step]');
    if (step) {
      ctx.haptic(8);
      const [id, which, dirStr] = step.dataset.clStep.split('|');
      const dir = Number(dirStr);
      const v = withOverlays()[id];
      if (!v) return;
      const s = D.thermoState(v, unit);
      const cur = climateDraft.get(id) || { target: s.target, low: s.low, high: s.high, timer: 0 };
      const delta = (s.step || 1) * dir;
      if (which === 'target') cur.target = clamp((cur.target ?? s.target ?? 70) + delta, s.min, s.max);
      else if (which === 'low') cur.low = clamp((cur.low ?? s.low ?? 66) + delta, s.min, (cur.high ?? s.high ?? 76) - (s.gap || 2));
      else if (which === 'high') cur.high = clamp((cur.high ?? s.high ?? 74) + delta, (cur.low ?? s.low ?? 64) + (s.gap || 2), s.max);
      clearTimeout(cur.timer);
      cur.timer = setTimeout(() => {
        climateDraft.delete(id);
        const latest = D.thermoState(withOverlays()[id] || v, unit);
        const a = D.setpointAction(latest, latest.range ? { low: cur.low, high: cur.high } : { target: cur.target });
        call(id, 'climate', a.service, a.data, a.optimistic, {
          mode: 'now',
          send: (d) => servicePost({ domain: 'climate', service: a.service, entity_id: id, data: d }),
        });
      }, 700);
      climateDraft.set(id, cur);
      paintClimate(stage, ctx);
      return;
    }
    const mode = e.target.closest('[data-cl-mode]');
    if (mode) {
      ctx.haptic(8);
      const [id, m] = mode.dataset.clMode.split('|');
      call(id, 'climate', 'set_hvac_mode', { hvac_mode: m }, { state: m });
    }
  });
}

// ---------- CAMERAS & SECURITY ----------
function openCameraFullscreen(id, name, ctx) {
  let player = null;
  let stillTimer = 0;
  const sheet = ctx.openSheet({
    title: name,
    full: true,
    html: `<div style="display:flex;flex-direction:column;height:100%;justify-content:center;gap:14px">
      <div class="m-video-box" style="aspect-ratio:16/9;background:#000" data-cam-box>
        <img data-cam-img alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain">
        <video data-cam-vid muted autoplay playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0"></video>
      </div>
      <div style="text-align:center;font-size:13px;color:var(--app-muted)" data-cam-st>Connecting live stream…</div>
    </div>`,
    onClose: () => {
      clearInterval(stillTimer);
      if (player) { try { player.stop(); } catch { /* ignore */ } player = null; }
    },
  });
  const img = sheet.body.querySelector('[data-cam-img]');
  const vid = sheet.body.querySelector('[data-cam-vid]');
  const st = sheet.body.querySelector('[data-cam-st]');
  const refreshStill = () => { if (img.isConnected) img.src = `/api/camera/${encodeURIComponent(id)}?t=${Date.now()}`; };
  refreshStill();
  try {
    player = createPlayer(id, vid, {
      onState: (state, mode) => {
        if (!st.isConnected) return;
        if (state === 'live' && mode !== 'still') {
          vid.style.opacity = '1';
          st.textContent = `Live (${mode === 'webrtc' ? 'WebRTC' : 'HLS'})`;
          clearInterval(stillTimer);
        } else if (state === 'still' || mode === 'still' || state === 'none') {
          vid.style.opacity = '0';
          st.textContent = 'Live snapshots (refreshing every 3s)';
          if (!stillTimer) stillTimer = setInterval(refreshStill, 3000);
        }
      },
    });
    player.start();
  } catch {
    st.textContent = 'Live snapshots';
    stillTimer = setInterval(refreshStill, 3000);
  }
}

function paintCameras(stage, ctx) {
  const ents = withOverlays();
  const camIds = homeCameras(ents, store.settings);
  const locks = locksOf(ents);
  const alarms = alarmsOf(ents);

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('cameras')}
    ${(locks.length || alarms.length) ? `<div class="m-sec-h" style="margin-top:6px"><h2>Locks &amp; Alarm</h2></div>
      <div class="m-list" style="margin-bottom:14px">
        ${locks.map((v) => {
          const locked = v.state === 'locked';
          return `<div class="m-ctrl${locked ? '' : ' on'}"><div class="m-ctrl-top">
            <div class="m-ctrl-info"><span class="m-ctrl-ico">${locked ? IC.lock(19) : IC.unlock(19)}</span><div class="m-ctrl-tx"><b>${esc(v.name)}</b><small>${esc(lockText(v))}</small></div></div>
            <button type="button" class="m-act-btn${locked ? '' : ' pri'}" data-sec-act="${esc(v.id)}|${locked ? 'unlock' : 'lock'}">${locked ? 'Unlock' : 'Lock'}</button>
          </div></div>`;
        }).join('')}
        ${alarms.map((v) => {
          const dis = v.state === 'disarmed';
          return `<div class="m-ctrl${dis ? '' : ' on'}"><div class="m-ctrl-top">
            <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.shield(19)}</span><div class="m-ctrl-tx"><b>${esc(v.name)}</b><small>${esc(alarmText(v))}</small></div></div>
            <button type="button" class="m-act-btn${dis ? ' pri' : ' danger'}" data-sec-act="${esc(v.id)}|${dis ? 'arm_away' : 'disarm'}">${dis ? 'Arm' : 'Disarm'}</button>
          </div></div>`;
        }).join('')}
      </div>` : ''}
    ${camIds.length ? `<div class="m-list">${camIds.map((id) => {
      const v = ents[id];
      const name = cameraLabel((v && v.name) || id);
      const live = v && v.state !== 'unavailable';
      return `<button type="button" class="cam-card" data-open-cam="${esc(id)}" data-cam-name="${esc(name)}">
        <img src="/api/camera/${encodeURIComponent(id)}?t=${Date.now()}" alt="${esc(name)}" loading="lazy" decoding="async" data-cam-thumb>
        <div class="cam-cap"><b>${esc(name)}</b><span class="cam-live${live ? '' : ' off'}"><i></i>${live ? 'Live' : 'Offline'}</span></div>
      </button>`;
    }).join('')}</div>` : '<div class="m-empty">No cameras configured.</div>'}
  </div>`;

  stage.querySelectorAll('[data-cam-thumb]').forEach((im) => {
    im.addEventListener('error', () => { im.style.opacity = '0'; });
    im.addEventListener('load', () => { im.style.opacity = '1'; });
  });

  // Periodically refresh camera thumbnails while on Cameras tab
  const t = setInterval(() => {
    stage.querySelectorAll('.cam-card img').forEach((im) => {
      const base = im.src.split('?')[0];
      if (base) im.src = `${base}?t=${Date.now()}`;
    });
  }, 8000);
  cleanupFns.push(() => clearInterval(t));

  wireShell(stage, ctx);
  stage.querySelector('[data-sh-root]').addEventListener('click', async (e) => {
    const cam = e.target.closest('[data-open-cam]');
    if (cam) { ctx.haptic(6); openCameraFullscreen(cam.dataset.openCam, cam.dataset.camName, ctx); return; }
    const sec = e.target.closest('[data-sec-act]');
    if (sec) {
      ctx.haptic(10);
      const [entity_id, action] = sec.dataset.secAct.split('|');
      const v = withOverlays()[entity_id];
      if (v && v.attrs && v.attrs.code_format) {
        const code = window.prompt(`Enter code for ${v.name || 'Security'}:`);
        if (!code) return;
        await securityPost({ entity_id, action, code });
      } else {
        await securityPost({ entity_id, action });
      }
      ctx.toast('Security command sent');
    }
  });
}

// ---------- TVs & MOBILE TV REMOTE ----------
async function loadTvs(stage, ctx, forceRoom = '') {
  try {
    const r = await fetch('/api/tvs', { credentials: 'same-origin', cache: 'no-store' });
    const j = r.ok ? await r.json() : null;
    tvListCache = (j && Array.isArray(j.rooms)) ? j.rooms : [];
    if (forceRoom && tvListCache.some((x) => x.room === forceRoom)) selectedTvRoom = forceRoom;
    else if (!selectedTvRoom || !tvListCache.some((x) => x.room === selectedTvRoom)) {
      const playing = tvListCache.find((x) => x.state === 'playing' || x.state === 'paused');
      selectedTvRoom = (playing || tvListCache[0] || {}).room || '';
    }
    if (selectedTvRoom) {
      const cr = await fetch(`/api/tvs/control?room=${encodeURIComponent(selectedTvRoom)}`, { credentials: 'same-origin', cache: 'no-store' });
      tvCtrlState = cr.ok ? await cr.json() : null;
    }
    if (ctx.route.tab === 'smarthome' && ctx.route.sub === 'tvs') paintTvs(stage, ctx);
  } catch { /* ignore */ }
}

function paintTvs(stage, ctx) {
  const list = tvListCache || [];
  const cur = list.find((x) => x.room === selectedTvRoom) || list[0] || null;
  const caps = (tvCtrlState && tvCtrlState.caps) || { ok: [], apps: [] };
  const okSet = new Set(Array.isArray(caps.ok) ? caps.ok : []);
  const dis = (a) => (okSet.size && !okSet.has(a) ? ' disabled' : '');
  const card = (tvCtrlState && tvCtrlState.card) || cur || { state: 'off', title: 'Off' };

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('tvs')}
    ${list.length ? `
      <div class="m-chips" style="padding-top:0">${list.map((t) => `<button type="button" class="m-chip${t.room === selectedTvRoom ? ' on' : ''}" data-tv-room="${esc(t.room)}">${IC.tv(14)}<span>${esc(t.name)}</span>${t.state === 'playing' ? '<i style="width:6px;height:6px;border-radius:50%;background:#4ADE80"></i>' : ''}</button>`).join('')}</div>
      <div class="rmt-np">
        <div class="rmt-thumb">${card.art ? `<img src="${esc(card.art)}" alt="">` : IC.tv(22)}</div>
        <div class="rmt-info">
          <b>${esc(card.state !== 'off' ? (card.title || card.app || 'On') : 'TV is Off')}</b>
          <small>${esc([cur && cur.name, card.sub || (card.state === 'playing' ? 'Playing' : card.state === 'paused' ? 'Paused' : 'Standby')].filter(Boolean).join(' · '))}</small>
        </div>
      </div>
      <div class="rmt-pad">
        <div class="rmt-top">
          <button type="button" class="rmt-round pwr${caps.on ? ' on' : ''}" data-tv-cmd="power" aria-label="Power"${dis('power')}>${IC.power(22)}</button>
          <span style="font-size:13px;font-weight:600;color:var(--app-muted)">${esc((cur && cur.name) || 'Remote')}</span>
          <button type="button" class="rmt-round" data-tv-cmd="menu" aria-label="Menu"${dis('menu')}>${IC.menu(22)}</button>
        </div>

        <div class="rmt-dpad">
          <button type="button" class="rmt-ar up" data-tv-cmd="up" aria-label="Up"${dis('up')}>${IC.up(26)}</button>
          <button type="button" class="rmt-ar down" data-tv-cmd="down" aria-label="Down"${dis('down')}>${IC.down(26)}</button>
          <button type="button" class="rmt-ar left" data-tv-cmd="left" aria-label="Left"${dis('left')}>${IC.left(26)}</button>
          <button type="button" class="rmt-ar right" data-tv-cmd="right" aria-label="Right"${dis('right')}>${IC.right(26)}</button>
          <button type="button" class="rmt-ok" data-tv-cmd="ok" aria-label="OK"${dis('ok')}>OK</button>
        </div>

        <div class="rmt-row">
          <button type="button" class="rmt-pill-btn" data-tv-cmd="back"${dis('back')}>${IC.back(18)}Back</button>
          <button type="button" class="rmt-pill-btn" data-tv-cmd="play_pause"${dis('play_pause')}>${card.state === 'playing' ? IC.pause(18) : IC.play(18)}</button>
          <button type="button" class="rmt-pill-btn" data-tv-cmd="home"${dis('home')}>${IC.home(18)}Home</button>
        </div>

        <div class="rmt-row">
          <button type="button" class="rmt-pill-btn" data-tv-cmd="vol_down"${dis('vol_down')}>${IC.minus(18)}Vol −</button>
          <button type="button" class="rmt-pill-btn" data-tv-cmd="mute"${dis('mute')}>${caps.muted ? IC.mute(18) : IC.vol(18)}Mute</button>
          <button type="button" class="rmt-pill-btn" data-tv-cmd="vol_up"${dis('vol_up')}>${IC.plus(18)}Vol +</button>
        </div>

        ${(caps.apps && caps.apps.length) ? `<div class="rmt-apps">${caps.apps.map((a) => `<button type="button" class="rmt-app" data-tv-app="${esc(a.k)}">${esc(a.name)}</button>`).join('')}</div>` : ''}
      </div>
    ` : '<div class="m-empty">Loading TVs…</div>'}
  </div>`;

  wireShell(stage, ctx);
  stage.querySelector('[data-sh-root]').addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-tv-room]');
    if (rm) { ctx.haptic(6); selectedTvRoom = rm.dataset.tvRoom; loadTvs(stage, ctx, selectedTvRoom); return; }
    const cmd = e.target.closest('[data-tv-cmd]');
    if (cmd && selectedTvRoom) {
      ctx.haptic(8);
      await fetch('/api/tvs/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: selectedTvRoom, action: cmd.dataset.tvCmd }), credentials: 'same-origin' }).catch(() => {});
      setTimeout(() => loadTvs(stage, ctx, selectedTvRoom), 450);
      return;
    }
    const app = e.target.closest('[data-tv-app]');
    if (app && selectedTvRoom) {
      ctx.haptic(8);
      await fetch('/api/tvs/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: selectedTvRoom, action: 'app', value: app.dataset.tvApp }), credentials: 'same-origin' }).catch(() => {});
      ctx.toast('Launching app on TV');
    }
  });
}

// ---------- 3D PRINTER (Bambu P1S) ----------
function paintPrinter(stage, ctx, s = null) {
  const on = !!(s && s.reachable !== false && s.connected);
  const pct = Math.max(0, Math.min(100, Math.round(Number(s && s.progress) || 0)));
  const state = on ? (s.state || 'Idle') : (s ? 'Offline' : 'Loading…');
  const active = on && !!s.active;
  const paused = on && state === 'Paused';
  const remMin = Number(s && s.remainingMinutes);
  const remTxt = Number.isFinite(remMin) && remMin > 0 ? (remMin >= 60 ? `${Math.floor(remMin / 60)}h ${Math.round(remMin % 60)}m left` : `${Math.round(remMin)}m left`) : '';

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('printer')}
    <div class="p3-cam">
      ${on ? `<img src="/api/p1s/stream?t=${Date.now()}" alt="P1S Camera" data-p3-img>` : '<div class="m-empty" style="padding-top:60px">Camera offline</div>'}
    </div>
    <div class="m-card m-card-pad">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div>
          <b style="font-size:18px;display:block">${esc((s && s.subtaskName) || 'Bambu Lab P1S')}</b>
          <small style="color:var(--app-muted);font-size:13px">${esc([state, remTxt].filter(Boolean).join(' · '))}</small>
        </div>
        <span style="font-size:24px;font-weight:700;color:var(--m-accent)">${active || paused ? `${pct}%` : '—'}</span>
      </div>
      ${(active || paused) ? `<div class="p3-prog-bar"><i style="width:${pct}%"></i></div>` : ''}
      <div class="p3-stats">
        <div class="p3-stat"><small>Nozzle</small><b>${s && s.nozzleTemp != null ? `${Math.round(s.nozzleTemp)}°` : '—'}</b></div>
        <div class="p3-stat"><small>Bed</small><b>${s && s.bedTemp != null ? `${Math.round(s.bedTemp)}°` : '—'}</b></div>
        <div class="p3-stat"><small>Layer</small><b>${s && s.layerNum != null && s.totalLayers ? `${s.layerNum}/${s.totalLayers}` : '—'}</b></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${active ? `<button type="button" class="m-act-btn pri" style="flex:1" data-p3-cmd="pause">${IC.pause(16)}Pause</button>` : ''}
        ${paused ? `<button type="button" class="m-act-btn pri" style="flex:1" data-p3-cmd="resume">${IC.play(16)}Resume</button>` : ''}
        ${(active || paused) ? `<button type="button" class="m-act-btn danger" data-p3-cmd="stop">Stop</button>` : ''}
        <button type="button" class="m-act-btn${s && s.chamberLight ? ' on' : ''}" style="flex:1" data-p3-cmd="${s && s.chamberLight ? 'light_off' : 'light_on'}"${on ? '' : ' disabled'}>${IC.bulb(16)}Chamber Light</button>
      </div>
    </div>
  </div>`;

  wireShell(stage, ctx);
  stage.querySelector('[data-sh-root]').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-p3-cmd]');
    if (!b) return;
    const action = b.dataset.p3Cmd;
    if (action === 'stop' && !window.confirm('Stop the current 3D print?')) return;
    ctx.haptic(10);
    await fetch('/api/p1s/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }), credentials: 'same-origin' }).catch(() => {});
    ctx.toast('Sent command to P1S');
  });
}

function startPrinterPoll(stage, ctx) {
  let stopped = false;
  const pull = async () => {
    try {
      const r = await fetch('/api/p1s/status', { credentials: 'same-origin', cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      if (!stopped && ctx.route.tab === 'smarthome' && ctx.route.sub === 'printer') paintPrinter(stage, ctx, j);
    } catch { /* ignore */ }
  };
  paintPrinter(stage, ctx, null);
  pull();
  const iv = setInterval(pull, 5000);
  cleanupFns.push(() => {
    stopped = true;
    clearInterval(iv);
    // Cut MJPEG stream immediately on leave
    const im = stage.querySelector('[data-p3-img]');
    if (im) im.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  });
}

// ---------- CHRISTMAS / HOLIDAY LIGHTS ----------
function paintXmas(stage, ctx) {
  const ents = withOverlays();
  const avail = CANDIDATES.filter((c) => ents[c.id]);
  const outdoor = avail.filter((c) => c.zone === 'outdoor');
  const indoor = avail.filter((c) => c.zone === 'indoor');
  const presetEnt = ents['input_select.christmas_preset_picker'] || ents[PRESET_ENTITY];
  const presets = (presetEnt && presetEnt.attrs && Array.isArray(presetEnt.attrs.options)) ? presetEnt.attrs.options : [];
  const curPreset = presetEnt ? presetEnt.state : '';
  const outOn = outdoor.some((c) => isOn(c.id, ents));
  const inOn = indoor.some((c) => isOn(c.id, ents));

  const row = (c) => {
    const v = ents[c.id];
    const on = isOn(c.id, ents);
    return `<div class="m-ctrl${on ? ' on' : ''}"><div class="m-ctrl-top">
      <div class="m-ctrl-info"><span class="m-ctrl-ico">${IC.xmas(19)}</span><div class="m-ctrl-tx"><b>${esc((v && v.name) || c.id)}</b><small>${on ? 'On' : 'Off'}</small></div></div>
      <button type="button" class="m-switch${on ? ' on' : ''}" data-xmas-tog="${esc(c.id)}" aria-pressed="${on}"><i></i></button>
    </div></div>`;
  };

  stage.innerHTML = `<div class="m-wrap" data-sh-root>
    ${subNavHtml('xmas')}
    <div class="mh-grid2" style="margin-bottom:14px">
      <button type="button" class="m-ctrl${outOn ? ' on' : ''}" style="text-align:left" data-xmas-zone="outdoor">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>Outdoor</b><span class="m-switch${outOn ? ' on' : ''}" aria-hidden="true"><i></i></span></div>
        <small style="color:var(--app-muted);display:block;margin-top:6px">${outdoor.filter((c) => isOn(c.id, ents)).length} of ${outdoor.length} on</small>
      </button>
      <button type="button" class="m-ctrl${inOn ? ' on' : ''}" style="text-align:left" data-xmas-zone="indoor">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>Indoor</b><span class="m-switch${inOn ? ' on' : ''}" aria-hidden="true"><i></i></span></div>
        <small style="color:var(--app-muted);display:block;margin-top:6px">${indoor.filter((c) => isOn(c.id, ents)).length} of ${indoor.length} on</small>
      </button>
    </div>
    ${presets.length ? `<div class="m-card m-card-pad" style="margin-bottom:14px">
      <div class="m-field" style="margin:0"><label>Outdoor WLED Preset</label>
        <select class="m-select" data-xmas-preset="${esc(presetEnt.id)}">${presets.map((p) => `<option value="${esc(p)}"${p === curPreset ? ' selected' : ''}>${esc(p)}</option>`).join('')}</select>
      </div>
    </div>` : ''}
    ${outdoor.length ? `<div class="m-sec-h"><h2>Outdoor</h2></div><div class="m-list">${outdoor.map(row).join('')}</div>` : ''}
    ${indoor.length ? `<div class="m-sec-h"><h2>Indoor</h2></div><div class="m-list">${indoor.map(row).join('')}</div>` : ''}
    ${!avail.length ? '<div class="m-empty">No holiday light entities available right now.</div>' : ''}
  </div>`;

  wireShell(stage, ctx);
  const root = stage.querySelector('[data-sh-root]');
  root.addEventListener('click', (e) => {
    const z = e.target.closest('[data-xmas-zone]');
    if (z) {
      ctx.haptic(8);
      const list = z.dataset.xmasZone === 'outdoor' ? outdoor : indoor;
      const wantOn = !list.some((c) => isOn(c.id, ents));
      for (const c of list) {
        const act = masterAction(c.id, wantOn, ents);
        if (act) call(act.id, act.domain, act.service, act.data || {}, { state: wantOn ? 'on' : 'off' });
      }
      return;
    }
    const tog = e.target.closest('[data-xmas-tog]');
    if (tog) {
      ctx.haptic(8);
      const id = tog.dataset.xmasTog;
      if (isProjectorSwitch(id)) {
        const act = projectorAction(ents);
        if (act) call(act.id, act.domain, act.service, act.data || {});
        return;
      }
      const v = withOverlays()[id];
      if (v) toggle(v);
    }
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-xmas-preset]');
    if (!sel) return;
    const id = sel.dataset.xmasPreset;
    const dom = id.split('.')[0];
    call(id, dom, 'select_option', { option: sel.value }, { state: sel.value });
    if (ents[PRIMARY] && ents[PRIMARY].state !== 'on') call(PRIMARY, 'light', 'turn_on', {}, { state: 'on' });
    ctx.toast(`Preset: ${sel.value}`);
  });
}

function wireShell(stage, ctx) {
  const root = stage.querySelector('[data-sh-root]');
  if (!root) return;
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-sh-home]')) { ctx.haptic(6); ctx.go('home'); return; }
    const lv = e.target.closest('[data-sh-leaving]');
    if (lv) { ctx.haptic(6); ctx.openLeaving(); return; }
    const sub = e.target.closest('[data-sh-sub]');
    if (sub) { ctx.haptic(6); ctx.go('smarthome', sub.dataset.shSub); }
  });
}

export function renderSmartHome(stage, ctx, sub = '', params = {}) {
  unmountSmartHome();
  const s = sub || 'rooms';
  if (s === 'room') {
    paintRoomDetail(stage, ctx, params.key || activeRoomKey);
  } else if (s === 'climate') {
    paintClimate(stage, ctx);
  } else if (s === 'cameras') {
    paintCameras(stage, ctx);
  } else if (s === 'tvs') {
    paintTvs(stage, ctx);
    loadTvs(stage, ctx, params.room || '');
  } else if (s === 'printer') {
    startPrinterPoll(stage, ctx);
  } else if (s === 'xmas') {
    paintXmas(stage, ctx);
  } else {
    paintRoomsList(stage, ctx);
  }
}
