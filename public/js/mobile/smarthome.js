// Smart Home Mobile Module:
// - Rooms and one room (rooms.js)
// - Climate (mobile thermal glass cards with stepper, range support, Heat/Cool/Auto/Off/Eco/Fan)
// - Security (live stills + fullscreen WebRTC/HLS live stream viewer + Locks & Alarm PIN)
// - TVs & Mobile TV Remote (room list + one-handed D-Pad, volume, media, app launcher)
// - Cameras picks Security or 3D Printer (printer.js: the whole P1S app)
// - Christmas Lights (Indoor/Outdoor masters, WLED presets, individual switches)
import { store, withOverlays, call, servicePost } from '../store.js';
import { toggle } from '../actions.js';
import { CLIMATE_PILLS } from '../layout.js';
import { findClimate } from '../summary.js';
import * as D from '../dial.js';
import { CANDIDATES, PRESET_ENTITY, PRIMARY, isProjectorSwitch, isUp, projectorAction, masterAction } from '../xmas-model.js';
import { esc, clamp } from '../util.js';
import { IC } from './icons.js';
import { mountCameraPicker, mountSecurity } from './cameras.js';
import { mountPrinter } from './printer.js';
import { openLumaCard } from './media.js';
import { isOn, mountRoom, mountRooms } from './rooms.js';

const SUBS = [
  { key: 'rooms', label: 'Rooms', icon: () => IC.bulb(15) },
  { key: 'climate', label: 'Climate', icon: () => IC.climate(15) },
  { key: 'cameras', label: 'Cameras', icon: () => IC.camera(15) },
  { key: 'tvs', label: 'TV Remote', icon: () => IC.remote(15) },
  { key: 'xmas', label: 'Holiday', icon: () => IC.xmas(15) },
];

let cleanupFns = [];
let live = null; // the page that stays mounted while the home's state changes: { sub, root, update, stop }
let roomKey = ''; // the room last opened
let climateDraft = new Map(); // id -> { target, low, high, timer }
let tvListCache = null;
let selectedTvRoom = '';
let tvCtrlState = null;

export function unmountSmartHome() {
  for (const fn of cleanupFns) { try { fn(); } catch { /* ignore */ } }
  cleanupFns = [];
  if (live) live.stop();
  live = null;
}

function subNavHtml(sub) {
  return `<div class="m-top">
    <h1 class="m-top-title">Smart Home</h1>
  </div>
  <div class="m-chips" role="tablist">${SUBS.filter((s) => s.key !== 'xmas' || isUp((store.settings || {}).christmas)).map((s) => `<button type="button" class="m-chip${sub === s.key ? ' on' : ''}" data-sh-sub="${s.key}" role="tab" aria-selected="${sub === s.key}">${s.icon()}<span>${s.label}</span></button>`).join('')}</div>`;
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
    <div class="m-top"><h1 class="m-top-title">Climate</h1></div>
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

// ---------- TVs & MOBILE TV REMOTE ----------
// The keys' own marks, as on a SHIELD TV remote: no words on a key (each has its name for a screen reader).
const ri = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const SPK = '<path class="f" d="M2.5 9.4v5.2h3.4l4.6 4V5.4l-4.6 4z"/>';
const RI = {
  back: ri('<path class="f" d="M17.5 4.8v14.4a.9.9 0 0 1-1.4.75L5.3 12.75a.9.9 0 0 1 0-1.5L16.1 4.05a.9.9 0 0 1 1.4.75z"/>'),
  home: ri('<circle class="f" cx="12" cy="12" r="7.5"/>'),
  play_pause: ri('<path class="f" d="M2.5 5.9v12.2a.8.8 0 0 0 1.2.7l9.4-6.1a.8.8 0 0 0 0-1.4L3.7 5.2a.8.8 0 0 0-1.2.7z"/><rect class="f" x="15.6" y="5.2" width="2.3" height="13.6" rx=".7"/><rect class="f" x="20" y="5.2" width="2.3" height="13.6" rx=".7"/>'),
  vol_down: ri(`${SPK}<path d="M14 9.2a4 4 0 0 1 0 5.6"/>`),
  vol_up: ri(`${SPK}<path d="M14 9.2a4 4 0 0 1 0 5.6M17 6a8.5 8.5 0 0 1 0 12"/>`),
  mute: ri(`${SPK}<path d="m14.5 9.2 5.6 5.6M20.1 9.2l-5.6 5.6"/>`),
};
const KEY_NAME = { power: 'Power', menu: 'Menu', up: 'Up', down: 'Down', left: 'Left', right: 'Right', ok: 'OK', back: 'Back', play_pause: 'Play or pause', home: 'Home', vol_down: 'Volume down', mute: 'Mute', vol_up: 'Volume up' };
let tvSig = '';
let tvAt = 0; // when the TVs were last asked
let tvCardAt = 0; // when the card's position was right
let tvParams = null; // the visit whose room was already chosen, so a TV picked after that stays picked
let tvTimer = 0;

async function loadTvs(stage, ctx, forceRoom = '') {
  tvAt = Date.now();
  try {
    const r = await fetch('/api/tvs', { credentials: 'same-origin', cache: 'no-store' });
    const j = r.ok ? await r.json() : null;
    tvListCache = (j && Array.isArray(j.rooms)) ? j.rooms : [];
    if (forceRoom && tvListCache.some((x) => x.room === forceRoom)) selectedTvRoom = forceRoom;
    else if (!selectedTvRoom || !tvListCache.some((x) => x.room === selectedTvRoom)) {
      const playing = tvListCache.find((x) => x.state === 'playing' || x.state === 'paused');
      selectedTvRoom = (playing || tvListCache[0] || {}).room || '';
    }
    const room = selectedTvRoom;
    if (room) {
      const cr = await fetch(`/api/tvs/control?room=${encodeURIComponent(room)}`, { credentials: 'same-origin', cache: 'no-store' });
      const st = cr.ok ? await cr.json() : null;
      if (room !== selectedTvRoom) return; // another TV was picked meanwhile
      tvCtrlState = st;
      tvCardAt = Date.now();
    }
    if (ctx.route.tab === 'smarthome' && ctx.route.sub === 'tvs') paintTvs(stage, ctx);
  } catch { /* ignore */ }
}

async function sendTv(stage, ctx, action) {
  const room = selectedTvRoom;
  const r = await fetch('/api/tvs/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room, action }), credentials: 'same-origin' }).catch(() => null);
  if (!r || !r.ok) ctx.toast('The TV did not take that');
  setTimeout(() => { if (room === selectedTvRoom && stage.querySelector('.rmt')) loadTvs(stage, ctx); }, 450);
}

function pickTv(stage, ctx) {
  const what = (t) => (t.state === 'off' ? 'Off' : t.title || t.app || 'On');
  const sheet = ctx.openSheet({ title: 'TVs', html: `<div class="px-opts" role="radiogroup" aria-label="TVs">${(tvListCache || []).map((t) => `<button type="button" role="radio" aria-checked="${t.room === selectedTvRoom}" data-tv-room="${esc(t.room)}"><span>${esc(t.name)}</span><small>${esc(what(t))}</small></button>`).join('')}</div>` });
  sheet.body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tv-room]');
    if (!b) return;
    ctx.haptic(6);
    ctx.closeSheet();
    selectedTvRoom = b.dataset.tvRoom;
    tvCtrlState = null;
    paintTvs(stage, ctx);
    loadTvs(stage, ctx);
  });
}

const tvClock = (s) => {
  const t = Math.max(0, Math.floor(s)); const h = Math.floor(t / 3600); const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}` : `${Math.floor(t / 60)}:${two(t % 60)}`;
};

// The screen over the dial: the picture, the title over it, and how far along it is. It changes in place, so the keys are never redrawn for it.
function paintTvScreen(stage) {
  const el = stage.querySelector('.rmt-np');
  if (!el) return;
  const card = (tvCtrlState && tvCtrlState.card) || {};
  const on = !!tvCtrlState && !!card.state && card.state !== 'off';
  const put = (q, t) => { const n = el.querySelector(q); if (n.textContent !== t) n.textContent = t; };
  const title = on ? card.title || card.app || 'On' : '';
  put('b', title);
  put('small', on ? [card.sub || (card.app !== title ? card.app : ''), card.state === 'paused' ? 'Paused' : ''].filter(Boolean).join(' · ') : '');
  put('.rmt-none span', on || !tvCtrlState ? '' : tvCtrlState.caps && tvCtrlState.caps.on ? 'Nothing playing' : 'TV is off');
  const open = el.querySelector('[data-tv-open]'); // what is in the library opens its page
  open.dataset.tvOpen = on && /^(movie|show):\d+$/.test(card.media || '') ? card.media : '';
  open.disabled = !open.dataset.tvOpen;
  open.setAttribute('aria-label', title ? `${title}${open.disabled ? '' : ', details'}` : 'Nothing playing');
  const img = el.querySelector('img');
  const art = on && typeof card.art === 'string' && card.art.startsWith('/api/') ? card.art : '';
  if ((img.dataset.src || '') !== art) {
    img.dataset.src = art;
    if (art) img.src = art; else { img.removeAttribute('src'); img.hidden = true; }
  }
  const dur = on ? Number(card.dur) || 0 : 0;
  const pos = Math.min(dur, (Number(card.pos) || 0) + (card.state === 'playing' ? (Date.now() - tvCardAt) / 1000 : 0));
  el.classList.toggle('timed', dur > 0);
  el.classList.toggle('paused', card.state === 'paused');
  el.querySelector('.rmt-bar i').style.transform = `scaleX(${dur ? (pos / dur).toFixed(4) : 0})`;
  put('.rmt-time', dur ? `${tvClock(pos)} / ${tvClock(dur)}` : '');
}

// The whole page is the remote. The TV it is for is named at its top; a tap there picks another.
function paintTvs(stage, ctx) {
  const list = tvListCache || [];
  const cur = list.find((x) => x.room === selectedTvRoom) || list[0] || null;
  const caps = (tvCtrlState && tvCtrlState.caps) || {};
  const ok = Array.isArray(caps.ok) ? caps.ok : null; // what this TV can do; null until it is known
  const sig = JSON.stringify([cur && cur.room, cur && cur.name, ok, caps.on, caps.muted]);
  if (sig === tvSig && stage.querySelector('.rmt')) { paintTvScreen(stage); return; } // no key is redrawn under a finger
  tvSig = sig;
  const dis = (a) => (ok && !ok.includes(a) ? ' disabled' : '');
  const key = (a, icon, cls = 'rmt-key') => `<button type="button" class="${cls}" data-tv-cmd="${a}" aria-label="${KEY_NAME[a]}"${dis(a)}>${icon}</button>`;

  stage.innerHTML = `<div class="m-wrap rmt-page" data-sh-root>
    <h1 class="rmt-sr">TV Remote</h1>
    ${cur ? `<div class="rmt">
      <div class="rmt-head">${key('power', IC.power(24), `rmt-key sm${caps.on ? ' lit' : ''}`)}<button type="button" class="rmt-tv" data-tv-pick aria-label="${esc(cur.name)}, choose another TV"><span>${esc(cur.name)}</span>${IC.down(14)}</button>${key('menu', IC.menu(24), 'rmt-key sm')}</div>
      <div class="rmt-np">
        <button type="button" class="rmt-screen" data-tv-open disabled aria-label="Nothing playing"><span class="rmt-none">${IC.tv(26)}<span></span></span><img alt="" hidden><span class="rmt-cap"><b></b><small></small></span><i class="rmt-more">${IC.chev(18)}</i></button>
        <div class="rmt-prog"><div class="rmt-bar"><i></i></div><span class="rmt-time"></span></div>
      </div>
      <div class="rmt-dpad">
        ${key('up', IC.up(26), 'rmt-ar up')}${key('down', IC.down(26), 'rmt-ar down')}${key('left', IC.left(26), 'rmt-ar left')}${key('right', IC.right(26), 'rmt-ar right')}
        ${key('ok', '', 'rmt-ok')}
      </div>
      <div class="rmt-row">${key('back', RI.back)}${key('home', RI.home)}${key('vol_up', RI.vol_up)}</div>
      <div class="rmt-row">${key('play_pause', RI.play_pause)}${key('mute', RI.mute, `rmt-key${caps.muted ? ' lit' : ''}`)}${key('vol_down', RI.vol_down)}</div>
    </div>` : `<div class="m-empty">${tvListCache ? 'No TVs found.' : 'Loading TVs…'}</div>`}
  </div>`;

  const root = stage.querySelector('[data-sh-root]');
  const img = root.querySelector('.rmt-screen img');
  if (img) {
    img.addEventListener('load', () => { img.hidden = false; });
    img.addEventListener('error', () => { img.hidden = true; });
  }
  paintTvScreen(stage);
  clearInterval(tvTimer);
  tvTimer = setInterval(() => { // the time runs by itself; what is on is asked again now and then, as it can change with no event
    if (!root.isConnected) { clearInterval(tvTimer); return; }
    if (document.hidden) return;
    paintTvScreen(stage);
    if (Date.now() - tvAt > 5000) loadTvs(stage, ctx);
  }, 1000);
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-tv-pick]')) { ctx.haptic(6); pickTv(stage, ctx); return; }
    const open = e.target.closest('[data-tv-open]');
    if (open) { ctx.haptic(6); const [kind, rk] = open.dataset.tvOpen.split(':'); openLumaCard(kind, rk, '', ctx); return; }
    const cmd = e.target.closest('[data-tv-cmd]');
    if (!cmd) return;
    ctx.haptic(8);
    sendTv(stage, ctx, cmd.dataset.tvCmd);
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
    const lv = e.target.closest('[data-sh-leaving]');
    if (lv) { ctx.haptic(6); ctx.openLeaving(); return; }
    const sub = e.target.closest('[data-sh-sub]');
    if (sub) { ctx.haptic(6); ctx.go('smarthome', sub.dataset.shSub); }
  });
}

export function renderSmartHome(stage, ctx, sub = '', params = {}) {
  const s = sub || 'rooms';
  if (live && live.sub === s && live.root.isConnected) { live.update(); return; }
  unmountSmartHome();
  if (s === 'room') {
    if (params.key) roomKey = params.key;
    live = { sub: s, ...mountRoom(stage, ctx, roomKey) };
  } else if (s === 'climate') {
    paintClimate(stage, ctx);
  } else if (s === 'cameras') {
    live = { sub: s, ...mountCameraPicker(stage, ctx) };
  } else if (s === 'security') {
    live = { sub: s, ...mountSecurity(stage, ctx) };
  } else if (s === 'tvs') {
    paintTvs(stage, ctx);
    const arrived = params !== tvParams;
    tvParams = params;
    if (arrived || Date.now() - tvAt > 1500) loadTvs(stage, ctx, arrived ? params.room || '' : ''); // every change in the house comes by here
  } else if (s === 'printer') {
    live = { sub: s, ...mountPrinter(stage, ctx) };
  } else if (s === 'xmas') {
    paintXmas(stage, ctx);
  } else {
    live = { sub: s, ...mountRooms(stage, ctx) };
  }
}
