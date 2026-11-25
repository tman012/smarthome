'use strict';
// Browser check of the camera tiles (in the Cameras popup) on the live shape (Google Nest, WebRTC only, placeholder still).
// The fixture server plays HA; the page gets a stand-in RTCPeerConnection that answers with canvas frames,
// so the real signaling relay, <video> element and tile states are exercised end to end.
//   node tools/camera-check.js   (needs playwright-core and CHROME_PATH, see README)
const assert = require('assert/strict');
const { loadPlaywright, startFixtureServer, launch, FAKE_RTC } = require('./lib');

const CAMS = ['camera.emmas_room_camera', 'camera.mikey_cam'];
const STRIP = CAMS.map((id) => `.strip .cm[data-id="${id}"]`).join(', ');

const openCams = async (page) => {
  await page.waitForSelector('.gang[data-id]');
  await page.click('#homeBtn');
  await page.click('[data-pill="cameras"]');
  await page.waitForSelector('.sheet.cams .strip .cm');
};

(async () => {
  const pw = loadPlaywright();
  const srv = await startFixtureServer(0, { HA_MOCK_CAMERAS: 'nest' });
  const browser = await launch(pw);
  let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const streams = async () => (await (await fetch(`${srv.url}/api/health`)).json()).streams;
  const bodies = [];

  try {
    // 1. No WebRTC in the browser: the placeholder PNG is never shown as Live.
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript(() => { window.RTCPeerConnection = undefined; });
      const page = await ctx.newPage();
      await page.goto(srv.url);
      await openCams(page);
      await page.waitForFunction(() => document.querySelectorAll('.strip .cm.nocam').length === 2, null, { timeout: 12000 });
      const st = await page.$$eval(STRIP, (c) => c.map((e) => [e.classList.contains('ok'), getComputedStyle(e.querySelector('.tm')).visibility, getComputedStyle(e.querySelector('.off')).display, !!e.querySelector('img').getAttribute('src')]));
      assert.deepEqual(st, [[false, 'hidden', 'grid', false], [false, 'hidden', 'grid', false]]);
      await ctx.close();
      ok('without WebRTC the Nest tiles keep the placeholder: no Live label, no placeholder image');
    }

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(FAKE_RTC);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', async (r) => { try { bodies.push(await r.text()); } catch { /* streaming or binary */ } });
    await page.goto(srv.url);
    await openCams(page);

    // 2. Both tiles go live on real video frames.
    await page.waitForFunction(() => [...document.querySelectorAll('.strip .cm')].filter((e) => e.classList.contains('ok') && e.classList.contains('vid')).length === 2, null, { timeout: 12000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.strip .cm.vid video')].every((v) => v.readyState >= 2 && v.videoWidth === 640 && !v.paused), null, { timeout: 8000 });
    const tiles = await page.$$eval(STRIP, (c) => c.map((e) => {
      const v = e.querySelector('video'); const r = e.getBoundingClientRect(); const vr = v.getBoundingClientRect();
      const cs = getComputedStyle(v);
      return {
        label: getComputedStyle(e.querySelector('.tm')).visibility, text: e.querySelector('.tm').textContent, img: getComputedStyle(e.querySelector('img')).opacity,
        muted: v.muted, inline: v.hasAttribute('playsinline'), auto: v.autoplay, controls: v.controls, fit: cs.objectFit,
        fills: Math.abs(r.width - vr.width) < 1 && Math.abs(r.height - vr.height) < 1, icon: getComputedStyle(e.querySelector('.off')).display,
      };
    }));
    for (const t of tiles) {
      assert.deepEqual(t, { label: 'visible', text: 'Live', img: '0', muted: true, inline: true, auto: true, controls: false, fit: 'cover', fills: true, icon: 'none' });
    }
    assert.equal(await streams(), 2);
    ok('both Nest tiles play WebRTC video: muted, inline, autoplay, no controls, filling the tile, Live label shown');
    await page.screenshot({ path: process.env.SHOT || '/tmp/camera-check-live.png' });

    // 3. Closing the popup closes the streams; opening it again reconnects them.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__pcs.every((p) => p.closed), null, { timeout: 6000 });
    for (let i = 0; i < 30 && (await streams()) !== 0; i++) await sleep(100);
    assert.equal(await streams(), 0, 'HA sessions closed with the popup');
    await page.click('#homeBtn');
    await page.click('[data-pill="cameras"]');
    await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok.vid').length === 2, null, { timeout: 10000 });
    ok('closing the Cameras popup closes the streams, opening it again reconnects them');

    // 4. A hidden page stops them too.
    const before = await page.evaluate(() => window.__pcs.length);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => window.__pcs.every((p) => p.closed), null, { timeout: 4000 });
    for (let i = 0; i < 30 && (await streams()) !== 0; i++) await sleep(100);
    assert.equal(await streams(), 0);
    const dark = await page.$$eval(STRIP, (c) => c.map((e) => [e.classList.contains('ok'), e.querySelector('video').srcObject === null]));
    assert.deepEqual(dark, [[false, true], [false, true]]);
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok.vid').length === 2, null, { timeout: 10000 });
    assert.ok((await page.evaluate(() => window.__pcs.length)) > before);
    ok('a hidden page stops the streams and a visible page starts them again');

    // 5. Never any token in anything the browser received or in the page itself.
    const all = bodies.join('\n') + (await page.content());
    for (const bad of ['mock-token', 'access_token', 'fixtureaccess', 'camera_proxy', 'mocktok']) assert.ok(!all.includes(bad), `${bad} reached the browser`);
    ok('no token, access token or HA camera URL reached the browser');

    assert.deepEqual(errors, []);
    ok('no console or page errors');
    await ctx.close();
  } finally { await browser.close(); srv.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
