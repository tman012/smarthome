'use strict';
// v2.9.324: on the phone, Notify Me inside Sports and Live TV (fake pages of theirs here), and a lost sign-up that comes back by itself.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/app');
const { createSports } = require('../lib/sports');
const { createTvGuide } = require('../lib/tvguide');
const { startMockHa } = require('../lib/mock-ha');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = [process.env.CHROME_PATH, '/usr/local/bin/google-chrome', '/usr/bin/chromium-browser', '/snap/bin/chromium'].find((p) => p && fs.existsSync(p)) || '';
const skip = !pw || !chrome ? 'playwright-core or Chrome is not available' : false;
const quiet = { log() {}, warn() {}, error() {} };
const html = (b) => new Response(b, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const start = Date.now() + 3 * 3600e3;
const GD = `<html><head></head><body><div class="app" id="app"><div class="top"></div></div><div id="sheets"></div><script>
fetch('/api/channels/nfl/77?st=2&wk=17').catch(function () {});
window.show = function (pre) { document.getElementById('sheets').innerHTML = '<div class="sheet-body"><div class="d-hero"><div class="mid">' + (pre ? '<div class="time">4:30</div>' : '<div class="big">7</div>') + '</div></div><button data-sec="nfl:77:venue">Venue</button></div>'; };
</script></body></html>`;
const TV = `<html><head></head><body><div id="app"></div><div id="sheet" class="sheet"></div><script>
window.show = function (id) { return fetch('/api/program/' + id).then(function (r) { return r.json(); }).then(function (p) { document.getElementById('sheet').innerHTML = '<div class="dt"><div class="dt-ch"><span>CNN</span></div><div class="sh-t">' + p.t + '</div><div class="sh-s">x</div></div><button class="watch" data-c="0123456789">Watch</button><div class="sh-sec"></div>'; }); };
</script></body></html>`;
const adds = [];
const reminders = (() => { let items = []; let on = false; const st = () => ({ ok: true, key: 'B'.repeat(87), on, phones: 1, leads: { games: 15, shows: 5 }, items });
  return { start() {}, stop() {}, status: st, setDevice: (d, sub) => { on = !!sub; return { status: 200, j: st() }; }, test: async () => ({ status: 200, j: { ok: true } }),
    add: async (j) => { adds.push(j); items = [...items, { key: j.key, kind: j.key.startsWith('game') ? 'game' : 'tv', title: j.title || 'Game', sub: '', start }]; return { status: 200, j: st() }; },
    remove: (j) => { items = items.filter((x) => x.key !== j.key); return { status: 200, j: st() }; } }; })();

let ha; let app; let base; let browser;
before(async () => {
  if (skip) return;
  ha = await startMockHa({ simulate: false });
  app = createApp({ haUrl: ha.url, haToken: ha.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, reminders,
    sports: createSports({ base: 'http://gd.test', log: quiet, fetchImpl: async (u) => (/\/api\//.test(u) ? Response.json({}) : html(GD)) }),
    tvguide: createTvGuide({ base: 'http://tv.test', log: quiet, fetchImpl: async (u) => (/\/program\/1$/.test(u) ? Response.json({ t: 'Late News', s: start }) : /\/program\/2$/.test(u) ? Response.json({ t: 'On Now', s: Date.now() - 60e3 }) : html(TV)) }) });
  app.start();
  base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
});
after(async () => { if (browser) await browser.close(); if (app) await app.close(); if (ha) await ha.close(); });

// A phone that has given permission. Its sign-ups are gone after every reload, as if the phone had lost them.
async function phone() {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await c.addInitScript(() => {
    const m = new WeakMap();
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
    PushManager.prototype.getSubscription = async function () { return m.get(this) || null; };
    PushManager.prototype.subscribe = async function (o) {
      const endpoint = `https://web.push.apple.com/${Math.random()}`;
      const s = { endpoint, options: { applicationServerKey: new Uint8Array(o.applicationServerKey).buffer }, toJSON: () => ({ endpoint, keys: {} }), unsubscribe: async () => { m.delete(this); } };
      m.set(this, s); return s;
    };
  });
  const luma = [];
  await c.route('**/api/luma/push/**', (r) => { luma.push(r.request().url().split('/push/')[1]); return r.fulfill({ json: { ok: true, key: 'B'.repeat(87) } }); });
  const p = await c.newPage();
  const open = async () => { await p.goto(`${base}/mobile`, { waitUntil: 'domcontentloaded' }); await p.waitForFunction(() => window.__shMobile); };
  await open();
  const until = async (fn, what) => { for (let i = 0; i < 80; i += 1) { if (await fn()) return; await p.waitForTimeout(50); } assert.fail(what); };
  const frame = async (re) => { let f; await until(() => { f = p.frames().find((x) => re.test(x.url())); return f; }, 'frame'); await f.waitForFunction(() => window.show); return f; };
  return { c, p, luma, open, until, frame };
}

test('a lost sign-up for Luma’s notifications comes back when the app is opened, unless it was turned off here', { skip }, async () => {
  const { c, p, luma, open, until } = await phone();
  try {
    await until(() => luma.includes('subscribe'), 'signed up at opening');
    luma.length = 0; await open();
    await until(() => luma.includes('subscribe'), 'and again after it was lost');
    await p.evaluate(() => window.__shMobile.ctx.openNotifications());
    await p.click('[data-push-sw].on');
    await p.waitForSelector('[data-push-sw]:not(.on):not([disabled])');
    luma.length = 0; await open(); await p.waitForTimeout(700);
    assert.deepEqual(luma, []);
  } finally { await c.close(); }
});

test('Sports: Notify Me on a game to come, kept through a redraw, and none on a game being played', { skip }, async () => {
  const { c, p, frame } = await phone();
  try {
    await p.evaluate(() => window.__shMobile.go('media', 'sports'));
    const f = await frame(/\/gd\//);
    await f.evaluate(() => window.show(true));
    await f.click('.sh-remind:not(.on)');
    await f.waitForSelector('.sh-remind.on');
    assert.deepEqual([adds.at(-1).key, adds.at(-1).st, adds.at(-1).wk], ['game:nfl:77', '2', '17']);
    await f.evaluate(() => window.show(true)); await f.waitForSelector('.sh-remind.on');
    await f.click('.sh-remind.on'); await f.waitForSelector('.sh-remind:not(.on)');
    await f.evaluate(() => window.show(false)); await p.waitForTimeout(100);
    assert.equal(await f.locator('.sh-remind').count(), 0);
  } finally { await c.close(); }
});

test('Live TV: Notify Me on a program to come, listed under Notifications, and none on what is on now', { skip }, async () => {
  const { c, p, frame } = await phone();
  try {
    await p.evaluate(() => window.__shMobile.go('media', 'livetv'));
    const f = await frame(/\/tvg\//);
    await f.evaluate(() => { document.getElementById('sheet').classList.add('on'); return window.show(1); });
    await f.click('.sh-remind:not(.on)'); await f.waitForSelector('.sh-remind.on');
    assert.equal(adds.at(-1).key, `tv:0123456789:${start}`);
    assert.equal(adds.at(-1).title, 'Late News'); assert.equal(adds.at(-1).sub, 'CNN');
    await f.evaluate(() => window.show(2)); await p.waitForTimeout(100);
    assert.equal(await f.locator('.sh-remind').count(), 0);
    await p.evaluate(() => window.__shMobile.ctx.openNotifications());
    await p.waitForSelector('[data-rem-drop]');
    assert.match(await p.locator('[data-rem-host]').innerText(), /Late News/);
    await p.click('[data-rem-drop]'); await p.waitForSelector('[data-rem-drop]', { state: 'detached' });
  } finally { await c.close(); }
});
