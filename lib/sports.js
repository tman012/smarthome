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
        if (/^text\/html/i.test(type) && (sub === '/' || sub === '/index.html')) text = text.replace('</head>', `${EMBED_CSS}\n</head>`);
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

module.exports = { createSports, rewrite, EMBED_CSS };
