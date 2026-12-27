'use strict';
// Shrinks a PNG screenshot with no dependencies (zlib only): the Android TV integration's "picture" is a full 3840x2160 capture of the
// screen (2 to 8 MB), far too big for a card on a Fire tablet. Handles the PNGs that capture produces (8-bit gray, RGB, RGBA, palette,
// not interlaced) and writes an 8-bit RGB PNG at the target width by averaging the source pixels under each output pixel.
const zlib = require('zlib');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i += 1) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const SAMPLES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decode(buf, maxPixels) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let pos = 8;
  let ihdr = null;
  let plte = null;
  let trns = null;
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) return null;
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr || ihdr.length < 13 || !idat.length) return null;
  const w = ihdr.readUInt32BE(0);
  const h = ihdr.readUInt32BE(4);
  const depth = ihdr[8];
  const ct = ihdr[9];
  if (!w || !h || w * h > maxPixels || depth !== 8 || ihdr[12] !== 0 || !SAMPLES[ct] || (ct === 3 && !plte)) return null;
  const spp = SAMPLES[ct];
  const stride = w * spp;
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * h + 16 });
  if (raw.length < (stride + 1) * h) return null;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[src + i];
      const a = i >= spp ? px[dst + i - spp] : 0;
      const b = y ? px[up + i] : 0;
      const c = y && i >= spp ? px[up + i - spp] : 0;
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else return null;
      px[dst + i] = v & 0xff;
    }
  }
  return { w, h, ct, spp, px, plte, trns };
}

// v2.9.246: the same shrink, keeping transparency (room assets: a tree, a person, cut out of their background). Each output pixel is the
// alpha-weighted average of the source pixels under it (so the edges do not go dark), written as an 8-bit RGBA PNG no wider or taller
// than `max`. Returns null when it cannot read the picture.
function scalePngAlpha(buf, max = 512, maxPixels = 40e6) {
  let img;
  try { img = decode(buf, maxPixels); } catch { return null; }
  if (!img) return null;
  const { w, h, ct, spp, px, plte, trns } = img;
  const k = Math.min(1, max / Math.max(w, h));
  const ow = Math.max(1, Math.round(w * k)); const oh = Math.max(1, Math.round(h * k));
  const at = (i) => { // [r, g, b, a] of source pixel index i (in pixels)
    const o = i * spp;
    if (ct === 6) return [px[o], px[o + 1], px[o + 2], px[o + 3]];
    if (ct === 2) return [px[o], px[o + 1], px[o + 2], 255];
    if (ct === 4) return [px[o], px[o], px[o], px[o + 1]];
    if (ct === 3) { const p = px[o]; return [plte[p * 3], plte[p * 3 + 1], plte[p * 3 + 2], trns && p < trns.length ? trns[p] : 255]; }
    return [px[o], px[o], px[o], 255];
  };
  const rowLen = ow * 4;
  const out = Buffer.alloc((rowLen + 1) * oh);
  const xs = new Int32Array(ow + 1);
  for (let x = 0; x <= ow; x += 1) xs[x] = Math.min(w, Math.round((x * w) / ow));
  const cur = new Uint8Array(4); const prev = new Uint8Array(4);
  for (let y = 0; y < oh; y += 1) {
    const y0 = Math.min(h - 1, Math.floor((y * h) / oh));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / oh)));
    const row = y * (rowLen + 1);
    out[row] = 1; // Sub
    prev.fill(0);
    for (let x = 0; x < ow; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      const x0 = xs[x]; const x1 = Math.max(x0 + 1, xs[x + 1]);
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0; xx < x1 && xx < w; xx += 1) {
          const c = at(yy * w + xx);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]; n += 1;
        }
      }
      if (a > 0) { cur[0] = Math.round(r / a); cur[1] = Math.round(g / a); cur[2] = Math.round(b / a); } else { cur[0] = 0; cur[1] = 0; cur[2] = 0; }
      cur[3] = Math.round(a / n);
      for (let c = 0; c < 4; c += 1) { out[row + 1 + x * 4 + c] = (cur[c] - prev[c]) & 0xff; prev[c] = cur[c]; }
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(ow, 0); head.writeUInt32BE(oh, 4);
  head[8] = 8; head[9] = 6; head[10] = 0; head[11] = 0; head[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(out, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Returns an RGB PNG Buffer no wider than `width`, or null when the picture is not one this can read (the caller then falls back).
function scalePng(buf, width = 640, maxPixels = 40e6) {
  let img;
  try { img = decode(buf, maxPixels); } catch { return null; }
  if (!img) return null;
  const { w, h, ct, spp, px, plte } = img;
  const ow = Math.min(width, w);
  const oh = Math.max(1, Math.round((h * ow) / w));
  const rgb = (x, y, o) => { // writes the pixel's r,g,b into acc offsets
    const i = (y * w + x) * spp;
    if (ct === 2 || ct === 6) return [px[i], px[i + 1], px[i + 2]];
    if (ct === 3) { const p = px[i] * 3; return [plte[p], plte[p + 1], plte[p + 2]]; }
    return [px[i], px[i], px[i]];
  };
  const sx = Math.max(1, Math.floor(w / ow / 3)); // a source this much bigger is sampled every few pixels: the average barely changes
  const sy = Math.max(1, Math.floor(h / oh / 3));
  const rowLen = ow * 3;
  const out = Buffer.alloc((rowLen + 1) * oh);
  const xs = new Int32Array(ow + 1);
  for (let x = 0; x <= ow; x += 1) xs[x] = Math.min(w, Math.round((x * w) / ow));
  for (let y = 0; y < oh; y += 1) {
    const y0 = Math.min(h - 1, Math.floor((y * h) / oh));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((y + 1) * h) / oh)));
    const row = y * (rowLen + 1);
    out[row] = 1; // Sub filter: compresses a photograph better than none
    const prev = [0, 0, 0];
    for (let x = 0; x < ow; x += 1) {
      let r = 0; let g = 0; let b = 0; let n = 0;
      const x0 = xs[x];
      const x1 = Math.max(x0 + 1, xs[x + 1]);
      for (let yy = y0; yy < y1; yy += sy) {
        for (let xx = x0; xx < x1 && xx < w; xx += sx) {
          if (ct === 2 || ct === 6) { const i = (yy * w + xx) * spp; r += px[i]; g += px[i + 1]; b += px[i + 2]; } else { const c = rgb(xx, yy); r += c[0]; g += c[1]; b += c[2]; }
          n += 1;
        }
      }
      const cur = [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
      for (let k = 0; k < 3; k += 1) out[row + 1 + x * 3 + k] = (cur[k] - prev[k]) & 0xff;
      prev[0] = cur[0]; prev[1] = cur[1]; prev[2] = cur[2];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(ow, 0);
  head.writeUInt32BE(oh, 4);
  head[8] = 8; head[9] = 2; head[10] = 0; head[11] = 0; head[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(out, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// The work takes a second or two for a 4K capture, so it runs in its own thread and never stalls the server.
function scalePngAsync(buf, width = 640, timeoutMs = 20000, alpha = false) {
  return new Promise((resolve) => {
    let done = false;
    let w;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); if (w) w.terminate().catch(() => {}); resolve(v); };
    const t = setTimeout(() => end(null), timeoutMs);
    try {
      w = new Worker(__filename, { workerData: { buf, width, alpha }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      w.once('message', (m) => end(m && m.out ? Buffer.from(m.out) : null));
      w.once('error', () => end(null));
      w.once('exit', () => end(null));
    } catch { end(null); }
  });
}
if (!isMainThread && workerData && workerData.buf) {
  const out = workerData.alpha ? scalePngAlpha(Buffer.from(workerData.buf), workerData.width) : scalePng(Buffer.from(workerData.buf), workerData.width);
  parentPort.postMessage({ out: out ? new Uint8Array(out) : null });
}

module.exports = { scalePng, scalePngAlpha, scalePngAsync };
