'use strict';
// Screenshots of the volume steppers in the room picker at 1280x800 against the mock (no real devices).
const path = require('path');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');
const { openPill } = require('../test/helpers');
const out = process.argv[2] || '/workspace/design/smarthome/2026-11-26';
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENON = 'media_player.denon_avr_s760h';
const DOT = 'media_player.family_room_echo_dot';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const OFFICE = 'media_player.office_show_2';
const PLAYING = { state: 'playing', attributes: { media_title: 'Midnight City', media_artist: 'M83', supported_features: 5644 | 16384 | 1 | 32 } };
async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(fx), cameras: { ...cameras, 'camera.front_door_clear': { types: [], still: 'real' }, 'camera.driveway_clear': { types: [], still: 'real' }, 'camera.front_door_fluent': { types: [], still: 'real' }, 'camera.driveway_fluent': { types: [], still: 'real' } } });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}


(async () => {
  const s = await stack();
  s.mock.setState(DOT, PLAYING);
  s.mock.setState(DENON, { attributes: { volume_level: 0.4 } });
  s.mock.setState(KITCHEN, { attributes: { volume_level: 0.53 } });
  s.mock.setState(OFFICE, { attributes: { volume_level: 1 } });
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  await page.goto(s.url.replace(/\/?$/, '/?room=kitchen'));
  await page.waitForSelector('.gang[data-id]');
  await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); });
  await sleep(800);
  await page.click('[data-npo-rooms]'); await page.waitForSelector('.pt.vol.in'); await sleep(700);
  await page.screenshot({ path: path.join(out, 'volume-picker.png') });
  console.log('volume-picker.png');
  const b = (k, d) => page.click(`.po-row[data-pt-row="${k}"] [data-vs="${d}"]`);
  await b('family_room', 1); await b('family_room', 1); await b('family_room', 1); await b('kitchen', -1); await b('kitchen', -1);
  await sleep(250);
  await page.screenshot({ path: path.join(out, 'volume-picker-stepped.png') });
  console.log('volume-picker-stepped.png');
  await sleep(1000);
  await page.screenshot({ path: path.join(out, 'volume-picker-settled.png') });
  console.log('volume-picker-settled.png');
  await browser.close(); await s.close();
})().catch((e) => { console.error(e); process.exit(1); });
