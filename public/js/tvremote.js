// TV's remote: tap a room's TV on the TV's screen and this full-screen panel opens for that room (the R1 look: the TV and what is playing on the
// left, a remote on the right). Only the control groups the room's TV has are drawn; the server (lib/tvctl.js) decides what each tap is.
// A tap shows its pressed state on the first frame (press.js); holding a direction or a volume button repeats it, one request at a time.
import { esc, tileHtml } from './util.js';
import { openSheet, backRow, bindBack } from './sheet.js';
import { subscribe } from './store.js';

const P = {
  power: 'M13 3h-2v10h2V3zm4.83 2.17-1.42 1.42A6.92 6.92 0 0 1 19 12c0 3.87-3.13 7-7 7A6.995 6.995 0 0 1 7.58 6.58L6.17 5.17A8.932 8.932 0 0 0 3 12a9 9 0 0 0 18 0c0-2.74-1.23-5.18-3.17-6.83z',
  vol: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z',
  mute: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  minus: 'M19 13H5v-2h14v2z',
  play: 'M8 5v14l11-7z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
  next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z',
  prev: 'M6 6h2v12H6zm3.5 6 8.5 6V6z',
  rew: 'M11 18V6l-8.5 6 8.5 6zm.5-6 8.5 6V6l-8.5 6z',
  fwd: 'M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
  home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
  menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
  up: 'M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z',
  down: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z',
  left: 'M15.41 16.59 10.83 12l4.58-4.59L14 6l-6 6 6 6z',
  right: 'M8.59 16.59 13.17 12 8.59 7.41 10 6l6 6-6 6z',
  tv: 'M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z',
};
const mi = (n) => `<svg class="tvr-i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;
const EQ = '<span class="tvc-eq"><i></i><i></i><i></i><i></i></span>';
const PAUSE = '<span class="tvc-eq pause"><i></i><i></i></span>';
const okArt = (p) => (typeof p === 'string' && /^\/api\/(media\/|luma\/img\/plex\?)/.test(p) ? p : '');
const clock = (s) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const x = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
const btn = (cls, a, icon, label, extra = '') => `<button type="button" class="tvr-b ${cls}" data-a="${a}"${extra} aria-label="${esc(label)}">${icon}</button>`;
const appBadge = (k) => `<span class="tvr-ab ${esc(k)}">${k === 'nt' ? 'N' : k === 'tv' ? mi('tv') : ''}</span>`;

function dpadHtml() {
  const arrow = (a, ic, label) => `<button type="button" class="tvr-b tvr-ar ${a}" data-a="${a}" data-hold aria-label="${label}">${mi(ic)}</button>`;
  return `<div class="tvr-dpad">${arrow('up', 'up', 'Up')}${arrow('down', 'down', 'Down')}${arrow('left', 'left', 'Left')}${arrow('right', 'right', 'Right')}<button type="button" class="tvr-b tvr-ok" data-a="ok" aria-label="OK">OK</button></div>`;
}

function remoteHtml(c) {
  const parts = [];
  if (c.power || c.dpad) {
    const pw = c.power ? btn(`tvr-pw${c.on ? ' on' : ''}`, 'power', mi('power'), 'Power', ' data-power') : '';
    const mn = c.dpad ? btn('tvr-pw tvr-mn', 'menu', mi('menu'), 'Menu') : '';
    parts.push(`<div class="tvr-top${pw && mn ? '' : ' one'}">${pw}${mn}</div>`);
  }
  if (c.dpad) {
    const pill = c.vol
      ? `<div class="tvr-vpill">${btn('tvr-vp', 'vol_up', mi('add'), 'Volume up', ' data-hold')}${c.mute ? btn('tvr-vp tvr-vm', 'mute', `<span data-mute>${mi('vol')}</span>`, 'Mute') : ''}${btn('tvr-vp', 'vol_down', mi('minus'), 'Volume down', ' data-hold')}</div>`
      : '';
    parts.push(`<div class="tvr-mid${pill ? '' : ' nopill'}">${dpadHtml()}${pill}</div>`);
    const nav = [['back', 'back', 'Back'], ['home', 'home', 'Home']];
    parts.push(`<div class="tvr-nav">${nav.map(([a, ic, t]) => `<div class="tvr-nv">${btn('tvr-rb', a, mi(ic), t)}<span>${t}</span></div>`).join('')}</div>`);
  }
  // A TV without a D-pad has its volume here too: a row of down, mute, up.
  if (!c.dpad && c.vol) parts.push(`<div class="tvr-vpill h">${btn('tvr-vp', 'vol_down', mi('minus'), 'Volume down', ' data-hold')}${c.mute ? btn('tvr-vp tvr-vm', 'mute', `<span data-mute>${mi('vol')}</span>`, 'Mute') : ''}${btn('tvr-vp', 'vol_up', mi('add'), 'Volume up', ' data-hold')}</div>`);
  // Play/pause, previous and next are on the track pad (the D-pad's keys) when the TV has one; a TV without a D-pad keeps its transport row.
  if (!c.dpad && (c.pp || c.prev || c.next || c.seek)) {
    const t = [];
    if (c.seek) t.push(btn('tvr-sm', 'seek_back', mi('rew'), 'Back'));
    if (c.prev) t.push(btn('tvr-sm', 'prev', mi('prev'), 'Previous'));
    if (c.pp) t.push(btn('tvr-big solid', 'play_pause', `<span data-pp>${mi(c.playing ? 'pause' : 'play')}</span>`, 'Play or pause'));
    if (c.next) t.push(btn('tvr-sm', 'next', mi('next'), 'Next'));
    if (c.seek) t.push(btn('tvr-sm', 'seek_fwd', mi('fwd'), 'Forward'));
    parts.push(`<div class="tvr-tr n${t.length}">${t.join('')}</div>`);
  }
  if (c.apps && c.apps.length) parts.push(`<div class="tvr-apps">${c.apps.map((a) => `<button type="button" class="tvr-b tvr-app" data-a="app" data-v="${esc(a.k)}" aria-label="${esc(a.name)}">${appBadge(a.ab)}<span>${esc(a.name)}</span></button>`).join('')}</div>`);
  return parts.length ? `<div class="tvr-remote${parts.length < 4 ? ' few' : ''}">${parts.join('')}</div>` : '';
}

function screenHtml(card) {
  const on = card.state !== 'off';
  const art = okArt(card.art);
  if (!on) return '<div class="tvc-screen off"><i class="tvc-glare"></i></div>';
  // The source (the Plex icon, the app's icon, or its name when it has no icon) sits in the top left corner of the screen.
  const src = card.ab ? `<span class="tvr-src icon" role="img" aria-label="${esc(card.app || '')}"><i class="tvc-ab ${esc(card.ab)}"></i></span>` : card.app ? `<span class="tvr-src">${esc(card.app)}</span>` : '';
  return `<div class="tvc-screen${card.state === 'paused' ? ' paused' : ''}${art ? '' : ' noart'}">${tileHtml(card)}${art ? `<img src="${esc(art)}" alt="" decoding="async">` : ''}${art ? src : ''}${card.state === 'paused' ? '<i class="tvc-pausemark"></i>' : ''}<i class="tvc-glare"></i></div>`;
}

function leftHtml(card) {
  const on = card.state !== 'off';
  const chip = card.state === 'playing' ? `<span class="tvc-chip on">${EQ}Playing</span>` : card.state === 'paused' ? `<span class="tvc-chip">${PAUSE}Paused</span>` : '<span class="tvc-chip off">Off</span>';
  const title = on ? (card.title || card.app || '') : 'Off';
  const pct = card.dur ? Math.min(1, card.pos / card.dur) : 0;
  const prog = on && card.dur ? `<div class="tvr-prog" data-prog><span data-pos>${clock(card.pos)}</span><div class="bar"><i data-bar style="transform:scaleX(${pct.toFixed(4)})"></i></div><span>${clock(card.dur)}</span></div>` : '';
  return `<div class="tvr-left"><div class="tvr-chip">${chip}</div><div class="tvr-tv"><div class="tvc-frame">${screenHtml(card)}</div><div class="tvc-stand"><i class="neck"></i><i class="base"></i></div></div>
    <div class="tvr-np"><h1${on ? '' : ' class="dim"'}>${esc(title)}</h1>${card.sub && on ? `<div class="sub">${esc(card.sub)}</div>` : ''}</div>
    ${prog}</div>`;
}

export function openRemote(room, name, seed) {
  const html = `
    <div class="hub-bg hub-bg-home" data-hub-bg><img src="/img/wallpaper-blur.jpg" alt="" decoding="async"></div>
    <i class="hub-scr" aria-hidden="true"></i>
    <i class="hub-scr-side" aria-hidden="true"></i>
    ${backRow(name)}
    <div class="tvr-body" data-body></div>`;
  let tick = 0;
  let offSub = () => {};
  let hold = null;
  let refreshT = 0;
  let laterT = 0;
  let pollT = 0;
  const sheet = openSheet({
    cls: 'hub tvs tvr', label: name, html, page: true,
    onClose: () => { clearTimeout(tick); clearTimeout(refreshT); clearTimeout(laterT); clearInterval(pollT); stopHold(); offSub(); },
  });
  bindBack(sheet);
  const el = sheet.el;
  const body = el.querySelector('[data-body]');
  const bg = el.querySelector('[data-hub-bg] img');
  if (bg) { const show = () => bg.classList.add('in'); if (bg.complete) show(); else bg.addEventListener('load', show, { once: true }); }
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  let S = { card: seed || { state: 'off', title: '', sub: '', app: '', ab: '', art: '', pos: 0, dur: 0 }, caps: { vol: '', apps: [] } };
  let sig = '';
  let anchor = performance.now();
  let painted = false;

  function paintMute() {
    const c = S.caps;
    const m = body.querySelector('[data-mute]');
    if (m) { const want = c.muted ? 'mute' : 'vol'; if (m.dataset.k !== want) { m.dataset.k = want; m.innerHTML = mi(want); } }
    const mb = body.querySelector('[data-a="mute"]');
    if (mb) mb.classList.toggle('on', !!c.muted);
  }
  function paintLive() {
    const c = S.caps;
    const pw = body.querySelector('[data-power]');
    if (pw) pw.classList.toggle('on', !!c.on);
    const pp = body.querySelector('[data-pp]');
    if (pp) { const want = c.playing ? 'pause' : 'play'; if (pp.dataset.k !== want) { pp.dataset.k = want; pp.innerHTML = mi(want); } }
    paintMute();
  }
  function bindArt() {
    for (const img of body.querySelectorAll('.tvc-screen img')) {
      if (img.complete && img.naturalWidth) img.classList.add('in');
      else { img.addEventListener('load', () => img.classList.add('in'), { once: true }); img.addEventListener('error', () => img.remove(), { once: true }); }
    }
  }
  function paint() {
    if (!el.isConnected) return;
    if (painted && hold) { refreshLater(900); return; } // never rebuild the buttons under a finger
    painted = true;
    const c = S.caps;
    const next = JSON.stringify([S.kind, S.card.state, S.card.title, S.card.sub, S.card.app, S.card.art, S.card.ab, S.card.dur, c.power, c.dpad, c.pp, c.prev, c.next, c.seek, c.vol, c.mute, (c.apps || []).map((a) => a.k)]);
    anchor = performance.now();
    if (next !== sig) {
      sig = next;
      const r = remoteHtml(c);
      body.className = `tvr-body${r ? '' : ' solo'}`;
      body.innerHTML = leftHtml(S.card) + r;
      bindArt();
    } else {
      const bar = body.querySelector('[data-bar]');
      if (bar) bar.dataset.pos = String(Math.round(S.card.pos));
    }
    paintLive();
    run();
  }
  function run() {
    clearTimeout(tick);
    tick = 0;
    if (!el.isConnected || document.hidden) return;
    const dur = Number(S.card.dur);
    if (S.card.state !== 'playing' || !dur) return;
    const pos = Math.min(dur, S.card.pos + (performance.now() - anchor) / 1000);
    const bar = body.querySelector('[data-bar]');
    const t = body.querySelector('[data-pos]');
    if (bar) bar.style.transform = `scaleX(${(pos / dur).toFixed(4)})`;
    if (t) t.textContent = clock(pos);
    tick = setTimeout(run, 1000);
  }

  let flight = null;
  let lastAt = 0;
  function refresh() {
    if (flight) return flight;
    lastAt = Date.now();
    flight = fetch(`/api/tvs/control?room=${encodeURIComponent(room)}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || !j.ok || !el.isConnected) return;
        S = { card: j.card, caps: j.caps, kind: j.kind };
        paint();
      })
      .catch(() => {})
      .finally(() => { flight = null; });
    return flight;
  }
  const refreshSoon = (ms = 500) => { clearTimeout(refreshT); refreshT = setTimeout(refresh, ms); };
  // A state event asks for one refresh at most every ~1.5 s, and never pushes an earlier request back (a stream of events must not starve it).
  const refreshLater = (ms) => { if (laterT) return; laterT = setTimeout(() => { laterT = 0; refresh(); }, ms); };

  async function send(action, value) {
    try {
      const r = await fetch('/api/tvs/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store',
        body: JSON.stringify(value === undefined ? { room, action } : { room, action, value }),
      });
      if (r.status === 401) { location.replace('/pin.html'); return false; }
      return r.ok;
    } catch { return false; }
  }
  const fail = (b) => { if (!b) return; b.classList.add('err'); setTimeout(() => b.classList.remove('err'), 700); };

  // What a tap shows at once, before the TV answers.
  function optimistic(a) {
    const c = S.caps;
    if (a === 'power') { c.on = !c.on; if (!c.on) c.playing = false; }
    else if (a === 'play_pause') c.playing = !c.playing;
    else if (a === 'mute') c.muted = !c.muted;
    paintLive();
  }
  async function fire(a, v, b) {
    optimistic(a);
    const ok = await send(a, v);
    if (!ok) { fail(b); refreshSoon(200); return false; }
    refreshSoon(a === 'power' ? 1500 : 600);
    return true;
  }

  function stopHold() { if (hold) { hold.stop(); hold = null; } }
  function startHold(b, a) {
    stopHold();
    let alive = true;
    let t = 0;
    const loop = async () => {
      if (!alive) return;
      await send(a);
      if (alive) t = setTimeout(loop, 90);
    };
    t = setTimeout(loop, 380);
    hold = { stop() { alive = false; clearTimeout(t); refreshSoon(500); } };
  }

  el.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('[data-a][data-hold]');
    if (b && !b.disabled && e.isPrimary && e.button <= 0) {
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      const a = b.dataset.a;
      send(a).then((ok) => { if (!ok) fail(b); });
      startHold(b, a);
      return;
    }
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    el.addEventListener(type, (e) => {
      if (e.target.closest && e.target.closest('[data-a][data-hold]')) stopHold();
    });
  }
  window.addEventListener('blur', stopHold);
  el.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-hold') && e.detail !== 0) return; // a touch or mouse press was handled on pointerdown
    const a = b.dataset.a;
    const v = a === 'power' ? (S.caps.on ? 'off' : 'on') : b.dataset.v;
    fire(a, v, b);
  });

  // The panel draws when the room's controls arrive (a moment), so the remote column is never added after the TV has settled.
  refresh();
  setTimeout(() => { if (!painted && el.isConnected) paint(); }, 700);
  offSub = subscribe((type, id) => {
    if (!el.isConnected) { offSub(); return; }
    if (type === 'entity' && typeof id === 'string' && /^(media_player|remote)\./.test(id) && !hold) refreshLater(Math.max(350, 1500 - (Date.now() - lastAt))); // state events never ask more than about once every 1.5 s
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && el.isConnected) { refresh(); run(); } });
  // The TV's screen can change with no event (a channel change inside an app): while this panel is open and the page is visible, look again every 5 s.
  pollT = setInterval(() => { if (!document.hidden && el.isConnected && !hold) refresh(); }, 5000);
  return sheet;
}
