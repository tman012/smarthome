// 3D Printer (v2.9.127): the Home hub's 3D Printer tile and the full-screen 3D Printer page (Option 2, Progress First), fed by the
// P1S monitor through this server's /api/p1s proxy. Status is polled only while the Home hub or this page is open. The camera's
// MJPEG stream is attached only while the page is open and is cut the moment the page goes away.
import { esc } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';

export const P1S_SVG = '<svg class="hpr-svg" viewBox="0 0 200 200" aria-hidden="true" focusable="false"> <defs> <linearGradient id="p1s-pb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a3f45"/><stop offset="1" stop-color="#16181b"/></linearGradient> <linearGradient id="p1s-pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a3036" stop-opacity=".92"/><stop offset="1" stop-color="#0b0d0f" stop-opacity=".96"/></linearGradient> <linearGradient id="p1s-pr" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".16"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient> <linearGradient id="p1s-ph" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfbfa"/><stop offset="1" stop-color="#d9dadb"/></linearGradient> <linearGradient id="p1s-pp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9a96a"/><stop offset="1" stop-color="#8f7442"/></linearGradient> <clipPath id="p1s-pc"><rect x="41" y="44" width="118" height="124" rx="5"/></clipPath> </defs> <ellipse cx="100" cy="186" rx="74" ry="6" fill="#000" opacity=".35"/> <rect x="30" y="20" width="140" height="162" rx="12" fill="url(#p1s-pb)"/> <rect x="30.75" y="20.75" width="138.5" height="160.5" rx="11.5" fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="1.5"/> <rect x="38" y="25" width="124" height="13" rx="4" fill="#0e1012"/> <rect x="43" y="28.5" width="14" height="6" rx="1.5" fill="#5ad1ff" opacity=".85"/> <circle cx="153" cy="31.5" r="2.2" fill="#30d158"/> <text x="100" y="35" text-anchor="middle" font-family="Amazon Ember, sans-serif" font-weight="700" font-size="12" letter-spacing=".05em" fill="#e9ecef">P1S</text> <rect x="41" y="44" width="118" height="124" rx="5" fill="url(#p1s-pg)"/> <g clip-path="url(#p1s-pc)"> <rect x="41" y="62" width="118" height="5" fill="#6b7178"/> <rect x="41" y="62" width="118" height="1.2" fill="#9aa0a6"/> <rect x="58" y="70" width="2.5" height="98" fill="#2c3136"/> <rect x="139.5" y="70" width="2.5" height="98" fill="#2c3136"/> <rect x="84" y="55" width="32" height="36" rx="5" fill="url(#p1s-ph)"/> <circle cx="104" cy="71" r="8.5" fill="#1d2023"/> <circle cx="104" cy="71" r="5.5" fill="none" stroke="#3b4045" stroke-width="1.4"/> <rect x="87.5" y="60" width="9" height="2.2" rx="1" fill="#9ea2a6"/> <path d="M97 91h6l-1.4 7h-3.2z" fill="#b9bcbf"/> <path d="M100 98l-1.3 3h2.6z" fill="#e7a24a"/> <path d="M56 150h88l8 13H48z" fill="url(#p1s-pp)"/> <path d="M56 150h88" stroke="#e9d3a2" stroke-width="1" opacity=".7"/> <path d="M86 132h28v18H86z" fill="#2850E0"/> <path d="M86 132h28v4H86z" fill="#5b7df0"/> <path d="M89 125h22v7H89z" fill="#2850E0" opacity=".55"/> <path d="M41 168 L41 44 L80 44 L52 168z" fill="url(#p1s-pr)" opacity=".55"/> </g> <rect x="41" y="44" width="118" height="124" rx="5" fill="none" stroke="#fff" stroke-opacity=".14"/> <rect x="155" y="92" width="2.5" height="22" rx="1.2" fill="#8d9298"/> <rect x="40" y="181" width="16" height="4" rx="1.5" fill="#0c0d0e"/> <rect x="144" y="181" width="16" height="4" rx="1.5" fill="#0c0d0e"/> </svg>';

const API = '/api/p1s';
const SPEEDS = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const TILE_MS = 5000;
const PAGE_MS = 3000;

let printerOpen = false;

const ic = (d, sw) => `<svg class="p3-i" viewBox="0 0 24 24" aria-hidden="true">${sw ? `<g fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</g>` : `<g fill="currentColor">${d}</g>`}</svg>`;
const I = {
  pause: ic('<rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/>'),
  play: ic('<path d="M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.4-6.8c.6-.4.6-1.3 0-1.7L9.6 4.3C8.9 3.9 8 4.4 8 5.2z"/>'),
  stop: ic('<rect x="6" y="6" width="12" height="12" rx="2.2"/>'),
  bulb: ic('<path d="M9 19.5h6v1.2a1.3 1.3 0 0 1-1.3 1.3h-3.4A1.3 1.3 0 0 1 9 20.7z"/><path d="M12 2a7 7 0 0 0-4.2 12.6c.7.5 1.2 1.3 1.2 2.2v.9h6v-.9c0-.9.5-1.7 1.2-2.2A7 7 0 0 0 12 2z"/>'),
  expand: ic('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', 2.2),
  close: ic('<path d="M6 6l12 12M18 6L6 18"/>', 2.4),
  nozzle: ic('<path d="M7 3h10v7h-3v4l-2 3.5L10 14v-4H7z"/><path d="M9 20.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'),
  bed: ic('<path d="M8 3.5c-1.2 1.6 1.2 3.2 0 4.8s1.2 3.2 0 4.8M12 3.5c-1.2 1.6 1.2 3.2 0 4.8s1.2 3.2 0 4.8M16 3.5c-1.2 1.6 1.2 3.2 0 4.8s1.2 3.2 0 4.8"/><path d="M3 17.5h18v3H3z" fill="currentColor"/>', 1.8),
  speed: ic('<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4.5-5"/>', 2.2),
  retry: ic('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>', 2.2),
};

export async function fetchStatus() {
  try {
    const r = await fetch(`${API}/status`, { cache: 'no-store', credentials: 'same-origin' });
    const j = await r.json().catch(() => null);
    return j && typeof j === 'object' ? j : { reachable: false, connected: false, state: 'Offline' };
  } catch { return { reachable: false, connected: false, state: 'Offline' }; }
}

async function sendCommand(action) {
  try {
    const r = await fetch(`${API}/command`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
    });
    const j = await r.json().catch(() => ({}));
    return !!(r.ok && j && j.ok);
  } catch { return false; }
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const online = (s) => !!(s && s.reachable !== false && s.connected);

// -> the plain facts every view draws.
export function model(s) {
  const on = online(s);
  const state = on ? String(s.state || 'Idle') : 'Offline';
  const paused = on && state === 'Paused';
  const failed = on && (state === 'Failed' || (n(s.printError) || 0) !== 0);
  const active = on && !!s.active;
  const finished = on && state === 'Finished';
  const pct = Math.max(0, Math.min(100, Math.round(n(s && s.percent) || 0)));
  const mins = Math.max(0, Math.round(n(s && s.remainingMin) || 0));
  const tone = !on ? 'off' : failed ? 'err' : paused ? 'amber' : active ? 'green' : finished ? 'green' : 'idle';
  return { on, state, paused, failed, active, finished, pct: active || finished || failed ? pct : null, mins, tone };
}

export function fmtLeft(mins) {
  const h = Math.floor(mins / 60); const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

export function fmtDone(mins, now = new Date()) {
  const t = new Date(now.getTime() + mins * 60000);
  return t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

const color = (h) => (/^[0-9A-F]{6}$/i.test(String(h || '')) ? `#${h}` : '');

// ---- Home hub tile --------------------------------------------------------------------------------------------------------

export function printerTileHtml(name) {
  return `<button type="button" class="hub-tile hub-tile-printer" data-hub="printer"><span class="hub-ic hub-ic-printer"><span class="hub-tile-wash" aria-hidden="true"></span><span class="hub-tile-body"><span class="hpr" aria-hidden="true">${P1S_SVG}</span></span><span class="hpr-chip" data-hpr-chip hidden></span></span><b>${esc(name)}</b></button>`;
}

export function paintTile(root, s) {
  const chip = root.querySelector('[data-hpr-chip]');
  if (!chip) return;
  const m = model(s);
  const bar = m.active && m.pct != null;
  const text = bar ? `${m.pct}%` : m.on ? (m.failed ? 'Failed' : m.state) : 'Offline';
  chip.className = `hpr-chip ${bar ? (m.paused ? 'amber' : 'green') : m.failed ? 'err' : 'plain'}`;
  chip.innerHTML = `${bar ? `<i class="hpr-bar"><i style="width:${m.pct}%"></i></i>` : ''}<span>${esc(text)}</span>`;
  chip.hidden = false;
}

// Polls while the Home hub is open; skips while the 3D Printer page (which polls for itself) is on top. -> stop()
export function startTile(root) {
  let stopped = false;
  let timer = 0;
  const tick = async () => {
    if (stopped) return;
    if (!root.isConnected) { stop(); return; }
    if (!printerOpen && !document.hidden) {
      const s = await fetchStatus();
      if (!stopped && root.isConnected) paintTile(root, s);
    }
    if (!stopped) timer = setTimeout(tick, TILE_MS);
  };
  function stop() { stopped = true; clearTimeout(timer); }
  tick();
  return stop;
}

// ---- 3D Printer page ------------------------------------------------------------------------------------------------------

const R = 128;
const C = 2 * Math.PI * R;

function pageHtml() {
  return `
    <div class="p3-bg" aria-hidden="true"></div>
    ${backRow('3D Printer')}
    <div class="p3-conn" data-p3-conn><i></i><span>Connected</span></div>
    <section class="p3-job" data-p3-job>
      <div class="p3-ring" data-p3-ring>
        <svg viewBox="0 0 300 300" aria-hidden="true"><circle class="trk" cx="150" cy="150" r="${R}"/><circle class="arc" data-p3-arc cx="150" cy="150" r="${R}" stroke-dasharray="0 ${C}"/></svg>
        <div class="p3-ring-in">
          <span class="p3-prev"><img data-p3-prev alt="" decoding="async" hidden></span>
          <b class="p3-pct" data-p3-pct></b>
          <span class="p3-left" data-p3-left></span>
        </div>
      </div>
      <h2 class="p3-name" data-p3-name></h2>
      <p class="p3-meta" data-p3-meta></p>
      <div class="p3-stats">
        <div><span>Done at</span><b data-p3-done></b></div>
        <div><span>Layer</span><b data-p3-layer></b></div>
      </div>
      <div class="p3-fil" data-p3-fil></div>
      <div class="p3-acts">
        <button type="button" class="p3-btn p3-pause" data-p3-pause disabled><span class="p3-bi" data-p3-pause-ic>${I.pause}</span><span data-p3-pause-t>Pause</span></button>
        <button type="button" class="p3-btn p3-stop" data-p3-stop disabled>${I.stop}<span>Stop</span></button>
      </div>
    </section>
    <div class="p3-cam" data-p3-cam>
      <div class="p3-cam-box" data-p3-cam-box><img class="p3-stream" data-p3-stream alt=""></div>
      <span class="p3-live" data-p3-live hidden>LIVE</span>
      <button type="button" class="p3-rb p3-fs-open" data-p3-fs aria-label="Full screen">${I.expand}</button>
      <button type="button" class="p3-retry" data-p3-retry hidden>${I.retry}<span>Retry</span></button>
    </div>
    <div class="p3-grid">
      <div class="p3-t" data-p3-nozzle>${I.nozzle}<div><span>Nozzle</span><b></b></div></div>
      <div class="p3-t" data-p3-bed>${I.bed}<div><span>Bed</span><b></b></div></div>
      <div class="p3-t" data-p3-speed>${I.speed}<div><span>Speed</span><b></b></div></div>
      <button type="button" class="p3-t p3-light" data-p3-light aria-pressed="false" disabled>${I.bulb}<div><span>Light</span><b>Off</b></div></button>
    </div>
    <div class="p3-ams" data-p3-ams></div>
    <div class="p3-fsv" data-p3-fsv hidden>
      <div class="p3-fsv-box" data-p3-fsv-box></div>
      <span class="p3-live" data-p3-fs-live hidden>LIVE</span>
      <button type="button" class="p3-rb p3-fs-close" data-p3-fs-close aria-label="Close">${I.close}</button>
      <button type="button" class="p3-rb p3-fs-light" data-p3-fs-light aria-label="Light" aria-pressed="false" disabled>${I.bulb}</button>
    </div>
    <div class="p3-cf" data-p3-cf hidden>
      <div class="p3-cbox" role="alertdialog" aria-label="Stop the current print?">
        <h3>Stop the current print?</h3>
        <div class="p3-crow"><button type="button" class="p3-btn p3-cancel" data-p3-cancel>Cancel</button><button type="button" class="p3-btn p3-confirm" data-p3-confirm>Stop</button></div>
      </div>
    </div>`;
}

const tempHtml = (cur, tgt) => (cur == null ? '—' : `${Math.round(cur)}° <small>/ ${tgt == null ? '—' : `${Math.round(tgt)}°`}</small>`);

export function openPrinter() {
  const sheet = openSheet({ cls: 'hub printer', label: '3D Printer', html: pageHtml(), page: true, onClose: () => teardown() });
  printerOpen = true;
  const el = sheet.el;
  const $ = (q) => el.querySelector(q);
  const img = $('[data-p3-stream]');
  const camBox = $('[data-p3-cam-box]');
  const fsv = $('[data-p3-fsv]');
  const cf = $('[data-p3-cf]');
  let last = null;
  let lightWant = null;
  let lightUntil = 0;
  let busy = false;
  let timer = 0;
  let alive = true;
  let retryTimer = 0;
  let previewKey = '';

  // Camera: one stream for the page; the full-screen viewer borrows the same <img>.
  const live = (on) => { $('[data-p3-live]').hidden = !on; $('[data-p3-fs-live]').hidden = !on; $('[data-p3-retry]').hidden = on; };
  const attach = () => {
    if (!alive) return;
    clearTimeout(retryTimer);
    img.hidden = false;
    img.src = `${API}/webcam/stream?t=${Date.now()}`;
  };
  img.addEventListener('load', () => { if (alive && img.src.indexOf(`${API}/webcam/stream`) >= 0) live(true); });
  img.addEventListener('error', () => {
    if (!alive || !img.getAttribute('src') || img.src === BLANK) return;
    live(false);
    img.hidden = true;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (alive && last && online(last)) attach(); }, 10000);
  });
  function detach() {
    clearTimeout(retryTimer);
    img.src = BLANK;
    img.removeAttribute('src');
  }
  function teardown() {
    if (!alive) return;
    alive = false;
    printerOpen = false;
    clearTimeout(timer);
    detach();
    img.remove();
  }

  const openFs = () => { fsv.hidden = false; $('[data-p3-fsv-box]').append(img); };
  const closeFs = () => { if (fsv.hidden) return; camBox.append(img); fsv.hidden = true; };
  const openCf = () => { cf.hidden = false; $('[data-p3-cancel]').focus({ preventScroll: true }); };
  const closeCf = () => { cf.hidden = true; };
  sheet.onEscape = () => {
    if (!cf.hidden) { closeCf(); return true; }
    if (!fsv.hidden) { closeFs(); return true; }
    return false;
  };
  bindBack(sheet);

  function paintLight(on, enabled) {
    const b = $('[data-p3-light]');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.disabled = !enabled;
    b.querySelector('b').textContent = enabled ? (on ? 'On' : 'Off') : '—';
    const f = $('[data-p3-fs-light]');
    f.classList.toggle('on', on);
    f.setAttribute('aria-pressed', String(on));
    f.disabled = !enabled;
  }

  function paint(s) {
    if (!alive) return;
    last = s;
    const m = model(s);
    el.dataset.state = m.on ? m.state.toLowerCase() : 'offline';
    el.dataset.tone = m.tone;
    const conn = $('[data-p3-conn]');
    conn.hidden = false;
    conn.classList.toggle('off', !m.on);
    conn.querySelector('span').textContent = m.on ? 'Connected' : 'Offline';

    const arc = $('[data-p3-arc]');
    const frac = m.pct == null ? 0 : m.pct / 100;
    arc.setAttribute('stroke-dasharray', `${(C * frac).toFixed(1)} ${C.toFixed(1)}`);
    arc.style.display = frac > 0 ? '' : 'none';
    const pct = $('[data-p3-pct]');
    pct.textContent = m.pct == null ? (m.on ? m.state : 'Offline') : `${m.pct}%`;
    pct.classList.toggle('word', m.pct == null);
    const left = $('[data-p3-left]');
    left.innerHTML = m.active && m.mins > 0 ? `${esc(fmtLeft(m.mins))} <em>left</em>` : (m.pct != null ? esc(m.failed ? 'Failed' : m.state) : '');

    const name = m.on || s.displayName ? String(s.displayName || s.printName || '') : '';
    $('[data-p3-name]').textContent = name;
    const plate = n(s.plateIdx) || n(s.previewPlate);
    const meta = [];
    if (m.on && m.pct != null) meta.push(m.failed && m.state !== 'Failed' ? 'Error' : (s.stage || m.state));
    if (name && plate) meta.push(`Plate ${plate}`);
    if (name && s.plateType) meta.push(s.plateType);
    if (name && s.quality) meta.push(s.quality);
    const metaEl = $('[data-p3-meta]');
    metaEl.textContent = meta.join(' · ');
    metaEl.classList.toggle('err', m.failed);

    $('[data-p3-done]').textContent = m.active && m.mins > 0 ? fmtDone(m.mins) : '—';
    const ln = n(s.layerNum); const lt = n(s.totalLayers);
    $('[data-p3-layer]').textContent = lt ? `${ln || 0} / ${lt}` : '—';

    const fil = (Array.isArray(s.jobFilaments) ? s.jobFilaments : []).slice(0, 2);
    $('[data-p3-fil]').innerHTML = name ? fil.map((f) => `<span class="p3-fi"><i class="p3-sw" style="background:${color(f.color) || 'transparent'}"></i><b>${esc([f.type, f.slot].filter(Boolean).join(' · '))}</b>${n(f.usedG) != null ? `<span class="g">${Math.round(f.usedG)} g</span>` : ''}${n(f.remain) != null && f.remain >= 0 ? `<span class="r">${Math.round(f.remain)}% left</span>` : ''}</span>`).join('') : '';

    const key = name ? `${s.subtaskId || ''}-${plate || ''}-${name}` : '';
    const prev = $('[data-p3-prev]');
    if (key !== previewKey) {
      previewKey = key;
      if (key && m.on) {
        prev.onload = () => { prev.hidden = false; };
        prev.onerror = () => { prev.hidden = true; };
        prev.src = `${API}/preview?k=${encodeURIComponent(key)}`;
      } else { prev.hidden = true; prev.removeAttribute('src'); }
    }

    const pb = $('[data-p3-pause]');
    pb.disabled = busy || !m.on || !(m.active || m.paused);
    pb.dataset.act = m.paused ? 'resume' : 'pause';
    $('[data-p3-pause-t]').textContent = m.paused ? 'Resume' : 'Pause';
    $('[data-p3-pause-ic]').innerHTML = m.paused ? I.play : I.pause;
    $('[data-p3-stop]').disabled = busy || !m.on || !(m.active || m.paused);
    if (cf.hidden === false && !(m.on && (m.active || m.paused))) closeCf();

    $('[data-p3-nozzle] b').innerHTML = m.on ? tempHtml(n(s.nozzleTemp), n(s.nozzleTarget)) : '—';
    $('[data-p3-bed] b').innerHTML = m.on ? tempHtml(n(s.bedTemp), n(s.bedTarget)) : '—';
    $('[data-p3-speed] b').textContent = m.on ? (SPEEDS[n(s.speed)] || '—') : '—';
    if (lightWant != null && (Date.now() > lightUntil || !!s.lightsOn === lightWant)) lightWant = null;
    paintLight(m.on && (lightWant != null ? lightWant : !!s.lightsOn), m.on);

    const ams = (Array.isArray(s.ams) ? s.ams : []).slice(0, 4);
    while (ams.length < 4) ams.push({ tray: ams.length, type: '', color: '', active: false });
    $('[data-p3-ams]').innerHTML = ams.map((t, i) => {
      const c = color(t.color);
      const slot = `A${(n(t.tray) != null ? t.tray : i) + 1}`;
      return `<div class="p3-slot${m.on && t.active ? ' act' : ''}${t.type ? '' : ' empty'}"><i class="p3-sw" style="${c ? `background:${c}` : ''}"></i><b>${slot}</b><span>${esc(t.type || 'Empty')}</span></div>`;
    }).join('');

    if (img.naturalWidth > 0 && (img.getAttribute('src') || '').startsWith(`${API}/webcam/stream`)) live(true);
    if (m.on && !img.getAttribute('src') && $('[data-p3-retry]').hidden && alive) attach();
  }

  async function refresh() {
    clearTimeout(timer);
    const s = await fetchStatus();
    if (!alive) return;
    paint(s);
    timer = setTimeout(refresh, PAGE_MS);
  }

  async function act(action) {
    if (busy) return;
    busy = true;
    if (last) paint(last);
    await sendCommand(action);
    busy = false;
    if (!alive) return;
    setTimeout(() => { if (alive) refresh(); }, 600);
  }

  async function toggleLight() {
    if (!last || !online(last)) return;
    const cur = lightWant != null ? lightWant : !!last.lightsOn;
    lightWant = !cur;
    lightUntil = Date.now() + 8000;
    paintLight(lightWant, true);
    const ok = await sendCommand(lightWant ? 'light_on' : 'light_off');
    if (!alive) return;
    if (!ok) { lightWant = null; paint(last); }
    setTimeout(() => { if (alive) refresh(); }, 1200);
  }

  el.addEventListener('click', (e) => {
    const t = e.target;
    if (t === cf) { closeCf(); return; }
    const b = t.closest && t.closest('button');
    if (!b || b.disabled) return;
    if (b.matches('[data-p3-pause]')) act(b.dataset.act === 'resume' ? 'resume' : 'pause');
    else if (b.matches('[data-p3-stop]')) openCf();
    else if (b.matches('[data-p3-cancel]')) closeCf();
    else if (b.matches('[data-p3-confirm]')) { closeCf(); act('stop'); }
    else if (b.matches('[data-p3-light], [data-p3-fs-light]')) toggleLight();
    else if (b.matches('[data-p3-fs]')) openFs();
    else if (b.matches('[data-p3-fs-close]')) closeFs();
    else if (b.matches('[data-p3-retry]')) { live(false); $('[data-p3-retry]').hidden = true; attach(); }
  });

  $('[data-p3-conn]').hidden = true;
  refresh();
  return sheet;
}
