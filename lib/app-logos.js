'use strict';
// v2.9.195: app logos chosen in Settings > App Logos. One file per app under <dataDir>/app-logos/<app key>.<png|jpg|webp>; the
// mapping is the file names and the cache-busting version is the file's modified time. Uploads are checked by their bytes
// (PNG, JPEG or WebP), never by the name or type the client gives. SVG is not accepted.

const fs = require('fs');
const path = require('path');

const KEY_RE = /^[a-z0-9_]{1,40}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PX = 2048;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

// The apps Settings lists to begin with.
const SEED_APPS = [
  ['plex', 'Plex'], ['plezy', 'Plezy'], ['youtube', 'YouTube'], ['kodi', 'Kodi'], ['tiviglass', 'TiviGlass'], ['vlc', 'VLC'],
  ['netflix', 'Netflix'], ['disney_plus', 'Disney+'], ['hulu', 'Hulu'], ['prime_video', 'Prime Video'], ['max', 'Max'],
  ['youtube_tv', 'YouTube TV'], ['spotify', 'Spotify'],
];

function pngSize(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { ext: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function webpSize(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { ext: 'webp', w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return { ext: 'webp', w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') { const bits = b.readUInt32LE(21); return { ext: 'webp', w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }; }
  return null;
}
function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i += 1; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { ext: 'jpg', w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return null;
}
function sniff(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  return pngSize(buf) || webpSize(buf) || jpegSize(buf);
}

function createAppLogos({ dataDir }) {
  const dir = path.join(dataDir, 'app-logos');
  const valid = (key) => typeof key === 'string' && KEY_RE.test(key);

  // { [app key]: { v, ext } }
  function list() {
    const out = {};
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return out; }
    for (const n of names) {
      const m = /^([a-z0-9_]{1,40})\.(png|jpg|webp)$/.exec(n);
      if (!m) continue;
      try { out[m[1]] = { v: Math.round(fs.statSync(path.join(dir, n)).mtimeMs).toString(36), ext: m[2] }; } catch { /* gone */ }
    }
    return out;
  }

  function fileOf(key) {
    if (!valid(key)) return null;
    for (const ext of ['png', 'webp', 'jpg']) {
      const f = path.join(dir, `${key}.${ext}`);
      if (fs.existsSync(f)) return { file: f, ext, type: TYPES[ext] };
    }
    return null;
  }

  function save(key, buf) {
    if (!valid(key)) return { ok: false, status: 400, error: 'Invalid app' };
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'No image' };
    if (buf.length > MAX_BYTES) return { ok: false, status: 413, error: 'Image too large' };
    const info = sniff(buf);
    if (!info || !info.w || !info.h) return { ok: false, status: 415, error: 'Use a PNG, JPEG or WebP image' };
    if (info.w > MAX_PX || info.h > MAX_PX) return { ok: false, status: 413, error: 'Image too large' };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${key}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf, { mode: 0o644 });
    fs.renameSync(tmp, path.join(dir, `${key}.${info.ext}`));
    for (const ext of ['png', 'webp', 'jpg']) if (ext !== info.ext) { try { fs.unlinkSync(path.join(dir, `${key}.${ext}`)); } catch { /* none */ } }
    const f = path.join(dir, `${key}.${info.ext}`);
    const t = new Date(Math.max(Date.now(), Math.round(fs.statSync(f).mtimeMs)));
    fs.utimesSync(f, t, t);
    return { ok: true, v: list()[key].v, ext: info.ext };
  }

  function reset(key) {
    if (!valid(key)) return { ok: false, status: 400, error: 'Invalid app' };
    for (const ext of ['png', 'webp', 'jpg']) { try { fs.unlinkSync(path.join(dir, `${key}.${ext}`)); } catch { /* already default */ } }
    return { ok: true };
  }

  return { list, fileOf, save, reset, valid, dir };
}

module.exports = { createAppLogos, sniff, SEED_APPS, MAX_BYTES, KEY_RE };
