'use strict';
// v2.9.196: the app-wide background picture (Settings > App Background): module checks, HTTP upload / serve / reset, and how it is applied
// (shared --app-bg, dark-navy scrim, nothing changes for Weather's skies or the idle wallpaper). Mock Home Assistant only; nothing on live.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { createAppBackground, MAX_PX } = require('../lib/app-background');
const { startStack } = require('./helpers');
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const { stack, FIRE, CHROME } = require('../tools/home-mock-shot');
const skip = !pw || !fs.existsSync(CHROME) ? 'playwright-core or Chrome is not available' : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sh-ab-'));
const JPG = fs.readFileSync(path.join(__dirname, 'fixtures', 'room-photo-480x300.jpg'));

function png(w, h) {
  const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 60 + ((x * 90) / w) | 0; raw[o + 1] = 90 + ((y * 80) / h) | 0; raw[o + 2] = 160; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const rawReq = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {}), ...headers } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const buf = Buffer.concat(c); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
  });
  r.on('error', reject);
  if (body) r.write(body);
  r.end();
});

test('module: save JPEG / PNG, replace with another type, refuse junk, SVG and oversize, reset', async () => {
  const dir = tmp();
  const ab = createAppBackground({ dataDir: dir });
  assert.deepEqual(ab.info(), { custom: false });
  const a = ab.save(JPG);
  assert.equal(a.ok, true);
  assert.equal(a.ext, 'jpg');
  assert.ok(fs.existsSync(path.join(dir, 'app-background', 'background.jpg')));
  await sleep(15);
  const b = ab.save(png(64, 40));
  assert.equal(b.ext, 'png');
  assert.notEqual(a.v, b.v, 'a new picture gets a new version (cache-busting)');
  assert.equal(fs.existsSync(path.join(dir, 'app-background', 'background.jpg')), false, 'the old JPEG is gone after a PNG replaces it');
  assert.equal(ab.save(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')).status, 415);
  assert.equal(ab.save(Buffer.from('nope')).status, 415);
  assert.equal(ab.save(Buffer.alloc(0)).status, 400);
  assert.equal(MAX_PX, 2560);
  assert.equal(ab.save(png(2561, 8)).status, 413, 'long side over 2560');
  assert.equal(ab.save(png(2560, 8)).ok, true, '2560 is allowed');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'app-background')).filter((n) => n.startsWith('.')), [], 'no temp files left');
  assert.equal(ab.reset().ok, true);
  assert.deepEqual(ab.info(), { custom: false });
  assert.equal(ab.reset().ok, true, 'resetting the default again is fine');
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false, 'settings.json is never written');
});

test('HTTP: default, upload, serve with a long cache and the bytes unchanged, refuse bad and cross-origin, reset', async () => {
  const dataDir = tmp();
  const s = await startStack({ dataDir });
  try {
    let r = await rawReq(s.port, 'GET', '/api/app-background');
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.custom, r.json.url], [false, '']);
    assert.equal((await rawReq(s.port, 'GET', '/api/app-background/background.jpg')).status, 404);
    r = await rawReq(s.port, 'PUT', '/api/app-background', JPG, { 'Content-Type': 'image/jpeg' });
    assert.equal(r.status, 200, r.buf.toString());
    assert.equal(r.json.custom, true);
    assert.match(r.json.url, /^\/api\/app-background\/background\.jpg\?v=[a-z0-9]+$/);
    assert.ok(fs.existsSync(path.join(dataDir, 'app-background', 'background.jpg')));
    const g = await rawReq(s.port, 'GET', r.json.url);
    assert.equal(g.status, 200);
    assert.equal(g.headers['content-type'], 'image/jpeg');
    assert.match(g.headers['cache-control'], /immutable/);
    assert.ok(g.buf.equals(JPG));
    r = await rawReq(s.port, 'GET', '/api/app-background');
    assert.equal(r.json.custom, true);
    assert.equal((await rawReq(s.port, 'PUT', '/api/app-background', Buffer.from('<svg/>'))).status, 415);
    assert.equal((await rawReq(s.port, 'PUT', '/api/app-background', JPG, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await rawReq(s.port, 'DELETE', '/api/app-background', null, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await rawReq(s.port, 'PUT', '/api/app-background', png(3000, 10))).status, 413);
    assert.equal((await rawReq(s.port, 'GET', '/api/app-background/background.gif')).status, 404);
    r = await rawReq(s.port, 'DELETE', '/api/app-background');
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.custom, r.json.url], [false, '']);
    assert.equal(fs.existsSync(path.join(dataDir, 'app-background', 'background.jpg')), false);
    assert.equal((await rawReq(s.port, 'GET', '/api/app-background/background.jpg')).status, 404);
  } finally { await s.close(); }
});

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });
const port = (s) => Number(new URL(s.url).port);

test('apply: gradient by default, picture under a navy scrim after an upload, gradient again after reset; Weather sky and idle wallpaper untouched', { skip }, async () => {
  const s = await stack();
  try {
    const page = await (await browser.newContext(FIRE)).newPage();
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-home') && document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(1500);
    const look = () => page.evaluate(() => {
      const bg = (sel) => (document.querySelector(sel) ? getComputedStyle(document.querySelector(sel)).backgroundImage : null);
      return { custom: document.documentElement.classList.contains('app-bg-custom'), root: bg('.cp-root'), wp: bg('.wp'), wps: document.querySelector('.wps') ? getComputedStyle(document.querySelector('.wps')).backgroundImage : null, inline: document.documentElement.style.getPropertyValue('--app-bg'), scrim: getComputedStyle(document.documentElement).getPropertyValue('--app-bg-scrim').trim() };
    });
    const d = await look();
    assert.equal(d.custom, false);
    assert.ok(!/url\(/.test(d.root), 'default: the blue gradient, no picture');
    assert.ok(/gradient/.test(d.root));
    assert.match(d.wp, /wallpaper-blur\.jpg/, 'idle wallpaper layer is unchanged');
    assert.ok(d.scrim.startsWith('linear-gradient'), 'the scrim token exists');
    const up = await rawReq(port(s), 'PUT', '/api/app-background', JPG, { 'Content-Type': 'image/jpeg' });
    assert.equal(up.status, 200);
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('app-bg-custom'));
    await sleep(800);
    const c = await look();
    assert.ok(/url\(.*\/api\/app-background\/background\.jpg\?v=/.test(c.root), 'the page backdrop is the picture');
    assert.ok(/gradient/.test(c.root), 'a navy scrim gradient sits over it');
    assert.match(c.inline, /var\(--app-bg-scrim\)/);
    assert.match(c.scrim, /rgba\(8, 18, 34/, 'the scrim is dark navy');
    assert.equal(c.wp, d.wp, 'idle wallpaper layer unchanged by the upload');
    assert.equal(c.wps, d.wps);
    await page.addStyleTag({ content: '#mpo, .mpo { display: none !important; }' });
    // a full page (Media hub) and the sidebar still read the same shared backdrop
    await page.click('nav.cp-nav [data-tab="media"]');
    await sleep(900);
    const media = await page.evaluate(() => ({ root: getComputedStyle(document.querySelector('.cp-root')).backgroundImage, side: getComputedStyle(document.querySelector('.cp-side')).backgroundColor }));
    assert.ok(/background\.jpg/.test(media.root));
    assert.match(media.side, /rgba\(34, 62, 96/);
    // Weather keeps its condition sky
    s.mock.setState('weather.forecast_home', { state: 'clear-night', attributes: { condition: 'clear-night' } });
    await page.click('nav.cp-nav [data-tab="more"]');
    await sleep(700);
    await page.click('[data-hub="weather"]');
    await page.waitForSelector('[data-wx-sky]', { timeout: 8000 });
    const sky = await page.evaluate(() => { const e = document.querySelector('[data-wx-sky]'); return { sky: e.dataset.sky, layers: [...e.querySelectorAll('.sky-l')].map((l) => getComputedStyle(l).backgroundImage) }; });
    assert.ok(sky.sky, 'the condition sky is there');
    assert.ok(sky.layers.every((l) => !/app-background/.test(l)), 'the sky layers are not the app background');
    const del = await rawReq(port(s), 'DELETE', '/api/app-background');
    assert.equal(del.status, 200);
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.cp-root'));
    await sleep(1200);
    const r = await look();
    assert.equal(r.custom, false);
    assert.ok(!/url\(/.test(r.root), 'after reset: the default gradient again');
  } finally { await s.close(); }
});

test('settings: thumbnail, tap to upload (shrunk to 2560), Reset to default only when set, no helper text', { skip }, async () => {
  const s = await stack();
  try {
    const page = await (await browser.newContext({ ...FIRE, viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(s.url + '/settings#background', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-ab-pick]');
    const first = await page.evaluate(() => ({ reset: !!document.querySelector('[data-ab-reset]'), nav: [...document.querySelectorAll('[data-nav]')].map((a) => a.textContent), title: document.querySelector('h1') && document.querySelector('h1').textContent, text: document.querySelector('#page').innerText.replace(/\s+/g, ' ').trim(), def: !!document.querySelector('.rp-img.ab-default'), bodyBg: getComputedStyle(document.body).backgroundImage }));
    assert.equal(first.reset, false);
    assert.ok(first.nav.includes('App Background') && first.nav.includes('Wallpaper'), 'a separate entry beside Wallpaper');
    assert.equal(first.title, 'App Background');
    assert.equal(first.text, 'App Background', 'only the label: no helper text');
    assert.equal(first.def, true, 'the thumbnail shows the default blue gradient');
    assert.ok(/gradient/.test(first.bodyBg) && !/url\(/.test(first.bodyBg), 'Settings is on the shared blue backdrop');
    const big = png(3200, 1800);
    const dir = tmp(); fs.writeFileSync(path.join(dir, 'big.png'), big);
    await page.setInputFiles('[data-ab-file]', path.join(dir, 'big.png'));
    await page.waitForSelector('[data-ab-reset]', { timeout: 15000 });
    const f = path.join(s.dataDir, 'app-background', 'background.jpg');
    assert.ok(fs.existsSync(f), 'stored as background.jpg');
    const { sniff } = require('../lib/app-logos');
    const info = sniff(fs.readFileSync(f));
    assert.equal(info.ext, 'jpg');
    assert.equal(Math.max(info.w, info.h), 2560, 'shrunk to 2560 on the long side');
    assert.equal(info.w, 2560);
    assert.equal(info.h, 1440);
    const applied = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('app-bg-custom'), body: getComputedStyle(document.body).backgroundImage, thumb: document.querySelector('.rp-img').style.backgroundImage }));
    assert.ok(applied.cls && /app-background\/background\.jpg\?v=/.test(applied.body), 'Settings itself picks the picture up');
    assert.match(applied.thumb, /app-background\/background\.jpg\?v=/);
    await page.click('[data-ab-reset]');
    await page.waitForFunction(() => !document.querySelector('[data-ab-reset]'));
    assert.equal(fs.existsSync(f), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('app-bg-custom')), false);
  } finally { await s.close(); }
});
