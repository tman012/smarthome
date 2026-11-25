'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const pw = require('playwright-core');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const OUT = process.env.SHOT_DIR || '/workspace/design/smarthome/2026-11-24/whole-room';
const VIEW = { width: 1280, height: 800 };
const DESK = { width: 1440, height: 900 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stack({ dataDir } = {}) {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'sh-shot-wr-'));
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
    const room = await browser.newContext({ viewport: VIEW, timezoneId: 'America/New_York', locale: 'en-US' });
    const rp = await room.newPage();
    await rp.goto(`${s.url}/?room=kitchen`);
    await rp.waitForSelector('.gang[data-id="whole_room"]');
    await sleep(400);
    await rp.screenshot({ path: path.join(OUT, 'kitchen-whole-room.png'), type: 'png' });
    await room.close();

    const desk = await browser.newContext({ viewport: DESK, timezoneId: 'America/New_York', locale: 'en-US' });
    const sp = await desk.newPage();
    await sp.goto(`${s.url}/settings`);
    await sp.waitForSelector('#page [data-room]');
    await sleep(400);
    await sp.screenshot({ path: path.join(OUT, 'settings-rooms.png'), type: 'png' });

    const office = await sp.$('[data-room="office"] [data-room-on="office"]');
    if (office) {
      await office.click();
      await sp.waitForFunction(() => document.querySelector('[data-room="office"]') && document.querySelector('[data-room="office"]').classList.contains('is-off'));
      await sleep(200);
      await sp.screenshot({ path: path.join(OUT, 'settings-rooms-disabled.png'), type: 'png' });
    }
    await desk.close();
  } finally {
    await s.close();
    await browser.close();
  }
  console.log('shots written to', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
