'use strict';
// v2.9.216: the Weather screen's own pictures chosen in Settings > Weather Backgrounds. One slot per sky the Weather screen tells apart
// (seven conditions, each by day and by night; see public/js/sky.js). A file lives at <dataDir>/weather-backgrounds/<slot>.<jpg|png|webp>;
// the cache-busting version is the file's modified time. Uploads are checked by their bytes (PNG, JPEG or WebP), never by the name or type
// the client gives, and are at most 2560 px on the long side. A slot with no file keeps the built-in sky.

const fs = require('fs');
const path = require('path');
const { sniff } = require('./app-logos');

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PX = 2560;
const EXTS = ['jpg', 'png', 'webp'];
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const KINDS = ['clear', 'partly', 'cloudy', 'rain', 'snow', 'storm', 'fog'];
const SLOTS = KINDS.flatMap((k) => [`${k}-day`, `${k}-night`]);

function createWeatherBackgrounds({ dataDir }) {
  const dir = path.join(dataDir, 'weather-backgrounds');
  const fileFor = (slot, ext) => path.join(dir, `${slot}.${ext}`);

  function infoOf(slot) {
    if (!SLOTS.includes(slot)) return { custom: false };
    for (const ext of EXTS) {
      try { return { custom: true, ext, v: Math.round(fs.statSync(fileFor(slot, ext)).mtimeMs).toString(36) }; } catch { /* next */ }
    }
    return { custom: false };
  }

  // { slot: { ext, v } } for every slot with an upload.
  function all() {
    const out = {};
    for (const s of SLOTS) { const i = infoOf(s); if (i.custom) out[s] = { ext: i.ext, v: i.v }; }
    return out;
  }

  function fileOf(slot, ext) {
    if (!SLOTS.includes(slot) || !EXTS.includes(ext)) return null;
    const f = fileFor(slot, ext);
    return fs.existsSync(f) ? { file: f, ext, type: TYPES[ext] } : null;
  }

  function save(slot, buf) {
    if (!SLOTS.includes(slot)) return { ok: false, status: 404, error: 'Unknown slot' };
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'No image' };
    if (buf.length > MAX_BYTES) return { ok: false, status: 413, error: 'Image too large' };
    const s = sniff(buf);
    if (!s || !s.w || !s.h) return { ok: false, status: 415, error: 'Use a JPEG, PNG or WebP image' };
    if (s.w > MAX_PX || s.h > MAX_PX) return { ok: false, status: 413, error: 'Image too large' };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${slot}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf, { mode: 0o644 });
    fs.renameSync(tmp, fileFor(slot, s.ext));
    for (const ext of EXTS) if (ext !== s.ext) { try { fs.unlinkSync(fileFor(slot, ext)); } catch { /* none */ } }
    const f = fileFor(slot, s.ext);
    const t = new Date(Math.max(Date.now(), Math.round(fs.statSync(f).mtimeMs)));
    fs.utimesSync(f, t, t);
    return { ok: true, ...infoOf(slot) };
  }

  function reset(slot) {
    if (!SLOTS.includes(slot)) return { ok: false, status: 404, error: 'Unknown slot' };
    for (const ext of EXTS) { try { fs.unlinkSync(fileFor(slot, ext)); } catch { /* already built in */ } }
    return { ok: true, custom: false };
  }

  return { infoOf, all, fileOf, save, reset, dir };
}

module.exports = { createWeatherBackgrounds, SLOTS, KINDS, MAX_BYTES, MAX_PX };
