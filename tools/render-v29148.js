'use strict';
// Fire-tablet (1280x800 / 853x533 @1.5x) preview for v2.9.148: the More hub
// as a 2x2 of large artwork cards with centered text and no icons.
const fs = require('fs');
const path = require('path');
const os = require('os');
const pw = require('playwright-core');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const OUT = process.argv[2] || '/workspace/design/smarthome-v29148-preview';
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

async function shot(page, name) {
  const f = path.join(OUT, name);
  await page.screenshot({ path: f });
  console.log('wrote', f, fs.statSync(f).size, 'bytes');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29148-rend-'));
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
  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="tvs"]');
  await page.waitForTimeout(900);
  await shot(page, 'preview-more.png');
  const more = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.cp-morehub .cp-mcard')].map((el) => {
      const r = el.getBoundingClientRect();
      const im = el.querySelector('.cp-mcard-img');
      const b = el.querySelector('b');
      const bb = b ? b.getBoundingClientRect() : null;
      return {
        key: el.dataset.hub,
        label: (b && b.textContent) || '',
        img: im ? getComputedStyle(im).backgroundImage : '',
        svg: el.querySelectorAll('svg').length,
        w: +r.width.toFixed(1), h: +r.height.toFixed(1),
        t: +r.top.toFixed(1), b: +r.bottom.toFixed(1),
        textDx: bb ? +((bb.left + bb.width / 2) - (r.left + r.width / 2)).toFixed(1) : null,
        textDy: bb ? +((bb.top + bb.height / 2) - (r.top + r.height / 2)).toFixed(1) : null,
      };
    });
    return {
      heading: !!document.querySelector('.cp-main h1, .cp-main .cp-title'),
      labels: cards.map((c) => c.label),
      svgs: cards.reduce((n, c) => n + c.svg, 0),
      cards,
    };
  });
  console.log('more', JSON.stringify(more, null, 2));
  console.log('errors', JSON.stringify(errors));
  await browser.close();
  await app.close();
  await mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
