'use strict';
// v2.9.246: gzip for the tablet. JSON over 1.5 KB (the state snapshot is ~400 KB, ~50 KB gzipped) and the app's own text files (JS, CSS,
// HTML, SVG, JSON, web manifest) go gzipped when the browser accepts it. Static files are compressed once per version (size + mtime) and
// kept in memory.
const zlib = require('zlib');

const wantsGzip = (req) => !!(req && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || '')));
const TEXT = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt']);

// writes a JSON (or other text) body, gzipped when it is worth it and accepted
function sendText(res, code, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  if (buf.length > 1500 && wantsGzip(res.req)) {
    const gz = zlib.gzipSync(buf, { level: 5 });
    res.writeHead(code, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': gz.length });
    res.end(gz);
    return;
  }
  res.writeHead(code, { ...headers, 'Content-Length': buf.length });
  res.end(buf);
}

const gzCache = new Map(); // file -> { key, gz }
let gzBytes = 0;
// the gzipped copy of a static text file, or null (not text, too small, or too big to keep)
function staticGzip(file, ext, st, read) {
  if (!TEXT.has(ext) || st.size < 1024 || st.size > 4 * 1024 * 1024) return null;
  const key = `${st.size}-${st.mtimeMs}`;
  const hit = gzCache.get(file);
  if (hit && hit.key === key) return hit.gz;
  const gz = zlib.gzipSync(read(), { level: 9 });
  if (hit) gzBytes -= hit.gz.length;
  gzCache.set(file, { key, gz }); gzBytes += gz.length;
  // keep it bounded (the whole app gzipped is well under this)
  while (gzBytes > 24 * 1024 * 1024 && gzCache.size) { const [k, v] = gzCache.entries().next().value; gzCache.delete(k); gzBytes -= v.gz.length; }
  return gz;
}

module.exports = { sendText, staticGzip, wantsGzip };
