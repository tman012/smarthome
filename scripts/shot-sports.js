'use strict';
// Screenshots of Video Home and Sports (Game Day in its frame) at 1280x800. Fixture Home Assistant and a fake Luma;
// Game Day comes from SPORTS_URL (a local sports-hub copy). Nothing real is played.
const path = require('path');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { openHomeMenu } = require('../test/helpers');

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-25';
const UA = 'Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.4.1 like Chrome/120.0.6099.230 Safari/537.36';

(async () => {
  const fetchImpl = async () => new Response('{}', { status: 404 });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }), sportsUrl: process.env.SPORTS_URL || 'http://127.0.0.1:5190' });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US', userAgent: process.env.SHOT_UA === 'desktop' ? undefined : UA });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror', e.message));
    page.on('console', (m) => { if (m.type() === 'error') console.log('console', m.text()); });
    await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await page.waitForSelector('#clk');
    await page.mouse.click(24, 24);
    await page.waitForFunction(() => document.body.dataset.view === 'home');
    await openHomeMenu(page);
    await page.click('.sheet.menu [data-pill="video"]');
    await page.waitForSelector('.scrim.in .sheet.hub.video');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(OUT, 'sports-video-home.png') });
    await page.click('.sheet.hub.video [data-hub="sports"]');
    await page.waitForSelector('.sheet.hub.gdsports .gd-frame.in', { timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'sports-view.png') });
    const f = page.frames().find((x) => x.url().includes('/gd/'));
    console.log('frame', f && f.url());
    if (f && process.env.SHOT_MORE) {
      await f.click('[data-tab="rankings"]').catch(() => {});
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(OUT, 'sports-rankings.png') });
      await f.click('#searchBtn').catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(OUT, 'sports-search.png') });
      await f.press('body', 'Escape').catch(() => {});
      await page.waitForTimeout(500);
      await f.click('#gear').catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(OUT, 'sports-settings.png') });
    }
    if (f && process.env.SHOT_IDLE) {
      await page.evaluate(() => window.__shIdle.setMs(2000));
      for (let i = 0; i < 6; i++) { await f.dispatchEvent('body', 'pointerdown'); await page.waitForTimeout(700); }
      console.log('open after input in frame:', !!(await page.$('.sheet.hub.gdsports')));
      await page.waitForTimeout(3500);
      console.log('open after idle:', !!(await page.$('.sheet.hub.gdsports')));
      return;
    }
    await page.click('.sheet.hub.gdsports [data-hub-back]');
    await page.waitForSelector('.sheet.hub.gdsports', { state: 'detached' });
    console.log('back ->', await page.evaluate(() => !!document.querySelector('.scrim.in .sheet.hub.video')));
  } finally {
    await browser.close(); await app.close(); await mock.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
