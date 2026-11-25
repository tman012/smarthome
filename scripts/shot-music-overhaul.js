'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const pw = require('playwright-core');
const { createApp } = require('/workspace/smarthome-music/lib/app');
const { startMockHa } = require('/workspace/smarthome-music/lib/mock-ha');
const { startMockSpotify } = require('/workspace/smarthome-music/lib/mock-spotify');
const { webDevices, openPill } = require('/workspace/smarthome-music/test/helpers');
const { makeStateFixtures, withHomeCameras, withLiveShape, withSpotify, SPOTIFY_DEVICES } = require('/workspace/smarthome-music/lib/state-fixture');
const { SCOPES } = require('/workspace/smarthome-music/lib/spotify-web');

const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const out = '/workspace/design/smarthome/2026-11-24/music-overhaul';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });

(async () => {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withSpotify(withLiveShape(fx), 'paused', { devices: SPOTIFY_DEVICES }), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const sp = await startMockSpotify();
  const scope = SCOPES.join(' ');
  sp.behave.scope = scope;
  webDevices(sp, mock, {});
  const port = await freePort();
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shot-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh(), scope }), { mode: 0o600 });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    spotifyWeb: { clientId: sp.clientId, redirectUri: `http://127.0.0.1:${port}/api/spotify/callback`, tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  app.start();
  await app.listen(port, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
  await page.waitForSelector('.gang[data-id]');
  await openPill(page, 'audio');
  await page.waitForSelector('.sheet.audio [data-item]');
  await page.waitForSelector('.sheet.audio .au-res.au-in');
  await sleep(500);
  await page.screenshot({ path: `${out}/v2942-music-home.png` });
  await page.fill('[data-search]', 'Midnight');
  await page.waitForSelector('.au-res .top');
  await sleep(1600);
  await page.screenshot({ path: `${out}/v2942-search-results.png` });
  await page.click('[data-clear]');
  await sleep(700);
  await page.$eval('[data-np-pp]', (b) => b.click());
  await page.waitForSelector('[data-np-pp][data-m="pause"]', { state: 'attached' });
  await sleep(1500);
  await page.screenshot({ path: `${out}/v2942-music-playing.png` });
  const bar = await page.$eval('[data-np]', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  await page.screenshot({ path: `${out}/v2942-mini-player.png`, clip: { x: 0, y: Math.max(0, bar.y - 24), width: 1280, height: Math.min(800 - Math.max(0, bar.y - 24), bar.height + 48) } });
  await page.fill('[data-search]', 'Midnight');
  await page.waitForSelector('.au-res .sr:has([data-kind="track"]) [data-item]');
  await sleep(700);
  await page.click('.au-res .sr:has([data-kind="track"]) [data-item]');
  await page.waitForSelector('[data-am] [data-act]');
  await sleep(350);
  await page.screenshot({ path: `${out}/v2942-song-menu.png` });
  await page.click('[data-am] [data-act="playto"]');
  await page.waitForSelector('[data-pt] [data-pt-room]');
  await sleep(400);
  await page.screenshot({ path: `${out}/v2942-play-rooms.png` });
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.click('[data-tab="all"]').catch(() => {});
  await sleep(600);
  await page.click('[data-np]');
  await sleep(900);
  await page.screenshot({ path: `${out}/v2942-now-playing-fullscreen.png` });
  await page.click('[data-npo-rooms]');
  await sleep(400);
  await page.screenshot({ path: `${out}/v2942-room-picker.png` });
  if (process.env.PHONE) {
    const pc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: 'America/New_York', locale: 'en-US' });
    const pp = await pc.newPage();
    await pp.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await pp.waitForSelector('.gang[data-id]');
    await sleep(600);
    if (await pp.$('#npo.in')) { await pp.keyboard.press('Escape'); await sleep(500); }
    if (await pp.$('#npo.in')) { await pp.mouse.click(195, 30); await sleep(500); }
    await openPill(pp, 'audio');
    await pp.waitForSelector('.sheet.audio .au-res.au-in');
    await sleep(800);
    await pp.screenshot({ path: '/tmp/music-phone.png' });
    await pc.close();
  }
  await browser.close();
  await app.close();
  await mock.close();
  await sp.close();
  fs.rmSync(path.dirname(tokenFile),{recursive:true,force:true});
  console.log('Saved Music screenshots');
})().catch((e) => { console.error(e); process.exit(1); });
