'use strict';
// v2.9.245: room assets: a picture laid over a room's photo (a Christmas tree in the Family Room), with an "on" and an "off" version, tied to a
// Home Assistant entity (Settings > Room Photos). The pictures live under <dataDir>/room-assets/<asset id>-<on|off>.<png|webp>; where each
// asset sits and what it is tied to are saved with the room (rooms.config[room].assets). Uploads are checked by their bytes (PNG or WebP, so
// a see-through background survives), never by the name or type the client gives.

const fs = require('fs');
const path = require('path');

const ID_RE = /^[a-z0-9]{6,24}$/;
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_PX = 4096;
const TYPES = { png: 'image/png', webp: 'image/webp' };

function pngSize(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { ext: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function webpSize(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const c = b.toString('latin1', 12, 16);
  if (c === 'VP8X') return { ext: 'webp', w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (c === 'VP8 ') return { ext: 'webp', w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (c === 'VP8L') { const bits = b.readUInt32LE(21); return { ext: 'webp', w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }; }
  return null;
}

function createRoomAssets({ dataDir }) {
  const dir = path.join(dataDir, 'room-assets');
  const ok = (id, side) => typeof id === 'string' && ID_RE.test(id) && (side === 'on' || side === 'off');
  function find(id, side) {
    if (!ok(id, side)) return null;
    for (const ext of Object.keys(TYPES)) { const f = path.join(dir, `${id}-${side}.${ext}`); if (fs.existsSync(f)) return { file: f, type: TYPES[ext] }; }
    return null;
  }
  // -> { ok: true, w, h } or { ok: false, status, error }
  function save(id, side, buf) {
    if (!ok(id, side)) return { ok: false, status: 400, error: 'Invalid asset' };
    if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: 'No image' };
    if (buf.length > MAX_BYTES) return { ok: false, status: 413, error: 'Image too large' };
    const dim = pngSize(buf) || webpSize(buf);
    if (!dim) return { ok: false, status: 415, error: 'Use a PNG (or WebP) image' };
    if (!dim.w || !dim.h || dim.w > MAX_PX || dim.h > MAX_PX) return { ok: false, status: 413, error: 'Image too large' };
    fs.mkdirSync(dir, { recursive: true });
    for (const ext of Object.keys(TYPES)) { try { fs.unlinkSync(path.join(dir, `${id}-${side}.${ext}`)); } catch { /* none */ } }
    const tmp = path.join(dir, `.${id}-${side}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf, { mode: 0o644 });
    fs.renameSync(tmp, path.join(dir, `${id}-${side}.${dim.ext}`));
    dropSized(id, side);
    return { ok: true, w: dim.w, h: dim.h };
  }
  // v2.9.246: the picture at a display size (the tablet shows an asset a few hundred pixels wide; the upload may be 1500): an RGBA PNG made
  // once from the original and kept in room-assets/sized/. A WebP original is served as it is.
  const sizedDir = path.join(dir, 'sized');
  const making = new Map();
  function sizedPath(id, side, w) { return path.join(sizedDir, `${id}-${side}-${w}.png`); }
  function dropSized(id, side) {
    let names = []; try { names = fs.readdirSync(sizedDir); } catch { return; }
    for (const n of names) if (n.startsWith(`${id}-${side ? `${side}-` : ''}`)) { try { fs.unlinkSync(path.join(sizedDir, n)); } catch { /* gone */ } }
  }
  async function sized(id, side, w, scale) {
    const f = find(id, side);
    if (!f) return null;
    if (f.type !== 'image/png') return f;
    const out = sizedPath(id, side, w);
    try { const a = fs.statSync(out); const b = fs.statSync(f.file); if (a.mtimeMs >= b.mtimeMs) return { file: out, type: 'image/png' }; } catch { /* make it */ }
    const key = `${id}-${side}-${w}`;
    if (!making.has(key)) {
      making.set(key, (async () => {
        const buf = await scale(fs.readFileSync(f.file), w);
        // a picture already this small, or one the shrinker cannot read, is served as it is
        if (!buf || buf.length >= fs.statSync(f.file).size) return null;
        fs.mkdirSync(sizedDir, { recursive: true });
        const tmp = `${out}.${process.pid}.tmp`; fs.writeFileSync(tmp, buf, { mode: 0o644 }); fs.renameSync(tmp, out);
        return out;
      })().catch(() => null).finally(() => making.delete(key)));
    }
    const made = await making.get(key);
    return made ? { file: made, type: 'image/png' } : f;
  }
  function remove(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return false;
    for (const side of ['on', 'off']) for (const ext of Object.keys(TYPES)) { try { fs.unlinkSync(path.join(dir, `${id}-${side}.${ext}`)); } catch { /* none */ } }
    dropSized(id);
    return true;
  }
  return { find, save, remove, sized };
}

// the display widths the panel asks for (?w=), and the one for an asset that takes up a fraction `frac` of the photo's width
const SIZES = [256, 384, 512, 768];
const sizeFor = (frac) => { const want = Math.max(0.05, Math.min(1, Number(frac) || 0.25)) * 1500; return SIZES.find((s) => s >= want) || SIZES[SIZES.length - 1]; };
module.exports = { createRoomAssets, MAX_BYTES, ID_RE, SIZES, sizeFor };
