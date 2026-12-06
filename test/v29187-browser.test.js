'use strict';
// v2.9.187 (mock Home Assistant and a fake Game Day only; no real device is ever called): the Media Sports
// card opens the ported Game Day page (same-origin /gd/), not the Ravens schedule in games.js.
// SHOT_DIR=<dir> also writes the render.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');
const { createSports } = require('../lib/sports');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const SHOT = process.env.SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GD_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Game Day</title>
<style>
  html,body{margin:0;background:#080d18;color:#e8eef8;font-family:system-ui,sans-serif}
  .top .bar{display:flex;align-items:center;height:42px;padding:0 16px;font-weight:700;letter-spacing:.12em;font-size:15px}
  #content{padding:12px 20px 24px}
  .game{display:flex;align-items:center;justify-content:space-between;background:#121a2c;border-radius:16px;padding:18px 22px;margin:12px 0}
  .team{width:34%;text-align:center;font-size:18px;font-weight:600}
  .mid{text-align:center;opacity:.85;font-size:14px}
</style></head>
<body>
  <div class="top"><div class="bar">GAME DAY</div></div>
  <div id="content">
    <div class="game"><div class="team">Bills</div><div class="mid">Today<br>1:00 PM ET</div><div class="team">Chiefs</div></div>
    <div class="game"><div class="team">Lions</div><div class="mid">Sunday<br>4:25 PM ET</div><div class="team">Packers</div></div>
  </div>
</body></html>`;

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/' || u.pathname === '/index.html') {
      return new Response(GD_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    return new Response('', { status: 404 });
  };
  const sports = createSports({ base: 'http://gd.test', fetchImpl, log: { warn() {} } });
  return startStack({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-187-')),
    pin: '',
    appOptions: { mock: true, sports },
    mockOptions: { fixtures: F.withLiveShape(F.makeStateFixtures()) },
  });
}

test('the Media Sports card opens Game Day under /gd/, not the Ravens schedule', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${s.port}/`);
    await page.waitForSelector('.cp-nav [data-tab="media"]');
    await page.click('.cp-nav [data-tab="media"]');
    await page.waitForSelector('[data-hub="sports"]');
    await page.click('[data-hub="sports"]');
    await page.waitForSelector('iframe.gd-frame');
    const info = await page.evaluate(() => {
      const frame = document.querySelector('iframe.gd-frame');
      const sheet = document.querySelector('.sheet');
      return {
        src: frame && frame.getAttribute('src'),
        sheetCls: sheet && sheet.className,
        schedule: !!document.querySelector('.sp-list, .sp-card, [data-game]'),
        gdsports: !!(sheet && sheet.classList.contains('gdsports')),
      };
    });
    assert.equal(info.src, '/gd/');
    assert.equal(info.gdsports, true);
    assert.equal(info.schedule, false, 'the Ravens schedule list is not shown');
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe.gd-frame');
      return f && f.classList.contains('in');
    });
    const doc = await page.locator('iframe.gd-frame').contentFrame();
    assert.match(await doc.locator('.top .bar').innerText(), /GAME DAY/i);
    assert.equal(await doc.locator('.sp-list, .sp-card').count(), 0);
    if (SHOT) {
      await sleep(400);
      await page.screenshot({ path: path.join(SHOT, 'sports-gameday-v29187.png') });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
