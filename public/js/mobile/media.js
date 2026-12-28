// SmartHome Mobile Media Module:
// Overview, Music (Spotify + multi-room speaker transfer & volume + Now Playing), Movies & TV Shows
// (search, browse, full detail + trailer + "Play on TV" room picker), Live TV (inline HLS Watch on Phone + Watch on TV),
// Sports (Game Day scores, rankings, Watch on Phone / Watch on TV), Movie Wheel, and Luma Watchlist/Activity/Missing.
import { withOverlays, call } from '../store.js';
import { AUDIO_ROOMS, AUDIO_DENON } from '../layout.js';
import { roomPhotoUrl } from '../room-photos.js';
import { logoUrl, rgb, dayLabel, timeOf, liveClock, isLive, isFinal, allGames, sections as sportsSections, chanName, orderChannels } from '../sports-data.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { openLumaDetailSheet, prefetchTitle, fetchDetail, fetchColors, primeColors, forgetTitle } from './luma-sheet.js';
import { getJ, postJ, openSourcesSheet, openQualitySheet, openAddShowSheet, monitorLabel } from './get-media.js';
import { paintReviews, openPersonSheet, personRowHtml, wheelQuery, wheelFiltered, clearWheel, wheelFilterHtml, pickWheelFilter } from './discover.js';
import { openFileInfoSheet, openFixMatchSheet } from './title-tools.js';
import { renderActivity, renderPlaying, renderTvCalendar, renderLibraries, renderLibrary } from './luma-pages.js';

const SUBS = [
  { key: 'overview', label: 'Overview', icon: () => IC.media(15) },
  { key: 'music', label: 'Music', icon: () => IC.music(15) },
  { key: 'movies', label: 'Movies', icon: () => IC.movies(15) },
  { key: 'shows', label: 'TV Shows', icon: () => IC.shows(15) },
  { key: 'library', label: 'Libraries', icon: () => IC.menu(15) },
  { key: 'livetv', label: 'Live TV', icon: () => IC.livetv(15) },
  { key: 'sports', label: 'Sports', icon: () => IC.sports(15) },
  { key: 'wheel', label: 'Wheel', icon: () => IC.wheel(15) },
];

const MUSIC_ROOMS = [
  ...AUDIO_ROOMS.map((r) => ({ id: r.id, name: r.short, entity: r.entity, receiver: !!r.receiver })),
  { id: 'everywhere', name: 'Everywhere', entity: '', receiver: true },
];

const API_LUMA = '/api/luma';
const API_TV = '/api/tv';
const API_GD = '/gd/api';
const HLS_JS = '/js/vendor/hls.min.js?v=1.5.20';

let cleanupFns = [];
let hubData = null;
let musicHome = null;
let musicPlayer = null;
let musicTarget = (() => { try { return localStorage.getItem('sh.music.room') || 'kitchen'; } catch { return 'kitchen'; } })();
let moviesHome = null;
let tvHome = null;
let liveGroup = 'USA Premium';
let liveGroups = [];
let liveHome = null;
let sportsWeek = null;
let sportsRank = null;
let sportsLeague = 'all';
let hlsPromise = null;

// Seed cache for frame-0 hydration + pointerdown prefetch (matches Luma's card-to-sheet handoff)
const cardSeeds = new Map();
export function rememberSeed(kind, item) {
  if (!item) return null;
  const rk = kind === 'show' ? String(item.show || item.rk || '') : String(item.rk || '');
  const tmdb = item.tmdb ? String(item.tmdb) : '';
  const key = rk ? `${kind}:${rk}` : (tmdb ? `t${kind}:${tmdb}` : '');
  if (!key) return null;
  const sub = item.subtitle || item.sub || '';
  const year = item.year || (/^\d{4}$/.test(String(sub).trim()) ? String(sub).trim() : '');
  const seed = {
    kind,
    rk,
    tmdb,
    title: item.title || '',
    year,
    rating: item.rating || '',
    genres: Array.isArray(item.genres) ? item.genres : [],
    backdrop: okPlexImg(item.backdrop || item.art, 1280),
    logo: okPlexImg(item.logo, 500),
    ultrablur: item.ultrablur || null,
  };
  cardSeeds.set(key, seed);
  if (cardSeeds.size > 600) cardSeeds.delete(cardSeeds.keys().next().value);
  if (seed.ultrablur) primeColors(kind === 'show' ? 'tv' : 'movie', rk, tmdb, seed.ultrablur);
  return seed;
}

export function getSeed(kind, rk, tmdb) {
  if (rk && cardSeeds.has(`${kind}:${rk}`)) return cardSeeds.get(`${kind}:${rk}`);
  if (tmdb && cardSeeds.has(`t${kind}:${tmdb}`)) return cardSeeds.get(`t${kind}:${tmdb}`);
  return { kind, rk: rk || '', tmdb: tmdb || '' };
}

export function openLumaCard(kind, rk, tmdb, ctx, opts = {}) {
  if (kind === 'show') return openShowDetail(rk || '', ctx, { tmdb: tmdb || null, ...opts });
  return openMovieDetail(rk || '', ctx, { tmdb: tmdb || null, ...opts });
}

export function wirePointerPrefetch(container) {
  if (!container) return;
  container.addEventListener('pointerdown', (e) => {
    const lc = e.target.closest('[data-luma-card]');
    if (lc) {
      const [k, rk, tm] = lc.dataset.lumaCard.split(':');
      prefetchTitle(getSeed(k === 'show' ? 'show' : 'movie', rk || '', tm || ''));
      return;
    }
    const mv = e.target.closest('[data-open-movie]');
    if (mv) { prefetchTitle(getSeed('movie', mv.dataset.openMovie)); return; }
    const sh = e.target.closest('[data-open-show]');
    if (sh) { prefetchTitle(getSeed('show', sh.dataset.openShow)); return; }
    const sim = e.target.closest('[data-sim-rk]');
    if (sim) { prefetchTitle(getSeed('movie', sim.dataset.simRk)); return; }
    const lp = e.target.closest('[data-lp-open]');
    if (lp) {
      const [k, tid] = lp.dataset.lpOpen.split(':');
      prefetchTitle(getSeed(k === 'show' ? 'show' : 'movie', '', tid));
    }
  }, { passive: true });
}

export function unmountMedia() {
  for (const fn of cleanupFns) { try { fn(); } catch { /* ignore */ } }
  cleanupFns = [];
}

const okPlexImg = (p, w = 342) => {
  if (typeof p !== 'string' || !(p.startsWith('/api/luma/img/plex?') || p.startsWith('/api/luma/img/tmdb?'))) return '';
  if (p.startsWith('/api/luma/img/tmdb?')) return p;
  return /[?&]w=/.test(p) ? p.replace(/([?&]w=)\d+/, `$1${w}`) : `${p}&w=${w}`;
};

// Plex's saved spot for a title, or null: { offset (ms), at ('1:57:37') }.
async function fetchResume(rk) {
  const d = await getJ(`${API_LUMA}/resume/${encodeURIComponent(rk)}`).catch(() => null);
  return d && d.resume && d.offset > 0 ? { offset: d.offset, at: d.at || '' } : null;
}

function loadHls() {
  if (window.Hls) return Promise.resolve();
  return (hlsPromise = hlsPromise || new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = HLS_JS;
    s.onload = ok;
    s.onerror = () => { hlsPromise = null; bad(new Error('hls')); };
    document.head.appendChild(s);
  }));
}

function subNavHtml(sub) {
  return `<div class="m-top">
    <div class="m-top-l"><button type="button" class="m-icon-btn" data-m-home aria-label="Back to Home">${IC.back(20)}</button><h1 class="m-top-title">Media</h1></div>
    <button type="button" class="m-icon-btn" data-m-search aria-label="Search Movies and TV">${IC.search(19)}</button>
  </div>
  <div class="m-chips" role="tablist">${SUBS.map((s) => `<button type="button" class="m-chip${sub === s.key ? ' on' : ''}" data-m-sub="${s.key}" role="tab" aria-selected="${sub === s.key}">${s.icon()}<span>${s.label}</span></button>`).join('')}</div>`;
}

function wireNav(stage, ctx) {
  const root = stage.querySelector('[data-md-root]');
  if (!root) return;
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-m-home]')) { ctx.haptic(6); ctx.go('home'); return; }
    const s = e.target.closest('[data-m-sub]');
    if (s) { ctx.haptic(6); ctx.go('media', s.dataset.mSub); return; }
    if (e.target.closest('[data-m-search]')) { ctx.haptic(6); openLumaSearch(ctx); }
  });
}

// ---------- EXACT LUMA MobilePlaybackSheet ("Select Room" + optional "This Device") ----------
function lumaRoomIconSvg(name, size = 32) {
  const n = String(name || '').toLowerCase();
  if (/bed|master|primary|nursery|guest|kid|mikey/.test(n)) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 012 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg>`;
  }
  if (/basement|theater|cinema|media/.test(n)) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/></svg>`;
  }
  if (/office|desk|study/.test(n)) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>`;
}

const PHONE_ICON_SVG = '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2.5" ry="2.5"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';

// resumeRk: the Plex title being played. When Plex has a saved spot for it, a room tap asks Resume or Play from beginning first;
// postPlay then gets the offset in milliseconds (0 = from the beginning), which is what /api/luma/play takes.
async function openPlayRoomSheet({ title, postPlay, roomsUrl = `${API_LUMA}/rooms`, onThisDevice = null, resumeRk = '', ctx }) {
  let closing = false;
  const resumeP = resumeRk ? fetchResume(resumeRk) : null;
  const sheet = ctx.openSheet({
    title: 'Select Room',
    lumaPlay: true,
    stack: true,
    html: `<div class="lpb-pad">
      <p class="lpb-lbl">Select Room</p>
      <div class="lpb-spin-box"><div class="lpb-spin"></div></div>
    </div>`,
  });

  const portal = sheet.bg;
  const panel = sheet.el;
  requestAnimationFrame(() => portal.classList.add('in'));

  const dismiss = () => {
    if (closing) return;
    closing = true;
    panel.style.transition = 'transform 250ms cubic-bezier(0.4, 0, 0.2, 1)';
    panel.style.transform = 'translate3d(0, 100%, 0)';
    portal.style.transition = 'background 220ms ease';
    portal.style.background = 'rgba(0, 0, 0, 0)';
    setTimeout(() => { if (portal.isConnected) ctx.closeSheet(); }, 250); // closeSheet takes the top sheet: only while this one is still there
  };

  portal.addEventListener('click', (e) => {
    if (e.target === portal) dismiss();
  });

  // Swipe-down to dismiss on sheet / grab handle (matches Luma useSheetDrag)
  let drag = null;
  panel.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = { y0: e.clientY, lastY: e.clientY, lastT: performance.now(), vy: 0, id: e.pointerId };
    try { panel.setPointerCapture(e.pointerId); } catch { /* noop */ }
  });
  panel.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const now = performance.now();
    drag.vy = (e.clientY - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = e.clientY;
    drag.lastT = now;
    const dy = Math.max(0, e.clientY - drag.y0);
    panel.style.transition = 'none';
    panel.style.transform = `translate3d(0, ${dy}px, 0)`;
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    const dy = Math.max(0, d.lastY - d.y0);
    if (dy > 80 || (dy > 30 && d.vy > 0.45)) dismiss();
    else {
      panel.style.transition = 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';
      panel.style.transform = '';
    }
  };
  panel.addEventListener('pointerup', endDrag);
  panel.addEventListener('pointercancel', endDrag);

  let rooms = [];
  const renderRoomList = () => {
    const devRow = onThisDevice
      ? `<button type="button" class="lpb-row" data-pick-device>${PHONE_ICON_SVG}<span>This Device</span></button>`
      : '';
    const roomRows = rooms.map((r) => `<button type="button" class="lpb-row" data-pick-tv="${esc(r.id || r.room || r.name)}" data-pick-name="${esc(r.name)}">${lumaRoomIconSvg(r.name, 32)}<span>${esc(r.name)}</span></button>`).join('');
    sheet.body.innerHTML = `<div class="lpb-pad">
      <p class="lpb-lbl">Select Room</p>
      ${(devRow || roomRows) ? `<div class="lpb-list">${devRow}${roomRows}</div>` : '<p class="lpb-empty">No rooms configured</p>'}
    </div>`;
  };

  sheet.body.addEventListener('click', async (e) => {
    if (onThisDevice && e.target.closest('[data-pick-device]')) {
      ctx.haptic(8);
      dismiss();
      onThisDevice();
      return;
    }
    if (e.target.closest('[data-lpb-retry]')) {
      ctx.haptic(6);
      renderRoomList();
      return;
    }
    const at = e.target.closest('[data-start-at]');
    if (at) {
      ctx.haptic(10);
      startIn(at.dataset.startRoom, at.dataset.startName, Number(at.dataset.startAt));
      return;
    }
    const b = e.target.closest('[data-pick-tv]');
    if (!b) return;
    ctx.haptic(10);
    const roomId = b.dataset.pickTv;
    const roomName = b.dataset.pickName;
    if (resumeP) {
      b.disabled = true;
      const spot = await resumeP;
      if (closing || !b.isConnected) return;
      if (spot) { renderResumeStep(roomId, roomName, spot); return; }
    }
    startIn(roomId, roomName, 0);
  });

  const renderResumeStep = (roomId, roomName, spot) => {
    const row = (offset, icon, label) => `<button type="button" class="lpb-row" data-start-at="${offset}" data-start-room="${esc(roomId)}" data-start-name="${esc(roomName)}">${icon}<span>${label}</span></button>`;
    sheet.body.innerHTML = `<div class="lpb-pad">
      <p class="lpb-lbl">${esc(roomName)}</p>
      <div class="lpb-list">${row(spot.offset, IC.play(26), spot.at ? `Resume from ${esc(spot.at)}` : 'Resume')}${row(0, IC.back(26), 'Play from beginning')}</div>
    </div>`;
  };

  const startIn = async (roomId, roomName, offset) => {
    sheet.body.innerHTML = `<div class="lpb-status">
      <div class="lpb-spin lg"></div>
      <p class="lpb-st-t">Starting playback...</p>
      <p class="lpb-st-s">${esc(roomName)}</p>
    </div>`;
    const res = await postPlay(roomId, roomName, offset);
    if (!sheet.body.isConnected) return;
    if (res && res.ok) {
      sheet.body.innerHTML = `<div class="lpb-status">
        <div class="lpb-ok"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div>
        <p class="lpb-st-t ok">Playing in ${esc(roomName)}</p>
      </div>`;
      setTimeout(() => { dismiss(); ctx.refreshNowPlaying(); }, 850);
    } else {
      sheet.body.innerHTML = `<div class="lpb-status">
        <div class="lpb-err"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></div>
        <p class="lpb-st-t err">Couldn’t start playback</p>
        <button type="button" class="lpb-retry" data-lpb-retry>Try Again</button>
      </div>`;
    }
  };

  const d = await getJ(roomsUrl);
  if (!sheet.body.isConnected) return;
  rooms = (d && Array.isArray(d.rooms) ? d.rooms : (Array.isArray(d) ? d : []));
  renderRoomList();
}

// ---------- INLINE HLS VIDEO PLAYER SHEET (Watch Live TV / Sports on Phone!) ----------
async function openPhoneStream({ title, streamUrl, ctx }) {
  let hls = null;
  const sheet = ctx.openSheet({
    title,
    full: true,
    html: `<div style="display:flex;flex-direction:column;height:100%;justify-content:center;gap:14px">
      <div class="m-video-box"><video data-hls-vid controls autoplay playsinline></video></div>
      <div style="text-align:center;font-size:13px;color:var(--app-muted)" data-hls-st>Starting live stream…</div>
    </div>`,
    onClose: () => {
      if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
      const v = sheet.body.querySelector('video');
      if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } }
    },
  });
  const video = sheet.body.querySelector('[data-hls-vid]');
  const st = sheet.body.querySelector('[data-hls-st]');
  try {
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamUrl;
      await video.play().catch(() => {});
      if (st.isConnected) st.textContent = 'Live';
    } else {
      await loadHls();
      if (!sheet.body.isConnected) return;
      if (window.Hls && window.Hls.isSupported()) {
        hls = new window.Hls({ lowLatencyMode: true, maxBufferLength: 10 });
        hls.loadSource(streamUrl);
        hls.attachMedia(video);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {});
          if (st.isConnected) st.textContent = 'Live';
        });
        hls.on(window.Hls.Events.ERROR, (_, d) => {
          if (d && d.fatal && st.isConnected) st.textContent = 'Stream error — try again or watch on TV';
        });
      } else {
        st.textContent = 'HLS playback is not supported in this browser';
      }
    }
  } catch {
    if (st.isConnected) st.textContent = 'Could not load video stream';
  }
}

// The search is this person's name (or the start of its words): they come before the titles.
const nameHit = (q, who) => !!who.length && q.length > 3 && q.toLowerCase().split(/\s+/).every((w) => who[0].name.toLowerCase().split(/\s+/).some((x) => x.startsWith(w)));

// ---------- SHARED LUMA SEARCH CONTROLLER (Plex library + TMDb, pointerdown prefetch + DetailSheet) ----------
export function wireLumaSearch({ input, clearBtn = null, pills, out, ctx, stack = false, onStateChange = null }) {
  let timer = 0;
  let abortCtrl = null;
  let query = String(input.value || '');
  let filter = 'all';
  let allResults = [];
  let folk = [];
  let loading = false;
  let failed = false;

  const syncClear = () => { if (clearBtn) clearBtn.hidden = !query.length; };

  const renderResults = () => {
    const q = query.trim();
    syncClear();
    if (onStateChange) onStateChange({ query: q, hasQuery: q.length > 0 });
    if (q.length < 2) {
      out.innerHTML = q.length > 0
        ? '<div class="ls-hint">Keep typing to search…</div>'
        : '<div class="ls-hint">Search your Plex library &amp; TMDb for movies, TV shows and people.</div>';
      return;
    }
    if (loading) {
      out.innerHTML = '<div class="ls-spin-wrap"><div class="ls-spin"></div></div>';
      return;
    }
    const list = allResults.filter((it) => {
      const isTv = it.kind === 'show' || it.kind === 'tshow';
      if (filter === 'movies') return !isTv;
      if (filter === 'tv') return isTv;
      return true;
    });
    const who = filter === 'people' ? folk : filter === 'all' ? folk.slice(0, 2) : [];
    if (filter === 'people') list.length = 0;
    if (!list.length && !who.length) {
      out.innerHTML = `<div class="ls-hint">${failed ? 'Search is temporarily unavailable.' : 'No results found'}</div>`;
      return;
    }
    list.forEach((it) => {
      const isTv = it.kind === 'show' || it.kind === 'tshow';
      const isTmdb = it.kind === 'tmovie' || it.kind === 'tshow';
      rememberSeed(isTv ? 'show' : 'movie', isTmdb ? { ...it, rk: '', tmdb: it.rk } : it);
    });
    out.innerHTML = `<div class="ls-count">${list.length + who.length} ${list.length + who.length === 1 ? 'Result' : 'Results'}</div>
      <div class="ls-list">${filter === 'all' && !nameHit(q, who) ? '' : who.map(personRowHtml).join('')}${list.map((it) => {
        const isTv = it.kind === 'show' || it.kind === 'tshow';
        const isTmdb = it.kind === 'tmovie' || it.kind === 'tshow';
        const poster = okPlexImg(it.poster, 300);
        const typeLabel = isTv ? 'TV Show' : 'Movie';
        const sub = [it.sub || it.year || '', typeLabel].filter(Boolean).join(' · ');
        const attr = isTmdb
          ? `data-ls-open="${isTv ? 'tshow' : 'tmovie'}:${esc(it.rk)}"`
          : `data-ls-open="${isTv ? 'show' : 'movie'}:${esc(it.rk)}"`;
        return `<button type="button" class="ls-row" ${attr}>
          <span class="ls-thumb">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy">` : (isTv ? IC.shows(20) : IC.movies(20))}</span>
          <span class="ls-row-tx">
            <b>${esc(it.title)}</b>
            <small>${esc(sub)}</small>
          </span>
          ${it.owned ? '<span class="ls-owned">In Library</span>' : ''}
        </button>`;
      }).join('')}${filter === 'all' && !nameHit(q, who) ? who.map(personRowHtml).join('') : ''}</div>`;
  };

  const runSearch = async (q) => {
    if (q.length < 2) { allResults = []; folk = []; loading = false; failed = false; renderResults(); return; }
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();
    loading = true;
    failed = false;
    folk = [];
    renderResults();
    try {
      const peopleP = getJ(`${API_LUMA}/people?q=${encodeURIComponent(q)}`).catch(() => null);
      const r = await fetch(`${API_LUMA}/search?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', cache: 'no-store', signal: abortCtrl.signal });
      if (r.status === 401) { location.replace('/pin.html?next=/mobile'); return; }
      const d = r.ok ? await r.json() : null;
      if (abortCtrl.signal.aborted) return;
      allResults = (d && Array.isArray(d.results)) ? d.results : [];
      failed = !r.ok;
      const mine = abortCtrl;
      peopleP.then((p) => { if (mine === abortCtrl && !mine.signal.aborted && query.trim() === q) { folk = (p && p.people) || []; if (!loading) renderResults(); } });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      allResults = []; folk = [];
      failed = true;
    } finally {
      if (!abortCtrl.signal.aborted) { loading = false; renderResults(); }
    }
  };

  pills.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ls-f]');
    if (!b) return;
    ctx.haptic(5);
    filter = b.dataset.lsF;
    pills.querySelectorAll('[data-ls-f]').forEach((x) => x.classList.toggle('on', x.dataset.lsF === filter));
    renderResults();
  });

  input.addEventListener('input', () => {
    query = input.value;
    clearTimeout(timer);
    if (query.trim().length < 2) { allResults = []; folk = []; loading = false; renderResults(); return; }
    loading = true;
    renderResults();
    timer = setTimeout(() => runSearch(query.trim()), 260);
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      ctx.haptic(5);
      clearTimeout(timer);
      if (abortCtrl) abortCtrl.abort();
      query = '';
      input.value = '';
      allResults = []; folk = [];
      loading = false;
      failed = false;
      renderResults();
      input.focus();
    });
  }

  out.addEventListener('touchstart', () => input.blur(), { passive: true });
  out.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('[data-ls-open]');
    if (!row) return;
    const [k, id] = row.dataset.lsOpen.split(':');
    if (k === 'movie' || k === 'show') prefetchTitle(getSeed(k, id));
    else prefetchTitle(getSeed(k === 'tshow' ? 'show' : 'movie', '', id));
  }, { passive: true });

  out.addEventListener('click', (e) => {
    const who = e.target.closest('[data-person]');
    if (who) { ctx.haptic(6); input.blur(); openPerson({ id: who.dataset.person }, who.dataset.personName, ctx); return; }
    const row = e.target.closest('[data-ls-open]');
    if (!row) return;
    ctx.haptic(6);
    input.blur();
    const [k, id] = row.dataset.lsOpen.split(':');
    if (k === 'movie') openMovieDetail(id, ctx, { stack });
    else if (k === 'show') openShowDetail(id, ctx, { stack });
    else if (k === 'tmovie') openMovieDetail('', ctx, { tmdb: id, stack });
    else if (k === 'tshow') openShowDetail('', ctx, { tmdb: id, stack });
  });

  renderResults();
  if (query.trim().length >= 2) runSearch(query.trim());

  return {
    reset() {
      clearTimeout(timer);
      if (abortCtrl) abortCtrl.abort();
      query = '';
      input.value = '';
      filter = 'all';
      allResults = []; folk = [];
      loading = false;
      failed = false;
      pills.querySelectorAll('[data-ls-f]').forEach((x) => x.classList.toggle('on', x.dataset.lsF === 'all'));
      renderResults();
    },
    destroy() {
      clearTimeout(timer);
      if (abortCtrl) abortCtrl.abort();
    },
  };
}

// ---------- LUMA FULL-SCREEN SEARCH SHELF (Used from Media tab icon) ----------
export function openLumaSearch(ctx, initialQuery = '') {
  let ctrl = null;
  const sheet = ctx.openSheet({
    title: 'Search',
    search: true,
    html: `<div class="ls-head">
      <div class="ls-head-row">
        <button type="button" class="ls-close" data-ls-close aria-label="Close search">${IC.close(21)}</button>
        <span class="ls-title">Search</span>
      </div>
      <div class="ls-input-wrap">
        <input type="search" class="ls-input" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search for titles, people, and more…" value="${esc(String(initialQuery || ''))}" data-ls-in>
      </div>
      <div class="ls-pills" data-ls-pills>
        <button type="button" class="ls-pill on" data-ls-f="all">All</button>
        <button type="button" class="ls-pill" data-ls-f="movies">Movies</button>
        <button type="button" class="ls-pill" data-ls-f="tv">TV</button>
        <button type="button" class="ls-pill" data-ls-f="people">People</button>
      </div>
    </div>
    <div class="ls-results" data-ls-out></div>`,
    onClose: () => { if (ctrl) ctrl.destroy(); },
  });

  const shelf = sheet.el;
  const inp = shelf.querySelector('[data-ls-in]');
  const out = shelf.querySelector('[data-ls-out]');
  const pills = shelf.querySelector('[data-ls-pills]');
  shelf.querySelector('[data-ls-close]').addEventListener('click', () => { ctx.haptic(6); ctx.closeSheet(); });
  out.addEventListener('scroll', () => inp.blur(), { passive: true });
  ctrl = wireLumaSearch({ input: inp, pills, out, ctx, stack: true });
  setTimeout(() => { try { inp.focus({ preventScroll: true }); } catch { inp.focus(); } }, 100);
}

// ---------- 1. MEDIA OVERVIEW ----------
async function paintOverview(stage, ctx) {
  let loaded = !!hubData;
  const CATS = [
    { key: 'music', label: 'Music', sub: 'Spotify & Speakers', img: '/img/media/music.jpg' },
    { key: 'movies', label: 'Movies', sub: 'Plex Library', img: '/img/media/movies.jpg' },
    { key: 'shows', label: 'TV Shows', sub: 'Series & Episodes', img: '/img/media/shows.jpg' },
    { key: 'livetv', label: 'Live TV', sub: 'Watch here or TV', img: '/img/media/livetv.jpg' },
    { key: 'sports', label: 'Sports', sub: 'Scores & Live', img: '/img/media/sports.jpg' },
    { key: 'wheel', label: 'Movie Wheel', sub: 'Spin tonight’s pick', img: '/img/more/christmas.jpg' },
  ];
  const draw = (d) => {
    const cw = (d && d.continue) || [];
    const movies = (d && ((d.released && d.released.length) ? d.released : d.movies)) || [];
    const shows = (d && d.shows) || [];
    cw.forEach((it) => rememberSeed(it.kind === 'episode' ? 'show' : 'movie', it));
    movies.forEach((m) => rememberSeed('movie', m));
    shows.forEach((s) => rememberSeed('show', s));
    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('overview')}
      <div class="sh-rooms" style="margin-bottom:14px">
        ${CATS.map((c) => `<button type="button" class="sh-room" style="height:106px" data-m-sub="${c.key}">
          <span class="sh-room-bg" style="background-image:url('${esc(c.img)}')"></span>
          <div class="sh-room-foot"><span class="sh-room-name">${esc(c.label)}</span><span class="sh-room-meta">${esc(c.sub)}</span></div>
        </button>`).join('')}
      </div>
      ${cw.length ? `<div class="m-sec-h"><h2>Continue Watching</h2></div>
        <div class="m-rail">${cw.slice(0, 10).map((it) => {
          const art = okPlexImg(it.art, 480) || okPlexImg(it.still, 480) || okPlexImg(it.poster, 342);
          const pct = it.progress > 0.01 ? Math.max(4, Math.round(it.progress * 100)) : 0;
          const attr = it.kind === 'episode' ? `data-open-show="${esc(it.show)}"` : `data-open-movie="${esc(it.rk)}"`;
          return `<button type="button" class="m-wide" ${attr}><span class="m-wide-art">${art ? `<img src="${esc(art)}" alt="" loading="lazy">` : ''}${pct ? `<span class="m-wide-prog"><i style="width:${pct}%"></i></span>` : ''}</span><b>${esc(it.title)}</b><small>${esc(it.sub || '')}</small></button>`;
        }).join('')}</div>` : ''}
      ${movies.length ? `<div class="m-sec-h"><h2>New Movies</h2><button type="button" data-m-sub="movies">See all${IC.chev(15)}</button></div>
        <div class="m-rail">${movies.slice(0, 12).map((m) => `<button type="button" class="m-poster" data-open-movie="${esc(m.rk)}"><span class="m-poster-art">${okPlexImg(m.poster) ? `<img src="${esc(okPlexImg(m.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(m.title)}</b><small>${esc(m.sub || m.year || '')}</small></button>`).join('')}</div>` : ''}
      ${shows.length ? `<div class="m-sec-h"><h2>New on TV</h2><button type="button" data-m-sub="shows">See all${IC.chev(15)}</button></div>
        <div class="m-rail">${shows.slice(0, 12).map((s) => `<button type="button" class="m-poster" data-open-show="${esc(s.rk)}"><span class="m-poster-art">${okPlexImg(s.poster) ? `<img src="${esc(okPlexImg(s.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(s.title)}</b><small>${esc(s.sub || '')}</small></button>`).join('')}</div>` : ''}
      ${!loaded ? '<div class="m-empty" style="padding:14px">Loading Continue Watching &amp; New Releases…</div>' : ''}
    </div>`;
    wireNav(stage, ctx);
    const mdRoot = stage.querySelector('[data-md-root]');
    wirePointerPrefetch(mdRoot);
    mdRoot.addEventListener('click', (e) => {
      const mv = e.target.closest('[data-open-movie]');
      if (mv) { ctx.haptic(6); openMovieDetail(mv.dataset.openMovie, ctx); return; }
      const sh = e.target.closest('[data-open-show]');
      if (sh) { ctx.haptic(6); openShowDetail(sh.dataset.openShow, ctx); }
    });
  };
  draw(hubData);
  const fresh = await getJ(`${API_LUMA}/hub`);
  loaded = true;
  if (fresh) hubData = fresh;
  if (ctx.route.tab === 'media' && (!ctx.route.sub || ctx.route.sub === 'overview')) draw(hubData);
}

// ---------- 2. MUSIC (Spotify + Multi-room Speakers + Now Playing Sheet) ----------
function openSpeakerSheet(ctx, onPicked) {
  const ents = withOverlays();
  const volOf = (r) => {
    const id = r.id === 'family_room' && ents[AUDIO_DENON] ? AUDIO_DENON : r.entity;
    const v = id && ents[id];
    const lvl = Number(v && v.attrs && v.attrs.volume_level);
    if (!Number.isFinite(lvl)) return 40;
    return Math.round((id === AUDIO_DENON ? Math.min(1, lvl / 0.8) : lvl) * 100);
  };
  const sheet = ctx.openSheet({
    title: 'Speakers & Volume',
    html: `<div class="m-list">${MUSIC_ROOMS.map((r) => {
      const sel = r.id === musicTarget;
      const pct = volOf(r);
      return `<div class="m-ctrl${sel ? ' on' : ''}">
        <div class="m-ctrl-top">
          <button type="button" class="m-ctrl-info" data-pick-sp="${esc(r.id)}" style="text-align:left">
            <span class="m-ctrl-ico">${IC.speaker(19)}</span>
            <div class="m-ctrl-tx"><b>${esc(r.name)}</b><small>${sel ? 'Active target' : 'Tap to transfer music here'}</small></div>
          </button>
          ${sel ? `<span style="color:var(--m-warm)">${IC.check(20)}</span>` : ''}
        </div>
        <div class="m-slider-wrap">
          <input type="range" class="m-range cool" min="0" max="100" value="${pct}" data-sp-vol="${esc(r.id)}" aria-label="${esc(r.name)} volume">
          <span class="m-range-val" data-rval>${pct}%</span>
        </div>
      </div>`;
    }).join('')}</div>`,
  });
  sheet.body.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-pick-sp]');
    if (!p) return;
    ctx.haptic(8);
    musicTarget = p.dataset.pickSp;
    try { localStorage.setItem('sh.music.room', musicTarget); } catch { /* ignore */ }
    await postJ('/api/music/move', { room: musicTarget });
    ctx.toast(`Speaker: ${(MUSIC_ROOMS.find((x) => x.id === musicTarget) || {}).name || musicTarget}`);
    ctx.closeSheet();
    if (onPicked) onPicked();
    ctx.refreshNowPlaying();
  });
  sheet.body.addEventListener('input', (e) => {
    if (e.target.matches('[data-sp-vol]')) {
      const rv = e.target.closest('.m-slider-wrap')?.querySelector('[data-rval]');
      if (rv) rv.textContent = `${e.target.value}%`;
    }
  });
  sheet.body.addEventListener('change', async (e) => {
    const sl = e.target.closest('[data-sp-vol]');
    if (!sl) return;
    await postJ('/api/music/volume', { room: sl.dataset.spVol, level: Number(sl.value) / 100 });
  });
}

async function openMusicNowSheet(ctx) {
  const sheet = ctx.openSheet({ title: 'Now Playing', full: true, html: '<div class="m-empty">Loading player…</div>' });
  const draw = async (fresh = false) => {
    const p = await getJ(`/api/music/player${fresh ? '?fresh=1' : ''}`);
    if (!sheet.body.isConnected) return;
    musicPlayer = p;
    const item = p && p.item;
    if (!item || !item.title) {
      sheet.body.innerHTML = '<div class="m-empty">Nothing is playing right now. Pick a song or playlist to start.</div>';
      return;
    }
    const rmName = (MUSIC_ROOMS.find((r) => r.id === (p.room || musicTarget)) || {}).name || 'Speaker';
    const pct = item.durationMs ? Math.round((Number(p.progressMs || 0) / item.durationMs) * 100) : 0;
    sheet.body.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;gap:16px;padding:8px 6px 20px">
      <div style="width:min(280px,76vw);aspect-ratio:1;border-radius:22px;overflow:hidden;box-shadow:0 16px 40px rgba(0,0,0,0.55);background:rgba(255,255,255,0.08)">
        ${item.art ? `<img src="${esc(item.art)}" alt="" style="width:100%;height:100%;object-fit:cover">` : ''}
      </div>
      <div style="text-align:center;width:100%">
        <b style="display:block;font-size:21px;line-height:1.2">${esc(item.title)}</b>
        <small style="display:block;font-size:14.5px;color:var(--app-muted);margin-top:4px">${esc(item.artist || '')}</small>
      </div>
      <div style="width:100%"><div class="p3-prog-bar"><i style="width:${Math.min(100, Math.max(0, pct))}%"></i></div></div>
      <div style="display:flex;align-items:center;justify-content:center;gap:18px;margin:4px 0">
        <button type="button" class="m-icon-btn" data-mc="shuffle" style="${p.shuffle ? 'border-color:var(--m-accent);color:var(--m-accent)' : ''}" aria-label="Shuffle">${IC.shuffle(18)}</button>
        <button type="button" class="rmt-round" data-mc="previous" aria-label="Previous">${IC.prev(22)}</button>
        <button type="button" class="rmt-round" style="width:64px;height:64px;background:var(--m-accent);color:#061424" data-mc="play_pause" aria-label="${p.playing ? 'Pause' : 'Play'}">${p.playing ? IC.pause(26) : IC.play(26)}</button>
        <button type="button" class="rmt-round" data-mc="next" aria-label="Next">${IC.next(22)}</button>
        <button type="button" class="m-icon-btn" data-mc="repeat" style="${p.repeat && p.repeat !== 'off' ? 'border-color:var(--m-accent);color:var(--m-accent)' : ''}" aria-label="Repeat">${IC.repeat(18)}</button>
      </div>
      <button type="button" class="md-cta sec" style="width:100%" data-mc-speakers>${IC.speaker(18)}Playing on: ${esc(rmName)}</button>
    </div>`;
  };
  await draw(true);
  sheet.body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-mc-speakers]')) { openSpeakerSheet(ctx, () => openMusicNowSheet(ctx)); return; }
    const b = e.target.closest('[data-mc]');
    if (!b) return;
    ctx.haptic(8);
    await postJ('/api/music/control', { action: b.dataset.mc });
    setTimeout(() => { draw(true); ctx.refreshNowPlaying(); }, 450);
  });
}

async function openMusicDetail(uri, title, art, ctx) {
  const sheet = ctx.openSheet({ title: title || 'Playlist', full: true, html: '<div class="m-empty">Loading tracks…</div>' });
  const d = await getJ(`/api/music/detail?uri=${encodeURIComponent(uri)}`);
  if (!sheet.body.isConnected) return;
  const tracks = (d && d.tracks) || [];
  sheet.body.innerHTML = `<div style="display:flex;gap:14px;align-items:center;margin-bottom:14px">
    <div style="width:84px;height:84px;border-radius:14px;overflow:hidden;flex:none;background:rgba(255,255,255,0.08)">${art ? `<img src="${esc(art)}" alt="" style="width:100%;height:100%;object-fit:cover">` : ''}</div>
    <div style="flex:1;min-width:0">
      <b style="display:block;font-size:18px">${esc((d && d.title) || title)}</b>
      <small style="color:var(--app-muted)">${esc((d && d.sub) || `${tracks.length} tracks`)}</small>
      <div style="margin-top:9px;display:flex;gap:8px">
        <button type="button" class="m-act-btn pri" data-play-ctx="${esc(uri)}">${IC.play(15)}Play</button>
        <button type="button" class="m-act-btn" data-play-ctx="${esc(uri)}" data-shuf="1">${IC.shuffle(15)}Shuffle</button>
      </div>
    </div>
  </div>
  <div class="m-list">${tracks.slice(0, 50).map((t) => `<button type="button" class="mu-row" data-play-track="${esc(t.uri)}" data-ctx="${esc(uri)}">
    <div class="mu-row-tx"><b>${esc(t.title)}</b><small>${esc(t.artist || '')}</small></div>
    <span style="opacity:.7">${IC.play(16)}</span>
  </button>`).join('')}</div>`;
  sheet.body.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-play-ctx]');
    if (p) {
      ctx.haptic(8);
      await postJ('/api/music/play', { uri: p.dataset.playCtx, room: musicTarget, shuffle: p.dataset.shuf === '1' });
      ctx.toast(`Playing on ${(MUSIC_ROOMS.find((r) => r.id === musicTarget) || {}).name || 'Speaker'}`);
      ctx.refreshNowPlaying();
      return;
    }
    const tr = e.target.closest('[data-play-track]');
    if (tr) {
      ctx.haptic(8);
      await postJ('/api/music/play', { uri: tr.dataset.playTrack, contextUri: tr.dataset.ctx, room: musicTarget });
      ctx.toast('Starting track…');
      ctx.refreshNowPlaying();
    }
  });
}

async function paintMusic(stage, ctx, params = {}) {
  const draw = (d) => {
    const rmName = (MUSIC_ROOMS.find((r) => r.id === musicTarget) || {}).name || 'Speaker';
    const recent = (d && d.recent) || [];
    const playlists = (d && d.playlists) || [];
    const albums = (d && d.albums) || [];
    const card = (it) => `<button type="button" class="mu-card" data-mu-uri="${esc(it.uri)}" data-mu-kind="${esc(it.kind || '')}" data-mu-title="${esc(it.title)}" data-mu-art="${esc(it.art || '')}">
      <span class="mu-art${it.kind === 'artist' ? ' round' : ''}">${it.art ? `<img src="${esc(it.art)}" alt="" loading="lazy">` : ''}</span>
      <b>${esc(it.title)}</b><small>${esc(it.sub || it.artist || '')}</small>
    </button>`;
    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('music')}
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <button type="button" class="m-act-btn on" style="flex:1;justify-content:space-between;height:42px" data-mu-speakers>
          <span style="display:inline-flex;align-items:center;gap:7px">${IC.speaker(17)}Speaker: <b>${esc(rmName)}</b></span>${IC.chev(16)}
        </button>
        <button type="button" class="m-act-btn" style="height:42px" data-mu-now>${IC.music(17)}Player</button>
      </div>
      <div class="m-searchbar">${IC.search(18)}<input type="search" placeholder="Search songs, artists, playlists…" data-mu-q></div>
      <div data-mu-search-out hidden></div>
      <div data-mu-home>
        ${recent.length ? `<div class="m-sec-h"><h2>Jump Back In</h2></div><div class="m-rail">${recent.slice(0, 12).map(card).join('')}</div>` : ''}
        ${playlists.length ? `<div class="m-sec-h"><h2>Your Playlists</h2></div><div class="m-rail">${playlists.slice(0, 15).map(card).join('')}</div>` : ''}
        ${albums.length ? `<div class="m-sec-h"><h2>Saved Albums</h2></div><div class="m-rail">${albums.slice(0, 15).map(card).join('')}</div>` : ''}
        ${!d ? '<div class="m-empty">Loading Spotify library…</div>' : (!recent.length && !playlists.length && !albums.length ? '<div class="m-empty">Connect Spotify in Settings to browse your library.</div>' : '')}
      </div>
    </div>`;
    wireNav(stage, ctx);
    const root = stage.querySelector('[data-md-root]');
    const qIn = root.querySelector('[data-mu-q]');
    const sOut = root.querySelector('[data-mu-search-out]');
    const hBox = root.querySelector('[data-mu-home]');
    let st = 0;
    qIn.addEventListener('input', () => {
      clearTimeout(st);
      const q = qIn.value.trim();
      if (!q) { sOut.hidden = true; hBox.hidden = false; return; }
      sOut.hidden = false; hBox.hidden = true;
      sOut.innerHTML = '<div class="m-empty">Searching Spotify…</div>';
      st = setTimeout(async () => {
        const res = await getJ(`/api/music/search?q=${encodeURIComponent(q)}`);
        if (!sOut.isConnected) return;
        const tracks = (res && res.tracks) || [];
        const pls = [...((res && res.albums) || []), ...((res && res.playlists) || [])];
        if (!tracks.length && !pls.length) { sOut.innerHTML = '<div class="m-empty">No results.</div>'; return; }
        sOut.innerHTML = `
          ${tracks.length ? `<div class="m-sec-h"><h2>Songs</h2></div><div class="m-list">${tracks.slice(0, 10).map((t) => `<button type="button" class="mu-row" data-mu-uri="${esc(t.uri)}" data-mu-kind="track" data-mu-title="${esc(t.title)}">
            <span class="mu-row-art">${t.art ? `<img src="${esc(t.art)}" alt="">` : IC.music(18)}</span>
            <span class="mu-row-tx"><b>${esc(t.title)}</b><small>${esc(t.artist || '')}</small></span>${IC.play(16)}</button>`).join('')}</div>` : ''}
          ${pls.length ? `<div class="m-sec-h"><h2>Albums &amp; Playlists</h2></div><div class="m-rail">${pls.slice(0, 10).map(card).join('')}</div>` : ''}`;
      }, 280);
    });
    root.addEventListener('click', async (e) => {
      if (e.target.closest('[data-mu-speakers]')) { openSpeakerSheet(ctx, () => draw(musicHome)); return; }
      if (e.target.closest('[data-mu-now]')) { openMusicNowSheet(ctx); return; }
      const item = e.target.closest('[data-mu-uri]');
      if (!item) return;
      ctx.haptic(8);
      const { muUri: uri, muKind: kind, muTitle: title, muArt: art } = item.dataset;
      if (kind === 'track' || kind === 'episode') {
        await postJ('/api/music/play', { uri, room: musicTarget });
        ctx.toast(`Playing ${title}`);
        ctx.refreshNowPlaying();
      } else {
        openMusicDetail(uri, title, art, ctx);
      }
    });
  };
  draw(musicHome);
  if (params && params.openNow) openMusicNowSheet(ctx);
  const fresh = await getJ('/api/music/home');
  if (fresh && fresh.ok && ctx.route.tab === 'media' && ctx.route.sub === 'music') {
    musicHome = fresh;
    draw(musicHome);
  }
}

// ---------- 3. LUMA-MATCHED MOVIES & TV SHOWS DETAIL MODALS ----------
function lumaRatingsHtml(r) {
  if (!r || typeof r !== 'object') return '';
  const items = [];
  if (r.imdb && r.imdb.score != null) {
    items.push(`<span class="ld-rate"><img src="/img/ratings/imdb.png" alt="IMDb">${esc(Number(r.imdb.score).toFixed(1))}</span>`);
  }
  if (r.rtc && r.rtc.score != null) {
    const icImg = r.rtc.fresh === false ? '/img/ratings/rt-rotten.png' : '/img/ratings/rt-fresh.png';
    items.push(`<span class="ld-rate"><img src="${icImg}" alt="Rotten Tomatoes">${Math.round(Number(r.rtc.score))}%</span>`);
  }
  if (r.rta && r.rta.score != null) {
    const icImg = r.rta.upright === false ? '/img/ratings/popcorn-down.png' : '/img/ratings/popcorn-up.png';
    items.push(`<span class="ld-rate"><img src="${icImg}" alt="Audience">${Math.round(Number(r.rta.score))}%</span>`);
  }
  return items.length ? `<div class="ld-ratings">${items.join('')}</div>` : '';
}

function lumaCastHtml(cast) {
  const list = (Array.isArray(cast) ? cast : []).filter((p) => p && p.name && p.job !== 'Director' && p.job !== 'Creator');
  if (!list.length) return '';
  const initials = (n) => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `<section class="ld-sec"><h2>Cast &amp; Crew</h2><div class="ld-cast-rail">${list.slice(0, 16).map((p) => {
    const img = p.thumb || p.photo || '';
    const ini = esc(initials(p.name));
    return `<button type="button" class="ld-person" data-cast="${esc(p.name)}"><span class="ld-avatar" data-ini="${ini}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ini}</span><b>${esc(p.name)}</b><small>${esc(p.role || p.character || p.job || '')}</small></button>`;
  }).join('')}</div></section>`;
}

// Reviews, and a tap on a cast member (v2.9.273). paint() again after the stack is redrawn.
function wireTitleExtras(slot, item, ctx) {
  slot.addEventListener('click', (e) => {
    const c = e.target.closest('[data-cast]');
    if (!c) return;
    ctx.haptic(6);
    openPerson({ name: c.dataset.cast, kind: item.kind, tmdb: item.tmdb }, c.dataset.cast, ctx);
  });
}
function openPerson(who, name, ctx) {
  openPersonSheet({ who, name, ctx, open: (kind, rk, tmdb) => openLumaCard(kind, rk, tmdb, ctx, { stack: true }) });
}

// above: the sheets over the title's own when Fix Match opens (File Info, for a movie). They close with it and the title opens afresh.
function fixMatch({ kind, rk, title, year, ctx, above }) {
  openFixMatchSheet({ rk, title, year, ctx, onDone: (still) => {
    forgetTitle(rk);
    cardSeeds.delete(`${kind}:${rk}`);
    if (!still) return; // closed while Plex was working
    for (let i = 0; i < above + 2; i++) ctx.closeSheet();
    openLumaCard(kind, rk, '', ctx, { stack: true });
  } });
}

function wireCastFallbacks(container) {
  container.querySelectorAll('.ld-avatar img').forEach((im) => {
    im.addEventListener('error', () => {
      const av = im.parentElement;
      if (av) av.textContent = av.dataset.ini || '';
    }, { once: true });
  });
}

function wirePlotExpand(container) {
  const btn = container.querySelector('[data-ld-more]');
  const plot = container.querySelector('[data-ld-plot]');
  if (!btn || !plot) return;
  btn.addEventListener('click', () => {
    const exp = !plot.classList.contains('clamp');
    plot.classList.toggle('clamp', exp);
    btn.textContent = exp ? 'More' : 'Less';
  });
}

// A title in the library plays its Plex trailer through the server (plexTrailer: a Plex key); any other has a YouTube id (trailer).
function openTrailerSheet(t, ctx) {
  const sheet = ctx.openSheet({
    title: `${t.title} — Trailer`,
    stack: true,
    html: `<div class="m-video-box">${t.plexTrailer
      ? `<video src="${API_LUMA}/trailer/${encodeURIComponent(t.plexTrailer)}" controls autoplay playsinline></video>`
      : `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(t.trailer)}?autoplay=1&playsinline=1" allow="autoplay; fullscreen" allowfullscreen></iframe>`}</div>`,
    onClose: () => {
      const v = sheet.body.querySelector('video');
      if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } }
    },
  });
}

async function openMovieDetail(rk, ctx, { tmdb = null, seed = null, stack = false } = {}) {
  const s0 = seed || getSeed('movie', rk, tmdb);
  const modal = openLumaDetailSheet({ title: s0.title || 'Movie', seed: s0, ctx, stack });

  // Kick off colors, detail, resume, and watchlist in parallel (all cached / deduped with pointerdown prefetch)
  const colorP = s0.ultrablur ? Promise.resolve(s0.ultrablur) : fetchColors('movie', rk, tmdb);
  colorP.then((c) => { if (c && !modal.isClosed()) modal.setColors(c); });

  const [m, res, wl] = await Promise.all([
    fetchDetail('movie', rk, tmdb),
    rk ? fetchResume(rk) : Promise.resolve(null),
    getJ(`${API_LUMA}/watchlist`).catch(() => null),
  ]);
  if (modal.isClosed()) return;
  if (!m) {
    modal.revealStack('<div class="m-empty">Couldn’t load movie details.</div>');
    return;
  }

  if (m.ultrablur) modal.setColors(m.ultrablur);
  const bd = okPlexImg(m.backdrop || m.art, 1280);
  if (bd) modal.setHero(bd);
  const logo = okPlexImg(m.logo, 500);
  modal.setLogo({ logoUrl: logo, titleText: m.title, settledLogo: true });

  const rtMin = m.runtime ? (m.runtime >= 60 ? `${Math.floor(m.runtime / 60)}h ${m.runtime % 60}m` : `${m.runtime}m`) : '';
  const metaParts = [m.year, rtMin, ...((m.genres || []).slice(0, 2))];
  modal.setMeta(metaParts, m.rating);

  const owned = m.inLibrary !== false && !!m.rk;
  let inWatchlist = !!(m.tmdb && wl && Array.isArray(wl.ids) && wl.ids.includes(Number(m.tmdb)));
  const hasTrailer = !!(m.plexTrailer || m.trailer);
  const directors = (m.cast || []).filter((c) => c && c.job === 'Director').map((c) => c.name);
  const libs = (m.libraries || []).map((l) => (typeof l === 'string' ? { name: l, rk: m.rk } : { name: l.name, rk: l.rk || m.rk })).filter((l) => l.name);

  const buildStackHtml = () => {
    const primaryCta = owned
      ? `<button type="button" class="ld-watch-pill" data-mv-play>${IC.play(16)}${res ? 'Resume' : 'Watch'}</button>`
      : inWatchlist
        ? `<button type="button" class="ld-watch-pill wl-in" data-mv-wl>${IC.check(16)}In Watchlist</button>`
        : `<button type="button" class="ld-watch-pill" data-mv-wl>${IC.plus(16)}Add to Watchlist</button>`;

    const acts = [];
    if (hasTrailer) acts.push(`<button type="button" class="ld-act" data-mv-trailer><span class="ld-act-circ">${IC.trailer(19)}</span><span>Trailer</span></button>`);
    if (m.tmdb && owned) acts.push(`<button type="button" class="ld-act" data-mv-upgrade><span class="ld-act-circ">${IC.up(19)}</span><span>Upgrade</span></button>`);
    if (m.tmdb && owned && inWatchlist) acts.push(`<button type="button" class="ld-act green" data-mv-wl><span class="ld-act-circ">${IC.bookmark(19)}</span><span>In List</span></button>`);
    if (m.tmdb) acts.push(`<button type="button" class="ld-act" data-mv-sources><span class="ld-act-circ">${IC.activity(19)}</span><span>Sources</span></button>`);
    if (owned && m.rk) acts.push(`<button type="button" class="ld-act" data-mv-similar><span class="ld-act-circ">${IC.sparkle(19)}</span><span>Similar</span></button>`);

    return `${lumaRatingsHtml(m.ratings)}
      ${primaryCta}
      ${acts.length ? `<div class="ld-actions${acts.length > 4 ? ' many' : ''}">${acts.join('')}</div>` : ''}
      ${(m.summary || directors.length) ? `<div class="ld-overview">
        ${m.summary ? `<p class="ld-plot clamp" data-ld-plot>${esc(m.summary)}</p>${m.summary.length > 150 ? '<button type="button" class="ld-more-btn" data-ld-more>More</button>' : ''}` : ''}
        ${directors.length ? `<p class="ld-credit">Directed by <b>${esc(directors.join(', '))}</b></p>` : ''}
      </div>` : ''}
      ${lumaCastHtml(m.cast)}
      <div data-rev-slot></div>
      ${(owned && libs.length) ? `<section class="ld-sec"><h2>Available In</h2><div class="m-list">${libs.map((l, i) => `<button type="button" class="ld-lib-row" data-mv-file="${i}">${IC.movies(18)}<span>${esc(l.name)}</span><small>File Info</small>${IC.chev(16)}</button>`).join('')}</div></section>` : ''}`;
  };

  const item = { kind: 'movie', title: m.title, year: m.year, tmdb: m.tmdb, ctx };
  const repaintStack = () => {
    if (modal.isClosed()) return;
    modal.stackSlot.innerHTML = buildStackHtml();
    wirePlotExpand(modal.stackSlot);
    wireCastFallbacks(modal.stackSlot);
    paintReviews(modal.stackSlot, item);
  };

  const pickQuality = () => openQualitySheet({ movie: m, owned, ctx, onDone: () => { inWatchlist = true; repaintStack(); } });

  modal.revealStack(buildStackHtml(), (slot) => {
    wirePlotExpand(slot);
    wireCastFallbacks(slot);
    wireTitleExtras(slot, item, ctx);
    paintReviews(slot, item);
    slot.addEventListener('click', async (e) => {
      if (e.target.closest('[data-mv-play]')) {
        ctx.haptic(8);
        openPlayRoomSheet({
          title: m.title,
          ctx,
          resumeRk: String(m.rk || rk),
          postPlay: (roomId, _name, offset) => postJ(`${API_LUMA}/play`, { rk: String(m.rk || rk), room: roomId, offset }),
        });
        return;
      }
      const tr = e.target.closest('[data-mv-trailer]');
      if (tr) {
        ctx.haptic(6);
        openTrailerSheet(m, ctx);
        return;
      }
      if (e.target.closest('[data-mv-wl]') && m.tmdb) {
        ctx.haptic(8);
        if (inWatchlist) {
          const r = await fetch(`${API_LUMA}/watchlist/${encodeURIComponent(m.tmdb)}`, { method: 'DELETE', credentials: 'same-origin' });
          if (r.ok) { inWatchlist = false; repaintStack(); ctx.toast('Removed from Watchlist'); } else ctx.toast('Couldn’t remove from Watchlist');
        } else {
          pickQuality();
        }
        return;
      }
      if (e.target.closest('[data-mv-upgrade]')) { ctx.haptic(6); pickQuality(); return; }
      if (e.target.closest('[data-mv-sources]')) {
        ctx.haptic(6);
        openSourcesSheet({ tmdb: m.tmdb, title: m.title, year: m.year, type: 'movie', ctx });
        return;
      }
      const file = e.target.closest('[data-mv-file]');
      if (file) {
        ctx.haptic(6);
        const l = libs[Number(file.dataset.mvFile)];
        openFileInfoSheet({ rk: l.rk, library: l.name, title: m.title, ctx, onFix: () => fixMatch({ kind: 'movie', rk: l.rk, title: m.title, year: m.year, ctx, above: 1 }) });
        return;
      }
      if (e.target.closest('[data-mv-similar]') && m.rk) {
        ctx.haptic(6);
        const simSheet = ctx.openSheet({ title: `Similar to ${m.title}`, stack: true, html: '<div class="m-empty">Loading similar movies…</div>' });
        const d = await getJ(`${API_LUMA}/movie/${encodeURIComponent(m.rk)}/similar`);
        if (!simSheet.body.isConnected) return;
        const items = (d && d.items) || [];
        items.forEach((x) => rememberSeed('movie', x));
        if (!items.length) { simSheet.body.innerHTML = '<div class="m-empty">No similar movies in your library.</div>'; return; }
        simSheet.body.innerHTML = `<div class="m-poster-grid">${items.slice(0, 18).map((x) => `<button type="button" class="m-poster" data-sim-rk="${esc(x.rk)}"><span class="m-poster-art">${okPlexImg(x.poster) ? `<img src="${esc(okPlexImg(x.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(x.title)}</b><small>${esc(x.year || '')}</small></button>`).join('')}</div>`;
        wirePointerPrefetch(simSheet.body);
        simSheet.body.addEventListener('click', (ev) => {
          const p = ev.target.closest('[data-sim-rk]');
          if (p) openMovieDetail(p.dataset.simRk, ctx);
        });
      }
    });
  });
}

async function openShowDetail(rk, ctx, { tmdb = null, seed = null, stack = false } = {}) {
  const s0 = seed || getSeed('show', rk, tmdb);
  const modal = openLumaDetailSheet({ title: s0.title || 'TV Show', seed: s0, ctx, stack });

  const colorP = s0.ultrablur ? Promise.resolve(s0.ultrablur) : fetchColors('tv', rk, tmdb);
  colorP.then((c) => { if (c && !modal.isClosed()) modal.setColors(c); });

  const sh = await fetchDetail('show', rk, tmdb);
  if (modal.isClosed()) return;
  if (!sh) {
    modal.revealStack('<div class="m-empty">Couldn’t load show details.</div>');
    return;
  }

  if (sh.ultrablur) modal.setColors(sh.ultrablur);
  const bd = okPlexImg(sh.backdrop || sh.art, 1280);
  if (bd) modal.setHero(bd);
  const logo = okPlexImg(sh.logo, 500);
  modal.setLogo({ logoUrl: logo, titleText: sh.title, settledLogo: true });

  const owned = sh.inLibrary !== false && !!sh.rk;
  const seasons = (sh.seasons || []).filter((x) => x.n > 0);
  let curSeason = seasons[0] ? seasons[0].n : 1;
  const hasTrailer = !!(sh.plexTrailer || sh.trailer);
  const creators = (sh.cast || []).filter((c) => c && c.job === 'Creator').map((c) => c.name);
  const seasonsLabel = sh.seasonsCount ? `${sh.seasonsCount} Season${sh.seasonsCount === 1 ? '' : 's'}` : '';
  const metaParts = [sh.year, seasonsLabel, sh.network, ...((sh.genres || []).slice(0, 1))];
  modal.setMeta(metaParts, sh.rating);

  const openSeasonsSheet = () => {
    const sSheet = ctx.openSheet({
      title: `${sh.title} — Seasons`,
      stack: true,
      html: `<div class="m-list">${seasons.map((s) => `<button type="button" class="ld-ep-row" data-pick-sn="${s.n}">
        <span class="ld-ep-still" style="width:52px;height:74px">${okPlexImg(s.poster, 300) ? `<img src="${esc(okPlexImg(s.poster, 300))}" alt="">` : IC.shows(20)}</span>
        <span class="ld-ep-tx"><b>${esc(s.title || `Season ${s.n}`)}</b><small>${s.count ? `${s.count} episodes` : 'Browse episodes'}</small></span>
        ${IC.chev(18)}
      </button>`).join('')}</div>`,
    });
    sSheet.body.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-pick-sn]');
      if (!b) return;
      curSeason = Number(b.dataset.pickSn);
      ctx.closeSheet();
      modal.stackSlot.querySelectorAll('[data-sn]').forEach((x) => x.classList.toggle('on', Number(x.dataset.sn) === curSeason));
      paintEpisodes(curSeason);
      const epsEl = modal.stackSlot.querySelector('[data-eps-sec]');
      if (epsEl) epsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const paintEpisodes = async (n) => {
    const box = modal.stackSlot.querySelector('[data-eps]');
    if (!box || !sh.rk) return;
    box.innerHTML = '<div class="m-empty" style="padding:14px">Loading episodes…</div>';
    const d = await getJ(`${API_LUMA}/show/${encodeURIComponent(sh.rk)}/season/${n}?fast=1`);
    if (!box.isConnected) return;
    const eps = (d && d.episodes) || [];
    box.innerHTML = eps.length ? `<div class="m-list">${eps.map((ep) => `<button type="button" class="ld-ep-row" data-ep-play="${esc(ep.rk)}" data-ep-title="${esc(`${sh.title} · S${n}E${ep.n} ${ep.title}`)}">
      <span class="ld-ep-still">${okPlexImg(ep.still, 480) ? `<img src="${esc(okPlexImg(ep.still, 480))}" alt="" loading="lazy">` : IC.shows(18)}</span>
      <span class="ld-ep-tx"><b>${ep.n}. ${esc(ep.title)}</b><small>${esc(ep.overview || '')}</small></span>
      ${IC.play(15)}
    </button>`).join('')}</div>` : '<div class="m-empty">No episodes found.</div>';
  };

  // A show that isn't in the library: is it in Luma's TV already, or offer to add it.
  const addPill = (s) => (s && s.inLuma
    ? `<div class="ld-watch-pill wl-in" data-sh-added>${IC.check(16)}In Watchlist</div>${s.monitored && monitorLabel(s) ? `<p class="gm-note">${esc(monitorLabel(s))}</p>` : ''}`
    : `<button type="button" class="ld-watch-pill" data-sh-add>${IC.plus(16)}Add to Watchlist</button>`);
  const paintAdd = async () => {
    const s = await getJ(`${API_LUMA}/tvstatus/${encodeURIComponent(sh.tmdb)}`).catch(() => null);
    const box = modal.stackSlot.querySelector('[data-sh-add-slot]');
    if (box && s) box.innerHTML = addPill(s);
  };

  const acts = [];
  if (seasons.length) acts.push(`<button type="button" class="ld-act" data-sh-seasons><span class="ld-act-circ">${IC.menu(19)}</span><span>Seasons</span></button>`);
  if (owned) acts.push(`<button type="button" class="ld-act" data-sh-shuffle><span class="ld-act-circ">${IC.shuffle(19)}</span><span>Shuffle</span></button>`);
  if (sh.tmdb) acts.push(`<button type="button" class="ld-act" data-sh-sources><span class="ld-act-circ">${IC.activity(19)}</span><span>Sources</span></button>`);
  if (hasTrailer) acts.push(`<button type="button" class="ld-act" data-sh-trailer><span class="ld-act-circ">${IC.trailer(19)}</span><span>Trailer</span></button>`);
  if (owned) acts.push(`<button type="button" class="ld-act" data-sh-fix><span class="ld-act-circ">${IC.search(19)}</span><span>Fix Match</span></button>`);

  const stackHtml = `${lumaRatingsHtml(sh.ratings)}
    ${owned ? `<button type="button" class="ld-watch-pill" data-sh-watch>${IC.play(16)}Watch</button>` : sh.tmdb ? `<div data-sh-add-slot>${addPill(null)}</div>` : ''}
    ${acts.length ? `<div class="ld-actions${acts.length > 4 ? ' many' : ''}">${acts.join('')}</div>` : ''}
    ${(sh.summary || creators.length) ? `<div class="ld-overview">
      ${sh.summary ? `<p class="ld-plot clamp" data-ld-plot>${esc(sh.summary)}</p>${sh.summary.length > 150 ? '<button type="button" class="ld-more-btn" data-ld-more>More</button>' : ''}` : ''}
      ${creators.length ? `<p class="ld-credit">Created by <b>${esc(creators.join(', '))}</b></p>` : ''}
    </div>` : ''}
    ${seasons.length ? `<section class="ld-sec" data-eps-sec>
      <h2>Episodes</h2>
      <div class="m-chips" style="margin:0 -18px 10px;padding:2px 18px 8px">${seasons.map((s) => `<button type="button" class="m-chip${s.n === curSeason ? ' on' : ''}" data-sn="${s.n}">Season ${s.n}</button>`).join('')}</div>
      <div data-eps></div>
    </section>` : ''}
    ${lumaCastHtml(sh.cast)}
    <div data-rev-slot></div>`;

  modal.revealStack(stackHtml, (slot) => {
    wirePlotExpand(slot);
    wireCastFallbacks(slot);
    const item = { kind: 'show', title: sh.title, year: sh.year, tmdb: sh.tmdb, ctx };
    wireTitleExtras(slot, item, ctx);
    paintReviews(slot, item);
    if (seasons.length) paintEpisodes(curSeason);
    if (!owned && sh.tmdb) paintAdd();
    slot.addEventListener('click', (e) => {
      const sn = e.target.closest('[data-sn]');
      if (sn) {
        curSeason = Number(sn.dataset.sn);
        slot.querySelectorAll('[data-sn]').forEach((b) => b.classList.toggle('on', Number(b.dataset.sn) === curSeason));
        paintEpisodes(curSeason);
        return;
      }
      if (e.target.closest('[data-sh-seasons]')) { ctx.haptic(6); openSeasonsSheet(); return; }
      if (e.target.closest('[data-sh-watch]')) {
        ctx.haptic(8);
        openPlayRoomSheet({ title: sh.title, ctx, resumeRk: String(sh.rk || rk), postPlay: (roomId, _name, offset) => postJ(`${API_LUMA}/play`, { rk: String(sh.rk || rk), room: roomId, offset }) });
        return;
      }
      if (e.target.closest('[data-sh-shuffle]')) {
        ctx.haptic(8);
        openPlayRoomSheet({ title: `Shuffle ${sh.title}`, ctx, postPlay: (roomId) => postJ(`${API_LUMA}/shuffle`, { rk: String(sh.rk || rk), room: roomId }) });
        return;
      }
      if (e.target.closest('[data-sh-sources]')) {
        ctx.haptic(6);
        openSourcesSheet({ tmdb: sh.tmdb, title: sh.title, type: 'tv', season: owned ? curSeason : null, ownedSeasons: owned ? new Set(seasons.map((x) => x.n)) : null, ctx });
        return;
      }
      if (e.target.closest('[data-sh-fix]')) { ctx.haptic(6); fixMatch({ kind: 'show', rk: String(sh.rk || rk), title: sh.title, year: sh.year, ctx, above: 0 }); return; }
      if (e.target.closest('[data-sh-add]')) { ctx.haptic(6); openAddShowSheet({ show: sh, ctx, onDone: paintAdd }); return; }
      const tr = e.target.closest('[data-sh-trailer]');
      if (tr) {
        ctx.haptic(6);
        openTrailerSheet(sh, ctx);
        return;
      }
      const ep = e.target.closest('[data-ep-play]');
      if (ep) {
        ctx.haptic(8);
        openPlayRoomSheet({ title: ep.dataset.epTitle, ctx, resumeRk: ep.dataset.epPlay, postPlay: (roomId, _name, offset) => postJ(`${API_LUMA}/play`, { rk: String(ep.dataset.epPlay), room: roomId, offset }) });
      }
    });
  });
}

async function paintMovies(stage, ctx) {
  const draw = (d) => {
    const rel = (d && d.released) || [];
    const add = (d && d.added) || (d && d.movies) || [];
    const cw = (d && d.continue) || [];
    cw.forEach((m) => rememberSeed('movie', m));
    rel.forEach((m) => rememberSeed('movie', m));
    add.forEach((m) => rememberSeed('movie', m));
    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('movies')}
      ${cw.length ? `<div class="m-sec-h"><h2>Continue Watching</h2></div><div class="m-rail">${cw.slice(0, 10).map((m) => `<button type="button" class="m-wide" data-open-movie="${esc(m.rk)}"><span class="m-wide-art">${okPlexImg(m.art || m.poster, 480) ? `<img src="${esc(okPlexImg(m.art || m.poster, 480))}" alt="" loading="lazy">` : ''}</span><b>${esc(m.title)}</b><small>${esc(m.sub || m.year || '')}</small></button>`).join('')}</div>` : ''}
      ${rel.length ? `<div class="m-sec-h"><h2>New Releases</h2></div><div class="m-poster-grid">${rel.slice(0, 12).map((m) => `<button type="button" class="m-poster" data-open-movie="${esc(m.rk)}"><span class="m-poster-art">${okPlexImg(m.poster) ? `<img src="${esc(okPlexImg(m.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(m.title)}</b><small>${esc(m.sub || m.year || '')}</small></button>`).join('')}</div>` : ''}
      ${add.length ? `<div class="m-sec-h"><h2>Recently Added</h2></div><div class="m-poster-grid">${add.slice(0, 18).map((m) => `<button type="button" class="m-poster" data-open-movie="${esc(m.rk)}"><span class="m-poster-art">${okPlexImg(m.poster) ? `<img src="${esc(okPlexImg(m.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(m.title)}</b><small>${esc(m.sub || m.year || '')}</small></button>`).join('')}</div>` : ''}
      ${!d ? '<div class="m-empty">Loading Movies…</div>' : ''}
    </div>`;
    wireNav(stage, ctx);
    const mdRoot = stage.querySelector('[data-md-root]');
    wirePointerPrefetch(mdRoot);
    mdRoot.addEventListener('click', (e) => {
      const mv = e.target.closest('[data-open-movie]');
      if (mv) { ctx.haptic(6); openMovieDetail(mv.dataset.openMovie, ctx); }
    });
  };
  draw(moviesHome);
  const fresh = await getJ(`${API_LUMA}/movies/home`);
  if (fresh && ctx.route.tab === 'media' && ctx.route.sub === 'movies') { moviesHome = fresh; draw(moviesHome); }
}

async function paintShows(stage, ctx) {
  const draw = (d) => {
    const cw = (d && d.continue) || [];
    const rec = (d && d.recent) || [];
    cw.forEach((it) => rememberSeed('show', it));
    rec.forEach((s) => rememberSeed('show', s));
    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('shows')}
      ${cw.length ? `<div class="m-sec-h"><h2>Continue Watching</h2></div><div class="m-rail">${cw.slice(0, 10).map((it) => `<button type="button" class="m-wide" data-open-show="${esc(it.show || it.rk)}"><span class="m-wide-art">${okPlexImg(it.still || it.art, 480) ? `<img src="${esc(okPlexImg(it.still || it.art, 480))}" alt="" loading="lazy">` : ''}</span><b>${esc(it.title)}</b><small>${esc(it.sub || '')}</small></button>`).join('')}</div>` : ''}
      ${rec.length ? `<div class="m-sec-h"><h2>Recently Added</h2></div><div class="m-poster-grid">${rec.slice(0, 18).map((s) => `<button type="button" class="m-poster" data-open-show="${esc(s.rk)}"><span class="m-poster-art">${okPlexImg(s.poster) ? `<img src="${esc(okPlexImg(s.poster, 300))}" alt="" loading="lazy">` : ''}</span><b>${esc(s.title)}</b><small>${esc(s.sub || s.year || '')}</small></button>`).join('')}</div>` : ''}
      ${!d ? '<div class="m-empty">Loading TV Shows…</div>' : ''}
    </div>`;
    wireNav(stage, ctx);
    const mdRoot = stage.querySelector('[data-md-root]');
    wirePointerPrefetch(mdRoot);
    mdRoot.addEventListener('click', (e) => {
      const sh = e.target.closest('[data-open-show]');
      if (sh) { ctx.haptic(6); openShowDetail(sh.dataset.openShow, ctx); }
    });
  };
  draw(tvHome);
  const fresh = await getJ(`${API_LUMA}/tv/home`);
  if (fresh && ctx.route.tab === 'media' && ctx.route.sub === 'shows') { tvHome = fresh; draw(tvHome); }
}

// ---------- 4. LIVE TV (Exact TV Guide Mobile App in a Luma-themed slide-away sheet) ----------
function measureSafeInset(side) {
  const probe = document.createElement('div');
  probe.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-${side}:env(safe-area-inset-${side}, 0px);`;
  document.body.appendChild(probe);
  const px = Math.round(parseFloat(getComputedStyle(probe)[`padding${side[0].toUpperCase()}${side.slice(1)}`]) || 0);
  probe.remove();
  return px;
}

export function openLiveTvSheet(ctx) {
  const sb = measureSafeInset('bottom');
  const src = `/tvg/?sb=${sb}`;
  let closing = false;
  let onMsg = null;

  const sheet = ctx.openSheet({
    title: 'Live TV',
    tvg: true,
    html: `<iframe class="m-tvg-frame" src="${src}" title="Live TV" allow="autoplay; fullscreen; picture-in-picture; airplay" allowfullscreen></iframe>`,
    onClose: () => {
      if (onMsg) { window.removeEventListener('message', onMsg); onMsg = null; }
    },
  });

  const portal = sheet.bg;
  const card = sheet.el;

  // Luma DetailSheet spring slide-up entrance (matching movie modal)
  requestAnimationFrame(() => portal.classList.add('in'));

  const dismiss = () => {
    if (closing) return;
    closing = true;
    card.style.transition = 'transform 360ms cubic-bezier(0.4, 0, 0.2, 1)';
    card.style.transform = 'translate3d(0, 100%, 0)';
    portal.style.transition = 'background 300ms ease';
    portal.style.background = 'rgba(8, 5, 20, 0)';
    setTimeout(() => ctx.closeSheet(), 360);
  };

  const snapBack = () => {
    card.style.transition = 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1)';
    card.style.transform = 'translate3d(0, 0, 0)';
    portal.style.transition = 'background 260ms ease';
    portal.style.background = '';
  };

  const applyDragMove = (dy) => {
    if (closing) return;
    const clamped = Math.max(0, dy);
    card.style.transition = 'none';
    card.style.transform = `translate3d(0, ${clamped}px, 0)`;
    const alpha = Math.max(0, 0.52 - (clamped / 520) * 0.52);
    portal.style.transition = 'none';
    portal.style.background = `rgba(8, 5, 20, ${alpha.toFixed(3)})`;
  };

  const applyDragEnd = (dy, vy) => {
    if (closing) return;
    if (dy > 110 || (dy > 42 && vy > 0.45)) dismiss();
    else snapBack();
  };

  // Tapping the dimmed backdrop strip above the rounded sheet also dismisses cleanly
  portal.addEventListener('click', (e) => {
    if (e.target === portal) dismiss();
  });

  // Receive pull-down gestures & Watch room-selector prompts forwarded from inside /tvg/
  const iframe = card.querySelector('.m-tvg-frame');
  onMsg = (e) => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.type === 'sh-tvg-close') { dismiss(); return; }
    if (e.data.type === 'sh-tvg-drag') {
      if (e.data.phase === 'move') applyDragMove(Number(e.data.dy) || 0);
      else if (e.data.phase === 'end') applyDragEnd(Number(e.data.dy) || 0, Number(e.data.vy) || 0);
      return;
    }
    if (e.data.type === 'sh-tvg-watch-prompt' && e.data.channelId) {
      const cid = String(e.data.channelId);
      const showTitle = String(e.data.title || 'Live TV');
      ctx.haptic(8);
      openPlayRoomSheet({
        title: showTitle,
        roomsUrl: `${API_TV}/rooms`,
        ctx,
        onThisDevice: () => {
          try {
            if (iframe && iframe.contentWindow) {
              iframe.contentWindow.postMessage({ type: 'sh-tvg-play-local', channelId: cid }, location.origin);
            }
          } catch { /* ignore */ }
        },
        postPlay: (roomId) => postJ(`${API_TV}/rooms/${encodeURIComponent(roomId)}/watch`, { channelId: cid }),
      });
    }
  };
  window.addEventListener('message', onMsg);
  return sheet;
}

function paintLiveTv(stage, ctx) {
  openLiveTvSheet(ctx);
}

// ---------- 5. SPORTS (Game Day Mobile) ----------
async function paintSports(stage, ctx) {
  const draw = () => {
    const games = sportsWeek ? allGames(sportsWeek) : [];
    const filt = sportsLeague === 'all' ? games : games.filter((g) => g.league === sportsLeague);
    const secs = sportsSections(filt, []);
    const renderCard = (g) => {
      const live = isLive(g);
      const fin = isFinal(g);
      const showScore = live || fin;
      const aLogo = logoUrl(g.away && g.away.logo);
      const hLogo = logoUrl(g.home && g.home.logo);
      const stTxt = live ? `<span class="sp-live-tag"><i></i>LIVE · ${esc(liveClock(g))}</span>` : fin ? 'Final' : `${dayLabel(g.date)} · ${timeOf(g.date)}`;
      return `<button type="button" class="sp-card" style="--a:${rgb(g.away && g.away.color)};--h:${rgb(g.home && g.home.color)}" data-sp-game="${esc(g.league)}:${esc(g.id)}" data-sp-title="${esc(`${g.away.abbr || g.away.name} @ ${g.home.abbr || g.home.name}`)}">
        <div class="sp-top"><span>${stTxt}</span><span>${esc(((g.broadcasts || [])[0] || {}).name || g.league.toUpperCase())}</span></div>
        <div class="sp-team"><span class="sp-team-l">${aLogo ? `<img src="${esc(aLogo)}" alt="">` : ''}<b>${esc(g.away.name || g.away.abbr)}</b><small>${esc(g.away.record || '')}</small></span>${showScore ? `<span class="sp-score">${esc(g.away.score ?? 0)}</span>` : ''}</div>
        <div class="sp-team"><span class="sp-team-l">${hLogo ? `<img src="${esc(hLogo)}" alt="">` : ''}<b>${esc(g.home.name || g.home.abbr)}</b><small>${esc(g.home.record || '')}</small></span>${showScore ? `<span class="sp-score">${esc(g.home.score ?? 0)}</span>` : ''}</div>
      </button>`;
    };
    const allSecs = [
      { title: 'Live Now', items: secs.live || [] },
      { title: 'Hot Games', items: secs.hot || [] },
      { title: 'This Week', items: secs.rest || [] },
    ].filter((s) => s.items.length);

    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('sports')}
      <div class="m-chips" style="padding-top:0">
        ${[['all', 'All'], ['nfl', 'NFL'], ['cfb', 'College FB'], ['mbb', 'College BB']].map(([k, l]) => `<button type="button" class="m-chip${sportsLeague === k ? ' on' : ''}" data-sp-lg="${k}">${l}</button>`).join('')}
      </div>
      ${allSecs.length ? allSecs.map((s) => `<div class="m-sec-h"><h2>${s.title}</h2></div><div class="m-list">${s.items.slice(0, 15).map(renderCard).join('')}</div>`).join('') : `<div class="m-empty">${sportsWeek ? 'No games scheduled right now.' : 'Loading Game Day…'}</div>`}
    </div>`;
    wireNav(stage, ctx);
    stage.querySelector('[data-md-root]').addEventListener('click', async (e) => {
      const lg = e.target.closest('[data-sp-lg]');
      if (lg) { sportsLeague = lg.dataset.spLg; draw(); return; }
      const gm = e.target.closest('[data-sp-game]');
      if (gm) {
        ctx.haptic(8);
        const [league, id] = gm.dataset.spGame.split(':');
        const sheet = ctx.openSheet({ title: gm.dataset.spTitle, html: '<div class="m-empty">Finding broadcast channels…</div>' });
        const d = await getJ(`${API_GD}/channels/${encodeURIComponent(league)}/${encodeURIComponent(id)}`);
        if (!sheet.body.isConnected) return;
        const chans = orderChannels((d && d.channels) || []);
        if (!chans.length) { sheet.body.innerHTML = '<div class="m-empty">No live stream channels found for this game yet.</div>'; return; }
        sheet.body.innerHTML = `<div class="m-list">${chans.slice(0, 10).map((c) => `<div class="m-ctrl"><div class="m-ctrl-top">
          <div class="m-ctrl-tx"><b>${esc(chanName(c))}</b><small>${esc(c.group || 'Broadcast')}</small></div>
          <div class="m-act-row">
            <button type="button" class="m-act-btn pri" data-gd-phone="${esc(c.id)}" data-gd-name="${esc(chanName(c))}">${IC.play(15)}Phone</button>
            <button type="button" class="m-act-btn" data-gd-tv="${esc(c.id)}" data-gd-ch="${esc(c.num || c.channelNumber || '')}" data-gd-name="${esc(chanName(c))}">${IC.tv(15)}TV</button>
          </div>
        </div></div>`).join('')}</div>`;
        sheet.body.addEventListener('click', (ev) => {
          const ph = ev.target.closest('[data-gd-phone]');
          if (ph) { openPhoneStream({ title: ph.dataset.gdName, streamUrl: `${API_GD}/stream/${encodeURIComponent(ph.dataset.gdPhone)}.m3u8`, ctx }); return; }
          const tv = ev.target.closest('[data-gd-tv]');
          if (tv) { openPlayRoomSheet({ title: tv.dataset.gdName, roomsUrl: `${API_GD}/rooms`, ctx, postPlay: (roomId) => postJ(`${API_GD}/rooms/${encodeURIComponent(roomId)}/watch`, { channelId: tv.dataset.gdTv, channelNumber: tv.dataset.gdCh }) }); }
        });
      }
    });
  };
  draw();
  const [wk, rk] = await Promise.all([getJ(`${API_GD}/week`), getJ(`${API_GD}/rankings`).catch(() => null)]);
  if (wk) sportsWeek = wk;
  if (rk) sportsRank = rk;
  if (ctx.route.tab === 'media' && ctx.route.sub === 'sports') draw();
}

// ---------- 6. MOVIE WHEEL (Portrait Mobile) ----------
async function paintWheel(stage, ctx) {
  let slices = [];
  let angle = 0;
  let spinning = false;
  let winner = null;
  let deal = null; // the last answer: its library and how many match
  let asked = 0;

  const draw = () => {
    const n = slices.length;
    const seg = n ? 360 / n : 30;
    const paths = Array.from({ length: n || 12 }, (_, i) => {
      const a0 = ((i * seg - seg / 2) * Math.PI) / 180;
      const a1 = (((i + 1) * seg - seg / 2) * Math.PI) / 180;
      const r = 138;
      const d = `M0 0L${(r * Math.sin(a0)).toFixed(1)} ${(-r * Math.cos(a0)).toFixed(1)}A${r} ${r} 0 0 1 ${(r * Math.sin(a1)).toFixed(1)} ${(-r * Math.cos(a1)).toFixed(1)}Z`;
      const fill = i % 2 ? '#1E3A5F' : '#8C2332';
      const mid = i * seg;
      const title = slices[i] ? String(slices[i].title || '').slice(0, 16) : '';
      return `<path d="${d}" fill="${fill}" stroke="rgba(255,255,255,0.18)" stroke-width="1"/>
        ${title ? `<text transform="rotate(${mid}) translate(0,-84) rotate(90)" text-anchor="middle" fill="#fff" font-size="9" font-weight="600">${esc(title)}</text>` : ''}`;
    }).join('');

    stage.innerHTML = `<div class="m-wrap" data-md-root>
      ${subNavHtml('wheel')}
      <div class="m-card m-card-pad" style="text-align:center">
        <h2 style="margin:0 0 4px;font-size:20px">Movie Night Wheel</h2>
        <p style="margin:0 0 10px;color:var(--app-muted);font-size:13px">Can’t decide? Spin the wheel for tonight’s movie.</p>
        ${wheelFilterHtml(deal && deal.library, spinning)}
        <p class="wf-n">${!deal ? '&nbsp;' : !deal.ok ? 'Couldn’t reach Plex.' : slices.length ? `${deal.total.toLocaleString('en-US')} ${deal.total === 1 ? 'movie matches' : 'movies match'}` : 'No movies match these choices.'}${wheelFiltered() ? ` <button type="button" data-wf-clear${spinning ? ' disabled' : ''}>Clear</button>` : ''}</p>
        <div style="position:relative;display:inline-block">
          <div style="position:absolute;top:-4px;left:50%;transform:translateX(-50%);z-index:3;width:0;height:0;border-left:10px solid transparent;border-right:10px solid transparent;border-top:18px solid #F6D27A"></div>
          <svg class="m-wheel-svg" viewBox="-150 -150 300 300">
            <circle r="146" fill="none" stroke="#F6D27A" stroke-width="5"/>
            <g data-wheel-g style="transform:rotate(${angle}deg);transition:transform 3.4s cubic-bezier(0.12,0.85,0.22,1)">${paths}</g>
            <circle r="24" fill="#F6D27A" stroke="#FFF6D8" stroke-width="3"/>
          </svg>
        </div>
        <div style="display:flex;gap:10px;justify-content:center;margin-top:6px">
          <button type="button" class="md-cta" style="max-width:200px" data-wh-spin${spinning || !slices.length ? ' disabled' : ''}>${spinning ? 'Spinning…' : 'Spin Wheel'}</button>
          <button type="button" class="md-cta sec" data-wh-deal${spinning ? ' disabled' : ''}>Shuffle List</button>
        </div>
        ${winner ? `<div class="m-ctrl on" style="margin-top:14px;text-align:left">
          <div class="m-ctrl-top">
            <div class="m-ctrl-tx"><b>Tonight’s Pick: ${esc(winner.title)}</b><small>${esc(winner.year || '')}</small></div>
            <button type="button" class="m-act-btn pri" data-wh-open="${esc(winner.rk)}">Details</button>
          </div>
        </div>` : ''}
      </div>
    </div>`;
    wireNav(stage, ctx);
    const root = stage.querySelector('[data-md-root]');
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-wh-deal]') && !spinning) { loadDeal(); return; }
      const wf = e.target.closest('[data-wf]');
      if (wf && !spinning) { ctx.haptic(6); pickWheelFilter(wf.dataset.wf, ctx, loadDeal); return; }
      if (e.target.closest('[data-wf-clear]') && !spinning) { ctx.haptic(6); clearWheel(); loadDeal(); return; }
      if (e.target.closest('[data-wh-spin]') && slices.length && !spinning) {
        ctx.haptic(12);
        spinning = true;
        const pickIdx = Math.floor(Math.random() * slices.length);
        const segDeg = 360 / slices.length;
        const targetMod = (360 - pickIdx * segDeg) % 360;
        angle = angle + 360 * 5 + ((targetMod - (angle % 360) + 360) % 360);
        root.querySelectorAll('[data-wh-spin], [data-wh-deal], [data-wf], [data-wf-clear]').forEach((b) => { b.disabled = true; });
        const g = root.querySelector('[data-wheel-g]');
        if (g) g.style.transform = `rotate(${angle}deg)`;
        setTimeout(() => {
          spinning = false;
          winner = slices[pickIdx];
          ctx.haptic(20);
          if (ctx.route.tab === 'media' && ctx.route.sub === 'wheel') draw();
        }, 3500);
        return;
      }
      const op = e.target.closest('[data-wh-open]');
      if (op) openMovieDetail(op.dataset.whOpen, ctx);
    });
  };
  const loadDeal = async () => {
    const mine = ++asked;
    const res = await getJ(`/api/movie-wheel/deal?n=12&${wheelQuery()}`).catch(() => null);
    if (mine !== asked) return; // a newer choice is on its way
    deal = res || { ok: false };
    slices = (res && res.movies) || [];
    winner = null;
    if (ctx.route.tab === 'media' && ctx.route.sub === 'wheel') draw();
  };
  draw();
  loadDeal();
}

// ---------- 7. LUMA PAGES (Watchlist, Activity, Missing Movies) ----------
const libName = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const pageKit = (ctx, home) => ({
  open: (kind, rk, tmdb) => openLumaCard(kind, rk, tmdb, ctx), seed: rememberSeed, prefetch: wirePointerPrefetch, img: okPlexImg,
  back: () => { if (history.state && history.state.tab) history.back(); else home(); }, // opened by its address: there is no page before it
});

export async function renderLumaMobile(stage, ctx, kind) {
  if (kind === 'activity') { renderActivity(stage, ctx, pageKit(ctx, () => ctx.go('more'))); return; }
  if (kind === 'playing') { renderPlaying(stage, ctx, pageKit(ctx, () => ctx.go('home'))); return; }
  if (kind === 'tvcalendar') { renderTvCalendar(stage, ctx, pageKit(ctx, () => ctx.go('more'))); return; }
  const titles = { watchlist: 'Watchlist', missing: 'Missing Movies' };
  stage.innerHTML = `<div class="m-wrap" data-lp-root>
    <div class="m-top"><div class="m-top-l"><button type="button" class="m-icon-btn" data-lp-back aria-label="Back">${IC.back(20)}</button><h1 class="m-top-title">${titles[kind] || 'Library'}</h1></div></div>
    <div data-lp-body><div class="m-empty">Loading…</div></div>
  </div>`;
  const root = stage.querySelector('[data-lp-root]');
  root.querySelector('[data-lp-back]').addEventListener('click', () => ctx.go('more'));
  const body = root.querySelector('[data-lp-body]');
  const endpoint = kind === 'watchlist' ? '/watchlist/all' : '/missing';
  const d = await getJ(`${API_LUMA}${endpoint}`);
  if (!body.isConnected) return;
  if (!d) { body.innerHTML = '<div class="m-empty">Luma is unavailable right now.</div>'; return; }

  const list = kind === 'watchlist'
    ? [...(d.movies || []).map((x) => ({ ...x, _k: 'movie' })), ...(d.tv || []).map((x) => ({ ...x, _k: 'show' }))]
    : (d.items || d.movies || []).map((x) => ({ ...x, _k: 'movie' }));
  list.forEach((x) => rememberSeed(x._k, x));
  body.innerHTML = list.length ? `<div class="m-poster-grid">${list.slice(0, 36).map((x) => `<button type="button" class="m-poster" ${x.tmdb ? `data-lp-open="${x._k}:${esc(x.tmdb)}"` : 'disabled'}>
    <span class="m-poster-art">${x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy">` : ''}</span>
    <b>${esc(x.title)}</b><small>${esc(x.release || x.airDate || x.year || '')}</small>
  </button>`).join('')}</div>` : '<div class="m-empty">Nothing here yet.</div>';
  wirePointerPrefetch(body);
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lp-open]');
    if (!b) return;
    const [k, tid] = b.dataset.lpOpen.split(':');
    if (k === 'show') openShowDetail('', ctx, { tmdb: tid });
    else openMovieDetail('', ctx, { tmdb: tid });
  });
}

export function renderMedia(stage, ctx, sub = '', params = {}) {
  unmountMedia();
  const s = sub || 'overview';
  if (s === 'music') paintMusic(stage, ctx, params);
  else if (s === 'movies') paintMovies(stage, ctx);
  else if (s === 'shows') paintShows(stage, ctx);
  else if (s === 'livetv') paintLiveTv(stage, ctx);
  else if (s === 'sports') paintSports(stage, ctx);
  else if (s === 'wheel') paintWheel(stage, ctx);
  else if (s.startsWith('library/')) renderLibrary(stage, ctx, pageKit(ctx, () => ctx.go('media', 'library')), libName(s.slice(8)));
  else if (s === 'library') renderLibraries(stage, ctx, pageKit(ctx, () => ctx.go('media')));
  else paintOverview(stage, ctx);
}
