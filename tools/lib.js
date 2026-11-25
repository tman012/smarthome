'use strict';
// Shared helpers for the browser tools. They need `playwright-core` (not a project dependency):
//   npm i --no-save playwright-core   and set CHROME_PATH to a Chrome/Chromium binary.
const { spawn } = require('child_process');
const path = require('path');

function loadPlaywright() {
  try { return require('playwright-core'); } catch {
    console.error('playwright-core is not installed. Run: npm i --no-save playwright-core');
    process.exit(2);
  }
}

async function startFixtureServer(port = 0, extraEnv = {}) {
  const p = port || 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, HA_MOCK: '1', PORT: String(p), REMOTE_PIN: '', HA_TOKEN: '', ...extraEnv }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  await new Promise((r) => setTimeout(r, 600));
  return { url: `http://127.0.0.1:${p}`, stop: () => child.kill('SIGTERM'), toggleSun: () => child.kill('SIGUSR2') };
}

async function launch(pw) {
  return pw.chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/local/bin/google-chrome', args: ['--no-sandbox'] });
}

// Page-side stand-in for RTCPeerConnection that answers with canvas frames, so the real relay and <video> run end to end.
const FAKE_RTC = () => {
  window.__pcs = [];
  window.RTCPeerConnection = class {
    constructor(cfg) { this.cfg = cfg; this.connectionState = 'new'; this.closed = false; window.__pcs.push(this); }
    createDataChannel() {}
    addTransceiver() {}
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=fake\r\n' }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription() {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360;
      const g = c.getContext('2d'); let n = 0;
      this.timer = setInterval(() => { n += 1; g.fillStyle = `hsl(${(n * 6) % 360} 40% 30%)`; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.fillRect(40 + (n * 7) % 500, 120, 80, 80); }, 66);
      const track = c.captureStream(15).getVideoTracks()[0];
      setTimeout(() => { if (this.closed) return; this.ontrack({ track, streams: [] }); this.connectionState = 'connected'; this.onconnectionstatechange(); }, window.__rtcDelay === undefined ? 30 : window.__rtcDelay);
    }
    async addIceCandidate() {}
    close() { this.closed = true; this.connectionState = 'closed'; clearInterval(this.timer); }
  };
};

module.exports = { loadPlaywright, startFixtureServer, launch, FAKE_RTC };
