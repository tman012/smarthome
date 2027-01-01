'use strict';
// v2.9.279: Sports on the phone is all of Game Day in a sheet (/gd/?sh=phone). Game Day itself is a fake page here.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { createSports } = require('../lib/sports');
const { startMockHa } = require('../lib/mock-ha');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };

const PAGE = `<!doctype html><html><head><title>Game Day</title></head><body><div class="app" id="app"><header class="top"><div class="bar" id="barMain">
<div class="lswitch" id="leagueSwitch"><button class="ls-lab" data-league="cfb">College</button><button class="ls-track" id="leagueToggle"></button><button class="ls-lab" data-league="nfl">NFL</button></div>
<span class="bar-sp"></span><button id="searchBtn">s</button><button id="gear">g</button></div></header><main id="scroll" style="height:300px;overflow:auto"><div id="list" style="height:900px">games</div></main></div><div id="sheets"></div>
</body></html>`;
let up = true;
const fetchImpl = async () => (up ? new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }) : Promise.reject(new Error('down')));

let ha; let app; let base; let browser;
before(async () => {
  if (skip) return;
  ha = await startMockHa({ simulate: false });
  app = createApp({ haUrl: ha.url, haToken: ha.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, sports: createSports({ base: 'http://gd.test', fetchImpl, log: quiet }) });
  app.start();
  base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
});
after(async () => { if (browser) await browser.close(); if (app) await app.close(); if (ha) await ha.close(); });

async function openSports() {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const p = await c.newPage();
  await p.goto(`${base}/mobile`);
  await p.waitForFunction(() => window.__shMobile);
  await p.evaluate(() => window.__shMobile.go('media', 'sports'));
  await p.waitForSelector('.m-tvg-card');
  return { c, p, frame: () => p.frames().find((f) => /\/gd\//.test(f.url())) };
}
const pull = (f, sel, dy) => f.evaluate(([s, d]) => {
  const el = document.querySelector(s);
  const fire = (type, y) => { const t = new Touch({ identifier: 1, target: el, clientX: 100, clientY: y, screenX: 100, screenY: y }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
  fire('touchstart', 100); for (let i = 1; i <= 8; i++) fire('touchmove', 100 + (d * i) / 8); fire('touchend', 100 + d);
}, [sel, dy]);

test('Sports opens as a sheet: notch, centered title, three leagues, no X', { skip }, async () => {
  const { c, p, frame } = await openSports();
  try {
    await frame().waitForSelector('.sh-title');
    assert.equal(await p.locator('.m-tvg-card > .m-notch').count(), 1);
    const mid = await frame().evaluate(() => { const r = document.querySelector('.sh-title').getBoundingClientRect(); return r.left + r.width / 2; });
    assert.ok(Math.abs(mid - 195) < 3, `title centered (${mid})`);
    assert.deepEqual(await frame().locator('.ls-lab').allTextContents(), ['College', 'NFL', 'Basketball']);
    assert.equal(await frame().locator('.ls-track').isVisible(), false);
    await p.locator('.m-tvg-card > .m-notch').click();
    await p.waitForSelector('.m-tvg-card', { state: 'detached' });
  } finally { await c.close(); }
});

test('Pulling Sports down closes it from the top only, and never over one of its own sheets', { skip }, async () => {
  const { c, p, frame } = await openSports();
  try {
    await frame().waitForSelector('.sh-title');
    await frame().evaluate(() => { document.getElementById('scroll').scrollTop = 200; });
    await pull(frame(), '#list', 300);
    await frame().evaluate(() => { document.getElementById('scroll').scrollTop = 0; document.getElementById('sheets').innerHTML = '<div class="sheet-layer"></div>'; });
    await pull(frame(), '#list', 300);
    await p.waitForTimeout(500);
    assert.equal(await p.locator('.m-tvg-card').count(), 1);
    await frame().evaluate(() => { document.getElementById('sheets').innerHTML = ''; });
    await pull(frame(), '#list', 300);
    await p.waitForSelector('.m-tvg-card', { state: 'detached' });
  } finally { await c.close(); }
});

test('Closing Sports over an open game leaves no dead Back steps', { skip }, async () => {
  const { c, p, frame } = await openSports();
  try {
    await frame().waitForSelector('.sh-title');
    await frame().evaluate(() => { history.pushState({ sheet: 1 }, ''); history.pushState({ sheet: 2 }, ''); });
    assert.equal(await frame().evaluate(() => window.shDepth), 2);
    await p.locator('.m-tvg-card > .m-notch').click();
    await p.waitForSelector('.m-tvg-card', { state: 'detached' });
    await p.evaluate(() => window.__shMobile.go('smarthome', 'rooms'));
    await p.waitForSelector('.m-page');
    await p.evaluate(() => history.back());
    await p.waitForSelector('.m-page', { state: 'detached', timeout: 4000 });
  } finally { await c.close(); }
});

test('Opened on one game: the list is never shown, and closing the game goes back to Home', { skip }, async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const p = await c.newPage();
  try {
    await p.route('**/api/games/upcoming', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, games: [{ league: 'nfl', state: 'in', prep: 'at', kickoff: new Date().toISOString(), us: { name: 'Ravens' }, opp: { name: 'Bengals' },
      live: { id: '401', league: 'nfl', clock: '1:00 - 1st', away: { id: '33', abbr: 'BAL' }, home: { id: '4', abbr: 'CIN' } } }] }) }));
    await p.goto(`${base}/mobile`);
    await p.click('.gc');
    await p.waitForSelector('.m-tvg-card');
    const f = () => p.frames().find((x) => /\/gd\//.test(x.url()));
    await p.waitForFunction(() => document.querySelector('.m-tvg-frame').contentWindow.shDepth === 0);
    assert.match(f().url(), /#game=nfl:401$/);
    assert.equal(await f().locator('#list').isVisible(), false);
    // as Game Day does: a sheet for the game, one for a team over it, then both closed
    await f().evaluate(() => { history.pushState({ sheet: 1 }, ''); history.pushState({ sheet: 2 }, ''); history.back(); });
    await p.waitForTimeout(500);
    assert.equal(await p.locator('.m-tvg-card').count(), 1, 'the game is still open');
    await f().evaluate(() => history.back());
    await p.waitForSelector('.m-tvg-card', { state: 'detached' });
    assert.equal(await p.locator('.gc').isVisible(), true);
  } finally { await c.close(); }
});

test('Game Day not answering says so', { skip }, async () => {
  up = false;
  const { c, p } = await openSports();
  try {
    await p.waitForSelector('.m-tvg-card .m-empty');
    assert.match(await p.locator('.m-tvg-card .m-empty').textContent(), /Game Day/);
  } finally { up = true; await c.close(); }
});

test('Only the phone address gets the phone styling', async () => {
  const get = async (search) => { let out = ''; const res = { on() {}, writeHead() {}, end(b) { out = String(b); } }; await createSports({ base: 'http://gd.test', fetchImpl, log: quiet }).handle({ method: 'GET', headers: {}, on() {} }, res, '/', search); return out; };
  const plain = await get('');
  assert.match(plain, /id="sh-embed"/); assert.doesNotMatch(plain, /sh-phone/);
  const phone = await get('?sh=phone&sb=34');
  assert.match(phone, /id="sh-phone-boot"/); assert.doesNotMatch(phone, /id="sh-embed"/);
});
