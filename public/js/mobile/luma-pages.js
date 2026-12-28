// v2.9.271: three pages of the phone app over Luma's data: Activity (what is downloading, what arrived), the TV calendar (a week at a
// time) and the libraries (every Plex library, sorted, filtered by genre, A to Z). kit is what media.js lends them:
// { open(kind, rk, tmdb), seed(kind, item), prefetch(el), img(path, w), back() }.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';

const API = '/api/luma';
const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
const page = (title, side = '') => `<div class="m-wrap" data-lp-root>
  <div class="m-top"><div class="m-top-l"><button type="button" class="m-icon-btn" data-lp-back aria-label="Back">${IC.back(20)}</button><h1 class="m-top-title">${esc(title)}</h1></div>${side}</div>
  <div data-lp-body><div class="m-empty">Loading…</div></div>
</div>`;
const mount = (stage, ctx, kit, title, side) => {
  stage.innerHTML = page(title, side);
  stage.querySelector('[data-lp-back]').addEventListener('click', () => { ctx.haptic(6); kit.back(); });
  return stage.querySelector('[data-lp-body]');
};
const art = (src) => `<span class="lp-art">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ''}</span>`;
const retryHtml = (text) => `<div class="m-empty">${text}</div><div class="gm-foot"><button type="button" class="m-act-btn" data-lp-retry>Try Again</button></div>`;

// ---------- Activity ----------
const POLL_MS = 5000;
const size = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b > 0 ? `${Math.round(b / 1048576)} MB` : '');
const speed = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB/s` : `${Math.round(b / 1024)} KB/s`);
const ago = (at) => {
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (m < 60) return m < 1 ? 'Just now' : `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  return m < 10080 ? `${Math.floor(m / 1440)}d ago` : new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export async function renderActivity(stage, ctx, kit) {
  const body = mount(stage, ctx, kit, 'Downloads & Activity');
  const open = new Set(); // rows showing their file
  let shown = '';
  let last = null;
  const row = (x, key, sub, bar = '') => {
    const on = open.has(key);
    const facts = [x.tracker && `Tracker: ${x.tracker}`, size(x.size)].filter(Boolean).join(' · ');
    return `<div class="lp-row${on ? ' on' : ''}">
      <div class="lp-row-main">
        <button type="button" class="lp-row-open" ${x.tmdb ? `data-lp-open="${x.kind}:${x.tmdb}"` : 'disabled'}>${art(x.poster)}<span class="lp-tx"><b>${esc(x.title)}</b><small>${esc(sub)}</small>${bar}</span></button>
        ${x.file || facts ? `<button type="button" class="lp-more" data-lp-file="${esc(key)}" aria-expanded="${on}" aria-label="File details">${IC.chev(18)}</button>` : ''}
      </div>
      ${on ? `<div class="lp-file">${x.file ? `<p>${esc(x.file)}</p>` : ''}${facts ? `<small>${esc(facts)}</small>` : ''}${x.hash && x.progress < 1 && x.status !== 'importing' ? `<button type="button" class="m-act-btn lp-cancel" data-lp-cancel="${x.hash}">Cancel Download</button>` : ''}</div>` : ''}
    </div>`;
  };
  const activeSub = (x) => (x.status === 'importing' ? 'Adding to your library'
    : [`${Math.floor(x.progress * 100)}%`, x.status === 'stalled' ? 'Waiting for seeders' : [x.speed ? speed(x.speed) : '', x.eta ? `${x.eta} left` : ''].filter(Boolean).join(' · ')].filter(Boolean).join(' · '));
  const recentSub = (x) => [x.season != null ? `S${x.season}${x.episode != null ? `E${x.episode}` : ''}${x.episodeTitle ? ` ${x.episodeTitle}` : ''}` : x.year,
    x.ok ? '' : 'Failed', x.origin === 'Other' ? '' : x.origin, x.at ? ago(x.at) : ''].filter(Boolean).join(' · ');
  const paint = () => {
    const { active, recent, unavailable } = last;
    const html = `<div class="m-sec-h" style="margin-top:0"><h2>Downloading Now${active.length ? ` (${active.length})` : ''}</h2></div>
      ${active.length ? `<div class="lp-list">${active.map((x) => row(x, `a${x.file}`, activeSub(x), `<span class="lp-bar"><i style="width:${Math.round(x.progress * 100)}%"></i></span>`)).join('')}</div>`
    : `<div class="m-empty" style="padding:14px">${unavailable ? 'qBittorrent isn’t answering, so downloads can’t be shown.' : 'Nothing downloading right now.'}</div>`}
      <div class="m-sec-h"><h2>Recent Downloads</h2></div>
      ${recent.length ? `<div class="lp-list">${recent.map((x) => row(x, `r${x.at}${x.file}`, recentSub(x))).join('')}</div>` : '<div class="m-empty" style="padding:14px">No recent downloads.</div>'}`;
    if (html !== shown) { shown = html; body.innerHTML = html; }
  };
  const load = async () => {
    const d = await getJ(`${API}/activity?detail=1`).catch(() => null);
    if (!body.isConnected) return;
    if (d && Array.isArray(d.active) && Array.isArray(d.recent)) { last = d; paint(); } else if (!last) { shown = ''; body.innerHTML = retryHtml('Luma is unavailable right now.'); }
  };
  const askCancel = (x) => {
    const sheet = ctx.openSheet({ title: 'Cancel this download?', stack: true, html: `<p class="gm-note l">${esc(x.title)} stops downloading and its unfinished files are deleted.</p>
      <div class="gm-foot"><button type="button" class="m-act-btn" data-no>Keep Downloading</button><button type="button" class="m-act-btn lp-stop" data-yes>Cancel Download</button></div>` });
    sheet.body.querySelector('[data-no]').addEventListener('click', () => ctx.closeSheet());
    const yes = sheet.body.querySelector('[data-yes]');
    yes.addEventListener('click', async () => {
      ctx.haptic(10);
      yes.disabled = true;
      yes.textContent = 'Canceling…';
      const r = await postJ(`${API}/cancel`, { hash: x.hash }).catch(() => null);
      if (sheet.body.isConnected) ctx.closeSheet();
      ctx.toast(r && r.ok ? (r.filesDeleted ? 'Download canceled' : 'Download canceled. Its files were kept.') : (r && r.error) || 'Couldn’t cancel the download');
      load();
    });
  };
  body.addEventListener('click', (e) => {
    const c = e.target.closest('[data-lp-cancel]');
    if (c) { ctx.haptic(6); const x = last.active.find((a) => a.hash === c.dataset.lpCancel); if (x) askCancel(x); return; }
    const f = e.target.closest('[data-lp-file]');
    if (f) { ctx.haptic(6); const k = f.dataset.lpFile; if (!open.delete(k)) open.add(k); paint(); return; }
    const o = e.target.closest('[data-lp-open]');
    if (o) { ctx.haptic(6); const [k, t] = o.dataset.lpOpen.split(':'); kit.open(k, '', t); return; }
    if (e.target.closest('[data-lp-retry]')) load();
  });
  // one refresh at a time, only while the page is on screen; leaving the page ends it
  const next = () => setTimeout(async () => {
    if (!body.isConnected) return;
    if (!document.hidden && last) await load();
    next();
  }, POLL_MS);
  await load();
  next();
}

// ---------- Now playing: each room's TV, then friends and family on this Plex server ----------
const left = (p) => { const m = Math.max(1, Math.round((p.dur - p.pos) / 60)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`; };

export async function renderPlaying(stage, ctx, kit) {
  const body = mount(stage, ctx, kit, 'Now Playing', '<button type="button" class="m-chip" data-np-remote>TV Remote</button>');
  stage.querySelector('[data-np-remote]').addEventListener('click', () => { ctx.haptic(6); ctx.go('smarthome', 'tvs'); });
  let shown = '';
  const row = (where, p) => {
    const known = p.dur > 0 && p.pos <= p.dur;
    return `<div class="lp-row"><div class="lp-row-main"><button type="button" class="lp-row-open" ${p.rk ? `data-lp-open="${p.kind}:${p.rk}"` : 'disabled'}>
      <span class="lp-art${p.art ? '' : ' none'}">${p.art ? `<img src="${esc(p.art)}" alt="">` : IC.tv(22)}</span>
      <span class="lp-tx"><em class="np-where">${esc(where)}</em><b>${esc(p.title)}</b><small>${esc([p.sub, p.app !== 'Plex' && p.app !== p.title && p.app].filter(Boolean).join(' \u00b7 '))}</small>
      ${known ? `<span class="lp-bar"><i style="width:${Math.round((p.pos / p.dur) * 100)}%"></i></span>` : ''}<small>${[p.paused ? 'Paused' : 'Playing', known && left(p)].filter(Boolean).join(' \u00b7 ')}</small></span></button></div></div>`;
  };
  const load = async () => {
    const d = await getJ(`${API}/playing`).catch(() => null);
    if (!body.isConnected) return;
    if (!d || !Array.isArray(d.rooms)) { if (!shown) body.innerHTML = retryHtml('Luma is unavailable right now.'); return; }
    const on = d.rooms.filter((r) => r.play);
    const quiet = d.rooms.filter((r) => !r.play).map((r) => esc(r.name));
    const html = `<div class="m-sec-h" style="margin-top:0"><h2>Rooms</h2></div>
      ${on.length ? `<div class="lp-list">${on.map((r) => row(r.name, r.play)).join('')}</div>` : ''}
      ${quiet.length ? `<p class="gm-note l np-quiet">Nothing playing in ${quiet.length > 1 ? `${quiet.slice(0, -1).join(', ')} or ${quiet.at(-1)}` : quiet[0]}.</p>` : ''}
      ${d.rooms.length ? '' : '<div class="m-empty" style="padding:14px">Luma has no rooms yet. Add them in its settings.</div>'}
      ${d.friends.length ? `<div class="m-sec-h"><h2>Friends &amp; Family</h2></div><div class="lp-list">${d.friends.map((f) => row([f.name, f.device].filter(Boolean).join(' \u00b7 '), f.play)).join('')}</div>` : ''}`;
    if (html !== shown) { shown = html; body.innerHTML = html; }
  };
  body.addEventListener('click', (e) => {
    const o = e.target.closest('[data-lp-open]');
    if (o) { ctx.haptic(6); const [k, rk] = o.dataset.lpOpen.split(':'); kit.open(k, rk, ''); return; }
    if (e.target.closest('[data-lp-retry]')) load();
  });
  const next = () => setTimeout(async () => {
    if (!body.isConnected) return;
    if (!document.hidden) await load();
    next();
  }, POLL_MS);
  await load();
  next();
}

// ---------- TV calendar ----------
const STATES = { downloaded: 'In library', downloading: 'Downloading', missing: 'Missing', failed: 'Download failed', upcoming: '', unmonitored: 'Not monitored' };
const date = (d, o) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
const shift = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export async function renderTvCalendar(stage, ctx, kit) {
  const body = mount(stage, ctx, kit, 'TV Calendar', '<button type="button" class="m-chip" data-cal-today hidden>Today</button>');
  const todayBtn = stage.querySelector('[data-cal-today]');
  let week = null;
  let day = '';
  let asked = 0;
  const paint = () => {
    const sel = week.days.find((d) => d.day === day);
    todayBtn.hidden = day === week.today;
    const times = [];
    for (const x of sel.items) { const t = x.time || 'Time not announced'; let g = times.find((v) => v.t === t); if (!g) times.push(g = { t, items: [] }); g.items.push(x); }
    body.innerHTML = `<div class="cal-nav"><button type="button" class="m-icon-btn" data-cal-week="-7" aria-label="Previous week">${IC.left(18)}</button>
        <b>${date(week.start, { month: 'short', day: 'numeric' })} – ${date(shift(week.start, 6), { month: 'short', day: 'numeric' })}</b>
        <button type="button" class="m-icon-btn" data-cal-week="7" aria-label="Next week">${IC.right(18)}</button></div>
      <div class="cal-days" role="tablist">${week.days.map((d) => `<button type="button" role="tab" class="cal-day${d.day === day ? ' on' : ''}${d.day === week.today ? ' today' : ''}" data-cal-day="${d.day}" aria-selected="${d.day === day}" aria-label="${date(d.day, { weekday: 'long', month: 'long', day: 'numeric' })}, ${plural(d.items.length, 'show')}"><small>${date(d.day, { weekday: 'narrow' })}</small><b>${Number(d.day.slice(8))}</b><i${d.items.length ? '' : ' class="none"'}></i></button>`).join('')}</div>
      <h2 class="cal-h">${day === week.today ? 'Today' : date(day, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
      ${times.length ? times.map((g) => `<h3 class="cal-time">${esc(g.t)}</h3><div class="lp-list">${g.items.map((x) => `<div class="lp-row"><div class="lp-row-main"><button type="button" class="lp-row-open" ${x.tmdb ? `data-lp-open="show:${x.tmdb}"` : 'disabled'}>${art(x.poster)}<span class="lp-tx"><b>${esc(x.show)}</b><small>${esc([x.code, x.title].filter(Boolean).join(' · '))}</small>${STATES[x.state] ? `<em class="cal-st ${x.state}">${STATES[x.state]}${x.state === 'downloaded' && x.quality ? ` · ${esc(x.quality)}` : ''}</em>` : ''}</span></button></div></div>`).join('')}</div>`).join('') : '<div class="m-empty">Nothing airs this day.</div>'}`;
  };
  const load = async (start, pick = '') => {
    const mine = ++asked;
    const d = await getJ(`${API}/tvcalendar${start ? `?week=${start}` : ''}`).catch(() => null);
    if (mine !== asked || !body.isConnected) return;
    if (!d || !Array.isArray(d.days)) { body.innerHTML = retryHtml('Luma couldn’t load the TV calendar.'); week = null; body.dataset.week = start || ''; return; }
    week = d;
    day = pick || (d.days.some((x) => x.day === d.today) ? d.today : (d.days.find((x) => x.items.length) || d.days[0]).day);
    paint();
  };
  body.addEventListener('click', (e) => {
    const hit = (a) => e.target.closest(`[data-${a}]`);
    let b;
    if ((b = hit('cal-day'))) { ctx.haptic(6); day = b.dataset.calDay; paint(); return; }
    if ((b = hit('cal-week'))) { ctx.haptic(6); load(shift(week.start, Number(b.dataset.calWeek))); return; }
    if ((b = hit('lp-open'))) { ctx.haptic(6); kit.open('show', '', b.dataset.lpOpen.split(':')[1]); return; }
    if (hit('lp-retry')) load(body.dataset.week);
  });
  todayBtn.addEventListener('click', () => { ctx.haptic(6); load(''); });
  load('');
}

// ---------- Libraries ----------
const PAGE = 60;
const SORTS = [['title', 'A–Z'], ['added', 'Recently added'], ['released', 'Release date'], ['rating', 'Rating']];
const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const chosen = new Map(); // library -> { sort, genre }, for this visit to the app

export async function renderLibraries(stage, ctx, kit) {
  const body = mount(stage, ctx, kit, 'Libraries');
  const load = async () => {
    const d = await getJ(`${API}/libraries`).catch(() => null);
    if (!body.isConnected) return;
    const libs = (d && d.libraries) || [];
    if (!libs.length) { body.innerHTML = retryHtml('Couldn’t list your libraries.'); return; }
    const section = (kind, title, icon) => {
      const l = libs.filter((x) => x.kind === kind);
      return l.length ? `<div class="m-sec-h"><h2>${title}</h2></div><div class="gm-list">${l.map((x) => `<button type="button" class="gm-row" data-lib="${esc(x.name)}">${icon}<span class="gm-row-tx"><b>${esc(x.name)}</b></span>${IC.chev(17)}</button>`).join('')}</div>` : '';
    };
    body.innerHTML = section('movie', 'Movies', IC.movies(20)) + section('show', 'TV Shows', IC.shows(20));
  };
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lib]');
    if (b) { ctx.haptic(6); ctx.go('media', `library/${encodeURIComponent(b.dataset.lib)}`); return; }
    if (e.target.closest('[data-lp-retry]')) load();
  });
  load();
}

export function renderLibrary(stage, ctx, kit, name) {
  const body = mount(stage, ctx, kit, name);
  const st = chosen.get(name) || { sort: 'title', genre: '' };
  chosen.set(name, st);
  let from = 0; // the first title shown
  let to = 0; // the one after the last
  let total = 0;
  let busy = false;
  let asked = 0;
  body.innerHTML = `<div class="m-chips">${SORTS.map(([k, l]) => `<button type="button" class="m-chip" data-lib-sort="${k}">${l}</button>`).join('')}</div>
    <div class="lib-bar"><span data-lib-n></span><button type="button" class="m-chip" data-lib-genre></button></div>
    <button type="button" class="m-act-btn lib-up" data-lib-up hidden>Show earlier titles</button>
    <div class="m-poster-grid" data-lib-grid></div>
    <div data-lib-end></div>
    <nav class="lib-az" data-lib-az aria-label="Jump to letter">${LETTERS.map((l) => `<button type="button" data-l="${l}" aria-label="${l === '#' ? 'Numbers' : l}">${l}</button>`).join('')}</nav>`;
  const $ = (a) => body.querySelector(`[data-lib-${a}]`);
  const grid = $('grid');
  const end = $('end');
  const card = (x) => { kit.seed(x.kind, x); return `<button type="button" class="m-poster" data-luma-card="${x.kind}:${esc(x.rk)}:"><span class="m-poster-art">${kit.img(x.poster, 300) ? `<img src="${esc(kit.img(x.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(x.title)}</b><small>${esc(x.sub || '')}</small></button>`; };
  const chrome = () => {
    body.querySelectorAll('[data-lib-sort]').forEach((b) => b.classList.toggle('on', b.dataset.libSort === st.sort));
    $('genre').textContent = st.genre || 'All genres';
    $('genre').classList.toggle('on', !!st.genre);
    $('n').textContent = total ? plural(total, 'title') : '';
    $('az').hidden = st.sort !== 'title' || total < 100;
    body.classList.toggle('az', !$('az').hidden);
    $('up').hidden = !from;
  };
  const fetchPage = (q) => getJ(`${API}/library?${new URLSearchParams({ name, sort: st.sort, limit: String(PAGE), ...(st.genre ? { genre: st.genre } : {}), ...q })}`).catch(() => null);
  // from the top, or from a letter
  const start = async (letter = '') => {
    const mine = ++asked;
    busy = true;
    if (!letter) { grid.innerHTML = ''; end.innerHTML = '<div class="gm-wait"><div class="lpb-spin lg"></div></div>'; }
    chrome();
    const d = await fetchPage(letter ? { letter } : { offset: '0' });
    if (mine !== asked || !body.isConnected) return;
    busy = false;
    if (!d || !Array.isArray(d.items)) {
      if (letter) ctx.toast('Couldn’t load that letter'); else end.innerHTML = retryHtml('Couldn’t load this library.');
      return;
    }
    from = d.offset; to = d.offset + d.items.length; total = d.total;
    grid.innerHTML = d.items.map(card).join('');
    end.innerHTML = total ? '' : '<div class="m-empty">No titles here.</div>';
    chrome();
    window.scrollTo(0, 0);
    more();
  };
  const more = async () => {
    if (busy || !to || to >= total || end.getBoundingClientRect().top > window.innerHeight + 900) return;
    busy = true;
    const mine = asked;
    const d = await fetchPage({ offset: String(to) });
    if (mine !== asked || !body.isConnected) return;
    busy = false;
    if (!d || !Array.isArray(d.items)) { end.innerHTML = '<div class="gm-foot"><button type="button" class="m-act-btn" data-lib-more>Load More</button></div>'; return; }
    end.innerHTML = '';
    to = d.items.length ? to + d.items.length : total;
    grid.insertAdjacentHTML('beforeend', d.items.map(card).join(''));
    more();
  };
  const earlier = async () => {
    if (busy || !from) return;
    busy = true;
    const mine = asked;
    const at = Math.max(0, from - PAGE);
    const d = await fetchPage({ offset: String(at), limit: String(from - at) });
    if (mine !== asked || !body.isConnected) return;
    busy = false;
    if (!d || !Array.isArray(d.items)) { ctx.toast('Couldn’t load earlier titles'); return; }
    const h = document.documentElement.scrollHeight;
    const y = window.scrollY;
    from = at;
    grid.insertAdjacentHTML('afterbegin', d.items.map(card).join(''));
    chrome();
    window.scrollTo(0, y + document.documentElement.scrollHeight - h); // the titles on screen stay where they were
  };
  const pickGenre = async () => {
    const sheet = ctx.openSheet({ title: 'Genre', stack: true, html: '<div class="m-empty">Loading…</div>' });
    const d = await getJ(`${API}/genres?library=${encodeURIComponent(name)}`).catch(() => null);
    if (!sheet.body.isConnected) return;
    if (!d || !Array.isArray(d.genres)) { sheet.body.innerHTML = '<div class="m-empty">Couldn’t load the genres.</div>'; return; }
    sheet.body.innerHTML = `<div class="gm-chips">${['', ...d.genres].map((g) => `<button type="button" class="m-chip${g === st.genre ? ' on' : ''}" data-g="${esc(g)}">${esc(g || 'All genres')}</button>`).join('')}</div>`;
    sheet.body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-g]');
      if (!b) return;
      ctx.haptic(6);
      ctx.closeSheet();
      st.genre = b.dataset.g;
      start();
    });
  };
  body.addEventListener('click', (e) => {
    const hit = (a) => e.target.closest(`[data-lib-${a}]`);
    let b;
    if ((b = e.target.closest('[data-luma-card]'))) { ctx.haptic(6); const [k, rk] = b.dataset.lumaCard.split(':'); kit.open(k, rk, ''); return; }
    if ((b = hit('sort'))) { ctx.haptic(6); st.sort = b.dataset.libSort; start(); return; }
    if (hit('genre')) { ctx.haptic(6); pickGenre(); return; }
    if (hit('up')) { earlier(); return; }
    if (hit('more')) { more(); return; }
    if (e.target.closest('[data-lp-retry]')) start();
  });
  // a tap or a slide along the letters: the one under the finger when it lifts
  const az = $('az');
  let letter = '';
  const at = (e) => {
    const r = az.getBoundingClientRect();
    letter = LETTERS[Math.max(0, Math.min(LETTERS.length - 1, Math.floor(((e.clientY - r.top) / r.height) * LETTERS.length)))];
    az.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.l === letter));
  };
  az.addEventListener('pointerdown', (e) => { e.preventDefault(); az.setPointerCapture(e.pointerId); at(e); });
  az.addEventListener('pointermove', (e) => { if (letter) { const was = letter; at(e); if (was !== letter) ctx.haptic(3); } });
  const lift = (go) => { const l = letter; letter = ''; az.querySelectorAll('.on').forEach((b) => b.classList.remove('on')); if (go && l) start(l); };
  az.addEventListener('pointerup', () => lift(true));
  az.addEventListener('pointercancel', () => lift(false));
  az.addEventListener('keydown', (e) => { const b = e.target.closest('[data-l]'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); start(b.dataset.l); } });
  kit.prefetch(grid);
  const onScroll = () => { if (body.isConnected) more(); else window.removeEventListener('scroll', onScroll); };
  window.addEventListener('scroll', onScroll, { passive: true });
  start();
}
