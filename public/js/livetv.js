// The Live TV popup: the Live TV app (tv-guide) inside SmartHome. Home (featured, rails, the group's channels), Guide (a time
// grid), search, a channel's detail, Watch (plays here, HLS through /api/tv/stream) and Watch on TV (tunes a room's TV through
// the Live TV app's room API). Everything goes through /api/tv/*, the server's narrow proxy to the app.
// v2.9.9: opens from memory (the last groups and Home show at once, then refresh quietly), groups and Home load together,
// every read is retried, and the long channel list paints in steps so the first screen is up at once.
import { esc, ms } from './util.js';
import { openSheet, svg, backRow, bindBack, setBackLabel } from './sheet.js';
import { whereHtml, paintRoomIn } from './movies.js';
import { sendToRoom as sendWith } from './movies-send.js';
import { roomPhotoUrl, setRoomImages } from './room-photos.js';
import { loadReminders, paintReminders, remindBtn, toggleReminder } from './remind.js';

const API = '/api/tv';
const MIN = 60e3;
const HOUR = 60 * MIN;
const DEF_GROUP = 'USA Premium';
const RAILS = [['favorites', 'Favorites'], ['sports', 'Sports'], ['news', 'News'], ['movies', 'Movies']];
const PX_MIN = 6; // guide: 30 minutes = 180 px
const GUIDE_H = 6;
const PAGE = 40;
const HLS_JS = '/js/vendor/hls.min.js?v=1.5.20';
const BUF = { liveSyncDuration: 3, liveMaxLatencyDuration: 15, maxLiveSyncPlaybackRate: 1.1, maxBufferLength: 8, maxMaxBufferLength: 16, backBufferLength: 10 };

const LS = { favs: 'sh.tv.favs', group: 'sh.tv.group', view: 'sh.tv.view', room: 'sh.tv.room', cid: 'sh.tv.cid', snap: 'sh.tv.snap', groups: 'sh.tv.groups' };
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const CID = (() => { let c = lsGet(LS.cid, ''); if (!/^[\w-]{6,40}$/.test(c)) { c = 'sh' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); lsSet(LS.cid, c); } return c; })();
const loadFavs = () => { try { const a = JSON.parse(lsGet(LS.favs, '[]')); return new Set(Array.isArray(a) ? a.filter((x) => /^[a-f0-9]{10}$/.test(x)) : []); } catch { return new Set(); } };

const u = (p) => (typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') ? API + p : '');
const cname = (n) => String(n || '').replace(/^(US|USA|NFL Teams)\s*:\s*/i, '').replace(/\s*\((D|East)\)\s*$/i, '').trim();
const initials = (n) => cname(n).replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'TV';
// one formatter, made once: toLocaleTimeString builds a new one per call, which was most of the popup's open time
const TF = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const fmtT = (t) => TF.format(t);
const fmtR = (p) => `${fmtT(p.s)} – ${fmtT(p.e)}`;
const pct = (p) => Math.max(0, Math.min(100, ((Date.now() - p.s) / (p.e - p.s)) * 100));
const left = (p) => { const m = Math.max(1, Math.round((p.e - Date.now()) / MIN)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m left`; };
const dayOf = (t) => { const d = new Date(t); const n = new Date(); const k = (x) => x.toDateString(); if (k(d) === k(n)) return 'Today'; n.setDate(n.getDate() + 1); if (k(d) === k(n)) return 'Tomorrow'; return d.toLocaleDateString('en-US', { weekday: 'short' }); };
const live = (p) => p && p.s <= Date.now() && p.e > Date.now();
const tint = (a) => { const c = a && a.color; return c ? `rgb(${c.map((v) => Math.round(v * 0.55 + 20)).join(',')})` : 'rgb(58, 46, 34)'; };

const PLAY = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const TV = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
const STAR = (on) => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>`;

// a read is tried three times; a write is sent once
async function api(p, opts = {}) {
  const tries = !opts.method || opts.method === 'GET' ? 3 : 1;
  for (let i = 0; ; i += 1) {
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 15000);
    let r = null; let j;
    try { r = await fetch(API + p, { cache: 'no-store', ...opts, signal: ac.signal }); if (r.ok) j = await r.json(); } catch { r = r && r.ok ? null : r; } finally { clearTimeout(timer); }
    if (r && r.ok && j !== undefined) return j;
    if ((r && r.status < 500) || i + 1 >= tries) { const e = new Error(`HTTP ${r ? r.status : 0}`); e.status = r ? r.status : 0; throw e; }
    await new Promise((ok) => setTimeout(ok, i ? 1200 : 400));
  }
}
// kept for the life of the page (and the last Home on the panel), so the popup reopens at once
const MEM = { groups: null, home: new Map() };
const snapGet = () => { try { const j = JSON.parse(lsGet(LS.snap, 'null')); return j && j.key && j.d && j.list ? j : null; } catch { return null; } };

const logoHtml = (c, cls = 'tv-lg') => `<span class="${cls}">${c && c.logo ? `<img src="${esc(u(c.logo))}" alt="" loading="lazy" decoding="async">` : ''}<b>${esc(initials(c && c.name))}</b></span>`;
const bar = (p) => `<span class="tv-pb"><i style="width:${pct(p).toFixed(1)}%"></i></span>`;

let hlsP = null;
function loadHls() {
  if (window.Hls) return Promise.resolve();
  return (hlsP = hlsP || new Promise((ok, bad) => { const s = document.createElement('script'); s.src = HLS_JS; s.onload = ok; s.onerror = () => { hlsP = null; bad(new Error('hls.js')); }; document.head.appendChild(s); }));
}

let roomsP = null; let roomsAt = 0;
const slug = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const getRooms = () => { if (Date.now() - roomsAt > 120e3) roomsP = null; return (roomsP = roomsP || (roomsAt = Date.now(), api('/rooms').then((d) => d.rooms || []).catch(() => { roomsP = null; return []; }))); };

export function openLiveTv() {
  const S = { view: lsGet(LS.view, 'home') === 'guide' ? 'guide' : 'home', group: lsGet(LS.group, DEF_GROUP), groups: [], favs: loadFavs(), chans: new Map(), alts: new Map(), closed: false, q: '', hls: null, playing: null, preT: 0, toastT: 0, guide: null, seq: 0, dseq: 0 };
  const html = `
    ${backRow('Live TV')}
    <div class="tv-top">
      <div class="tv-seg" role="tablist"><button type="button" class="chip" data-view="home" role="tab">${ms('home', 22)}Home</button><button type="button" class="chip" data-view="guide" role="tab">${ms('schedule', 22)}Guide</button></div>
      <label class="au-sbox glass tv-sbox"><span class="si">${svg('search', 22)}</span><input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search" aria-label="Search"><button type="button" class="au-clear" data-clear aria-label="Clear" hidden>${svg('close', 18)}</button></label>
    </div>
    <div class="au-chips tv-groups" data-groups></div>
    <div class="tv-scroll" data-scroll></div>
    <div class="tv-layer" data-detail hidden></div>
    <div class="tv-player" data-player hidden>
      <video playsinline></video>
      <div class="tv-vstate" data-vstate></div>
      ${backRow('Live TV', 'data-act="stop"')}
      <div class="tv-pov">
        <div class="tv-pinfo"><span data-plogo></span><div class="tv-ptx"><b data-ptitle></b><span data-psub></span></div><button type="button" class="tv-btn" data-act="tv">${TV}<span>Watch on TV</span></button></div>
      </div>
    </div>
    <div class="tv-toast" data-toast hidden></div>`;
  const sheet = openSheet({ cls: 'livetv', label: 'Live TV', html, onClose, page: true });
  const el = sheet.el;
  const goBack = () => {
    if (player && !player.hidden) { stopVideo(true); return; }
    if (whereEl()) { if (!S.sending) closeWhere(); return; }
    if (detail && !detail.hidden) { closeDetail(); return; }
    sheet.close();
  };
  bindBack(sheet, goBack);
  sheet.onEscape = () => {
    if (whereEl()) { if (!S.sending) closeWhere(); return true; }
    if (el.querySelector('.tv-lay')) { closeLayer(); return true; }
    if (player && !player.hidden) { stopVideo(true); return true; }
    if (detail && !detail.hidden) { closeDetail(); return true; }
    return false;
  };
  const $ = (s) => el.querySelector(s);
  const scroller = $('[data-scroll]'); const groupsEl = $('[data-groups]'); const detail = $('[data-detail]'); const player = $('[data-player]');
  const video = player.querySelector('video'); const input = $('input[type="search"]'); const clearBtn = $('[data-clear]');

  function onClose() {
    S.closed = true; closeWhere(); stopVideo(true); stopPrewarm(); clearInterval(S.tick); clearTimeout(S.toastT); clearTimeout(S.searchT); unfit();
  }

  // a logo or picture that fails to load leaves the initials or the tint behind it
  el.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.remove(); }, true);

  // ---------- toast ----------
  function toast(text, kind = '', msHold = 2600) {
    const t = $('[data-toast]'); clearTimeout(S.toastT);
    t.textContent = text; t.className = `tv-toast ${kind}`; t.hidden = false;
    if (msHold) S.toastT = setTimeout(() => { t.hidden = true; }, msHold);
  }

  // ---------- channels / favorites ----------
  const remember = (list) => { for (const c of list || []) if (c && c.id) S.chans.set(c.id, { ...(S.chans.get(c.id) || {}), ...c }); };
  function setFav(id, on) {
    if (on) S.favs.add(id); else S.favs.delete(id);
    lsSet(LS.favs, JSON.stringify([...S.favs]));
    for (const b of el.querySelectorAll(`[data-act="fav"][data-c="${id}"]`)) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.innerHTML = `${STAR(on)}<span>${on ? 'Favorited' : 'Favorite'}</span>`; }
    paintGroups();
    if (S.view === 'home' && !S.q) S.homeDirty = true;
  }

  // ---------- groups ----------
  function paintGroups() {
    const items = [...(S.favs.size ? [['__fav', 'Favorites']] : []), ...S.groups.map((g) => [g.name, g.name || 'Other'])];
    groupsEl.innerHTML = items.map(([k, n]) => `<button type="button" class="chip ${k === S.group ? 'on' : 'off'}" data-group="${esc(k)}">${k === '__fav' ? STAR(true) : ''}${esc(n)}</button>`).join('');
    const on = groupsEl.querySelector('.chip.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  async function loadGroups() {
    try { const d = await api('/groups'); S.groups = d.groups || []; MEM.groups = S.groups; lsSet(LS.groups, JSON.stringify(S.groups)); } catch { S.groups = MEM.groups || S.groups || []; }
    if (S.closed) return;
    const ok = S.group === '__fav' ? S.favs.size : S.groups.some((g) => g.name === S.group);
    if (!ok) S.group = (S.groups.find((g) => g.name === DEF_GROUP) || S.groups[0] || { name: '' }).name;
    paintGroups();
  }
  function setGroup(g) { if (g === S.group) return; S.group = g; lsSet(LS.group, g); paintGroups(); render(); }

  // ---------- views ----------
  function setView(v) {
    S.view = v; lsSet(LS.view, v);
    for (const b of el.querySelectorAll('[data-view]')) { const on = b.dataset.view === v && !S.q; b.classList.toggle('on', on); b.classList.toggle('off', !on); b.setAttribute('aria-selected', String(on)); }
    el.classList.toggle('tv-gv', v === 'guide' && !S.q);
  }
  function render() {
    setView(S.view); groupsEl.hidden = !!S.q;
    if (S.q) return runSearch();
    return S.view === 'guide' ? renderGuide() : renderHome();
  }
  const groupQuery = () => (S.group === '__fav' ? `ids=${encodeURIComponent([...S.favs].join(',') || 'none')}` : `group=${encodeURIComponent(S.group)}`);

  // Home: featured, rails, then the group's channels with what is on now
  const card = (x, big) => {
    const p = x.now; const a = x.art || {}; const img = big ? a.hero || a.thumb : a.thumb || a.hero;
    return `<button type="button" class="tv-cd${big ? ' big' : ''}${img ? '' : ' noart'}" data-c="${x.ch.id}" style="--tint:${tint(a)}">
      <span class="tv-ci">${img ? `<img src="${esc(u(img))}" alt="" loading="lazy" decoding="async">` : logoHtml(x.ch, 'tv-mark')}${img ? logoHtml(x.ch, 'tv-lg sm') : ''}${p && live(p) ? bar(p) : ''}</span>
      <span class="tv-ct">${esc(p ? p.t : x.ch.short || cname(x.ch.name))}</span>
      <span class="tv-cs">${esc(x.ch.short || cname(x.ch.name))}${p && live(p) ? ` · ${left(p)}` : ''}</span></button>`;
  };
  const chRow = (c) => {
    const p = c.now; const n = c.next;
    return `<button type="button" class="tv-row" data-c="${c.id}">${logoHtml(c)}<span class="tv-num">${c.num ?? ''}</span>
      <span class="tv-rt"><b>${esc(p ? p.t : cname(c.name))}</b><span>${esc(cname(c.name))}${p ? ` · ${fmtR(p)}` : ''}</span>${p && live(p) ? bar(p) : ''}</span>
      <span class="tv-rn">${n ? `<em>${fmtT(n.s)}</em><span>${esc(n.t)}</span>` : ''}</span></button>`;
  };
  const homeKey = () => `${S.group}|${[...S.favs].join(',')}`;
  async function renderHome() {
    const seq = ++S.seq; S.homeDirty = false;
    const key = homeKey();
    const fav = [...S.favs].join(',');
    // the last Home for this group shows at once while the fresh one loads
    let mem = MEM.home.get(key);
    if (!mem) { const sn = snapGet(); if (sn && sn.key === key) mem = { at: 0, d: sn.d, list: sn.list }; }
    if (mem && (S.painted !== key || !scroller.querySelector('.tv-home:not(.tv-wait)'))) paintHome(mem.d, mem.list, seq);
    else if (!scroller.querySelector('.tv-home')) scroller.innerHTML = '<div class="tv-home tv-wait"></div>';
    let d; let list;
    try {
      [d, list] = await Promise.all([
        api(`/home?group=${encodeURIComponent(S.group)}${fav ? `&fav=${encodeURIComponent(fav)}` : ''}`),
        api(`/now?${groupQuery()}&limit=200`),
      ]);
    } catch { if (seq === S.seq && !mem && !scroller.querySelector('.tv-home:not(.tv-wait)')) scroller.innerHTML = '<div class="tv-empty">Live TV is not reachable</div>'; return; }
    if (seq !== S.seq || S.closed) return;
    const snap = JSON.stringify({ key, d, list });
    const same = mem && S.painted === key && scroller.querySelector('.tv-home:not(.tv-wait)') && JSON.stringify({ key, d: mem.d, list: mem.list }) === snap;
    if (!d.pending) { MEM.home.set(key, { at: Date.now(), d, list }); lsSet(LS.snap, snap); }
    if (!same) paintHome(d, list, seq);
    if (d.pending) setTimeout(() => { if (seq === S.seq && !S.closed && S.view === 'home' && !S.q) renderHome(); }, 2500);
  }
  function paintHome(d, list, seq) {
    S.painted = homeKey();
    for (const k of ['hero', 'favorites', 'sports', 'news', 'movies']) remember((d[k] || []).map((x) => ({ ...x.ch, now: x.now, next: x.next })));
    remember(list.channels);
    const rails = RAILS.map(([k, n]) => ((d[k] || []).length ? `<section class="tv-rail"><h3>${n}</h3><div class="tv-hs">${d[k].map((x) => card(x)).join('')}</div></section>` : '')).join('');
    const chans = list.channels || [];
    const y = scroller.scrollTop;
    // the first rows paint now, the rest of a long list just after, so the Fire shows the screen at once
    const FIRST = 40;
    scroller.innerHTML = `<div class="tv-home">
      ${(d.hero || []).length ? `<div class="tv-hs tv-hero">${d.hero.map((x) => card(x, true)).join('')}</div>` : ''}
      ${rails}
      <section class="tv-list" data-list><h3>${esc(S.group === '__fav' ? 'Favorites' : S.group)}</h3>${chans.slice(0, FIRST).map(chRow).join('') || '<div class="tv-empty">No channels</div>'}</section></div>`;
    if (chans.length > FIRST) {
      setTimeout(() => {
        if (seq !== S.seq || S.closed) return;
        const sec = scroller.querySelector('[data-list]'); if (sec) sec.insertAdjacentHTML('beforeend', chans.slice(FIRST).map(chRow).join(''));
        scroller.scrollTop = y;
      }, 60);
    }
    scroller.scrollTop = y;
  }

  // Guide: channels down the left, 30-minute columns across, a line at now; more rows load at the bottom
  function guideWindow() { const now = Date.now(); const from = Math.floor(now / (30 * MIN)) * 30 * MIN; return { from, to: from + GUIDE_H * HOUR }; }
  const xOf = (t, from) => Math.round(((t - from) / MIN) * PX_MIN);
  function guideRow(c, w) {
    const progs = (c.p || []).filter((p) => p.e > w.from && p.s < w.to);
    const cells = progs.map((p) => {
      const x0 = Math.max(0, xOf(p.s, w.from)); const x1 = Math.min(xOf(w.to, w.from), xOf(p.e, w.from));
      return `<button type="button" class="tv-gp${live(p) ? ' now' : ''}" data-p="${p.id}" data-c="${c.id}" style="left:${x0}px;width:${Math.max(0, x1 - x0 - 4)}px"><b>${esc(p.t)}</b><span>${fmtR(p)}</span></button>`;
    }).join('');
    return `<div class="tv-gr"><button type="button" class="tv-gc" data-c="${c.id}">${logoHtml(c)}<span><b>${esc(cname(c.name))}</b><em>${c.num ?? ''}</em></span></button><div class="tv-gl">${cells || `<button type="button" class="tv-gp none" data-c="${c.id}" style="left:0;width:${xOf(w.to, w.from) - 4}px"><b>${esc(cname(c.name))}</b></button>`}</div></div>`;
  }
  async function renderGuide() {
    const seq = ++S.seq; const w = guideWindow();
    const cols = []; for (let t = w.from; t < w.to; t += 30 * MIN) cols.push(`<span style="left:${xOf(t, w.from)}px">${fmtT(t)}</span>`);
    scroller.innerHTML = `<div class="tv-guide" style="--gw:${xOf(w.to, w.from)}px"><div class="tv-gh"><span class="tv-gcorner">${esc(dayOf(w.from))}</span><div class="tv-gt">${cols.join('')}</div></div><div class="tv-gb" data-gb></div><i class="tv-now" data-now></i></div>`;
    S.guide = { w, offset: 0, total: Infinity, busy: false, seq };
    moveNow(); await guideMore();
  }
  async function guideMore() {
    const g = S.guide; if (!g || g.busy || g.offset >= g.total || S.view !== 'guide' || S.q) return;
    g.busy = true;
    let d;
    try { d = await api(`/guide?${groupQuery()}&from=${g.w.from}&to=${g.w.to}&offset=${g.offset}&limit=${PAGE}`); } catch { g.busy = false; if (!g.offset) $('[data-gb]').innerHTML = '<div class="tv-empty">Live TV is not reachable</div>'; return; }
    if (S.guide !== g || S.closed) return;
    remember(d.channels.map(({ p, ...c }) => { const n = (p || []).find(live) || null; return { ...c, p, now: n, next: (p || []).find((x) => x.s >= (n ? n.e : Date.now())) || null }; }));
    g.total = d.total; g.offset += d.channels.length; g.busy = false;
    const gb = $('[data-gb]'); if (!gb) return;
    gb.insertAdjacentHTML('beforeend', d.channels.map((c) => guideRow(c, g.w)).join('') || (g.offset ? '' : '<div class="tv-empty">No channels</div>'));
    if (!d.channels.length) g.total = g.offset;
    if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 600) guideMore();
  }
  function moveNow() { const g = S.guide; const n = $('[data-now]'); if (!g || !n) return; const x = xOf(Date.now(), g.w.from); n.style.left = `${x}px`; n.hidden = x < 0 || x > xOf(g.w.to, g.w.from); }
  scroller.addEventListener('scroll', () => {
    if (S.view === 'guide' && !S.q && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 600) guideMore();
    if (Date.now() > (S.quiet || 0)) blurInput();
  }, { passive: true });

  // Search: channels and shows
  async function runSearch() {
    const q = S.q; const seq = ++S.seq;
    if (q.length < 2) { scroller.innerHTML = ''; return; }
    let d; try { d = await api(`/search?q=${encodeURIComponent(q)}`); } catch { return; }
    if (seq !== S.seq || S.closed) return;
    remember(d.channels);
    let h = '';
    if (d.channels.length) h += `<section class="tv-list"><h3>Channels</h3>${d.channels.map((c) => `<button type="button" class="tv-row" data-c="${c.id}">${logoHtml(c)}<span class="tv-num">${c.num ?? ''}</span><span class="tv-rt"><b>${esc(cname(c.name))}</b><span>${esc(c.group || '')}</span></span></button>`).join('')}</section>`;
    if (d.programmes.length) h += `<section class="tv-list"><h3>Shows</h3>${d.programmes.map((p) => `<button type="button" class="tv-row" data-p="${p.id}" data-c="${p.channel.id}">${logoHtml(p.channel)}<span class="tv-num"></span><span class="tv-rt"><b>${live(p) ? '<i class="tv-live">LIVE</i>' : ''}${esc(p.t)}</b><span>${esc(cname(p.channel.name))} · ${dayOf(p.s)} ${fmtR(p)}</span></span></button>`).join('')}</section>`;
    S.quiet = Date.now() + 400;
    scroller.innerHTML = h || '<div class="tv-empty">No results</div>';
    scroller.scrollTop = 0;
  }
  input.addEventListener('input', () => {
    const v = input.value.trim(); clearBtn.hidden = !input.value; clearTimeout(S.searchT);
    S.searchT = setTimeout(() => { const was = !!S.q; S.q = v.length >= 2 ? v : ''; if (S.q || was) render(); }, 250);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  clearBtn.addEventListener('click', (e) => { e.preventDefault(); input.value = ''; clearBtn.hidden = true; const was = !!S.q; S.q = ''; if (was) render(); input.focus(); });
  const blurInput = () => { if (document.activeElement === input) input.blur(); };
  el.addEventListener('pointerdown', (ev) => { if (document.activeElement === input && !ev.target.closest('.tv-sbox')) input.blur(); }, true);

  // ---------- detail ----------
  function prewarm(id) {
    stopPrewarm();
    const ping = () => fetch(`${API}/prewarm/${id}?b=low&cid=${encodeURIComponent(CID)}`, { method: 'POST' }).catch(() => {});
    ping(); let n = 0;
    S.preT = setInterval(() => { if (++n > 12 || S.closed) return stopPrewarm(); ping(); }, 15e3);
  }
  function stopPrewarm() { clearInterval(S.preT); S.preT = 0; }
  const acts = (c, p) => `<div class="tv-acts"><button type="button" class="tv-watch" data-act="watch" data-c="${c.id}">${PLAY}<span>Watch</span></button><button type="button" class="tv-btn" data-act="tv" data-c="${c.id}">${TV}<span>Watch on TV</span></button><button type="button" class="tv-btn${S.favs.has(c.id) ? ' on' : ''}" data-act="fav" data-c="${c.id}" aria-pressed="${S.favs.has(c.id)}">${STAR(S.favs.has(c.id))}<span>${S.favs.has(c.id) ? 'Favorited' : 'Favorite'}</span></button>${p && p.s > Date.now() ? remindBtn(`tv:${c.id}:${p.s}`) : ''}</div>`;
  function detailHtml(c, p, next) {
    const a = (p && p.art) || {}; const img = a.hero || a.thumb;
    const src = img ? esc(u(img)) : '';
    return `<div class="tv-dt" style="--tint:${tint(a)}">
      <div class="tv-dbg" aria-hidden="true">${src ? `<img src="${src}" alt="" decoding="async">` : ''}</div>
      ${backRow(p ? p.t : cname(c.name), 'data-act="back"')}
      <div class="tv-dt-body">
        <div class="tv-dart">${src ? `<img src="${src}" alt="" decoding="async">` : logoHtml(c, 'tv-mark')}</div>
        <div class="tv-dtx">
          <h2>${esc(p ? p.t : cname(c.name))}</h2>
          ${p ? `<div class="tv-dmeta">${live(p) ? '' : `${dayOf(p.s)} · `}${fmtR(p)}${p.st ? ` · ${esc(p.st)}` : ''}</div>` : ''}
          ${p && live(p) ? `<div class="tv-dprog">${bar(p)}<span>${left(p)}</span></div>` : ''}
          ${p && p.desc ? `<p class="tv-desc">${esc(p.desc)}</p>` : ''}
          ${next ? `<div class="tv-next">Up Next <b>${esc(next.t)}</b> <em>${fmtT(next.s)}</em></div>` : ''}
        </div>
      </div>
      <div class="tv-dt-bar">${acts(c, p)}<div class="tv-alts" data-alts="${c.id}"></div></div>
    </div>`;
  }
  loadReminders().then(() => { if (!S.closed) paintReminders(detail); });
  async function openDetail(id, pid) {
    const seq = ++S.dseq;
    const c0 = S.chans.get(id) || { id, name: '' };
    detail.hidden = false; detail.innerHTML = detailHtml(c0, pid ? null : c0.now, c0.next); detail.scrollTop = 0;
    prewarm(id);
    let c = c0; let p = null; let next = c0.next || null;
    try {
      if (!pid) { const info = await api(`/play/${id}`); c = { ...c0, ...info.channel }; next = info.next || null; if (info.now) pid = info.now.id; S.chans.set(id, { ...S.chans.get(id), ...info.channel, now: info.now, next: info.next }); }
      if (pid) p = await api(`/program/${pid}`);
    } catch { /* keep what we have */ }
    if (S.closed || detail.hidden || seq !== S.dseq) return;
    if (p && c0.p) { const i = c0.p.findIndex((x) => x.id === p.id); if (i >= 0 && c0.p[i + 1]) next = c0.p[i + 1]; }
    S.prog = p; S.progCh = c;
    detail.innerHTML = detailHtml(c, p, next && (!p || next.id !== p.id) ? next : null);
    loadAlts(id);
  }
  const altRow = (a) => `<button type="button" class="tv-row sm" data-c="${a.id}" data-act="altplay">${logoHtml(a)}<span class="tv-num">${a.num ?? ''}</span><span class="tv-rt"><b>${esc(a.short || cname(a.name))}${a.tag ? ` <em>${esc(a.tag)}</em>` : ''}</b><span>${a.now ? esc(a.now.t) : ''}</span></span><span class="tv-pl">${PLAY}</span></button>`;
  async function loadAlts(id) {
    let d; try { d = await api(`/alts/${id}`); } catch { return; }
    const box = detail.querySelector(`[data-alts="${id}"]`); if (!box || !(d.alts || []).length) return;
    remember(d.alts);
    S.alts.set(id, d.alts);
    box.innerHTML = `<button type="button" class="tv-btn" data-act="alts" data-c="${id}">More</button>`;
  }
  function openAlts(id) {
    const alts = S.alts.get(id);
    if (!alts || !alts.length) return;
    layer(`<div class="tv-card tv-feeds"><b class="tv-ct2">Other feeds</b><div class="tv-feeds-list">${alts.map(altRow).join('')}</div></div>`);
  }
  function closeDetail() { detail.hidden = true; detail.innerHTML = ''; stopPrewarm(); }

  // ---------- player ----------
  const vstate = (t, err) => { const v = $('[data-vstate]'); v.textContent = t || ''; v.classList.toggle('on', !!t); v.classList.toggle('err', !!err); };
  async function play(id) {
    stopPrewarm(); stopVideo(false);
    player.hidden = false; el.classList.add('tv-playing'); vstate('Tuning…');
    const c0 = S.chans.get(id) || { id, name: '' };
    paintPlayer(c0, c0.now);
    let info;
    try { info = await api(`/play/${id}`); } catch { vstate('Channel unavailable', true); return; }
    if (S.closed || player.hidden) return;
    S.playing = { id, info };
    S.chans.set(id, { ...S.chans.get(id), ...info.channel, now: info.now, next: info.next });
    paintPlayer(info.channel, info.now, info.next);
    attach(u(info.url));
  }
  function paintPlayer(c, now, next) {
    player.dataset.c = c.id || '';
    player.querySelector('[data-plogo]').innerHTML = logoHtml(c);
    player.querySelector('[data-ptitle]').textContent = now ? now.t : cname(c.name);
    player.querySelector('[data-psub]').textContent = [`${c.num != null ? `${c.num} · ` : ''}${cname(c.name)}`, now ? fmtR(now) : '', next ? `Next: ${next.t}` : ''].filter(Boolean).join('  ·  ');
    player.querySelector('[data-act="tv"]').dataset.c = c.id || '';
    const back = player.querySelector('[data-act="stop"] span');
    if (back) back.textContent = now ? now.t : cname(c.name) || 'Live TV';
  }
  async function attach(src) {
    const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') && !/Chrome|Android|Firefox/i.test(navigator.userAgent);
    if (!nativeHls) { try { await loadHls(); } catch { /* fall through */ } }
    if (S.closed || player.hidden || !S.playing) return;
    const sep = src.includes('?') ? '&' : '?'; const url = `${src}${sep}b=low`;
    clearTimeout(S.failT);
    S.failT = setTimeout(() => { if (!(video.currentTime > 0 && !video.paused)) fail(); }, 15000);
    video.onplaying = () => { clearTimeout(S.failT); vstate(''); };
    video.onwaiting = () => vstate('Buffering…');
    if (!nativeHls && window.Hls && window.Hls.isSupported()) {
      const H = window.Hls;
      const h = new H({ ...BUF, enableWorker: false, lowLatencyMode: false, manifestLoadingTimeOut: 45000, manifestLoadingMaxRetry: 2, levelLoadingTimeOut: 20000 });
      let rec = 0;
      h.on(H.Events.MANIFEST_PARSED, () => video.play().catch(playErr));
      h.on(H.Events.ERROR, (_e, d) => {
        if (!d.fatal) return;
        if (d.type === H.ErrorTypes.MEDIA_ERROR && ++rec <= 2) return h.recoverMediaError();
        fail();
      });
      h.loadSource(url); h.attachMedia(video); S.hls = h;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url; video.onerror = () => fail(); video.play().catch(playErr);
    } else vstate('Channel unavailable', true);
  }
  function playErr(e) { if (e && e.name === 'NotAllowedError') { video.muted = true; video.play().catch(() => fail()); } else if (!(e && e.name === 'AbortError')) fail(); }
  function fail() { clearTimeout(S.failT); if (S.playing) vstate('Channel unavailable', true); }
  function stopVideo(hide = true) {
    clearTimeout(S.failT);
    if (S.hls) { try { S.hls.destroy(); } catch { /* gone */ } S.hls = null; }
    try { video.pause(); } catch { /* none */ }
    video.removeAttribute('src'); try { video.load(); } catch { /* none */ }
    S.playing = null; vstate('');
    if (hide) { player.hidden = true; el.classList.remove('tv-playing'); }
  }
  let povT = 0;
  const showPov = () => { player.classList.add('pov'); clearTimeout(povT); povT = setTimeout(() => player.classList.remove('pov'), 4000); };
  player.addEventListener('click', (e) => { if (!e.target.closest('button')) { if (player.classList.contains('pov')) { player.classList.remove('pov'); clearTimeout(povT); } else showPov(); } });

  // ---------- Watch on TV ----------
  async function watchOnTv(id) {
    if (!id) return;
    const rooms = await getRooms();
    if (S.closed) return;
    // v2.9.229: the same Where do you want to watch? picker as Movies and Sports (room photos, custom uploads included).
    // v2.9.267: This Device first (plays here, like Watch), so the picker always opens, even with one room or none.
    const imgs = await fetch('/api/room-images', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (S.closed) return;
    if (imgs && imgs.images) setRoomImages(imgs.images);
    const ch = S.chans.get(id) || {};
    const cards = rooms.map((r) => ({ id: r.id, name: r.name, photo: roomPhotoUrl({ key: slug(r.name), name: r.name }), line: 'Live TV' })); // v2.9.254: never the player app's name (TiviGlass, TiviMate)
    const last = lsGet(LS.room, '');
    closeLayer(); closeWhere();
    S.whereId = id;
    // on the page itself (like Movies and Sports) so it covers the sidebar too; its taps are its own
    document.body.insertAdjacentHTML('beforeend', whereHtml({ title: cname(ch.name || '') || 'Live TV' }, cards, cards.some((c) => c.id === last) ? last : '', '', { tablet: true, tabletLabel: 'This Device', suffix: ch.num != null ? ` · Ch ${ch.num}` : '' }));
    const m = document.body.lastElementChild;
    m.classList.add('ltv-where');
    m.addEventListener('click', (e) => {
      if (S.sending) return;
      if (e.target === m || e.target.closest('[data-close]')) { closeWhere(); return; }
      if (e.target.closest('[data-tablet]')) { closeWhere(); if (S.playing && S.playing.id === id && !player.hidden) return; closeDetail(); play(id); return; }
      const rb = e.target.closest('[data-room]');
      if (rb) sendFromWhere(rb.dataset.room);
    });
  }
  const whereEl = () => document.querySelector('body > .ltv-where');
  function closeWhere() { const m = whereEl(); if (m) m.remove(); }
  async function sendFromWhere(roomId) {
    const id = S.whereId;
    const room = (await getRooms()).find((r) => r.id === roomId);
    if (!room || S.closed) return closeWhere();
    const ch = S.chans.get(id) || {};
    if (room.maxDigits && ch.num != null && String(ch.num).length > room.maxDigits) { closeWhere(); return manualTune(room, id, ch.num, room.maxDigits); }
    S.sending = true;
    let res = null;
    const ok = await sendWith({
      room,
      onState: ({ state, text }) => { const m = whereEl(); if (m) paintRoomIn(m, room.id, state, text); },
      post: async () => {
        const r = await fetch(`${API}/rooms/${encodeURIComponent(room.id)}/watch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelId: id }) });
        res = await r.json().catch(() => ({}));
        return res;
      },
    });
    S.sending = false;
    if (S.closed) return undefined;
    if (ok) { lsSet(LS.room, room.id); setTimeout(() => { if (!S.sending) closeWhere(); }, 1800); }
    else if (res && res.maxDigits && res.sent) { closeWhere(); manualTune(room, id, res.sent, res.maxDigits); }
    return undefined;
  }
  async function sendToRoom(room, id) {
    closeLayer();
    const ch = S.chans.get(id) || {};
    if (room.maxDigits && ch.num != null && String(ch.num).length > room.maxDigits) return manualTune(room, id, ch.num, room.maxDigits);
    toast(`Sending to ${room.name}`, 'busy', 0);
    try {
      const r = await fetch(`${API}/rooms/${encodeURIComponent(room.id)}/watch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelId: id }) });
      const j = await r.json().catch(() => ({}));
      if (S.closed) return;
      if (j.ok) { lsSet(LS.room, room.id); toast(`Playing in ${j.room || room.name}`, 'ok'); }
      else if (j.maxDigits && j.sent) { toast('', '', 1); manualTune(room, id, j.sent, j.maxDigits); }
      else toast(j.error || `Couldn't tune ${room.name}`, 'err', 4000);
    } catch { if (!S.closed) toast(`Couldn't reach ${room.name}`, 'err', 4000); }
  }
  async function manualTune(room, id, num, maxD) {
    let alts = []; try { alts = (await api(`/alts/${id}`)).alts || []; } catch { /* none */ }
    const alt = alts.find((a) => a.num != null && String(a.num).length <= maxD);
    if (alt) remember([alt]);
    const ch = S.chans.get(id) || {};
    layer(`<div class="tv-card"><b class="tv-ct2">Tune manually</b><div class="tv-mn">${esc(String(num))}</div>${ch.name ? `<div class="tv-mc">${esc(cname(ch.name))}</div>` : ''}<div class="tv-mb">${alt ? `<button type="button" class="tv-btn" data-alt="${alt.id}" data-room="${esc(room.id)}">${PLAY}<span>Play ${esc(String(alt.num))}</span></button>` : ''}<button type="button" class="tv-watch" data-ok>OK</button></div></div>`);
  }
  function layer(h) { closeLayer(); const d = document.createElement('div'); d.className = 'tv-lay'; d.innerHTML = h; el.append(d); }
  function closeLayer() { const d = el.querySelector('.tv-lay'); if (d) d.remove(); }

  // ---------- taps ----------
  el.addEventListener('click', async (e) => {
    // v2.9.12: only this popup's own elements count; <body data-view> (Home's screen) used to swallow every tap below the tabs
    const t0 = e.target; const t = { closest: (sel) => { const x = t0.closest(sel); return x && el.contains(x) ? x : null; } };
    const lay = t.closest('.tv-lay');
    if (lay) {
      if (t0 === lay || t.closest('[data-ok]')) return closeLayer();
      const rb = t.closest('[data-room]');
      if (rb) {
        const rooms = await getRooms(); const room = rooms.find((r) => r.id === rb.dataset.room);
        if (!room) return closeLayer();
        if (rb.dataset.alt) return sendToRoom({ ...room, maxDigits: 0 }, rb.dataset.alt);
        return sendToRoom(room, rb.dataset.c);
      }
      const alt = t.closest('[data-act="altplay"]');
      if (alt) { closeLayer(); closeDetail(); return play(alt.dataset.c); }
      return;
    }
    const v = t.closest('[data-view]'); if (v) { if (S.q) { input.value = ''; clearBtn.hidden = true; S.q = ''; } S.view = v.dataset.view; render(); return; }
    const g = t.closest('[data-group]'); if (g) { setGroup(g.dataset.group); return; }
    const rb = t.closest('[data-remind]');
    if (rb) { const p = S.prog; const r = await toggleReminder({ key: rb.dataset.remind, title: p.t, sub: cname(S.progCh.name), start: p.s }); if (!S.closed) { paintReminders(detail); toast(r.text, r.err ? 'err' : ''); } return; }
    const a = t.closest('[data-act]');
    if (a) {
      const id = a.dataset.c || player.dataset.c;
      if (a.dataset.act === 'back') return closeDetail();
      if (a.dataset.act === 'stop') return stopVideo(true);
      if (a.dataset.act === 'watch' || a.dataset.act === 'altplay') { closeDetail(); return play(id); }
      if (a.dataset.act === 'tv') return watchOnTv(id);
      if (a.dataset.act === 'fav') return setFav(id, !S.favs.has(id));
      if (a.dataset.act === 'alts') return openAlts(id);
    }
    const c = t.closest('[data-c]');
    if (c && !player.contains(c)) openDetail(c.dataset.c, c.dataset.p ? Number(c.dataset.p) : 0);
  });

  // ---------- keyboard on the Fire / iPad ----------
  const vv = window.visualViewport; let kbCovered = 0; let kbTimer = 0;
  function fit() {
    kbTimer = 0; if (S.closed || !vv) return;
    const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop); const up = covered > 80;
    sheet.scrim.classList.toggle('kb', up);
    if (up) { sheet.scrim.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`); sheet.scrim.style.setProperty('--kb', `${covered}px`); }
    else { sheet.scrim.style.removeProperty('--vv-top'); sheet.scrim.style.removeProperty('--kb'); }
    kbCovered = up ? covered : 0;
  }
  function onViewport() { if (!vv) return; const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop); clearTimeout(kbTimer); if (covered < kbCovered) kbTimer = setTimeout(fit, 300); else fit(); }
  function unfit() { clearTimeout(kbTimer); if (vv) { vv.removeEventListener('resize', onViewport); vv.removeEventListener('scroll', onViewport); } }
  if (vv) { vv.addEventListener('resize', onViewport); vv.addEventListener('scroll', onViewport); }

  // keep times, bars and the now line current
  S.tick = setInterval(() => {
    if (S.closed) return;
    moveNow();
    if (S.view === 'home' && !S.q && !S.playing && detail.hidden && (S.homeDirty || Date.now() - (S.homeAt || 0) > 5 * MIN)) { S.homeAt = Date.now(); renderHome(); }
  }, 30e3);
  S.homeAt = Date.now();

  setView(S.view);
  // groups and Home load together: the stored group is used right away and checked when the groups arrive
  if (!MEM.groups) { try { const g = JSON.parse(lsGet(LS.groups, 'null')); if (Array.isArray(g)) MEM.groups = g; } catch { /* none */ } }
  if (MEM.groups) { S.groups = MEM.groups; paintGroups(); }
  const first = S.group;
  render();
  loadGroups().then(() => { if (!S.closed && S.group !== first) render(); });
  if (!(video.canPlayType('application/vnd.apple.mpegurl') && !/Chrome|Android|Firefox/i.test(navigator.userAgent))) setTimeout(() => loadHls().catch(() => {}), 1500);
  return sheet;
}
