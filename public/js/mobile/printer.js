// v2.9.277: the P1S app (p1s.tflixapp.com) as a page of the phone app. Fed by /api/p1s
// (lib/p1s.js). v2.9.297: laid out like Taylor's picture of a printer dashboard: under the video the job, the P1S with its AMS and what
// each part is doing, the four spools, and the settings. A P1S has no chamber thermometer, so that place shows the chamber fan. It stays mounted while the home's state changes (smarthome.js only calls update()), so the video never restarts.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';
import { API, num, getStatus, view } from './p1s.js';
import { openViewer, stillImage } from './cameras.js';
import { b64, canPush, sameKey, whyNoPush } from './push.js';

const STATUS_MS = 2000;
const SNAP_MS = 400;
const RECYCLE_MS = 10 * 60 * 1000; // a long MJPEG grows Safari's memory: reconnect now and then
const LOST_MS = 10000;
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const SPEEDS = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };
const TZ = 'America/New_York';

const hex = (c) => (/^[0-9A-F]{6}$/i.test(c || '') ? `#${c}` : '');

const STOP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
const EXPAND = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
const CUBE = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>';

export function doneAt(min, now = Date.now()) {
  const end = new Date(now + min * 60000);
  const day = (d) => d.toLocaleDateString('en-US', { timeZone: TZ });
  const at = end.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  return day(end) === day(new Date(now)) ? `Done at ${at}` : `Done ${end.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' })} ${at}`;
}

// The plate picture without its wide clear margins, so the model fills the viewer.
export function trimmed(im) {
  try {
    const w = im.naturalWidth; const h = im.naturalHeight;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(im, 0, 0);
    const d = cx.getImageData(0, 0, w, h).data;
    let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < x0) return im.src;
    const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.06);
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  } catch { return im.src; }
}

// ---------- 3D Printer ----------
const ico = (d, w = 20) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const HOTEND = ico('<path d="M7.5 3.5h9v6.5h-2.5v3l-2 3-2-3v-3H7.5z"/><path d="M12 18.5v1a1.5 1.5 0 0 1-1.5 1.5H5"/>');
const HEATBED = ico('<path d="M8 3c-1.3 1.7 1.3 3.3 0 5s1.3 3.3 0 5M12 3c-1.3 1.7 1.3 3.3 0 5s1.3 3.3 0 5M16 3c-1.3 1.7 1.3 3.3 0 5s1.3 3.3 0 5"/><path d="M3 16.5h18v3H3zM6 19.5V21M18 19.5V21"/>');
const GAUGE = ico('<path d="M5 18.5a9 9 0 1 1 14 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14" r="1.3"/>');
const PLATE = ico('<path d="m12 5 9 5-9 5-9-5z"/><path d="m3 14.5 9 5 9-5"/>');
const SPOOLS = ico('<path d="M4 16.5h16M4 20h16M6 13V6.5A1.5 1.5 0 0 1 7.5 5h9A1.5 1.5 0 0 1 18 6.5V13M9 9h6M9 13h6"/>');
const DROP = ico('<path d="M12 3.5c3.5 4 5.5 7 5.5 10a5.5 5.5 0 0 1-11 0c0-3 2-6 5.5-10z"/>', 15);
const DRYNESS = { 1: 'Wet', 2: 'Humid', 3: 'Fair', 4: 'Dry', 5: 'Very dry' }; // the AMS's own five levels, when it sends no percent
const FANS = [['part', 'Part', 'fanPart'], ['aux', 'Auxiliary', 'fanAux'], ['chamber', 'Chamber', 'fanChamber']];
const BED_MAX = 100;
const BED_PRESETS = [0, 55, 60, 70, 80, 100];

const tile = (attr, icon, label, value, end = IC.chev(16)) => `<button type="button" class="px-tile" ${attr} disabled>${icon}<span><small>${label}</small><b ${value}>—</b></span>${end}</button>`;
const callout = (cls, icon, label, value) => `<div class="px-call ${cls}"><small>${icon}${label}</small><b ${value}>—</b></div>`;

const PAGE = `<div class="m-wrap px" data-px>
  <div class="px-head">
    <div class="px-bar"><h1 class="m-top-title" data-px-name>3D Printer</h1><span class="px-state" data-px-state><i class="px-dot dim"></i>Connecting…</span></div>
    <div class="px-cam" data-px-cam role="button" tabindex="0" aria-label="Camera, full screen">
      <img class="px-img" alt="Printer camera" data-px-img>
      <div class="px-off" data-px-off hidden>${IC.camera(38)}<span>Camera offline</span><button type="button" class="m-act-btn" data-px-retry>Retry</button></div>
      <span class="px-live off" data-px-live><i class="px-dot red"></i>LIVE</span>
      <span class="px-expand">${EXPAND}</span>
    </div>
  </div>
  <section class="px-card" data-px-job><p class="px-none">No active print job</p></section>
  <section class="px-rig" data-px-rig>
    ${callout('a', HOTEND, 'Hotend', 'data-px-nozzle')}
    ${callout('b', '<i class="px-disc" data-px-disc></i>', 'Filament', 'data-px-active')}
    ${callout('c', IC.fan(20), 'Chamber fan', 'data-px-chamber')}
    ${callout('d', HEATBED, 'Heatbed', 'data-px-bed')}
    <div class="px-machine"><i class="px-glow"></i><img src="/img/printer/p1s-ams.webp" width="132" height="221" alt="Bambu Lab P1S with an AMS on top">
      <svg viewBox="0 0 152 234" width="152" height="234" aria-hidden="true" data-px-lines></svg></div>
  </section>
  <section class="px-card px-amsbar">${SPOOLS}<b>AMS</b><span data-px-humid></span></section>
  <div class="px-ams" data-px-ams></div>
  <div class="px-fil" data-px-fil hidden></div>
  <div class="px-tiles">
    ${tile('data-px-open="speed"', GAUGE, 'Speed', 'data-px-speed')}
    ${tile('data-px-open="bed"', HEATBED, 'Heatbed', 'data-px-bed2')}
    ${tile('data-px-open="fans"', IC.fan(20), 'Fans', 'data-px-fans')}
    <div class="px-tile">${IC.bulb(20)}<span><small>Light</small><b data-px-light-t>—</b></span><button type="button" class="m-switch green" role="switch" aria-checked="false" aria-label="Chamber light" data-px-light disabled><i></i></button></div>
    <div class="px-tile">${PLATE}<span><small>Build plate</small><b data-px-plate-t>—</b></span></div>
    <div class="px-tile">${IC.bell(20)}<span><small>Alerts</small><b data-px-push-t>Off</b></span><button type="button" class="m-switch green" role="switch" aria-checked="false" aria-label="3D printer notifications" data-px-push disabled><i></i></button></div>
  </div>
  <p class="px-note" data-px-push-note hidden></p>
  <footer class="px-foot"><span data-px-conn><i class="px-dot dim"></i>Waiting for the printer</span><span data-px-ago></span></footer>
</div>`;

const hm = (min) => { const m = Math.max(0, Math.round(min)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
const slotName = (t, i) => { const n = num(t.tray) ?? i; return `${'ABCD'[Math.floor(n / 4)] || 'A'}${(n % 4) + 1}`; };
const kept = (t) => (num(t.remain) !== null && t.remain >= 0 ? Math.min(100, Math.round(t.remain)) : null);
// The lines from each card to its part, in the 152 x 234 box around the picture; the filament's goes to the spool in use.
const lines = (slot) => {
  const x = [40, 63, 88, 114][slot] ?? 114;
  return [['M0 64H12L26 117H76', 76, 117], ['M0 170H12L30 143H47', 47, 143], ['M152 170H141L119 202H92', 92, 202], ...(slot === null ? [] : [[`M152 64H144L${x + 11} 28H${x}`, x, 28]])]
    .map(([d, cx, cy]) => `<path d="${d}"/><circle cx="${cx}" cy="${cy}" r="2.6"/>`).join('');
};

export function mountPrinter(stage, ctx) {
  stage.innerHTML = PAGE;
  const root = stage.firstElementChild;
  const $ = (q) => root.querySelector(q);
  const drawn = new WeakMap();
  const set = (q, html) => { const el = $(q); if (el && drawn.get(el) !== html) { drawn.set(el, html); el.innerHTML = html; } }; // only what changed
  let alive = true;
  let last = null; let lastAt = 0;
  let viewer = null;

  // Camera: the live stream, or quick stills when it fails. One <img>: full screen borrows it, so there is never a second stream.
  const cam = $('[data-px-cam]');
  const img = $('[data-px-img]');
  let tries = 0; let retry = 0; let recycle = 0; let snaps = 0; let snapping = false; let running = 0;
  const picture = (ok) => { $('[data-px-off]').hidden = ok; $('[data-px-live]').classList.toggle('off', !ok); };
  const shape = () => { if (img.naturalWidth > 1) cam.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`; };
  const cut = () => { // Safari only closes an MJPEG connection when the picture gets another source
    clearTimeout(retry); clearTimeout(recycle); clearInterval(snaps);
    running++;
    img.onload = null; img.onerror = null;
    if (img.getAttribute('src')) img.src = BLANK;
  };
  const snap = (run) => {
    if (snapping) return;
    snapping = true;
    stillImage(`${API}/webcam/snapshot`).then((url) => {
      snapping = false;
      if (!alive || run !== running) { URL.revokeObjectURL(url); return; }
      const old = img.src;
      img.onload = shape; img.src = url; picture(true);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
    }, () => { snapping = false; if (alive && run === running) picture(false); });
  };
  const stream = () => {
    cut();
    img.onload = () => { shape(); picture(true); tries = 0; };
    img.onerror = () => {
      cut();
      const run = running;
      if (++tries <= 3) { retry = setTimeout(stream, 1500 * tries); return; }
      snap(run);
      snaps = setInterval(() => snap(run), SNAP_MS);
      recycle = setTimeout(() => { tries = 0; stream(); }, 60000); // then the live stream again
    };
    img.src = `${API}/webcam/stream?t=${Date.now()}`;
    recycle = setTimeout(stream, RECYCLE_MS);
  };
  const expand = () => {
    if (viewer || !$('[data-px-off]').hidden) return;
    ctx.haptic(6);
    viewer = openViewer(img, { label: 'Printer camera', onClose: () => { cam.prepend(img); viewer = null; } });
  };

  // Plate picture
  let plateKey = ''; let plate = null; let plateAt = 0;
  const loadPlate = (key) => {
    if (key !== plateKey) { plateKey = key; plate = null; plateAt = 0; }
    if (!key || plate || Date.now() - plateAt < 30000) return;
    plateAt = Date.now();
    const im = new Image();
    im.onload = () => { if (alive && key === plateKey) { plate = trimmed(im); if (last) paint(last); } };
    im.src = `${API}/preview?k=${encodeURIComponent(key)}&t=${plateAt}`;
  };
  const showPlate = () => {
    if (viewer || !plate) return;
    ctx.haptic(6);
    const im = new Image();
    im.className = 'px-img'; im.alt = 'Plate preview'; im.src = plate;
    viewer = openViewer(im, { cls: 'plate', label: 'Plate preview', onClose: () => { viewer = null; } });
  };

  // Status
  let light = null; let lightUntil = 0; let sending = false;
  const temp = (now, to, on) => (on && num(now) !== null ? `${Math.round(now)}°<small> / ${num(to) === null ? '—' : Math.round(to)}°</small>` : '—');
  function paintJob(s, v) {
    set('[data-px-job]', v.job ? '<div class="px-job"><button type="button" class="px-thumb" data-px-plate aria-label="Plate preview"></button><div class="px-job-tx" data-px-job-tx></div></div><div class="px-run"><div data-px-run-l></div><div data-px-acts></div><div data-px-run-r></div></div>' : '<p class="px-none">No active print job</p>');
    if (!v.job) return;
    set('[data-px-plate]', plate ? `<img src="${esc(plate)}" alt="">` : CUBE);
    $('[data-px-plate]').disabled = !plate;
    const paused = v.state === 'Paused';
    const plateNo = s.plateIdx || s.previewPlate;
    const specs = [plateNo ? `Plate ${Number(plateNo)}` : '', s.quality].filter(Boolean).join(' · ');
    set('[data-px-job-tx]', `<h2>${esc(s.displayName || s.printName || 'Print job')}</h2>
        ${specs ? `<p class="px-spec">${esc(specs)}</p>` : ''}
        <p class="px-meta"><b>${v.pct}%</b><span class="${v.active && !paused ? '' : v.tone}">${esc(v.label)}</span></p>
        <div class="px-prog" role="progressbar" aria-valuenow="${v.pct}" aria-valuemin="0" aria-valuemax="100"><i class="${v.tone}" style="width:${v.pct}%"></i></div>`);
    const began = v.active && s.startedAt ? Date.parse(s.startedAt) : NaN;
    const known = v.active && num(s.remainingMin) !== null && (s.remainingMin > 0 || v.state !== 'Preparing');
    set('[data-px-run-l]', `${Number.isFinite(began) ? `<p>Elapsed <b>${hm((Date.now() - began) / 60000)}</b></p>` : ''}${s.totalLayers > 0 ? `<p>Layer ${num(s.layerNum) || 0} / ${s.totalLayers}</p>` : ''}`);
    set('[data-px-run-r]', known ? `<p>Remaining <b>${s.remainingMin < 1 ? '&lt;1m' : hm(s.remainingMin)}</b></p>${v.state === 'Printing' && s.remainingMin > 0 ? `<p>${esc(doneAt(s.remainingMin))}</p>` : ''}` : '');
    const off = sending ? ' disabled' : '';
    set('[data-px-acts]', v.active ? `<button type="button" class="px-act stop" data-px-cmd="stop" aria-label="Stop"${off}>${STOP}</button><button type="button" class="px-act ${paused ? 'go' : 'hold'}" data-px-cmd="${paused ? 'resume' : 'pause'}" aria-label="${paused ? 'Resume' : 'Pause'}"${off}>${paused ? IC.play(18) : IC.pause(18)}</button>` : '');
  }
  function paint(s) {
    last = s;
    const v = view(s);
    set('[data-px-state]', `<i class="px-dot ${v.tone}"></i>${esc(v.state)}`);
    loadPlate(v.job && s.printName ? [s.printName, s.subtaskId, s.plateIdx, s.previewPlate].join('|') : '');
    paintJob(s, v);
    set('[data-px-nozzle]', temp(s.nozzleTemp, s.nozzleTarget, v.on));
    set('[data-px-bed]', temp(s.bedTemp, s.bedTarget, v.on));
    set('[data-px-bed2]', temp(s.bedTemp, s.bedTarget, v.on));
    const pct = (n) => (v.on && num(n) !== null ? (n > 0 ? `${n}%` : 'Off') : '—');
    set('[data-px-chamber]', pct(s.fanChamber));
    const top = Math.max(...FANS.map(([, , k]) => num(s[k]) ?? -1));
    set('[data-px-fans]', !v.on || top < 0 ? '—' : top ? FANS.filter(([, , k]) => s[k] > 0).map(([, , k]) => `${s[k]}%`).join(' · ') : 'Off');
    set('[data-px-plate-t]', esc((v.job && s.plateType) || '—'));
    root.querySelectorAll('[data-px-open]').forEach((b) => { b.disabled = !v.on; });
    set('[data-px-speed]', v.on ? SPEEDS[s.speed] || 'Standard' : '—');
    if (light !== null && (Date.now() > lightUntil || !!s.lightsOn === light)) light = null;
    const lit = v.on && (light !== null ? light : !!s.lightsOn);
    const sw = $('[data-px-light]');
    sw.classList.toggle('on', lit); sw.setAttribute('aria-checked', String(lit)); sw.disabled = !v.on;
    set('[data-px-light-t]', v.on ? (lit ? 'On' : 'Off') : '—');
    $('[data-px-light-t]').classList.toggle('green', lit);
    $('[data-px-rig]').classList.toggle('lit', lit);
    const ams = Array.isArray(s.ams) ? s.ams.slice() : [];
    while (ams.length < 4) ams.push({ tray: ams.length });
    set('[data-px-ams]', ams.map((t, i) => {
      const left = kept(t);
      return `<div class="px-slot${v.on && t.active ? ' on' : ''}${t.type ? '' : ' empty'}"><em>${slotName(t, i)}</em><span class="px-spool" style="--c:${hex(t.color) || '#55556a'};--used:${left === null ? 0 : 100 - left}%"></span><span>${esc(t.type || 'Empty')}${left === null ? '' : ` ${left}%`}</span></div>`;
    }).join(''));
    const at = v.on ? ams.findIndex((t) => t.active) : -1;
    const using = at >= 0 && ams[at].type ? ams[at] : null;
    set('[data-px-active]', using ? `${slotName(using, at)} · ${esc(using.type)}` : '—');
    $('[data-px-disc]').style.setProperty('--c', using ? hex(using.color) || '#55556a' : 'transparent');
    set('[data-px-lines]', lines(using ? (num(using.tray) ?? at) % 4 : null));
    const damp = (v.on && s.amsUnits) || [];
    set('[data-px-humid]', damp.map((u) => (num(u.humidity) !== null ? `${u.humidity}%` : DRYNESS[u.level] || '')).filter(Boolean).map((t) => `${DROP}${t}`).join(' '));
    const fil = v.job ? (s.jobFilaments || []).filter((f) => f.type && (f.usedG > 0 || kept(f) !== null)) : []; // only when it adds to the spools above
    $('[data-px-fil]').hidden = !fil.length;
    set('[data-px-fil]', fil.map((f) => `<p><i style="background:${hex(f.color) || '#55556a'}"></i>${esc([f.type, f.slot, f.usedG > 0 ? `${Math.round(f.usedG)} g` : '', num(f.remain) !== null && f.remain >= 0 ? `${Math.round(f.remain)}% left` : ''].filter(Boolean).join(' · '))}</p>`).join(''));
    set('[data-px-conn]', v.on ? '<i class="px-dot green"></i>Printer connected' : `<i class="px-dot dim"></i>${s.reachable === false ? 'P1S app not reachable' : 'Waiting for the printer'}`);
    const ago = s.lastUpdate ? Math.round((Date.now() - new Date(s.lastUpdate).getTime()) / 1000) : NaN;
    set('[data-px-ago]', !Number.isFinite(ago) ? '' : ago < 5 ? 'just now' : ago < 60 ? `${ago}s ago` : `${Math.floor(ago / 60)}m ago`);
  }
  let timer = 0;
  async function poll() {
    clearTimeout(timer);
    if (document.hidden) return;
    const s = await getStatus();
    if (!alive) return;
    if (s) { lastAt = Date.now(); paint(s); } else if (Date.now() - lastAt > LOST_MS) paint({ reachable: false }); // one missed answer changes nothing
    clearTimeout(timer);
    timer = setTimeout(poll, STATUS_MS);
  }
  const send = async (action, more = {}) => {
    const r = await postJ(`${API}/command`, { action, ...more }).catch(() => null);
    const ok = !!(r && r.ok);
    if (!alive) return ok;
    if (r && r.refused) ctx.toast('The printer refused that. Changes from here need Developer Mode on the P1S.');
    else if (!ok) ctx.toast('The printer didn’t take that. Try again.');
    else if (r.confirmed === false) ctx.toast('Sent, but the printer hasn’t confirmed it.');
    return ok;
  };
  const change = async (action, more) => { ctx.haptic(10); const ok = await send(action, more); if (alive) setTimeout(() => { if (alive) poll(); }, 500); return ok; };

  // Settings
  const midPrint = () => !!(last && view(last).active);
  const WARN = '<p class="px-warn">This changes the print that is running.</p>';
  function openSpeed() {
    const sheet = ctx.openSheet({ title: 'Speed', html: `<div class="px-opts" role="radiogroup" aria-label="Speed">${Object.entries(SPEEDS).map(([k, t]) => `<button type="button" role="radio" aria-checked="${Number(k) === last.speed}" data-v="${k}"><span>${t}</span><small>${{ 1: 50, 2: 100, 3: 124, 4: 166 }[k]}%</small></button>`).join('')}</div>${midPrint() ? WARN : ''}` });
    sheet.body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      ctx.closeSheet();
      await change('speed', { value: Number(b.dataset.v) });
    });
  }
  function openBed() {
    let to = Math.min(BED_MAX, Math.max(0, Math.round(num(last.bedTarget) || 0)));
    const sheet = ctx.openSheet({ title: 'Heatbed', html: `<div class="px-step"><button type="button" data-by="-5" aria-label="Cooler">${IC.minus(22)}</button><b data-to aria-live="polite"></b><button type="button" data-by="5" aria-label="Warmer">${IC.plus(22)}</button></div>
      <div class="px-chips">${BED_PRESETS.map((t) => `<button type="button" data-t="${t}">${t ? `${t}°` : 'Off'}</button>`).join('')}</div>${midPrint() ? WARN : ''}<button type="button" class="m-act-btn pri px-set" data-set>Set</button>` });
    const show = () => { sheet.body.querySelector('[data-to]').textContent = to ? `${to}°C` : 'Off'; sheet.body.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', Number(b.dataset.t) === to)); };
    show();
    sheet.body.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.by) to = Math.min(BED_MAX, Math.max(0, to + Number(b.dataset.by)));
      else if (b.dataset.t) to = Number(b.dataset.t);
      else { ctx.closeSheet(); await change('bed_temp', { value: to }); return; }
      ctx.haptic(6);
      show();
    });
  }
  function openFans() {
    const word = (n) => (n > 0 ? `${n}%` : 'Off');
    const sheet = ctx.openSheet({ title: 'Fans', html: `${FANS.map(([k, t, f]) => `<div class="px-fan"><b>${t}</b><div class="m-slider-wrap"><input type="range" class="m-range cool" min="0" max="100" step="10" value="${num(last[f]) || 0}" data-fan="${k}" aria-label="${t} fan"><span class="m-range-val" data-rval>${word(num(last[f]) || 0)}</span></div></div>`).join('')}${midPrint() ? '<p class="px-warn">The print sets its fans as it goes, so it can change these again.</p>' : ''}` });
    sheet.body.addEventListener('input', (e) => { e.target.closest('.px-fan').querySelector('[data-rval]').textContent = word(Number(e.target.value)); });
    sheet.body.addEventListener('change', async (e) => {
      const { fan } = e.target.dataset; const field = FANS.find(([k]) => k === fan)[2];
      if (await change('fan', { fan, value: Number(e.target.value) }) || !sheet.body.isConnected) return;
      e.target.value = num(last[field]) || 0; // it did not take: back to what it is
      e.target.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  // Notifications: their own worker, so they sit beside Luma's on the same phone (one worker can only be signed up to one sender).
  const pushSw = $('[data-px-push]');
  const note = (t) => { const el = $('[data-px-push-note]'); el.textContent = t; el.hidden = !t; };
  const pushUi = (on, can = true) => { const t = $('[data-px-push-t]'); t.textContent = on ? 'On' : 'Off'; t.classList.toggle('green', on); pushSw.classList.toggle('on', on); pushSw.setAttribute('aria-checked', String(on)); pushSw.disabled = !can; };
  const worker = async (make) => {
    const all = await navigator.serviceWorker.getRegistrations();
    let reg = all.find((r) => new URL(r.scope).pathname === '/printer-push/');
    if (!reg && make) reg = await navigator.serviceWorker.register('/printer-push.js', { scope: '/printer-push/' });
    if (!reg || reg.active) return reg;
    await new Promise((ok, no) => {
      const w = reg.installing || reg.waiting;
      const done = () => { if (reg.active || w.state === 'activated') ok(); else if (w.state === 'redundant') no(new Error('worker')); };
      if (!w) { no(new Error('worker')); return; }
      w.addEventListener('statechange', done);
      done();
      setTimeout(() => no(new Error('worker')), 10000);
    });
    return reg;
  };
  const signUp = (sub) => { const j = sub.toJSON(); return postJ(`${API}/push/subscribe`, { endpoint: j.endpoint, keys: j.keys }); };
  async function initPush() {
    if (!canPush()) { note(whyNoPush()); return; }
    if (Notification.permission === 'denied') { note('Blocked in your phone’s Settings'); return; }
    let sub = null;
    try { const reg = await worker(false); sub = reg && Notification.permission === 'granted' ? await reg.pushManager.getSubscription() : null; } catch { /* off */ }
    if (!alive) return;
    pushUi(!!sub);
    if (!sub) return;
    const st = await postJ(`${API}/push/status`, { endpoint: sub.endpoint }).catch(() => null);
    if (st && st.ok && !st.subscribed) signUp(sub).catch(() => {}); // the P1S app lost it: say it again
  }
  async function togglePush() {
    const on = !pushSw.classList.contains('on');
    pushUi(on, false);
    note('');
    try {
      if (on) {
        if (await Notification.requestPermission() !== 'granted') { const no = Notification.permission === 'denied'; pushUi(false, !no); if (no) note('Blocked in your phone’s Settings'); return; }
        const k = await getJ(`${API}/push/key`);
        if (!k || !k.key) throw new Error('key');
        const key = b64(k.key);
        const reg = await worker(true);
        let sub = await reg.pushManager.getSubscription();
        if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
        sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        const r = await signUp(sub);
        if (!r || !r.ok) { await sub.unsubscribe().catch(() => {}); throw new Error('save'); }
      } else {
        const reg = await worker(false);
        const sub = reg && await reg.pushManager.getSubscription();
        if (sub) { await postJ(`${API}/push/unsubscribe`, { endpoint: sub.endpoint }).catch(() => null); await sub.unsubscribe(); }
      }
      pushUi(on);
    } catch { pushUi(!on); note('Couldn’t change notifications. Try again.'); }
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-px-retry]')) { ctx.haptic(6); tries = 0; stream(); return; }
    if (e.target.closest('[data-px-cam]')) { expand(); return; }
    if (e.target.closest('[data-px-plate]')) { showPlate(); return; }
    if (e.target.closest('[data-px-push]')) { ctx.haptic(6); togglePush(); return; }
    if (e.target.closest('[data-px-light]')) {
      ctx.haptic(10);
      const want = !$('[data-px-light]').classList.contains('on');
      light = want; lightUntil = Date.now() + 6000;
      paint(last);
      if (!await send(want ? 'light_on' : 'light_off') && alive) { light = null; paint(last); }
      return;
    }
    const open = e.target.closest('[data-px-open]');
    if (open) { ctx.haptic(6); ({ speed: openSpeed, bed: openBed, fans: openFans })[open.dataset.pxOpen](); return; }
    const b = e.target.closest('[data-px-cmd]');
    if (!b || sending) return;
    if (b.dataset.pxCmd === 'stop' && !window.confirm('Stop the current print?')) return;
    ctx.haptic(10);
    sending = true; paint(last);
    await send(b.dataset.pxCmd);
    sending = false;
    if (alive) { paint(last); poll(); }
  });
  cam.addEventListener('keydown', (e) => { if (e.target === cam && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); expand(); } });

  const shown = () => { // an iPhone freezes the stream in the background
    if (document.hidden) { cut(); clearTimeout(timer); } else { tries = 0; stream(); poll(); }
  };
  document.addEventListener('visibilitychange', shown);
  lastAt = Date.now();
  stream();
  poll();
  initPush();
  getJ(`${API}/name`).then((d) => { if (alive && d && d.name) $('[data-px-name]').textContent = d.name; }).catch(() => {});
  return {
    root,
    update() {},
    stop() {
      if (!alive) return;
      if (viewer) viewer.close();
      alive = false;
      cut();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', shown);
    },
  };
}
