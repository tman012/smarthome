// v2.9.324: Notify Me on the phone. The server keeps what was asked for and sends each one itself (lib/reminders.js), with its own key
// and so its own worker (/remind-push.js), beside Luma's and the printer's. Asking for the first one signs this phone up.
// Sports and Live TV are pages of their own in a frame: they call window.shRemind, on this page.
import { getJ, postJ } from './get-media.js';
import { canPush, sameKey, b64, sideWorker, whyNoPush } from './push.js';

const API = '/api/reminders';
const ID = 'sh.remind.id';
const ON = 'sh.remind.on';
const mem = {};
const keep = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v); } catch { if (v === undefined) return mem[k] || ''; mem[k] = v; } return v; };
function device() {
  const id = keep(ID);
  return /^[a-z0-9]{12,40}$/.test(id) ? id : keep(ID, [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join(''));
}
const worker = (make) => sideWorker('/remind-push.js', '/remind-push/', make);

let st = null; // the server's answer: { key, on, leads, items }
const changed = new Set();
const take = (j) => { if (j && j.ok && j.items) { st = j; for (const fn of changed) { try { fn(); } catch { changed.delete(fn); } } } return j; };
export const loadReminders = async () => take(await getJ(`${API}?device=${device()}`).catch(() => null));
export const reminderItems = () => (st && st.items) || [];
export const remindersOn = () => !!(st && st.on) && canPush() && Notification.permission === 'granted';

// Straight from the tap, as an iPhone only asks for permission then. Throws what to tell the person.
export async function remindersSignUp() {
  if (!canPush()) throw new Error(whyNoPush());
  if (await Notification.requestPermission() !== 'granted') throw new Error(Notification.permission === 'denied' ? 'Notifications are blocked. Allow SmartHome in your phone’s notification settings.' : 'Allow notifications to use this');
  const d = st || await loadReminders();
  if (!d || !d.key) throw new Error('SmartHome isn’t answering');
  const key = b64(d.key);
  const reg = await worker(true);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
  sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  const r = take(await postJ(`${API}/device`, { device: device(), sub: { endpoint: j.endpoint, keys: j.keys } }));
  if (!r || !r.ok) throw new Error('Couldn’t sign this phone up. Try again.');
  keep(ON, j.endpoint);
}
export async function remindersSignOff() {
  const r = take(await postJ(`${API}/device`, { device: device() }));
  if (!r || !r.ok) throw new Error('Couldn’t turn it off. Try again.');
  keep(ON, '');
  const reg = await worker(false);
  const sub = reg && await reg.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
}
// A phone can lose its sign-up by itself: when it did, it signs up again (permission is already given, so nothing is asked).
export async function renewReminders() {
  const was = keep(ON);
  if (!was || !canPush() || Notification.permission !== 'granted') return;
  const d = await loadReminders();
  if (!d || !d.ok) return;
  const reg = await worker(false);
  const sub = reg && await reg.pushManager.getSubscription();
  if (!sub || !d.on || sub.endpoint !== was) await remindersSignUp();
}
export const testReminder = () => postJ(`${API}/test`, { device: device() });
export const dropReminder = async (key) => take(await postJ(`${API}/remove`, { device: device(), key }));

const soon = (kind) => { const m = st && st.leads ? st.leads[kind === 'game' ? 'games' : 'shows'] : 0; return m ? `${m} minutes before it starts` : 'when it starts'; };
export function initReminders(ctx) {
  window.shRemind = {
    has: (key) => reminderItems().some((x) => x.key === key),
    watch: (fn) => { changed.add(fn); loadReminders(); },
    async toggle(item) {
      ctx.haptic(8);
      try {
        if (this.has(item.key)) { await dropReminder(item.key); ctx.toast('Reminder removed'); return; }
        if (!remindersOn()) await remindersSignUp();
        const r = take(await postJ(`${API}/add`, { ...item, device: device() }));
        if (!r || !r.ok) { if (r) loadReminders(); throw new Error((r && r.error) || 'Couldn’t set it. Try again.'); }
        const it = r.items.find((x) => x.key === item.key);
        const lead = it && (r.leads[it.kind === 'game' ? 'games' : 'shows'] || 0) * 60000;
        ctx.toast(it && !it.tbd && it.start - lead <= Date.now() ? 'You’ll be notified when it starts' : `You’ll be notified ${soon(it && it.kind)}`);
      } catch (e) { ctx.toast(e.message || 'Couldn’t set it. Try again.'); }
    },
  };
}
