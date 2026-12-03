// v2.9.149: the left sidebar (clock + Lights / Climate / Media / More) hides itself when nobody is around, and slides back in on
//  - the presence sensor going on (binary_sensor.fire_tablet_motion), and stays while it is on,
//  - the Fire tablet screensaver ending (switch.fire_tablet_screensaver on -> off), a Fully wake, or the page becoming visible,
//  - any tap / touch / key on the screen (the tap still reaches whatever it landed on; the sidebar only reveals).
// After presence ends, a wake, or the last tap it stays for HOLD_MS (3 minutes), then slides away. When the screensaver
// comes on with nobody present it hides at once, so the next wake reveals it again. While hidden the content pane
// grows to the full width (html.cp-pane-full); the pane only re-shrinks once a finger that revealed it lifts, so the tap
// is never lost to a layout shift.
import { store, subscribe } from './store.js';
import { screensaverOn, hasScreensaverEntity, motionOn, hasMotionEntity } from './idle-cards.js';
import { installFullyHooks, onFullyEvent, fullyIsInScreensaver, FULLY_POLL_MS } from './fully-hooks.js';

export const SIDEBAR_HOLD_MS = 180000;
// Outlast the ~15–20s Fully→HA poll so a stale switch.fire_tablet_screensaver:on cannot
// hide the sidebar again after a local wake. Overridable in tests.
export const SIDEBAR_LOCAL_WAKE_MS = 45000;
const LIFT_SETTLE_MS = 150;
const HELD_MAX_MS = 1500;

// Pure rule, covered by tests without a browser.
export function sidebarVisible({ now, present, saverOn, holdUntil, localWakeUntil } = {}) {
  if (present) return true;
  if (saverOn && !(localWakeUntil && now < localWakeUntil)) return false;
  return now < (holdUntil || 0);
}

let started = false;
let holdMs = SIDEBAR_HOLD_MS;
let localWakeMs = SIDEBAR_LOCAL_WAKE_MS;
let holdUntil = 0;
let localWakeUntil = 0;
let prevPresent = null;
let prevSaver = null;
let hidden = false;
let timer = 0;
let held = false;
let heldTimer = 0;
let settleTimer = 0;
let pollTimer = 0;
let lastFullySaver = null;
let hookedFully = false;

const now = () => Date.now();
const root = () => document.documentElement;

function readMs(winKey, queryKey, fallback) {
  try {
    const w = Number(window[winKey]);
    if (w > 0) return w;
    const q = Number(new URLSearchParams(location.search).get(queryKey));
    if (q > 0) return q;
  } catch { /* defaults */ }
  return fallback;
}
function readHold() { return readMs('__SH_SIDEBAR_HOLD_MS', 'sbHold', SIDEBAR_HOLD_MS); }
function readLocalWake() { return readMs('__SH_SIDEBAR_LOCAL_WAKE_MS', 'sbWake', SIDEBAR_LOCAL_WAKE_MS); }

function sensors() {
  const ents = store.entities || {};
  return { present: hasMotionEntity(ents) && motionOn(ents), saver: hasScreensaverEntity(ents) && screensaverOn(ents) };
}

function paneFull(on) { root().classList.toggle('cp-pane-full', !!on); }

function setHidden(h) {
  if (h === hidden && root().classList.contains('cp-side-hidden') === h) {
    if (h) armPoll();
    return;
  }
  hidden = h;
  root().classList.toggle('cp-side-hidden', h);
  root().dataset.cpSide = h ? 'hidden' : 'shown';
  clearTimeout(settleTimer);
  settleTimer = 0;
  if (h) {
    paneFull(true);
    armPoll();
  } else {
    stopPoll();
    if (!held) paneFull(false);
  }
  // else: a finger is down (it revealed the sidebar); release() re-shrinks the pane once it lifts.
}

function stopPoll() {
  clearTimeout(pollTimer);
  pollTimer = 0;
}

// While the sidebar is hidden, poll Fully every 300ms. Fully dismisses its screensaver
// immediately, but HA's switch.fire_tablet_screensaver can lag 15–20s. If Fully says the
// saver is already off (or just flipped off) while HA still says on, reveal now and arm
// the local-wake guard so the stale HA state cannot hide it again.
function tickFully() {
  pollTimer = 0;
  if (!hidden) return;
  const inS = fullyIsInScreensaver();
  if (inS === false && (lastFullySaver === true || sensors().saver)) {
    lastFullySaver = false;
    revealSidebar();
    return;
  }
  if (inS === true) lastFullySaver = true;
  else if (inS === false) lastFullySaver = false;
  if (hidden) {
    pollTimer = setTimeout(tickFully, FULLY_POLL_MS);
    if (pollTimer && pollTimer.unref) pollTimer.unref();
  }
}
function armPoll() {
  if (!hidden) return;
  if (typeof window.fully?.isInScreensaver !== 'function' && fullyIsInScreensaver() === null) return;
  if (pollTimer) return;
  tickFully();
}

function release() {
  held = false;
  clearTimeout(heldTimer);
  heldTimer = 0;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleTimer = 0; if (!hidden && !held) paneFull(false); }, LIFT_SETTLE_MS);
}

function apply() {
  clearTimeout(timer);
  timer = 0;
  const { present, saver } = sensors();
  const t = now();
  const vis = sidebarVisible({ now: t, present, saverOn: saver, holdUntil, localWakeUntil });
  setHidden(!vis);
  // Wake exactly when the rule can next change: the hold running out, or the local wake window ending while the
  // saver still reads on.
  let next = 0;
  if (vis && !present && holdUntil > t) next = holdUntil;
  if (vis && saver && localWakeUntil > t && (!next || localWakeUntil < next)) next = localWakeUntil;
  if (next) timer = setTimeout(apply, Math.max(1, next - t) + 5);
}

// Anything that means "somebody is here": opens the sidebar and restarts the countdown.
export function revealSidebar() {
  const t = now();
  holdUntil = t + holdMs;
  localWakeUntil = t + localWakeMs;
  apply();
}

function onEntities() {
  const { present, saver } = sensors();
  const t = now();
  if (prevPresent === false && present) { holdUntil = t + holdMs; }
  if (prevPresent === true && !present) holdUntil = t + holdMs;
  if (prevSaver === true && !saver) { holdUntil = t + holdMs; localWakeUntil = t + localWakeMs; }
  // A lagging HA "screensaver on" must not cancel a local wake while Fully already says the saver is off.
  if (prevSaver === false && saver && fullyIsInScreensaver() !== false) localWakeUntil = 0;
  prevPresent = present;
  prevSaver = saver;
  apply();
}

function onPointerDown() {
  held = true;
  clearTimeout(heldTimer);
  heldTimer = setTimeout(release, HELD_MAX_MS);
  revealSidebar();
}

function hookFully() {
  if (!hookedFully) {
    onFullyEvent('onScreensaverStop', revealSidebar);
    onFullyEvent('onMotion', revealSidebar);
    onFullyEvent('screenOn', revealSidebar);
    onFullyEvent('onScreensaverStart', () => { localWakeUntil = 0; apply(); });
    hookedFully = true;
  }
  installFullyHooks();
}

export function initSidebarAutohide() {
  if (started) return;
  started = true;
  holdMs = readHold();
  localWakeMs = readLocalWake();
  const t = now();
  // Fresh load: shown with the full countdown. The first snapshot hides it right away if the screensaver is on and
  // nobody is present.
  holdUntil = t + holdMs;
  localWakeUntil = 0;
  hookFully();
  const opts = { capture: true, passive: true };
  document.addEventListener('pointerdown', onPointerDown, opts);
  document.addEventListener('touchstart', onPointerDown, opts);
  document.addEventListener('keydown', revealSidebar, opts);
  document.addEventListener('wheel', revealSidebar, opts);
  for (const ev of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) document.addEventListener(ev, release, opts);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') revealSidebar(); });
  window.addEventListener('focus', () => { if (!document.hidden) revealSidebar(); });
  subscribe((type, id) => {
    if (type === 'snapshot') onEntities();
    else if (type === 'entity' && (id === 'switch.fire_tablet_screensaver' || id === 'binary_sensor.fire_tablet_motion')) onEntities();
  });
  if (store.ready) onEntities(); else apply();
  window.__shSidebar = {
    hidden: () => hidden,
    holdUntil: () => holdUntil,
    holdMs: () => holdMs,
    setHoldMs(ms) { holdMs = Number(ms) > 0 ? Number(ms) : SIDEBAR_HOLD_MS; revealSidebar(); },
    setLocalWakeMs(ms) { localWakeMs = Number(ms) > 0 ? Number(ms) : SIDEBAR_LOCAL_WAKE_MS; },
    localWakeUntil: () => localWakeUntil,
    hookFully,
    reveal: revealSidebar,
  };
}
