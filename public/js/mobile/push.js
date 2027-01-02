// v2.9.275: notifications on this phone. Luma sends them ("… added!"); the phone signs up here and a tap opens SmartHome.
// sw.js shows them and leaves the tapped one in the cache below, as an iPhone may bring the app back without telling the page which.
import { getJ, postJ } from './get-media.js';

const API = '/api/luma/push';
const LINKS = 'smarthome-link-v1'; // sw.js has the same name
const RENEWED = 'sh.push.renewed';
const OFF = 'sh.push.off'; // turned off by hand on this phone
const off = (v) => { try { if (v === undefined) return localStorage.getItem(OFF) === '1'; if (v) localStorage.setItem(OFF, '1'); else localStorage.removeItem(OFF); } catch { /* private mode */ } return !!v; };
export const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const store = (v) => { try { if (v === undefined) return Number(localStorage.getItem(RENEWED)) || 0; localStorage.setItem(RENEWED, String(v)); } catch { /* private mode */ } return 0; };
export const canPush = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const ready = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error('no service worker')), 10000))]);
const current = async () => (await ready()).pushManager.getSubscription();
export const sameKey = (sub, key) => { const k = sub.options && sub.options.applicationServerKey; return !k || String(new Uint8Array(k)) === String(key); };
const save = (sub) => { const j = sub.toJSON(); return postJ(`${API}/subscribe`, { endpoint: j.endpoint, keys: j.keys }); };

// 'on' | 'off' | 'denied' | 'none' (this browser can't)
export async function pushState() {
  if (!canPush()) return 'none';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && await current().catch(() => null) ? 'on' : 'off';
}
export const whyNoPush = () => (window.isSecureContext ? 'Add SmartHome to your Home Screen, then turn this on from there.' : 'Open SmartHome from its https address to use notifications.');

// Straight from the tap: an iPhone only asks for permission then.
export async function pushOn() {
  if (await Notification.requestPermission() !== 'granted') return Notification.permission === 'denied' ? 'denied' : 'off';
  const d = await getJ(`${API}/key`);
  if (!d || !d.key) throw new Error('no key');
  const key = b64(d.key);
  const reg = await ready();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  const fresh = !sub;
  sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const r = await save(sub).catch(() => null);
  if (!r || !r.ok) { if (fresh) await sub.unsubscribe().catch(() => {}); throw new Error('not saved'); }
  store(Date.now());
  off(false);
  return 'on';
}

export async function pushOff() {
  off(true);
  const sub = await current();
  if (!sub) return;
  await postJ(`${API}/unsubscribe`, { endpoint: sub.endpoint }).catch(() => null); // Luma drops a dead one by itself
  await sub.unsubscribe();
}

export async function pushTest() {
  const sub = await current().catch(() => null);
  return sub ? postJ(`${API}/test`, { endpoint: sub.endpoint }).catch(() => null) : null;
}

// A phone can lose its sign-up by itself, and then hears nothing though its permission still stands (v2.9.324: this only ever renewed a
// sign-up that was still there). Unless it was turned off here, it signs up again. Once a day one that is there says so again, so Luma
// can't quietly lose it.
export async function renewPush() {
  if (!canPush() || Notification.permission !== 'granted' || off()) return;
  const sub = await current(); // no answer is not "lost": it throws, and the next opening looks again
  if (!sub) { await pushOn(); return; }
  if (Date.now() - store() < 864e5) return;
  const d = await getJ(`${API}/key`);
  if (!d || !d.key) return;
  if (!sameKey(sub, b64(d.key))) { await pushOn(); return; }
  const r = await save(sub).catch(() => null);
  if (r && r.ok) store(Date.now());
}

// A worker of its own for another sender: one worker can only be signed up to one. make: register it when it isn't there.
export async function sideWorker(url, scope, make) {
  const all = await navigator.serviceWorker.getRegistrations();
  let reg = all.find((r) => new URL(r.scope).pathname === scope);
  if (!reg && make) reg = await navigator.serviceWorker.register(url, { scope });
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
}

// open(link) for the notification that was tapped: at the start, on coming back, or when sw.js says so. Whoever takes it first removes it.
export function onPushTap(open) {
  if (!('caches' in window)) return;
  let busy = Promise.resolve();
  const take = () => { busy = busy.then(async () => {
    if (!await caches.has(LINKS)) return;
    const c = await caches.open(LINKS);
    const hit = await c.match('/link');
    if (!hit || !await c.delete('/link')) return;
    const l = await hit.json();
    if (Date.now() - l.at < 120000) open(l);
  }).catch(() => {}); };
  take();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) take(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) take(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'push-tap') return;
    if (e.ports[0]) e.ports[0].postMessage(1);
    take();
  });
}
