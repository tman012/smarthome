'use strict';
// v2.9.196: the app-wide background picture chosen in Settings > App Background. One file, <dataDir>/app-background/background.<jpg|png|webp>;
// the cache-busting version is the file's modified time. Uploads are checked by their bytes (PNG, JPEG or WebP), never by the name or type
// the client gives, and are at most 2560 px on the long side (the browser shrinks a bigger picture before it sends it). No file means the
// default blue gradient.

const fs = require('fs');
const path = require('path');
const { sniff } = require('./app-logos');

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PX = 2560;
const EXTS = ['jpg', 'png', 'webp'];
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function createAppBackground({ dataDir }) {
  const dir = path.join(dataDir, 'app-background');
  const fileFor = (ext) => path.join(dir, `background.${ext}`);

  // { custom, ext, v } with v the cache-busting version; { custom: false } with no upload.
  function info() {
    for (const ext of EXTS) {
      try { return { custom: true, ext, v: Math.round(fs.statSync(fileFor(ext)).mtimeMs).toString(36) }; } catch { /* next */ }
    }
    return { custom: false };
  }

  function fileOf(ext) {
    if (!EXTS.includes(ext)) return null;
    const f = fileFor(ext);
    return fs.existsSync(f) ? { file: f, ext, type: TYPES[ext] } : null;
  }

  function save(buf) {
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'No image' };
    if (buf.length > MAX_BYTES) return { ok: false, status: 413, error: 'Image too large' };
    const s = sniff(buf);
    if (!s || !s.w || !s.h) return { ok: false, status: 415, error: 'Use a JPEG, PNG or WebP image' };
    if (s.w > MAX_PX || s.h > MAX_PX) return { ok: false, status: 413, error: 'Image too large' };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.background.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf, { mode: 0o644 });
    fs.renameSync(tmp, fileFor(s.ext));
    for (const ext of EXTS) if (ext !== s.ext) { try { fs.unlinkSync(fileFor(ext)); } catch { /* none */ } }
    const f = fileFor(s.ext);
    const t = new Date(Math.max(Date.now(), Math.round(fs.statSync(f).mtimeMs)));
    fs.utimesSync(f, t, t);
    return { ok: true, ...info() };
  }

  function reset() {
    for (const ext of EXTS) { try { fs.unlinkSync(fileFor(ext)); } catch { /* already default */ } }
    return { ok: true, custom: false };
  }

  return { info, fileOf, save, reset, dir };
}

module.exports = { createAppBackground, MAX_BYTES, MAX_PX };
