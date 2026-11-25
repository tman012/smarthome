'use strict';
// v2.9.16: the Home Now Available card shows the latest Recently Released movie, opens that
// movie's details, and swaps when a newer one arrives, without a reload. A fake Luma only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const TABLET = { width: 1280, height: 800 };

const movies = {
  9: { title: 'A New Film', year: 2026, tmdb_id: 77, duration: 6704096, summary: 'A just-released movie.', poster_url: '/library/metadata/9/thumb/5', backdrop_url: '/library/metadata/9/art/5', clearlogo_url: null },
  21: { title: 'The Later Picture', year: 2026, tmdb_id: 88, duration: 7200000, summary: 'Newer still.', poster_url: '/library/metadata/21/thumb/5', backdrop_url: '/library/metadata/21/art/5', clearlogo_url: null },
};

function item(rk) {
  const m = movies[rk];
  return { key: String(rk), title: m.title, year: m.year, poster: m.poster_url, art_path: m.backdrop_url };
}

let released = [item(9)];

const J = {
  '/api/plex/movie/9': movies[9],
  '/api/plex/movie/21': movies[21],
  '/api/settings/rooms': { rooms: [], defaultPlaybackTarget: {} },
};

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function fetchImpl(url, o = {}) {
  const u = new URL(url);
  const p = u.pathname;
  if ((o.method || 'GET') !== 'GET') return new Response('{}', { status: 404 });
  if (p === '/api/img/plex' || p === '/api/img/tmdb') return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
  if (p === '/api/home') {
    return new Response(JSON.stringify({
      rails: [
        { id: '1', type: 'movie', title: 'Recently Released', items: released.map((x) => ({ ...x })) },
        { id: '2', type: 'movie', title: 'Movies', items: [] },
        { id: '3', type: 'show', title: 'TV Shows', items: [] },
      ],
    }), { status: 200 });
  }
  const hit = J[p];
  return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const fixtures = withLiveShape(fx);
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet,
    luma: createLuma({ base: 'http://luma.test', key: 'k', log: quiet, fetchImpl, warm: false }),
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function open(s) {
  const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await page.goto(s.url + '/');
  await page.waitForSelector('#hv:not([hidden])');
  return { ctx, page, errors };
}

const card = (page) => page.evaluate(() => {
  const el = document.getElementById('wxAvail');
  const na = el && el.querySelector('.na');
  const r = na ? na.getBoundingClientRect() : null;
  return {
    on: !!(el && el.classList.contains('on') && !el.classList.contains('off')),
    has: !!na,
    title: (el && el.querySelector('.na-tt') && el.querySelector('.na-tt').textContent.trim()) || '',
    year: (el && el.querySelector('.na-yr') && el.querySelector('.na-yr').textContent.trim()) || '',
    label: (el && el.querySelector('.na-lbl') && el.querySelector('.na-lbl').textContent.trim()) || '',
    helper: !!(el && /nothing here|couldn't|loading|skeleton/i.test(el.textContent)),
    y: r ? r.y : 0,
    b: r ? r.bottom : 0,
    cx: r ? r.x + r.width / 2 : 0,
  };
});

test('Home shows a Now Available card for the latest Recently Released movie; a tap opens its details', { skip }, async () => {
  released = [item(9)];
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => {
      const y = document.querySelector('#wxAvail .na-yr');
      return window.__shAvail && window.__shAvail.ready && window.__shAvail.ready() && y && y.textContent.includes('2026') && y.textContent.includes('1h 52m');
    });
    let v = await card(page);
    assert.equal(v.has, true);
    assert.equal(v.title, 'A New Film');
    assert.equal(v.year, '2026  ·  1h 52m');
    assert.equal(v.label, 'Now Available');
    assert.equal(v.helper, false);

    await page.waitForFunction(() => window.__shForecast);
    await page.evaluate(() => window.__shForecast.setMs(80));
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => document.getElementById('wxAvail').classList.contains('on'));
    v = await card(page);
    assert.equal(v.on, true);
    assert.equal(v.y, 0, 'full-bleed top');
    assert.equal(v.b, 800, 'full-bleed bottom');
    assert.ok(Math.abs(v.cx - 640) <= 12, 'centered');

    await page.click('#wxAvail .na');
    await page.waitForSelector('.sheet.media .md-x.in');
    const det = await page.$eval('.sheet.media .md-x.in', (n) => n.textContent);
    assert.match(det, /A New Film/);
    assert.match(det, /2026/);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('when a newer movie lands in Recently Released, the Now Available card swaps to it without a reload', { skip }, async () => {
  released = [item(9)];
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => window.__shAvail && window.__shAvail.ready && window.__shAvail.ready() && document.querySelector('#wxAvail .na-tt') && document.querySelector('#wxAvail .na-tt').textContent.trim() === 'A New Film');
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => document.getElementById('wxAvail').classList.contains('on'));
    released = [item(21), item(9)];
    await page.evaluate(() => window.__shAvail.refresh());
    await page.waitForFunction(() => {
      const t = document.querySelector('#wxAvail .na-tt');
      const y = document.querySelector('#wxAvail .na-yr');
      return t && t.textContent.trim() === 'The Later Picture' && y && y.textContent.includes('2026') && /\b2h\b/.test(y.textContent);
    });
    const v = await card(page);
    assert.equal(v.title, 'The Later Picture');
    assert.equal(v.year, '2026  ·  2h');
    assert.equal(v.label, 'Now Available');
    assert.equal(v.on, true, 'the card stays on Home while it swaps');
    assert.equal(await page.evaluate(() => location.pathname + location.search + location.hash), '/');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the Now Available card is skipped when Recently Released is empty', { skip }, async () => {
  released = [];
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => window.__shForecast && window.__shForecast.data() && window.__shAvail);
    await page.waitForTimeout(300);
    const v = await card(page);
    assert.equal(v.has, false);
    const names = await page.evaluate(() => {
      window.__shForecast.show('avail');
      return [...document.querySelectorAll('.wxp.on, .tp.on')].map((e) => e.id || e.className);
    });
    assert.ok(!names.includes('wxAvail'));
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});


const artBox = (sel) => {
  const e = document.querySelector(sel);
  if (!e) return null;
  const b = e.getBoundingClientRect();
  const c = getComputedStyle(e);
  return {
    cx: b.x + b.width / 2, cy: b.y + b.height / 2, x: b.x, w: b.width, y: b.y, b: b.bottom,
    text: (e.textContent || '').trim(),
    play: c.animationPlayState, name: c.animationName, transform: c.transform,
  };
};


test('the Now Available backdrop holds its Ken Burns transform through the fade-out', { skip }, async () => {
  released = [item(9)];
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.addStyleTag({ content: '.na-art.in { animation-duration: 8s !important; }' });
    await page.waitForFunction(() => window.__shAvail && window.__shAvail.ready && window.__shAvail.ready());
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxAvail');
      return wrap && wrap.classList.contains('on') && wrap.querySelector('.na-art.in');
    });
    await page.waitForTimeout(2000);
    const during = await page.evaluate(() => {
      const c = getComputedStyle(document.querySelector('.na-art.in'));
      return { play: c.animationPlayState, name: c.animationName, transform: c.transform };
    });
    assert.match(during.name, /na-kenburns/);
    assert.equal(during.play, 'running');
    assert.notEqual(during.transform, 'none');

    await page.evaluate(() => window.__shForecast.show('temp'));
    await page.waitForFunction(() => document.getElementById('wxAvail').classList.contains('off'));
    const leaving = await page.evaluate(() => {
      const c = getComputedStyle(document.querySelector('#wxAvail .na-art.in'));
      return { play: c.animationPlayState, name: c.animationName, transform: c.transform };
    });
    assert.match(leaving.name, /na-kenburns/, 'the animation stays applied while the card fades out');
    assert.equal(leaving.play, 'paused', 'the current frame is frozen');
    const scaleOf = (tr) => { const m = /matrix\(([^,]+)/.exec(tr); return m ? parseFloat(m[1]) : 1; };
    const d = scaleOf(during.transform);
    const l = scaleOf(leaving.transform);
    assert.ok(Math.abs(l - d) < 0.01, `the backdrop holds its frame (${leaving.transform} vs ${during.transform})`);
    assert.ok(Math.abs(l - 1.04) > 0.005, `it has not snapped back to the resting scale (${l})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('the credit line shares the Now Available label axis, even with an off-center clearlogo', { skip }, async () => {
  released = [item(9)];
  const s = await stack();
  try {
    const { ctx, page, errors } = await open(s);
    await page.waitForFunction(() => window.__shAvail && window.__shForecast);
    const fs = require('fs');
    const logo = 'data:image/png;base64,' + fs.readFileSync('/tmp/v2923-logos/left-heavy-logo.png').toString('base64');
    const art = 'data:image/jpeg;base64,' + fs.readFileSync('/tmp/v2923-logos/poster-long.jpg').toString('base64');
    await page.evaluate(({ logo, art }) => window.__shAvail.show({
      title: 'Everything Everywhere All at Once', year: 2022, runtime: 139,
      genres: ['Action', 'Comedy'], art, logo,
    }), { logo, art });
    await page.evaluate(() => window.__shForecast.show('avail'));
    await page.waitForFunction(() => {
      const wrap = document.getElementById('wxAvail');
      const logoEl = wrap && wrap.querySelector('.na-logo');
      return wrap && wrap.classList.contains('on') && logoEl && wrap.querySelector('.na-yr') && wrap.querySelector('.na-lbl') && getComputedStyle(logoEl).opacity !== '0';
    });
    const m = await page.evaluate(() => {
      const ink = (sel) => {
        const e = document.querySelector(sel);
        if (!e || e.hidden) return null;
        const target = e.querySelector('span') || e;
        const node = target.childNodes[0];
        const r = document.createRange();
        if (node && node.nodeType === 3) r.selectNodeContents(node);
        else r.selectNodeContents(target);
        const b = r.getBoundingClientRect();
        const ls = parseFloat(getComputedStyle(target).letterSpacing) || 0;
        const cx = b.x + Math.max(0, b.width - ls) / 2;
        return { cx, w: Math.max(0, b.width - ls), text: (e.textContent || '').trim() };
      };
      const box = (sel) => { const e = document.querySelector(sel); if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); return { cx: b.x + b.width / 2, w: b.width, text: (e.textContent || '').trim() }; };
      return { lbl: ink('.na-lbl'), yr: ink('.na-yr'), logo: box('.na-logo'), title: ink('.na-tt') };
    });
    assert.ok(m.lbl && m.yr && m.logo, JSON.stringify(m));
    assert.ok(Math.abs(m.lbl.cx - 640) <= 2, `the label is on the viewport center (${m.lbl.cx})`);
    assert.ok(Math.abs(m.yr.cx - 640) <= 2, `the credit is on the full page width center (${m.yr.cx})`);
    assert.ok(m.logo.w > 200, 'a wide clearlogo is showing');
    assert.equal(m.title, null, 'the text title is hidden when a logo is present');
    assert.match(m.yr.text, /2022/);

    await page.evaluate(({ art }) => window.__shAvail.show({
      title: 'Everything Everywhere All at Once', year: 2022, runtime: 139,
      genres: ['Action', 'Comedy'], art,
    }), { art });
    await page.waitForFunction(() => {
      const t = document.querySelector('#wxAvail .na-tt');
      return t && !t.hidden && t.textContent.includes('Everything');
    });
    const u = await page.evaluate(() => {
      const ink = (sel) => {
        const e = document.querySelector(sel);
        if (!e || e.hidden) return null;
        const target = e.querySelector('span') || e;
        const node = target.childNodes[0];
        const r = document.createRange();
        if (node && node.nodeType === 3) r.selectNodeContents(node);
        else r.selectNodeContents(target);
        const b = r.getBoundingClientRect();
        const ls = parseFloat(getComputedStyle(target).letterSpacing) || 0;
        const cx = b.x + Math.max(0, b.width - ls) / 2;
        return { cx, w: Math.max(0, b.width - ls), text: (e.textContent || '').trim() };
      };
      return { lbl: ink('.na-lbl'), yr: ink('.na-yr'), title: ink('.na-tt') };
    });
    assert.ok(Math.abs(u.title.cx - 640) <= 2, `the fallback title is viewport-centered (${u.title.cx})`);
    assert.ok(Math.abs(u.yr.cx - 640) <= 2, `the credit stays at the page center without a logo (${u.yr.cx})`);
    assert.ok(Math.abs(u.lbl.cx - 640) <= 2, `the label stays at 640 (${u.lbl.cx})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
