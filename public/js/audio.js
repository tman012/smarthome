// Music: an art-first library beside an art-tinted Now Playing panel. The library uses horizontal art rails under All,
// grids under the collection filters and grouped search results. Rows, artwork and controls are patched in place.
import { subscribe, audioPost, audioPostResult, withOverlays, spotifySections, spotifySection, spotifySearch, spotifyDetail, spotifyWebStatus, spotifyConnect, spotifyNow, spotifySaved, spotifyEdit, spotifyAlbumOf } from './store.js';
import { openSheet, svg, playPauseIcons, backRow, bindBack, setBackLabel } from './sheet.js';
import * as C from './controls.js';
import { mountStepper, stepperHtml } from './volstep.js';
import { AUDIO_ROOMS, AUDIO_DENON, AUDIO_SPOTIFY, AUDIO_EVERYWHERE_ENTITIES } from './layout.js';
import { liveRooms, audioPlaying } from './summary.js';
import { mountArt } from './art.js';
import { blurredBackdrop, mountProgress } from './nowkit.js';
import { paintResults, paintDetail, paintArt, revealList } from './library.js';
import { openPlayTo } from './playto.js';
import { openActions, openConfirm, openName, openPick } from './aumenu.js';
import { nowDevice, isEverywhere, reopenNow, roomsText, volumeRoute, rowVolume, roomList, activeRoom, watchStart, playItemOn } from './playing.js';
import { ai } from './aicons.js';

const LAST = 'sh.audio.last';
// The speaker a start was last sent to. The Play To picker opens with it checked.
const lastUsed = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const markUsed = (id) => { try { localStorage.setItem(LAST, id); } catch { /* storage unavailable */ } };

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };
const WATCH = new Set([...AUDIO_ROOMS.map((r) => r.entity), AUDIO_DENON, AUDIO_SPOTIFY, ...AUDIO_EVERYWHERE_ENTITIES]);
const dead = (v) => !v || v.state === 'unavailable' || v.state === 'unknown';
const FAIL_MS = 900;
const FAILED_MS = 3500;
const SETTLE_MS = 8000;
// A start stays "Starting…" until the chosen room's own Echo reports playing, for at most this long. Spotify and the Denon can
// report playing first; that is stale for this purpose and is ignored while it lasts. Kept at module level so closing and
// reopening the popup does not forget it.
const STARTING_MS = 30000;
let starting = null;

const TABS = [['all', 'All'], ['track', 'Songs'], ['playlist', 'Playlists'], ['artist', 'Artists'], ['album', 'Albums'], ['podcast', 'Podcasts']];
// The library section behind each chip when nothing is typed. All shows playlists and then Recently Played; Songs shows the songs
// among Recently Played.
const IDLE_IDS = { all: ['playlists', 'recent', 'albums', 'artists'], track: ['recent'], playlist: ['playlists'], artist: ['artists'], album: ['albums'], podcast: ['podcasts'] };
const SECTION_KIND = { playlists: 'playlist', artists: 'artist', albums: 'album', podcasts: 'podcast' };
const TOP_ROWS = 20;

const EQ = '<em class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></em>';

const HTML = `
  ${''}
  <div class="au-np idle" data-np>
    <div class="np-bg" data-np-bg><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
    <div class="np-shade"></div>
    <div class="np-in">
      <button type="button" class="mn-room" data-np-room aria-label="Room">${EQ}<span></span></button>
      <button type="button" class="mn-art" data-np-art aria-label="Album"><span class="art" data-art><img alt=""><img alt=""></span></button>
      <button type="button" class="mn-open" data-np-open aria-label="Now Playing"><span class="mn-tx"><b class="mn-t"></b><span class="mn-a"><span class="mn-by"></span></span></span></button>
      <div class="np-prog" data-np-prog hidden>
        <div class="pg-bar" data-bar role="slider" tabindex="0" aria-label="Position" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="pg-rail"><div class="pg-fill"></div></div><div class="pg-knob"></div></div>
        <div class="pg-time"><span data-el>0:00</span><span data-du>-0:00</span></div>
      </div>
      <div class="mn-ctl">
        <button type="button" class="nb sm" data-np-shuffle hidden aria-label="Shuffle" aria-pressed="false">${svg('shuffle', 22)}</button>
        <button type="button" class="nb" data-np-prev aria-label="Previous">${svg('prev', 26)}</button>
        <button type="button" class="nb lead" data-np-pp data-m="pause" hidden aria-label="Play or pause">${playPauseIcons(32)}</button>
        <button type="button" class="nb" data-np-next hidden aria-label="Next">${svg('next', 26)}</button>
        <button type="button" class="nb sm" data-np-repeat data-r="off" hidden aria-label="Repeat" aria-pressed="false">${svg('repeat', 22)}<i class="rp1">1</i></button>
      </div>
      <div class="mn-vol" data-np-vol hidden>${stepperHtml()}</div>
    </div>
  </div>
  <div class="au-main">
  <div class="au-bar">
    <button type="button" class="au-rb" data-back hidden aria-label="Back">${ai('back', 26)}</button>
    <div class="au-sbox glass" data-sbox>
      <span class="si">${ai('search', 24)}</span>
      <input type="search" data-search placeholder="Search" aria-label="Search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" maxlength="60">
      <button type="button" class="au-clear" data-clear hidden aria-label="Clear">${ai('clear', 24)}</button>
    </div>
    <button type="button" class="au-connect" data-connect hidden>Connect Spotify</button>
    <button type="button" class="au-rb" data-close aria-label="Close">${ai('close', 26)}</button>
  </div>
  <div class="au-chips" data-tabs role="group" aria-label="Filter">${TABS.map(([k, t]) => `<button type="button" class="chip off" data-tab="${k}" aria-pressed="false">${t}</button>`).join('')}</div>
  <div class="dt-head" data-dt-head hidden>
    <span class="ar" data-dt-art></span>
    <div class="dt-tx"><b data-dt-title></b><em data-dt-sub hidden></em>
      <div class="dt-acts"><button type="button" class="au-go dt-all" data-play-all>${ai('play', 24)}<span>Play</span></button><button type="button" class="mb dt-more" data-dt-more hidden aria-label="More">${ai('more', 26)}</button></div>
    </div>
  </div>
  <div class="au-scroll">
    <div class="au-detail" data-dt-body hidden></div>
    <div class="au-res" data-res hidden></div>
    <div class="au-empty" data-empty hidden>No results</div>
  </div>
  </div>`;
const STOP_HTML = `<button type="button" class="np-stop" data-np-stop>${ai('stop', 20)}<span>Stop All</span></button>`;

// The library outlives the popup for a minute so reopening it shows the rows at once.
const LIB_TTL = 60000;
const SEARCH_MS = 600;
const lib = { at: 0, sections: [], items: new Map(), connect: false };
// The Spotify Web API sign-in, as the server last said. Catalog search is on only while connected.
const NONE_CAPS = { playlistModify: false, libraryModify: false, libraryRead: false, followModify: false, followRead: false };
const web = { configured: false, connected: false, playlists: false, player: false, caps: { ...NONE_CAPS }, need: [] };
const details = new Map();
const searches = new Map();
// An album, a playlist, an artist or a show opens its own view; only songs and episodes go to Play To.
const DETAIL = new Set(['album', 'playlist', 'artist', 'podcast']);

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// The best match for what was typed (the earliest of the equally good ones), and the rest mixed across kinds so the list is not
// one kind after another.
function topAndRest(all, q) {
  const n = norm(q);
  let top = null;
  let best = -1;
  for (const it of all) {
    const t = norm(it.title);
    const s = t === n ? 3 : t.startsWith(n) ? 2 : t.includes(n) ? 1 : 0;
    if (s > best) { top = it; best = s; }
  }
  const lanes = new Map();
  for (const it of all) if (it !== top) { if (!lanes.has(it.kind)) lanes.set(it.kind, []); lanes.get(it.kind).push(it); }
  const rest = [];
  const arrays = [...lanes.values()];
  for (let i = 0; rest.length < TOP_ROWS && arrays.some((a) => i < a.length); i += 1) for (const a of arrays) if (i < a.length && rest.length < TOP_ROWS) rest.push(a[i]);
  return { top, rest };
}

export function openAudio(opts = {}) {
  if (starting && Date.now() >= starting.until) starting = null;
  if (Date.now() - lib.at > LIB_TTL) { lib.sections = []; lib.items = new Map(); lib.connect = false; }
  const sheet = openSheet({ cls: 'audio', label: 'Music', html: backRow('Music') + HTML, page: true, onClose: () => { closed = true; if (picker) picker.close(); off(); clearTimeout(settle); clearTimeout(failTimer); clearTimeout(startTimer); clearTimeout(searchTimer); clearTimeout(kbTimer); clearTimeout(errTimer); prog.stop(); if (searchCtl) searchCtl.abort(); if (detailCtl) detailCtl.abort(); unfit(); } });
  const el = sheet.el;
  bindBack(sheet);
  const $ = (s) => el.querySelector(s);
  const card = $('[data-np]');
  const bg = blurredBackdrop($('[data-np-bg]'));
  const art = mountArt($('[data-art]'), { hideEmpty: false, onShow: bg.show, onClear: bg.clear });
  const progEl = $('[data-np-prog]');
  const prog = mountProgress(progEl, { live: () => !closed });
  const shuffleBtn = $('[data-np-shuffle]');
  const repeatBtn = $('[data-np-repeat]');
  const [tTitle, tBy, tRoomBox] = [$('.mn-t'), $('.mn-by'), $('.mn-room')];
  const tRoom = tRoomBox.querySelector('span');
  const ppBtn = $('[data-np-pp]');
  const nextBtn = $('[data-np-next]');
  const prevBtn = $('[data-np-prev]');
  const stopBtn = (() => { const t = document.createElement('div'); t.innerHTML = STOP_HTML; return t.firstElementChild; })();
  const volBox = $('[data-np-vol]');
  const backBtn = $('[data-back]');
  const connectBtn = $('[data-connect]');
  const input = $('[data-search]');
  const clearBtn = $('[data-clear]');
  const tabsEl = $('[data-tabs]');
  const res = $('[data-res]');
  const empty = $('[data-empty]');
  const dtHead = $('[data-dt-head]');
  const dtBody = $('[data-dt-body]');
  const dtArt = $('[data-dt-art]');
  const dtTitle = $('[data-dt-title]');
  const dtSub = $('[data-dt-sub]');
  const dtMore = $('[data-dt-more]');
  const scroller = $('.au-scroll');

  let closed = false;
  let pending = null;
  let settle = 0;
  let failTimer = 0;
  let startTimer = 0;
  let searchTimer = 0;
  let errTimer = 0;
  let searchCtl = null;
  let cardId = null;
  let cardDev = null;
  let cardPlaying = false;
  let query = '';
  let tab = TABS.some(([k]) => k === opts.tab) ? opts.tab : 'all';
  let results = null;
  let picker = null;
  let libState = lib.sections.length ? 'done' : 'idle';
  let libKey = '';
  const view = [];
  let detailCtl = null;
  let failedUntil = 0;
  let failedRoom = null;
  let failedMove = false;
  let quietUntil = 0;
  let kbTimer = 0;
  let kbCovered = 0;
  let webState = 'idle';
  const asked = new Set();

  const ents = () => withOverlays();

  const items = roomList;

  const labelOf = (e, room) => { const hit = items(e).find(([k]) => k === room); return hit ? hit[1] : ''; };

  function flashErr() {
    stopBtn.classList.add('err');
    clearTimeout(errTimer);
    errTimer = setTimeout(() => stopBtn.classList.remove('err'), FAIL_MS);
  }

  function clearPending() { pending = null; clearTimeout(settle); }

  function failShow(room, ms, move = false) {
    failedUntil = Date.now() + ms;
    failedRoom = room;
    failedMove = move;
    clearTimeout(failTimer);
    failTimer = setTimeout(() => { failedUntil = 0; failedRoom = null; paint(); }, ms);
  }

  function settleStarting(e) {
    if (!starting) return;
    const how = starting.watch.state(e);
    if (how === 'playing') starting = null;
    else if (how === 'failed') { const { room, move } = starting; starting = null; failShow(room, FAILED_MS, move); }
  }

  // The device the mini player follows: the same one Now Playing does (see nowDevice).
  const cardDevice = (e) => nowDevice(e);

  // The speakers the volume stepper could move: every Echo that is playing, else the one Echo the mini player follows. Only a single one gets a stepper.
  function volTargets(e, v) {
    const can = (id) => e[id] && e[id].attrs.caps && e[id].attrs.caps.volume;
    const on = liveRooms(e).filter((r) => e[r.entity].state === 'playing' && can(r.entity)).map((r) => r.entity);
    if (on.length) return on;
    if (!v || isEverywhere(v.id)) return [];
    if (v.id !== AUDIO_SPOTIFY) return can(v.id) ? [v.id] : [];
    const src = String(v.attrs.source || '').toLowerCase();
    const hit = src ? liveRooms(e).find((r) => can(r.entity) && src.includes(r.short.toLowerCase())) : null;
    return hit ? [hit.entity] : [];
  }
  let volIds = [];
  const vol = mountStepper(volBox, () => volIds[0] || null);

  function paintCard(e) {
    const showStart = !!starting && !starting.move;
    const bad = !starting && failedUntil > Date.now() && !failedMove;
    const v = bad || showStart ? null : cardDevice(e);
    const wait = showStart;
    card.classList.toggle('idle', !v && !wait && !bad);
    el.classList.toggle('np-idle', !v && !wait && !bad);
    card.classList.toggle('wait', wait);
    card.classList.toggle('bad', bad);
    cardDev = v;
    if (!v) {
      cardId = null;
      cardPlaying = false;
      art.set('');
      setText(tTitle, wait ? 'Starting…' : bad ? 'Failed' : '');
      setText(tBy, '');
      setText(tRoom, wait ? labelOf(e, starting.room) : bad ? labelOf(e, failedRoom) : '');
      setHidden(tRoomBox, !tRoom.textContent);
      tRoomBox.disabled = true;
      tRoomBox.classList.remove('live');
      for (const b of [prevBtn, ppBtn, nextBtn, shuffleBtn, repeatBtn]) setHidden(b, false);
      if (ppBtn.dataset.m !== 'play') ppBtn.dataset.m = 'play';
      if (shuffleBtn.getAttribute('aria-pressed') !== 'false') { shuffleBtn.setAttribute('aria-pressed', 'false'); shuffleBtn.classList.remove('on'); }
      if (repeatBtn.dataset.r !== 'off') { repeatBtn.dataset.r = 'off'; repeatBtn.setAttribute('aria-pressed', 'false'); repeatBtn.classList.remove('on'); }
      prog.set(null);
      setHidden(progEl, true);
      volIds = [];
      setHidden(volBox, true);
      stopBtn.disabled = true;
      return;
    }
    cardId = v.id;
    const a = v.attrs;
    cardPlaying = v.state === 'playing';
    setText(tTitle, a.media_title);
    const room = roomsText(e, v);
    setText(tBy, a.media_artist || '');
    setText(tRoom, room);
    setHidden(tRoomBox, !room);
    tRoomBox.disabled = !!starting;
    tRoomBox.classList.toggle('live', cardPlaying);
    art.set(a.art || '');
    setHidden(ppBtn, false);
    setHidden(nextBtn, false);
    setHidden(prevBtn, false);
    // v2.9.186: Shuffle and Repeat show only where the player advertises them; an Echo does not, so they were two dead buttons.
    setHidden(shuffleBtn, !(a.caps && a.caps.shuffle));
    setHidden(repeatBtn, !(a.caps && a.caps.repeat));
    if (ppBtn.disabled !== !!starting) ppBtn.disabled = !!starting;
    const mark = cardPlaying ? 'pause' : 'play';
    if (ppBtn.dataset.m !== mark) ppBtn.dataset.m = mark;
    const shuffled = a.shuffle === true;
    if (shuffleBtn.getAttribute('aria-pressed') !== String(shuffled)) { shuffleBtn.setAttribute('aria-pressed', String(shuffled)); shuffleBtn.classList.toggle('on', shuffled); }
    const rep = a.repeat === 'all' || a.repeat === 'one' ? a.repeat : 'off';
    if (repeatBtn.dataset.r !== rep) { repeatBtn.dataset.r = rep; repeatBtn.setAttribute('aria-pressed', String(rep !== 'off')); repeatBtn.classList.toggle('on', rep !== 'off'); }
    setHidden(progEl, !prog.set(v));
    const echos = volTargets(e, v);
    const route = volumeRoute(e, echos);
    volIds = echos.length === 1 ? route.ids : [];
    setHidden(volBox, echos.length !== 1);
    vol.disable(route.disabled);
    vol.paint();
    const playing = audioPlaying(e);
    if (pending === 'stop' && !playing) clearPending();
    const stopOff = !!pending || !!starting;
    if (stopBtn.disabled !== stopOff) stopBtn.disabled = stopOff;
    stopBtn.classList.toggle('busy', !!pending);
  }

  // The library: only when Spotify advertises BROWSE_MEDIA. The server browses; rows are built once per list.
  const secTitle = (id) => { const s = lib.sections.find((x) => x.id === id); return id === 'playlists' ? 'Your Playlists' : s ? s.title : id; };
  const searching = () => query.length >= 2;

  const loading = new Map();
  async function loadTab(id) {
    if (lib.items.has(id)) return;
    if (loading.has(id)) return loading.get(id);
    asked.add(id);
    const p = (async () => {
      const list = await spotifySection(id);
      if (closed) return;
      if (list) { lib.items.set(id, list); lib.at = Date.now(); }
      else { lib.items.set(id, []); asked.delete(id); }
    })().finally(() => loading.delete(id));
    loading.set(id, p);
    return p;
  }

  function loadTabs() {
    const ids = IDLE_IDS[tab].filter((id) => lib.sections.some((s) => s.id === id));
    return Promise.all(ids.map((id) => loadTab(id)));
  }

  function loadSections() {
    libState = 'loading';
    spotifySections().then(async ({ sections: list, connect }) => {
      if (closed) return;
      libState = 'done';
      lib.sections = list;
      lib.connect = connect;
      lib.at = Date.now();
      await loadTabs();
      if (closed) return;
      paintLib(ents(), { reveal: true });
    });
  }

  // What the results area shows for the chip that is on and nothing typed: { sections } or null while it loads.
  function idleSpec() {
    const ids = IDLE_IDS[tab].filter((id) => lib.sections.some((s) => s.id === id));
    if (!ids.length) {
      if (libState === 'loading') return null;
      return lib.connect && (tab === 'all' || tab === 'playlist') ? { sections: [], connect: true } : { sections: [] };
    }
    const sections = [];
    let waiting = false;
    for (const id of ids) {
      const list = lib.items.get(id);
      if (!list) { waiting = true; continue; }
      let its = list.map((i) => ({ ...i, kind: i.kind || SECTION_KIND[id] || '' }));
      if (tab === 'track') its = its.filter((i) => i.kind === 'track');
      if (its.length) sections.push({ title: secTitle(id), items: its, layout: tab === 'all' ? 'rail' : tab === 'track' ? 'rows' : 'grid', ...(id === 'playlists' && web.caps.playlistModify ? { action: { id: 'new-playlist', label: 'New Playlist', icon: 'plus' } } : {}) });
    }
    return waiting ? null : { sections, ...(lib.connect && !ids.includes('playlists') && (tab === 'all' || tab === 'playlist') ? { connect: true } : {}) };
  }

  // What it shows for a typed query: a Top Result card and mixed rows under All, one kind of rows under a chip.
  function findSpec() {
    if (!results) return null;
    const groups = results.groups.length ? results.groups : results.items.length ? [{ kind: '', title: 'Results', items: results.items }] : [];
    const all = groups.flatMap((g) => g.items.map((i) => ({ ...i, kind: i.kind || g.kind || '' })));
    if (tab !== 'all') {
      const only = all.filter((i) => i.kind === tab);
      return { sections: only.length ? [{ title: TABS.find(([k]) => k === tab)[1], items: only, layout: tab === 'track' ? 'rows' : 'grid' }] : [] };
    }
    if (!all.length) return { sections: [] };
    const { top } = topAndRest(all, query);
    const rest = all.filter((i) => i !== top);
    const sections = [];
    const songs = rest.filter((i) => i.kind === 'track').slice(0, 5);
    if (songs.length) sections.push({ title: 'Songs', items: songs, layout: 'rows' });
    for (const [kind, title] of [['artist', 'Artists'], ['album', 'Albums'], ['playlist', 'Playlists'], ['podcast', 'Podcasts']]) {
      const its = rest.filter((i) => i.kind === kind).slice(0, TOP_ROWS);
      if (its.length) sections.push({ title, items: its, layout: 'rail' });
    }
    const other = rest.filter((i) => !['track', 'artist', 'album', 'playlist', 'podcast'].includes(i.kind)).slice(0, TOP_ROWS);
    if (other.length) sections.push({ title: 'More', items: other, layout: 'rows' });
    return { top, sections };
  }

  function applyOff(off) {
    for (const b of el.querySelectorAll('.sr-main:not([data-connect-row]), .top-main')) { const d = off && !DETAIL.has(b.dataset.kind); if (b.disabled !== d) b.disabled = d; }
    for (const b of el.querySelectorAll('.mb, .ptb, [data-play-all], [data-dt-more], [data-lib-act]')) if (b.disabled !== off) b.disabled = off;
  }

  let listTok = 0;
  function present(hosts, paint, instant) {
    const tok = ++listTok;
    revealList(hosts, paint, { instant: !!instant }).catch(() => {});
    return tok;
  }

  function canEdit(item) {
    if (!item) return false;
    const c = web.caps;
    if (item.kind === 'album') return !!c.libraryModify;
    if (item.kind === 'artist') return !!c.followModify;
    if (item.kind === 'playlist') return !!c.playlistModify;
    return false;
  }

  function paintLib(e, opts = {}) {
    const sp = e[AUDIO_SPOTIFY];
    const caps = (sp && sp.attrs && sp.attrs.caps) || {};
    // The server decides what the library is: the Web API's playlists, the integration's browse tree, or a Connect row. It is
    // asked again whenever the entity's BROWSE_MEDIA bit changes.
    const key = String(!dead(sp) && !!caps.browse);
    if (key !== libKey) {
      if (libKey) { lib.sections = []; lib.items = new Map(); lib.connect = false; asked.clear(); libState = 'idle'; }
      libKey = key;
    }
    if (libState === 'idle') loadSections();
    // Connect shows whenever the Web API is configured and not signed in, whatever state the Home Assistant entity is in: sign-in
    // and catalog search are pure Web API and need nothing from the entity.
    if (webState === 'idle') {
      webState = 'loading';
      spotifyWebStatus().then((st) => {
        webState = 'done';
        if (closed || !st) return;
        web.configured = st.configured; web.connected = st.connected; web.player = st.player === true;
        web.playlists = st.playlists === true;
        if (st.caps) web.caps = st.caps;
        if (Array.isArray(st.need)) web.need = st.need;
        paintLib(ents(), { instant: true });
      });
    }
    connectBtn.textContent = web.connected ? 'Reconnect Spotify' : 'Connect Spotify';
    setHidden(connectBtn, !(web.configured && (!web.connected || (web.need && web.need.length))));
    const dv = view.length ? view[view.length - 1] : null;
    setHidden(backBtn, !dv && input.value === '');
    const find = searching();
    el.classList.toggle('finding', find);
    el.classList.toggle('in-detail', !!dv);
    el.dataset.filter = tab;
    for (const b of tabsEl.children) {
      const picked = b.dataset.tab === tab;
      if (b.classList.contains('on') !== picked) { b.classList.toggle('on', picked); b.classList.toggle('off', !picked); }
      b.setAttribute('aria-pressed', String(picked));
    }
    // v2.9.165: Play and Play To need a speaker and a way to start music. SmartHome's own Spotify sign-in (the Web API player) is that way,
    // so Home Assistant's Spotify entity being unavailable, unknown or missing no longer greys them out.
    const off = (dead(sp) && !(web.connected && web.player)) || liveRooms(e).length === 0;
    if (dv) {
      setHidden(tabsEl, true);
      setHidden(res, true);
      setHidden(empty, true);
      const ready = Array.isArray(dv.groups);
      setHidden(dtHead, !ready);
      setHidden(dtBody, !ready);
      setHidden(dtMore, !ready || !canEdit(dv.item));
      if (dtMore) dtMore.setAttribute('aria-label', `More: ${dv.item.title}`);
      if (!ready) { applyOff(off); return; }
      const paintHead = () => {
        if (dtHead.dataset.key !== dv.item.key) {
          dtHead.dataset.key = dv.item.key;
          dtArt.className = 'ar';
          dtArt.replaceChildren();
          paintArt(dtArt, dv.item.thumb);
          dtTitle.textContent = dv.item.title;
          dtBody.dataset.sig = '';
          dtBody.replaceChildren();
        }
        setText(dtSub, dv.item.sub || '');
        setHidden(dtSub, !dv.item.sub);
        dtHead.classList.toggle('artist', dv.item.kind === 'artist');
        dtArt.classList.toggle('round', dv.item.kind === 'artist');
      };
      const paint = () => { paintHead(); paintDetail(dtBody, dv.groups, dv.item && dv.item.kind); };
      dtBody.setAttribute('aria-busy', 'false');
      const inst = opts.instant === true || (dtHead.dataset.key === dv.item.key && dtBody.childElementCount > 0 && !opts.reveal);
      present([dtHead, dtBody], paint, inst);
      applyOff(off);
      return;
    }
    setHidden(tabsEl, false);
    setHidden(dtHead, true);
    setHidden(dtBody, true);
    if (dtBody.firstChild) { dtBody.replaceChildren(); dtBody.dataset.sig = ''; }
    delete dtHead.dataset.key;
    const spec = find ? findSpec() : idleSpec();
    const has = !!spec && (!!spec.top || !!spec.connect || spec.sections.length > 0);
    setHidden(res, !has);
    if (!has && res.dataset.sig) { res.dataset.sig = ''; res.replaceChildren(); res.classList.remove('au-in', 'au-wait', 'au-fx'); }
    if (has) {
      const inst = opts.instant === true || (opts.reveal !== true && (res.childElementCount > 0 || (!find && lib.sections.length && Date.now() - lib.at < LIB_TTL)));
      present(res, () => paintResults(res, spec), inst);
    }
    setHidden(empty, !(find && spec && !has));
    res.setAttribute('aria-busy', String(!spec));
    applyOff(off);
  }

  function runSearch() {
    searchTimer = 0;
    if (searchCtl) searchCtl.abort();
    const q = query;
    if (q.length < 2) return;
    const hit = searches.get(q);
    if (hit && Date.now() - hit.at < LIB_TTL) {
      results = hit.list;
      quietUntil = Date.now() + 500;
      paintLib(ents(), { instant: true });
      return;
    }
    searchCtl = new AbortController();
    spotifySearch(q, searchCtl.signal).then((list) => {
      if (closed || q !== query) return;
      results = list || { source: 'library', items: [], groups: [] };
      searches.set(q, { at: Date.now(), list: results });
      quietUntil = Date.now() + 500;
      if (results.source === 'catalog' && !web.connected) web.connected = true;
      paintLib(ents(), { reveal: true });
    });
  }

  function onInput() {
    quietUntil = Date.now() + 500;
    if (view.length) leaveDetail();
    query = input.value.replace(/\s+/g, ' ').trim();
    setHidden(clearBtn, input.value === '');
    clearTimeout(searchTimer);
    results = null;
    if (query.length >= 2) searchTimer = setTimeout(runSearch, SEARCH_MS);
    else if (searchCtl) searchCtl.abort();
    paintLib(ents());
  }

  function paint() {
    const e = ents();
    settleStarting(e);
    if (starting && !startTimer) startTimer = setTimeout(() => { startTimer = 0; paint(); }, Math.max(0, starting.until - Date.now()) + 30);
    if (!starting && startTimer) { clearTimeout(startTimer); startTimer = 0; }
    paintCard(e);
    paintLib(e);
    if (picker) picker.paint(items(e), !!starting);
  }

  async function stopAll() {
    if (starting || pending || stopBtn.disabled) return;
    pending = 'stop';
    paint();
    if (picker) setTimeout(() => { if (picker && pending === 'stop') picker.close(); }, 450);
    const ok = await audioPost({ action: 'stop' });
    if (closed) return;
    if (!ok) { clearPending(); flashErr(); paint(); return; }
    clearTimeout(settle);
    settle = setTimeout(() => { pending = null; paint(); }, SETTLE_MS);
    paint();
  }

  // Playback starts only from the Play To picker, on the speaker tapped there.
  async function startItem(key, room) {
    if (starting) return false;
    const prev = lastUsed();
    if (key !== 'current') markUsed(room);
    failedUntil = 0;
    const watch = watchStart(ents(), room, STARTING_MS);
    starting = { room, until: watch.until, watch, move: key === 'current' };
    paint();
    const r = await playItemOn(key, room);
    if (closed) return r.ok;
    let ok = r.ok;
    if (ok && !r.playing && key === 'current') {
      for (;;) {
        const how = watch.state(ents());
        if (how !== 'waiting') { ok = how === 'playing'; break; }
        await new Promise((res) => setTimeout(res, 400));
        if (closed) return ok;
      }
    }
    if (!ok) { starting = null; if (prev && key !== 'current') markUsed(prev); failShow(room, FAILED_MS, key === 'current'); } else if (r.playing) starting = null;
    paint();
    return ok;
  }

  const blurInput = () => { if (document.activeElement === input) input.blur(); };

  function itemOf(b) {
    const im = b.querySelector('img');
    const em = b.querySelector('em');
    return {
      key: b.dataset.item, kind: b.dataset.kind || '', title: b.getAttribute('aria-label') || '',
      ...(em && em.textContent ? { sub: em.textContent } : {}),
      ...(im && im.getAttribute('src') ? { thumb: im.getAttribute('src') } : {}),
      ...(b.hasAttribute('data-owned') ? { owned: true } : {}),
      ...(b.hasAttribute('data-collab') ? { collab: true } : {}),
      ...(b.dataset.album ? { album: b.dataset.album, albumTitle: b.dataset.albumTitle || '' } : {}),
    };
  }

  function pickItem(item, anchor) {
    if (picker || starting) return;
    blurInput();
    picker = openPlayTo(sheet, {
      item, anchor, center: true, list: items(ents()), sel: lastUsed(), busy: () => !!starting, play: (room) => startItem(item.key, room), onClose: () => { picker = null; },
    });
  }

  function herePlaylist() {
    const here = view.length ? view[view.length - 1].item : null;
    return here && here.kind === 'playlist' ? here : null;
  }

  function editablePlaylists() {
    return (lib.items.get('playlists') || []).filter((p) => p.owned || p.collab);
  }

  async function refreshWeb() {
    const st = await spotifyWebStatus();
    if (closed || !st) return;
    web.configured = st.configured; web.connected = st.connected; web.player = st.player === true;
    web.playlists = st.playlists === true;
    if (st.caps) web.caps = st.caps;
    if (Array.isArray(st.need)) web.need = st.need;
  }

  async function reloadPlaylists() {
    asked.delete('playlists');
    lib.items.delete('playlists');
    searches.clear();
    details.clear();
    lib.at = Date.now();
    await loadTab('playlists');
    if (!closed) paintLib(ents(), { instant: true });
  }

  async function edit(payload) {
    const r = await spotifyEdit(payload);
    if (r && r.error === 'scope') await refreshWeb();
    return r;
  }

  function askConfirm(title, confirm, danger, onOk) {
    if (picker) picker.close();
    picker = openConfirm(sheet, { title, confirm, danger, onOk, onClose: () => { picker = null; } });
  }

  function askName(title, confirm, value, onOk) {
    if (picker) picker.close();
    picker = openName(sheet, { title, confirm, value: value || '', maxlength: 80, onOk, onClose: () => { picker = null; } });
  }

  async function addToPlaylist(item) {
    if (!lib.items.has('playlists')) await loadTab('playlists');
    if (closed) return;
    const list = editablePlaylists().map((p) => ({ id: p.key, label: p.title }));
    picker = openPick(sheet, {
      title: 'Add to Playlist',
      leading: { id: 'new', label: 'New Playlist' },
      items: list,
      onClose: () => { picker = null; },
      onPick: (id) => {
        if (id === 'new') {
          askName('New Playlist', 'Create', '', async (name) => {
            const made = await edit({ action: 'create-playlist', name });
            if (!made.ok || !made.item) return;
            await edit({ action: 'add-to-playlist', key: item.key, playlist: made.item.key });
            await reloadPlaylists();
          });
          return;
        }
        edit({ action: 'add-to-playlist', key: item.key, playlist: id }).then((r) => { if (r.ok) { details.delete(id); } });
      },
    });
  }

  async function runAction(id, item) {
    if (id === 'playto') { pickItem(item, null); return; }
    if (id === 'add') { addToPlaylist(item); return; }
    if (id === 'remove') {
      const pl = herePlaylist();
      if (!pl) return;
      askConfirm('Remove from This Playlist?', 'Remove', true, async () => {
        const r = await edit({ action: 'remove-from-playlist', key: item.key, playlist: pl.key });
        if (r.ok) { details.delete(pl.key); if (view.length && view[view.length - 1].item.key === pl.key) { view[view.length - 1].groups = null; openDetailRefresh(pl); } }
      });
      return;
    }
    if (id === 'save' || id === 'unsave') { await edit({ action: id, key: item.key }); return; }
    if (id === 'follow' || id === 'unfollow') { await edit({ action: id, key: item.key }); return; }
    if (id === 'follow-pl') { await edit({ action: 'follow-playlist', key: item.key }); await reloadPlaylists(); return; }
    if (id === 'unfollow-pl') {
      askConfirm('Unfollow Playlist?', 'Unfollow', true, async () => {
        const r = await edit({ action: 'unfollow-playlist', key: item.key });
        if (r.ok) {
          await reloadPlaylists();
          if (view.length && view[view.length - 1].item.key === item.key) { leaveDetail(); paintLib(ents(), { instant: true }); }
        }
      });
      return;
    }
    if (id === 'rename') {
      askName('Rename Playlist', 'Save', item.title, async (name) => {
        const r = await edit({ action: 'rename-playlist', key: item.key, name });
        if (!r.ok) return;
        item.title = name;
        if (view.length && view[view.length - 1].item.key === item.key) view[view.length - 1].item.title = name;
        await reloadPlaylists();
        paintLib(ents(), { instant: true });
      });
      return;
    }
    if (id === 'delete') {
      askConfirm('Delete Playlist?', 'Delete', true, async () => {
        const r = await edit({ action: 'delete-playlist', key: item.key });
        if (!r.ok) return;
        await reloadPlaylists();
        if (view.length && view[view.length - 1].item.key === item.key) { leaveDetail(); paintLib(ents(), { instant: true }); }
      });
    }
  }

  function openDetailRefresh(item) {
    if (detailCtl) detailCtl.abort();
    detailCtl = new AbortController();
    details.delete(item.key);
    const entry = view.length ? view[view.length - 1] : null;
    if (!entry || entry.item.key !== item.key) return;
    entry.groups = null;
    paintLib(ents());
    spotifyDetail(item.key, detailCtl.signal).then((groups) => {
      if (closed || !view.includes(entry)) return;
      entry.groups = groups || [];
      details.set(item.key, { at: Date.now(), groups: entry.groups });
      paintLib(ents(), { reveal: true });
    });
  }

  function newPlaylist() {
    if (picker || !web.caps.playlistModify) return;
    blurInput();
    askName('New Playlist', 'Create', '', async (name) => {
      const r = await edit({ action: 'create-playlist', name });
      if (r.ok) await reloadPlaylists();
    });
  }

  async function openMore(item, anchor, header = false, album = null) {
    if (picker || starting) return;
    blurInput();
    const caps = web.caps;
    const actions = [];
    const pl = herePlaylist();
    // A song: Play (the room popup), Go to Album always, Go to Playlist when it was opened from one, then the edit actions.
    if (!header && item.kind === 'track') {
      actions.push({ id: 'playto', label: 'Play' });
      actions.push({ id: 'album', label: 'Go to Album' });
      if (pl) actions.push({ id: 'playlist', label: 'Go to Playlist' });
    } else if (!header) actions.push({ id: 'playto', label: 'Play' });
    if (item.kind === 'track') {
      if (caps.playlistModify) actions.push({ id: 'add', label: 'Add to Playlist' });
      if (caps.playlistModify && pl && (pl.owned || pl.collab)) actions.push({ id: 'remove', label: 'Remove from This Playlist' });
      if (caps.libraryModify) {
        let liked = false;
        if (caps.libraryRead) {
          const s = await spotifySaved([item.key]);
          if (closed) return;
          liked = s[item.key] === true;
        }
        actions.push(liked ? { id: 'unsave', label: 'Remove from Liked Songs' } : { id: 'save', label: 'Save to Liked Songs' });
      }
    } else if (item.kind === 'album' && caps.libraryModify) {
      let on = false;
      if (caps.libraryRead) {
        const s = await spotifySaved([item.key]);
        if (closed) return;
        on = s[item.key] === true;
      }
      actions.push(on ? { id: 'unsave', label: 'Remove Album' } : { id: 'save', label: 'Save Album' });
    } else if (item.kind === 'artist' && caps.followModify) {
      let on = false;
      if (caps.followRead) {
        const s = await spotifySaved([item.key]);
        if (closed) return;
        on = s[item.key] === true;
      }
      actions.push(on ? { id: 'unfollow', label: 'Unfollow' } : { id: 'follow', label: 'Follow' });
    } else if (item.kind === 'playlist' && caps.playlistModify) {
      if (item.owned) {
        actions.push({ id: 'rename', label: 'Rename Playlist' });
        actions.push({ id: 'delete', label: 'Delete Playlist', danger: true });
      } else {
        const listed = (lib.items.get('playlists') || []).some((x) => x.key === item.key);
        if (listed) actions.push({ id: 'unfollow-pl', label: 'Unfollow Playlist', danger: true });
        else actions.push({ id: 'follow-pl', label: 'Follow Playlist' });
      }
    }
    if (!actions.length) return;
    if (actions.length === 1 && actions[0].id === 'playto') { pickItem(item, anchor); return; }
    picker = openActions(sheet, {
      items: actions, anchor: null, center: true, onClose: () => { picker = null; }, onPick: (id) => {
        const go = (it) => { if (it && (!view.length || view[view.length - 1].item.key !== it.key)) openDetail(it); };
        if (id === 'album') { if (album) go(album); else spotifyAlbumOf(item.key).then((al) => { if (!closed && al) go({ ...al, kind: 'album' }); }); }
        else if (id === 'playlist') go(pl);
        else runAction(id, item);
      },
    });
  }

  // The room name above the volume bar: the same picker, centered, moving what is playing to the room tapped.
  function pickRoom() {
    if (picker || starting || !cardId) return;
    blurInput();
    const e = ents();
    picker = openPlayTo(sheet, {
      center: true, list: items(e), sel: activeRoom(e, cardDev), current: () => activeRoom(ents(), cardDev), busy: () => !!starting, play: (room) => startItem('current', room), onClose: () => { picker = null; },
      volume: { info: (key) => rowVolume(ents(), key), set: (ids, level) => { for (const id of ids) C.setAudioStep(id, level); } },
      foot: stopBtn,
    });
  }

  let nowBusy = false;
  // The art of what is playing opens the album or playlist it was played from, else the track's own album; with none known nothing happens.
  async function showNowAlbum(force = false) {
    if (nowBusy || (!force && !cardId)) return;
    nowBusy = true;
    const n = await spotifyNow();
    nowBusy = false;
    if (closed) return;
    const it = n.context === 'playlist' ? n.playlist : n.album || n.playlist;
    if (!it || (view.length && view[view.length - 1].item.key === it.key)) return;
    openDetail(it);
  }

  // Album, playlist and artist rows open the inside; a song opens its album, or Rooms when it is already inside that album.
  function tapItem(b) {
    const item = itemOf(b);
    if (DETAIL.has(item.kind)) { openDetail(item); return; }
    const here = view.length ? view[view.length - 1].item : null;
    // A song opens a centered menu: Play, Go to Album (unless already inside it), Play To, then the edit actions.
    const al = b.dataset.album;
    const album = al ? { key: al, kind: 'album', title: b.dataset.albumTitle || '', ...(item.sub ? { sub: item.sub } : {}), thumb: `/api/spotify/thumb/${al}` } : (here && here.kind === 'album' ? here : null);
    // with no album known, Go to Album asks the server for it
    openMore(item, b, false, album);
  }

  function openDetail(item) {
    if (picker) return;
    blurInput();
    const entry = { item, groups: null, scroll: scroller.scrollTop };
    view.push(entry);
    scroller.scrollTop = 0;
    quietUntil = Date.now() + 500;
    const hit = details.get(item.key);
    if (hit && Date.now() - hit.at < LIB_TTL) {
      entry.groups = hit.groups;
      paintLib(ents(), { instant: true });
      return;
    }
    if (detailCtl) detailCtl.abort();
    detailCtl = new AbortController();
    paintLib(ents());
    spotifyDetail(item.key, detailCtl.signal).then((groups) => {
      if (closed || !view.includes(entry)) return;
      entry.groups = groups || [];
      details.set(item.key, { at: Date.now(), groups: entry.groups });
      paintLib(ents(), { reveal: true });
    });
  }

  function closeDetail() {
    const entry = view.pop();
    if (detailCtl) { detailCtl.abort(); detailCtl = null; }
    quietUntil = Date.now() + 500;
    paintLib(ents());
    if (entry) scroller.scrollTop = entry.scroll;
  }

  function leaveDetail() {
    view.length = 0;
    if (detailCtl) { detailCtl.abort(); detailCtl = null; }
  }

  function goBack() {
    blurInput();
    if (view.length) { closeDetail(); return; }
    if (input.value) { input.value = ''; onInput(); }
  }

  async function connect() {
    if (connectBtn.disabled) return;
    connectBtn.disabled = true;
    const url = await spotifyConnect({ reconnect: !!web.connected });
    if (closed) return;
    if (url) { location.assign(url); return; }
    connectBtn.disabled = false;
    connectBtn.classList.add('err');
    setTimeout(() => connectBtn.classList.remove('err'), FAIL_MS);
  }

  const openNow = () => { if (cardId) { reopenNow(); sheet.close(); document.dispatchEvent(new Event('sh:now-playing')); } };
  el.addEventListener('click', (ev) => {
    // The player bar is one target: a tap anywhere on it opens full-screen Now Playing, which holds the controls.
    if (ev.target.closest('[data-np]') && !ev.target.closest('.mn-ctl, [data-np-room], [data-vol]')) { openNow(); return; }
    const b = ev.target.closest('button');
    if (!b || b.disabled) return;
    if (b.matches('[data-np-stop]')) stopAll();
    else if (b.matches('[data-np-shuffle]') && cardDev) C.setShuffle(cardDev.id, cardDev.attrs.shuffle !== true);
    else if (b.matches('[data-np-repeat]') && cardDev) C.setRepeat(cardDev.id, C.REPEAT_NEXT[cardDev.attrs.repeat === 'all' || cardDev.attrs.repeat === 'one' ? cardDev.attrs.repeat : 'off']);
    else if (b.matches('[data-np-pp]') && cardId && !starting) audioPost({ action: 'transport', entity: cardId, command: cardPlaying ? 'pause' : 'play' });
    else if (b.matches('[data-np-next]') && cardId) audioPost({ action: 'transport', entity: cardId, command: 'next' });
    else if (b.matches('[data-np-prev]') && cardId) audioPost({ action: 'transport', entity: cardId, command: 'previous' });
    else if (b.matches('[data-np-art]')) showNowAlbum();
    else if (b.matches('[data-np-room]')) pickRoom();
    else if (b.matches('[data-np-open]')) { if (cardId) { reopenNow(); sheet.close(); document.dispatchEvent(new Event('sh:now-playing')); } }
    else if (b.matches('[data-item]')) tapItem(b);
    else if (b.matches('.ptb, [data-play-all]') && (b.matches('[data-play-all]') ? view.length : true)) {
      if (b.matches('[data-play-all]')) pickItem(view[view.length - 1].item, b);
      else {
        const host = b.closest('.sr, .top');
        const main = host && host.querySelector('[data-item]');
        if (main) pickItem(itemOf(main), b);
      }
    }
    else if (b.matches('[data-more]')) {
      const host = b.closest('.sr, .top');
      const main = host && host.querySelector('[data-item]');
      if (main) openMore(itemOf(main), b, false);
    }
    else if (b.matches('[data-dt-more]') && view.length) openMore(view[view.length - 1].item, b, true);
    else if (b.matches('[data-lib-act="new-playlist"]')) newPlaylist();
    else if (b.matches('[data-back]')) goBack();
    else if (b.matches('[data-connect], [data-connect-row]')) connect();
    else if (b.matches('[data-tab]')) {
      leaveDetail();
      tab = b.dataset.tab;
      const had = IDLE_IDS[tab].every((id) => !lib.sections.some((s) => s.id === id) || lib.items.has(id));
      loadTabs().then(() => { if (!closed) paintLib(ents(), { instant: had, reveal: !had }); });
      if (!had) paintLib(ents());
      if (scroller.scrollTop) scroller.scrollTop = 0;
    } else if (b.matches('[data-clear]')) { input.value = ''; onInput(); input.focus({ preventScroll: true }); }
  });
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } });

  // The keyboard goes away as soon as the person touches or scrolls anything but the search field. Scrolling that the app itself
  // causes (results replacing each other while typing) does not count.
  const away = (ev) => { if (document.activeElement === input && !ev.target.closest('.au-sbox')) input.blur(); };
  el.addEventListener('pointerdown', away, true);
  el.addEventListener('touchstart', away, { capture: true, passive: true });
  scroller.addEventListener('wheel', () => blurInput(), { passive: true });
  scroller.addEventListener('scroll', () => { if (Date.now() > quietUntil) blurInput(); }, { passive: true });

  // On iPad and phones the keyboard covers part of the page without resizing it. The popup is fitted to the visible area while it
  // is up, so the search field and the results stay above it; the visible area growing back is applied a moment later so a tap
  // that dismissed the keyboard still lands where it was aimed.
  const vv = window.visualViewport;
  function fit() {
    kbTimer = 0;
    if (closed || !vv) return;
    const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
    const up = covered > 80;
    const scrim = sheet.scrim;
    scrim.classList.toggle('kb', up);
    if (up) {
      scrim.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
      scrim.style.setProperty('--kb', `${covered}px`);
      if (document.activeElement === input) input.scrollIntoView({ block: 'nearest' });
    } else { scrim.style.removeProperty('--vv-top'); scrim.style.removeProperty('--kb'); }
    kbCovered = up ? covered : 0;
  }
  function onViewport() {
    if (!vv) return;
    const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
    clearTimeout(kbTimer);
    if (covered < kbCovered) kbTimer = setTimeout(fit, 300); else fit();
  }
  function unfit() {
    if (vv) { vv.removeEventListener('resize', onViewport); vv.removeEventListener('scroll', onViewport); }
  }
  if (vv) { vv.addEventListener('resize', onViewport); vv.addEventListener('scroll', onViewport); }

  const off = subscribe((type, id) => {
    if (type === 'snapshot' || (type === 'entity' && WATCH.has(id))) paint();
  });
  paint();
  if (opts.album) showNowAlbum(true);
  if (opts.item && DETAIL.has(opts.item.kind)) openDetail(opts.item);
  if (opts.search) input.focus({ preventScroll: true });
  return sheet;
}
