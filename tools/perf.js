'use strict';
// Low-end performance harness: Chrome at 6x CPU throttling against the fixture server (HA_MOCK, mock Spotify, fake WebRTC
// cameras). Nothing real is contacted.
//   node tools/perf.js --label after --out /tmp/after.json [--runs 3]
//   node tools/perf.js --compare /tmp/before.json /tmp/after.json
// Run it from a checkout of the version being measured (it starts that checkout's server.js).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { loadPlaywright, startFixtureServer, launch, FAKE_RTC } = require('./lib');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))] : null; };
const r1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

const VIEWPORTS = [{ name: '1280x800', width: 1280, height: 800 }, { name: '800x1280', width: 800, height: 1280 }];
const THROTTLE = 6;

// Page side: long tasks, first-tiles time, the pressed state of the element under a finger, and the frames of a popup opening.
const INIT = () => {
  window.__lt = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch { /* no long task support */ }
  const mo = new MutationObserver(() => { if (window.__tiles === undefined && document.querySelector('.t[data-id]')) { window.__tiles = performance.now(); } });
  mo.observe(document, { childList: true, subtree: true });
  const scaleOf = (el) => { const t = getComputedStyle(el).transform; if (!t || t === 'none') return 1; const m = t.match(/matrix\(([^)]+)\)/); return m ? Number(m[1].split(',')[0]) : 1; };
  window.__press = null;
  document.addEventListener('pointerdown', (e) => {
    if (!window.__armPress) return;
    window.__armPress = false;
    const el = e.target.closest('.t[data-id], .pl[data-pill]');
    const t0 = e.timeStamp;
    let frames = 0;
    const tick = (now) => {
      frames += 1;
      if (el && scaleOf(el) <= 0.985) { window.__press = { ms: now - t0, frames }; return; }
      if (now - t0 > 700) { window.__press = { ms: null, frames }; return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, true);
  window.__popup = null;
  document.addEventListener('pointerup', (e) => {
    if (!window.__armPopup) return;
    window.__armPopup = false;
    const t1 = e.timeStamp;
    let first = null; let full = null; let last = performance.now();
    const frames = [];
    const tick = (now) => {
      frames.push(now - last); last = now;
      const scrim = document.querySelector('.scrim');
      const sheet = scrim && scrim.querySelector('.sheet');
      if (sheet && sheet.offsetHeight > 0 && sheet.childElementCount > 0) {
        const o = Number(getComputedStyle(scrim).opacity);
        if (first === null && o > 0.02) first = now - t1;
        if (full === null && o >= 0.99 && scaleOf(sheet) >= 0.995) full = now - t1;
      }
      if (now - t1 < 900) requestAnimationFrame(tick); else window.__popup = { first, full, frames };
    };
    requestAnimationFrame(tick);
  }, true);
};

async function center(page, sel) {
  const b = await page.$eval(sel, (e) => { e.scrollIntoView({ inline: 'center', block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  return b;
}

async function touch(cdp, x, y, hold) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(hold);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function metrics(cdp) {
  const { metrics: m } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(m.map((x) => [x.name, x.value]));
}

function chromePid() {
  for (const n of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const st = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      if (ppid === process.pid && /chrome/i.test(fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'))) return Number(n);
    } catch { /* process went away */ }
  }
  throw new Error('chrome process not found');
}

// CPU seconds used so far by Chrome and every process it started (renderer, GPU, utility), read from /proc.
function treeCpuSeconds(rootPid) {
  const procs = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map((n) => {
    try { const st = fs.readFileSync(`/proc/${n}/stat`, 'utf8'); const f = st.slice(st.lastIndexOf(')') + 2).split(' '); return { pid: Number(n), ppid: Number(f[1]), t: Number(f[11]) + Number(f[12]) }; } catch { return null; }
  }).filter(Boolean);
  const mine = new Set([rootPid]);
  for (let grew = true; grew;) { grew = false; for (const p of procs) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; } }
  return procs.filter((p) => mine.has(p.pid)).reduce((n, p) => n + p.t, 0) / 100;
}

async function idleCpu(cdp, ms, pid) {
  const a = await metrics(cdp);
  const ta = treeCpuSeconds(pid);
  await sleep(ms);
  const b = await metrics(cdp);
  const tb = treeCpuSeconds(pid);
  const d = (k) => (b[k] - a[k]) / (ms / 1000) * 100;
  return { cpu: r1(d('TaskDuration')), script: r1(d('ScriptDuration')), layout: r1(d('LayoutDuration') + d('RecalcStyleDuration')), all: r1((tb - ta) / (ms / 1000) * 100) };
}

async function measureViewport(browser, vp) {
  const pid = chromePid();
  const srv = await startFixtureServer(0, { HA_MOCK_STREAMS: '1', HA_MOCK_CAMERAS: 'nest', HA_MOCK_SPOTIFY: 'idle', HA_MOCK_SPOTIFY_SEARCH: '1' });
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: true, deviceScaleFactor: 1, serviceWorkers: 'block', timezoneId: 'America/New_York', locale: 'en-US' });
  await ctx.addInitScript(FAKE_RTC);
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  const scripts = [];
  const pending = [];
  page.on('response', (res) => {
    if (res.request().resourceType() !== 'script') return;
    pending.push(res.body().then((b) => scripts.push({ url: new URL(res.url()).pathname, raw: b.length, gz: zlib.gzipSync(b).length, wire: Number(res.headers()['content-length'] || b.length), t: Date.now() })).catch(() => {}));
  });
  const out = { viewport: vp.name };
  try {
    const t0 = Date.now();
    await page.goto(srv.url, { waitUntil: 'load' });
    await page.waitForSelector('.t[data-id]', { timeout: 60000 });
    await page.waitForFunction(() => document.querySelectorAll('.strip .cm.ok').length >= 2, null, { timeout: 60000 }).catch(() => {});
    await sleep(8000);
    out.loadMs = Date.now() - t0;
    await Promise.all(pending);
    const load = await page.evaluate(() => {
      const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0;
      const tiles = window.__tiles || null;
      const early = performance.getEntriesByType('resource').filter((e) => /\.js(\?|$)/.test(e.name) && tiles !== null && e.responseEnd <= tiles).map((e) => new URL(e.name).pathname);
      const nav = performance.getEntriesByType('navigation')[0];
      return { fcp, tiles, early, lt: window.__lt, loadEnd: nav.loadEventEnd };
    });
    const tasks = load.lt.filter(([s]) => s >= load.fcp && s <= load.loadEnd + 2900);
    const later = load.lt.filter(([s]) => s > load.loadEnd + 2900);
    out.tbtPrefetchMs = r1(later.reduce((n, [, d]) => n + Math.max(0, d - 50), 0));
    out.fcpMs = r1(load.fcp);
    out.tilesMs = r1(load.tiles);
    out.longTasks = tasks.length;
    out.tbtMs = r1(tasks.reduce((n, [, d]) => n + Math.max(0, d - 50), 0));
    out.longestTaskMs = r1(Math.max(0, ...load.lt.map(([, d]) => d)));
    out.jsInitial = { files: scripts.length, raw: scripts.reduce((n, s) => n + s.raw, 0), gz: scripts.reduce((n, s) => n + s.gz, 0) };
    const early = scripts.filter((x) => load.early.includes(x.url));
    out.jsCritical = { files: early.length, raw: early.reduce((n, x) => n + x.raw, 0), gz: early.reduce((n, x) => n + x.gz, 0) };
    out.jsInitialFiles = scripts.map((x) => `${x.url} ${x.raw}`);

    out.idle = {};
    out.idle.camerasVisible = await idleCpu(cdp, 10000, pid);
    out.idle.camerasVisible.streams = await page.evaluate(() => window.__pcs.filter((p) => !p.closed).length);

    // pressed state
    out.tapToPressedMs = {};
    for (const [name, sel] of [['tile', '.t[data-id]'], ['pill', '.pl[data-pill="lights"]']]) {
      const pressed = [];
      for (let i = 0; i < 5; i += 1) {
        await page.evaluate(() => { window.__press = null; window.__armPress = true; });
        const c = await center(page, sel);
        await touch(cdp, c.x, c.y, 300);
        await page.waitForFunction(() => window.__press !== null, null, { timeout: 5000 }).catch(() => {});
        pressed.push(await page.evaluate(() => (window.__press ? window.__press.ms : null)));
        await page.keyboard.press('Escape');
        if (await page.$('.scrim')) { await page.waitForSelector('.scrim', { state: 'detached' }).catch(() => {}); }
        await sleep(250);
      }
      const ok = pressed.filter((x) => x !== null);
      out.tapToPressedMs[name] = { median: r1(median(ok)), misses: pressed.length - ok.length };
    }

    // popups: the first open (cold: any code is fetched now) and the median of the next four (warm)
    out.popups = {};
    out.frames = {};
    const POPUPS = [['lights', '[data-pill="lights"]', '.sheet.list, .sheet'], ['music', '[data-pill="audio"]', '.sheet.audio'], ['security', '[data-pill="security"]', '.sheet.camview']];
    for (const [name, sel] of POPUPS) {
      const first = []; const full = []; const frames = [];
      for (let i = 0; i < 5; i += 1) {
        await page.evaluate(() => { window.__popup = null; window.__armPopup = true; });
        const c = await center(page, sel);
        await touch(cdp, c.x, c.y, 40);
        await page.waitForFunction(() => window.__popup !== null, null, { timeout: 15000 }).catch(() => {});
        const p = await page.evaluate(() => window.__popup);
        if (p) { first.push(p.first); full.push(p.full); if (i > 0) frames.push(...p.frames.slice(1)); }
        await page.keyboard.press('Escape');
        await page.waitForSelector('.scrim', { state: 'detached', timeout: 10000 }).catch(() => {});
        await sleep(600);
      }
      const warm = (a) => a.slice(1).filter((x) => x !== null);
      out.popups[name] = { coldFirst: r1(first[0]), warmFirst: r1(median(warm(first))), coldFull: r1(full[0]), warmFull: r1(median(warm(full))) };
      out.frames[name] = { mean: r1(frames.reduce((n, x) => n + x, 0) / Math.max(1, frames.length)), p95: r1(pct(frames, 95)), max: r1(Math.max(0, ...frames)), over33: frames.filter((x) => x > 33.4).length, frames: frames.length };
    }
    await Promise.all(pending);
    out.jsAfterPopups = { files: scripts.length, raw: scripts.reduce((n, s) => n + s.raw, 0), gz: scripts.reduce((n, s) => n + s.gz, 0) };

    // cameras hidden behind a popup
    const c = await center(page, '[data-pill="lights"]');
    await touch(cdp, c.x, c.y, 40);
    await page.waitForSelector('.scrim .sheet', { timeout: 10000 });
    await sleep(3000);
    out.idle.camerasHidden = await idleCpu(cdp, 10000, pid);
    out.idle.camerasHidden.streams = await page.evaluate(() => window.__pcs.filter((p) => !p.closed).length);
    await page.keyboard.press('Escape');
  } finally {
    await ctx.close();
    srv.stop();
  }
  return out;
}

function summarize(runs) {
  const num = (f) => median(runs.map(f).filter((x) => x !== null && x !== undefined));
  const first = runs[0];
  const out = { viewport: first.viewport, runs: runs.length };
  for (const k of ['fcpMs', 'tilesMs', 'longTasks', 'tbtMs', 'tbtPrefetchMs', 'longestTaskMs']) out[k] = r1(num((r) => r[k]));
  out.tapToPressedMs = Object.fromEntries(Object.keys(first.tapToPressedMs).map((k) => [k, { median: r1(num((r) => r.tapToPressedMs[k].median)), misses: Math.max(...runs.map((r) => r.tapToPressedMs[k].misses)) }]));
  out.jsInitial = first.jsInitial;
  out.jsCritical = first.jsCritical || first.jsInitial;
  out.jsAfterPopups = first.jsAfterPopups;
  out.popups = {};
  out.frames = {};
  for (const n of Object.keys(first.popups)) {
    out.popups[n] = Object.fromEntries(Object.keys(first.popups[n]).map((k) => [k, r1(num((r) => r.popups[n][k]))]));
    out.frames[n] = Object.fromEntries(Object.keys(first.frames[n]).map((k) => [k, r1(num((r) => r.frames[n][k]))]));
  }
  out.idle = {};
  for (const n of Object.keys(first.idle)) out.idle[n] = Object.fromEntries(Object.keys(first.idle[n]).map((k) => [k, r1(num((r) => r.idle[n][k]))]));
  return out;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

function compare(a, b) {
  for (const v of [...a, ...b]) v.jsCritical = v.jsCritical || v.jsInitial;
  const rows = [];
  const row = (name, f, fmt = (x) => String(x)) => rows.push([name, ...[a, b].map((s) => s.map((v) => fmt(f(v))).join(' / '))]);
  const head = a.map((v) => v.viewport).join(' / ');
  row('JS before first tiles (raw)', (v) => v.jsCritical.raw, kb);
  row('JS before first tiles (gzip)', (v) => v.jsCritical.gz, kb);
  row('JS files before first tiles', (v) => v.jsCritical.files);
  row('JS after 8 s idle, prefetch included (raw)', (v) => v.jsInitial.raw, kb);
  row('JS after all three popups (raw)', (v) => v.jsAfterPopups.raw, kb);
  row('First tiles rendered (ms)', (v) => v.tilesMs);
  row('First contentful paint (ms)', (v) => v.fcpMs);
  row('Long tasks after FCP', (v) => v.longTasks);
  row('Total blocking time, FCP to 3 s after load (ms)', (v) => v.tbtMs);
  row('Total blocking time, idle prefetch window to 8 s (ms)', (v) => v.tbtPrefetchMs || 0);
  row('Longest task (ms)', (v) => v.longestTaskMs);
  for (const k of ['tile', 'pill']) row(`Tap to pressed, ${k} (ms)`, (v) => (v.tapToPressedMs[k].misses ? `none (${v.tapToPressedMs[k].misses}/5 missed)` : v.tapToPressedMs[k].median));
  for (const n of ['lights', 'music', 'security']) {
    row(`Tap to ${n} popup visible, first open (ms)`, (v) => v.popups[n].coldFirst);
    row(`Tap to ${n} popup visible, later opens (ms)`, (v) => v.popups[n].warmFirst);
    row(`Tap to ${n} popup fully in, later opens (ms)`, (v) => v.popups[n].warmFull);
    row(`${n} animation frame time mean / p95 / max (ms)`, (v) => `${v.frames[n].mean} / ${v.frames[n].p95} / ${v.frames[n].max}`);
    row(`${n} animation frames over 33 ms`, (v) => v.frames[n].over33);
  }
  row('Camera streams open, visible / hidden', (v) => `${v.idle.camerasVisible.streams === undefined ? '?' : v.idle.camerasVisible.streams} / ${v.idle.camerasHidden.streams === undefined ? '?' : v.idle.camerasHidden.streams}`);
  row('Idle page main-thread CPU %, cameras visible (10 s)', (v) => v.idle.camerasVisible.cpu);
  row('Idle page main-thread CPU %, cameras hidden (10 s)', (v) => v.idle.camerasHidden.cpu);
  row('Idle all-Chrome-processes CPU %, cameras visible (10 s)', (v) => v.idle.camerasVisible.all);
  row('Idle all-Chrome-processes CPU %, cameras hidden (10 s)', (v) => v.idle.camerasHidden.all);
  console.log(`| Metric (${head}) | before | after |\n|---|---|---|`);
  for (const r of rows) console.log(`| ${r[0]} | ${r[1]} | ${r[2]} |`);
}

async function main() {
  if (process.argv.includes('--compare')) {
    const i = process.argv.indexOf('--compare');
    compare(JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8')).summary, JSON.parse(fs.readFileSync(process.argv[i + 2], 'utf8')).summary);
    return;
  }
  const pw = loadPlaywright();
  const browser = await launch(pw);
  const runsN = Number(arg('runs', '3'));
  const all = [];
  for (const vp of VIEWPORTS) {
    const runs = [];
    for (let i = 0; i < runsN; i += 1) { runs.push(await measureViewport(browser, vp)); process.stderr.write(`${vp.name} run ${i + 1}/${runsN}\n`); }
    all.push(runs);
  }
  await browser.close();
  const result = { label: arg('label', 'run'), throttle: THROTTLE, runs: all, summary: all.map(summarize) };
  fs.writeFileSync(arg('out', '/tmp/perf.json'), JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result.summary, null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
