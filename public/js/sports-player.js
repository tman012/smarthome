// v2.9.228: the tablet's live player for Sports. A channel number is asked of Game Day (/gd/api/watch?n=, through the server's /gd/
// proxy), which starts the channel on the Live TV stream server and answers with an HLS address (/gd/watch/<id>/index.m3u8); stream
// URLs from the playlist never reach the browser. The picture fills the screen; a tap shows or hides the bar (title, channel, LIVE,
// close), which hides by itself 3 seconds into playback. The stream is kept alive every 20 seconds and the idle timer is kept awake
// while it plays. Closing (X, Back or Escape) stops the stream and returns to the game.
import { touchIdle } from './idle.js';

const HLS_JS = '/js/vendor/hls.min.js?v=1.5.20';
const BUF = { liveSyncDuration: 3, liveMaxLatencyDuration: 15, maxLiveSyncPlaybackRate: 1.1, maxBufferLength: 8, maxMaxBufferLength: 16, backBufferLength: 10 };
const CID = (() => {
  try {
    let c = localStorage.getItem('sh.sports.cid');
    if (!/^[\w-]{6,40}$/.test(c || '')) { c = `sp${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`; localStorage.setItem('sh.sports.cid', c); }
    return c;
  } catch { return 'shsports'; }
})();
let hlsP = null;
const loadHls = () => (window.Hls ? Promise.resolve() : (hlsP = hlsP || new Promise((ok, bad) => {
  const s = document.createElement('script'); s.src = HLS_JS; s.onload = ok; s.onerror = () => { hlsP = null; bad(new Error('hls.js')); }; document.head.appendChild(s);
})));
const okStream = (u) => typeof u === 'string' && /^\/gd\/watch\/[a-f0-9]{10}\/index\.m3u8(\?[\w=&.-]*)?$/.test(u);

export function openLivePlayer({ host, number, title, channel, ic, esc, onClose }) {
  host.insertAdjacentHTML('beforeend', `<div class="sp-pl on busy" data-pl role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <video class="sp-pl-v" playsinline autoplay></video>
    <div class="sp-pl-ui">
      <button type="button" class="ml-round sp-pl-x" data-plx aria-label="Close">${ic('x')}</button>
      <div class="sp-pl-tx"><b>${esc(title)}</b><small><span class="sp-live-pill"><i></i>LIVE</span>${esc(channel)}</small></div>
    </div>
    <i class="sp-pl-spin" aria-hidden="true"></i>
    <div class="sp-pl-err"><p data-plmsg>Couldn't play this channel</p><button type="button" class="ml-btn" data-plretry>Try again</button></div>
  </div>`);
  const root = host.lastElementChild;
  const v = root.querySelector('video');
  let hls = null; let keep = 0; let awake = 0; let uiT = 0; let closed = false; let id = '';

  const showUi = () => { root.classList.add('on'); clearTimeout(uiT); if (!v.paused && !root.classList.contains('err')) uiT = setTimeout(() => root.classList.remove('on'), 3000); };
  const fail = (msg) => { if (closed) return; root.classList.remove('busy'); root.classList.add('err', 'on'); root.querySelector('[data-plmsg]').textContent = msg || "Couldn't play this channel"; };
  const teardown = () => {
    clearInterval(keep); clearInterval(awake); keep = 0;
    if (hls) { try { hls.destroy(); } catch { /* gone */ } hls = null; }
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* gone */ }
  };
  async function start() {
    teardown();
    root.classList.remove('err'); root.classList.add('busy', 'on');
    let j = null;
    try {
      const r = await fetch(`/gd/api/watch?n=${encodeURIComponent(number)}&b=low&cid=${encodeURIComponent(CID)}`, { cache: 'no-store', credentials: 'same-origin' });
      j = r.ok ? await r.json() : null;
    } catch { j = null; }
    if (closed) return;
    if (!j || !okStream(j.url)) return fail(j && j.error ? j.error : "Couldn't start this channel");
    id = /^\/gd\/watch\/([a-f0-9]{10})\//.exec(j.url)[1];
    try { await loadHls(); } catch { /* native HLS below */ }
    if (closed) return;
    if (window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ ...BUF, lowLatencyMode: false, manifestLoadingTimeOut: 45000, manifestLoadingMaxRetry: 2, levelLoadingTimeOut: 20000 });
      hls.on(window.Hls.Events.ERROR, (_e, d) => { if (d && d.fatal) fail(); });
      hls.loadSource(j.url); hls.attachMedia(v);
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) v.src = j.url;
    else return fail('This tablet cannot play live TV');
    const p = v.play(); if (p && p.catch) p.catch(() => { root.classList.remove('busy'); showUi(); });
    keep = setInterval(() => { if (id) fetch(`/gd/api/watch/keep/${id}`, { method: 'POST', credentials: 'same-origin' }).catch(() => {}); }, 20000);
    awake = setInterval(() => { if (!v.paused) touchIdle(); }, 15000);
  }
  const close = () => {
    if (closed) return; closed = true;
    clearTimeout(uiT); teardown();
    document.removeEventListener('keydown', onKey, true);
    root.remove();
    if (onClose) onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  v.addEventListener('playing', () => { root.classList.remove('busy', 'err'); showUi(); touchIdle(); });
  v.addEventListener('waiting', () => { if (!v.paused) root.classList.add('busy'); });
  root.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('[data-plx]')) return close();
    if (e.target.closest('[data-plretry]')) return start();
    if (v.paused && !root.classList.contains('err')) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
    if (root.classList.contains('on') && !v.paused) { clearTimeout(uiT); root.classList.remove('on'); } else showUi();
  });
  start();
  return { close };
}
