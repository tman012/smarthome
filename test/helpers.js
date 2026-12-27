'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');

const silent = { log() {}, warn() {}, error() {} };
const PIN = '4821';
const SECRET = 'test-secret-0123456789abcdef';
const REMOTE_HOST = 'smarthome.tflixapp.com';

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, method, path,
      headers: { ...(data !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}

// Open an SSE stream and resolve once `until(events)` is true (or after timeoutMs).
function sse(port, { headers = {}, until, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    let raw = '';
    const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers }, (res) => {
      if (res.statusCode !== 200) { res.resume(); resolve({ status: res.statusCode, events, raw, headers: res.headers, close() {} }); return; }
      const finish = () => { clearTimeout(timer); req.destroy(); resolve({ status: 200, events, raw, headers: res.headers }); };
      const timer = setTimeout(finish, timeoutMs);
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        const parts = raw.split('\n\n');
        for (const part of parts.slice(0, -1)) {
          const m = part.match(/^event: (.+)\ndata: (.+)$/m);
          if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
        }
        raw = parts[parts.length - 1];
        if (until && until(events)) finish();
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
  });
}

const waitFor = async (fn, ms = 4000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

async function startStack(opts = {}) {
  const token = opts.token || 'tok_SECRET_9f3a1c77e0b84d2a';
  const mock = await startMockHa({ token, ...(opts.mockOptions || {}) });
  const logs = [];
  const log = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const origWarn = console.warn; const origLog = console.log;
  console.warn = (...a) => logs.push(a.join(' ')); console.log = (...a) => logs.push(a.join(' '));
  const dataDir = opts.dataDir || ((opts.appOptions && opts.appOptions.dataDir) ? opts.appOptions.dataDir : fs.mkdtempSync(path.join(os.tmpdir(), 'sh-settings-')));
  const app = createApp({
    haUrl: opts.haUrl || mock.url, haToken: opts.haToken === undefined ? token : opts.haToken,
    pin: opts.pin === undefined ? PIN : opts.pin, secret: SECRET, hosts: [REMOTE_HOST], log,
    haOptions: { backoffMinMs: 50, backoffMaxMs: 200, ...(opts.haOptions || {}) },
    dataDir,
    gamesFetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    ...(opts.audioOptions ? { audioOptions: opts.audioOptions } : {}),
    ...(opts.spotifyWeb ? { spotifyWeb: opts.spotifyWeb } : {}),
    ...(opts.harmony ? { harmony: opts.harmony } : {}),
    ...(opts.appOptions || {}),
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  if (opts.waitReady !== false) await waitFor(() => app.ha.connected);
  return {
    app, mock, port, token, logs,
    req: (o) => request(port, o),
    async close() { console.warn = origWarn; console.log = origLog; await app.close(); await mock.close(); },
  };
}

// Open the legacy 3x2 menu programmatically. v2.9.140: Idle Home taps and #homeBtn
// no longer open it — the Control Panel is the user-facing entry.
async function waitForEntities(page, timeout = 8000) {
  await page.waitForFunction(() => import('/js/store.js').then((st) => Object.keys(st.withOverlays() || {}).length > 0), { timeout });
}

async function openHomeMenu(page) {
  if (await page.$('.sheet.menu')) return;
  if (await page.evaluate(() => document.body.dataset.view === 'room')) await leaveRoom(page);
  if (await page.$('.sheet')) await closeAllSheets(page);
  try { await waitForEntities(page); } catch { /* a fixture may have no entities; still open the menu */ }
  await page.evaluate(() => import('/js/sidebar.js').then((m) => m.openMenu()));
  await page.waitForSelector('.sheet.menu');
}

// Leave a room the way the panel does: a tap outside the switch plate.
async function closeAllSheets(page) {
  for (let i = 0; i < 8; i++) {
    if (!(await page.$('.sheet'))) return;
    await page.keyboard.press('Escape');
    try {
      await page.waitForFunction(() => !document.querySelector('.sheet'), { timeout: 800 });
      return;
    } catch { /* another sheet may still be open */ }
  }
  await page.waitForSelector('.sheet', { state: 'detached' });
}

async function leaveRoom(page) {
  if (await page.evaluate(() => document.body.dataset.view !== 'room')) return;
  // #hb is visually hidden on the room view (LP-18) but its click still runs
  // exitRoom in the live home.js instance. Importing showHome() in evaluate can
  // miss that instance; a corner mouse click can also miss the plate-outside zone.
  // Native DOM click works even when #hb is display:none (Playwright's click() does not).
  const hasHb = await page.$('#hb');
  if (hasHb) await page.$eval('#hb', (el) => el.click());
  else await page.mouse.click(24, 24);
  await page.waitForFunction(() => document.body.dataset.view === 'home');
}

// v2.9.7: the whole-home popups are big buttons in the menu. Open the menu when it is not open and tap the
// button. `floor` is accepted for older callers: Climate opens both thermostats.
async function openPill(page, key, floor) { // eslint-disable-line no-unused-vars
  const k = key === 'main' || key === 'second' ? 'climate' : key;
  if (k === 'climate' || k === 'cameras' || k === 'rooms' || k === 'lights' || k === 'tvs' || k === 'printer') {
    await openHomeMenu(page);
    await page.waitForSelector('.sheet.menu [data-pill="home"]');
    await page.click('.sheet.menu [data-pill="home"]');
    await page.waitForSelector('.sheet.hub.homehub');
    await page.click(`.sheet.hub [data-hub="${k}"]`);
    return;
  }
  if (k === 'media' || k === 'livetv') {
    await openHomeMenu(page);
    await page.waitForSelector('.sheet.menu [data-pill="video"]');
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.sheet.hub.video');
    await page.click(`.sheet.hub [data-hub="${k === 'media' ? 'movies' : 'livetv'}"]`);
    return;
  }
  await openHomeMenu(page);
  const pill = `.sheet.menu [data-pill="${k}"]`;
  if (k === 'audio' && !(await page.$(pill))) {
    // Music is hidden until live Echos are in the store; open the sheet directly
    // so audio tests still reach the popup after Idle Home no longer uses the 3x2 menu.
    if (await page.$('.sheet.menu')) await closeAllSheets(page);
    await page.evaluate(() => import('/js/music.js').then((m) => m.openAudio()));
    return;
  }
  await page.waitForSelector(pill);
  await page.click(pill);
}

// A device popup without going through the plate (the plate opens one on a press and hold).
const openPopup = (page, fn, id) => page.evaluate(([f, i]) => import('/js/sheets.js').then((m) => m[f](i)), [fn, id]);

module.exports = { request, sse, waitFor, startStack, silent, webDevices, openHomeMenu, openPill, openPopup, leaveRoom, closeAllSheets, PIN, SECRET, REMOTE_HOST };

// A signed-in mock Spotify whose Connect devices are listed (the usual set) and whose play PUT starts the room like the real player:
// the Spotify entity plays with that device as its source. With plays=false the PUT is accepted but nothing starts.
function webDevices(sp, mock, { plays = true, names = null, echo = false, entity = 'media_player.family_room_bosley_spotify' } = {}) {
  const { MOCK_DEVICES } = require('./../lib/mock-spotify');
  sp.behave.devices = names ? names.map((n) => [n, 'Echo']) : MOCK_DEVICES;
  sp.behave.onPlay = ({ device }) => {
    if (!plays) return;
    if (entity) mock.setState(entity, { state: 'playing', attributes: { source: device } });
    if (echo) {
      const { CONNECT } = require('./../lib/audio');
      const id = Object.keys(CONNECT).find((k) => CONNECT[k] === device);
      if (id) mock.setState(id, { state: 'playing', attributes: { media_title: 'Morning Run', media_artist: 'Mock', supported_features: 5644 } });
    }
  };
}
