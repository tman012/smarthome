// SmartHome Mobile PWA entry point: Luma-styled shell, router, bottom tab bar,
// bottom sheets, Leaving Mode PIN modal, Notifications sheet, room photos sync, and SW registration.
import { store, subscribe, start } from '../store.js';
import { roomChoices } from '../rooms.js';
import { setRoomImages } from '../room-photos.js';
import { initWeatherBackgrounds } from '../weather-backgrounds.js';
import { mountOrb } from '../assist-orb.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { renderHome } from './home.js';
import { renderSmartHome, unmountSmartHome } from './smarthome.js';
import { renderMedia, unmountMedia, openLumaSearch, openLiveTvSheet, openLumaCard } from './media.js';
import { pushState, pushOn, pushOff, pushTest, renewPush, onPushTap, whyNoPush } from './push.js';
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
  const standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (standalone) {
    const ih = window.innerHeight;
    const portrait = window.matchMedia ? matchMedia('(orientation: portrait)').matches : ih >= window.innerWidth;
    const sh = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    const sw = portrait ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    if (Math.abs(window.innerWidth - sw) <= 2) saGap = screenGapPx(sh, ih);
  }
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

function closeSheet(all = false) {
  if (!sheetStack.length) return;
  const targets = all ? sheetStack.splice(0, sheetStack.length).reverse() : [sheetStack.pop()];
  for (const cur of targets) {
    if (cur.onClose) { try { cur.onClose(); } catch { /* ignore */ } }
    if (cur.bg && cur.bg.isConnected) cur.bg.remove();
    releaseIosScrollLock();
  }
}

// A sheet with no close button (plain) is pulled down to close, by its top or by its list when that is at the top.
function wireSwipeClose({ el, body }) {
  let from = null;
  let dy = 0;
  el.addEventListener('touchstart', (e) => {
    from = e.touches.length === 1 && (!body.contains(e.target) || body.scrollTop <= 0) ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (from == null) return;
    dy = e.touches[0].clientY - from;
    if (dy < -6 || (body.contains(e.target) && body.scrollTop > 0)) { from = null; dy = 0; }
    el.style.transform = dy > 6 ? `translate3d(0, ${Math.round(dy)}px, 0)` : '';
  }, { passive: true });
  const end = () => {
    if (from == null) return;
    from = null;
    const at = el.style.transform;
    if (!at) return;
    const shut = dy > 90;
    const mine = () => { if (sheetStack.length && sheetStack[sheetStack.length - 1].el === el) closeSheet(); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.style.transform = ''; if (shut) mine(); return; }
    if (!shut) el.style.transform = '';
    const a = el.animate([{ transform: at }, { transform: shut ? 'translate3d(0, 100%, 0)' : 'none' }], { duration: 200, easing: 'ease-out', fill: shut ? 'forwards' : 'none' });
    if (shut) a.finished.then(mine, mine);
  };
  el.addEventListener('touchend', end, { passive: true });
  el.addEventListener('touchcancel', end, { passive: true });
}

function openSheet({ title = '', html = '', full = false, luma = false, search = false, tvg = false, lumaPlay = false, stack = false, plain = false, onClose = null } = {}) {
  if (!stack) closeSheet(true);
  acquireIosScrollLock();
  const bg = document.createElement('div');
  bg.className = luma ? 'ld-portal' : search ? 'ls-shelf' : tvg ? 'm-tvg-portal' : lumaPlay ? 'lpb-bg' : 'm-sheet-bg';
  bg.style.zIndex = String(80 + sheetStack.length * 4);
  if (lumaPlay) {
    bg.innerHTML = `<div class="lpb-sheet" role="dialog" aria-modal="true" aria-label="${esc(title || 'Select Room')}">
      <div class="lpb-handle" data-lpb-handle aria-hidden="true"><i></i></div>
      <div class="lpb-body" data-lpb-body>${html}</div>
    </div>`;
    sheetHost.appendChild(bg);
    const entry = { bg, el: bg.querySelector('.lpb-sheet'), body: bg.querySelector('[data-lpb-body]'), onClose };
    sheetStack.push(entry);
    return entry;
  }
  if (tvg) {
    bg.innerHTML = `<div class="m-tvg-card" role="dialog" aria-modal="true" aria-label="${esc(title || 'Live TV')}">${html}</div>`;
    sheetHost.appendChild(bg);
    const entry = { bg, el: bg.querySelector('.m-tvg-card'), body: bg.querySelector('.m-tvg-card'), onClose };
    sheetStack.push(entry);
    return entry;
  }
  if (search) {
    bg.setAttribute('role', 'dialog');
    bg.setAttribute('aria-modal', 'true');
    bg.setAttribute('aria-label', title || 'Search');
    bg.innerHTML = html;
    sheetHost.appendChild(bg);
    requestAnimationFrame(() => bg.classList.add('in'));
    const entry = { bg, el: bg, body: bg, onClose };
    sheetStack.push(entry);
    return entry;
  }
  if (luma) {
    bg.innerHTML = `<div class="ld-card" role="dialog" aria-modal="true" aria-label="${esc(title || 'Details')}">
      <div class="ld-ambient" data-ld-ambient aria-hidden="true"></div>
      <div class="ld-hero" data-ld-hero aria-hidden="true"></div>
      <div class="ld-scroll" data-ld-scroll>${html}</div>
      <div class="ld-top-controls">
        <div class="ld-top-scrim" data-ld-scrim aria-hidden="true"></div>
        <button type="button" class="ld-close" data-sheet-close aria-label="Close">${IC.close(20)}</button>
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
    bg.addEventListener('click', (e) => {
      if (e.target.closest('[data-sheet-close]')) closeSheet();
    });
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
    return entry;
  }
  bg.innerHTML = `<div class="m-sheet${full ? ' full' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || 'Panel')}">
    ${full ? '' : '<div class="m-sheet-grab" aria-hidden="true"></div>'}
    <div class="m-sheet-h${plain ? ' plain' : ''}"><h3>${esc(title)}</h3>${plain ? '' : `<button type="button" class="m-icon-btn" data-sheet-close aria-label="Close">${IC.close(18)}</button>`}</div>
    <div class="m-sheet-body">${html}</div>
  </div>`;
  bg.addEventListener('click', (e) => {
    if (e.target === bg || e.target.closest('[data-sheet-close]')) closeSheet();
  });
  sheetHost.appendChild(bg);
  const entry = { bg, el: bg.querySelector('.m-sheet'), body: bg.querySelector('.m-sheet-body'), onClose };
  sheetStack.push(entry);
  if (plain) wireSwipeClose(entry);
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
    const b = document.querySelector('[data-home-notif-badge]');
    if (b) { b.textContent = unreadNotifs > 9 ? '9+' : String(unreadNotifs); b.hidden = unreadNotifs <= 0; }
    return j;
  } catch { return null; }
}

// This phone's own switch, above the list (v2.9.275)
async function paintPush(host) {
  const st = await pushState().catch(() => 'none');
  if (!host.isConnected) return;
  const say = { on: 'When a movie or episode is added, or a download fails', off: 'Off', denied: 'Blocked. Allow SmartHome in your phone’s notification settings.', none: whyNoPush() }[st];
  host.innerHTML = `<div class="m-ctrl"><div class="m-ctrl-top"><div class="m-ctrl-tx"><b>Notify this phone</b><small class="wrap">${say}</small></div>
    <button type="button" class="m-switch${st === 'on' ? ' on' : ''}" role="switch" aria-checked="${st === 'on'}" aria-label="Notify this phone" data-push-sw ${st === 'on' || st === 'off' ? '' : 'disabled'}><i></i></button></div>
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

async function openNotifications() {
  const sheet = openSheet({ title: 'Notifications', html: '<div data-push-host></div><div data-notif-list><div class="m-empty">Loading…</div></div>' });
  wirePush(sheet.body.querySelector('[data-push-host]'));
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

function renderCurrent({ preserveScroll = false } = {}) {
  const scrollTop = preserveScroll ? (window.scrollY || window.pageYOffset || 0) : 0;
  stage.classList.toggle('no-pad', false);
  stage.classList.toggle('home-flush', route.tab === 'home');
  if (route.tab === 'home') renderHome(stage, ctx);
  else if (route.tab === 'smarthome') renderSmartHome(stage, ctx, route.sub, route.params);
  else if (route.tab === 'media') renderMedia(stage, ctx, route.sub, route.params);
  else if (route.tab === 'weather') renderWeather(stage, ctx);
  else if (route.tab === 'calendar') renderCalendar(stage, ctx);
  else renderMore(stage, ctx, route.sub, route.params);
  if (preserveScroll) window.scrollTo(0, scrollTop);
}

function go(tab = 'home', sub = '', params = {}, { pushHash = true } = {}) {
  if (tab === 'voice') {
    if (!stage.children.length) go('home', '', {}, { pushHash: false });
    triggerMobileAssist();
    return;
  }
  if (tab === 'media' && sub === 'livetv') {
    if (!stage.children.length) go('home', '', {}, { pushHash: false });
    openLiveTvSheet(ctx);
    return;
  }
  dismissMobileAssist();
  closeSheet(true);
  const changed = route.tab !== tab || route.sub !== sub || JSON.stringify(route.params) !== JSON.stringify(params);
  if (changed) unmountCurrent();
  route.tab = tab;
  route.sub = sub || '';
  route.params = params || {};
  syncVoiceFab();
  renderCurrent({ preserveScroll: false });
  window.scrollTo(0, 0);
  if (pushHash) {
    const hash = sub ? `#${tab}/${sub}` : `#${tab}`;
    if (location.hash !== hash) {
      try { history.pushState({ tab, sub, params }, '', hash); } catch { location.hash = hash; }
    }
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
  if (sheetStack.length) { closeSheet(); return; }
  const st = e.state;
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
renewPush().catch(() => {});
onPushTap((l) => {
  if (l.tmdb) { closeSheet(true); openLumaCard(l.kind, '', l.tmdb, ctx); } else if (l.page === 'activity') go('more', 'activity'); else if (l.page === 'printer') go('smarthome', 'printer');
});

window.__shMobile = { go, route, store, ctx };
