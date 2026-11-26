'use strict';
// Screenshots of the movie Now Playing screen at 1280x800 against a mock Plex (fixture art, no real playback).
const fs = require('fs');
const os = require('os');
const path = require('path');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, movieSession } = require('../test/mock-plex');
const { openHomeMenu } = require('../test/helpers');

const out = process.argv[2] || '/workspace/design/smarthome/2026-11-26';
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const images = { art: fs.readFileSync(path.join(out, 'fixtures/backdrop.jpg')), logo: fs.readFileSync(path.join(out, 'fixtures/logo.png')) };
  const plex = await startMockPlex({ sessions: [movieSession({ title: 'The Outsider' })], images });
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, plexUrl: plex.url, plexToken: plex.token, lumaUrl: 'http://127.0.0.1:9', lumaKey: 'test-key', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'shot-')) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
  await page.waitForSelector('.gang[data-id]');
  await page.waitForFunction(() => { const n = document.getElementById('mpo'); return !!n && !n.hidden && n.classList.contains('in'); });
  await sleep(1400);
  await page.screenshot({ path: path.join(out, 'movie-now-playing.png') });
  console.log('movie-now-playing.png');

  // Video Home entry
  await page.mouse.click(640, 400);
  await page.waitForFunction(() => { const n = document.getElementById('mpo'); return !n || n.hidden; });
  await openHomeMenu(page);
  await page.click('.sheet.menu [data-pill="video"]');
  await page.waitForSelector('.hub-now:not([hidden])');
  await sleep(700);
  await page.screenshot({ path: path.join(out, 'movie-video-home-entry.png') });
  console.log('movie-video-home-entry.png');

  // Paused: status glyph and the paused room pill; opened from the entry
  plex.set([movieSession({ title: 'The Outsider', Player: { title: 'SHIELD', device: 'SHIELD Android TV', state: 'paused' } })]);
  await page.waitForFunction(() => !document.querySelector('.hub-now.live'), null, { timeout: 15000 });
  await page.click('.hub-now');
  await page.waitForFunction(() => { const n = document.getElementById('mpo'); return !!n && !n.hidden && n.classList.contains('in'); });
  await sleep(1000);
  await page.screenshot({ path: path.join(out, 'movie-now-playing-paused.png') });
  console.log('movie-now-playing-paused.png');
  await page.mouse.click(640, 400);

  // No logo on Plex: the title in the display face
  const nologo = movieSession({ ratingKey: '94810', title: 'The Outsider', art: '/library/metadata/94810/art/1' });
  plex.state.metadata['94810'] = { ...nologo, Image: [], librarySectionTitle: 'Movies' };
  plex.set([nologo]);
  const p2 = await ctx.newPage();
  await p2.goto(`http://127.0.0.1:${port}/?room=kitchen`);
  await p2.waitForFunction(() => { const n = document.getElementById('mpo'); return !!n && !n.hidden && n.classList.contains('in'); });
  await sleep(1400);
  await p2.screenshot({ path: path.join(out, 'movie-now-playing-title-only.png') });
  console.log('movie-now-playing-title-only.png');

  await browser.close(); await app.close(); await mock.close(); await plex.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
