'use strict';
// Live TV: a narrow proxy to the Live TV app (tv-guide, LIVE_TV_URL). The popup calls /api/tv/<route>; only the routes below
// are passed on. The Live TV app treats LAN requests as its owner, so this server's own PIN gate is what protects them; no
// cookies or forwarded headers are sent upstream. Streams, logos and artwork are piped through so the PWA stays same-origin.
const { Readable } = require('stream');

const ID = '[a-f0-9]{10}';
const JSON_GET = [
  /^\/groups$/, /^\/now$/, /^\/guide$/, /^\/search$/, /^\/home$/, /^\/rooms$/,
  new RegExp(`^/program/\\d{1,9}$`), new RegExp(`^/alts/${ID}$`), new RegExp(`^/play/${ID}$`),
];
const JSON_POST = [new RegExp(`^/prewarm/${ID}$`), new RegExp(`^/keep/${ID}$`)];
const WATCH = /^\/rooms\/([\w-]{1,40})\/watch$/;
const MEDIA = [
  new RegExp(`^/stream/${ID}/(index\\.m3u8|seg_\\d{1,7}\\.ts)$`),
  new RegExp(`^/logo/${ID}(\\.webp)?$`),
  /^\/art\/i\/[a-f0-9]{16}-(thumb|hero|logo)\.(webp|svg)$/,
  /^\/art\/\d{1,9}\/(thumb|hero|logo)$/,
];
const QUERY_OK = /^(\?[\w\-.~%+=&,:*]{0,600})?$/;
const PASS = ['content-type', 'content-length', 'cache-control', 'retry-after'];

function createLiveTv({ base = 'http://192.168.1.62:5095', log = console, fetchImpl = fetch } = {}) {
  const root = String(base || '').replace(/\/+$/, '');

  async function forward(req, res, upPath, search, { method = 'GET', body = null, timeout = 15000, media = false } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    res.on('close', () => ac.abort());
    let up;
    try {
      up = await fetchImpl(root + upPath + (search || ''), {
        method, signal: ac.signal, redirect: 'manual',
        headers: { Accept: media ? '*/*' : 'application/json', 'Accept-Encoding': 'identity', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body } : {}),
      });
    } catch (e) {
      clearTimeout(timer);
      if (res.headersSent || res.destroyed) return;
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'Live TV is not reachable' }));
      return;
    }
    const h = { 'X-Content-Type-Options': 'nosniff' };
    for (const k of PASS) { const v = up.headers.get(k); if (v) h[k] = v; }
    if (up.headers.get('content-encoding')) delete h['content-length'];
    if (!h['cache-control']) h['cache-control'] = 'no-store';
    if (media) h['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
    if (up.status >= 300 && up.status < 400) { clearTimeout(timer); res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end(); return; }
    res.writeHead(up.status, h);
    if (!up.body || method === 'HEAD') { clearTimeout(timer); res.end(); return; }
    const src = Readable.fromWeb(up.body);
    src.on('error', () => { try { res.destroy(); } catch { /* gone */ } });
    src.on('end', () => clearTimeout(timer));
    res.on('close', () => { clearTimeout(timer); src.destroy(); });
    src.pipe(res);
  }

  function readBody(req, limit = 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('large'), { status: 413 })); req.destroy(); return; } chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString()));
      req.on('error', reject);
    });
  }

  // v2.9.9: the popup's opening reads (groups, home, now, rooms) are kept a short while and tried twice, and a recent
  // answer is served when the Live TV app does not answer, so the popup opens at once and never just fails.
  const TTL = { '/groups': 5 * 60e3, '/rooms': 5 * 60e3, '/home': 20e3, '/now': 20e3 };
  const jcache = new Map(); const jflight = new Map();
  async function fetchJson(upPath, search) {
    for (let i = 0; i < 2; i += 1) {
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 12000);
      try {
        const r = await fetchImpl(root + upPath + (search || ''), { signal: ac.signal, redirect: 'manual', headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' } });
        const body = Buffer.from(await r.arrayBuffer());
        clearTimeout(timer);
        if (r.status === 200) return { status: 200, body, ctype: r.headers.get('content-type') || 'application/json; charset=utf-8' };
        if (r.status < 500) return { status: r.status, body, ctype: r.headers.get('content-type') || 'application/json; charset=utf-8' };
      } catch { clearTimeout(timer); }
      if (i === 0) await new Promise((ok) => setTimeout(ok, 300));
    }
    return null;
  }
  async function cachedJson(res, rest, search) {
    const key = rest + (search || ''); const ttl = TTL[rest]; const c = jcache.get(key);
    const out = (v, age) => { res.writeHead(v.status, { 'Content-Type': v.ctype, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(age != null ? { 'X-Age': String(Math.round(age / 1000)) } : {}) }); res.end(v.body); };
    if (c && Date.now() - c.at < ttl) { out(c.v, Date.now() - c.at); return; }
    if (!jflight.has(key)) {
      jflight.set(key, fetchJson('/api' + rest, search).then((v) => {
        if (v && v.status === 200 && !v.body.includes('"pending":true')) { jcache.delete(key); jcache.set(key, { at: Date.now(), v }); if (jcache.size > 200) jcache.delete(jcache.keys().next().value); }
        return v;
      }).finally(() => jflight.delete(key)));
    }
    const v = await jflight.get(key);
    if (res.destroyed) return;
    if (v) { out(v); return; }
    if (c && Date.now() - c.at < 30 * 60e3) { out(c.v, Date.now() - c.at); return; }
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: 'Live TV is not reachable' }));
  }

  const deny = (res, code) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ ok: false })); };

  // rest = the path after /api/tv. -> true when handled.
  async function handle(req, res, rest, search) {
    if (!QUERY_OK.test(search || '')) { deny(res, 400); return true; }
    const m = req.method;
    if ((m === 'GET' || m === 'HEAD') && MEDIA.some((r) => r.test(rest))) {
      await forward(req, res, rest, rest.startsWith('/stream/') ? search : '', { method: m, media: true, timeout: rest.endsWith('.m3u8') ? 60000 : 30000 });
      return true;
    }
    if (m === 'GET' && TTL[rest]) { await cachedJson(res, rest, search); return true; }
    if (m === 'GET' && JSON_GET.some((r) => r.test(rest))) { await forward(req, res, '/api' + rest, search); return true; }
    if (m === 'POST' && JSON_POST.some((r) => r.test(rest))) { await forward(req, res, '/api' + rest, search, { method: 'POST' }); return true; }
    const w = m === 'POST' && rest.match(WATCH);
    if (w) {
      let raw;
      try { raw = await readBody(req); } catch (e) { deny(res, e.status || 400); return true; }
      let j; try { j = JSON.parse(raw || '{}'); } catch { deny(res, 400); return true; }
      if (!j || typeof j.channelId !== 'string' || !new RegExp(`^${ID}$`).test(j.channelId)) { deny(res, 400); return true; }
      log.log && log.log(`[livetv] watch on TV -> ${w[1]} ${j.channelId}`);
      await forward(req, res, '/api' + rest, '', { method: 'POST', body: JSON.stringify({ channelId: j.channelId }), timeout: 115000 });
      return true;
    }
    return false;
  }

  return { handle, base: root };
}

module.exports = { createLiveTv };
