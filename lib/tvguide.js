'use strict';
// TV Guide (/tvg/): serves the TV Guide mobile app (tv-guide, LIVE_TV_URL) same-origin so Mobile Live TV loads
// identically to the TV Guide app mobile page (hero carousel, Sports/Movies/News rails, full Guide grid, search,
// HLS Watch on Phone, AirPlay/Cast, Watch on TV). SmartHome's own PIN gate protects it; no cookies or forwarded
// headers go upstream. Streams, logos, and artwork are streamed directly; text/JSON/m3u8 paths are rewritten onto /tvg/.
const { Readable } = require('stream');

const PREFIX = '/tvg';
const TEXT = /^(text\/html|text\/css|text\/javascript|application\/javascript|application\/json|application\/manifest\+json|application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl)/i;
const ROOTS = /(["'`(])\/(?=(?:api|stream|logo|art|pin|settings)(?=[/?"'`)#]|$)|(?:styles\.css|premium\.css|app\.js|home\.js|hls\.min\.js|GoogleSansFlex-latin\.woff2|icon\.svg|manifest\.webmanifest|index\.html|settings\.html|pin\.html)(?=[?"'`)#]))/g;
const STREAM_BIN = /^\/(?:stream\/[^/]+\/(?:cast\/)?seg_\d+\.ts|logo\/|art\/|GoogleSansFlex-latin\.woff2)/i;
const PATH_OK = /^\/[\w\-./%]{0,220}$/;
const QUERY_OK = /^(\?[\w\-.~%+=&,:*]{0,600})?$/;
const PASS = ['content-type', 'cache-control', 'retry-after', 'content-length'];
const MAX_BODY = 64 * 1024;

// Embedded inside SmartHome Mobile Luma-style modal sheet (exact twin of Luma's Movie modal):
// - the phone app's colours (#10141e, slate cards, #8fc0f8 accents)
// - Top-left 40px circular X close button (exact .ld-close), Guide pill, Search button on far right (no Settings gear, no notch)
// - Channel/Show detail (#sheet) styled 1:1 like Luma's Movie modal: full-height slide-up sheet, top-left X close button,
//   full-bleed blended hero, white Watch pill, circular glass actions, and smooth swipe-down-to-dismiss back to Live TV
const EMBED_CSS = `<style id="sh-tvg-embed">
html.sh-embed {
  --bg: #10141e !important;
  --s1: #171e2b !important;
  --s2: #1b2433 !important;
  --s3: #263346 !important;
  --line: rgba(255, 255, 255, 0.10) !important;
  --tx: rgba(255, 255, 255, 0.95) !important;
  --tx2: rgba(255, 255, 255, 0.58) !important;
  --mut: rgba(255, 255, 255, 0.42) !important;
  --ac: #8fc0f8 !important;
  --acink: #0c1019 !important;
  --acd: rgba(90, 157, 240, 0.24) !important;
  --glass: rgba(255, 255, 255, 0.08) !important;
  --glass2: rgba(255, 255, 255, 0.14) !important;
  --hair: inset 0 0 0 1px rgba(255, 255, 255, 0.12) !important;
  --gsh: 0 10px 28px rgba(4, 7, 14, 0.45) !important;
  --sa-top: 0px !important;
  --safe-t: 0px !important;
  --hdr: 68px !important;
}
html.sh-embed, html.sh-embed body, html.sh-embed #app {
  height: 100% !important;
  min-height: 100% !important;
  background: #10141e !important;
  background-color: #10141e !important;
}
html.sh-embed body::before { display: none !important; }
html.sh-embed .top {
  background: rgba(16, 20, 30, 0.92) !important;
  -webkit-backdrop-filter: blur(22px) saturate(150%) !important;
  backdrop-filter: blur(22px) saturate(150%) !important;
}
html.sh-embed .top .bar {
  height: 56px !important;
  padding: 1px 14px 9px !important;
  gap: 10px !important;
}
html.sh-embed #home {
  padding-top: 64px !important;
}
html.sh-embed body.guidev .vs {
  padding-top: 56px !important;
}
/* Hide Settings and header Guide/switch buttons; Guide lives as a Luma pill under the hero section */
html.sh-embed .top .bar .shbtn,
html.sh-embed .top .bar .gvbtn,
html.sh-embed .top .bar .vsw { display: none !important; }
html.sh-embed body:not(.guidev) .top .bar .hmbtn { display: none !important; }
html.sh-embed body.guidev .top .bar .hmbtn {
  order: 1 !important;
  flex: none !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  width: 40px !important;
  height: 40px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.08) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12) !important;
  color: rgba(255, 255, 255, 0.92) !important;
}
/* Luma-style pill row placed directly under the Hero section (.feat), right above Sports */
html.sh-embed .sh-tvg-pills {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px 4px;
  margin-top: 16px;
  overflow-x: auto;
  scrollbar-width: none;
}
html.sh-embed .sh-tvg-pills::-webkit-scrollbar { display: none; }
html.sh-embed .sh-tvg-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 18px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.10);
  color: rgba(255, 255, 255, 0.88);
  font-size: 14px;
  font-weight: 500;
  flex: none;
  touch-action: manipulation;
  transition: transform 120ms ease, background 120ms ease;
}
html.sh-embed .sh-tvg-pill svg { width: 17px; height: 17px; flex: none; }
html.sh-embed .sh-tvg-pill:active { transform: scale(0.95); background: rgba(255, 255, 255, 0.14); }
html.sh-embed .sh-tvg-pills + .rail { margin-top: 20px !important; }
/* v2.9.278: no X: the phone app's sheet has a notch over this page. The title is centered under it. */
html.sh-embed .top .bar .brand { display: block !important; position: absolute !important; left: 50% !important; top: 8px !important; transform: translateX(-50%) !important; font-size: 19px !important; font-weight: 700 !important; }
html.sh-embed .top .bar .brand .mark { display: none !important; }
html.sh-embed body.guidev .top .bar .brand { display: none !important; } /* the channel group is that view's heading */
html.sh-embed .top { padding-top: 0 !important; }
html.sh-embed .top .bar .srch-btn {
  order: 9 !important;
  margin-left: auto !important;
  width: 40px !important;
  min-width: 40px !important;
  height: 40px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.08) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12) !important;
  color: rgba(255, 255, 255, 0.92) !important;
}
/* Luma hero, cards, progress bars, and channel rows */
html.sh-embed .hs::after {
  background: linear-gradient(180deg, rgba(16, 20, 30, 0) 30%, rgba(16, 20, 30, 0.56) 62%, rgba(16, 20, 30, 0.94) 100%) !important;
}
html.sh-embed .cd-img, html.sh-embed .rw-img {
  background: linear-gradient(145deg, var(--tint), #171e2b) !important;
  border: 1px solid rgba(255, 255, 255, 0.08);
}
html.sh-embed .cd.noart .cd-img, html.sh-embed .rw-img.noart {
  background: radial-gradient(120% 120% at 30% 20%, #263346, #171e2b 70%) !important;
}
html.sh-embed .clogo {
  background: rgba(16, 20, 30, 0.72) !important;
}
html.sh-embed .pg i, html.sh-embed .dt-p .pbar i, html.sh-embed .pbar i {
  background: #5a9df0 !important;
}
html.sh-embed .hd i.on {
  background: #8fc0f8 !important;
}
html.sh-embed .rail h2, html.sh-embed .chs h2 {
  font-size: 19px !important;
  font-weight: 600 !important;
  color: #fff !important;
}
/* Channel/Show Detail Sheet — exact 1:1 mirror of Luma's Movie/Show Modal */
html.sh-embed .scrim.on, html.sh-embed .pscrim {
  background: rgba(8, 5, 20, 0.55) !important;
}
html.sh-embed .sheet {
  position: fixed !important;
  inset: 0 !important;
  top: 0 !important;
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  width: 100% !important;
  max-width: none !important;
  height: 100% !important;
  max-height: 100% !important;
  border-radius: 20px 20px 0 0 !important;
  padding: 0 18px calc(36px + var(--gap, 0px)) !important;
  background: #10141e !important;
  background-image: none !important;
  border: 0 !important;
  box-shadow: 0 -1px 0 rgba(255, 255, 255, 0.08), 0 -14px 44px rgba(0, 0, 0, 0.65) !important;
  transform: translate3d(0, 100%, 0);
  transition: transform 480ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
  z-index: 25 !important;
}
html.sh-embed .sheet.on {
  transform: none;
}
html.sh-embed .sheet::before, html.sh-embed .sheet .sh-h {
  display: none !important;
}
html.sh-embed .sheet:not(:has(.hero)) {
  padding-top: 44px !important;
}
html.sh-embed .sheet .hero {
  margin: 0 -18px 0 !important;
  aspect-ratio: 16 / 10 !important;
  border-radius: 20px 20px 0 0 !important;
  position: relative !important;
}
html.sh-embed .sheet .hero::after, html.sh-embed #pdetail .hero::after {
  background: linear-gradient(180deg, rgba(16, 20, 30, 0) 24%, rgba(16, 20, 30, 0.58) 66%, #10141e 100%) !important;
}
/* Centered show logo over blended hero artwork, just like Luma Movie/Show modal */
html.sh-embed .sheet .hero .hlogo {
  left: 50% !important;
  right: auto !important;
  bottom: 12px !important;
  transform: translateX(-50%) !important;
  max-width: 68% !important;
  max-height: 76px !important;
  object-fit: contain !important;
  filter: drop-shadow(0 4px 14px rgba(0, 0, 0, 0.65)) !important;
}
/* v2.9.278: the channel sheet's close button is its notch */
html.sh-embed .sheet .sh-x {
  display: block !important;
  position: absolute !important;
  top: 0 !important;
  left: 50% !important;
  right: auto !important;
  width: 140px !important;
  height: 34px !important;
  margin-left: -70px !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: 0 !important;
  background: none !important;
  box-shadow: none !important;
  z-index: 10 !important;
}
/* the player is pulled down (or its handle tapped) to stop and close; wider than a phone it keeps its buttons */
@media (max-width: 759px) { html.sh-embed #pclose, html.sh-embed #pstop { display: none !important; } }
html.sh-embed .sheet .sh-x::before { content: ''; position: absolute; left: 50px; top: 9px; width: 40px; height: 5px; border-radius: 3px; background: rgba(255, 255, 255, 0.5); }
/* Centered Luma-style Title, Channel & Time Meta section */
html.sh-embed .sheet .dt {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin-top: 6px;
}
html.sh-embed .sheet .dt-ch {
  justify-content: center !important;
  margin-top: 2px !important;
  font-size: 13.5px !important;
  color: rgba(255, 255, 255, 0.78) !important;
}
html.sh-embed .sheet .dt-ch .logo {
  width: 24px !important;
  height: 24px !important;
  border-radius: 7px !important;
}
html.sh-embed .sheet .sh-t {
  font-size: 26px !important;
  font-weight: 700 !important;
  letter-spacing: -0.025em !important;
  line-height: 1.14 !important;
  margin: 8px 0 4px !important;
  text-align: center !important;
  color: #fff !important;
}
html.sh-embed .sheet:has(.hero .hlogo) .dt .sh-t {
  display: none !important;
}
html.sh-embed .sheet .sh-s {
  font-size: 13.5px !important;
  color: rgba(255, 255, 255, 0.62) !important;
  text-align: center !important;
  margin-top: 4px !important;
}
html.sh-embed .sheet .dt-p {
  width: min(260px, 82%) !important;
  margin: 10px auto 0 !important;
  font-size: 12px !important;
  color: rgba(255, 255, 255, 0.56) !important;
}
/* Plot right underneath Title / Time section (clean Luma overview typography) */
html.sh-embed .sheet .sh-d {
  margin: 14px 4px 0 !important;
  font-size: 14.5px !important;
  line-height: 1.52 !important;
  color: rgba(255, 255, 255, 0.78) !important;
  text-align: center !important;
  display: -webkit-box !important;
  -webkit-line-clamp: 3 !important;
  line-clamp: 3 !important;
  -webkit-box-orient: vertical !important;
  overflow: hidden !important;
}
html.sh-embed .sheet .sh-d.open {
  -webkit-line-clamp: unset !important;
  line-clamp: unset !important;
}
/* Primary crisp white Watch pill (exact Luma .ld-watch-pill) */
html.sh-embed .sheet .watch {
  height: 50px !important;
  margin-top: 20px !important;
  border-radius: 999px !important;
  background: #fff !important;
  color: #111318 !important;
  font-size: 16px !important;
  font-weight: 600 !important;
  box-shadow: 0 8px 24px rgba(4, 7, 14, 0.45) !important;
}
html.sh-embed .shs-add, html.sh-embed .shr-go {
  background: #fff !important;
  color: #111318 !important;
  box-shadow: 0 8px 24px rgba(4, 7, 14, 0.45) !important;
}
/* Circular glass action buttons row (exact Luma .ld-actions) — On TV removed (handled by Watch room selector) */
html.sh-embed .sheet .sh-sec {
  display: flex !important;
  justify-content: center !important;
  flex-wrap: nowrap !important;
  gap: 18px !important;
  margin-top: 20px !important;
}
html.sh-embed .sheet .sh-sec .tvbtn { display: none !important; }
html.sh-embed .sheet .sh-sec .act {
  flex: 0 1 78px !important;
  min-width: 0 !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  color: rgba(255, 255, 255, 0.78) !important;
  gap: 7px !important;
}
html.sh-embed .sheet .sh-sec .act svg {
  width: 48px !important;
  height: 48px !important;
  padding: 13px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.08) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12) !important;
  color: #fff !important;
}
html.sh-embed .sheet .sh-sec .sh-remind.on svg { background: rgba(143, 192, 248, 0.28) !important; box-shadow: inset 0 0 0 1px rgba(143, 192, 248, 0.5) !important; }
/* Hide bulky inline Other Feeds list; replaced by clean Feeds dropdown directly under Watch */
html.sh-embed .sheet > .alts { display: none !important; }
html.sh-embed .sh-feed-wrap {
  position: relative;
  display: flex;
  align-items: center;
  margin-top: 12px;
  width: 100%;
}
html.sh-embed .sh-feed-lbl {
  position: absolute;
  left: 16px;
  font-size: 12.5px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.50);
  pointer-events: none;
  z-index: 1;
}
html.sh-embed .sh-feed-sel {
  width: 100%;
  height: 46px;
  padding: 0 40px 0 60px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.94);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  appearance: none;
  -webkit-appearance: none;
  outline: none;
  text-overflow: ellipsis;
}
html.sh-embed .sh-feed-sel option {
  background: #171e2b;
  color: #fff;
}
html.sh-embed .sh-feed-caret {
  position: absolute;
  right: 14px;
  width: 18px;
  height: 18px;
  color: rgba(255, 255, 255, 0.68);
  pointer-events: none;
}
html.sh-embed .sheet .sh-n {
  margin-top: 20px !important;
  border-radius: 16px !important;
  background: rgba(255, 255, 255, 0.06) !important;
}
html.sh-embed .pincard,
html.sh-embed body.playing .player, html.sh-embed body.playing .psh {
  background: #10141e !important;
  background-image: none !important;
}
html.sh-embed .search {
  background: #10141e !important;
}
html.sh-embed body.guidev .tb, html.sh-embed body.guidev .tb .corner, html.sh-embed body.guidev .cc {
  background: rgba(16, 20, 30, 0.94) !important;
}
html.sh-embed body.guidev .pc {
  background: rgba(255, 255, 255, 0.07) !important;
}
html.sh-embed body.guidev .pc.live {
  background: rgba(90, 157, 240, 0.18) !important;
  box-shadow: inset 0 0 0 1px rgba(143, 192, 248, 0.28) !important;
}
html.sh-embed .toast {
  background: rgba(28, 22, 56, 0.95) !important;
}
</style>`;

const EMBED_SCRIPT = `<script id="sh-tvg-boot">
(function () {
  if (window.parent === window) return;
  var root = document.documentElement;
  root.classList.add('sh-embed');
  var sp = new URLSearchParams(location.search);
  var sb = Number(sp.get('sb'));
  function post(msg) {
    try { window.parent.postMessage(msg, location.origin); } catch (e) {}
  }
  function applyInsets() {
    root.style.setProperty('--sa-top', '0px');
    if (Number.isFinite(sb) && sb >= 0 && sb <= 120) root.style.setProperty('--gap', sb + 'px');
    root.style.height = '100%';
    if (document.body) document.body.style.height = '100%';
    var app = document.getElementById('app');
    if (app) app.style.height = '100%';
  }
  applyInsets();
  // v2.9.324: Notify Me on a program still to come. The phone app around this page keeps the reminders (js/mobile/remind.js). The guide's
  // sheet shows a program it has just read, so what it reads says which one and when.
  var rem = null, progs = {};
  try { rem = window.parent.shRemind; } catch (e) { /* not in the phone app */ }
  if (rem) {
    var read = window.fetch;
    window.fetch = function (u) {
      var p = read.apply(window, arguments);
      if (!/\\/api\\/program\\/\\d+$/.test(String((u && u.url) || u))) return p;
      return p.then(function (r) { return r.clone().json().then(function (j) { if (j && j.t) progs[j.t] = j; return r; }, function () { return r; }); });
    };
  }
  function bell(sh) {
    var row = sh.querySelector('.sh-sec'), t = sh.querySelector('.sh-t'), w = sh.querySelector('.watch');
    var p = t && progs[t.textContent.trim()], b = sh.querySelector('.sh-remind');
    var key = rem && row && w && p && sh.querySelector('.sh-s') && p.s > Date.now() ? 'tv:' + ((sh.querySelector('.alts') || w).getAttribute(sh.querySelector('.alts') ? 'data-alts' : 'data-c')) + ':' + p.s : '';
    if (!key) { if (b) b.remove(); return; }
    var on = rem.has(key), want = key + on;
    if (b && b.getAttribute('data-is') === want) return;
    if (!b) {
      b = document.createElement('button'); b.type = 'button';
      b.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        var x = b.item; if (b.disabled || !x) return;
        b.disabled = true;
        rem.toggle(x).finally(function () { b.disabled = false; });
      });
      row.insertBefore(b, row.firstChild);
    }
    var ch = sh.querySelector('.dt-ch span');
    b.item = { key: key, title: p.t, sub: ch ? ch.textContent.trim() : '', start: p.s };
    b.className = 'act sh-remind' + (on ? ' on' : '');
    b.setAttribute('data-is', want); b.setAttribute('aria-pressed', String(on));
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8.5a6 6 0 1 1 12 0c0 7 3 7 3 9.5H3c0-2.5 3-2.5 3-9.5"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg><span>' + (on ? 'Notifying' : 'Notify Me') + '</span>';
  }
  // ?ch=: opened from a reminder, on what that channel is showing
  var first = /^[a-f0-9]{10}$/.test(sp.get('ch') || '') ? sp.get('ch') : '';
  if (first) window.addEventListener('load', function () { if (window.TV && window.TV.openChannelDetail) window.TV.openChannelDetail(first); });
  document.addEventListener('DOMContentLoaded', function () {
    applyInsets();
    // 1. Luma Guide pill row beneath the header
    var psh = document.querySelector('#player .psh');
    if (psh) psh.addEventListener('click', function () { var x = document.getElementById('pclose'); if (x) x.click(); });
    var homeEl = document.getElementById('home');
    if (homeEl) {
      var mountGuidePill = function () {
        var feat = homeEl.querySelector('.feat');
        if (!feat || homeEl.querySelector('#shTvgPills')) return;
        var pills = document.createElement('div');
        pills.id = 'shTvgPills';
        pills.className = 'sh-tvg-pills';
        pills.innerHTML =
          '<button type="button" class="sh-tvg-pill" data-tvg-v="guide"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9.5h18M8.5 9.5V20M8.5 14.75H21"/></svg><span>Guide</span></button>';
        pills.addEventListener('click', function (ev) {
          if (!ev.target.closest('[data-tvg-v="guide"]')) return;
          var og = document.getElementById('openGuide');
          if (window.TV && window.TV.setView) window.TV.setView('guide');
          else if (og) og.click();
        });
        feat.insertAdjacentElement('afterend', pills);
      };
      mountGuidePill();
      if (window.MutationObserver) {
        new MutationObserver(mountGuidePill).observe(homeEl, { childList: true });
      }
    }
    // 2. Transform channel/show detail sheet (#sheet) to match Luma Movie/Show modal:
    //    - A notch that closes it
    //    - Plot (.sh-d) moved right beneath title/time (.dt)
    //    - Clean Feeds dropdown selector directly underneath Watch
    //    - Watch prompts Luma's room selector (including This Device) in the parent shell
    var sh = document.getElementById('sheet');
    if (sh) {
      // Intercept Watch clicks inside #sheet to open Luma's Room Selector (with This Device)
      sh.addEventListener('click', function (ev) {
        var wb = ev.target && ev.target.closest && ev.target.closest('.watch');
        if (!wb) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        var sel = sh.querySelector('.sh-feed-sel');
        var channelId = (sel && sel.value) || wb.getAttribute('data-c') || '';
        if (!channelId) return;
        var titleEl = sh.querySelector('.sh-t');
        var chEl = sh.querySelector('.dt-ch span');
        var title = (titleEl && titleEl.textContent && titleEl.textContent.trim()) || (chEl && chEl.textContent && chEl.textContent.trim()) || 'Live TV';
        post({ type: 'sh-tvg-watch-prompt', channelId: channelId, title: title });
      }, true);

      // Watch on TV (the detail sheet, the stopped player and the live info under the video) opens the same Luma
      // Select Room sheet as Watch, with This Device first, instead of the Live TV app's own room list.
      document.addEventListener('click', function (ev) {
        var tb = ev.target && ev.target.closest && ev.target.closest('[data-act="tv"]');
        if (!tb || !tb.closest('#sheet, #plive, #pdetail')) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        var inSheet = !!tb.closest('#sheet');
        var fsel = inSheet ? sh.querySelector('.sh-feed-sel') : null;
        var channelId = (fsel && fsel.value) || tb.getAttribute('data-c') || '';
        if (!channelId) return;
        var tEl = inSheet ? (sh.querySelector('.sh-t') || sh.querySelector('.dt-ch span')) : document.getElementById('ptitle');
        var title = (tEl && tEl.textContent && tEl.textContent.trim()) || 'Live TV';
        post({ type: 'sh-tvg-watch-prompt', channelId: channelId, title: title });
      }, true);

      // Receive "This Device" playback command from parent room selector
      window.addEventListener('message', function (ev) {
        if (ev.origin !== location.origin || !ev.data || ev.data.type !== 'sh-tvg-play-local') return;
        var cid = String(ev.data.channelId || '');
        if (!cid) return;
        var closeBtn = sh.classList.contains('on') && sh.querySelector('.sh-x');
        if (closeBtn) closeBtn.click();
        var tv = window.TV;
        // already playing that channel here (Watch on TV from under the video): keep it playing, no re-tune
        if (tv && tv.S && tv.S.playing && String(tv.S.playing.id) === cid && document.body.classList.contains('playing')) return;
        if (tv && tv.play) tv.play(cid);
      });
    }
    if (sh && window.MutationObserver) {
      var syncingSheet = false;
      var enhanceSheet = function () {
        if (syncingSheet || !sh.firstChild) return;
        syncingSheet = true;
        try {
          if (!sh.querySelector('.sh-x')) {
            var b = document.createElement('div'); // not a button: the guide lets a sheet be pulled by anything but its buttons
            b.setAttribute('role', 'button');
            b.className = 'icon sh-x';
            b.setAttribute('aria-label', 'Close');
            sh.insertBefore(b, sh.firstChild);
          }
          var dt = sh.querySelector('.dt');
          var desc = sh.querySelector('.sh-d');
          if (dt && desc && desc.previousElementSibling !== dt) {
            dt.insertAdjacentElement('afterend', desc);
          }
          bell(sh);
          var watchBtn = sh.querySelector('.watch');
          var alts = sh.querySelector('.alts');
          if (watchBtn) {
            var baseId = watchBtn.getAttribute('data-c') || (alts && alts.getAttribute('data-alts')) || '';
            var wrap = sh.querySelector('.sh-feed-wrap');
            if (!wrap) {
              wrap = document.createElement('div');
              wrap.className = 'sh-feed-wrap';
              wrap.innerHTML =
                '<span class="sh-feed-lbl">Feed</span>' +
                '<select class="sh-feed-sel" aria-label="Select feed"></select>' +
                '<svg class="sh-feed-caret" viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>';
              watchBtn.insertAdjacentElement('afterend', wrap);
              var selEl = wrap.querySelector('.sh-feed-sel');
              selEl.addEventListener('change', function () {
                var cid = selEl.value;
                if (cid) {
                  watchBtn.setAttribute('data-c', cid);
                  fetch('/tvg/api/prewarm/' + encodeURIComponent(cid), { method: 'POST', credentials: 'same-origin' }).catch(function () {});
                }
              });
            }
            var sel = wrap.querySelector('.sh-feed-sel');
            var prevVal = sel.value || baseId;
            var chName = (sh.querySelector('.dt-ch span') && sh.querySelector('.dt-ch span').textContent.trim()) || 'Primary';
            var chNum = (sh.querySelector('.dt-ch i') && sh.querySelector('.dt-ch i').textContent.trim()) || '';
            var opts = [];
            if (baseId) {
              opts.push({ id: baseId, label: chName + (chNum ? ' · Ch ' + chNum : '') });
            }
            if (alts) {
              var rows = alts.querySelectorAll('.alt[data-c]');
              for (var i = 0; i < rows.length; i += 1) {
                var r = rows[i];
                var aid = r.getAttribute('data-c') || '';
                if (!aid || opts.some(function (o) { return o.id === aid; })) continue;
                var aName = (r.querySelector('.alt-a span') && r.querySelector('.alt-a span').textContent.trim()) || chName;
                var aTag = (r.querySelector('.alt-a em') && r.querySelector('.alt-a em').textContent.trim()) || '';
                var aMeta = (r.querySelector('.alt-b') && r.querySelector('.alt-b').textContent.trim().split(' · ')[0]) || '';
                var lbl = aName + (aTag ? ' (' + aTag + ')' : '') + (aMeta ? ' · Ch ' + aMeta : '');
                opts.push({ id: aid, label: lbl });
              }
            }
            var sig = opts.map(function (o) { return o.id + ':' + o.label; }).join('|');
            if (sel.getAttribute('data-sig') !== sig) {
              sel.setAttribute('data-sig', sig);
              sel.innerHTML = '';
              for (var k = 0; k < opts.length; k += 1) {
                var opt = document.createElement('option');
                opt.value = opts[k].id;
                opt.textContent = opts[k].label;
                sel.appendChild(opt);
              }
              if (prevVal && opts.some(function (o) { return o.id === prevVal; })) sel.value = prevVal;
              else if (opts[0]) sel.value = opts[0].id;
            }
          }
        } finally {
          syncingSheet = false;
        }
      };
      new MutationObserver(enhanceSheet).observe(sh, { childList: true, subtree: true });
      if (rem) rem.watch(enhanceSheet);
    }
  });
  window.addEventListener('resize', applyInsets);
  window.addEventListener('orientationchange', function () { setTimeout(applyInsets, 260); });

  // Swipe-down-to-dismiss gesture on outer Live TV sheet (only when no inner channel sheet/player/search is open)
  var drag = null;
  function canDragFrom(target) {
    if (document.body.classList.contains('playing')) return false;
    if (document.querySelector('.sheet.on, .search.on')) return false;
    if (target && target.closest && target.closest('.top')) return true;
    var scroller = document.body.classList.contains('guidev') ? document.getElementById('vs') : document.getElementById('home');
    return !scroller || scroller.scrollTop <= 1;
  }
  function startDrag(sx, sy, target, isMouse) {
    if (!canDragFrom(target)) return;
    if (isMouse && !(target && target.closest && target.closest('.top'))) return;
    if (isMouse && target && target.closest && target.closest('button, select, input')) return;
    drag = {
      x0: sx, y0: sy, lastY: sy, pts: [[sy, performance.now()]],
      active: false, locked: false, isMouse: !!isMouse,
      fromBar: !!(target && target.closest && target.closest('.top')),
    };
  }
  function moveDrag(sx, sy, target, cancelEv) {
    if (!drag) return;
    var dx = sx - drag.x0;
    var dy = sy - drag.y0;
    if (!drag.active && !drag.locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { drag.locked = true; return; }
      if (dy < -8 && !drag.fromBar) { drag.locked = true; return; }
      if (dy > 10 && dy > Math.abs(dx) * 1.2) {
        if (!canDragFrom(target)) { drag.locked = true; return; }
        drag.active = true;
      }
    }
    if (!drag.active) return;
    var now = performance.now();
    drag.lastY = sy;
    drag.pts.push([sy, now]);
    while (drag.pts.length > 2 && now - drag.pts[0][1] > 100) drag.pts.shift();
    if (cancelEv && cancelEv.cancelable) cancelEv.preventDefault();
    post({ type: 'sh-tvg-drag', phase: 'move', dy: Math.max(0, dy) });
  }
  function endDrag(e) {
    if (e && e.type.indexOf('touch') === 0) {
      e.currentTarget.removeEventListener('touchmove', touchMove);
      e.currentTarget.removeEventListener('touchend', endDrag);
      e.currentTarget.removeEventListener('touchcancel', endDrag);
    }
    if (!drag) return;
    var d = drag;
    drag = null;
    if (d.active) {
      var a = d.pts[0], b = d.pts[d.pts.length - 1];
      var v = (e && e.type === 'touchcancel') || performance.now() - b[1] > 80 || b[1] - a[1] < 8 ? 0 : (b[0] - a[0]) / (b[1] - a[1]);
      post({ type: 'sh-tvg-drag', phase: 'end', dy: Math.max(0, d.lastY - d.y0), vy: v });
    }
  }
  document.addEventListener('touchstart', function (e) {
    if (e.touches.length !== 1) return;
    var t = e.touches[0];
    startDrag(t.screenX, t.screenY, e.target, false);
    if (!drag) return;
    // on the touched element itself: the guide redrawing it mid-swipe would take its touches away from the page
    e.target.addEventListener('touchmove', touchMove, { passive: false });
    e.target.addEventListener('touchend', endDrag);
    e.target.addEventListener('touchcancel', endDrag);
  }, { passive: true });
  document.addEventListener('touchmove', function () {}, { passive: false }); // iOS: one must be there before the touch for the others to count
  function touchMove(e) {
    if (!drag || drag.isMouse || e.touches.length !== 1) return;
    var t = e.touches[0];
    moveDrag(t.screenX, t.screenY, e.target, e);
  }
  document.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    startDrag(e.screenX, e.screenY, e.target, true);
  });
  window.addEventListener('mousemove', function (e) {
    if (!drag || !drag.isMouse) return;
    moveDrag(e.screenX, e.screenY, e.target, null);
  });
  window.addEventListener('mouseup', function () {
    if (drag && drag.isMouse) endDrag();
  });
})();
</script>`;

function rewrite(s, isM3u8 = false) {
  let out = s.replace(ROOTS, `$1${PREFIX}/`);
  if (isM3u8) out = out.replace(/^(\/(?:stream|api)\/)/gm, `${PREFIX}$1`);
  return out;
}

function createTvGuide({ base = 'http://192.168.1.62:5095', log = console, fetchImpl = fetch } = {}) {
  const root = String(base || '').replace(/\/+$/, '');

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => {
        n += c.length;
        if (n > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); }
        else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const fail = (res, status) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('');
  };

  async function handle(req, res, sub, search) {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) { fail(res, 405); return true; }
    if (!PATH_OK.test(sub) || sub.includes('..') || !QUERY_OK.test(search || '')) { fail(res, 400); return true; }
    if (sub === '/sw.js') { fail(res, 404); return true; }

    let body = null;
    if (req.method === 'POST') {
      try { body = await readBody(req); } catch (e) { fail(res, e.status || 400); return true; }
    }

    const isWatch = /^\/api\/rooms\/[^/]+\/watch$/.test(sub);
    const isMedia = STREAM_BIN.test(sub) || sub.endsWith('.m3u8');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), isWatch ? 115000 : isMedia ? 60000 : 25000);
    res.on('close', () => ac.abort());

    let up;
    try {
      up = await fetchImpl(root + sub + (search || ''), {
        method: req.method,
        signal: ac.signal,
        redirect: 'manual',
        headers: {
          Accept: String(req.headers.accept || '*/*').slice(0, 200),
          'Accept-Encoding': 'identity',
          ...(req.headers['user-agent'] ? { 'User-Agent': String(req.headers['user-agent']).slice(0, 300) } : {}),
          ...(body ? { 'Content-Type': String(req.headers['content-type'] || 'application/json').slice(0, 100) } : {}),
        },
        ...(body ? { body } : {}),
      });
    } catch {
      clearTimeout(timer);
      log.warn && log.warn('[tvguide] TV Guide unreachable');
      fail(res, 502);
      return true;
    }

    try {
      const headers = { 'X-Content-Type-Options': 'nosniff' };
      for (const k of PASS) { const v = up.headers.get(k); if (v) headers[k] = v; }
      const loc = up.headers.get('location');
      if (loc) headers.Location = loc.startsWith('/') && !loc.startsWith('//') ? PREFIX + loc : `${PREFIX}/`;
      const type = up.headers.get('content-type') || '';

      // Stream binary video segments, logos, artwork, and fonts directly without buffering
      if (STREAM_BIN.test(sub) && !TEXT.test(type)) {
        if (up.headers.get('content-encoding')) delete headers['content-length'];
        res.writeHead(up.status, headers);
        if (!up.body || req.method === 'HEAD') { clearTimeout(timer); res.end(); return true; }
        const src = Readable.fromWeb(up.body);
        src.on('error', () => { try { res.destroy(); } catch { /* gone */ } });
        src.on('end', () => clearTimeout(timer));
        res.on('close', () => { clearTimeout(timer); src.destroy(); });
        src.pipe(res);
        return true;
      }

      let buf = Buffer.from(await up.arrayBuffer());
      const isM3u8 = sub.endsWith('.m3u8') || /mpegurl/i.test(type);
      if (TEXT.test(type) || isM3u8) {
        let text = rewrite(buf.toString('utf8'), isM3u8);
        if (/^text\/html/i.test(type) && (sub === '/' || sub === '/index.html')) {
          text = text.replace('</head>', `${EMBED_CSS}\n${EMBED_SCRIPT}\n</head>`);
        }
        buf = Buffer.from(text, 'utf8');
      }
      headers['Content-Length'] = buf.length;
      res.writeHead(up.status, headers);
      res.end(req.method === 'HEAD' ? undefined : buf);
    } catch {
      fail(res, 502);
    } finally {
      clearTimeout(timer);
    }
    return true;
  }

  return { handle, prefix: PREFIX };
}

module.exports = { createTvGuide, rewrite, EMBED_CSS };
