'use strict';
// Fire-tablet (1280x800 / 853x533 @1.5x) previews for v2.9.147:
// bigger main Lights room cards, text-only Media hub buttons, and the Family Room
// TV remote fitting beside the glass sidebar.
const fs = require('fs');
const path = require('path');
const os = require('os');
const pw = require('playwright-core');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const OUT = process.argv[2] || '/workspace/design/smarthome-v29147-preview';
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

async function shot(page, name) {
  const f = path.join(OUT, name);
  await page.screenshot({ path: f });
  console.log('wrote', f, fs.statSync(f).size, 'bytes');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29147-rend-'));
  fs.copyFileSync(path.join(__dirname, '../test/v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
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
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await page.waitForTimeout(800);
  await shot(page, 'preview-lights-bigger.png');
  const lights = await page.evaluate(() => {
    const u = Math.min(innerWidth / 1280, innerHeight / 800);
    const rooms = [...document.querySelectorAll('.cp-room')].slice(0, 6).map((el) => {
      const r = el.getBoundingClientRect();
      return { name: (el.querySelector('.cp-room-name') || {}).textContent, t: +r.top.toFixed(1), h: +r.height.toFixed(1), w: +r.width.toFixed(1), b: +r.bottom.toFixed(1) };
    });
    return { u: +u.toFixed(4), firstTop: rooms[0] && rooms[0].t, wantTop: +(56 * u).toFixed(1), rooms };
  });
  console.log('lights', JSON.stringify(lights));

  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mhub .cp-mcard');
  await page.waitForTimeout(700);
  await shot(page, 'preview-media.png');
  const media = await page.evaluate(() => ({
    labels: [...document.querySelectorAll('.cp-mcard b')].map((b) => b.textContent),
    svgs: document.querySelectorAll('.cp-mcard svg').length,
  }));
  console.log('media', JSON.stringify(media));

  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-mcard[data-hub="tvs"]');
  await page.click('.cp-mcard[data-hub="tvs"]');
  await page.waitForSelector('.sheet.hub.tvs .tvc-grid .tvc');
  await page.waitForTimeout(400);
  const fam = await page.$('.tvc[data-room="family_room"]');
  if (fam) await fam.click();
  else await page.click('.tvc');
  await page.waitForSelector('.sheet.hub.tvr .tvr-remote');
  await page.waitForTimeout(900);
  await shot(page, 'preview-tv-remote.png');
  const tv = await page.evaluate(() => {
    const bx = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), r: +r.right.toFixed(1), t: +r.top.toFixed(1), b: +r.bottom.toFixed(1) }; };
    return {
      panel: bx(document.querySelector('.tvr-remote')),
      dpad: bx(document.querySelector('.tvr-dpad')),
      right: bx(document.querySelector('.tvr-ar.right')),
      apps: [...document.querySelectorAll('.tvr-app')].map((el) => ({ t: (el.textContent || '').trim(), ...bx(el) })),
      vw: innerWidth,
    };
  });
  console.log('tv-remote', JSON.stringify(tv));
  console.log('errors', JSON.stringify(errors));
  await browser.close();
  await app.close();
  await mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
