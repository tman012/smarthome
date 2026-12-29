'use strict';
// v2.9.307: Settings, Cameras: any camera entity can be added, ordered and removed. Mock Home Assistant.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('a camera is added, moved and removed, and the app follows', { skip }, async () => {
  const { fx } = F.withHomeCameras(F.withLiveShape(F.makeStateFixtures()));
  fx.states.push({ entity_id: 'camera.garage_cam', state: 'idle', attributes: { friendly_name: 'Garage Cam', supported_features: 2 } });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-cams-'));
  const s = await startStack({ mockOptions: { fixtures: fx }, appOptions: { dataDir, seedSettings: true } });
  try {
    const saved = async (ok) => { let c; for (let i = 0; i < 80; i += 1) { c = (await s.req({ path: '/api/settings' })).json.settings.cameras; if (ok(c)) return c; await new Promise((r) => setTimeout(r, 50)); } return assert.fail(JSON.stringify(c)); };
    await saved((c) => c.seeded);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${s.port}/settings#cameras`);
    const ids = () => page.$$eval('[data-cam-item]', (x) => x.map((y) => y.dataset.camItem));
    await page.waitForSelector('[data-cam-item]');
    const first = await ids();
    assert.ok(first.length && !first.includes('camera.garage_cam'));
    const add = async () => {
      await page.click('[data-pick-open]');
      assert.ok((await page.$$eval('[data-pick-add]', (x) => x.map((y) => y.dataset.pickAdd))).every((x) => x.startsWith('camera.')), 'only cameras to pick from');
      await page.fill('[data-pick-q]', 'garage');
      await page.click('[data-pick-add="camera.garage_cam"]');
    };
    await add();
    assert.deepEqual(await ids(), [...first, 'camera.garage_cam']);
    const shown = (c) => c.order.filter((x) => !c.hidden.includes(x));
    await saved((c) => shown(c).at(-1) === 'camera.garage_cam');
    await page.click('[data-move="cam"][data-id="camera.garage_cam"][data-dir="-1"]');
    await saved((c) => shown(c).at(-2) === 'camera.garage_cam');
    await page.click(`[data-remove][data-list="cam"][data-eid="${first[0]}"]`);
    await saved((c) => !shown(c).includes(first[0]));
    await page.reload();
    await page.waitForSelector('[data-cam-item]');
    assert.ok(!(await ids()).includes(first[0]) && (await ids()).includes('camera.garage_cam'));
    // the phone's Home shows it, by its name
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })).newPage();
    await phone.goto(`http://127.0.0.1:${s.port}/mobile#home`, { waitUntil: 'domcontentloaded' });
    await phone.waitForSelector('[data-hm-cams] [data-cam="camera.garage_cam"]', { state: 'attached', timeout: 8000 });
    assert.equal(await phone.locator(`[data-hm-cams] [data-cam="${first[0]}"]`).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await s.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
