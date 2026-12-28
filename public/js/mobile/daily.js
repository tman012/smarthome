// SmartHome Mobile Daily & More Module:
// - Weather (live sky backdrop, morning brief, 4 metrics, hourly strip, 7-day forecast)
// - Family Calendar (mobile 7-day week strip, person filters, agenda list, Add/Edit/Delete event sheet)
// - More Hub (Weather, Calendar, Watchlist, Downloads/Activity, Missing Movies, Leaving Home, Settings, Tablet View)
import { store, withOverlays } from '../store.js';
import { WEATHER, CLIMATE_PILLS } from '../layout.js';
import { findClimate } from '../summary.js';
import { buildWeather } from '../weather-model.js';
import { weatherArt } from '../wx.js';
import { skyKey, skyUrl } from '../sky.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { renderLumaMobile } from './media.js';

let cleanupFns = [];
let wxForecast = null;
let calDate = new Date();
let calSelected = '';
let calEvents = [];
let calCalendars = [];
let calHidden = new Set();

export function unmountDaily() {
  for (const fn of cleanupFns) { try { fn(); } catch { /* ignore */ } }
  cleanupFns = [];
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// ---------- WEATHER ----------
function pickWeatherEntity(ents) {
  const prefer = (store.settings && store.settings.weather && store.settings.weather.entity) || WEATHER;
  return ents[prefer] || ents[WEATHER] || Object.values(ents).find((e) => e && e.domain === 'weather') || null;
}

function pickIndoorEntity(ents) {
  const cfg = CLIMATE_PILLS && CLIMATE_PILLS[0];
  const id = cfg && findClimate(ents, cfg, []);
  return id ? ents[id] : null;
}

export async function renderWeather(stage, ctx) {
  unmountDaily();
  const draw = (fc) => {
    const ents = withOverlays();
    const m = buildWeather({ entity: pickWeatherEntity(ents), sun: ents['sun.sun'] || null, climate: pickIndoorEntity(ents), forecast: fc, now: Date.now() });
    const sky = m.ok ? skyKey(m.condition, m.night) : 'clear-night';
    const bgUrl = skyUrl(sky, false);
    const hourly = (m.hourly || []).slice(0, 14);
    const daily = (m.daily || []).slice(0, 7);
    const minAll = daily.reduce((a, d) => Math.min(a, d.lo ?? 999), 999);
    const maxAll = daily.reduce((a, d) => Math.max(a, d.hi ?? -999), -999);
    const span = Math.max(1, maxAll - minAll);

    stage.innerHTML = `<div class="m-wrap" data-wx-root>
      <div class="m-top">
        <div class="m-top-l">
          <button type="button" class="m-icon-btn" data-wx-back aria-label="Back">${IC.back(20)}</button>
          <div><h1 class="m-top-title">Weather</h1>${fc && fc.location && fc.location.label ? `<div class="m-sub-title">${esc(fc.location.label)}</div>` : ''}</div>
        </div>
        <button type="button" class="m-icon-btn" data-wx-refresh aria-label="Refresh weather">${IC.refresh(19)}</button>
      </div>

      <div class="wx-hero-card" style="background-image:url('${esc(bgUrl)}')">
        <div class="wx-hero-in">
          <div class="wx-big-row">
            <div>
              <div class="wx-big-t">${m.temp != null ? `${m.temp}°` : '—'}</div>
              <div style="font-size:17px;font-weight:600;margin-top:4px">${esc(m.label || 'Unavailable')}</div>
              <div style="font-size:13px;color:rgba(235,244,255,0.82);margin-top:2px">
                ${m.range ? `H ${m.range.hi}° · L ${m.range.lo}°` : ''}${m.feels != null ? ` · Feels like ${m.feels}°` : ''}
              </div>
            </div>
            <div class="wx-big-art">${m.ok ? weatherArt(m.condition, m.night).replace('/img/weather/', '/img/weather-trim/') : ''}</div>
          </div>
          ${m.briefing && m.briefing.text ? `<div style="margin-top:14px;padding:10px 12px;border-radius:14px;background:rgba(8,18,34,0.48);font-size:13.5px;line-height:1.4">${esc(m.briefing.text)}</div>` : ''}
        </div>
      </div>

      ${(m.metrics && m.metrics.length) ? `<div class="wx-metrics-grid">${m.metrics.slice(0, 4).map((t) => `<div class="wx-mcard"><small>${esc(t.label)}</small><b>${esc(t.value)} ${t.sub ? `<span style="font-size:12px;font-weight:500;color:var(--app-muted)">${esc(t.sub)}</span>` : ''}</b></div>`).join('')}</div>` : ''}

      ${hourly.length ? `<div class="m-sec-h"><h2>Hourly</h2></div>
        <div class="m-rail">${hourly.map((h) => `<div class="wx-hr"><small>${esc(h.label)}</small>${weatherArt(h.condition, h.night).replace('/img/weather/', '/img/weather-trim/')}<b>${h.temp != null ? `${h.temp}°` : '—'}</b></div>`).join('')}</div>` : ''}

      ${daily.length ? `<div class="m-sec-h"><h2>7-Day Forecast</h2></div>
        <div class="m-card">${daily.map((d) => {
          const left = ((d.lo - minAll) / span) * 100;
          const width = Math.max(10, ((d.hi - d.lo) / span) * 100);
          return `<div class="wx-day-row">
            <b style="font-size:14px">${esc(d.day)}</b>
            ${weatherArt(d.condition, false).replace('/img/weather/', '/img/weather-trim/')}
            <div class="wx-bar"><i style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></i></div>
            <span style="text-align:right;font-size:13.5px;font-variant-numeric:tabular-nums"><span style="color:var(--app-muted)">${d.lo}°</span> / <b>${d.hi}°</b></span>
          </div>`;
        }).join('')}</div>` : ''}
    </div>`;

    const root = stage.querySelector('[data-wx-root]');
    root.querySelector('[data-wx-back]').addEventListener('click', () => ctx.go('home'));
    root.querySelector('[data-wx-refresh]').addEventListener('click', async () => {
      ctx.haptic(6);
      ctx.toast('Refreshing weather…');
      const r = await fetch('/api/weather?refresh=1', { credentials: 'same-origin' }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (r && ctx.route.tab === 'weather') { wxForecast = r; draw(wxForecast); }
    });
  };
  draw(wxForecast);
  const fresh = await fetch('/api/weather', { credentials: 'same-origin' }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (fresh && ctx.route.tab === 'weather') { wxForecast = fresh; draw(wxForecast); }
}

// ---------- FAMILY CALENDAR ----------
function openEventForm(ctx, ev = null, onSaved = null) {
  const writable = calCalendars.filter((c) => c.canWrite !== false);
  const defaultDay = calSelected || dayKey(new Date());
  const startDay = ev ? (ev.allDay ? ev.start : String(ev.start || '').slice(0, 10)) : defaultDay;
  const startTime = ev && !ev.allDay ? String(ev.start || '').slice(11, 16) : '18:00';
  const endTime = ev && !ev.allDay ? String(ev.end || '').slice(11, 16) : '19:00';
  const sheet = ctx.openSheet({
    title: ev ? 'Edit Event' : 'New Event',
    html: `<form data-cal-form>
      <div class="m-field"><label>Title</label><input class="m-input" name="title" required value="${esc((ev && (ev.summary || ev.title)) || '')}" placeholder="Dinner, Soccer practice…"></div>
      <div class="m-field"><label>Date</label><input class="m-input" type="date" name="date" required value="${esc(startDay)}"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div class="m-field"><label>Start</label><input class="m-input" type="time" name="start" value="${esc(startTime)}"></div>
        <div class="m-field"><label>End</label><input class="m-input" type="time" name="end" value="${esc(endTime)}"></div>
      </div>
      <div class="m-field"><label>Location</label><input class="m-input" name="location" value="${esc((ev && ev.location) || '')}" placeholder="Optional"></div>
      ${writable.length ? `<div class="m-field"><label>Calendar</label><select class="m-select" name="cal">${writable.map((c) => `<option value="${esc(c.key || c.id)}"${ev && ev.cal === (c.key || c.id) ? ' selected' : ''}>${esc(c.name || c.account || c.id)}</option>`).join('')}</select></div>` : ''}
      <div style="display:flex;gap:10px;margin-top:16px">
        <button type="submit" class="md-cta">${ev ? 'Save Changes' : 'Add Event'}</button>
        ${ev ? `<button type="button" class="m-act-btn danger" data-cal-del>${IC.trash(17)}</button>` : ''}
      </div>
    </form>`,
  });
  sheet.body.querySelector('[data-cal-form]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const date = fd.get('date');
    const st = fd.get('start') || '09:00';
    const en = fd.get('end') || '10:00';
    const payload = {
      ...(ev ? { id: ev.id, cal: ev.cal } : { cal: fd.get('cal') || (writable[0] && (writable[0].key || writable[0].id)) }),
      title: String(fd.get('title') || '').trim(),
      summary: String(fd.get('title') || '').trim(),
      location: String(fd.get('location') || '').trim(),
      allDay: false,
      start: `${date}T${st}:00`,
      end: `${date}T${en}:00`,
    };
    const r = await fetch('/api/calendar/events', {
      method: ev ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'same-origin',
    });
    if (r.ok) {
      ctx.toast(ev ? 'Event updated' : 'Event added');
      ctx.closeSheet();
      if (onSaved) onSaved();
    } else {
      ctx.toast('Could not save event');
    }
  });
  const del = sheet.body.querySelector('[data-cal-del]');
  if (del && ev) {
    del.addEventListener('click', async () => {
      if (!window.confirm('Delete this event?')) return;
      const r = await fetch('/api/calendar/events', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ev.id, cal: ev.cal }),
        credentials: 'same-origin',
      });
      if (r.ok) { ctx.toast('Event deleted'); ctx.closeSheet(); if (onSaved) onSaved(); }
    });
  }
}

export async function renderCalendar(stage, ctx) {
  unmountDaily();
  if (!calSelected) calSelected = dayKey(new Date());
  const todayK = dayKey(new Date());

  const startOfWeek = (d) => addDays(d, -d.getDay());
  const weekDays = () => {
    const s = startOfWeek(calDate);
    return Array.from({ length: 7 }, (_, i) => addDays(s, i));
  };

  const eventsOnDay = (k) => calEvents.filter((e) => {
    if (calHidden.has(e.cal)) return false;
    const s = String(e.start || '').slice(0, 10);
    const en = String(e.end || e.start || '').slice(0, 10);
    if (e.allDay) return k >= s && k < en;
    return k >= s && k <= en;
  });

  const draw = () => {
    const days = weekDays();
    const selList = eventsOnDay(calSelected);
    const monthLabel = calDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const fmtTime = (ev) => {
      if (ev.allDay) return 'All day';
      const s = new Date(ev.start);
      const en = new Date(ev.end);
      if (Number.isNaN(s.getTime())) return '';
      const f = (x) => x.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return `${f(s)} – ${f(en)}`;
    };

    stage.innerHTML = `<div class="m-wrap" data-cal-root>
      <div class="m-top">
        <div class="m-top-l">
          <button type="button" class="m-icon-btn" data-cal-back aria-label="Back">${IC.back(20)}</button>
          <div><h1 class="m-top-title">Calendar</h1><div class="m-sub-title">${esc(monthLabel)}</div></div>
        </div>
        <div style="display:flex;gap:7px">
          <button type="button" class="m-icon-btn" data-cal-prev aria-label="Previous week">${IC.left(19)}</button>
          <button type="button" class="m-icon-btn" data-cal-next aria-label="Next week">${IC.right(19)}</button>
          <button type="button" class="m-icon-btn" style="background:rgba(var(--m-accent-rgb),0.26);border-color:var(--m-accent)" data-cal-add aria-label="Add event">${IC.plus(20)}</button>
        </div>
      </div>

      ${calCalendars.length > 1 ? `<div class="m-chips">${calCalendars.map((c) => {
        const k = c.key || c.id;
        const on = !calHidden.has(k);
        return `<button type="button" class="m-chip${on ? ' on' : ''}" data-cal-filt="${esc(k)}"><i style="width:8px;height:8px;border-radius:50%;background:${esc(c.color || '#8EC4F0')}"></i><span>${esc(c.name || c.account || 'Calendar')}</span></button>`;
      }).join('')}</div>` : ''}

      <div class="cal-week">
        ${days.map((d) => {
          const k = dayKey(d);
          const evs = eventsOnDay(k);
          return `<button type="button" class="cal-day${k === calSelected ? ' on' : ''}${k === todayK ? ' today' : ''}" data-cal-day="${k}">
            <small>${d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 3)}</small>
            <b>${d.getDate()}</b>
            <span class="cal-dots">${evs.slice(0, 3).map((e) => `<i style="background:${esc(e.color || '#8EC4F0')}"></i>`).join('')}</span>
          </button>`;
        }).join('')}
      </div>

      <div class="m-sec-h">
        <h2>${esc(new Date(`${calSelected}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }))}</h2>
        ${calSelected !== todayK ? '<button type="button" data-cal-today>Today</button>' : ''}
      </div>

      ${selList.length ? `<div class="m-list">${selList.map((e, i) => `<button type="button" class="cal-ev" data-cal-ev="${i}">
        <i class="cal-ev-bar" style="background:${esc(e.color || '#8EC4F0')}"></i>
        <div class="cal-ev-body">
          <b>${esc(e.summary || e.title || 'Event')}</b>
          <small>${esc(fmtTime(e))}${e.location ? ` · ${esc(e.location)}` : ''}</small>
        </div>
      </button>`).join('')}</div>` : '<div class="m-empty">No events scheduled for this day.</div>'}
    </div>`;

    const root = stage.querySelector('[data-cal-root]');
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-cal-back]')) { ctx.go('home'); return; }
      if (e.target.closest('[data-cal-prev]')) { calDate = addDays(calDate, -7); calSelected = dayKey(calDate); loadWeek(); return; }
      if (e.target.closest('[data-cal-next]')) { calDate = addDays(calDate, 7); calSelected = dayKey(calDate); loadWeek(); return; }
      if (e.target.closest('[data-cal-today]')) { calDate = new Date(); calSelected = dayKey(calDate); loadWeek(); return; }
      if (e.target.closest('[data-cal-add]')) { openEventForm(ctx, null, loadWeek); return; }
      const dBtn = e.target.closest('[data-cal-day]');
      if (dBtn) { calSelected = dBtn.dataset.calDay; draw(); return; }
      const fBtn = e.target.closest('[data-cal-filt]');
      if (fBtn) {
        const k = fBtn.dataset.calFilt;
        if (calHidden.has(k)) calHidden.delete(k); else calHidden.add(k);
        draw();
        return;
      }
      const evBtn = e.target.closest('[data-cal-ev]');
      if (evBtn) {
        const ev = selList[Number(evBtn.dataset.calEv)];
        if (ev) openEventForm(ctx, ev, loadWeek);
      }
    });
  };

  const loadWeek = async () => {
    draw();
    const s = startOfWeek(calDate);
    const from = dayKey(s);
    const to = dayKey(addDays(s, 7));
    const j = await fetch(`/api/calendar/events?from=${from}&to=${to}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (j && ctx.route.tab === 'calendar') {
      calEvents = Array.isArray(j.events) ? j.events : [];
      if (Array.isArray(j.calendars)) calCalendars = j.calendars;
      draw();
    }
  };
  loadWeek();
}

// ---------- MORE HUB ----------
export function renderMore(stage, ctx, sub = '') {
  unmountDaily();
  if (sub === 'watchlist' || sub === 'activity' || sub === 'missing' || sub === 'tvcalendar' || sub === 'playing') {
    renderLumaMobile(stage, ctx, sub);
    return;
  }

  const standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);

  stage.innerHTML = `<div class="m-wrap" data-more-root>
    <div class="m-top"><div class="m-top-l"><button type="button" class="m-icon-btn" data-more-home aria-label="Back to Home">${IC.back(20)}</button><h1 class="m-top-title">Menu</h1></div></div>

    <div class="m-sec-h" style="margin-top:4px"><h2>Daily</h2></div>
    <div class="mh-quick">
      <button type="button" class="mh-qtile" data-m-go="weather"><span class="mh-qico">${IC.weather(19)}</span><span class="mh-qtx"><b>Weather</b><small>Hourly &amp; 7-day</small></span></button>
      <button type="button" class="mh-qtile" data-m-go="calendar"><span class="mh-qico">${IC.calendar(19)}</span><span class="mh-qtx"><b>Calendar</b><small>Family schedule</small></span></button>
      <button type="button" class="mh-qtile" data-m-act="notifications"><span class="mh-qico">${IC.bell(19)}</span><span class="mh-qtx"><b>Notifications</b><small>${ctx.unreadNotifs ? `${ctx.unreadNotifs} unread` : 'All caught up'}</small></span></button>
      <button type="button" class="mh-qtile" data-m-act="leaving"><span class="mh-qico" style="color:#FFB4BA;background:rgba(255,107,120,0.16)">${IC.leave(19)}</span><span class="mh-qtx"><b>Leaving Home</b><small>Run away routine</small></span></button>
    </div>

    <div class="m-sec-h"><h2>Home Devices</h2></div>
    <div class="mh-quick">
      <button type="button" class="mh-qtile" data-m-go="smarthome" data-m-sub="tvs"><span class="mh-qico">${IC.remote(19)}</span><span class="mh-qtx"><b>TV Remote</b><small>Control room TVs</small></span></button>
      <button type="button" class="mh-qtile" data-m-go="smarthome" data-m-sub="printer"><span class="mh-qico">${IC.printer(19)}</span><span class="mh-qtx"><b>3D Printer</b><small>Bambu Lab P1S</small></span></button>
      <button type="button" class="mh-qtile" data-m-go="smarthome" data-m-sub="xmas"><span class="mh-qico">${IC.xmas(19)}</span><span class="mh-qtx"><b>Holiday Lights</b><small>WLED &amp; switches</small></span></button>
      <button type="button" class="mh-qtile" data-m-go="media" data-m-sub="wheel"><span class="mh-qico">${IC.wheel(19)}</span><span class="mh-qtx"><b>Movie Wheel</b><small>Spin tonight’s pick</small></span></button>
    </div>

    <div class="m-sec-h"><h2>Media Library (Luma)</h2></div>
    <div class="m-list">
      <button type="button" class="mu-row" data-m-go="more" data-m-sub="playing"><span class="mu-row-art">${IC.tv(19)}</span><span class="mu-row-tx"><b>Now Playing</b><small>Every room, and friends &amp; family</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-go="more" data-m-sub="watchlist"><span class="mu-row-art">${IC.bookmark(19)}</span><span class="mu-row-tx"><b>Watchlist &amp; Premieres</b><small>Upcoming movies &amp; TV seasons</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-go="more" data-m-sub="tvcalendar"><span class="mu-row-art">${IC.calendar(19)}</span><span class="mu-row-tx"><b>TV Calendar</b><small>What airs this week</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-go="media" data-m-sub="library"><span class="mu-row-art">${IC.movies(19)}</span><span class="mu-row-tx"><b>Libraries</b><small>Browse everything in Plex</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-go="more" data-m-sub="activity"><span class="mu-row-art">${IC.activity(19)}</span><span class="mu-row-tx"><b>Downloads &amp; Activity</b><small>Active queue &amp; recent arrivals</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-go="more" data-m-sub="missing"><span class="mu-row-art">${IC.sparkle(19)}</span><span class="mu-row-tx"><b>Missing Movies</b><small>Top-rated films not in library</small></span>${IC.chev(18)}</button>
    </div>

    <div class="m-sec-h"><h2>App</h2></div>
    <div class="m-list">
      <button type="button" class="mu-row" data-m-href="/settings"><span class="mu-row-art">${IC.gear(19)}</span><span class="mu-row-tx"><b>Settings</b><small>Rooms, theme, calendars &amp; Spotify</small></span>${IC.chev(18)}</button>
      <button type="button" class="mu-row" data-m-href="/?tablet=1"><span class="mu-row-art">${IC.tablet(19)}</span><span class="mu-row-tx"><b>Switch to Tablet Dashboard</b><small>Open the wall-panel interface</small></span>${IC.chev(18)}</button>
    </div>

    ${!standalone ? `<div class="m-card m-card-pad" style="margin-top:16px;font-size:13px;line-height:1.45;color:var(--app-muted)">
      <b style="color:#fff;display:block;margin-bottom:3px">Install SmartHome on your Phone</b>
      Open your browser’s Share or Menu button and tap <b>Add to Home Screen</b> for a full-screen native app experience.
    </div>` : ''}
  </div>`;

  stage.querySelector('[data-more-root]').addEventListener('click', (e) => {
    if (e.target.closest('[data-more-home]')) { ctx.haptic(6); ctx.go('home'); return; }
    const href = e.target.closest('[data-m-href]');
    if (href) { location.assign(href.dataset.mHref); return; }
    const act = e.target.closest('[data-m-act]');
    if (act) {
      ctx.haptic(6);
      if (act.dataset.mAct === 'leaving') ctx.openLeaving();
      else if (act.dataset.mAct === 'notifications') ctx.openNotifications();
      return;
    }
    const g = e.target.closest('[data-m-go]');
    if (g) { ctx.haptic(6); ctx.go(g.dataset.mGo, g.dataset.mSub || ''); }
  });
}
