import { store } from './store.js';
import { ms } from './util.js';
import { createPlayer } from './camstream.js';
import { cameraControls } from './camctl.js';
import { cameraLabel } from './layout.js';
import { openSheet, closeButton, sheetHeader, backRow, bindBack } from './sheet.js';

const MIN_BYTES = 512;
const STILL_MAX_W = 1280;
const HOLD_MAX_W = 1280;
const MIN_SIDE = 32;
const OFFSCREEN_GRACE = 1000;
const COVER_GRACE = 2000;

const cams = new Map();
let large = null;
let returnToPopup = false;
let observer = null;

const loadImage = (url) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('decode'));
  img.src = url;
});

// A frame is usable when it has real dimensions and is not a flat fill (black, grey or white).
function usable(img) {
  const w = img.naturalWidth; const h = img.naturalHeight;
  if (w && h && (w < MIN_SIDE || h < MIN_SIDE)) return false;
  const c = document.createElement('canvas');
  c.width = 32; c.height = 18;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, c.width, c.height);
  let d;
  try { d = g.getImageData(0, 0, c.width, c.height).data; } catch { return true; }
  let lo = 255; let hi = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    if (l < lo) lo = l;
    if (l > hi) hi = l;
  }
  return hi - lo >= 4;
}

// A 4K still is decoded once, off the page, and handed on as a picture no wider than the tile can use.
async function shrink(blob) {
  if (typeof createImageBitmap !== 'function') return blob;
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { return blob; }
  try {
    if (bmp.width <= STILL_MAX_W) return blob;
    const w = STILL_MAX_W; const h = Math.round((bmp.height * w) / bmp.width);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    const out = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.85));
    return out || blob;
  } finally { bmp.close(); }
}

// -> object URL of a decoded, non-blank snapshot; throws otherwise
async function fetchStill(id) {
  const res = await fetch(`/api/camera/${id}?t=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin' });
  if (res.status === 401) { location.replace('/pin.html'); throw new Error('auth'); }
  if (!res.ok) throw new Error('status');
  const blob = await res.blob();
  if (blob.size < MIN_BYTES) throw new Error('tiny');
  const url = URL.createObjectURL(await shrink(blob));
  try {
    const img = await loadImage(url);
    if (img.decode) { try { await img.decode(); } catch { /* shown anyway */ } }
    if (!usable(img)) throw new Error('blank');
  } catch (e) { URL.revokeObjectURL(url); throw e; }
  return url;
}

function paint(cam, state, mode) {
  if (mode) cam.mode = mode;
  if (state === 'starting' || state === 'idle' || state === 'none') { cam.shown = false; cam.mode = null; }
  if (state === 'live') cam.shown = true;
  const showing = (state === 'live' || state === 'reconnecting') && cam.shown;
  const c = cam.el.classList;
  c.toggle('ok', showing);
  c.toggle('stale', state === 'reconnecting');
  c.toggle('nocam', state === 'none');
  c.toggle('vid', showing && cam.mode !== 'still');
  if (state === 'none') releaseFrame(cam);
  if (state === 'none' || state === 'idle') clearStill(cam);
  if (large && large.cam === cam) { syncLarge(); large.controls.refresh(); }
}

function clearStill(cam) {
  if (cam.url) { cam.img.removeAttribute('src'); URL.revokeObjectURL(cam.url); cam.url = null; }
}

function makeVideo() {
  const v = document.createElement('video');
  v.muted = true; v.defaultMuted = true; v.autoplay = true; v.loop = false; v.controls = false;
  v.playsInline = true; v.disablePictureInPicture = true; v.disableRemotePlayback = true;
  for (const [k, val] of [['muted', ''], ['playsinline', ''], ['webkit-playsinline', ''], ['autoplay', ''], ['disablepictureinpicture', ''], ['disableremoteplayback', '']]) v.setAttribute(k, val);
  v.tabIndex = -1;
  return v;
}

// Last picture of a tile, kept on a canvas layered over the video while its source changes, so the tile is never blank.
function holdFrame(cam) {
  const v = cam.video;
  let src = null; let w = 0; let h = 0;
  if (cam.el.classList.contains('vid') && v.videoWidth && v.readyState >= 2) { src = v; w = v.videoWidth; h = v.videoHeight; }
  else if (cam.el.classList.contains('ok') && cam.img.src && cam.img.complete && cam.img.naturalWidth) { src = cam.img; w = cam.img.naturalWidth; h = cam.img.naturalHeight; }
  if (!src) return;
  const k = Math.min(1, HOLD_MAX_W / w);
  const cw = Math.round(w * k); const ch = Math.round(h * k);
  if (cam.hold.width !== cw || cam.hold.height !== ch) { cam.hold.width = cw; cam.hold.height = ch; }
  try { cam.hold.getContext('2d').drawImage(src, 0, 0, cw, ch); } catch { return; }
  cam.el.classList.add('holding');
  if (large && large.cam === cam) syncLarge();
}

function releaseFrame(cam) {
  cam.el.classList.remove('holding');
  if (large && large.cam === cam) syncLarge();
}

function makeCam(id, el) {
  const cam = { id, el, img: el.querySelector('img'), video: el.querySelector('video'), hold: el.querySelector('canvas.hold'), url: null, shown: false, mode: null, visible: false, stopTimer: 0 };
  cam.player = createPlayer({
    id,
    video: cam.video,
    fetchStill,
    showStill: (url) => { const prev = cam.url; cam.img.src = url; cam.url = url; if (prev) URL.revokeObjectURL(prev); },
    discardStill: (url) => URL.revokeObjectURL(url),
    onAuth: () => location.replace('/pin.html'),
    hold: () => holdFrame(cam),
    release: () => releaseFrame(cam),
    onState: (state, mode) => paint(cam, state, mode),
  });
  return cam;
}

// A popup or the Now Playing overlay hides every tile behind it, except the tiles of the Cameras popup itself; the large view of a
// camera keeps its own stream running.
function covered(cam) {
  if (large) return large.cam !== cam;
  if (document.body.classList.contains('sheet-open') && !cam.el.closest('.sheet.cams')) return true;
  const npo = document.getElementById('npo');
  const mpo = document.getElementById('mpo');
  return (!!npo && !npo.hidden) || (!!mpo && !mpo.hidden);
}

// The camera in the large view stays wanted while the Cameras popup (and so its tile) is gone.
const wanted = (cam) => !document.hidden && (large && large.cam === cam ? !covered(cam) : cam.visible && cam.el.isConnected && !covered(cam));

// Streams run only while the tile is on screen, nothing covers it and the page is visible. A stream that stops keeps its last
// picture on the tile; it waits a moment first so a popup that opens and closes straight away does not reconnect anything.
function sync(cam) {
  clearTimeout(cam.stopTimer);
  if (wanted(cam)) { cam.player.start(); return; }
  if (document.hidden || (!cam.el.isConnected && !(large && large.cam === cam))) cam.player.stop();
  else cam.stopTimer = setTimeout(() => { if (!wanted(cam)) cam.player.stop(); }, covered(cam) ? COVER_GRACE : OFFSCREEN_GRACE);
}

function syncAll() { for (const cam of cams.values()) sync(cam); }

function drop(id) {
  const cam = cams.get(id);
  if (!cam) return;
  clearTimeout(cam.stopTimer);
  cam.player.stop();
  if (observer) observer.unobserve(cam.el);
  if (large && large.cam === cam) large.sheet.close(true);
  clearStill(cam);
  cams.delete(id);
}

function setName(el, id) {
  const name = cameraLabel(store.entities[id].name);
  const cn = el.querySelector('.cn');
  if (cn.textContent !== name) cn.textContent = name;
  const label = `${name} camera`;
  if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
}

function syncLarge() {
  const { cam, stage } = large;
  const cls = `cm big ${['ok', 'stale', 'nocam', 'vid', 'holding'].filter((c) => cam.el.classList.contains(c)).join(' ')}`.trim();
  if (stage.className !== cls) stage.className = cls;
}

// The large view takes over the tile's own picture elements, so it shows the same session (a second Nest stream
// per camera is not available) and the tile keeps renewing, reconnecting and stopping exactly as before.
export function openCamera(id) {
  const cam = cams.get(id);
  if (!cam || !store.entities[id]) return null;
  const name = cameraLabel(store.entities[id].name);
  const stage = document.createElement('div');
  stage.innerHTML = `<div class="off">${ms('videocam_off', 56)}</div><div class="cn"></div><div class="tm">Live</div>${closeButton()}`;
  stage.querySelector('.cn').textContent = name;
  stage.prepend(cam.img);
  stage.insertBefore(cam.video, stage.querySelector('.off'));
  stage.insertBefore(cam.hold, stage.querySelector('.off'));
  const fromPopup = !!document.querySelector('.sheet.cams');
  const handBack = () => {
    large.controls.close();
    cam.el.prepend(cam.img);
    cam.el.insertBefore(cam.video, cam.el.querySelector('.off'));
    cam.el.insertBefore(cam.hold, cam.el.querySelector('.off'));
    large = null;
    returnToPopup = fromPopup;
    const p = cam.video.play && cam.video.play();
    if (p && p.catch) p.catch(() => {});
  };
  const sheet = openSheet({ cls: 'camview', label: name, onClose: handBack, page: true });
  sheet.el.insertAdjacentHTML('afterbegin', backRow(name));
  bindBack(sheet);
  sheet.el.append(stage);
  large = { id, cam, stage, sheet, controls: cameraControls(stage, { id, player: cam.player }) };
  syncLarge();
  const p = cam.video.play && cam.video.play();
  if (p && p.catch) p.catch(() => {});
  return sheet;
}

export const largeCamera = () => (large ? large.id : null);

function buildTile(id) {
  const el = document.createElement('div');
  el.className = 'cm';
  el.dataset.id = id;
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.innerHTML = `<img alt=""><canvas class="hold" aria-hidden="true"></canvas><div class="off">${ms('videocam_off', 28)}</div><div class="cn"></div><div class="tm">Live</div>`;
  el.insertBefore(makeVideo(), el.querySelector('.hold'));
  const cam = makeCam(id, el);
  cams.set(id, cam);
  if (observer) observer.observe(el); else cam.visible = true;
  return el;
}

// One tile per camera in `ids` that exists, in order. A tile that is already there is never detached or rebuilt, so its
// stream and <video> keep running; only a slot whose camera changed gets a new tile.
export function renderCameras(strip, ids) {
  const want = ids.filter((id) => store.entities[id]);
  const byId = new Map([...strip.children].map((c) => [c.dataset.id, c]));
  for (const [id, el] of byId) if (!want.includes(id)) { drop(id); el.remove(); }
  let at = strip.firstElementChild;
  for (const id of want) {
    let el = byId.get(id);
    if (!el) el = buildTile(id);
    if (el !== at) strip.insertBefore(el, at);
    else at = at.nextElementSibling;
    setName(el, id);
  }
  requestAnimationFrame(syncAll);
}

let strip = null;

// The cameras Home Assistant has, kept as live tiles in one strip that lives off the page until the Cameras popup shows it.
export function updateCameras(ids) {
  if (!strip) { strip = document.createElement('div'); strip.className = 'strip'; }
  renderCameras(strip, ids);
}

export function openCameras() {
  if (!strip || !strip.children.length) return null;
  const sheet = openSheet({ cls: 'cams', label: 'Cameras', onClose: () => strip.remove(), page: true });
  sheet.el.insertAdjacentHTML('afterbegin', backRow('Cameras'));
  bindBack(sheet);
  sheet.el.append(strip);
  return sheet;
}

export function initCameras() {
  // Closing the large view of a camera opened from the Cameras popup goes back to that popup, so the other cameras are one tap away.
  document.addEventListener('sh:sheet-closed', (e) => {
    const back = returnToPopup;
    returnToPopup = false;
    if (back && !(e.detail && (e.detail.replaced || e.detail.remaining))) openCameras();
  });
  const open = (e) => {
    const el = e.target.closest && e.target.closest('.strip .cm');
    if (el) openCamera(el.dataset.id);
  };
  document.addEventListener('click', open);
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.strip .cm')) { e.preventDefault(); open(e); }
  });
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const cam = [...cams.values()].find((c) => c.el === e.target);
        if (!cam) continue;
        cam.visible = e.isIntersecting;
        sync(cam);
      }
    }, { threshold: 0.25 });
    for (const cam of cams.values()) observer.observe(cam.el);
  } else for (const cam of cams.values()) cam.visible = true;
  document.addEventListener('visibilitychange', syncAll);
  new MutationObserver(syncAll).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const npoWatched = new Set();
  const watchNpo = () => {
    for (const id of ['npo', 'mpo']) {
      const npo = document.getElementById(id);
      if (!npo || npoWatched.has(id)) continue;
      npoWatched.add(id);
      new MutationObserver(syncAll).observe(npo, { attributes: true, attributeFilter: ['hidden'] });
    }
  };
  watchNpo();
  new MutationObserver(watchNpo).observe(document.body, { childList: true });
  window.addEventListener('pagehide', () => { for (const cam of cams.values()) cam.player.stop(); });
  window.addEventListener('pageshow', syncAll);
}
