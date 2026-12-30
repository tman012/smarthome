// The Now Playing overlay. It is built once and patched in place from the entities: the album art with the title, artist and
// Spotify mark beside it, a progress bar with the elapsed and total time, one row of transport buttons (shuffle, previous, play
// and pause, next, repeat) and the room pill. Volume lives in the room picker, as a step count. While music plays it is up: it comes on when
// playback starts, goes down on a tap outside, a swipe down, the close control or Escape, and comes back after 60 seconds
// with no input while music is still playing (the page-wide idle clock in idle.js). A start never raises it over a popup or
// sheet; after a minute idle it does, closing whatever was open. Nothing sits on Home when music is paused or stopped: it
// stays up for 60 seconds after a pause by hand, then goes down, and a paused or stopped player (an idle Spotify entity with
// an old title included) never keeps it open.
import { speed, closes } from './swipe.js';
import { store, subscribe, audioPost, withOverlays } from './store.js';
import { svg, sheetOpen, playPauseIcons } from './sheet.js';
import { mountArt, artHtml } from './art.js';
import { overlayOn as overlayPref } from './panel-prefs.js';
import * as C from './controls.js';
import { observe, takeOpen, roomsText, rowVolume, roomList, activeRoom, watchStart, playItemOn } from './playing.js';
import { openPlayTo } from './playto.js';
import { AUDIO_ROOMS, AUDIO_DENON, AUDIO_SPOTIFY, AUDIO_EVERYWHERE_ENTITIES } from './layout.js';
import { load } from './lazy.js';
import { blurredBackdrop } from './nowkit.js';
import { ai } from './aicons.js';

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };
const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const WATCH = new Set([...AUDIO_ROOMS.map((r) => r.entity), AUDIO_DENON, AUDIO_SPOTIFY, ...AUDIO_EVERYWHERE_ENTITIES]);
const OUT_MS = 240;
const IDLE_MS = 60000;
const KNOB = 18;
const EQ = '<em class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></em>';

const mmss = (n) => {
  const t = Math.max(0, Math.floor(n));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const two = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
};

const OVERLAY = `
  <div class="npo-panel" role="dialog" aria-label="Now Playing">
    <div class="npo-bg" data-bg><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
    <div class="npo-shade"></div>
    <button type="button" class="npo-room" data-npo-rooms aria-label="Rooms">${EQ}<span></span></button>
    <div class="npo-body">
      <div class="npo-top">
        <button type="button" class="npo-art" data-art data-npo-art aria-label="Album">${artHtml}</button>
        <div class="npo-meta">
          <b class="npo-t"></b>
          <span class="npo-a"></span>
          <span class="npo-sp" data-sp hidden>${svg('spotify', 22)}<i>Spotify</i></span>
        </div>
      </div>
      <div class="npo-prog" data-prog>
        <div class="npo-time"><span data-el>00:00</span> / <span data-du>00:00</span></div>
        <div class="npo-bar" data-bar role="slider" tabindex="0" aria-label="Position" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
          <div class="npo-rail"><div class="npo-fill"></div></div>
          <div class="npo-knob"></div>
        </div>
      </div>
      <div class="npo-row">
        <div class="npo-ctrl">
          <button type="button" class="nb sm" data-npo-shuffle aria-label="Shuffle" aria-pressed="false">${svg('shuffle', 24)}</button>
          <button type="button" class="nb" data-npo-prev aria-label="Previous">${svg('prev', 28)}</button>
          <button type="button" class="nb lead" data-npo-pp data-m="pause" aria-label="Play or pause">${playPauseIcons(34)}</button>
          <button type="button" class="nb" data-npo-next aria-label="Next">${svg('next', 28)}</button>
          <button type="button" class="nb sm" data-npo-repeat data-r="off" aria-label="Repeat" aria-pressed="false">${svg('repeat', 24)}<i class="rp1">1</i></button>
        </div>
      </div>
    </div>
  </div>`;

let api = null;

export function nowPlayingOpen() { return !!(api && api.isOpen()); }
export function showNowPlaying() { if (api) api.show(); }
export function hideNowPlaying(immediate = false) { if (api) api.hide(immediate); }

export function initNowPlaying() {
  if (api) return;
  const npo = document.createElement('div');
  npo.className = 'npo';
  npo.id = 'npo';
  npo.hidden = true;
  npo.innerHTML = OVERLAY;
  document.body.append(npo);

  const panel = npo.querySelector('.npo-panel');
  const $ = (s) => npo.querySelector(s);
  const bg = blurredBackdrop($('[data-bg]'));
  const art = mountArt($('[data-art]'), { hideEmpty: false, onShow: bg.show, onClear: bg.clear });
  const [title, artist] = [$('.npo-t'), $('.npo-a')];
  const roomBtn = $('[data-npo-rooms]');
  const roomText = roomBtn.querySelector('span');
  const prevBtn = $('[data-npo-prev]');
  const ppBtn = $('[data-npo-pp]');
  const nextBtn = $('[data-npo-next]');
  const shuffleBtn = $('[data-npo-shuffle]');
  const repeatBtn = $('[data-npo-repeat]');
  const spMark = $('[data-sp]');
  const prog = $('[data-prog]');
  const bar = $('[data-bar]');
  const fill = $('.npo-fill');
  const knob = $('.npo-knob');
  const [elapsedEl, durEl] = [$('[data-el]'), $('[data-du]')];

  let dev = null;
  let graceTimer = 0;
  let outTimer = 0;
  let overlayOn = false;
  let pending = false;
  let wasPlaying = false;
  let heldAt = 0;
  let heldId = '';
  let liveId = '';
  let holdTimer = 0;
  let liveTimer = 0;

  // Progress. `anchor` is where the track was when the server last told us, and when we heard it; while it plays the page counts
  // forward from there once a second, only while the overlay is up and the page is visible. A seek moves the anchor at once.
  let anchor = null;
  let anchorRaw = null;
  let tick = 0;
  let barW = 0;
  let scrubbing = false;
  const elapsed = () => {
    if (!anchor) return 0;
    const t = anchor.playing ? anchor.pos + (performance.now() - anchor.at) / 1000 : anchor.pos;
    return Math.max(0, Math.min(anchor.dur, t));
  };
  function drawProgress(t) {
    const dur = anchor ? anchor.dur : 0;
    const p = dur ? Math.min(1, t / dur) : 0;
    setText(elapsedEl, mmss(t));
    setText(durEl, mmss(dur));
    if (!barW) barW = bar.clientWidth;
    const travel = Math.max(0, barW - KNOB);
    fill.style.transform = `scaleX(${barW ? ((KNOB / 2 + p * travel) / barW).toFixed(4) : 0})`;
    knob.style.transform = `translate3d(${(p * travel).toFixed(1)}px, 0, 0)`;
    const now = String(Math.floor(t));
    if (bar.getAttribute('aria-valuenow') !== now) { bar.setAttribute('aria-valuenow', now); bar.setAttribute('aria-valuemax', String(dur)); }
  }
  function runTick() {
    clearTimeout(tick);
    tick = 0;
    if (!overlayOn || document.hidden) return;
    if (!scrubbing) drawProgress(elapsed());
    if (anchor && anchor.playing) { const t = elapsed(); tick = setTimeout(runTick, (1 - (t - Math.floor(t))) * 1000 + 15); }
  }
  function setProgress(d) {
    const a = d.attrs;
    const raw = store.entities[d.id];
    const playing = d.state === 'playing';
    if (typeof a.dur === 'number' && typeof a.pos === 'number') {
      if (raw !== anchorRaw) { anchorRaw = raw; anchor = { pos: a.pos, dur: a.dur, at: performance.now(), playing }; }
      else if (anchor && anchor.playing !== playing) anchor = { pos: elapsed(), dur: anchor.dur, at: performance.now(), playing };
    } else { anchor = null; anchorRaw = raw; }
    setHidden(prog, !anchor);
    bar.classList.toggle('ro', !(anchor && a.caps && a.caps.seek));
    if (anchor && overlayOn) runTick();
  }
  const seekAt = (clientX) => {
    const r = bar.getBoundingClientRect();
    return anchor ? Math.max(0, Math.min(1, (clientX - r.left - KNOB / 2) / Math.max(1, r.width - KNOB))) * anchor.dur : 0;
  };
  function commitSeek(to) {
    if (!dev || !anchor) return;
    anchor = { pos: to, dur: anchor.dur, at: performance.now(), playing: anchor.playing };
    C.seekTo(dev.id, to);
    runTick();
  }
  const canSeek = () => !!(dev && anchor && dev.attrs.caps && dev.attrs.caps.seek);
  bar.addEventListener('pointerdown', (ev) => {
    if (ev.button || !canSeek()) return;
    scrubbing = true;
    barW = bar.clientWidth;
    bar.setPointerCapture(ev.pointerId);
    drawProgress(seekAt(ev.clientX));
  });
  bar.addEventListener('pointermove', (ev) => { if (scrubbing) drawProgress(seekAt(ev.clientX)); });
  bar.addEventListener('pointerup', (ev) => { if (!scrubbing) return; scrubbing = false; commitSeek(seekAt(ev.clientX)); });
  bar.addEventListener('pointercancel', () => { scrubbing = false; runTick(); });
  bar.addEventListener('keydown', (ev) => {
    const d = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -1 : 0;
    if (!d || !canSeek()) return;
    ev.preventDefault();
    commitSeek(Math.max(0, Math.min(anchor.dur, elapsed() + d * 10)));
  });
  window.addEventListener('resize', () => { barW = 0; if (overlayOn) drawProgress(elapsed()); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) runTick(); });

  function mark(btn, playing) {
    const m = playing ? 'pause' : 'play';
    if (btn.dataset.m !== m) btn.dataset.m = m;
  }

  function showOverlay(on, immediate = false) {
    // v2.9.226: music full screen is the Music page (sidebar kept) on its Now Playing view; the old overlay never opens.
    if (on) {
      if (overlayOn) return;
      overlayOn = true;
      load('musicland').then((m) => { if (!(m.musicPageOpen && m.musicPageOpen())) m.openMusic({ now: true }); }).catch((err) => console.error(err));
      return;
    }
    if (on === overlayOn) {
      if (!on && immediate) { clearTimeout(outTimer); npo.hidden = true; }
      return;
    }
    overlayOn = on;
    clearTimeout(outTimer);
    if (on) {
      npo.hidden = false;
      npo.removeAttribute('aria-hidden');
      panel.style.removeProperty('--dy');
      if (reduced()) npo.classList.add('in'); else requestAnimationFrame(() => requestAnimationFrame(() => { if (overlayOn) npo.classList.add('in'); }));
      barW = 0;
      requestAnimationFrame(runTick);
    } else {
      npo.classList.remove('in');
      npo.setAttribute('aria-hidden', 'true');
      clearTimeout(tick);
      tick = 0;
      if (immediate || reduced()) npo.hidden = true;
      else outTimer = setTimeout(() => { if (!overlayOn) npo.hidden = true; }, OUT_MS);
    }
  }

  const blocked = () => sheetOpen() || !!document.getElementById('dots');
  function tryShow() {
    if (overlayOn) return true;
    if (!overlayPref('music')) return true; // this panel keeps the music screen off: nothing takes it over
    if (blocked()) return false;
    showOverlay(true);
    return true;
  }

  function paint() {
    const e = withOverlays();
    const view = observe(e);
    dev = view.dev;
    clearTimeout(graceTimer);
    if (view.grace) graceTimer = setTimeout(paint, view.grace + 20);
    clearTimeout(liveTimer);
    if (view.recheck) liveTimer = setTimeout(paint, view.recheck + 20);
    if (view.start) pending = true;
    const live = !!dev && dev.state === 'playing';
    const t = performance.now();
    if (live) { heldAt = 0; liveId = dev.id; } else if (wasPlaying && overlayOn) { heldAt = t; heldId = liveId; }
    wasPlaying = live;
    if (takeOpen() && dev && overlayPref('music')) { pending = false; if (!live) { heldAt = t; heldId = dev.id; } showOverlay(true); } else if (pending && view.playing && tryShow()) pending = false;
    clearTimeout(holdTimer);
    const holding = !live && !!dev && dev.id === heldId && heldAt > 0 && t - heldAt < IDLE_MS;
    if (holding) holdTimer = setTimeout(paint, IDLE_MS - (t - heldAt) + 20);
    if (!dev) { pending = false; showOverlay(false); } else if (!live && !holding) showOverlay(false);
    if (picker) picker.paint(roomList(e), false);
    if (!dev) return;
    const a = dev.attrs;
    const playing = dev.state === 'playing';
    const spot = dev.id === AUDIO_SPOTIFY;
    const name = a.media_title;
    const by = a.media_artist || '';
    setText(title, name);
    setText(artist, by);
    setHidden(artist, !by);
    const rooms = roomsText(e, dev);
    setText(roomText, rooms || 'Rooms');
    roomBtn.classList.toggle('live', playing);
    art.set(a.art || '');
    setHidden(ppBtn, false);
    setHidden(nextBtn, false);
    setHidden(prevBtn, false);
    // v2.9.186: Shuffle and Repeat show only where the player advertises them; an Echo does not, so they were two dead buttons.
    setHidden(shuffleBtn, !(a.caps && a.caps.shuffle));
    setHidden(repeatBtn, !(a.caps && a.caps.repeat));
    mark(ppBtn, playing);
    const shuffled = a.shuffle === true;
    if (shuffleBtn.getAttribute('aria-pressed') !== String(shuffled)) { shuffleBtn.setAttribute('aria-pressed', String(shuffled)); shuffleBtn.classList.toggle('on', shuffled); }
    const rep = a.repeat === 'all' || a.repeat === 'one' ? a.repeat : 'off';
    if (repeatBtn.dataset.r !== rep) { repeatBtn.dataset.r = rep; repeatBtn.setAttribute('aria-pressed', String(rep !== 'off')); repeatBtn.classList.toggle('on', rep !== 'off'); }
    setHidden(spMark, !(spot || /spotify/i.test(String(a.app_name || ''))));
    setProgress(dev);
  }

  const transport = (command) => { if (dev) audioPost({ action: 'transport', entity: dev.id, command }); };
  const toggle = () => { if (dev) transport(dev.state === 'playing' ? 'pause' : 'play'); };

  function dismiss() { pending = false; showOverlay(false); }

  // The room pill moves what is playing: the same picker as Music, centered over the panel, going through the same start path.
  let host = null;
  let picker = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function moveTo(room) {
    const watch = watchStart(withOverlays(), room, 30000);
    const r = await playItemOn('current', room);
    if (!r.ok) return false;
    if (r.playing) return true;
    for (;;) {
      const how = watch.state(withOverlays());
      if (how !== 'waiting') return how === 'playing';
      await sleep(400);
    }
  }
  function pickRoom() {
    if (picker || !dev) return;
    const e = withOverlays();
    host = { el: panel, layer: null, onEscape: null };
    const stop = document.createElement('button');
    stop.type = 'button'; stop.className = 'np-stop'; stop.dataset.npoStop = '';
    stop.innerHTML = `${ai('stop', 22)}<span>Stop All</span>`;
    stop.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (stop.disabled) return;
      stop.disabled = true; stop.classList.add('busy');
      const ok = await audioPost({ action: 'stop' });
      stop.classList.remove('busy'); stop.disabled = false;
      if (!ok) { stop.classList.add('err'); setTimeout(() => stop.classList.remove('err'), 1200); return; }
      if (picker) picker.close();
    });
    picker = openPlayTo(host, {
      foot: stop,
      center: true, list: roomList(e), sel: activeRoom(e, dev), current: () => activeRoom(withOverlays(), dev), busy: () => false, play: moveTo, onClose: () => { picker = null; host = null; },
      volume: { info: (key) => rowVolume(withOverlays(), key), set: (ids, level) => { for (const id of ids) C.setAudioStep(id, level); } },
    });
  }

  npo.addEventListener('click', (ev) => {
    if (dragged) { dragged = false; return; }
    const b = ev.target.closest('button');
    // A tap anywhere that is not a control minimizes the page.
    if (!b) { if (!ev.target.closest('.hs, .npo-bar, [data-pt], [role="slider"]')) dismiss(); return; }
    if (b.disabled) return;
    if (b.matches('[data-npo-pp]')) toggle();
    else if (b.matches('[data-npo-next]')) transport('next');
    else if (b.matches('[data-npo-prev]')) transport('previous');
    else if (b.matches('[data-npo-shuffle]')) { if (dev) C.setShuffle(dev.id, dev.attrs.shuffle !== true); }
    else if (b.matches('[data-npo-repeat]')) { if (dev) C.setRepeat(dev.id, C.REPEAT_NEXT[dev.attrs.repeat === 'all' || dev.attrs.repeat === 'one' ? dev.attrs.repeat : 'off']); }
    else if (b.matches('[data-npo-art]')) load('audio').then((m) => m.openAudio({ album: true })).catch((err) => console.error(err));
    else if (b.matches('[data-npo-rooms]')) pickRoom();
  });

  // Swipe down on the panel to dismiss: it follows the finger, then goes on its way or springs back.
  let drag = null;
  let dragged = false;
  panel.addEventListener('pointerdown', (ev) => {
    if (ev.button || ev.target.closest('button, .hs, .npo-bar, [data-pt]')) return;
    drag = { id: ev.pointerId, y: ev.clientY, dy: 0, v: speed() };
    drag.v.add(ev.clientY, ev.timeStamp);
    panel.setPointerCapture(ev.pointerId);
  });
  panel.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = Math.max(0, ev.clientY - drag.y);
    drag.v.add(ev.clientY, ev.timeStamp);
    drag.dy = dy;
    panel.classList.add('drag');
    panel.style.setProperty('--dy', `${dy}px`);
  });
  const release = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const { dy, v } = drag;
    drag = null;
    dragged = dy > 8;
    panel.classList.remove('drag');
    if (closes(dy, ev.type === 'pointerup' ? v.at(ev.timeStamp) : 0, panel.offsetHeight)) dismiss(); else panel.style.removeProperty('--dy');
  };
  panel.addEventListener('pointerup', release);
  panel.addEventListener('pointercancel', release);

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && overlayOn && !sheetOpen()) { if (host && host.onEscape) host.onEscape(); else dismiss(); }
  });

  document.addEventListener('sh:sheet-closed', () => { if (pending && dev && dev.state === 'playing' && !sheetOpen()) { requestAnimationFrame(() => { if (pending && tryShow()) pending = false; }); } });
  document.addEventListener('sh:music-closed', () => { overlayOn = false; pending = false; });
  document.addEventListener('sh:idle-home', () => { pending = false; if (picker) picker.close(); showOverlay(false, true); });

  api = {
    isOpen: () => overlayOn,
    show() { showOverlay(true); },
    hide(immediate) { pending = false; if (picker) picker.close(); showOverlay(false, immediate); },
  };

  subscribe((type, id) => { if (type === 'snapshot' || (type === 'entity' && WATCH.has(id))) paint(); });
  document.addEventListener('sh:now-playing', paint);
  paint();
}
