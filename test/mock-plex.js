'use strict';
// A small Plex server for tests: /status/sessions from a list the test changes, /library/metadata/<rk>, and images.
// Nothing here is a real library item or a real token.
const http = require('http');
const zlib = require('zlib');

const TOKEN = 'test-plex-token-0123456789';
const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function solidPng(w, h, [r, g, b]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const movieSession = (o = {}) => ({
  type: 'movie', ratingKey: '94809', title: 'Rob Lowe: The Outsider', year: 2015, duration: 5584996, viewOffset: 3438018,
  art: '/library/metadata/94809/art/1795664396', thumb: '/library/metadata/94809/thumb/1795664396',
  User: { title: 'tbosley02' }, Player: { title: 'SHIELD', product: 'Plezy', device: 'SHIELD Android TV', state: 'playing' },
  ...o,
});
const episodeSession = (o = {}) => ({
  type: 'episode', ratingKey: '5001', title: 'The Grim Barbarity of Optics and Design', grandparentTitle: 'Severance', grandparentRatingKey: '5000', year: 2022, duration: 2619104, viewOffset: 100000,
  User: { title: 'tbosley02' }, Player: { title: 'SHIELD', product: 'Plezy', device: 'SHIELD Android TV', state: 'playing' },
  ...o,
});

async function startMockPlex({ sessions = [], images = {} } = {}) {
  const state = { sessions, requests: [], metadata: {} };
  const img = {
    art: images.art || solidPng(64, 36, [40, 70, 110]),
    logo: images.logo || solidPng(40, 12, [255, 255, 255]),
    thumb: images.thumb || solidPng(20, 30, [90, 40, 40]),
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.requests.push(`${req.method} ${u.pathname}`);
    if (req.headers['x-plex-token'] !== TOKEN) { res.writeHead(401); res.end(); return; }
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname.startsWith('/player/playback/')) { (state.player = state.player || []).push({ cmd: u.pathname.split('/').pop(), target: req.headers['x-plex-target-client-identifier'] || '', type: u.searchParams.get('type') }); res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end('<Response code="200" status="OK"/>'); return; }
    if (u.pathname === '/accounts') { json({ MediaContainer: { Account: state.accounts || [] } }); return; }
    if (u.pathname === '/devices') { json({ MediaContainer: { Device: state.devices || [] } }); return; }
    if (u.pathname === '/status/sessions/history/all') { json({ MediaContainer: { Metadata: state.history || [] } }); return; }
    if (u.pathname === '/status/sessions') { json({ MediaContainer: { size: state.sessions.length, Metadata: state.sessions } }); return; }
    let m = u.pathname.match(/^\/library\/metadata\/(\d+)$/);
    if (m) {
      const s = state.sessions.find((x) => String(x.ratingKey) === m[1]);
      const base = state.metadata[m[1]] || (s && { ...s, Image: [{ type: 'clearLogo', url: `/library/metadata/${m[1]}/clearLogo/1` }], librarySectionTitle: 'Movies' });
      if (!base) { res.writeHead(404); res.end(); return; }
      json({ MediaContainer: { Metadata: [base] } });
      return;
    }
    const target = u.pathname === '/photo/:/transcode' ? (u.searchParams.get('url') || '') : u.pathname;
    m = target.match(/^\/library\/metadata\/(\d+)\/(art|thumb|clearLogo)\/\d+$/);
    if (m) {
      const kind = m[2] === 'clearLogo' ? 'logo' : m[2];
      const buf = (state.imgByRk && state.imgByRk[m[1]] && state.imgByRk[m[1]][kind]) || img[kind];
      res.writeHead(200, { 'Content-Type': Buffer.isBuffer(buf) && buf[0] === 0xff ? 'image/jpeg' : 'image/png', 'Content-Length': buf.length });
      res.end(buf);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, token: TOKEN, state, set(list) { state.sessions = list; }, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

module.exports = { startMockPlex, movieSession, episodeSession, solidPng, TOKEN };
