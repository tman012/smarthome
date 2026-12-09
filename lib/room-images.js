'use strict';
// v2.9.192: room photos chosen in Settings. One JPEG per room under <dataDir>/room-images/<room key>.jpg; no other record is kept, so the
// mapping is the file names and the version used for cache-busting is the file's modified time. The Settings page shrinks a picked
// image to a tablet-sized JPEG before it is sent; this module still checks every upload (a real JPEG, size, pixel size) and never
// trusts the name or the type the client gives.

const fs = require('fs');
const path = require('path');

const KEY_RE = /^[a-z0-9_]{1,60}$/;
const MAX_BYTES = 3 * 1024 * 1024;
const MIN_PX = 200;
const MAX_PX = 4096;

// Width and height from the first start-of-frame marker of a JPEG, or null when the bytes are not a JPEG.
function jpegSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const m = buf[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = buf.readUInt16BE(i + 5);
      const w = buf.readUInt16BE(i + 7);
      return w && h ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

function createRoomImages({ dataDir }) {
  const dir = path.join(dataDir, 'room-images');
  const file = (key) => path.join(dir, `${key}.jpg`);
  const valid = (key) => typeof key === 'string' && KEY_RE.test(key);

  // { [room key]: { v } } for every room with a custom photo; v changes whenever the photo does.
  function list() {
    const out = {};
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return out; }
    for (const n of names) {
      const m = /^([a-z0-9_]{1,60})\.jpg$/.exec(n);
      if (!m) continue;
      try { out[m[1]] = { v: Math.round(fs.statSync(path.join(dir, n)).mtimeMs).toString(36) }; } catch { /* gone */ }
    }
    return out;
  }

  function path_(key) {
    if (!valid(key)) return null;
    const f = file(key);
    return fs.existsSync(f) ? f : null;
  }

  // -> { ok: true, v } or { ok: false, status, error }
  function save(key, buf) {
    if (!valid(key)) return { ok: false, status: 400, error: 'Invalid room' };
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'No image' };
    if (buf.length > MAX_BYTES) return { ok: false, status: 413, error: 'Image too large' };
    const dim = jpegSize(buf);
    if (!dim) return { ok: false, status: 415, error: 'Not a JPEG image' };
    if (dim.w < MIN_PX || dim.h < MIN_PX) return { ok: false, status: 400, error: 'Image too small' };
    if (dim.w > MAX_PX || dim.h > MAX_PX) return { ok: false, status: 413, error: 'Image too large' };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${key}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf, { mode: 0o644 });
    fs.renameSync(tmp, file(key));
    // A re-upload inside one millisecond tick must still change the version.
    const t = new Date(Math.max(Date.now(), Math.round(fs.statSync(file(key)).mtimeMs)));
    fs.utimesSync(file(key), t, t);
    return { ok: true, v: list()[key].v, w: dim.w, h: dim.h };
  }

  function reset(key) {
    if (!valid(key)) return { ok: false, status: 400, error: 'Invalid room' };
    try { fs.unlinkSync(file(key)); } catch { /* already the default */ }
    return { ok: true };
  }

  return { list, path: path_, save, reset, valid, dir };
}

module.exports = { createRoomImages, jpegSize, MAX_BYTES, MIN_PX, MAX_PX };
