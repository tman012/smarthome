// v2.9.324: Notify Me on the wall tablet, in Sports and Live TV. The tablet belongs to everyone, so its reminders go to every phone that
// has Reminders on (the phone app's Notifications). lib/reminders.js sends them.
let st = null;
const post = async (what, body) => { const r = await fetch(`/api/reminders/${what}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); };
export async function loadReminders() {
  try { const r = await fetch('/api/reminders', { credentials: 'same-origin', cache: 'no-store' }); if (r.ok) st = await r.json(); } catch { /* the buttons read Notify Me */ }
}
export const reminded = (key) => !!st && (st.items || []).some((x) => x.key === key);
const BELL = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8.5a6 6 0 1 1 12 0c0 7 3 7 3 9.5H3c0-2.5 3-2.5 3-9.5"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg>';
const inner = (on) => `${BELL}<span>${on ? 'Reminder Set' : 'Notify Me'}</span>`;
export const remindBtn = (key) => `<button type="button" class="tv-btn${reminded(key) ? ' on' : ''}" data-remind="${key}" aria-pressed="${reminded(key)}">${inner(reminded(key))}</button>`;
export function paintReminders(root) {
  for (const b of root.querySelectorAll('[data-remind]')) { const on = reminded(b.dataset.remind); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.innerHTML = inner(on); }
}
// -> { text, err } to show
export async function toggleReminder(item) {
  const was = reminded(item.key);
  try {
    const r = await post(was ? 'remove' : 'add', item);
    if (!r.ok) return { text: r.error || 'Couldn’t set it', err: true };
    st = r;
    return { text: was ? 'Reminder removed' : `Will notify ${r.phones === 1 ? 'the phone' : `${r.phones} phones`} that ${r.phones === 1 ? 'has' : 'have'} Reminders on` };
  } catch { return { text: 'SmartHome isn’t answering', err: true }; }
}
