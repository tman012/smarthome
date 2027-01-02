// SmartHome Mobile PWA entry point: Luma-styled shell, router, bottom tab bar,
// bottom sheets, Leaving Mode PIN modal, Notifications sheet, room photos sync, and SW registration.
import { store, subscribe, start } from '../store.js';
import { roomChoices } from '../rooms.js';
import { setRoomImages } from '../room-photos.js';
import { initWeatherBackgrounds } from '../weather-backgrounds.js';
import { mountOrb } from '../assist-orb.js';
import { esc } from '../util.js';
import { slider, swipeDown, swiping, afterSwipe } from '../swipe.js';
import { BACK } from './rooms.js';
import { IC } from './icons.js';
import { renderHome } from './home.js';
import { renderSmartHome, unmountSmartHome } from './smarthome.js';
import { renderMedia, unmountMedia, openLumaSearch, openLiveTvSheet, openSportsSheet, openLumaCard } from './media.js';
import { pushState, pushOn, pushOff, pushTest, renewPush, onPushTap, whyNoPush, canPush as pushSupported } from './push.js';
import { initReminders, loadReminders, reminderItems, remindersOn, remindersSignUp, remindersSignOff, renewReminders, testReminder, dropReminder } from './remind.js';
import { triggerMobileAssist, dismissMobileAssist, primeVoiceAudio } from './voice.js';
import { renderMore, renderWeather, renderCalendar, unmountDaily } from './daily.js';

const ROOM_ORDER = ['living_room', 'family_room', 'kitchen', 'dining_room', 'basement', 'master_bedroom', 'primary_bedroom', 'nursery', 'mikeys_room', 'kids_bedroom', 'spare_bedroom', 'office', 'foyer'];

const stage = document.getElementById('mStage');
const voiceFab = document.getElementById('mVoiceFab');
const sheetHost = document.getElementById('mSheetHost');
const toastEl = document.getElementById('mToast');

if (voiceFab) {
  voiceFab.innerHTML = '<canvas class="m-vfab-orb" aria-hidden="true"></canvas>';
  const cv = voiceFab.querySelector('.m-vfab-orb');
  if (cv) mountOrb(cv, () => ({ thinking: false, level: 0.14 }), { theme: 'purple' });
}

const route = { tab: 'home', sub: '', params: {} };
const sheetStack = [];
let toastTimer = 0;
let unreadNotifs = 0;
let renderRaf = 0;

// ---- Exact Luma viewportGap.ts + iOS PWA scroll lock (extends paint to physical bottom edge) ----
const MAX_SAFE_BAND = 160;
function screenGapPx(edgeH, unitH) {
  if (!Number.isFinite(edgeH) || !Number.isFinite(unitH) || edgeH <= 0 || unitH <= 0) return 0;
  const gap = Math.round(edgeH - unitH);
  return gap > 1 && gap <= MAX_SAFE_BAND ? gap : 0;
}

// Since iOS 26 a Home Screen app may start under the phone's status bar: the top inset is 0 and the window is shorter than the screen by the
// bar's height, though 100lvh and screen.height still count it. The window is then all there is, so nothing is made taller than it.
function insetTop() {
  const p = document.createElement('div');
  p.style.cssText = 'position:fixed;top:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top, 0px)';
  document.documentElement.appendChild(p);
  const h = p.offsetHeight;
  p.remove();
  return h;
}

function applyScreenGaps() {
  const root = document.documentElement;
  const hold = document.createElement('div');
  hold.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1;';
  const edge = document.createElement('div');
  edge.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;';
  const flow = document.createElement('div');
  flow.style.cssText = 'height:100dvh;width:0;';
  const fixed = document.createElement('div');
  fixed.style.cssText = 'height:var(--luma-screen-h, 100lvh);width:0;';
  hold.append(edge, flow, fixed);
  root.appendChild(hold);
  const edgeH = edge.getBoundingClientRect().height;
  const flowH = flow.getBoundingClientRect().height;
  const fixedH = fixed.getBoundingClientRect().height;
  hold.remove();

  // Combine Luma's viewportGap probe with iOS standalone screen.height probe (standalone.js)
  let saGap = 0;
  let below = false;
  const standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (standalone) {
    const ih = window.innerHeight;
    const portrait = window.matchMedia ? matchMedia('(orientation: portrait)').matches : ih >= window.innerWidth;
    const sh = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    const sw = portrait ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    if (Math.abs(window.innerWidth - sw) <= 2) saGap = screenGapPx(sh, ih);
    below = saGap > 0 && window.navigator.standalone === true && insetTop() === 0;
  }
  if (below) {
    root.style.setProperty('--luma-screen-h', `${window.innerHeight}px`);
    root.style.setProperty('--luma-screen-gap', '0px');
    root.style.setProperty('--luma-fixed-gap', '0px');
    root.style.setProperty('--full-h', `${window.innerHeight}px`);
    return;
  }
  root.style.removeProperty('--luma-screen-h');
  const fullEdge = Math.max(edgeH, window.innerHeight + saGap);
  const flowGap = Math.max(screenGapPx(fullEdge, flowH), saGap);
  const fixedGap = Math.max(screenGapPx(fullEdge, fixedH), saGap);
  root.style.setProperty('--luma-screen-gap', `${flowGap}px`);
  root.style.setProperty('--luma-fixed-gap', `${fixedGap}px`);
  if (fullEdge > 0) root.style.setProperty('--full-h', `${Math.round(fullEdge)}px`);
}

let scrollLockCount = 0;
let savedScrollY = 0;
let savedBodyStyles = null;
let savedHtmlOverflow = '';

function acquireIosScrollLock() {
  const h = document.documentElement;
  const b = document.body;
  scrollLockCount += 1;
  h.dataset.lumaSheet = String(scrollLockCount);
  if (scrollLockCount > 1) return;
  savedScrollY = window.scrollY || window.pageYOffset || 0;
  savedHtmlOverflow = h.style.overflow;
  savedBodyStyles = {
    overflow: b.style.overflow,
    position: b.style.position,
    top: b.style.top,
    left: b.style.left,
    right: b.style.right,
    width: b.style.width,
  };
  h.style.overflow = 'hidden';
  b.style.overflow = 'hidden';
  b.style.position = 'fixed';
  b.style.top = savedScrollY ? `-${savedScrollY}px` : '0px';
  b.style.left = '0';
  b.style.right = '0';
  b.style.width = '100%';
}

function releaseIosScrollLock() {
  const h = document.documentElement;
  const b = document.body;
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount > 0) {
    h.dataset.lumaSheet = String(scrollLockCount);
    return;
  }
  delete h.dataset.lumaSheet;
  h.style.overflow = savedHtmlOverflow || '';
  if (savedBodyStyles) {
    b.style.overflow = savedBodyStyles.overflow;
    b.style.position = savedBodyStyles.position;
    b.style.top = savedBodyStyles.top;
    b.style.left = savedBodyStyles.left;
    b.style.right = savedBodyStyles.right;
    b.style.width = savedBodyStyles.width;
    savedBodyStyles = null;
  } else {
    b.style.overflow = '';
    b.style.position = '';
    b.style.top = '';
    b.style.left = '';
    b.style.right = '';
    b.style.width = '';
  }
  if (savedScrollY) window.scrollTo(0, savedScrollY);
  savedScrollY = 0;
}

applyScreenGaps();
window.addEventListener('resize', applyScreenGaps, { passive: true });
window.addEventListener('orientationchange', applyScreenGaps, { passive: true });
if (window.visualViewport) window.visualViewport.addEventListener('resize', applyScreenGaps, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    applyScreenGaps();
    if (scrollLockCount === 0) {
      document.documentElement.style.overflowY = 'auto';
      document.body.style.overflowY = 'auto';
    }
  }
});

// ---------- The strip behind the phone's clock ----------
// iOS may paint a bar of its own over it. Its color comes from the page: the background of body (which covers html's), or the background-color
// (never a gradient) of a full-width fixed element at the top. So both carry the color of what is on top; Home has a background of its own
// (.m-shell) and never shows them. A new element each time: iOS keeps the old one's color otherwise.
let cap = null;
function syncCap() {
  const over = sheetStack[sheetStack.length - 1];
  const page = pages[pages.length - 1];
  const at = (over && over.screen && over.bg) || (page && page.screen && page.bg);
  const own = at && at.querySelector('[data-cap]');
  const color = own ? own.dataset.cap : at ? '#10141e' : '#070b15';
  if (cap && cap.dataset.color === color) return;
  const next = document.createElement('div');
  next.className = 'm-cap';
  next.setAttribute('aria-hidden', 'true');
  next.dataset.color = color;
  next.style.backgroundColor = color;
  document.body.append(next);
  if (cap) cap.remove();
  cap = next;
  document.documentElement.style.backgroundColor = color;
  document.body.style.backgroundColor = color;
  document.querySelector('meta[name="theme-color"]').content = color;
}

function haptic(ms = 8) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch { /* unavailable */ }
}

function toast(msg, ms = 2400) {
  if (!toastEl) return;
  toastEl.textContent = String(msg || '');
  toastEl.hidden = !msg;
  clearTimeout(toastTimer);
  if (msg) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

function getRooms() {
  const ents = store.entities;
  const all = roomChoices({ groups: store.groups, entities: ents, rooms: store.config.rooms || {}, settings: store.settings });
  const list = all.filter((r) => !(r.xmas || String(r.key || '').toLowerCase() === 'christmas_lights' || /christmas/i.test(r.name || '')));
  const saved = ((((store.settings || {}).rooms || {}).order) || []).filter(Boolean);
  const order = saved.length ? saved : ROOM_ORDER;
  const rank = (r) => {
    const k = String(r.key || '').toLowerCase();
    const i = order.indexOf(r.key);
    if (i >= 0) return i;
    const j = order.indexOf(k);
    if (j >= 0) return j;
    if (!saved.length) {
      const n = String(r.name || '').toLowerCase();
      const m = ROOM_ORDER.findIndex((x) => n.replace(/\s+/g, '_') === x || n.includes(x.replace(/_/g, ' ')));
      return m >= 0 ? m : 200;
    }
    return order.length;
  };
  return list.slice().sort((a, b) => rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || '')));
}

// which: nothing for the one on top, true for all of them, or one sheet's own entry
function closeSheet(which = false) {
  if (!sheetStack.length || (which && which !== true && !sheetStack.includes(which))) return;
  const targets = which === true ? sheetStack.splice(0, sheetStack.length).reverse() : sheetStack.splice(which ? sheetStack.indexOf(which) : -1, 1);
  for (const cur of targets) {
    if (cur.onClose) { try { cur.onClose(); } catch { /* ignore */ } }
    if (cur.bg && cur.bg.isConnected) cur.bg.remove();
    releaseIosScrollLock();
  }
  syncCap();
}

// ---------- Sheets: a notch at the top, the title centered under it, no close button ----------
// Pulled down to close by the notch, the header, or the content when it is at its top; a tap on the notch or above the sheet closes too.
const NOTCH = '<button type="button" class="m-notch" data-sheet-close aria-label="Close"><i></i></button>';
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const PULL = { grip: '.m-notch, .m-top, .px-bar, .m-sheet-h, .lpb-handle', skip: 'input, textarea, select, .lib-az' };

// entry.shut(): slides it away and closes it. entry.onShut: called as it starts to leave.
function wireSheet(entry) {
  entry.move = slider(entry.el, { dim: entry.bg, onShut: () => { if (entry.onShut) entry.onShut(); }, done: () => closeSheet(entry) });
  entry.shut = () => entry.move.close();
  swipeDown(entry.el, entry.move, PULL);
  entry.bg.addEventListener('click', (e) => { if (e.target === entry.bg || e.target.closest('[data-sheet-close]')) entry.shut(); });
}

// A full screen in place of a sheet (one room, and what opens from it): it comes in from the right, and its back arrow sends it back there.
const PUSH = { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
const backHtml = `<button type="button" class="rm-btn m-back" data-sheet-close aria-label="Back">${BACK}</button>`;
function slideAside(el, under, out) {
  if (still()) return Promise.resolve();
  const run = (x, frames, fill) => x.animate(out ? frames.reverse() : frames, { ...PUSH, fill }).finished.catch(() => {});
  if (under) run(under, [{ transform: 'none' }, { transform: 'translate3d(-25%, 0, 0)' }], 'none');
  return run(el, [{ transform: 'translate3d(100%, 0, 0)' }, { transform: 'none' }], out ? 'forwards' : 'none');
}

// leave(): the screen's own way out, a promise; without it, it slides off to the right.
function openScreen({ title, html, bare = false, leave = null, onClose }) {
  const bg = document.createElement('div');
  bg.className = 'm-screen-bg';
  bg.style.zIndex = String(80 + sheetStack.length * 4);
  bg.innerHTML = `<div class="m-screen${bare ? ' bare' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    ${bare ? '' : `<div class="m-top">${backHtml}<h1 class="m-top-title">${esc(title)}</h1></div>`}
    <div class="m-screen-body">${html}</div></div>`;
  sheetHost.appendChild(bg);
  const entry = { bg, el: bg.firstElementChild, body: bg.querySelector('.m-screen-body'), onClose, screen: true };
  sheetStack.push(entry);
  syncCap();
  if (!leave) slideAside(entry.el, null, false);
  bg.addEventListener('click', (e) => {
    if (!e.target.closest('[data-sheet-close]') || bg.inert) return;
    bg.inert = true;
    (leave ? leave() : slideAside(entry.el, null, true)).then(() => { if (sheetStack[sheetStack.length - 1] === entry) closeSheet(); });
  });
  return entry;
}

function openSheet({ title = '', html = '', full = false, screen = null, luma = false, search = false, tvg = false, lumaPlay = false, stack = false, onClose = null } = {}) {
  if (!stack) closeSheet(true);
  acquireIosScrollLock();
  if (screen) return openScreen({ title, html, onClose, ...screen });
  const bg = document.createElement('div');
  bg.className = luma ? 'ld-portal' : search ? 'ls-bg' : tvg ? 'm-tvg-portal' : lumaPlay ? 'lpb-bg' : 'm-sheet-bg';
  bg.style.zIndex = String(80 + sheetStack.length * 4);
  if (lumaPlay) {
    bg.innerHTML = `<div class="lpb-sheet" role="dialog" aria-modal="true" aria-label="${esc(title || 'Select Room')}">
      <div class="lpb-handle" data-lpb-handle aria-hidden="true"><i></i></div>
      <div class="lpb-body" data-lpb-body>${html}</div>
    </div>`;
    sheetHost.appendChild(bg);
    const entry = { bg, el: bg.querySelector('.lpb-sheet'), body: bg.querySelector('[data-lpb-body]'), onClose };
    sheetStack.push(entry);
    wireSheet(entry);
    return entry;
  }
  if (tvg) {
    bg.innerHTML = `<div class="m-tvg-card" role="dialog" aria-modal="true" aria-label="${esc(title || 'Live TV')}">${NOTCH}${html}</div>`;
    sheetHost.appendChild(bg);
    const entry = { bg, el: bg.querySelector('.m-tvg-card'), body: bg.querySelector('.m-tvg-card'), onClose };
    sheetStack.push(entry);
    wireSheet(entry);
    return entry;
  }
  if (search) {
    bg.innerHTML = `<div class="ls-shelf" role="dialog" aria-modal="true" aria-label="${esc(title || 'Search')}">${NOTCH}${html}</div>`;
    sheetHost.appendChild(bg);
    const el = bg.firstElementChild;
    const entry = { bg, el, body: el, onClose };
    sheetStack.push(entry);
    wireSheet(entry);
    return entry;
  }
  if (luma) {
    bg.innerHTML = `<div class="ld-card" role="dialog" aria-modal="true" aria-label="${esc(title || 'Details')}">
      <div class="ld-ambient" data-ld-ambient aria-hidden="true"></div>
      <div class="ld-hero" data-ld-hero aria-hidden="true"></div>
      <div class="ld-scroll" data-ld-scroll>${html}</div>
      <div class="ld-top-controls">
        <div class="ld-top-scrim" data-ld-scrim aria-hidden="true"></div>
        ${NOTCH}
      </div>
    </div>`;
    const scrollEl = bg.querySelector('[data-ld-scroll]');
    const scrimEl = bg.querySelector('[data-ld-scrim]');
    const heroEl = bg.querySelector('[data-ld-hero]');
    let scrollRaf = 0;
    scrollEl.addEventListener('scroll', () => {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(() => {
        const scrollY = Math.max(0, scrollEl.scrollTop);
        scrimEl.style.opacity = String(Math.min(1, Math.max(0, (scrollY - 24) / 96)));
        heroEl.style.transform = `translate3d(0, ${-Math.min(scrollY * 0.4, 250)}px, 0)`;
        heroEl.style.opacity = String(Math.max(0, 1 - scrollY / 300));
      });
    }, { passive: true });
    sheetHost.appendChild(bg);
    const entry = {
      bg,
      el: bg.querySelector('.ld-card'),
      body: scrollEl,
      hero: bg.querySelector('[data-ld-hero]'),
      ambient: bg.querySelector('[data-ld-ambient]'),
      onClose,
    };
    sheetStack.push(entry);
    wireSheet(entry);
    return entry;
  }
  bg.innerHTML = `<div class="m-sheet${full ? ' full' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || 'Panel')}">
    ${NOTCH}
    <div class="m-sheet-h"><h3>${esc(title)}</h3></div>
    <div class="m-sheet-body">${html}</div>
  </div>`;
  sheetHost.appendChild(bg);
  const entry = { bg, el: bg.querySelector('.m-sheet'), body: bg.querySelector('.m-sheet-body'), onClose };
  sheetStack.push(entry);
  wireSheet(entry);
  return entry;
}

// ---------- Leaving Mode 4-digit PIN Pad (accessible from More) ----------
function openLeaving() {
  let buf = '';
  let busy = false;
  const sheet = openSheet({
    title: 'Leaving Home',
    html: `<p style="margin:0 0 8px;text-align:center;color:var(--app-muted);font-size:13.5px">Enter your 4-digit code to run the Leaving routine.</p>
      <div class="m-pin-dots" data-ld><i></i><i></i><i></i><i></i></div>
      <div class="m-pin-grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, 'del'].map((k) => (k === '' ? '<span class="m-pin-key ghost"></span>' : k === 'del' ? `<button type="button" class="m-pin-key ghost" data-lk="del" aria-label="Delete">${IC.left(24)}</button>` : `<button type="button" class="m-pin-key" data-lk="${k}">${k}</button>`)).join('')}</div>`,
  });
  const dots = sheet.body.querySelector('[data-ld]');
  const paint = () => dots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < buf.length));
  const shake = () => {
    dots.classList.remove('shake');
    void dots.offsetWidth;
    dots.classList.add('shake');
    haptic(40);
    buf = '';
    paint();
  };
  async function submit(code) {
    busy = true;
    try {
      const r = await fetch('/api/leaving', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) { location.replace('/pin.html?next=/mobile'); return; }
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok && !j.empty) {
        haptic(20);
        closeSheet();
        toast('Leaving routine started');
      } else {
        shake();
      }
    } catch { shake(); } finally { busy = false; }
  }
  sheet.body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lk]');
    if (!b || busy) return;
    haptic(6);
    const k = b.dataset.lk;
    if (k === 'del') { buf = buf.slice(0, -1); paint(); return; }
    if (buf.length < 4) {
      buf += k;
      paint();
      if (buf.length === 4) { const c = buf; submit(c); }
    }
  });
}

// ---------- Notifications Sheet ----------
async function refreshNotifs() {
  try {
    const r = await fetch('/api/notifications', { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    unreadNotifs = Number(j && j.unread) || 0;
    return j;
  } catch { return null; }
}

// This phone's own switch, above the list (v2.9.275)
async function paintPush(host) {
  const st = await pushState().catch(() => 'none');
  if (!host.isConnected) return;
  const say = { on: 'When a movie or episode is added, or a download fails', off: 'Off', denied: 'Blocked. Allow SmartHome in your phone’s notification settings.', none: whyNoPush() }[st];
  host.innerHTML = `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-tx"><b>Movies and shows</b><small class="wrap">${say}</small></div>
    <button type="button" class="m-switch${st === 'on' ? ' on' : ''}" role="switch" aria-checked="${st === 'on'}" aria-label="Movies and shows" data-push-sw ${st === 'on' || st === 'off' ? '' : 'disabled'}><i></i></button></div>
    ${st === 'on' ? '<button type="button" class="m-act-btn" data-push-test>Send a Test</button>' : ''}</div>`;
}
function wirePush(host) {
  host.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    haptic(6);
    b.disabled = true;
    if (b.matches('[data-push-test]')) {
      const r = await pushTest();
      toast(r && r.ok ? 'Sent. It should arrive in a moment.' : (r && r.error) || 'Couldn’t send it');
      b.disabled = false;
      return;
    }
    try { if (b.classList.contains('on')) await pushOff(); else await pushOn(); } catch { toast('Couldn’t change notifications. Try again.'); }
    paintPush(host);
  });
  paintPush(host);
}

// v2.9.324: Notify Me's switch for this phone, and what it will be told about
function paintReminders(host) {
  const can = pushSupported();
  const on = remindersOn();
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
  const when = (it) => `${day.format(it.start)}, ${it.tbd ? 'time to be set' : time.format(it.start)}`;
  host.innerHTML = `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-tx"><b>Reminders</b><small class="wrap">${can ? 'Before a game or show you tap Notify Me on, here or on the tablet' : esc(whyNoPush())}</small></div>
    <button type="button" class="m-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="Reminders" data-rem-sw ${can ? '' : 'disabled'}><i></i></button></div>
    ${on ? '<button type="button" class="m-act-btn" data-rem-test>Send a Test</button>' : ''}</div>
    ${reminderItems().map((it) => `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-tx"><b>${esc(it.title)}</b><small>${esc([when(it), it.sub].filter(Boolean).join(' · '))}</small></div>
      <button type="button" class="m-act-btn" data-rem-drop="${esc(it.key)}" aria-label="Remove the reminder for ${esc(it.title)}">Remove</button></div></div>`).join('')}`;
}
function wireReminders(host) {
  host.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    haptic(6);
    b.disabled = true;
    try {
      if (b.matches('[data-rem-test]')) { const r = await testReminder(); toast(r && r.ok ? 'Sent. It should arrive in a moment.' : (r && r.error) || 'Couldn’t send it'); } else if (b.dataset.remDrop) await dropReminder(b.dataset.remDrop);
      else if (b.classList.contains('on')) await remindersSignOff();
      else await remindersSignUp();
    } catch (err) { toast(err.message || 'Couldn’t change it. Try again.'); }
    if (host.isConnected) paintReminders(host);
  });
  paintReminders(host);
  loadReminders().then(() => { if (host.isConnected) paintReminders(host); });
}

async function openNotifications() {
  const sheet = openSheet({ title: 'Notifications', html: '<div data-push-host></div><div data-rem-host></div><div data-notif-list><div class="m-empty">Loading…</div></div>' });
  wirePush(sheet.body.querySelector('[data-push-host]'));
  wireReminders(sheet.body.querySelector('[data-rem-host]'));
  const list = sheet.body.querySelector('[data-notif-list]');
  const j = await refreshNotifs();
  if (!list.isConnected) return;
  const items = (j && Array.isArray(j.items) ? j.items : []);
  if (!items.length) {
    list.innerHTML = '<div class="m-empty">You’re all caught up.</div>';
    return;
  }
  list.innerHTML = `${unreadNotifs ? '<div style="margin-bottom:10px;display:flex;justify-content:flex-end"><button type="button" class="m-act-btn" data-mark-all>Mark all read</button></div>' : ''}
    <div class="m-list">${items.map((it) => `<div class="m-ctrl${it.read ? '' : ' on'}" data-nid="${esc(it.id || '')}">
      <div class="m-ctrl-top"><div class="m-ctrl-tx"><b>${esc(it.title || 'Update')}</b><small>${esc(it.body || it.subtitle || '')}</small></div>
      ${it.read ? '' : '<span style="width:8px;height:8px;border-radius:50%;background:var(--m-accent);flex:none"></span>'}</div></div>`).join('')}</div>`;
  list.addEventListener('click', async (e) => {
    if (e.target.closest('[data-mark-all]')) {
      await fetch('/api/notifications/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }), credentials: 'same-origin' }).catch(() => {});
      unreadNotifs = 0;
      refreshNotifs();
      list.querySelectorAll('.m-ctrl.on').forEach((x) => x.classList.remove('on'));
      e.target.closest('[data-mark-all]').remove();
      toast('All caught up');
    }
  });
}

// ---------- Router & Floating Voice FAB ----------
function syncVoiceFab() {
  if (!voiceFab) return;
  voiceFab.hidden = route.tab === 'voice';
}

const ctx = {
  go,
  toast,
  haptic,
  openSheet,
  closeSheet,
  syncCap,
  openSearch: () => openLumaSearch(ctx),
  openLeaving,
  openNotifications,
  getRooms,
  get unreadNotifs() { return unreadNotifs; },
  refreshNowPlaying() {},
  route,
};

function unmountCurrent() {
  unmountSmartHome();
  unmountMedia();
  unmountDaily();
}

// Home is the base. Every other page is a sheet over it, and a page opened from a page is a sheet over that one; pulling one down shows
// the page underneath where it was left. One room, and a page opened from it, is a full screen with a back arrow instead. Smart Home's pages that share a row of chips change inside their sheet.
const pages = []; // { bg, el, body, stage, tab, sub, params }
const shell = document.getElementById('mShell');
const pagesHost = document.createElement('div');
shell.after(pagesHost);
if (voiceFab) pagesHost.after(voiceFab); // the orb stays over the pages
const HUBS = { smarthome: ['', 'rooms', 'climate', 'tvs', 'xmas'] };
const hubOf = (p) => (HUBS[p.tab] && HUBS[p.tab].includes(p.sub) ? p.tab : '');
const samePage = (a, b) => a.tab === b.tab && a.sub === b.sub && JSON.stringify(a.params) === JSON.stringify(b.params);
const keyOf = (p) => (p.sub ? `${p.tab}/${p.sub}` : p.tab);

const isRoom = (p) => p.tab === 'smarthome' && p.sub === 'room';

function addPage(screen) {
  const bg = document.createElement('div');
  bg.className = 'm-page-bg';
  bg.innerHTML = `<div class="m-page${screen ? ' screen' : ''}" role="dialog" aria-modal="true">${screen ? backHtml : NOTCH}<div class="m-page-body"><div class="m-stage"></div></div></div>`;
  const el = bg.firstElementChild;
  const page = { bg, el, body: el.querySelector('.m-page-body'), stage: el.querySelector('.m-stage'), screen, tab: '', sub: '', params: {} };
  const top = () => pages[pages.length - 1] === page;
  const leave = () => { if (top()) closeTopPage(); };
  const move = screen ? null : slider(el, { dim: bg, done: leave });
  const shut = screen ? leave : () => move.close();
  if (move) swipeDown(el, move, PULL);
  bg.addEventListener('click', (e) => { if ((!screen && e.target === bg) || e.target.closest('[data-sheet-close]')) shut(); });
  const under = pages[pages.length - 1];
  if (under) under.bg.inert = true;
  pagesHost.append(bg);
  if (screen) slideAside(el, under && under.el, false);
  pages.push(page);
  acquireIosScrollLock();
  shell.inert = true;
  return page;
}

function dropPages(keep) {
  while (pages.length > keep) { pages.pop().bg.remove(); releaseIosScrollLock(); }
  if (pages.length) pages[pages.length - 1].bg.inert = false;
  shell.inert = pages.length > 0;
}

function setRoute({ tab, sub, params }) { route.tab = tab; route.sub = sub; route.params = params; syncVoiceFab(); }

function renderCurrent({ preserveScroll = false, back = false } = {}) {
  const top = pages[pages.length - 1];
  if (!top) {
    stage.classList.add('home-flush');
    renderHome(stage, ctx, { back });
    if (!preserveScroll) window.scrollTo(0, 0);
    syncCap();
    return;
  }
  const y = top.body.scrollTop;
  if (route.tab === 'smarthome') renderSmartHome(top.stage, ctx, route.sub, route.params);
  else if (route.tab === 'media') renderMedia(top.stage, ctx, route.sub, route.params);
  else if (route.tab === 'weather') renderWeather(top.stage, ctx);
  else if (route.tab === 'calendar') renderCalendar(top.stage, ctx);
  else renderMore(top.stage, ctx, route.sub, route.params);
  const h = top.stage.querySelector('h1');
  if (h) top.el.setAttribute('aria-label', h.textContent);
  top.body.scrollTop = preserveScroll ? y : 0;
  syncCap();
}

// The sheet on top was pulled down, or a screen's back arrow tapped: the page under it, as it was left.
let backing = false;
function closeTopPage() {
  const was = history.state;
  const gone = pages[pages.length - 1];
  closeSheet(true);
  unmountCurrent();
  dropPages(pages.length - 1);
  if (gone.screen && !still()) { // it slides off over the page under it, which is already up to date
    const under = pages[pages.length - 1];
    gone.bg.inert = true;
    gone.bg.classList.add('leaving');
    pagesHost.append(gone.bg);
    slideAside(gone.el, under && under.el, true).then(() => gone.bg.remove());
  }
  setRoute(pages[pages.length - 1] || { tab: 'home', sub: '', params: {} });
  renderCurrent({ preserveScroll: true, back: true });
  if (was && was.from === keyOf(route)) { backing = true; history.back(); } // the address goes back too, so the phone's own Back doesn't reopen it
  else history.replaceState({ tab: route.tab, sub: route.sub, params: route.params }, '', `#${keyOf(route)}`);
}

function go(tab = 'home', sub = '', params = {}, { pushHash = true } = {}) {
  if (tab === 'voice') {
    if (!stage.children.length) go('home', '', {}, { pushHash: false });
    triggerMobileAssist();
    return;
  }
  if (tab === 'media' && (sub === 'livetv' || sub === 'sports')) {
    if (!stage.children.length) go('home', '', {}, { pushHash: false });
    (sub === 'sports' ? openSportsSheet : openLiveTvSheet)(ctx);
    return;
  }
  dismissMobileAssist();
  closeSheet(true);
  if (tab !== 'home' && !stage.children.length) renderCurrent(); // opened by its address: Home is still under it
  const to = { tab, sub: sub || '', params: params || {} };
  const from = keyOf(route);
  const changed = !samePage(route, to);
  if (changed) unmountCurrent();
  let swap = false;
  const at = pages.findIndex((p) => samePage(p, to));
  if (tab === 'home') dropPages(0);
  else if (at >= 0) dropPages(at + 1);
  else {
    let top = pages[pages.length - 1];
    swap = !!top && !!hubOf(to) && hubOf(top) === hubOf(to);
    if (!swap) top = addPage(isRoom(to) || !!(top && top.screen));
    Object.assign(top, to);
  }
  setRoute(to);
  renderCurrent({ preserveScroll: tab === 'home' || at >= 0, back: changed });
  if (pushHash && changed) {
    const st = { ...to, from: swap ? (history.state && history.state.from) || '' : from };
    try { history[swap ? 'replaceState' : 'pushState'](st, '', `#${keyOf(to)}`); } catch { location.hash = `#${keyOf(to)}`; }
  }
}

if (voiceFab) {
  voiceFab.addEventListener('click', () => {
    haptic(8);
    primeVoiceAudio();
    triggerMobileAssist();
  });
}

window.addEventListener('popstate', (e) => {
  if (backing) { backing = false; return; }
  const st = e.state;
  if (sheetStack.length) { // Back closes what is open over the page; the page keeps its place in the history
    closeSheet();
    if (st && st.tab) history.pushState({ tab: route.tab, sub: route.sub, params: route.params, from: keyOf(st) }, '', `#${keyOf(route)}`);
    return;
  }
  if (st && st.tab) { go(st.tab, st.sub || '', st.params || {}, { pushHash: false }); return; }
  parseHashAndGo();
});

function parseHashAndGo() {
  const raw = String(location.hash || '').replace(/^#\/?/, '');
  const [t, a, lib] = raw.split('/');
  const s = a === 'library' && lib ? `library/${lib}` : a; // one library's page: #media/library/<name>
  const valid = new Set(['home', 'smarthome', 'media', 'voice', 'more', 'weather', 'calendar']);
  go(valid.has(t) ? t : 'home', s || '', {}, { pushHash: false });
}

async function loadRoomImages() {
  try {
    const r = await fetch('/api/room-images', { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (j && j.ok && setRoomImages(j.images)) scheduleLiveUpdate();
  } catch { /* ignore */ }
}

function scheduleLiveUpdate() {
  if (renderRaf) return;
  renderRaf = requestAnimationFrame(() => {
    renderRaf = 0;
    if (swiping()) { afterSwipe(scheduleLiveUpdate); return; } // a redraw would make the sheet stutter under the finger
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
    if (document.querySelector('[data-home-searching="1"]')) return;
    if (route.tab === 'home' || route.tab === 'smarthome') renderCurrent({ preserveScroll: true });
  });
}

subscribe((type) => {
  if (type === 'snapshot' || type === 'entity' || type === 'settings' || type === 'conn') {
    scheduleLiveUpdate();
  }
});

syncVoiceFab();
parseHashAndGo();
start();
loadRoomImages();
initWeatherBackgrounds();
refreshNotifs();
setInterval(refreshNotifs, 60000);

const BUILD = document.documentElement.dataset.build || '';
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(BUILD ? `/sw.js?b=${encodeURIComponent(BUILD)}` : '/sw.js').catch(() => {});
}
// How this phone lays the app out, once a launch, in docker logs ("[voice] screen"): no browser here behaves like its Home Screen apps.
if (window.navigator.standalone === true) setTimeout(() => { // once it has settled: the window can start one bar short
  const s = getComputedStyle(document.documentElement);
  fetch('/api/assist/diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ event: 'screen', name: BUILD, message: `inset=${insetTop()} window=${innerWidth}x${innerHeight} screen=${screen.width}x${screen.height} full=${s.getPropertyValue('--full-h')} body=${getComputedStyle(document.body).backgroundColor}` }) }).catch(() => {});
}, 3000);
initReminders(ctx);
// At the start and on coming back: a Home Screen app can stay open for days. One at a time, as each may sign up with the same phone.
let renewing = null;
const renewAll = () => { renewing = renewing || renewPush().catch(() => {}).then(renewReminders).catch(() => {}).finally(() => { renewing = null; }); };
renewAll();
document.addEventListener('visibilitychange', () => { if (!document.hidden) renewAll(); });
onPushTap((l) => {
  if (l.tmdb) { closeSheet(true); openLumaCard(l.kind, '', l.tmdb, ctx); } else if (l.page === 'activity') go('more', 'activity'); else if (l.page === 'printer') go('smarthome', 'printer');
  else if (l.page === 'game') { closeSheet(true); openSportsSheet(ctx, l.game); } else if (l.page === 'livetv') { closeSheet(true); openLiveTvSheet(ctx, l.channel); }
});

window.__shMobile = { go, route, store, ctx };
