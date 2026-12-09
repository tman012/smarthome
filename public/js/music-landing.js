// Music landing: where Music opens. A "pick up where you left off" card for the last played playlist, album or song, the first
// playlists as Your Favorites, shortcuts into the library, and a mini player pinned to the bottom while something plays.
// Everything comes from what the app already has: the server's cached Spotify lists (playlists and Recently Played, refreshed only
// when Music is opened after their cache time) and the player the app already follows (see nowDevice). Nothing polls Spotify.
import { subscribe, audioPost, withOverlays, spotifySection, spotifySections } from './store.js';
import { openSheet } from './sheet.js';
import { AUDIO_ROOMS, AUDIO_DENON, AUDIO_SPOTIFY, AUDIO_EVERYWHERE_ENTITIES } from './layout.js';
import { audioPlaying } from './summary.js';
import { mountArt } from './art.js';
import { blurredBackdrop, mountProgress } from './nowkit.js';
import { openPlayTo } from './playto.js';
import { nowDevice, roomsText, roomList, activeRoom, rowVolume, playItemOn, reopenNow } from './playing.js';
import { setAudioStep } from './controls.js';
import { ai } from './aicons.js';
import { esc } from './util.js';
import { load } from './lazy.js';

const LAST = 'sh.audio.last';
const lastUsed = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const markUsed = (id) => { try { localStorage.setItem(LAST, id); } catch { /* storage unavailable */ } };

const WATCH = new Set([...AUDIO_ROOMS.map((r) => r.entity), AUDIO_DENON, AUDIO_SPOTIFY, ...AUDIO_EVERYWHERE_ENTITIES]);
const FAVORITES = 4;
const RESUME_WAIT_MS = 12000;
const KIND = { playlist: 'Playlist', album: 'Album', artist: 'Artist', track: 'Song', podcast: 'Podcast' };
// The library lists outlive the screen for a minute, so coming back to it shows the rows at once.
const KEEP_MS = 60000;
const kept = { at: 0, playlists: [], recent: [] };

const stroke = (d, size = 30) => `<svg class="ml-ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;
const ICON = {
  search: stroke('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', 30),
  speaker: stroke('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>', 28),
  down: stroke('<path d="m6 9.5 6 6 6-6"/>', 24),
  chev: stroke('<path d="m9.5 6 6 6-6 6"/>', 22),
  library: stroke('<path d="M4.5 4.5v15M9 4.5v15M13 5.5l3.2-.8 3.3 14.3-3.2.8z"/>', 34),
  clock: stroke('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', 34),
  heart: stroke('<path d="M12 19.5s-7-4.4-7-10A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7 2.5c0 5.6-7 10-7 10z"/>', 34),
  play: '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M7 4.5v15l12.5-7.5z"/></svg>',
  prev: '<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6 5.5h2.2v13H6zM19 5.5v13L9.5 12z"/></svg>',
  next: '<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M15.8 5.5H18v13h-2.2zM5 5.5l9.5 6.5L5 18.5z"/></svg>',
  pp: { play: '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 4.8v14.4l11.5-7.2z"/></svg>', pause: '<svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6.5 4.5h3.8v15H6.5zM13.7 4.5h3.8v15h-3.8z"/></svg>' },
};

const HTML = `
  <div class="ml-tint" data-tint><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
  <header class="ml-head">
    <h1>Music</h1>
    <button type="button" class="ml-round" data-search aria-label="Search">${ICON.search}</button>
    <button type="button" class="ml-room" data-room aria-label="Speaker">${ICON.speaker}<span data-room-name></span>${ICON.down}</button>
  </header>
  <section class="ml-hero" data-hero hidden>
    <div class="ml-hero-bg" data-hero-bg><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
    <span class="ml-hero-art ml-art" data-hero-art></span>
    <div class="ml-hero-tx">
      <span class="ml-kick">Pick up where you left off</span>
      <h2 data-hero-title></h2>
      <p data-hero-sub></p>
      <button type="button" class="ml-resume" data-resume>${ICON.play}<span>Resume</span></button>
    </div>
  </section>
  <div class="ml-sec" data-favs-head hidden><h3>Your Favorites</h3><button type="button" class="ml-all" data-all>View All${ICON.chev}</button></div>
  <div class="ml-favs" data-favs></div>
  <nav class="ml-links" aria-label="Music">
    <button type="button" data-link="library">${ICON.library}<span>Library</span>${ICON.chev}</button>
    <button type="button" data-link="recents">${ICON.clock}<span>Recents</span>${ICON.chev}</button>
    <button type="button" data-link="liked">${ICON.heart}<span>Liked Songs</span>${ICON.chev}</button>
  </nav>
  <footer class="ml-mini" data-mini hidden>
    <div class="ml-mini-bg" data-mini-bg><canvas width="48" height="48"></canvas><canvas width="48" height="48"></canvas></div>
    <button type="button" class="ml-mini-art ml-art" data-mini-art aria-label="Now Playing"><img alt=""><img alt=""></button>
    <button type="button" class="ml-mini-tx" data-mini-open aria-label="Now Playing"><b data-mini-title></b><span data-mini-by></span></button>
    <div class="ml-mini-ctl">
      <button type="button" data-prev aria-label="Previous">${ICON.prev}</button>
      <button type="button" class="ml-pp" data-pp data-m="pause" aria-label="Play or pause"></button>
      <button type="button" data-next aria-label="Next">${ICON.next}</button>
      <button type="button" data-vol aria-label="Volume">${ICON.speaker}</button>
    </div>
    <div class="ml-prog" data-prog>
      <div class="pg-bar" data-bar role="slider" tabindex="0" aria-label="Position" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="pg-rail"><div class="pg-fill"></div></div><div class="pg-knob"></div></div>
      <div class="pg-time"><span data-el>0:00</span><span data-du>0:00</span></div>
    </div>
  </footer>`;

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };

export function openMusicLanding() {
  const sheet = openSheet({ cls: 'ml', label: 'Music', html: HTML, page: true, onClose: () => { closed = true; off(); prog.stop(); clearTimeout(resumeTimer); if (picker) picker.close(); } });
  const el = sheet.el;
  const $ = (s) => el.querySelector(s);
  const tint = blurredBackdrop($('[data-tint]'), { size: 3, dark: 0.2 });
  const heroBg = blurredBackdrop($('[data-hero-bg]'), { size: 3, dark: 0.4 });
  const miniBg = blurredBackdrop($('[data-mini-bg]'), { size: 3, dark: 0.5 });
  const heroArt = $('[data-hero-art]');
  const mini = $('[data-mini]');
  const miniArt = mountArt($('[data-mini-art]'), { hideEmpty: false, onShow: miniBg.show, onClear: miniBg.clear });
  const prog = mountProgress($('[data-prog]'), { live: () => !closed, knob: 12, total: true });
  const ppBtn = $('[data-pp]');
  const resumeBtn = $('[data-resume]');
  const roomName = $('[data-room-name]');

  let closed = false;
  let picker = null;
  let hero = null;
  let favs = [];
  let chosen = null;
  let resumeTimer = 0;
  let resuming = false;
  let dev = null;
  let favSig = '';
  let heroSig = '';

  const ents = () => withOverlays();

  // The speaker shown in the pill: where it plays now, else where it was last sent, else the first room.
  function roomChoice(e) {
    const list = roomList(e);
    const has = (k) => list.some(([id]) => id === k);
    const live = dev ? activeRoom(e, dev) : null;
    if (live && has(live)) return live;
    if (chosen && has(chosen)) return chosen;
    const last = lastUsed();
    if (last && has(last)) return last;
    return (list.find(([id]) => id === 'kitchen') || list.find(([id]) => !/^everywhere$/i.test(id)) || list[0] || [''])[0];
  }
  const roomLabel = (e, id) => { const hit = roomList(e).find(([k]) => k === id); return hit ? hit[1] : ''; };

  function paintHero() {
    const sig = hero ? `${hero.key}|${hero.title}|${hero.thumb || ''}` : '';
    if (sig === heroSig) return;
    heroSig = sig;
    const box = $('[data-hero]');
    setHidden(box, !hero);
    if (!hero) { heroBg.clear(); tint.clear(); return; }
    setText($('[data-hero-title]'), hero.title);
    setText($('[data-hero-sub]'), hero.sub || KIND[hero.kind] || '');
    heroArt.innerHTML = '';
    if (hero.thumb) {
      const im = new Image();
      im.alt = '';
      im.decoding = 'async';
      im.addEventListener('load', () => { if (closed) return; heroArt.append(im); try { heroBg.show(im, hero.thumb); tint.show(im, hero.thumb); } catch { /* keep the plain background */ } }, { once: true });
      im.src = hero.thumb;
    }
  }

  function paintFavs() {
    const sig = favs.map((f) => f.key).join();
    setHidden($('[data-favs-head]'), !favs.length);
    if (sig === favSig) return;
    favSig = sig;
    $('[data-favs]').innerHTML = favs.map((f) => `<button type="button" class="ml-fav" data-fav="${esc(f.key)}" aria-label="${esc(f.title)}"><span class="ml-art">${f.thumb ? `<img src="${esc(f.thumb)}" alt="" decoding="async">` : ''}</span><b>${esc(f.title)}</b></button>`).join('');
  }

  function paintMini(e) {
    dev = nowDevice(e);
    const show = !!dev;
    el.classList.toggle('playing', show);
    setHidden(mini, !show);
    if (!show) { miniArt.set(''); prog.set(null); return; }
    const a = dev.attrs;
    const playing = dev.state === 'playing';
    setText($('[data-mini-title]'), a.media_title || '');
    const room = roomsText(e, dev);
    setText($('[data-mini-by]'), [a.media_artist, room].filter(Boolean).join(' · '));
    miniArt.set(a.art || '');
    const mark = playing ? 'pause' : 'play';
    if (ppBtn.dataset.m !== mark || !ppBtn.firstChild) { ppBtn.dataset.m = mark; ppBtn.innerHTML = ICON.pp[mark]; }
    prog.set(dev);
    if (playing && resuming) endResume();
  }

  function paint() {
    if (closed) return;
    const e = ents();
    paintMini(e);
    setText(roomName, roomLabel(e, roomChoice(e)) || 'Speakers');
    resumeBtn.disabled = resuming;
    resumeBtn.classList.toggle('busy', resuming);
  }

  function endResume() { resuming = false; clearTimeout(resumeTimer); resumeBtn.disabled = false; resumeBtn.classList.remove('busy'); }

  async function resume() {
    if (!hero || resuming) return;
    const room = roomChoice(ents());
    if (!room) return;
    resuming = true;
    paint();
    resumeTimer = setTimeout(() => { endResume(); paint(); }, RESUME_WAIT_MS);
    markUsed(room);
    chosen = room;
    const r = await playItemOn(hero.key, room);
    if (closed) return;
    if (!r.ok) endResume();
    paint();
  }

  function pickRoom() {
    if (picker) return;
    const e = ents();
    picker = openPlayTo(sheet, {
      center: true,
      list: roomList(e),
      sel: roomChoice(e),
      current: () => (dev ? activeRoom(ents(), dev) : null),
      busy: () => false,
      // A speaker picked while music plays moves it there; picked while nothing plays it only becomes the speaker Resume uses.
      play: async (room) => {
        markUsed(room);
        chosen = room;
        if (!dev) { paint(); return true; }
        const r = await playItemOn('current', room);
        paint();
        return r.ok;
      },
      onClose: () => { picker = null; },
      volume: { info: (key) => rowVolume(ents(), key), set: (ids, level) => { for (const id of ids) setAudioStep(id, level); } },
    });
  }

  const openLibrary = (o = {}) => load('audio').then((m) => m.openAudio(o)).catch((err) => console.error(err));
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b || b.disabled) return;
    if (b.matches('[data-search]')) openLibrary({ search: true });
    else if (b.matches('[data-room]')) pickRoom();
    else if (b.matches('[data-resume]')) resume();
    else if (b.matches('[data-all]')) openLibrary({ tab: 'playlist' });
    else if (b.matches('[data-fav]')) { const f = favs.find((x) => x.key === b.dataset.fav); if (f) openLibrary({ item: f }); }
    else if (b.matches('[data-link="library"], [data-link="liked"]')) openLibrary();
    else if (b.matches('[data-link="recents"]')) openLibrary({ tab: 'track' });
    else if (b.matches('[data-pp]') && dev) audioPost({ action: 'transport', entity: dev.id, command: dev.state === 'playing' ? 'pause' : 'play' });
    else if (b.matches('[data-next]') && dev) audioPost({ action: 'transport', entity: dev.id, command: 'next' });
    else if (b.matches('[data-prev]') && dev) audioPost({ action: 'transport', entity: dev.id, command: 'previous' });
    else if (b.matches('[data-vol]')) pickRoom();
    else if (b.matches('[data-mini-open], [data-mini-art]') && dev) { reopenNow(); sheet.close(); document.dispatchEvent(new Event('sh:now-playing')); }
  });

  const off = subscribe((type, id) => { if (type === 'snapshot' || (type === 'entity' && WATCH.has(id))) paint(); });

  // The lists: shown at once from the last load, else fetched once. The server answers from its disk cache and asks Spotify only
  // when a list is past its cache time.
  function fill() {
    const lists = kept.playlists;
    favs = lists.filter((x) => x.kind === 'playlist' || !x.kind).slice(0, FAVORITES);
    const last = kept.recent.find((x) => x.kind !== 'artist' && x.kind !== 'podcast') || null;
    hero = last || favs[0] || null;
    paintHero();
    paintFavs();
  }
  async function load0() {
    if (Date.now() - kept.at < KEEP_MS) { fill(); return; }
    if (kept.at) fill();
    const { sections } = await spotifySections();
    if (closed) return;
    const has = (id) => sections.some((s) => s.id === id);
    const [playlists, recent] = await Promise.all([has('playlists') ? spotifySection('playlists') : null, has('recent') ? spotifySection('recent') : null]);
    if (closed) return;
    if (playlists) kept.playlists = playlists;
    if (recent) kept.recent = recent;
    kept.at = Date.now();
    fill();
  }
  paint();
  load0();
  return sheet;
}
