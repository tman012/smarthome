'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-24/room-view';
const VIEW = { width: 1280, height: 800 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-shot-rv-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, dataDir: dir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, dir, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`${s.url}/?room=kitchen`);
    await page.waitForSelector('.gang[data-id]');
    await sleep(400);
    const nav = await page.evaluate(() => ({
      menu: !!document.querySelector('#homeBtn') && document.querySelector('#homeBtn').getClientRects().length > 0,
      home: !!document.querySelector('#hb') && document.querySelector('#hb').getClientRects().length > 0,
    }));
    if (nav.menu || nav.home) throw new Error(`nav still visible: ${JSON.stringify(nav)}`);
    await page.screenshot({ path: path.join(OUT, 'kitchen-room-no-nav.png'), type: 'png' });
    await ctx.close();
  } finally {
    await s.close();
    await browser.close();
  }
  console.log('shots written to', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
