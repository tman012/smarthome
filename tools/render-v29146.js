'use strict';
// Fire-tablet (1280x800 / 853x533 @1.5x) previews for v2.9.146 with the live house's Settings rooms (rooms block only,
// no secrets): the Lights grid scrolled down to Foyer, Kitchen open with Foyer in the compact column and the high-contrast
// room power button (off), and Emmie's Room open with its ceiling fan row beside the lights (power on, gold).
const fs = require('fs');
const os = require('os');
const path = require('path');
const pw = require('playwright-core');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const OUT = process.argv[2] || '/workspace/design/smarthome-v29146-preview';
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-r29146-'));
  fs.copyFileSync(path.join(__dirname, '..', 'test', 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.cp-grid .cp-room'));
  await sleep(1500);

  // 1. Scrolled down to Foyer, then a burst of HA updates: it stays put.
  await page.$eval('.cp-grid', (g) => { g.scrollTop = g.scrollHeight; });
  for (let i = 0; i < 4; i++) { mock.setState('light.kitchen_island_lights', { state: i % 2 ? 'off' : 'on' }); await sleep(150); }
  await sleep(600);
  await page.screenshot({ path: path.join(OUT, 'preview-lights-scrolled.png') });
  console.log('wrote preview-lights-scrolled.png', await page.$eval('.cp-grid', (g) => g.scrollTop));

  // 2. Kitchen open, lights off (white-ringed power button), Foyer in the compact column.
  mock.setState('light.kitchen_island_lights', { state: 'off' });
  mock.setState('light.kitchen_table_light', { state: 'off' });
  await page.click('.cp-room[data-room="kitchen"]');
  await page.waitForSelector('.cp-dnav .cp-pwr.off');
  await sleep(1200);
  await page.screenshot({ path: path.join(OUT, 'preview-kitchen-detail.png') });
  console.log('wrote preview-kitchen-detail.png');

  // 3. Emmie's Room (nursery) with its ceiling fan running at 50% and the lights on (gold power button).
  mock.setState('light.ceiling_fan_light', { state: 'on', attributes: { brightness: 180 } });
  mock.setState('fan.ceiling_fan', { state: 'on', attributes: { percentage: 50, preset_mode: null } });
  await page.click('.cp-room[data-room="nursery"]');
  await page.waitForSelector('.cp-row[data-id="fan.ceiling_fan"].on');
  await page.waitForSelector('.cp-dnav .cp-pwr.on');
  await sleep(1200);
  await page.screenshot({ path: path.join(OUT, 'preview-room-with-fan.png') });
  console.log('wrote preview-room-with-fan.png');

  console.log('errors', JSON.stringify(errors));
  await browser.close(); await app.close(); await mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
