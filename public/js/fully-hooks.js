// Shared Fully Kiosk event hooks. forecast.js and sidebar-autohide.js both subscribe here so
// neither clobbers the other, regardless of init order.
//
// Fully's bind() expects a JavaScript *string* that it evaluates later (not a function
// closure). Binding a function is a no-op or a stale toString() on many Fully builds, which
// is why v2.9.149's window-global wrappers never ran when the screensaver actually stopped.
// We bind a string that calls window.__shFullyEvent, so the current subscribers always fire.
export const FULLY_RETRY_MS = 1000;
export const FULLY_RETRY_MAX = 20;
export const FULLY_POLL_MS = 300;

const EVENTS = ['onMotion', 'onScreensaverStop', 'onScreensaverStart', 'screenOn'];
const listeners = Object.fromEntries(EVENTS.map((e) => [e, new Set()]));

let installed = false;
let bound = false;
let tries = 0;
let retryTimer = 0;

export function dispatchFullyEvent(name) {
  const set = listeners[name];
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(); } catch { /* ignore a subscriber throwing */ }
  }
}

export function onFullyEvent(name, fn) {
  if (!listeners[name] || typeof fn !== 'function') return () => {};
  listeners[name].add(fn);
  installFullyHooks();
  return () => listeners[name].delete(fn);
}

function installGlobals() {
  if (installed) return;
  installed = true;
  window.__shFullyEvent = dispatchFullyEvent;
  for (const name of EVENTS) {
    const prev = window[name];
    const next = function () {
      try { if (typeof prev === 'function' && !prev.__shFullyDispatch) prev.apply(this, arguments); } finally { dispatchFullyEvent(name); }
    };
    next.__shFullyDispatch = true;
    window[name] = next;
  }
}

export function bindFully() {
  try {
    const f = window.fully;
    if (!f || typeof f.bind !== 'function') return false;
    for (const ev of EVENTS) {
      try { f.bind(ev, `window.__shFullyEvent&&window.__shFullyEvent("${ev}")`); } catch { /* older Fully */ }
    }
    bound = true;
    return true;
  } catch {
    return false;
  }
}

export function installFullyHooks() {
  installGlobals();
  if (bound) return true;
  if (bindFully()) return true;
  if (tries < FULLY_RETRY_MAX && !retryTimer) {
    tries += 1;
    retryTimer = setTimeout(() => { retryTimer = 0; installFullyHooks(); }, FULLY_RETRY_MS);
    if (retryTimer && retryTimer.unref) retryTimer.unref();
  }
  return false;
}

// true / false when Fully exposes isInScreensaver(); otherwise null (desktop browsers).
export function fullyIsInScreensaver() {
  try {
    const f = window.fully;
    if (!f || typeof f.isInScreensaver !== 'function') return null;
    return !!f.isInScreensaver();
  } catch { return null; }
}

export function isFullyBound() { return bound; }
export function fullyEvents() { return EVENTS.slice(); }
