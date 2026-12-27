'use strict';
// Minimal RFC 6455 server side for the camera signaling relay (no dependencies): handshake,
// masked client frames with a size cap, fragmentation, ping/pong keepalive, clean close.
const crypto = require('crypto');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let head;
  if (body.length < 126) head = Buffer.from([0x80 | opcode, body.length]);
  else if (body.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(body.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2); }
  return Buffer.concat([head, body]);
}

const acceptKey = (key) => crypto.createHash('sha1').update(key + WS_GUID).digest('base64');

function rejectUpgrade(socket, status, text) {
  const body = text || '';
  try {
    socket.end(`HTTP/1.1 ${status} ${body}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`);
  } catch { /* socket already gone */ }
  setTimeout(() => socket.destroy(), 500).unref();
}

// Emits 'message' (string), optionally 'binary' (Buffer when acceptBinary is true), and 'close'.
function accept(req, socket, head, opts = {}) {
  const maxPayload = opts.maxPayload || 64 * 1024;
  const acceptBinary = opts.acceptBinary === true;
  const pingMs = opts.pingMs || 25000;
  const pongMs = opts.pongMs || 60000;
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  socket.setNoDelay(true);

  const conn = new EventEmitter();
  let open = true;
  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragments = []; let fragSize = 0; let fragOp = 0;
  let lastSeen = Date.now();

  const finish = () => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    conn.emit('close');
  };
  const close = (code = 1000) => {
    if (open) {
      const b = Buffer.alloc(2); b.writeUInt16BE(code);
      try { socket.write(encodeFrame(0x8, b)); } catch { /* closed */ }
    }
    finish();
    setTimeout(() => socket.destroy(), 300).unref();
  };
  const timer = setInterval(() => {
    if (Date.now() - lastSeen > pongMs) { close(1001); return; }
    try { socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch { /* closed */ }
  }, pingMs);
  timer.unref();

  function parse() {
    while (open && buf.length >= 2) {
      const b0 = buf[0]; const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0; const opcode = b0 & 0x0f;
      if ((b0 & 0x70) !== 0 || (b1 & 0x80) === 0) { close(1002); return; }
      let len = b1 & 0x7f; let p = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); p = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(maxPayload)) { close(1009); return; } len = Number(big); p = 10; }
      if (len > maxPayload) { close(1009); return; }
      if (buf.length < p + 4 + len) return;
      const mask = buf.subarray(p, p + 4);
      const payload = Buffer.from(buf.subarray(p + 4, p + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buf = buf.subarray(p + 4 + len);
      lastSeen = Date.now();

      if (opcode >= 0x8) {
        if (!fin || len > 125) { close(1002); return; }
        if (opcode === 0x8) { close(1000); return; }
        if (opcode === 0x9) socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0x2 && !acceptBinary) { close(1003); return; }
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        if (opcode === 0x1 || opcode === 0x2) { if (fragments.length) { close(1002); return; } fragOp = opcode; }
        else if (!fragments.length) { close(1002); return; }
        fragSize += payload.length;
        if (fragSize > maxPayload) { close(1009); return; }
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments);
          const op = fragOp;
          fragments = []; fragSize = 0; fragOp = 0;
          if (op === 0x2) conn.emit('binary', full);
          else conn.emit('message', full.toString('utf8'));
        }
        continue;
      }
      close(1002); return;
    }
  }

  socket.on('data', (chunk) => { buf = buf.length ? Buffer.concat([buf, chunk]) : chunk; parse(); });
  socket.on('close', finish);
  socket.on('error', finish);
  if (buf.length) setImmediate(parse);

  conn.send = (obj) => {
    if (!open) return false;
    try { socket.write(encodeFrame(0x1, typeof obj === 'string' ? obj : JSON.stringify(obj))); return true; } catch { return false; }
  };
  conn.close = close;
  Object.defineProperty(conn, 'isOpen', { get: () => open });
  return conn;
}

module.exports = { accept, rejectUpgrade, encodeFrame, acceptKey, WS_GUID };
