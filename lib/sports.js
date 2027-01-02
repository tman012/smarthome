'use strict';
// Sports: Game Day (sports-hub, SPORTS_URL) served same-origin under /gd/ so Video Home can show it full screen.
// Game Day treats LAN requests as its owner (its PIN gate only applies to tunnel traffic), so this server's own PIN gate
// is what protects it here: no cookies, Cloudflare or forwarded headers go upstream and no cookies come back.
// Game Day uses root paths ('/api/...', '/styles.css'), so text responses are rewritten onto /gd/. Its service worker
// is not served here (SmartHome's own worker owns the origin).
const PREFIX = '/gd';
const TEXT = /^(text\/html|text\/css|text\/javascript|application\/javascript|application\/json|application\/manifest\+json)/i;
const ROOTS = /(["'`(])\/(?=(?:api|watch|fonts|icons|pin|settings)(?=[/?"'`)#]|$)|(?:styles\.css|app\.js|watch\.js|hls\.min\.js|manifest\.webmanifest|favicon\.ico|index\.html)(?=[?"'`)#]))/g;
const PATH_OK = /^\/[\w\-./%]{0,200}$/;
const QUERY_OK = /^(\?[\w\-.~%+=&,:*]{0,600})?$/;
const PASS = ['content-type', 'cache-control', 'retry-after'];
const MAX_BODY = 64 * 1024;

// Shown inside the frame only: the Game Day bar moves down and right so it shares the row with SmartHome's Back.
const EMBED_CSS = `<style id="sh-embed">
:root { --safe-t: 42px; --safe-l: 0px; --safe-r: 0px; }
html, body { overscroll-behavior: none; }
.top .bar { max-width: none; padding-left: 292px; padding-right: 16px; }
.top .tabs { max-width: none; }
</style>`;

// v2.9.279: the phone app opens the whole of Game Day in a sheet with /gd/?sh=phone&sb=<bottom inset>. Only that address gets the
// styles and script below; without it the page is what it always was.
const PHONE_CSS = `<style id="sh-phone">
html.sh-phone {
  --safe-t: 0px !important; --safe-l: 0px !important; --safe-r: 0px !important;
  --safe-b: var(--sh-sb, 0px) !important; --sa-gap: var(--sh-sb, 0px) !important;
  --full-h: 100% !important; --app-h: 100% !important;
  --md-surface: #10141e !important; --md-surface-dim: #10141e !important; --md-surface-bright: #263346 !important;
  --md-surface-container-lowest: #0c1019 !important; --md-surface-container-low: #131925 !important;
  --md-surface-container: #171e2b !important; --md-surface-container-high: #1b2433 !important;
  --md-surface-container-highest: #263346 !important; --md-outline-variant: rgba(255, 255, 255, .11) !important;
  --md-outline: rgba(255, 255, 255, .34) !important; --md-secondary-container: rgba(143, 192, 248, .26) !important;
  --md-on-secondary-container: #ffffff !important; --md-primary: #8fc0f8 !important; --md-on-primary: #0c1019 !important;
  --glass-card: rgba(27, 36, 51, .55) !important; --glass-card-press: rgba(38, 51, 70, .7) !important;
}
html.sh-phone, html.sh-phone body { height: 100% !important; min-height: 0 !important; background: #10141e !important; overscroll-behavior: none; }
html.sh-phone .app { height: 100% !important; background: #10141e !important; }
html.sh-phone body::before, html.sh-phone .app::before { display: none !important; }
html.sh-phone .top { background: #10141e !important; }
html.sh-phone .top .bar { flex-wrap: wrap; justify-content: space-between; row-gap: 6px; padding: 0 12px 10px !important; }
html.sh-phone .top .bar #searchBtn { order: 1; }
html.sh-phone .top .bar .sh-title { order: 2; flex: 1 1 0; text-align: center; font-size: 19px; font-weight: 700; color: #fff; }
html.sh-phone .top .bar #gear { order: 3; }
html.sh-phone .top .bar .bar-sp { display: none; }
html.sh-phone .top .bar .lswitch { order: 4; flex: 1 0 100%; display: flex; gap: 6px; justify-content: center; }
html.sh-phone .lswitch .ls-track { display: none; }
html.sh-phone .lswitch .ls-lab { height: 34px; padding: 0 16px; border-radius: 17px; background: rgba(255, 255, 255, .07); color: rgba(255, 255, 255, .62); font-size: 14px; }
html.sh-phone .lswitch .ls-lab.on { background: rgba(143, 192, 248, .28); color: #fff; }
html.sh-phone .sheet { top: calc(6px + var(--lvl, 0) * 10px) !important; background: #141a27 !important; }
html.sh-phone .w-sheet { top: 6px !important; background: #141a27 !important; }
html.sh-phone .wa-sheet, html.sh-phone .mt-card { background: #1b2433 !important; }
html.sh-phone .sheet-head, html.sh-phone .w-grab { cursor: pointer; }
html.sh-phone .sheet-x, html.sh-phone .w-x { display: none !important; }
html.sh-phone .sh-remind { display: flex; align-items: center; gap: 8px; height: 40px; margin: 14px auto 4px; padding: 0 20px; border: 1px solid rgba(255, 255, 255, .1); border-radius: 20px; background: rgba(255, 255, 255, .08); color: #fff; font: inherit; font-size: 14px; font-weight: 600; }
html.sh-phone .sh-remind svg { width: 18px; height: 18px; }
html.sh-phone .sh-remind.on { background: rgba(143, 192, 248, .28); border-color: rgba(143, 192, 248, .5); }
/* opened on one game (#game=nfl:401...): only that game, and a spinner until it is there */
html.sh-direct .app { visibility: hidden !important; }
html.sh-direct:not(:has(.sheet-layer)) body::after { content: ''; position: fixed; top: 40%; left: calc(50% - 14px); width: 28px; height: 28px; border-radius: 50%; border: 3px solid rgba(255, 255, 255, .16); border-top-color: #8fc0f8; animation: sh-turn .8s linear infinite; }
@keyframes sh-turn { to { transform: rotate(1turn); } }
</style>`;
const PHONE_SCRIPT = `<script id="sh-phone-boot">
(function () {
  var root = document.documentElement;
  root.classList.add('sh-phone');
  var sb = Number(new URLSearchParams(location.search).get('sb'));
  root.style.setProperty('--sh-sb', (sb >= 0 && sb <= 120 ? sb : 0) + 'px');
  function post(msg) { if (window.parent !== window) window.parent.postMessage(msg, location.origin); }
  // How many Back steps this page has added: the phone app takes them back when the whole sheet is closed over an open one.
  window.shDepth = 0;
  var push = history.pushState;
  history.pushState = function () { window.shDepth++; return push.apply(history, arguments); };
  // Opened on one game, from Home: closing that game goes back to Home, not to Game Day's list. A game it can't find leaves the list.
  var direct = /^#game=(nfl|cfb|mbb):\\d{1,12}$/.test(location.hash);
  if (direct) {
    root.classList.add('sh-direct');
    setTimeout(function () { if (!window.shDepth) { direct = false; root.classList.remove('sh-direct'); } }, 12000);
  }
  window.addEventListener('popstate', function () {
    window.shDepth = Math.max(0, window.shDepth - 1);
    if (direct && !window.shDepth) { direct = false; post({ type: 'sh-gd-close' }); }
  }, true);
  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.getElementById('barMain');
    if (bar) { var t = document.createElement('div'); t.className = 'sh-title'; t.textContent = 'Sports'; bar.appendChild(t); }
    // Game Day's switch has two leagues; its server and page know basketball too, so the phone app offers all three.
    var sw = document.getElementById('leagueSwitch');
    if (sw && !sw.querySelector('[data-league="mbb"]')) { var m = document.createElement('button'); m.type = 'button'; m.className = 'ls-lab'; m.dataset.league = 'mbb'; m.textContent = 'Basketball'; sw.appendChild(m); }
  });
  // v2.9.324: Notify Me on a game still to come. The phone app around this page keeps the reminders (js/mobile/remind.js).
  var rem = null;
  try { rem = window.parent !== window && window.parent.shRemind; } catch (e) { /* not in the phone app */ }
  function gameOf(body) { // the game a sheet shows, from its own sections' names ("nfl:401...:venue")
    var el = body.querySelector('[data-sec]'), m = el && /^(nfl|cfb|mbb):\\d{1,12}(?=:)/.exec(el.getAttribute('data-sec'));
    return m ? 'game:' + m[0] : '';
  }
  var weeks = {}; // each game's season type and week, from what this page asks for: a game weeks away is only found with them
  if (rem) {
    var read = window.fetch;
    window.fetch = function (u) {
      var m = /\\/api\\/(?:channels|gamefull)\\/(\\w+)\\/(\\d+)\\?st=(\\d+)&wk=(\\d+)/.exec(String((u && u.url) || u));
      if (m) weeks['game:' + m[1] + ':' + m[2]] = [m[3], m[4]];
      return read.apply(window, arguments);
    };
  }
  function bells() {
    document.querySelectorAll('.d-hero').forEach(function (hero) {
      var body = hero.parentNode, b = body.querySelector('.sh-remind'), key = hero.querySelector('.mid .time') ? gameOf(body) : '';
      if (!key) { if (b) b.remove(); return; }
      var on = rem.has(key), want = key + on;
      if (b && b.getAttribute('data-is') === want) return;
      if (!b) { b = document.createElement('button'); b.type = 'button'; hero.insertAdjacentElement('afterend', b); }
      b.className = 'sh-remind' + (on ? ' on' : '');
      b.setAttribute('data-is', want); b.setAttribute('data-key', key); b.setAttribute('aria-pressed', String(on));
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8.5a6 6 0 1 1 12 0c0 7 3 7 3 9.5H3c0-2.5 3-2.5 3-9.5"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg><span>' + (on ? 'Reminder Set' : 'Notify Me') + '</span>';
    });
  }
  if (rem) {
    document.addEventListener('DOMContentLoaded', function () {
      new MutationObserver(bells).observe(document.body, { childList: true, subtree: true });
      rem.watch(bells);
    });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.sh-remind');
      if (!b) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (b.disabled) return;
      b.disabled = true;
      var k = b.getAttribute('data-key'), w = weeks[k] || [];
      rem.toggle({ key: k, st: w[0], wk: w[1] }).finally(function () { b.disabled = false; });
    }, true);
  }
  // A tap on a sheet's notch closes that sheet, as everywhere else in the phone app.
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('.sheet-head, .w-grab');
    if (!el || e.target.closest('button, input, label, a')) return;
    var layer = el.closest('.sheet-layer, .w-layer, .wa-layer');
    var dim = layer && layer.querySelector('.sheet-dim, .w-dim, .wa-dim');
    if (dim) dim.click();
  });
  // Pulling the page down closes the phone app's sheet, but only from the top and with none of Game Day's own sheets open.
  var drag = null;
  function free(target) {
    if (document.querySelector('.sheet-layer:not(.closing), .w-layer.on, .wa-layer, .mt-layer')) return false;
    if (target.closest && target.closest('.top')) return true;
    var sc = document.getElementById('scroll');
    return !sc || sc.scrollTop <= 1;
  }
  document.addEventListener('touchstart', function (e) {
    var t = e.touches[0];
    drag = e.touches.length === 1 && free(e.target) ? { x0: t.screenX, y0: t.screenY, y: t.screenY, pts: [[t.screenY, e.timeStamp]], on: false } : null;
    // on the touched element itself: a score that redraws it mid-swipe would take its touches away from the page
    if (drag) { e.target.addEventListener('touchmove', move, { passive: false }); e.target.addEventListener('touchend', end); e.target.addEventListener('touchcancel', end); }
  }, { passive: true });
  document.addEventListener('touchmove', function () {}, { passive: false }); // iOS: one must be there before the touch for the others to count
  function move(e) {
    if (!drag || e.touches.length !== 1) return;
    var t = e.touches[0], dx = t.screenX - drag.x0, dy = t.screenY - drag.y0;
    if (!drag.on) {
      if ((Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) || dy < -8) { drag = null; return; }
      if (!(dy > 10 && dy > Math.abs(dx) * 1.2)) return;
      drag.on = true;
    }
    drag.y = t.screenY; drag.pts.push([t.screenY, e.timeStamp]);
    while (drag.pts.length > 2 && e.timeStamp - drag.pts[0][1] > 100) drag.pts.shift();
    if (e.cancelable) e.preventDefault();
    post({ type: 'sh-gd-drag', phase: 'move', dy: Math.max(0, dy) });
  }
  function end(e) {
    var d = drag; drag = null;
    e.currentTarget.removeEventListener('touchmove', move); e.currentTarget.removeEventListener('touchend', end); e.currentTarget.removeEventListener('touchcancel', end);
    if (!d || !d.on) return;
    var a = d.pts[0], b = d.pts[d.pts.length - 1];
    var v = e.type !== 'touchend' || e.timeStamp - b[1] > 80 || b[1] - a[1] < 8 ? 0 : (b[0] - a[0]) / (b[1] - a[1]);
    post({ type: 'sh-gd-drag', phase: 'end', dy: Math.max(0, d.y - d.y0), vy: v });
  }
})();
</script>`;

const rewrite = (s) => s.replace(ROOTS, `$1${PREFIX}/`);

function createSports({ base = 'http://192.168.1.62:5090', log = console, fetchImpl = fetch } = {}) {
  const root = String(base || '').replace(/\/+$/, '');

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const fail = (res, status) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('');
  };

  // sub: the path after /gd (starts with /). Returns true when handled.
  async function handle(req, res, sub, search) {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) { fail(res, 405); return true; }
    if (!PATH_OK.test(sub) || sub.includes('..') || !QUERY_OK.test(search || '')) { fail(res, 400); return true; }
    if (sub === '/sw.js') { fail(res, 404); return true; }
    let body = null;
    if (req.method === 'POST') {
      try { body = await readBody(req); } catch (e) { fail(res, e.status || 400); return true; }
    }
    const media = /^\/watch\//.test(sub) || sub === '/hls.min.js';
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), media || sub === '/api/watch' ? 50000 : 25000);
    res.on('close', () => ac.abort());
    let up;
    try {
      up = await fetchImpl(root + sub + (search || ''), {
        method: req.method, signal: ac.signal, redirect: 'manual',
        headers: {
          Accept: String(req.headers.accept || '*/*').slice(0, 200), 'Accept-Encoding': 'identity',
          ...(req.headers['user-agent'] ? { 'User-Agent': String(req.headers['user-agent']).slice(0, 300) } : {}),
          ...(body ? { 'Content-Type': String(req.headers['content-type'] || 'application/json').slice(0, 100) } : {}),
        },
        ...(body ? { body } : {}),
      });
    } catch {
      clearTimeout(timer);
      log.warn('[sports] Game Day unreachable');
      fail(res, 502);
      return true;
    }
    try {
      const headers = {};
      for (const k of PASS) { const v = up.headers.get(k); if (v) headers[k] = v; }
      const loc = up.headers.get('location');
      if (loc) headers.Location = loc.startsWith('/') && !loc.startsWith('//') ? PREFIX + loc : `${PREFIX}/`;
      const type = up.headers.get('content-type') || '';
      let buf = Buffer.from(await up.arrayBuffer());
      if (TEXT.test(type)) {
        let text = rewrite(buf.toString('utf8'));
        if (/^text\/html/i.test(type) && (sub === '/' || sub === '/index.html')) {
          const phone = new URLSearchParams(search || '').get('sh') === 'phone';
          text = text.replace('</head>', () => (phone ? `${PHONE_CSS}\n${PHONE_SCRIPT}\n</head>` : `${EMBED_CSS}\n</head>`));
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

module.exports = { createSports, rewrite, EMBED_CSS, PHONE_CSS };
