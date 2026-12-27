// v2.9.247: the family Calendar (More > Calendar). v2.9.248: Week or Month; v2.9.249: the week is a row a day, every event's whole name in it. Everyone's shown Google calendars on one month, each person in their color; the day
// picked (today at first) is listed on the right. Add puts a new event on any calendar that can take one (the one set in Settings >
// Calendar first); an event's card can be edited or deleted. Tapping a person in the row at the top hides or shows their events here.
// The month is read from /api/calendar/events (the server asks Google at most every 90 s) and again every 5 minutes while open.
import { esc } from './util.js';

const API = '/api/calendar';
const LS_HIDE = 'cal.hidden';
const LS_VIEW = 'cal.view'; // v2.9.248: 'week' or 'month', kept on this tablet
const REFRESH_MS = 5 * 60 * 1000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ic = (d, cls = '') => `<svg class="cal-ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  back: ic('<path d="M15 5l-7 7 7 7"/>'), prev: ic('<path d="M15 5l-7 7 7 7"/>'), next: ic('<path d="M9 5l7 7-7 7"/>'),
  plus: ic('<path d="M12 5v14M5 12h14"/>'), x: ic('<path d="M6 6l12 12M18 6L6 18"/>'), pin: ic('<path d="M12 21s-6.5-6.3-6.5-11a6.5 6.5 0 0 1 13 0c0 4.7-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
  clock: ic('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'), note: ic('<path d="M6 4h9l3 3v13H6z"/><path d="M9 11h6M9 15h6"/>'),
  repeat: ic('<path d="M4 11V9a3 3 0 0 1 3-3h11l-3-3M20 13v2a3 3 0 0 1-3 3H6l3 3"/>'), trash: ic('<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>'), edit: ic('<path d="M5 19h4L19 9l-4-4L5 15z"/>'),
};

let S = null;

const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const timeOf = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(/\s/g, ' ');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const longDay = (d) => d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

async function call(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || String(r.status)), { j, status: r.status });
  return j;
}

// the first and last day the month's grid shows (whole weeks, Sunday first)
function gridOf(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const end = addDays(last, 6 - last.getDay());
  return { start, end, weeks: Math.round((end - start) / 864e5 + 1) / 7 };
}

// the days an event is on: all-day ends are the day after; a timed event that ends at midnight is not on that day
function spanOf(e) {
  if (e.allDay) { const s = parseDay(e.start); const x = addDays(parseDay(e.end), -1); return [s, x < s ? s : x]; }
  const s = new Date(e.start); const x = new Date(e.end);
  const endDay = new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const last = (x - endDay === 0 && x > s) ? addDays(endDay, -1) : endDay;
  const sd = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  return [sd, last < sd ? sd : last];
}
function byDay(events) {
  const m = new Map();
  for (const e of events) {
    const [s, x] = spanOf(e);
    for (let d = s, n = 0; d <= x && n < 62; d = addDays(d, 1), n++) { const k = key(d); if (!m.has(k)) m.set(k, []); m.get(k).push(e); }
  }
  return m;
}
const hidden = () => { try { return new Set(JSON.parse(localStorage.getItem(LS_HIDE) || '[]')); } catch { return new Set(); } };
const visible = () => (S.events || []).filter((e) => !S.hide.has(e.cal));

function whenText(e, day) {
  if (e.allDay) {
    const [s, x] = spanOf(e);
    return +s === +x ? 'All day' : `All day · ${s.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${x.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  }
  const s = new Date(e.start); const x = new Date(e.end);
  const sameDay = key(s) === key(x) || (x - new Date(x.getFullYear(), x.getMonth(), x.getDate()) === 0 && key(addDays(x, -1)) === key(s));
  if (sameDay) return `${timeOf(s)} – ${timeOf(x)}`;
  const dk = day ? key(day) : '';
  if (dk && dk !== key(s) && dk !== key(x)) return 'All day';
  return `${s.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${timeOf(s)} – ${x.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${timeOf(x)}`;
}

// ---------- drawing ----------
// the Sunday of the week the picked day is in
const weekStart = () => { const d = parseDay(S.day); return addDays(d, -d.getDay()); };
function titleHtml() {
  if (S.view !== 'week') return esc(S.month.toLocaleDateString([], { month: 'long', year: 'numeric' }));
  const a = weekStart(); const b = addDays(a, 6);
  const md = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const span = a.getMonth() === b.getMonth() ? `${md(a)} – ${b.getDate()}` : `${md(a)} – ${md(b)}`;
  return `${esc(span)} <small>${b.getFullYear()}</small>`;
}
function headHtml() {
  const canAdd = S.status && (S.status.writable || []).length;
  const unit = S.view === 'week' ? 'week' : 'month';
  return `<header class="cal-head">
    ${S.exit ? `<button type="button" class="cal-round" data-cal-exit aria-label="Back">${I.back}</button>` : ''}
    <h1 class="cal-title">${titleHtml()}</h1>
    <div class="cal-seg" role="group" aria-label="Show">
      <button type="button" class="${S.view === 'week' ? 'on' : ''}" data-cal-view="week" aria-pressed="${S.view === 'week'}">Week</button>
      <button type="button" class="${S.view !== 'week' ? 'on' : ''}" data-cal-view="month" aria-pressed="${S.view !== 'week'}">Month</button>
    </div>
    <div class="cal-nav">
      <button type="button" class="cal-round" data-cal-step="-1" aria-label="Previous ${unit}">${I.prev}</button>
      <button type="button" class="cal-today" data-cal-today>Today</button>
      <button type="button" class="cal-round" data-cal-step="1" aria-label="Next ${unit}">${I.next}</button>
    </div>
    ${canAdd ? `<button type="button" class="cal-add" data-cal-new>${I.plus}<span>Add</span></button>` : ''}
  </header>`;
}
function peopleHtml() {
  const cals = S.calendars || [];
  if (cals.length < 2) return '';
  return `<div class="cal-people" role="group" aria-label="Show calendars">${cals.map((c) => {
    const off = S.hide.has(c.key);
    return `<button type="button" class="cal-chip${off ? ' off' : ''}" style="--c:${esc(c.color)}" data-cal-hide="${esc(c.key)}" aria-pressed="${!off}"><i></i>${esc(c.name)}</button>`;
  }).join('')}${(S.failed || []).length ? `<span class="cal-fail">Couldn't reach Google for ${esc(S.failed.join(', '))}</span>` : ''}</div>`;
}
function gridHtml() {
  const { start, weeks } = gridOf(S.month);
  const days = byDay(visible());
  const today = key(new Date());
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i); const k = key(d);
    const evs = days.get(k) || [];
    const max = weeks > 5 ? 2 : 3;
    const shown = evs.slice(0, evs.length > max ? max - 1 : max);
    cells.push(`<button type="button" class="cal-cell${d.getMonth() !== S.month.getMonth() ? ' out' : ''}${k === today ? ' today' : ''}${k === S.day ? ' sel' : ''}" data-cal-day="${k}" aria-label="${esc(longDay(d))}${evs.length ? `, ${evs.length} event${evs.length > 1 ? 's' : ''}` : ''}">
      <span class="cal-num">${d.getDate()}</span>
      ${shown.map((e) => `<span class="cal-ev${e.allDay ? ' all' : ''}" style="--c:${esc(e.color)}">${e.allDay ? '' : '<i></i>'}${esc(e.title)}</span>`).join('')}
      ${evs.length > shown.length ? `<span class="cal-more">+${evs.length - shown.length} more</span>` : ''}
    </button>`);
  }
  return `<div class="cal-grid" style="--weeks:${weeks}">
    ${DAYS.map((d) => `<span class="cal-dow">${d}</span>`).join('')}
    ${cells.join('')}
  </div>`;
}
// v2.9.249: the week as a planner: a row a day down the page, that day's events side by side in it (time and whole name, the row grows
// for a busy day); tap a day to list it on the right. (v2.9.248's tall column a day read too narrow.)
function weekHtml() {
  const start = weekStart();
  const days = byDay(visible());
  const today = key(new Date());
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i); const k = key(d);
    const evs = days.get(k) || [];
    rows.push(`<div class="cal-wrow${k === today ? ' today' : ''}${k === S.day ? ' sel' : ''}${d.getMonth() !== parseDay(S.day).getMonth() ? ' out' : ''}" data-cal-day="${k}" role="button" tabindex="0" aria-label="${esc(longDay(d))}${evs.length ? `, ${evs.length} event${evs.length > 1 ? 's' : ''}` : ''}">
      <span class="cal-wd"><span>${DAYS[d.getDay()]}</span><b>${d.getDate()}</b></span>
      <span class="cal-wchips">${evs.map((e) => `<button type="button" class="cal-wchip${e.allDay ? ' all' : ''}" style="--c:${esc(e.color)}" data-cal-ev="${esc(e.cal)}|${esc(e.id)}">${e.allDay ? '' : `<i></i><small>${esc(startLabel(e, d))}</small>`}<span>${esc(e.title)}</span></button>`).join('')}</span>
    </div>`);
  }
  return `<div class="cal-wk">${rows.join('')}</div>`;
}
// a timed event's start on that day ("9:30 AM"); a day in the middle of a longer event says "All day", its last day "until 2 PM"
function startLabel(e, d) {
  const s = new Date(e.start); const x = new Date(e.end);
  if (key(s) === key(d)) return timeOf(s);
  if (key(x) === key(d)) return `until ${timeOf(x)}`;
  return 'All day';
}
function dayHtml() {
  const d = parseDay(S.day);
  const evs = byDay(visible()).get(S.day) || [];
  const canAdd = S.status && (S.status.writable || []).length;
  const list = evs.length ? evs.map((e) => `<button type="button" class="cal-item" style="--c:${esc(e.color)}" data-cal-ev="${esc(e.cal)}|${esc(e.id)}">
      <span class="cal-bar"></span>
      <span class="cal-item-t"><b>${esc(e.title)}</b><span>${esc(whenText(e, d))}${e.repeats ? ` ${I.repeat}` : ''}</span>${e.location ? `<span class="cal-loc">${esc(e.location)}</span>` : ''}</span>
      <span class="cal-who">${esc(e.who.join(', '))}</span>
    </button>`).join('')
    : `<p class="cal-none">${S.loading ? 'Loading…' : 'Nothing planned'}</p>`;
  return `<aside class="cal-day">
    <div class="cal-day-h"><b>${esc(d.toLocaleDateString([], { weekday: 'long' }))}</b><span>${esc(d.toLocaleDateString([], { month: 'long', day: 'numeric' }))}</span></div>
    <div class="cal-list">${list}</div>
    ${canAdd ? `<button type="button" class="cal-addday" data-cal-new>${I.plus}<span>Add to ${esc(d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</span></button>` : ''}
  </aside>`;
}
function setupHtml() {
  const st = S.status;
  const why = !st || st === 'err' ? "Couldn't load the calendar" : !st.configured ? 'Connect Google first' : !st.accounts.length ? 'Add the family’s Google accounts' : st.accounts.every((a) => a.broken) ? 'The Google accounts need to sign in again' : 'Pick calendars to show';
  return `<div class="cal-setup"><div class="cal-setup-card">
    <div class="cal-setup-ic">${calIcon(new Date())}</div>
    <h2>Family Calendar</h2>
    <p>${esc(why)}. In <b>Settings → Calendar</b>, set up Google sign-in once, then add a Google account for each person. Do it on a phone or computer: Google doesn't allow sign-in on the tablet.</p>
  </div></div>`;
}
export function calIcon(d) {
  return `<span class="cal-glyph"><span class="cal-glyph-m">${esc(d.toLocaleDateString([], { month: 'short' }).toUpperCase())}</span><span class="cal-glyph-d">${d.getDate()}</span></span>`;
}

function paint() {
  if (!S || !S.host.isConnected) return;
  const st = S.status;
  const ready = st && st !== 'err' && st.configured && st.accounts.some((a) => !a.broken) && (S.calendars || []).length;
  const sheet = S.host.querySelector('.cal-sheet');
  S.host.innerHTML = `${headHtml()}${ready ? `${peopleHtml()}<div class="cal-body">${S.view === 'week' ? weekHtml() : gridHtml()}${dayHtml()}</div>` : (st ? setupHtml() : '<p class="cal-none">Loading…</p>')}`;
  if (sheet) S.host.appendChild(sheet);
}

// ---------- data ----------
async function loadStatus() {
  try { S.status = await call('GET', API); } catch { S.status = 'err'; }
}
async function loadMonth(quiet) {
  const { start, end } = gridOf(S.month);
  const ask = `${key(start)}|${key(end)}`;
  S.asked = ask;
  if (!quiet) { S.loading = true; }
  try {
    const j = await call('GET', `${API}/events?from=${key(start)}&to=${key(end)}`);
    if (!S || S.asked !== ask) return;
    S.events = j.events || []; S.calendars = j.calendars || []; S.failed = j.failed || [];
  } catch { if (S && !quiet) S.failed = ['every calendar']; }
  if (!S) return;
  S.loading = false;
  paint();
}
function schedule() {
  clearTimeout(S.timer);
  S.timer = setTimeout(() => {
    if (!S || !S.host.isConnected) { unmountCalendar(); return; }
    if (!S.host.querySelector('.cal-sheet')) loadMonth(true);
    schedule();
  }, REFRESH_MS);
}

// ---------- event card and the add/edit sheet ----------
function findEv(ref) { const i = ref.indexOf('|'); const cal = ref.slice(0, i); const id = ref.slice(i + 1); return (S.events || []).find((e) => e.cal === cal && e.id === id); }
const writableKey = (k) => (S.status.writable || []).some((c) => c.key === k);
function closeSheet() { const s = S && S.host.querySelector('.cal-sheet'); if (s) s.remove(); }
function openSheet(inner, cls = '') {
  closeSheet();
  S.host.insertAdjacentHTML('beforeend', `<div class="cal-sheet" data-cal-sheetwrap><div class="cal-card ${cls}" role="dialog" aria-modal="true">${inner}</div></div>`);
}
function showEvent(e) {
  const d = parseDay(S.day);
  const cal = (S.calendars || []).find((c) => c.key === e.cal);
  const can = writableKey(e.cal);
  openSheet(`<header class="cal-card-h" style="--c:${esc(e.color)}"><span class="cal-bar"></span><h3>${esc(e.title)}</h3><button type="button" class="cal-round sm" data-cal-close aria-label="Close">${I.x}</button></header>
    <div class="cal-facts">
      <p>${I.clock}<span>${esc(longDay(e.allDay ? parseDay(e.start) : new Date(e.start)))}<br><small>${esc(whenText(e, d))}</small></span></p>
      ${e.repeats ? `<p>${I.repeat}<span>Repeats <small>(changes here are for this day only)</small></span></p>` : ''}
      ${e.location ? `<p>${I.pin}<span>${esc(e.location)}</span></p>` : ''}
      ${e.notes ? `<p>${I.note}<span class="cal-notes">${esc(e.notes)}</span></p>` : ''}
      <p class="cal-cal"><i style="--c:${esc(e.color)}"></i><span>${esc(e.who.join(', '))}${cal && !cal.primary ? ` <small>· ${esc(cal.summary)}</small>` : ''}</span></p>
    </div>
    ${can ? `<footer class="cal-card-f"><button type="button" class="cal-btn danger" data-cal-del="${esc(e.cal)}|${esc(e.id)}">${I.trash}<span>Delete</span></button><span></span><button type="button" class="cal-btn primary" data-cal-edit="${esc(e.cal)}|${esc(e.id)}">${I.edit}<span>Edit</span></button></footer>` : ''}`, 'view');
}

function formHtml(e) {
  const w = S.status.writable || [];
  const now = new Date();
  const day = parseDay(S.day);
  // a new event starts on the next whole hour (today) or at 9 AM (another day), for an hour
  let s; if (e) s = e.allDay ? parseDay(e.start) : new Date(e.start);
  else if (key(day) === key(now)) { s = new Date(now); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1); } else { s = new Date(day); s.setHours(9, 0, 0, 0); }
  let x; if (e) x = e.allDay ? addDays(parseDay(e.end), -1) : new Date(e.end); else x = new Date(s.getTime() + 3600e3);
  const allDay = e ? e.allDay : false;
  const cur = e ? e.cal : (S.lastCal && w.some((c) => c.key === S.lastCal) ? S.lastCal : S.status.target);
  return `<header class="cal-card-h"><h3>${e ? 'Edit event' : 'New event'}</h3><button type="button" class="cal-round sm" data-cal-close aria-label="Close">${I.x}</button></header>
    <form class="cal-form" data-cal-form="${e ? `${esc(e.cal)}|${esc(e.id)}` : ''}" autocomplete="off">
      <input class="cal-in big" name="what" maxlength="200" placeholder="What's happening?" value="${esc(e ? e.title : '')}" required>
      <div class="cal-field"><span class="cal-lab">Calendar</span><div class="cal-pick">${w.map((c) => `<label class="cal-opt" style="--c:${esc(c.color)}"><input type="radio" name="cal" value="${esc(c.key)}"${c.key === cur ? ' checked' : ''}${e && c.key !== e.cal ? ' disabled' : ''}><span><i></i>${esc(c.primary ? c.person : c.summary)}</span></label>`).join('')}</div></div>
      <label class="cal-field cal-row"><span class="cal-lab">All day</span><span class="cal-sw"><input type="checkbox" role="switch" name="allDay"${allDay ? ' checked' : ''}></span></label>
      <div class="cal-field cal-row"><span class="cal-lab">Starts</span><input class="cal-in" type="date" name="date" value="${key(s)}" required><input class="cal-in t" type="time" name="start" value="${hhmm(s)}" step="300"></div>
      <div class="cal-field cal-row"><span class="cal-lab">Ends</span><input class="cal-in" type="date" name="endDate" value="${key(x)}" required><input class="cal-in t" type="time" name="end" value="${hhmm(x)}" step="300"></div>
      <input class="cal-in" name="location" maxlength="300" placeholder="Where (optional)" value="${esc(e ? e.location : '')}">
      <textarea class="cal-in" name="notes" maxlength="2000" rows="2" placeholder="Notes (optional)">${esc(e ? e.notes : '')}</textarea>
      <p class="cal-err" data-cal-err aria-live="polite"></p>
      <footer class="cal-card-f"><button type="button" class="cal-btn" data-cal-close>Cancel</button><span></span><button type="submit" class="cal-btn primary">${e ? 'Save' : 'Add event'}</button></footer>
    </form>`;
}
function openForm(e) {
  openSheet(formHtml(e), 'form');
  const f = S.host.querySelector('[data-cal-form]');
  syncAllDay(f);
  if (!e) setTimeout(() => f && f.what && f.what.focus(), 60);
}
function syncAllDay(f) { if (!f) return; const on = f.allDay.checked; f.classList.toggle('allday', on); f.start.disabled = on; f.end.disabled = on; }

async function submit(f) {
  const ref = f.dataset.calForm;
  const err = f.querySelector('[data-cal-err]');
  const fd = new FormData(f);
  const body = {
    title: String(fd.get('what') || '').trim(), cal: ref ? ref.slice(0, ref.indexOf('|')) : String(fd.get('cal') || ''), allDay: f.allDay.checked,
    date: f.date.value, endDate: f.endDate.value, start: f.start.value, end: f.end.value, location: String(fd.get('location') || ''), notes: String(fd.get('notes') || ''),
  };
  if (!body.title) { err.textContent = 'Give the event a name'; f.what.focus(); return; }
  if (!body.cal) { err.textContent = 'Pick a calendar'; return; }
  if (body.endDate < body.date) body.endDate = body.date;
  const btn = f.querySelector('[type=submit]'); btn.disabled = true; err.textContent = '';
  try {
    if (ref) await call('PATCH', `${API}/events`, { ...body, id: ref.slice(ref.indexOf('|') + 1) });
    else { await call('POST', `${API}/events`, body); S.lastCal = body.cal; }
    S.day = body.date;
    const d = parseDay(body.date);
    if (d.getMonth() !== S.month.getMonth() || d.getFullYear() !== S.month.getFullYear()) S.month = new Date(d.getFullYear(), d.getMonth(), 1);
    closeSheet();
    await loadMonth(true);
  } catch (e) {
    err.textContent = (e.j && e.j.error) || "Couldn't save the event"; btn.disabled = false;
  }
}
async function remove(ref, btn) {
  const e = findEv(ref); if (!e) return;
  if (btn.dataset.sure !== '1') { btn.dataset.sure = '1'; btn.classList.add('sure'); btn.querySelector('span').textContent = e.repeats ? 'Delete this day' : 'Tap to delete'; return; }
  btn.disabled = true;
  try { await call('DELETE', `${API}/events`, { cal: e.cal, id: e.id }); closeSheet(); S.events = S.events.filter((x) => x !== e); paint(); loadMonth(true); } catch { btn.disabled = false; btn.querySelector('span').textContent = "Couldn't delete"; }
}

// ---------- input ----------
function onClick(ev) {
  const t = ev.target.closest('button, [data-cal-sheetwrap], [data-cal-day]');
  if (!t || !S) return;
  const d = t.dataset;
  if (d.calSheetwrap !== undefined) { if (ev.target === t) closeSheet(); return; }
  if (d.calClose !== undefined) { closeSheet(); return; }
  if (d.calExit !== undefined) { const ex = S.exit; unmountCalendar(); if (ex) ex(); return; }
  if (d.calView) { if (S.view === d.calView) return; S.view = d.calView; try { localStorage.setItem(LS_VIEW, S.view); } catch { /* fine */ } paint(); return; }
  if (d.calStep && S.view === 'week') { goDay(key(addDays(parseDay(S.day), 7 * Number(d.calStep)))); return; }
  if (d.calStep) { S.month = new Date(S.month.getFullYear(), S.month.getMonth() + Number(d.calStep), 1); const n = new Date(); S.day = (S.month.getMonth() === n.getMonth() && S.month.getFullYear() === n.getFullYear()) ? key(n) : key(S.month); S.events = []; paint(); loadMonth(); return; }
  if (d.calToday !== undefined) { const n = new Date(); const same = S.month.getMonth() === n.getMonth() && S.month.getFullYear() === n.getFullYear(); S.month = new Date(n.getFullYear(), n.getMonth(), 1); S.day = key(n); paint(); if (!same) loadMonth(); return; }
  if (d.calDay) { goDay(d.calDay); return; }
  if (d.calHide) { if (S.hide.has(d.calHide)) S.hide.delete(d.calHide); else S.hide.add(d.calHide); try { localStorage.setItem(LS_HIDE, JSON.stringify([...S.hide])); } catch { /* fine */ } paint(); return; }
  if (d.calNew !== undefined) { openForm(null); return; }
  if (d.calEv) {
    const e = findEv(d.calEv); if (!e) return;
    // in the week, an event's day becomes the picked day too (the list on the right follows)
    const col = t.closest('[data-cal-day]'); if (col && col.dataset.calDay !== S.day) { S.day = col.dataset.calDay; paint(); }
    showEvent(e); return;
  }
  if (d.calEdit) { const e = findEv(d.calEdit); if (e) openForm(e); return; }
  if (d.calDel) { remove(d.calDel, t); }
}

// pick a day; another month's day loads that month (the week view's days are always inside the month the picked day is in)
function goDay(k) {
  S.day = k;
  const dd = parseDay(k);
  if (dd.getMonth() !== S.month.getMonth() || dd.getFullYear() !== S.month.getFullYear()) { S.month = new Date(dd.getFullYear(), dd.getMonth(), 1); S.events = []; paint(); loadMonth(); return; }
  paint();
}

export async function mountCalendar(main, opts = {}) {
  if (S) unmountCalendar();
  main.innerHTML = '<div class="cal-root"></div>';
  const host = main.querySelector('.cal-root');
  const n = new Date();
  S = { main, host, month: new Date(n.getFullYear(), n.getMonth(), 1), day: key(n), status: null, events: [], calendars: [], failed: [], hide: hidden(), view: (() => { try { return localStorage.getItem(LS_VIEW) === 'week' ? 'week' : 'month'; } catch { return 'month'; } })(), loading: true, timer: 0, exit: typeof opts.exit === 'function' ? opts.exit : null, lastCal: '' };
  host.addEventListener('click', onClick);
  host.addEventListener('change', (e) => { if (e.target.name === 'allDay') syncAllDay(e.target.form); else if (e.target.name === 'date' && e.target.form) { const f = e.target.form; if (f.endDate.value < f.date.value) f.endDate.value = f.date.value; } });
  host.addEventListener('submit', (e) => { e.preventDefault(); submit(e.target); });
  paint();
  await loadStatus();
  if (!S) return;
  paint();
  if (S.status && S.status !== 'err' && S.status.configured && S.status.accounts.length) { await loadMonth(); if (S) schedule(); }
}
export function unmountCalendar() { if (S) clearTimeout(S.timer); S = null; }
