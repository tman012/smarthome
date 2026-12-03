'use strict';
// v2.9.162 on the Fire tablet (853×533 @1.5x): 3D Printer and Christmas Lights
// (opened from More) must fit in the main pane beside the permanent left sidebar
// with zero horizontal page overflow. TV's and Rooms get the same overflow check.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startFakeP1s } = require('./fake-p1s');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const VW = 853;
const VH = 533;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const fake = await startFakeP1s({ state: 'printing', frameMs: 200 });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '',
    log: { log() {}, warn() {}, error() {} }, p1sUrl: fake.url,
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return {
    fake, mock, app, url: `http://127.0.0.1:${port}`,
    close: async () => { await app.close(); await mock.close(); await fake.close(); },
  };
}

async function open(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && window.__shPanel);
  await sleep(200);
  return { ctx, page, errors };
}

async function openMore(page) {
  await page.click('.cp-nav button[data-tab="more"]');
  await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="printer"]');
}

const shellGeometry = () => {
  const side = document.querySelector('.cp-side');
  const sr = side ? side.getBoundingClientRect() : null;
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    scrollLeft: document.documentElement.scrollLeft || document.body.scrollLeft || 0,
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
    side: sr ? { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom, width: sr.width, height: sr.height } : null,
  };
};

function assertNoPageOverflow(g, label) {
  assert.ok(g.scrollWidth <= g.innerWidth + 1, `${label}: horizontal overflow scrollWidth ${g.scrollWidth} > innerWidth ${g.innerWidth} (excess ${g.overflowX}px)`);
  assert.ok(g.side, `${label}: left sidebar is present`);
  assert.ok(g.side.left >= -0.5, `${label}: sidebar left ${g.side.left} is off-screen`);
  assert.ok(g.side.right <= g.innerWidth + 1, `${label}: sidebar right ${g.side.right} exceeds the viewport`);
  assert.ok(g.side.width > 80, `${label}: sidebar looks clipped (width ${g.side.width})`);
  assert.ok(g.side.top <= 1, `${label}: sidebar top ${g.side.top} is not pinned`);
  assert.ok(g.side.bottom >= g.innerHeight - 2, `${label}: sidebar does not span the full height`);
  assert.ok(Math.abs(g.scrollLeft) <= 1, `${label}: page is scrolled horizontally (scrollLeft ${g.scrollLeft})`);
}

test('3D Printer from More fits the Fire pane with no horizontal overflow and every major control on screen', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await openMore(page);
    await page.click('.cp-mcard[data-hub="printer"]');
    await page.waitForSelector('.scrim.in .sheet.hub.printer [data-p3-job]');
    await page.waitForSelector('.sheet.hub.printer .p3-slot');
    await sleep(250);
    const geo = await page.evaluate(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) };
      };
      const sheet = document.querySelector('.sheet.hub.printer');
      const main = sheet ? sheet.getBoundingClientRect() : null;
      const slots = [...document.querySelectorAll('.sheet.hub.printer .p3-slot')].map(box);
      return {
        shell: (function () {
          const side = document.querySelector('.cp-side');
          const sr = side ? side.getBoundingClientRect() : null;
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            scrollWidth: document.documentElement.scrollWidth,
            scrollHeight: document.documentElement.scrollHeight,
            scrollLeft: document.documentElement.scrollLeft || document.body.scrollLeft || 0,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            side: sr ? { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom, width: sr.width, height: sr.height } : null,
          };
        })(),
        main: main ? { left: main.left, right: main.right, top: main.top, bottom: main.bottom, width: main.width, height: main.height } : null,
        job: box(document.querySelector('[data-p3-job]')),
        pause: box(document.querySelector('[data-p3-pause]')),
        stop: box(document.querySelector('[data-p3-stop]')),
        camera: box(document.querySelector('[data-p3-cam]')),
        nozzle: box(document.querySelector('[data-p3-nozzle]')),
        bed: box(document.querySelector('[data-p3-bed]')),
        speed: box(document.querySelector('[data-p3-speed]')),
        light: box(document.querySelector('[data-p3-light]')),
        slots,
        u: parseFloat(getComputedStyle(sheet).getPropertyValue('--u')),
        paneU: (window.innerWidth - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cp-side') || getComputedStyle(document.querySelector('.cp-root')).getPropertyValue('--cp-side'))) / 1280,
      };
    });
    console.log('v29162 printer geometry', JSON.stringify(geo, null, 2));
    assertNoPageOverflow(geo.shell, '3D Printer');
    assert.ok(geo.main, 'printer sheet is present');
    assert.ok(geo.main.left >= geo.shell.side.right - 2, `printer sheet should start at the pane, got left ${geo.main.left} vs sidebar right ${geo.shell.side.right}`);
    const checks = {
      'progress card': geo.job,
      'Pause': geo.pause,
      'Stop': geo.stop,
      'camera': geo.camera,
      'Nozzle': geo.nozzle,
      'Bed': geo.bed,
      'Speed': geo.speed,
      'Light': geo.light,
    };
    for (const [name, r] of Object.entries(checks)) {
      assert.ok(r && r.width > 0 && r.height > 0, `${name} is missing`);
      assert.ok(r.left >= geo.main.left - 0.5, `${name} left ${r.left} is left of the main pane ${geo.main.left}`);
      assert.ok(r.right <= VW + 1, `${name} right ${r.right} overflows the viewport (${VW})`);
      assert.ok(r.bottom <= VH + 1, `${name} bottom ${r.bottom} overflows the viewport (${VH})`);
      assert.ok(r.top >= -0.5, `${name} top ${r.top} is above the viewport`);
    }
    assert.equal(geo.slots.length, 4, `expected 4 AMS slots, got ${geo.slots.length}`);
    geo.slots.forEach((r, i) => {
      const name = `AMS A${i + 1}`;
      assert.ok(r && r.width > 0 && r.height > 0, `${name} is missing`);
      assert.ok(r.left >= geo.main.left - 0.5, `${name} left ${r.left} is left of the main pane`);
      assert.ok(r.right <= VW + 1, `${name} right ${r.right} overflows the viewport`);
      assert.ok(r.bottom <= VH + 1, `${name} bottom ${r.bottom} overflows the viewport`);
    });
    // A4 must be fully on-screen (this was the slot clipped on the right).
    const a4 = geo.slots[3];
    assert.ok(a4.right <= VW - 2, `AMS A4 right ${a4.right} is too close to or past the viewport edge`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Christmas Lights from More fits Outdoor and Indoor in the Fire pane with no clipping', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await openMore(page);
    await page.click('.cp-mcard[data-hub="xmas"]');
    await page.waitForSelector('#cpXmas .xo, #cpXmas [aria-label="Outdoor"]');
    await page.waitForSelector('#cpXmas .xi, #cpXmas [aria-label="Indoor"]');
    await sleep(250);
    const geo = await page.evaluate(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) };
      };
      const inside = (r, c, pad = 1) => r && c && r.left >= c.left - pad && r.right <= c.right + pad;
      const outdoor = document.querySelector('#cpXmas .xo, #cpXmas [aria-label="Outdoor"]');
      const indoor = document.querySelector('#cpXmas .xi, #cpXmas [aria-label="Indoor"]');
      const drop = document.querySelector('#cpXmas .xo [data-xpre], #cpXmas .xo .xpre');
      const switches = [...document.querySelectorAll('#cpXmas .xo .xc.xsw')].map(box);
      const controllers = [...document.querySelectorAll('#cpXmas .xo .xcg:not(.xswg) .xc')].map(box);
      const scroll = outdoor && outdoor.querySelector('.xp-scroll');
      const sr = scroll ? { scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight, scrollTop: scroll.scrollTop } : null;
      const o = box(outdoor);
      const i = box(indoor);
      const main = document.querySelector('.cp-main');
      return {
        shell: (function () {
          const side = document.querySelector('.cp-side');
          const srSide = side ? side.getBoundingClientRect() : null;
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            scrollWidth: document.documentElement.scrollWidth,
            scrollHeight: document.documentElement.scrollHeight,
            scrollLeft: document.documentElement.scrollLeft || document.body.scrollLeft || 0,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            side: srSide ? { left: srSide.left, right: srSide.right, top: srSide.top, bottom: srSide.bottom, width: srSide.width, height: srSide.height } : null,
          };
        })(),
        main: main ? box(main) : null,
        outdoor: o,
        indoor: i,
        dropdown: box(drop),
        switches,
        controllers,
        scroll: sr,
        clip: {
          drop: drop ? inside(box(drop), o) : null,
          switches: switches.map((r) => inside(r, o)),
          controllersX: controllers.map((r) => inside(r, o)),
        },
        lastController: controllers[controllers.length - 1] || null,
      };
    });
    console.log('v29162 xmas geometry', JSON.stringify(geo, null, 2));
    assertNoPageOverflow(geo.shell, 'Christmas Lights');
    assert.ok(geo.outdoor && geo.outdoor.width > 80, 'Outdoor card is missing');
    assert.ok(geo.indoor && geo.indoor.width > 80, 'Indoor card is missing');
    assert.ok(geo.outdoor.left >= geo.shell.side.right - 2, `Outdoor left ${geo.outdoor.left} overlaps or sits under the sidebar (${geo.shell.side.right})`);
    assert.ok(geo.indoor.right <= VW + 1, `Indoor right ${geo.indoor.right} overflows the viewport`);
    assert.ok(geo.outdoor.right <= geo.indoor.left + 2, `Outdoor and Indoor should sit side by side without overlapping (outdoor.right ${geo.outdoor.right}, indoor.left ${geo.indoor.left})`);
    assert.ok(geo.outdoor.top < geo.indoor.bottom && geo.indoor.top < geo.outdoor.bottom, 'Outdoor and Indoor should share a row');
    if (geo.dropdown) {
      assert.equal(geo.clip.drop, true, `Outdoor dropdown is clipped (box ${JSON.stringify(geo.dropdown)} card ${JSON.stringify(geo.outdoor)})`);
    }
    geo.switches.forEach((r, i) => {
      assert.equal(geo.clip.switches[i], true, `Outdoor switch ${i} (${r.text}) is clipped left/right`);
    });
    assert.ok(geo.controllers.length >= 1, 'Outdoor controllers should render');
    geo.controllers.forEach((r, i) => {
      assert.equal(geo.clip.controllersX[i], true, `Outdoor controller ${i} (${r.text}) is clipped left/right`);
    });
    // Controllers must either all sit fully inside the card, or live in a scroll
    // area that can bring the last controller fully into view (no mid-button slice).
    const sliced = geo.controllers.filter((r) => r.top < geo.outdoor.bottom - 1 && r.bottom > geo.outdoor.bottom + 1);
    if (sliced.length) {
      assert.ok(geo.scroll && geo.scroll.scrollHeight > geo.scroll.clientHeight + 2, `controllers are sliced by the Outdoor card border but the card is not scrollable: ${JSON.stringify(sliced)}`);
      await page.evaluate(() => {
        const scroll = document.querySelector('#cpXmas .xo .xp-scroll');
        if (scroll) scroll.scrollTop = scroll.scrollHeight;
      });
      const after = await page.evaluate(() => {
        const card = document.querySelector('#cpXmas .xo');
        const cr = card.getBoundingClientRect();
        const scroll = card.querySelector('.xp-scroll');
        const last = [...card.querySelectorAll('.xcg:not(.xswg) .xc')].pop();
        const lr = last.getBoundingClientRect();
        return {
          last: { left: lr.left, right: lr.right, top: lr.top, bottom: lr.bottom },
          card: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom },
          scrollTop: scroll.scrollTop,
          pad: parseFloat(getComputedStyle(scroll).paddingBottom) || 0,
        };
      });
      assert.ok(after.last.bottom <= after.card.bottom + 1, `after scrolling, last controller bottom ${after.last.bottom} is still sliced by the card (${after.card.bottom})`);
      assert.ok(after.last.top >= after.card.top - 1, 'last controller scrolled past the top of the card');
      assert.ok(after.pad >= 6, `scroll area should have comfortable bottom padding, got ${after.pad}`);
    } else {
      geo.controllers.forEach((r, i) => {
        assert.ok(r.top >= geo.outdoor.top - 1, `controller ${i} is clipped at the top`);
        assert.ok(r.bottom <= geo.outdoor.bottom + 1, `controller ${i} (${r.text}) is sliced by the Outdoor card bottom`);
      });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test("TV's and Rooms under More have no horizontal overflow beside the sidebar", { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await openMore(page);

    await page.click('.cp-mcard[data-hub="tvs"]');
    await page.waitForSelector('.scrim.in .sheet.hub.tvs, .scrim.in .sheet.tvs, .sheet.hub.tvs');
    await sleep(200);
    const tvs = await page.evaluate(shellGeometry);
    console.log('v29162 tvs geometry', JSON.stringify(tvs));
    assertNoPageOverflow(tvs, "TV's");

    // Back to More. The TVs sheet uses the printer/hub back button.
    const back = await page.$('.sheet.hub.tvs .hub-back, .sheet.tvs .hub-back, [data-back-more]');
    if (back) await back.click();
    else await page.keyboard.press('Escape');
    await page.waitForSelector('.cp-morehub .cp-mcard[data-hub="rooms"]');

    await page.click('.cp-mcard[data-hub="rooms"]');
    await page.waitForSelector('.scrim.in .sheet.rooms, .sheet.rooms');
    await sleep(200);
    const rooms = await page.evaluate(shellGeometry);
    console.log('v29162 rooms geometry', JSON.stringify(rooms));
    assertNoPageOverflow(rooms, 'Rooms');

    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
