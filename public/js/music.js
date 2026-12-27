// v2.9.219: Music, rebuilt as one control panel page. A view stack inside a single sheet (Home, an album / playlist / artist, Search,
// See All) so moving around never rebuilds the page, a mini player pinned to the foot, a full Now Playing view and a speaker panel.
// Everything paints at once from what is kept (memory, then localStorage) and refreshes behind the screen. Playback goes through the
// server's /api/music routes: the exact item by its Spotify uri, controls through Spotify Connect, volume through Home Assistant.
import { subscribe, withOverlays, spotifyConnect } from './store.js';
import { openSheet } from './sheet.js';
import { AUDIO_ROOMS, AUDIO_DENON, AUDIO_EVERYWHERE_ENTITIES } from './layout.js';
import { roomPhotoUrl, setRoomImages } from './room-photos.js';
import { blurredBackdrop } from './nowkit.js';
import { esc } from './util.js';

// ---------- icons
const sv = (d, cls = '', fill = false) => `<svg class="mu-i${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'} aria-hidden="true" focusable="false">${d}</svg>`;
const I = {
  play: sv('<path d="M8 5.6v12.8a.8.8 0 0 0 1.2.7l10.2-6.4a.8.8 0 0 0 0-1.4L9.2 4.9A.8.8 0 0 0 8 5.6z"/>', 'i-play', true),
  pause: sv('<rect x="6" y="5" width="4.2" height="14" rx="1.2"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2"/>', 'i-pause', true),
  next: sv('<path d="M5 6.2v11.6a.8.8 0 0 0 1.25.66L14.5 13v4.8a.7.7 0 0 0 .7.7h1.6a.7.7 0 0 0 .7-.7V6.2a.7.7 0 0 0-.7-.7h-1.6a.7.7 0 0 0-.7.7V11L6.25 5.54A.8.8 0 0 0 5 6.2z"/>', '', true),
  prev: sv('<path d="M19 6.2v11.6a.8.8 0 0 1-1.25.66L9.5 13v4.8a.7.7 0 0 1-.7.7H7.2a.7.7 0 0 1-.7-.7V6.2a.7.7 0 0 1 .7-.7h1.6a.7.7 0 0 1 .7.7V11l8.25-5.46A.8.8 0 0 1 19 6.2z"/>', '', true),
  shuffle: sv('<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="M4 4l5 5"/>'),
  repeat: sv('<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>'),
  search: sv('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  back: sv('<path d="M14.5 5.5L8 12l6.5 6.5"/>'), // the Live TV chevron
  down: sv('<path d="m6 9 6 6 6-6"/>'),
  close: sv('<path d="M6 6l12 12M18 6 6 18"/>'),
  speaker: sv('<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><circle cx="12" cy="14.5" r="3.6"/><path d="M12 6.5h.01"/>'),
  speakers: sv('<rect x="2.5" y="4" width="9" height="16" rx="2"/><rect x="12.5" y="4" width="9" height="16" rx="2"/><circle cx="7" cy="14" r="2.4"/><circle cx="17" cy="14" r="2.4"/>'),
  check: sv('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  heart: sv('<path d="M12 20.5s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.5 2.8c0 5.7-7.5 10.1-7.5 10.1z"/>', '', true),
  note: sv('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>'),
  vol: sv('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  minus: sv('<path d="M6 12h12"/>'),
  plus: sv('<path d="M12 6v12M6 12h12"/>'),
};
const EQ = '<span class="mu-eq" aria-hidden="true"><i></i><i></i><i></i></span>';
const SPIN = '<span class="mu-spin" aria-hidden="true"></span>';

// ---------- small helpers
const LS = { home: 'sh.music.home.v1', room: 'sh.music.room', recent: 'sh.music.searches' };
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage full or off */ } };
const lsJson = (k) => { try { return JSON.parse(lsGet(k) || 'null'); } catch { return null; } };
const mmss = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const hrs = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`; };
const dead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';
const KIND = { playlist: 'Playlist', album: 'Album', artist: 'Artist', track: 'Song', episode: 'Episode', podcast: 'Podcast' };
const OPENS = new Set(['playlist', 'album', 'artist', 'podcast']);
const ROOMS = [...AUDIO_ROOMS.map((r) => ({ id: r.id, name: r.short, entity: r.entity, receiver: !!r.receiver })), { id: 'everywhere', name: 'Everywhere', entity: '', receiver: true }];
const roomName = (id) => (ROOMS.find((r) => r.id === id) || {}).name || 'Speaker';
const DEVICE = { living_room: 'Echo', kitchen: 'Echo Show 10', office: 'Echo Show 8', basement: 'Echo Dot', family_room: 'Echo Dot · Denon receiver', everywhere: 'Every speaker' };

function timeoutSignal(ms) { if (AbortSignal.timeout) return AbortSignal.timeout(ms); const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; }
async function api(path, { body, ms = 10000 } = {}) {
  try {
    const r = await fetch(path, body === undefined ? { credentials: 'same-origin', cache: 'no-store', signal: timeoutSignal(ms) }
      : { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: timeoutSignal(ms) });
    if (r.status === 401) { location.replace('/pin.html'); return { ok: false }; }
    const j = await r.json().catch(() => null);
    return j && typeof j === 'object' ? j : { ok: false, error: `Error ${r.status}` };
  } catch { return { ok: false, error: 'No connection' }; }
}

// ---------- state that outlives the page
const S = {
  home: lsJson(LS.home),
  homeAt: 0,
  player: null,
  playerAt: 0,
  starting: null,
  details: new Map(),
  searches: new Map(),
  target: ROOMS.some((r) => r.id === lsGet(LS.room)) ? lsGet(LS.room) : 'kitchen',
  recent: (lsJson(LS.recent) || []).filter((x) => typeof x === 'string').slice(0, 8),
  colors: new Map(),
};
let pageApi = null;

// The art's own color, for the detail header and the bars: the picture drawn into 6x6 and averaged, saturation lifted. Kept per url.
function artColor(img, url) {
  if (S.colors.has(url)) return S.colors.get(url);
  try {
    const c = document.createElement('canvas'); c.width = 6; c.height = 6;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, 6, 6);
    const d = g.getImageData(0, 0, 6, 6).data;
    let r = 0; let gg = 0; let b = 0; let n = 0;
    for (let i = 0; i < d.length; i += 4) { const w = 0.4 + (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 255; r += d[i] * w; gg += d[i + 1] * w; b += d[i + 2] * w; n += w; }
    r /= n; gg /= n; b /= n;
    const mx = Math.max(r, gg, b); const k = mx > 0 ? Math.min(1.6, 150 / mx) : 1;
    const col = `${Math.round(r * k)}, ${Math.round(gg * k)}, ${Math.round(b * k)}`;
    S.colors.set(url, col);
    if (S.colors.size > 80) S.colors.delete(S.colors.keys().next().value);
    return col;
  } catch { return ''; }
}

// ---------- data
function fetchHome() {
  return api('/api/music/home', { ms: 8000 }).then((j) => {
    if (!j.ok) return null;
    S.homeAt = Date.now();
    const keep = { connected: j.connected, player: j.player, sections: j.sections || {} };
    const text = JSON.stringify(keep);
    const changed = text !== JSON.stringify(S.home);
    S.home = keep;
    lsSet(LS.home, text);
    if (j.refreshing) setTimeout(() => { if (pageApi) fetchHome().then((c) => c && pageApi && pageApi.homeChanged()); }, 4000);
    return changed;
  });
}
function fetchDetail(uri) {
  const hit = S.details.get(uri);
  if (hit && (hit.data || Date.now() - hit.at < 15000)) return hit.p;
  const rec = { at: Date.now(), data: null, p: null };
  rec.p = api(`/api/music/detail?uri=${encodeURIComponent(uri)}`, { ms: 12000 }).then((j) => { if (j.ok) rec.data = j; else S.details.delete(uri); return j; });
  S.details.set(uri, rec);
  while (S.details.size > 40) S.details.delete(S.details.keys().next().value);
  return rec.p;
}
let playerFlight = null;
let lastFresh = 0;
function fetchPlayer(fresh = false) {
  if (fresh) {
    if (Date.now() - lastFresh < 1500) fresh = false;
    else lastFresh = Date.now();
  }
  if (playerFlight && !fresh) return playerFlight;
  const p = api(`/api/music/player${fresh ? '?fresh=1' : ''}`, { ms: 8000 }).then((j) => {
    if (j && j.ok !== false && 'active' in j) { S.player = j; S.playerAt = performance.now(); }
    if (pageApi) pageApi.playerChanged();
    return S.player;
  }).finally(() => { if (playerFlight === p) playerFlight = null; });
  playerFlight = p;
  return p;
}
const posNow = (p) => (!p || !p.active ? 0 : Math.min(p.item && p.item.dur ? p.item.dur : Infinity, p.pos + (p.playing ? performance.now() - (p.base || S.playerAt) : 0)));

// Something an Echo plays that is not Spotify (radio, Amazon Music asked by voice): shown from the Echo's own state, so the panel
// always reflects what is on. Only 'playing' counts; an old paused title on an Echo is not music.
function echoNow() {
  const e = withOverlays();
  for (const r of ROOMS) {
    const v = r.entity ? e[r.entity] : null;
    if (!v || v.state !== 'playing' || !v.attrs || !v.attrs.media_title) continue;
    return { active: true, echo: true, playing: true, room: r.id, pos: (v.attrs.pos || 0) * 1000, base: performance.now(), shuffle: false, repeat: 'off', ctx: null,
      item: { uri: '', title: v.attrs.media_title, sub: v.attrs.media_artist || '', album: v.attrs.media_album_name || '', art: v.attrs.art || '', dur: (v.attrs.dur || 0) * 1000 } };
  }
  return null;
}
let echoSnap = null;
const cur = () => (S.player && S.player.active && S.player.item ? S.player : echoSnap);

// The room music plays to: the active one while something plays there, otherwise the last one picked.
const activeRoom = () => { const p = cur(); return p && p.active && p.room ? p.room : null; };
const targetRoom = () => activeRoom() || S.target;

// ---------- tiles
const artImg = (src, cls = '', lazy = true) => (src ? `<img class="${cls}" src="${esc(src)}" alt="" decoding="async"${lazy ? ' loading="lazy"' : ''} draggable="false">` : `<span class="mu-ph ${cls}">${I.note}</span>`);
const dataOf = (it) => `data-uri="${esc(it.uri)}" data-kind="${esc(it.kind)}"${it.ctx ? ` data-ctx="${esc(it.ctx)}"` : ''}`;
function card(it, { round = false } = {}) {
  const sub = it.kind === 'artist' ? 'Artist' : it.sub || KIND[it.kind] || '';
  return `<div class="mu-card${round ? ' round' : ''}" ${dataOf(it)} role="button" tabindex="0">
    <span class="mu-card-art">${artImg(it.art)}${round ? '' : `<button type="button" class="mu-fab" data-play aria-label="Play ${esc(it.title)}">${I.play}</button>`}</span>
    <b>${esc(it.title)}</b><small>${esc(sub)}</small></div>`;
}
function likedCard(n) {
  return `<div class="mu-card liked" data-uri="liked" data-kind="playlist" data-title="Liked Songs" role="button" tabindex="0">
    <span class="mu-card-art"><span class="mu-liked-art">${I.heart}</span><button type="button" class="mu-fab" data-play aria-label="Play Liked Songs">${I.play}</button></span>
    <b>Liked Songs</b><small>${n} songs</small></div>`;
}
function quick(it) {
  const pic = it.uri === 'liked' ? `<span class="mu-liked-art mu-qart">${I.heart}</span>` : artImg(it.art, '', false);
  return `<div class="mu-quick" ${dataOf(it)} role="button" tabindex="0">${pic}<span><b>${esc(it.title)}</b><small>${esc(it.sub || KIND[it.kind] || '')}</small></span>
    <button type="button" class="mu-qplay" data-play aria-label="Play ${esc(it.title)}">${I.play}</button></div>`;
}
function trackRow(it, i, { showArt = false } = {}) {
  return `<div class="mu-row" ${dataOf(it)} role="button" tabindex="0"><span class="mu-num">${showArt ? artImg(it.art, 'mu-rart') : `<em>${i + 1}</em>`}${EQ}</span>
    <span class="mu-rt"><b>${esc(it.title)}</b><small>${esc(it.sub || '')}</small></span><span class="mu-dur">${it.dur ? mmss(it.dur * 1000) : ''}</span></div>`;
}
const rail = (title, items, opts = {}) => (items && items.length ? `<section class="mu-sec"><header><h2>${esc(title)}</h2>${opts.all ? `<button type="button" class="mu-all" data-all="${esc(opts.all)}">See all</button>` : ''}</header>
  <div class="mu-rail">${opts.lead || ''}${items.slice(0, opts.max || 20).map((it) => card(it, { round: it.kind === 'artist' })).join('')}</div></section>` : '');

// ---------- the page
const SHELL = `
<div class="mu-top">
  <button type="button" class="mu-back" data-back aria-label="Back">${I.back}</button>
  <h1 data-title>Music</h1>
  <label class="mu-search" data-searchbox><span class="mu-sic">${I.search}</span><input type="search" data-q placeholder="Songs, artists, albums, playlists" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><button type="button" class="mu-qx" data-qx aria-label="Clear" hidden>${I.close}</button></label>
  <button type="button" class="mu-chip" data-speakers aria-label="Choose speaker">${I.speaker}<span data-chip>Kitchen</span><i class="mu-chip-eq" hidden>${EQ}</i>${I.down}</button>
</div>
<div class="mu-views" data-views></div>
<div class="mu-bar" data-bar hidden>
  <div class="mu-bar-prog"><i data-bar-fill></i></div>
  <button type="button" class="mu-bar-main" data-open-now><span class="mu-bar-art" data-bar-art></span><span class="mu-bar-tx"><b data-bar-title></b><small data-bar-sub></small></span></button>
  <button type="button" class="mu-bar-room" data-speakers>${I.speaker}<span data-bar-room></span></button>
  <div class="mu-bar-ctl"><button type="button" data-c="previous" aria-label="Previous">${I.prev}</button><button type="button" class="mu-pp" data-c="toggle" aria-label="Play or pause">${I.play}${I.pause}</button><button type="button" data-c="next" aria-label="Next">${I.next}</button></div>
</div>
<div class="mu-toast" data-toast role="status" aria-live="polite"></div>`;

const NOW = `
<div class="mu-now" data-now aria-hidden="true">
  <div class="mu-now-bg" data-now-bg><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
  <button type="button" class="mu-now-x" data-close-now aria-label="Close">${I.down}</button>
  <button type="button" class="mu-now-room top" data-speakers>${I.speaker}<span data-now-room></span></button>
  <div class="mu-now-art" data-now-art></div>
  <div class="mu-now-side">
    <button type="button" class="mu-now-from" data-now-from hidden><small data-now-from-k></small><b data-now-from-t></b></button>
    <h2 data-now-title></h2>
    <p data-now-sub></p>
    <div class="mu-scrub" data-scrub><div class="mu-scrub-track"><i data-scrub-fill></i><span data-scrub-knob></span></div><div class="mu-scrub-t"><span data-t-pos>0:00</span><span data-t-dur>0:00</span></div></div>
    <div class="mu-now-ctl">
      <button type="button" class="mu-tg" data-c="shuffle" aria-label="Shuffle">${I.shuffle}</button>
      <button type="button" class="mu-sk" data-c="previous" aria-label="Previous">${I.prev}</button>
      <button type="button" class="mu-big mu-pp" data-c="toggle" aria-label="Play or pause">${I.play}${I.pause}</button>
      <button type="button" class="mu-sk" data-c="next" aria-label="Next">${I.next}</button>
      <button type="button" class="mu-tg" data-c="repeat" aria-label="Repeat">${I.repeat}<i class="mu-one">1</i></button>
    </div>
    <div class="mu-now-foot">
      <div class="mu-vol" data-now-vol><button type="button" data-vstep="-1" aria-label="Volume down">${I.minus}</button><div class="mu-slider" data-slider><i></i><span></span></div><button type="button" data-vstep="1" aria-label="Volume up">${I.plus}</button><em data-vol-label></em></div>
    </div>
  </div>
</div>`;

export function openMusic(opts = {}) {
  if (pageApi) pageApi.close(true);
  let closed = false;
  const offs = [];
  const sheet = openSheet({ cls: 'mu', label: 'Music', page: true, html: SHELL + NOW, onClose: () => { closed = true; pageApi = null; document.dispatchEvent(new Event('sh:music-closed')); for (const f of offs) f(); clearInterval(tick); clearTimeout(pollTimer); clearTimeout(toastTimer); clearTimeout(searchTimer); } });
  const el = sheet.el;
  const $ = (s, r = el) => r.querySelector(s);
  const views = $('[data-views]');
  const titleEl = $('[data-title]');
  const input = $('[data-q]');
  const qx = $('[data-qx]');
  const bar = $('[data-bar]');
  const now = $('[data-now]');
  const bg = blurredBackdrop($('[data-now-bg]'), { dark: 0.5 });
  const stack = [];
  let tick = 0;
  let pollTimer = 0;
  let toastTimer = 0;
  let searchTimer = 0;
  let nowOpen = false;
  let speakers = null;

  // ---- toast
  function toast(msg, kind = '') {
    const t = $('[data-toast]');
    t.textContent = msg;
    t.className = `mu-toast show${kind ? ` ${kind}` : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'mu-toast'; }, kind === 'err' ? 4200 : 2400);
  }

  // ---- views
  function mount(view) {
    const node = document.createElement('div');
    node.className = `mu-view mu-v-${view.type}`;
    node.innerHTML = view.html || '';
    view.node = node;
    return node;
  }
  function show(view, dir) {
    const prev = stack[stack.length - 1];
    if (dir === 'push') {
      stack.push(view);
      views.append(mount(view));
      if (prev) prev.node.classList.add('under');
      view.node.classList.add('enter');
      requestAnimationFrame(() => requestAnimationFrame(() => view.node.classList.remove('enter')));
      if (view.after) view.after(view.node);
    }
    syncTop();
  }
  function back() {
    if (stack.length <= 1) { sheet.close(); return; }
    const top = stack.pop();
    const under = stack[stack.length - 1];
    under.node.classList.remove('under');
    top.node.classList.add('leave');
    setTimeout(() => top.node.remove(), 180);
    if (top.type === 'search') { input.value = ''; qx.hidden = true; input.blur(); }
    syncTop();
    paintPlaying();
  }
  const top = () => stack[stack.length - 1];
  function syncTop() {
    const v = top();
    const t = !v ? 'Music' : v.type === 'detail' ? v.title || '' : v.title || 'Music';
    if (titleEl.textContent !== t) titleEl.textContent = t;
    el.classList.toggle('searching', !!v && v.type === 'search');
  }

  // ---- Home
  function homeHtml() {
    const h = S.home;
    if (!h) return `<div class="mu-load">${SPIN}</div>`;
    if (!h.connected) {
      return `<div class="mu-empty"><span class="mu-empty-ic">${I.note}</span><h2>Connect Spotify</h2><p>Sign in once to play your playlists and albums on every speaker.</p><button type="button" class="mu-btn primary" data-connect>Connect Spotify</button></div>`;
    }
    const s = h.sections || {};
    const recent = s.recent || [];
    const pls = s.playlists || [];
    // v2.9.221: the three playlists played last (the server remembers them); before any are known, his first saved playlists.
    const lately = (s.lately && s.lately.length ? s.lately : pls).slice(0, 3);
    const liked = (s.liked || []).length;
    return `<div class="mu-scroll" data-scroll>
      ${lately.length ? `<section class="mu-sec mu-lately"><header><h2>Recently Played</h2>${recent.length ? '<button type="button" class="mu-all" data-all="recent">See all</button>' : ''}</header><div class="mu-quicks">${lately.map(quick).join('')}</div></section>` : ''}
      ${rail('Your Playlists', pls, { all: 'playlists', lead: liked ? likedCard(liked) : '' })}
      ${rail('Albums', s.albums, { all: 'albums' })}
      ${rail('Artists', s.artists, { all: 'artists' })}
      ${!pls.length && !recent.length ? '<p class="mu-note">Your library is loading from Spotify…</p>' : ''}
    </div>`;
  }
  const home = { type: 'home', title: 'Music', html: homeHtml() };
  show(home, 'push');
  function paintHome() {
    const sc = $('[data-scroll]', home.node);
    const y = sc ? sc.scrollTop : 0;
    home.node.innerHTML = homeHtml();
    const n = $('[data-scroll]', home.node);
    if (n) n.scrollTop = y;
    paintPlaying();
  }

  // ---- See all
  const ALL = { playlists: 'Your Playlists', recent: 'Recently Played', albums: 'Albums', artists: 'Artists' };
  function openAll(id) {
    const items = (S.home && S.home.sections && S.home.sections[id]) || [];
    const lead = id === 'playlists' && S.home.sections.liked && S.home.sections.liked.length ? likedCard(S.home.sections.liked.length) : '';
    show({ type: 'all', title: ALL[id] || 'Library', html: `<div class="mu-scroll"><div class="mu-grid">${lead}${items.map((it) => card(it, { round: it.kind === 'artist' })).join('')}</div></div>` }, 'push');
    paintPlaying();
  }

  // ---- Detail (album, playlist, artist, show, Liked Songs)
  function detailHead(h, d) {
    const n = d && d.groups ? d.groups.reduce((a, g) => a + (g.kind === 'track' ? g.items.length : 0), 0) : 0;
    const secs = d && d.groups ? d.groups.reduce((a, g) => a + g.items.reduce((b, x) => b + (x.dur || 0), 0), 0) : 0;
    const bits = [h.sub, n ? `${n} songs` : '', secs > 60 ? hrs(secs) : ''].filter(Boolean).join(' · ');
    const isArtist = h.kind === 'artist';
    const art = h.uri === 'liked' ? `<span class="mu-liked-art big">${I.heart}</span>` : artImg(h.art, 'mu-dart', false);
    return `<div class="mu-dhead${isArtist ? ' artist' : ''}"><span class="mu-dart-wrap">${art}</span><div class="mu-dtx"><small>${esc(KIND[h.kind] || '')}</small><h2>${esc(h.title || '')}</h2><p>${esc(bits)}</p>
      <div class="mu-dbtn">${isArtist ? '' : `<button type="button" class="mu-btn primary" data-dplay>${I.play}<span>Play</span></button><button type="button" class="mu-btn" data-dshuffle>${I.shuffle}<span>Shuffle</span></button>`}</div></div></div>`;
  }
  function detailBody(d, h) {
    if (!d) return `<div class="mu-load small">${SPIN}</div>`;
    if (!d.ok) return `<p class="mu-note">${esc(d.error || 'Could not load this.')}</p>`;
    const out = [];
    for (const g of d.groups || []) {
      if (g.kind === 'track') out.push(`<div class="mu-list">${g.items.map((it, i) => trackRow(it, i, { showArt: h.kind === 'playlist' || h.uri === 'liked' })).join('')}</div>`);
      else out.push(`<section class="mu-sec"><header><h2>${esc(g.title)}</h2></header><div class="mu-grid">${g.items.map((it) => card(it)).join('')}</div></section>`);
    }
    if (!out.length) out.push(`<p class="mu-note">${h.kind === 'playlist' ? 'Spotify does not list the songs of this playlist here, but Play works.' : 'Nothing to show.'}</p>`);
    return out.join('');
  }
  function openDetail(h) {
    const view = { type: 'detail', title: '', head: h, uri: h.uri };
    const cached = S.details.get(h.uri);
    const d = cached && cached.data;
    view.html = `<div class="mu-dtint" data-tint></div><div class="mu-scroll mu-dscroll">${detailHead(h, d)}<div data-dbody>${detailBody(d, h)}</div></div>`;
    view.after = (node) => {
      const sc = $('.mu-dscroll', node);
      const tintEl = $('[data-tint]', node);
      let named = false;
      sc.addEventListener('scroll', () => {
        const y = sc.scrollTop;
        tintEl.style.transform = `translateY(${-Math.min(y, 400)}px)`;
        const want = y > 220;
        if (want !== named && top() === view) { named = want; view.title = want ? h.title || '' : ''; syncTop(); }
      }, { passive: true });
      const img = $('.mu-dart', node);
      const tint = (im) => { const c = artColor(im, im.src); if (c) { node.style.setProperty('--tint', c); node.classList.add('tinted'); } };
      if (img) { if (img.complete && img.naturalWidth) tint(img); else img.addEventListener('load', () => tint(img), { once: true }); }
      else if (h.uri === 'liked') { node.style.setProperty('--tint', '80, 70, 200'); node.classList.add('tinted'); }
      if (!d) {
        fetchDetail(h.uri).then((j) => {
          if (closed || !node.isConnected) return;
          if (j.ok && (j.title || j.art) && (!h.title || !h.art)) { Object.assign(h, { title: h.title || j.title, art: h.art || j.art, sub: h.sub || j.sub }); }
          $('.mu-dhead', node).outerHTML = detailHead(h, j);
          $('[data-dbody]', node).innerHTML = detailBody(j, h);
          paintPlaying();
        });
      }
    };
    show(view, 'push');
    paintPlaying();
  }

  // ---- Search
  function searchHtml(q, groups) {
    if (!q) {
      return `<div class="mu-scroll"><div class="mu-srecent">${S.recent.length ? `<h2>Recent searches</h2><div class="mu-pills">${S.recent.map((x) => `<button type="button" class="mu-pill" data-recent="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : '<p class="mu-note">Search Spotify for any song, artist, album or playlist.</p>'}</div></div>`;
    }
    if (!groups) return `<div class="mu-load small">${SPIN}</div>`;
    if (groups.error) return `<p class="mu-note">${esc(groups.error)}</p>`;
    const by = Object.fromEntries(groups.map((g) => [g.kind, g.items]));
    const songs = (by.track || []).slice(0, 4);
    const topIt = (by.artist && by.artist[0] && by.artist[0].title.toLowerCase() === q.toLowerCase() ? by.artist[0] : null) || (by.track || [])[0] || (by.album || [])[0] || (by.artist || [])[0] || (by.playlist || [])[0];
    if (!topIt) return '<p class="mu-note">No results.</p>';
    const topCard = `<div class="mu-top-res${topIt.kind === 'artist' ? ' round' : ''}" ${dataOf(topIt)} role="button" tabindex="0">${artImg(topIt.art, '', false)}<b>${esc(topIt.title)}</b><small><em>${esc(KIND[topIt.kind] || '')}</em>${topIt.sub ? ` · ${esc(topIt.sub)}` : ''}</small><button type="button" class="mu-fab" data-play aria-label="Play">${I.play}</button></div>`;
    return `<div class="mu-scroll">
      <div class="mu-sfirst"><section><h2>Top result</h2>${topCard}</section>${songs.length ? `<section class="mu-ssongs"><h2>Songs</h2><div class="mu-list">${songs.map((it, i) => trackRow(it, i, { showArt: true })).join('')}</div></section>` : ''}</div>
      ${rail('Artists', by.artist)}${rail('Albums', by.album)}${rail('Playlists', by.playlist)}${rail('Podcasts', by.podcast)}
    </div>`;
  }
  function openSearch() {
    if (top().type === 'search') return;
    show({ type: 'search', title: 'Search', html: searchHtml('', null) }, 'push');
  }
  function runSearch(q) {
    const v = top();
    if (!v || v.type !== 'search') return;
    const term = q.trim();
    v.q = term;
    if (term.length < 2) { v.node.innerHTML = searchHtml('', null); return; }
    const hit = S.searches.get(term.toLowerCase());
    if (hit) { v.node.innerHTML = searchHtml(term, hit); paintPlaying(); return; }
    if (!$('.mu-scroll', v.node)) v.node.innerHTML = searchHtml(term, null);
    api(`/api/music/search?q=${encodeURIComponent(term)}`, { ms: 10000 }).then((j) => {
      const groups = j.ok ? j.groups : { error: j.error || 'Search failed' };
      if (j.ok) { S.searches.set(term.toLowerCase(), groups); while (S.searches.size > 30) S.searches.delete(S.searches.keys().next().value); }
      if (closed || top() !== v || v.q !== term) return;
      v.node.innerHTML = searchHtml(term, groups);
      paintPlaying();
    });
  }
  function rememberSearch(q) {
    const t = q.trim();
    if (t.length < 2) return;
    S.recent = [t, ...S.recent.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 8);
    lsSet(LS.recent, JSON.stringify(S.recent));
  }

  // ---- playing state painted into every list: the playing row and card get the moving bars
  function paintPlaying() {
    const p = S.player;
    const uri = p && p.active && p.item ? p.item.uri : '';
    const ctx = p && p.active && p.ctx ? p.ctx.uri : '';
    const on = p && p.active && p.playing;
    el.classList.toggle('mu-playing', !!on);
    for (const n of el.querySelectorAll('.is-now')) if (n.dataset.uri !== uri && n.dataset.uri !== ctx) n.classList.remove('is-now');
    if (uri) for (const n of el.querySelectorAll(`.mu-row[data-uri="${CSS.escape(uri)}"]`)) n.classList.add('is-now');
    if (ctx) for (const n of el.querySelectorAll(`.mu-card[data-uri="${CSS.escape(ctx)}"], .mu-quick[data-uri="${CSS.escape(ctx)}"]`)) n.classList.add('is-now');
  }

  // ---- mini player + Now Playing
  const barArt = $('[data-bar-art]');
  const nowArt = $('[data-now-art]');
  let shownArt = '';
  function setArt(src) {
    if (src === shownArt) return;
    shownArt = src;
    for (const box of [barArt, nowArt]) {
      if (!src) { box.innerHTML = `<span class="mu-ph">${I.note}</span>`; continue; }
      const im = new Image();
      im.decoding = 'async'; im.alt = ''; im.draggable = false;
      im.onload = () => { if (shownArt !== src) return; box.replaceChildren(im); if (box === nowArt) { bg.show(im, src); const c = artColor(im, src); if (c) el.style.setProperty('--now', c); } };
      im.src = src;
    }
    if (!src) bg.clear();
  }
  const setText = (sel, t) => { const n = $(sel); if (n && n.textContent !== t) n.textContent = t; };
  function paintPlayer() {
    echoSnap = echoNow();
    const p = cur();
    const st = S.starting;
    const active = !!(p && p.active && p.item);
    // v2.9.222: the mini player is up only while something plays (or a start is on its way); paused or idle, it is gone.
    const visible = (active && !!p.playing) || !!st;
    if (bar.hidden === visible) bar.hidden = !visible;
    el.classList.toggle('has-bar', visible);
    const room = targetRoom();
    setText('[data-chip]', roomName(room));
    $('.mu-chip-eq').hidden = !(p && p.active && p.playing && p.room);
    if (st) {
      setText('[data-bar-title]', st.title);
      setText('[data-bar-sub]', st.note);
      setText('[data-bar-room]', roomName(st.room));
      setArt(st.art || '');
      bar.classList.add('starting');
      now.classList.add('starting');
      setText('[data-now-title]', st.title);
      setText('[data-now-sub]', st.note);
    } else {
      bar.classList.remove('starting');
      now.classList.remove('starting');
    }
    if (active && !st) {
      setText('[data-bar-title]', p.item.title);
      setText('[data-bar-sub]', p.item.sub);
      setText('[data-bar-room]', p.room ? roomName(p.room) : p.device || '');
      setArt(p.item.art || '');
      setText('[data-now-title]', p.item.title);
      setText('[data-now-sub]', [p.item.sub, p.item.album].filter(Boolean).join(' — '));
      const from = $('[data-now-from]');
      const ctxTitle = p.ctx && p.ctx.title;
      from.hidden = !ctxTitle;
      if (ctxTitle) { setText('[data-now-from-k]', `Playing from ${KIND[p.ctx.kind] || 'Spotify'}`.toUpperCase()); setText('[data-now-from-t]', ctxTitle); }
      setText('[data-now-room]', p.room ? roomName(p.room) : p.device || 'Speaker');
    } else if (!st) {
      setText('[data-now-title]', 'Nothing playing');
      setText('[data-now-sub]', 'Pick something from your library');
      $('[data-now-from]').hidden = true;
      setText('[data-now-room]', roomName(room));
      setArt('');
    }
    const playing = !!(p && p.active && p.playing) || !!st;
    for (const b of el.querySelectorAll('.mu-pp')) b.classList.toggle('on', playing);
    const sh = $('[data-c="shuffle"]', now);
    const rp = $('[data-c="repeat"]', now);
    sh.classList.toggle('on', !!(p && p.shuffle));
    rp.classList.toggle('on', !!(p && p.repeat && p.repeat !== 'off'));
    rp.classList.toggle('one', !!(p && p.repeat === 'track'));
    paintProgress();
    paintVolume();
    paintPlaying();
    if (speakers) speakers.paint();
  }
  let scrubbing = null;
  function paintProgress() {
    const p = cur();
    const dur = p && p.active && p.item ? p.item.dur : 0;
    const pos = scrubbing != null ? scrubbing : posNow(p);
    const f = dur ? Math.max(0, Math.min(1, pos / dur)) : 0;
    $('[data-bar-fill]').style.transform = `scaleX(${f})`;
    if (!nowOpen) return;
    $('[data-scrub-fill]').style.transform = `scaleX(${f})`;
    $('[data-scrub-knob]').style.left = `${f * 100}%`;
    setText('[data-t-pos]', mmss(pos));
    setText('[data-t-dur]', dur ? mmss(dur) : '0:00');
  }
  function openNow() {
    nowOpen = true;
    now.classList.add('open');
    now.setAttribute('aria-hidden', 'false');
    paintPlayer();
    fetchPlayer(true);
  }
  function closeNow() { nowOpen = false; now.classList.remove('open'); now.setAttribute('aria-hidden', 'true'); }

  // ---- volume (the room the music is on, else the picked room)
  const ents = () => withOverlays();
  function volInfo(roomId) {
    const r = ROOMS.find((x) => x.id === roomId);
    if (!r || r.id === 'everywhere') return null;
    const e = ents();
    // The Family Room is the Denon's volume: with the receiver off or unavailable there is nothing to turn.
    const entity = r.receiver ? AUDIO_DENON : r.entity;
    const v = e[entity];
    if (dead(v) || v.state === 'off') return null;
    const lv = Number(v.attrs && v.attrs.volume_level);
    const denon = entity === AUDIO_DENON;
    return { entity, denon, max: denon ? 0.8 : 1, level: Number.isFinite(lv) ? lv : 0 };
  }
  const volLabel = (vi, lv) => (vi.denon ? `${(lv * 100 - 80).toFixed(1).replace('-', '−')} dB` : `${Math.round(lv * 100)}`);
  const pendingVol = new Map();
  function sendVolume(roomId, level) {
    const vi = volInfo(roomId);
    if (!vi) return;
    const lv = Math.max(0, Math.min(vi.max, level));
    const rec = pendingVol.get(roomId) || { t: 0, timer: 0, level: lv, until: 0 };
    rec.level = lv; rec.until = Date.now() + 2500;
    pendingVol.set(roomId, rec);
    const go = () => { rec.t = Date.now(); api('/api/music/volume', { body: { room: roomId, level: Math.round(rec.level * 1000) / 1000 } }).then((j) => { if (!j.ok) toast(j.error || 'Volume failed', 'err'); }); };
    clearTimeout(rec.timer);
    const wait = 220 - (Date.now() - rec.t);
    if (wait <= 0) go(); else rec.timer = setTimeout(go, wait);
  }
  const shownLevel = (roomId, vi) => { const pv = pendingVol.get(roomId); return pv && pv.until > Date.now() ? pv.level : vi.level; };
  function mountSlider(box, getRoom) {
    const fill = box.querySelector('i');
    const knob = box.querySelector('span');
    let drag = false;
    const at = (x) => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)); };
    const apply = (f) => { const vi = volInfo(getRoom()); if (!vi) return; sendVolume(getRoom(), f * vi.max); paintVolume(); };
    box.addEventListener('pointerdown', (e) => { drag = true; box.setPointerCapture(e.pointerId); apply(at(e.clientX)); });
    box.addEventListener('pointermove', (e) => { if (drag) apply(at(e.clientX)); });
    const end = () => { drag = false; };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
    return { set(f) { fill.style.transform = `scaleX(${f})`; knob.style.left = `${f * 100}%`; } };
  }
  const nowSlider = mountSlider($('[data-slider]', now), () => volRoom());
  const volRoom = () => { const p = cur(); return p && p.active && p.room ? p.room : targetRoom(); };
  function paintVolume() {
    const box = $('[data-now-vol]');
    const r = volRoom();
    const vi = volInfo(r);
    box.classList.toggle('off', !vi);
    if (!vi) { setText('[data-vol-label]', r === 'everywhere' ? 'Set in Speakers' : ''); nowSlider.set(0); return; }
    const lv = shownLevel(r, vi);
    nowSlider.set(lv / vi.max);
    setText('[data-vol-label]', volLabel(vi, lv));
  }
  function stepVolume(roomId, dir) {
    const vi = volInfo(roomId);
    if (!vi) return;
    const step = vi.denon ? 0.01 : 0.05;
    sendVolume(roomId, Math.round((shownLevel(roomId, vi) + dir * step) * 1000) / 1000);
    paintVolume();
    if (speakers) speakers.paint();
  }

  // ---- speakers panel
  function openSpeakers() {
    if (speakers) return;
    const layer = document.createElement('div');
    layer.className = 'mu-spk';
    layer.innerHTML = `<div class="mu-spk-card" role="dialog" aria-label="Speakers"><header><h2>Play on</h2><button type="button" class="mu-spk-x" data-spk-x aria-label="Close">${I.close}</button></header><div class="mu-spk-list" data-spk-list></div></div>`;
    el.append(layer);
    requestAnimationFrame(() => layer.classList.add('in'));
    const list = layer.querySelector('[data-spk-list]');
    list.innerHTML = ROOMS.map((r) => {
      const photo = r.id === 'everywhere' ? '' : roomPhotoUrl({ key: r.id, name: r.name });
      return `<div class="mu-spk-row" data-room="${r.id}" role="button" tabindex="0">
        <span class="mu-spk-pic${r.id === 'everywhere' ? ' all' : ''}"${photo ? ` style="background-image:url('${esc(photo)}')"` : ''}>${r.id === 'everywhere' ? I.speakers : ''}</span>
        <span class="mu-spk-tx"><b>${esc(r.name)}</b><small data-st></small></span>
        ${r.id === 'everywhere' ? '<span class="mu-spk-vol"></span>' : `<span class="mu-spk-vol" data-vol><button type="button" data-vstep="-1" aria-label="${esc(r.name)} volume down">${I.minus}</button><span class="mu-slider" data-slider><i></i><span></span></span><button type="button" data-vstep="1" aria-label="${esc(r.name)} volume up">${I.plus}</button><em data-vl></em></span>`}
        <span class="mu-spk-ck">${I.check}${SPIN}</span></div>`;
    }).join('');
    const sliders = new Map();
    for (const row of list.querySelectorAll('.mu-spk-row')) {
      const s = row.querySelector('[data-slider]');
      if (s) { sliders.set(row.dataset.room, mountSlider(s, () => row.dataset.room)); s.addEventListener('click', (e) => e.stopPropagation()); }
    }
    let moving = null;
    function paint() {
      const e = ents();
      const p = cur();
      const sel = targetRoom();
      for (const row of list.querySelectorAll('.mu-spk-row')) {
        const id = row.dataset.room;
        const r = ROOMS.find((x) => x.id === id);
        const ent = id === 'everywhere' ? e[AUDIO_EVERYWHERE_ENTITIES.find((x) => e[x]) || AUDIO_EVERYWHERE_ENTITIES[0]] : e[r.entity];
        const offline = id === 'everywhere' ? !!ent && dead(ent) : dead(ent);
        const here = p && p.active && p.room === id;
        let st = offline ? 'Offline' : DEVICE[id] || 'Speaker';
        if (here && p.item) st = `${p.playing ? 'Playing' : 'Paused'} · ${p.item.title}`;
        else if (!offline && ent && ent.state === 'playing' && ent.attrs && ent.attrs.media_title) st = `Playing · ${ent.attrs.media_title}`;
        const stEl = row.querySelector('[data-st]');
        if (stEl.textContent !== st) stEl.textContent = st;
        row.classList.toggle('sel', id === sel);
        row.classList.toggle('live', !!here && !!p.playing);
        row.classList.toggle('offline', offline);
        row.classList.toggle('busy', moving === id);
        const vi = volInfo(id);
        const vb = row.querySelector('[data-vol]');
        if (vb) {
          vb.classList.toggle('off', !vi);
          if (vi) { const lv = shownLevel(id, vi); sliders.get(id).set(lv / vi.max); const l = vb.querySelector('[data-vl]'); const t = volLabel(vi, lv); if (l.textContent !== t) l.textContent = t; }
        }
      }
    }
    async function pick(id) {
      const p = S.player;
      if (p && p.active && p.item && p.room !== id) {
        moving = id; paint();
        toast(`Moving to ${roomName(id)}…`);
        const j = await api('/api/music/move', { body: { room: id }, ms: 30000 });
        moving = null;
        if (j.ok) { S.target = id; lsSet(LS.room, id); if (j.player && 'active' in j.player) { S.player = j.player; S.playerAt = performance.now(); } paintPlayer(); toast(`Playing on ${roomName(id)}`); close(); }
        else { toast(j.error || 'Could not move the music', 'err'); paint(); }
        return;
      }
      S.target = id; lsSet(LS.room, id);
      paintPlayer();
      close();
    }
    function close() {
      if (!speakers) return;
      speakers = null;
      layer.classList.remove('in');
      setTimeout(() => layer.remove(), 200);
    }
    layer.addEventListener('click', (e) => {
      if (e.target === layer || e.target.closest('[data-spk-x]')) { close(); return; }
      const vs = e.target.closest('[data-vstep]');
      if (vs) { e.stopPropagation(); stepVolume(vs.closest('[data-room]').dataset.room, Number(vs.dataset.vstep)); return; }
      if (e.target.closest('[data-vol]')) return;
      const row = e.target.closest('.mu-spk-row');
      if (row && !row.classList.contains('offline') && !moving) pick(row.dataset.room);
    });
    speakers = { paint, close };
    paint();
  }

  // ---- play and control
  async function play(req, meta) {
    const room = targetRoom();
    if (S.starting) return;
    S.starting = { room, title: meta.title || 'Starting', art: meta.art || '', note: `Starting on ${roomName(room)}…` };
    paintPlayer();
    const slow = setTimeout(() => { if (S.starting) { S.starting.note = `Waking the ${roomName(room)} speaker…`; paintPlayer(); } }, 1800);
    const j = await api('/api/music/play', { body: { room, ...req }, ms: 35000 });
    clearTimeout(slow);
    S.starting = null;
    if (j.ok) {
      if (j.player && 'active' in j.player) { S.player = j.player; S.playerAt = performance.now(); }
      S.target = room; lsSet(LS.room, room);
      setTimeout(() => fetchPlayer(true), 2500);
    } else if (j.error !== 'Superseded') toast(j.error || 'Could not start the music', 'err');
    if (!closed) paintPlayer();
  }
  function playItem(node, extra = {}) {
    const uri = node.dataset.uri;
    const kind = node.dataset.kind;
    const ctx = node.dataset.ctx;
    const title = node.dataset.title || (node.querySelector('b') || {}).textContent || '';
    const img = node.querySelector('img');
    const req = { uri, ...(ctx ? { ctx } : {}), ...extra };
    if (kind === 'track' || kind === 'episode') delete req.shuffle;
    play(req, { title, art: img ? img.getAttribute('src') : '' });
  }
  const optimistic = (fn) => { if (S.player && S.player.active) { fn(S.player); paintPlayer(); } };
  async function control(cmd) {
    const p = cur();
    if (cmd === 'toggle') {
      if (!p || !p.active) {
        const last = S.home && S.home.sections && ((S.home.sections.recent || [])[0]);
        if (last) play({ uri: last.uri }, last);
        return;
      }
      cmd = p.playing ? 'pause' : 'resume';
    }
    let body = { cmd };
    if (cmd === 'shuffle') body = { cmd, value: !(p && p.shuffle) };
    if (cmd === 'repeat') body = { cmd, value: !p || p.repeat === 'off' ? 'context' : p.repeat === 'context' ? 'track' : 'off' };
    if (cmd === 'pause') optimistic((x) => { x.pos = posNow(x); S.playerAt = performance.now(); x.playing = false; });
    if (cmd === 'resume') optimistic((x) => { S.playerAt = performance.now(); x.playing = true; });
    if (cmd === 'shuffle') optimistic((x) => { x.shuffle = body.value; });
    if (cmd === 'repeat') optimistic((x) => { x.repeat = body.value; });
    if (cmd === 'next' || cmd === 'previous') optimistic((x) => { x.pos = 0; S.playerAt = performance.now(); });
    const j = await api('/api/music/control', { body, ms: 10000 });
    if (!j.ok) { toast(j.error || 'That did not work', 'err'); fetchPlayer(true); return; }
    setTimeout(() => fetchPlayer(true), cmd === 'next' || cmd === 'previous' ? 700 : 900);
    if (cmd === 'next' || cmd === 'previous') setTimeout(() => fetchPlayer(true), 2600);
  }

  // ---- scrubbing on Now Playing
  const scrub = $('[data-scrub]');
  {
    const track = $('.mu-scrub-track', scrub);
    const at = (x) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)); };
    let id = null;
    scrub.addEventListener('pointerdown', (e) => { const p = S.player; if (!p || !p.active || !p.item || !p.item.dur) return; id = e.pointerId; scrub.setPointerCapture(id); scrubbing = at(e.clientX) * p.item.dur; paintProgress(); });
    scrub.addEventListener('pointermove', (e) => { if (id === e.pointerId) { scrubbing = at(e.clientX) * S.player.item.dur; paintProgress(); } });
    const end = (e) => {
      if (id !== e.pointerId) return;
      id = null;
      const to = Math.round(scrubbing);
      scrubbing = null;
      if (S.player && S.player.active) { S.player.pos = to; S.playerAt = performance.now(); }
      paintProgress();
      api('/api/music/control', { body: { cmd: 'seek', value: to } }).then((j) => { if (!j.ok) toast(j.error || 'Seek failed', 'err'); setTimeout(() => fetchPlayer(true), 900); });
    };
    scrub.addEventListener('pointerup', end); scrub.addEventListener('pointercancel', (e) => { if (id === e.pointerId) { id = null; scrubbing = null; paintProgress(); } });
  }

  // ---- events: one delegated handler for the whole page
  el.addEventListener('pointerdown', (e) => {
    const n = e.target.closest('[data-uri]');
    if (n && OPENS.has(n.dataset.kind) && !e.target.closest('[data-play]')) fetchDetail(n.dataset.uri);
  }, { passive: true });
  el.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-back]')) { back(); return; }
    if (t.closest('[data-speakers]')) { openSpeakers(); return; }
    if (t.closest('[data-open-now]')) { openNow(); return; }
    if (t.closest('[data-close-now]')) { closeNow(); return; }
    const c = t.closest('[data-c]');
    if (c) { control(c.dataset.c); return; }
    const vs = t.closest('[data-vstep]');
    if (vs && t.closest('[data-now-vol]')) { stepVolume(volRoom(), Number(vs.dataset.vstep)); return; }
    if (t.closest('[data-now-from]')) { const p = S.player; if (p && p.ctx) { closeNow(); openDetail({ uri: p.ctx.uri, kind: p.ctx.kind, title: p.ctx.title, art: p.ctx.art || '', sub: '' }); } return; }
    if (t.closest('[data-connect]')) { spotifyConnect().then((url) => { if (url) location.assign(url); else toast('Could not start the Spotify sign-in', 'err'); }); return; }
    const all = t.closest('[data-all]');
    if (all) { openAll(all.dataset.all); return; }
    const rc = t.closest('[data-recent]');
    if (rc) { input.value = rc.dataset.recent; qx.hidden = false; runSearch(input.value); return; }
    const v = top();
    if (t.closest('[data-dplay]') && v.type === 'detail') { play({ uri: v.uri, shuffle: false }, v.head); return; }
    if (t.closest('[data-dshuffle]') && v.type === 'detail') {
      const d = S.details.get(v.uri);
      const n = d && d.data && d.data.groups ? d.data.groups.reduce((a, g) => a + (g.kind === 'track' ? g.items.length : 0), 0) : 0;
      play({ uri: v.uri, shuffle: true, ...(n > 1 && v.uri !== 'liked' ? { offset: Math.floor(Math.random() * n) } : {}) }, v.head);
      return;
    }
    const item = t.closest('[data-uri]');
    if (!item) return;
    if (v.type === 'search') rememberSearch(input.value);
    const kind = item.dataset.kind;
    if (t.closest('[data-play]') || !OPENS.has(kind)) { playItem(item); return; }
    const img = item.querySelector('img');
    const small = ((item.querySelector('small') || {}).textContent || '').replace(/^(Song|Album|Playlist|Artist|Podcast|Episode)( · )?/, '');
    openDetail({ uri: item.dataset.uri, kind, title: item.dataset.title || (item.querySelector('b') || {}).textContent || '', sub: /^\d+ songs$/.test(small) ? '' : small, art: img ? img.getAttribute('src') : '' });
  });
  el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); } });
  input.addEventListener('focus', openSearch);
  input.addEventListener('input', () => {
    qx.hidden = !input.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(input.value), 380);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(input.value); rememberSearch(input.value); input.blur(); } });
  qx.addEventListener('click', (e) => { e.preventDefault(); input.value = ''; qx.hidden = true; runSearch(''); input.focus(); });
  // Swipe down on Now Playing closes it.
  {
    let y0 = null;
    now.addEventListener('pointerdown', (e) => { if (!e.target.closest('[data-scrub], [data-slider], button')) y0 = e.clientY; }, { passive: true });
    now.addEventListener('pointerup', (e) => { if (y0 != null && e.clientY - y0 > 70) closeNow(); y0 = null; }, { passive: true });
  }

  // ---- live updates: Home Assistant pushes the Echos' state; a change on the playing room asks Spotify again (at most every 1.5 s)
  const watched = new Set([...ROOMS.map((r) => r.entity).filter(Boolean), ...AUDIO_EVERYWHERE_ENTITIES, AUDIO_DENON]);
  const seenTitles = new Map();
  const echoSig = (v) => (v ? `${v.state}|${v.attrs && v.attrs.media_title}` : '');
  // v2.9.222: the states as Music opens are the baseline, so the very first change (paused to playing) is noticed too.
  { const e0 = ents(); for (const r of ROOMS) if (r.entity) seenTitles.set(r.entity, echoSig(e0[r.entity])); }
  let echoTimer = 0;
  offs.push(subscribe((type, id) => {
    if (closed) return;
    if (type !== 'entity' && type !== 'snapshot') return;
    if (type === 'entity' && !watched.has(id)) return;
    const e = ents();
    let changed = false;
    for (const r of ROOMS) {
      if (!r.entity) continue;
      const v = e[r.entity];
      const sig = echoSig(v);
      if (seenTitles.get(r.entity) !== sig) changed = true;
      seenTitles.set(r.entity, sig);
    }
    if (changed) { clearTimeout(echoTimer); echoTimer = setTimeout(() => fetchPlayer(true), 700); }
    paintPlayer();
  }));
  offs.push(() => clearTimeout(echoTimer));
  function poll() {
    clearTimeout(pollTimer);
    const p = S.player;
    const wait = document.hidden ? 60000 : p && p.active && p.playing ? 12000 : p && p.active ? 20000 : 45000;
    pollTimer = setTimeout(() => { if (!closed) fetchPlayer(false).finally(poll); }, wait);
  }
  tick = setInterval(() => { const p = cur(); if (!closed && p && p.active && p.playing) paintProgress(); }, 500);
  const onVis = () => { if (!document.hidden && !closed) fetchPlayer(false); };
  document.addEventListener('visibilitychange', onVis);
  offs.push(() => document.removeEventListener('visibilitychange', onVis));

  pageApi = {
    close: (immediate) => sheet.close(immediate),
    homeChanged: () => { if (!closed) paintHome(); },
    playerChanged: () => { if (!closed) { paintPlayer(); poll(); } },
    openNow,
  };

  // ---- first paint is done (from memory or localStorage); now refresh behind it
  paintPlayer();
  if (!S.home || Date.now() - S.homeAt > 60000) fetchHome().then((changed) => { if (changed && !closed) paintHome(); });
  fetchPlayer(false).then(() => { if (opts.now && !closed) openNow(); });
  if (opts.now) openNow();
  fetch('/api/room-images', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json()).then((j) => { if (j && j.ok) setRoomImages(j.images); }).catch(() => {});
  return sheet;
}

// Old entry points: the Media hub card, the sidebar and the full-screen Now Playing's art all open this page.
export const openMusicLanding = () => openMusic();
export const musicPageOpen = () => !!pageApi;
export const openAudio = (o = {}) => openMusic({ now: !!(o && (o.album || o.now)) });

// The library is read ahead when this module loads (the app fetches it in idle time after start), so the first open paints at once.
if (!S.homeAt) setTimeout(() => { if (!S.homeAt) fetchHome().catch(() => {}); }, 0);
