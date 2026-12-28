// Mobile Home Screen:
// - Sticky Luma TopBar: Luma logo top-left, Luma search icon + bare profile icon top-right.
// - 4-icon quick bar (Live TV · Sports · Home · Cameras) in the same bar, so it stays on screen while the rails scroll (v2.9.276).
// - Continue Watching rail + Luma HomePills + all remaining Luma Home rails scrolling behind the floating purple 3D orb.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { rememberSeed, openLumaCard, wirePointerPrefetch } from './media.js';
import { postJ } from './get-media.js';
import { wireHold } from './title-tools.js';

let lumaHomeCache = null;
let lumaHomeAt = 0;

function fetchLumaHome(onUpdate) {
  const now = Date.now();
  if (lumaHomeCache && now - lumaHomeAt < 60e3) return;
  if (now - lumaHomeAt < 10e3) return;
  lumaHomeAt = now;
  fetch('/api/luma/luma-home', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j && (Array.isArray(j.continue_watching) || Array.isArray(j.rails))) {
        lumaHomeCache = j;
        onUpdate();
      }
    }).catch(() => {});
}

function quickBarHtml() {
  return `<div class="mh-quick-bar" data-home-quick>
    <button type="button" class="mh-qicon-btn" data-go="media" data-sub="livetv">
      <span class="mh-qicon-ic">${IC.tv(24)}</span>
      <span class="mh-qicon-lbl">Live TV</span>
    </button>
    <button type="button" class="mh-qicon-btn" data-go="media" data-sub="sports">
      <span class="mh-qicon-ic">${IC.trophy(24)}</span>
      <span class="mh-qicon-lbl">Sports</span>
    </button>
    <button type="button" class="mh-qicon-btn" data-go="smarthome" data-sub="rooms">
      <span class="mh-qicon-ic">${IC.home(24)}</span>
      <span class="mh-qicon-lbl">Home</span>
    </button>
    <button type="button" class="mh-qicon-btn" data-go="smarthome" data-sub="cameras">
      <span class="mh-qicon-ic">${IC.cctv(24)}</span>
      <span class="mh-qicon-lbl">Cameras</span>
    </button>
  </div>`;
}

const PILL_ICONS = {
  popcorn: () => IC.popcorn(16),
  libraries: () => IC.more(16),
  activity: () => IC.activity(16),
  'tv-calendar': () => IC.calendar(16),
  rooms: () => IC.tv(16),
};

const DEFAULT_PILLS = [
  { id: 'popcorn', title: 'Popcorn' },
  { id: 'libraries', title: 'Libraries' },
  { id: 'activity', title: 'Activity' },
  { id: 'tv-calendar', title: 'TV Calendar' },
  { id: 'rooms', title: 'Rooms' },
];

function cardAttr(c) {
  return `data-luma-card="${esc(c.kind === 'show' ? 'show' : 'movie')}:${esc(c.rk || '')}:${esc(c.tmdb || '')}"`;
}

function lumaPillsHtml(pills) {
  const list = (Array.isArray(pills) && pills.length ? pills : DEFAULT_PILLS).filter((p) => PILL_ICONS[p.id]);
  if (!list.length) return '';
  return `<div class="lh-pills" data-lh-pills>${list.map((p) => `<button type="button" class="lh-pill" data-lh-pill="${esc(p.id)}">${PILL_ICONS[p.id]()}<span>${esc(p.title)}</span></button>`).join('')}</div>`;
}

function lumaRailsHtml(data) {
  if (!data) {
    return '<div class="lh-loading"><div class="ls-spin"></div></div>';
  }
  const cw = (data.continue_watching || []).filter(Boolean);
  const rails = (data.rails || []).filter((r) => r && Array.isArray(r.items) && r.items.length);
  cw.forEach((c) => rememberSeed(c.kind, c));
  rails.forEach((r) => r.items.forEach((c) => rememberSeed(c.kind, c)));

  const pillsHtml = lumaPillsHtml(data.pills);
  const parts = [];

  if (cw.length) {
    parts.push(`<section class="lh-rail" data-rail="continue">
      <h2 class="lh-rail-title">Continue Watching</h2>
      <div class="lh-scroller">${cw.map((c) => {
        const src = c.art || c.poster || '';
        const pct = c.progress > 0 ? Math.max(3, Math.min(100, Math.round(c.progress * 100))) : 0;
        return `<button type="button" class="lh-card lh-wide" ${cardAttr(c)} aria-label="${esc(c.title)}">
          <span class="lh-wide-img">${src ? `<img src="${esc(src)}" alt="" loading="lazy" draggable="false">` : ''}${pct ? `<span class="lh-bar"><i style="width:${pct}%"></i></span>` : ''}</span>
          <span class="lh-card-title">${esc(c.title)}</span>
          ${c.subtitle ? `<span class="lh-card-sub">${esc(c.subtitle)}</span>` : ''}
        </button>`;
      }).join('')}</div>
    </section>`);
    if (pillsHtml) parts.push(pillsHtml);
  }

  rails.forEach((r, idx) => {
    const isWl = r.id === 'watchlist';
    parts.push(`<section class="lh-rail${isWl ? ' lh-rail-wl' : ''}" data-rail="${esc(r.id)}">
      <h2 class="lh-rail-title">${esc(r.title)}</h2>
      <div class="lh-scroller">${r.items.map((c) => {
        const src = c.poster || c.art || '';
        return `<button type="button" class="lh-card ${isWl ? 'lh-wl' : 'lh-poster'}" ${cardAttr(c)} aria-label="${esc(c.title)}">
          <span class="${isWl ? 'lh-wl-img' : 'lh-poster-img'}">${src ? `<img src="${esc(src)}" alt="" loading="lazy" draggable="false">` : ''}</span>
          ${c.label ? `<span class="lh-card-label">${esc(c.label)}</span>` : ''}
          <span class="lh-card-title${c.label ? ' tight' : ''}">${esc(c.title)}</span>
          ${c.subtitle ? `<span class="lh-card-sub">${esc(c.subtitle)}</span>` : ''}
        </button>`;
      }).join('')}</div>
    </section>`);
    if (!cw.length && idx === 0 && pillsHtml) parts.push(pillsHtml);
  });

  return parts.length ? parts.join('') : `${pillsHtml}<div class="m-empty">No media rails available right now.</div>`;
}

// Holding a card in one of these rails (v2.9.274): a missing movie can be hidden for good, one on the watchlist taken off it.
const HOLD = {
  what_youre_missing: { title: 'Stop showing this movie?', say: 'It won’t be suggested again. To bring it back, open Luma’s settings, Automation, Dismissed movies.', yes: 'Don’t Show Again', done: 'You won’t see it again',
    act: (tmdb) => postJ('/api/luma/dismiss', { tmdb }) },
  watchlist: { title: 'Remove from Watchlist?', say: 'Luma stops looking for it.', yes: 'Remove', done: 'Removed from Watchlist',
    act: (tmdb) => fetch(`/api/luma/watchlist/${tmdb}`, { method: 'DELETE', credentials: 'same-origin' }).then((r) => r.json()) },
};
const HOLD_SEL = Object.keys(HOLD).map((id) => `[data-rail="${id}"] [data-luma-card^="movie:"]`).join(',');
function holdCard(el, ctx) {
  const rail = el.closest('[data-rail]').dataset.rail;
  const h = HOLD[rail];
  const tmdb = Number(el.dataset.lumaCard.split(':')[2]);
  if (!tmdb) return;
  ctx.haptic(12);
  const sheet = ctx.openSheet({ title: h.title, html: `<p class="gm-note l"><b>${esc(el.getAttribute('aria-label'))}</b></p><p class="gm-note l">${h.say}</p>
    <div class="gm-foot"><button type="button" class="m-act-btn" data-no>Cancel</button><button type="button" class="m-act-btn lp-stop" data-yes>${h.yes}</button></div>` });
  sheet.body.querySelector('[data-no]').addEventListener('click', () => ctx.closeSheet());
  const yes = sheet.body.querySelector('[data-yes]');
  yes.addEventListener('click', async () => {
    ctx.haptic(10);
    yes.disabled = true;
    const r = await h.act(tmdb).catch(() => null);
    if (sheet.body.isConnected) ctx.closeSheet();
    if (!r || !r.ok) { ctx.toast((r && r.error) || 'Couldn’t do that. Try again.'); return; }
    ctx.toast(h.done);
    const list = ((lumaHomeCache && lumaHomeCache.rails) || []).find((x) => x.id === rail);
    if (list) list.items = list.items.filter((c) => c.tmdb !== tmdb);
    const card = document.querySelector(`[data-rail="${rail}"] [data-luma-card$=":${tmdb}"]`);
    if (card) { const box = card.closest('[data-rail]'); card.remove(); if (!box.querySelector('[data-luma-card]')) box.remove(); }
  });
}

let railsShown = '';
// back: a page's sheet over Home just closed. Home stayed as it was; its rows are looked at again (at most once a minute).
export function renderHome(stage, ctx, { back = false } = {}) {
  const refresh = () => fetchLumaHome(() => {
    const host = stage.querySelector('[data-m-home] [data-lh-rails]');
    const html = lumaRailsHtml(lumaHomeCache);
    if (!host || html === railsShown) return;
    const at = new Map([...host.querySelectorAll('[data-rail]')].map((r) => [r.dataset.rail, [r, ...r.querySelectorAll('*')].map((x) => x.scrollLeft).find((x) => x > 0) || 0]));
    host.innerHTML = railsShown = html;
    for (const r of host.querySelectorAll('[data-rail]')) if (at.get(r.dataset.rail)) for (const x of [r, ...r.querySelectorAll('*')]) if (x.scrollWidth > x.clientWidth + 8) { x.scrollLeft = at.get(r.dataset.rail); break; }
  });
  // Home has no HA live entities; preserve mounted rails and horizontal scroll positions across HA ticks
  if (stage.querySelector('[data-lh-rails]')) { if (back) refresh(); return; }
  railsShown = lumaRailsHtml(lumaHomeCache);

  stage.innerHTML = `<div class="m-wrap mh-calm" data-m-home>
    <header class="mh-topbar" data-mh-topbar>
      <div class="mh-topbar-in">
        <img src="/img/luma_text.webp" alt="Luma" class="mh-luma-logo" draggable="false">
        <div class="mh-topbar-sp"></div>
        <button type="button" class="mh-search-ico" data-act="search" aria-label="Search">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
        </button>
        <button type="button" class="mh-profile-btn" data-go="more" aria-label="Menu &amp; Settings">
          ${IC.user(24)}
        </button>
      </div>
      <div class="mh-topbar-quick">${quickBarHtml()}</div>
    </header>

    <div class="mh-home-body" data-mh-cards>
      <div class="lh-rails-host" data-lh-rails>
        ${railsShown}
      </div>
    </div>
  </div>`;

  const wrap = stage.querySelector('[data-m-home]');
  const railsHost = wrap.querySelector('[data-lh-rails]');
  wirePointerPrefetch(railsHost);
  wireHold(railsHost, HOLD_SEL, (el) => holdCard(el, ctx));

  wrap.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      ctx.haptic(6);
      if (act.dataset.act === 'search') ctx.openSearch();
      return;
    }
    const lc = e.target.closest('[data-luma-card]');
    if (lc) {
      ctx.haptic(6);
      const [k, rk, tm] = lc.dataset.lumaCard.split(':');
      openLumaCard(k === 'show' ? 'show' : 'movie', rk || '', tm || '', ctx);
      return;
    }
    const pill = e.target.closest('[data-lh-pill]');
    if (pill) {
      ctx.haptic(6);
      const id = pill.dataset.lhPill;
      if (id === 'popcorn') ctx.go('media', 'wheel');
      else if (id === 'libraries') ctx.go('media', 'library');
      else if (id === 'activity') ctx.go('more', 'activity');
      else if (id === 'tv-calendar') ctx.go('more', 'tvcalendar');
      else if (id === 'rooms') ctx.go('more', 'playing');
      return;
    }
    const goBtn = e.target.closest('[data-go]');
    if (goBtn) {
      ctx.haptic(6);
      ctx.go(goBtn.dataset.go, goBtn.dataset.sub || '');
    }
  });

  refresh();
}
