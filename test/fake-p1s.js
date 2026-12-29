'use strict';
// A fake P1S monitor (p1s-monitor) for tests and screenshots: /api/status, /api/preview, /api/command, /webcam/stream (MJPEG) and
// /webcam/snapshot. Commands only change this fake's state; nothing here can reach a real printer.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');

function printing(over = {}) {
  return {
    state: 'Printing', stage: 'Printing', percent: 42, remainingMin: 72, nozzleTemp: 220, nozzleTarget: 220, bedTemp: 55, bedTarget: 55,
    printName: 'Blue_remote_chamfered', displayName: 'Blue_remote_chamfered', subtaskId: '1507225234', layerNum: 33, totalLayers: 78,
    fan: '100', speed: 2, wifiSignal: '-54dBm', stgCur: 0, printType: 'local', printError: 0, active: true, lightsOn: true,
    plateIdx: 25, previewPlate: 25, plateType: 'Smooth PEI', quality: '0.16mm High Quality',
    jobFilaments: [{ type: 'PLA', color: 'FFFFFF', usedG: 42.55, usedM: 14.27, slot: 'A1', remain: 72 }],
    ams: [
      { tray: 0, type: 'PLA', color: 'FFFFFFFF', remain: 72, active: true },
      { tray: 1, type: 'PLA', color: '2850E0FF', remain: null, active: false },
      { tray: 2, type: 'PLA', color: '76D9F4FF', remain: null, active: false },
      { tray: 3, type: 'PLA', color: 'D4B1DDFF', remain: null, active: false },
    ],
    startedAt: new Date(Date.now() - 59 * 60000).toISOString(), fanPart: 50, fanAux: 0, fanChamber: 80, amsUnits: [{ unit: 0, level: 5, humidity: 20 }],
    connected: true, lastUpdate: new Date().toISOString(), access_code: 'SECRET-NOT-PASSED', serial: 'SERIAL-NOT-PASSED',
    ...over,
  };
}

const STATES = {
  printing: () => printing(),
  paused: () => printing({ state: 'Paused', stage: 'Paused', remainingMin: 72 }),
  idle: () => printing({ state: 'Idle', stage: '', percent: 0, remainingMin: 0, active: false, printType: 'idle', nozzleTemp: 25, nozzleTarget: 0, bedTemp: 22, bedTarget: 0, displayName: '', printName: '', layerNum: 0, totalLayers: 0, jobFilaments: [], ams: printing().ams.map((t) => ({ ...t, active: false })) }),
  finished: () => printing({ state: 'Finished', stage: 'Finished', percent: 100, remainingMin: 0, active: false, layerNum: 78, nozzleTemp: 25, nozzleTarget: 0, bedTemp: 22, bedTarget: 0, ams: printing().ams.map((t) => ({ ...t, active: false })) }),
  failed: () => printing({ state: 'Failed', stage: 'Failed', active: false, printError: 50348044 }),
  offline: () => printing({ state: 'Offline', stage: '', connected: false, active: false }),
};

async function startFakeP1s({ state = 'printing', preview, snapshot, frameMs = 250 } = {}) {
  const pic = {
    preview: preview || fs.readFileSync(path.join(PUB, 'icons', 'icon-192.png')),
    snap: snapshot || fs.readFileSync(path.join(PUB, 'img', 'wallpaper-blur.jpg')),
  };
  const fake = { status: STATES[state](), commands: [], streamsOpen: 0, streamsTotal: 0, statusHits: 0, down: false, camDown: false, refuse: false, subs: [], snaps: 0 };
  fake.set = (name, over = {}) => { fake.status = { ...STATES[name](), ...over }; };
  const B = 'fakeboundary';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (fake.down) { req.socket.destroy(); return; }
    if (u.pathname === '/api/status' && req.method === 'GET') {
      fake.statusHits++;
      const body = JSON.stringify(fake.status);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body); return;
    }
    if (u.pathname === '/api/preview') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(pic.preview); return; }
    if (u.pathname === '/printer-info/printer.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ name: 'Test Printer', modelName: 'P1S' })); return; }
    if (u.pathname === '/api/push/public-key') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ publicKey: 'B'.repeat(87) })); return; }
    if (u.pathname === '/api/push/status') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ enabled: true, count: fake.subs.length, subscribed: fake.subs.some((s) => s.endpoint === u.searchParams.get('endpoint')) })); return; }
    if (/^\/api\/push\/(un)?subscribe$/.test(u.pathname) && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const b = JSON.parse(raw);
        fake.subs = fake.subs.filter((s) => s.endpoint !== b.endpoint);
        if (u.pathname.endsWith('/subscribe')) fake.subs.push(b);
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
      });
      return;
    }
    if (u.pathname === '/webcam/snapshot') { fake.snaps++; res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(pic.snap); return; }
    if (u.pathname === '/webcam/stream') {
      if (fake.camDown) { res.writeHead(503); res.end(); return; }
      fake.streamsOpen++; fake.streamsTotal++;
      res.writeHead(200, { 'Content-Type': `multipart/x-mixed-replace;boundary=${B}`, 'Cache-Control': 'no-store' });
      const frame = () => { res.write(`--${B}\r\nContent-Type: image/jpeg\r\nContent-Length: ${pic.snap.length}\r\n\r\n`); res.write(pic.snap); res.write('\r\n'); };
      frame();
      const t = setInterval(frame, frameMs);
      let closed = false;
      const done = () => { if (closed) return; closed = true; clearInterval(t); fake.streamsOpen--; };
      req.on('close', done); res.on('close', done);
      return;
    }
    if (u.pathname === '/api/command' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let action = ''; let value; let fan;
        try { ({ action, value, fan } = JSON.parse(raw)); } catch { /* bad */ }
        fake.commands.push({ action, ...(value === undefined ? {} : { value }), ...(fan ? { fan } : {}), headers: { host: req.headers.host, cookie: req.headers.cookie || '', origin: req.headers.origin || '', cf: req.headers['cf-connecting-ip'] || '' } });
        const s = fake.status;
        if (fake.refuse && value !== undefined) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"error":"refused"}'); return; }
        if (action === 'pause') { s.state = 'Paused'; s.stage = 'Paused'; }
        else if (action === 'resume') { s.state = 'Printing'; s.stage = 'Printing'; }
        else if (action === 'stop') Object.assign(s, STATES.idle());
        else if (action === 'light_on') s.lightsOn = true;
        else if (action === 'light_off') s.lightsOn = false;
        else if (action === 'speed') s.speed = value;
        else if (action === 'bed_temp') s.bedTarget = value;
        else if (action === 'fan') s[{ part: 'fanPart', aux: 'fanAux', chamber: 'fanChamber' }[fan]] = value;
        else { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Unknown action' })); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, action, ...(value === undefined ? {} : { confirmed: true }) }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return fake;
}

module.exports = { startFakeP1s, STATES };
