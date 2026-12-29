'use strict';
// v2.9.277: the phone app's Cameras page and its 3D Printer page (the P1S app), in a real browser against this server's real /api/p1s.
// Only the P1S monitor is a fake: no command here can reach a printer.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { startFakeP1s } = require('./fake-p1s');
const { makeStateFixtures, withHomeCameras, withSecurity, withLiveShape } = require('../lib/state-fixture');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };
let fake; let mockHa; let app; let base; let browser; let ctx; let page;
const errors = [];

before(async () => {
  if (skip) return;
  fake = await startFakeP1s({ frameMs: 100 });
  const { fx, cameraTypes } = withHomeCameras(makeStateFixtures(), { clear: 'both' });
  mockHa = await startMockHa({ simulate: false, fixtures: withLiveShape(withSecurity(fx, 'both')), cameras: cameraTypes });
  app = createApp({ haUrl: mockHa.url, haToken: mockHa.token, mock: true, log: quiet, p1sUrl: fake.url });
  app.start();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.server.address().port}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.grantPermissions(['notifications'], { origin: base });
  await ctx.addInitScript(() => { // no push service in a test browser: a stand-in for the browser's own sign-up, per worker
    const subs = new Map();
    const make = (scope, key) => ({ endpoint: `https://push.example/${encodeURIComponent(scope)}`, options: { applicationServerKey: key },
      toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }; }, async unsubscribe() { subs.delete(scope); return true; } });
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { get() { const { scope } = this; return {
      getSubscription: async () => subs.get(scope) || null,
      subscribe: async (o) => { subs.set(scope, make(scope, o.applicationServerKey)); return subs.get(scope); } }; } });
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
  });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/mobile#home`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__shMobile);
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
  if (mockHa) await mockHa.close();
  if (fake) await fake.close();
});
beforeEach(() => { if (fake) { fake.set('printing'); fake.commands.length = 0; fake.camDown = false; fake.refuse = false; } });

const go = (...a) => page.evaluate((x) => window.__shMobile.go(...x), a);
const text = (q) => page.locator(q).innerText();
const has = (q, re) => page.waitForFunction(([s, r]) => { const e = document.querySelector(s); return e && new RegExp(r).test(e.innerText); }, [q, re.source]);
const openPrinter = async () => { await go('home'); await go('smarthome', 'printer'); await page.waitForSelector('.px-job-tx h2'); };
const pullDown = () => page.evaluate(async () => { // a finger from the header down
  const el = [...document.querySelectorAll('.m-page')].pop(); const on = el.querySelector('.m-top, .px-bar');
  const ev = (type, y) => { const t = new Touch({ identifier: 1, target: on, clientX: 195, clientY: y }); on.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
  ev('touchstart', 80); ev('touchmove', 120); ev('touchmove', 300); ev('touchend', 300);
});
const until = async (fn, what) => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 40)); } assert.fail(what); };

test('Cameras asks Security or 3D Printer, each with its live picture and state, and each opens and comes back', { skip }, async () => {
  await go('home');
  await page.locator('.hm-nav [data-sub="cameras"]').click();
  await has('[data-pick="printer"]', /3D Printer\s+Printing · 42%/);
  await has('[data-pick="security"]', /Security\s+\S+/);
  await page.waitForFunction(() => document.querySelector('[data-pick="printer"] img').naturalWidth > 0);
  await page.locator('[data-pick="security"]').click();
  await page.waitForSelector('[data-sec]');
  assert.equal(await page.evaluate(() => location.hash), '#smarthome/security');
  await pullDown();
  await page.waitForFunction(() => location.hash === '#smarthome/cameras');
  await page.locator('[data-pick="printer"]').click();
  await page.waitForSelector('[data-px]');
  await pullDown();
  await page.waitForFunction(() => location.hash === '#smarthome/cameras' && document.querySelectorAll('.m-page').length === 1);
  await page.waitForSelector('[data-cam-pick]');
  await pullDown();
  await page.waitForFunction(() => location.hash === '#home' && !document.querySelector('.m-page'));
  await until(() => fake.streamsOpen === 0, 'the stream is closed on leaving');
});

test('3D Printer shows everything the P1S app does', { skip }, async () => {
  await openPrinter();
  await has('[data-px-name]', /Test Printer/);
  assert.match(await text('[data-px-state]'), /Printing/);
  const job = await text('[data-px-job]');
  assert.match(job, /Blue_remote_chamfered[\s\S]*Plate 25 · 0\.16mm High Quality[\s\S]*42%\s*Printing[\s\S]*Elapsed (59m|1h 0m)\s+Layer 33 \/ 78\s+Remaining 1h 12m\s+Done /);
  assert.equal(await page.locator('[data-px-cmd="pause"]').getAttribute('aria-label'), 'Pause');
  assert.match(await text('[data-px-rig]'), /Hotend\s+220° \/ 220°\s+Filament\s+A1 · PLA\s+Chamber fan\s+80%\s+Heatbed\s+55° \/ 55°/);
  await page.waitForFunction(() => document.querySelector('.px-machine img').naturalWidth === 489);
  assert.equal(await page.locator('[data-px-lines] path').count(), 4);
  assert.match(await text('.px-amsbar'), /AMS\s+20%/);
  assert.match(await text('.px-tiles'), /Speed\s+Standard\s+Heatbed\s+55° \/ 55°\s+Fans\s+50% · 80%\s+Light\s+On\s+Build plate\s+Smooth PEI\s+Alerts\s+Off/);
  for (const width of [390, 360]) for (const q of ['.px-call b', '.px-call > small', '.px-tile b', '.px-tile small', '.px-run > div']) { await page.setViewportSize({ width, height: 844 }); assert.deepEqual(await page.locator(q).evaluateAll((els) => els.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.innerText)), [], `${q} is cut off at ${width}`); }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.match(await text('[data-px-ams]'), /A1\s+PLA 72%\s+A2\s+PLA\s+A3\s+PLA\s+A4\s+PLA/);
  assert.equal(await page.locator('.px-slot.on').count(), 1);
  assert.match(await text('[data-px-fil]'), /PLA · A1 · 43 g · 72% left/);
  assert.match(await text('.px-foot'), /Printer connected\s+(just now|\ds ago)/);
  await page.waitForFunction(() => !document.querySelector('[data-px-live]').classList.contains('off') && document.querySelector('[data-px-img]').naturalWidth > 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
});

test('home state changes do not restart the camera, and the camera stays in view while the details scroll', { skip }, async () => {
  await openPrinter();
  await until(() => fake.streamsOpen === 1, 'one stream');
  const total = fake.streamsTotal;
  await page.evaluate(() => { document.querySelector('[data-px]').mark = 1; });
  for (let i = 0; i < 5; i++) { await page.evaluate(() => { window.__shMobile.ctx.closeSheet(); window.__shMobile.go('smarthome', 'printer'); }); }
  assert.equal(await page.evaluate(() => document.querySelector('[data-px]').mark), 1);
  assert.equal(fake.streamsTotal, total);
  await page.evaluate(() => { document.querySelector('.m-page-body').scrollTop = 400; });
  await page.waitForTimeout(100);
  const at = await page.evaluate(() => ({ y: document.querySelector('.m-page-body').scrollTop, head: document.querySelector('.px-head').getBoundingClientRect().y - document.querySelector('.m-page-body').getBoundingClientRect().y }));
  assert.ok(at.y > 100 && Math.abs(at.head) < 1.5, JSON.stringify(at));
});

test('Pause, Resume, Stop (asked first) and the light reach the printer and the page follows', { skip }, async () => {
  await openPrinter();
  await page.locator('[data-px-cmd="pause"]').click();
  await page.locator('[data-px-cmd="resume"]').waitFor();
  assert.match(await text('[data-px-state]'), /Paused/);
  await page.locator('[data-px-cmd="resume"]').click();
  await page.locator('[data-px-cmd="pause"]').waitFor();
  await page.locator('[data-px-light]').click();
  await has('[data-px-light-t]', /Off/);
  await until(() => fake.status.lightsOn === false, 'light off');
  await page.locator('[data-px-light]').click();
  await until(() => fake.status.lightsOn === true, 'light on again');
  page.once('dialog', (d) => d.dismiss());
  await page.locator('[data-px-cmd="stop"]').click();
  assert.deepEqual(fake.commands.map((c) => c.action), ['pause', 'resume', 'light_off', 'light_on'], 'Cancel sends nothing');
  page.once('dialog', (d) => d.accept());
  await page.locator('[data-px-cmd="stop"]').click();
  await has('[data-px-job]', /No active print job/);
  assert.equal(fake.commands.at(-1).action, 'stop');
});

test('Speed, the heatbed and the fans are set from their sheets, and a printer that refuses says so', { skip }, async () => {
  await openPrinter();
  const sent = () => fake.commands.map(({ headers, ...c }) => c);
  await page.locator('[data-px-open="speed"]').click();
  await page.waitForSelector('.px-opts [aria-checked="true"][data-v="2"]');
  assert.match(await text('.px-warn'), /running/);
  await page.locator('.px-opts [data-v="3"]').click();
  await has('[data-px-speed]', /Sport/);
  await page.locator('[data-px-open="bed"]').click();
  await page.locator('.px-step [data-by="5"]').click();
  await has('[data-to]', /60°C/);
  assert.equal(sent().length, 1, 'nothing is sent before Set');
  await page.locator('[data-set]').click();
  await has('[data-px-bed2]', /\/ 60°/);
  await page.locator('[data-px-open="fans"]').click();
  await page.locator('[data-fan="aux"]').fill('30');
  await until(() => sent().length === 3, 'the fan was sent');
  assert.deepEqual(sent(), [{ action: 'speed', value: 3 }, { action: 'bed_temp', value: 60 }, { action: 'fan', value: 30, fan: 'aux' }]);
  await has('[data-px-fans]', /50% · 30% · 80%/);
  fake.refuse = true;
  await page.locator('[data-fan="aux"]').fill('90');
  await page.waitForFunction(() => /Developer Mode/.test(document.body.innerText) && document.querySelector('[data-fan="aux"]').value === '30');
  await page.evaluate(() => window.__shMobile.ctx.closeSheet());
});

test('idle, finished, failed and offline', { skip }, async () => {
  await openPrinter();
  fake.set('finished');
  await has('[data-px-job]', /100%[\s\S]*Finished/);
  assert.equal(await page.locator('[data-px-cmd]').count(), 0);
  fake.set('failed');
  await has('[data-px-state]', /Failed/);
  fake.set('idle');
  await has('[data-px-job]', /No active print job/);
  fake.set('offline');
  await has('[data-px-state]', /Offline/);
  await has('[data-px-conn]', /Waiting for the printer/);
  assert.equal(await page.locator('[data-px-light]').isDisabled(), true);
  assert.equal(await page.locator('[data-px-open]:not([disabled])').count(), 0);
});

test('full screen borrows the same stream: double-tap zooms, pulling down or the X closes; the plate picture opens the same way', { skip }, async () => {
  await openPrinter();
  await page.waitForFunction(() => document.querySelector('[data-px-img]').naturalWidth > 1);
  const total = fake.streamsTotal;
  await page.locator('[data-px-cam]').click();
  await page.waitForSelector('.px-full .px-img');
  await page.touchscreen.tap(195, 420); await page.touchscreen.tap(195, 420);
  await page.waitForFunction(() => /scale\(2\.5\)/.test(document.querySelector('.px-full .px-img').style.transform));
  await page.touchscreen.tap(195, 420); await page.touchscreen.tap(195, 420);
  await page.waitForFunction(() => !document.querySelector('.px-full .px-img').style.transform);
  await page.evaluate(() => {
    const s = document.querySelector('.px-full-slot');
    const ev = (t, y) => s.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', clientX: 195, clientY: y }));
    ev('pointerdown', 300); ev('pointermove', 360); ev('pointermove', 460); ev('pointerup', 460);
  });
  await page.waitForFunction(() => !document.querySelector('.px-full') && document.querySelector('[data-px-cam] [data-px-img]'));
  assert.equal(fake.streamsTotal, total, 'never a second stream');
  await page.waitForSelector('[data-px-plate] img');
  await page.locator('[data-px-plate]').click();
  await page.waitForSelector('.px-full.plate .px-img');
  await page.locator('.px-full-x').click();
  assert.equal(await page.locator('.px-full').count(), 0);
});

test('when the live stream fails the camera goes on with stills', { skip }, async () => {
  fake.camDown = true;
  const n = fake.snaps;
  await openPrinter();
  await page.waitForFunction(() => !document.querySelector('[data-px-live]').classList.contains('off') && document.querySelector('[data-px-img]').src.startsWith('blob:'), null, { timeout: 20000 });
  await until(() => fake.snaps > n + 3, 'stills keep coming');
});

test('notifications sign this phone up with the P1S app through a worker of their own, and off again', { skip }, async () => {
  await openPrinter();
  const sw = page.locator('[data-px-push]');
  await page.waitForFunction(() => !document.querySelector('[data-px-push]').disabled);
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  await sw.click();
  await until(() => fake.subs.length === 1, 'signed up');
  assert.match(fake.subs[0].endpoint, /printer-push/);
  assert.deepEqual((await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname))).sort(), ['/', '/printer-push/']);
  fake.subs = []; // the P1S app lost it
  await openPrinter();
  await until(() => fake.subs.length === 1, 'signed up again by itself');
  await page.waitForFunction(() => { const b = document.querySelector('[data-px-push]'); return b.classList.contains('on') && !b.disabled; });
  await sw.click();
  await until(() => fake.subs.length === 0, 'signed off');
  // the worker's notification opens this page
  await go('home');
  await page.evaluate(async () => {
    await (await caches.open('smarthome-link-v1')).put('/link', new Response(JSON.stringify({ page: 'printer', at: Date.now() })));
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'push-tap' } }));
  });
  await page.waitForSelector('[data-px]');
  assert.deepEqual(errors, []);
});

test('Security: camera pictures, full screen, and locks and the alarm that really send (a second tap, or the code)', { skip }, async () => {
  await go('home'); await go('smarthome', 'security');
  await page.locator('[data-sec] [data-cam]').last().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-sec] .cam-media img')].some((i) => i.naturalWidth > 0));
  const calls = () => mockHa.calls.filter((c) => /^(lock|alarm_control_panel)$/.test(c.domain));
  const n = calls().length;
  const lock = page.locator('[data-sec-act="lock.back_door|lock"]');
  await lock.click();
  assert.equal(await lock.innerText(), 'Tap to Confirm');
  assert.equal(calls().length, n, 'one tap sends nothing');
  await lock.click();
  await until(() => calls().length === n + 1, 'the lock was sent');
  assert.deepEqual([calls().at(-1).domain, calls().at(-1).service], ['lock', 'lock']);
  await page.locator('[data-sec-act="alarm_control_panel.home_alarm|arm_home"]').click();
  await page.locator('.px-code input').fill('1234');
  await page.locator('.px-code button').click();
  await until(() => calls().length === n + 2, 'the alarm was sent');
  assert.match(JSON.stringify(calls().at(-1)), /1234/);
  await page.waitForFunction(() => !document.querySelector('.px-code'));
  await page.locator('[data-sec] [data-cam]').first().click();
  await page.waitForSelector('.px-full .cam-media');
  assert.match(await text('.px-full-cap'), /\S+/);
  await page.locator('.px-full-x').click();
  assert.equal(await page.locator('.px-full').count(), 0);
  assert.equal(await page.locator('[data-sec] [data-cam]').first().locator('.cam-media').count(), 1);
  assert.deepEqual(errors, []);
});

test('/api/p1s/push takes only a real sign-up from this site', { skip }, async () => {
  const post = (p, body, headers = {}) => fetch(`${base}/api/p1s/push/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const keys = { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) };
  assert.equal((await post('subscribe', { endpoint: 'http://x', keys })).status, 400);
  assert.equal((await post('subscribe', { endpoint: 'https://x', keys: {} })).status, 400);
  assert.equal((await post('subscribe', { endpoint: 'https://x', keys }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/p1s/push/subscribe`)).status, 405);
  assert.equal(fake.subs.length, 0);
});

test('Home: every camera is in the row, and one off to the side loads when it is scrolled to', { skip }, async () => {
  await go('home');
  await page.locator('.hm-cams').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.hm-cam img').naturalWidth > 0);
  const row = () => page.evaluate(() => [...document.querySelectorAll('.hm-cam')].map((c) => !!c.querySelector('img').src || c.querySelector('.cam-media').classList.contains('vid')));
  const a = await row();
  assert.ok(a.length > 2 && !a.at(-1), JSON.stringify(a));
  await page.evaluate(() => { const r = document.querySelector('.hm-cams'); r.scrollLeft = r.scrollWidth; });
  await page.waitForFunction(() => { const c = [...document.querySelectorAll('.hm-cam')].pop(); return c.querySelector('img').src || !c.querySelector('.cam-live').hidden; });
  assert.deepEqual(errors, []);
});
