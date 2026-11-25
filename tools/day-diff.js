'use strict';
// Proves the daytime look did not change: renders the same 1280x800 Home from two source trees (each with its own
// server, a fixed clock, sun.sun above the horizon and fixed camera pictures) and compares the pixels.
//   node tools/day-diff.js <baseline-tree> [candidate-tree]     (candidate defaults to this repo)
const fs = require('fs');
const path = require('path');
const { loadPlaywright, launch } = require('./lib');

const OUT = process.env.OUT || path.join(__dirname, '..', 'shots', 'day-diff');
const WHEN = new Date('2026-11-20T11:54:00-05:00');
const still = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#5b6f5a"/><rect x="40" y="200" width="560" height="120" fill="#3c4a3b"/><circle cx="480" cy="90" r="40" fill="#d8d0b0"/><!--${'x'.repeat(400)}--></svg>`;

async function serve(root) {
  const { createApp } = require(path.join(root, 'lib', 'app'));
  const { startMockHa } = require(path.join(root, 'lib', 'mock-ha'));
  const { makeStateFixtures, withHomeCameras } = require(path.join(root, 'lib', 'state-fixture'));
  const base = makeStateFixtures();
  const { fx, cameraTypes } = withHomeCameras(base, { clear: 'both' });
  const cameras = {
    ...Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }])),
    ...Object.fromEntries(Object.keys(cameraTypes).map((id) => [id, { types: [], still: 'real' }])),
  };
  const mock = await startMockHa({ simulate: false, fixtures: fx, cameras });
  mock.setState('sun.sun', { state: 'above_horizon' });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { url: `http://127.0.0.1:${port}`, close: async () => { await app.close(); await mock.close(); } };
}

const SHEETS = [
  ['light-sheet', '.t[data-id="light.kitchen_table_light"]', '.sheet.light'],
  ['thermostat-sheet', '.t[data-id="climate.main_floor"]', '.sheet.climate'],
  ['camera-large', '.strip .cm[data-id="camera.front_door_fluent"]', '.sheet.camview'],
];

async function shoot(browser, root, tag) {
  const srv = await serve(root);
  const files = {};
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.route((u) => /^\/api\/camera\/[^/]+$/.test(u.pathname), (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: still }));
    await page.clock.setFixedTime(WHEN);
    await page.goto(srv.url);
    await page.waitForSelector('.t[data-id]');
    await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok').length === 4, null, { timeout: 10000 });
    await page.waitForTimeout(1500);
    files.mode = await page.evaluate(() => document.documentElement.dataset.mode || null);
    files.home = path.join(OUT, `${tag}-home.png`);
    await page.screenshot({ path: files.home });
    for (const [name, tap, sheet] of SHEETS) {
      await page.click(tap);
      await page.waitForSelector(sheet);
      await page.waitForTimeout(700);
      files[name] = path.join(OUT, `${tag}-${name}.png`);
      await page.screenshot({ path: files[name] });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.sheet', { state: 'detached' });
    }
    await ctx.close();
    return files;
  } finally { await srv.close(); }
}

async function diff(browser, a, b) {
  const b64 = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
  const page = await browser.newPage();
  const r = await page.evaluate(async ([x, y]) => {
    const load = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = src; });
    const px = async (src) => { const i = await load(src); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height); };
    const [p, q] = [await px(x), await px(y)];
    let n = 0; let max = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]), Math.abs(p.data[i + 3] - q.data[i + 3]));
      if (d) { n += 1; if (d > max) max = d; }
    }
    return { w: p.width, h: p.height, differing: n, max };
  }, [b64(a), b64(b)]);
  await page.close();
  return r;
}

(async () => {
  const baseRoot = path.resolve(process.argv[2] || '');
  const candRoot = path.resolve(process.argv[3] || path.join(__dirname, '..'));
  if (!process.argv[2]) { console.error('usage: node tools/day-diff.js <baseline-tree> [candidate-tree]'); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await launch(loadPlaywright());
  try {
    const A = await shoot(browser, baseRoot, 'baseline');
    const B = await shoot(browser, candRoot, 'candidate');
    const out = { baseline: baseRoot, candidate: candRoot, modeAttr: { baseline: A.mode, candidate: B.mode }, shots: {} };
    let bad = 0;
    for (const name of ['home', ...SHEETS.map((x) => x[0])]) {
      const r = await diff(browser, A[name], B[name]);
      out.shots[name] = { size: `${r.w}x${r.h}`, differingPixels: r.differing, maxChannelDelta: r.max, identicalFiles: fs.readFileSync(A[name]).equals(fs.readFileSync(B[name])) };
      bad += r.differing;
    }
    console.log(JSON.stringify(out, null, 1));
    process.exit(bad === 0 ? 0 : 1);
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
