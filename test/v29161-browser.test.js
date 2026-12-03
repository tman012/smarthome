'use strict';
// v2.9.161 on the Fire tablet (853x533 @1.5x):
// - Media detail Play/Sources/Cast/Reviews sit with comfortable bottom clearance.
// - Opening Cast renders real Plex actor photos (metadata-static.plex.tv proxied
//   through /api/luma/img/plex). An actor with no Plex thumb shows initials, not a broken box.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { createPlexLib } = require('../lib/plex-lib');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const VW = 853;
const VH = 533;
const JPEG = fs.readFileSync(path.join(__dirname, 'fixtures/cast-thumb.jpg'));
const STATIC_THUMB = 'https://metadata-static.plex.tv/c/people/c62a515be2d7eea53d57d8394e7fb621.jpg';
const STATIC_THUMB_2 = 'https://metadata-static.plex.tv/people/11ad404a1e7828279a427383932aaf43.jpg';
const PLOT = 'Marc is a twelve-year-old who trains with his uncle Jake and learns that self-discipline, courage, and kindness beat any playground bully. A family comedy with a real martial-arts heart, set over one unforgettable summer.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mc(meta, extra = {}) {
  return { MediaContainer: { size: meta.length, totalSize: extra.totalSize != null ? extra.totalSize : meta.length, Metadata: meta, Directory: extra.Directory, ...extra } };
}

function movieMeta() {
  return {
    ratingKey: '11', title: 'Way of the Warrior Kid', titleSort: 'Way of the Warrior Kid', year: 2026,
    type: 'movie', addedAt: 9000, originallyAvailableAt: '2026-01-01', rating: 7,
    thumb: '/library/metadata/11/thumb/5', art: '/library/metadata/11/art/5',
    clearLogo: '/library/metadata/11/clearLogo/5',
    Image: [
      { type: 'coverPoster', url: '/library/metadata/11/thumb/5' },
      { type: 'background', url: '/library/metadata/11/art/5' },
      { type: 'clearLogo', url: '/library/metadata/11/clearLogo/5' },
    ],
    Genre: [{ tag: 'Family' }, { tag: 'Comedy' }, { tag: 'Action' }],
    summary: PLOT, contentRating: 'PG-13', duration: 107 * 60000,
    Guid: [{ id: 'tmdb://77' }], librarySectionTitle: 'Movies',
    Director: [{ tag: 'McG', thumb: STATIC_THUMB }],
    Role: [
      { tag: 'Chris Pratt', role: 'Jake', thumb: STATIC_THUMB },
      { tag: 'Jude Hill', role: 'Marc', thumb: STATIC_THUMB_2 },
      { tag: 'Linda Cardellini', role: 'Sarah', thumb: '/library/people/99/thumb/7' },
      { tag: 'No Photo Kid', role: 'Extra' },
    ],
  };
}

function showMeta() {
  return {
    ratingKey: '30', title: 'A Show', titleSort: 'A Show', year: 2020, type: 'show', addedAt: 8000,
    thumb: '/library/metadata/30/thumb/5', art: '/library/metadata/30/art/5',
    Genre: [{ tag: 'Drama' }], summary: PLOT, contentRating: 'TV-14', childCount: 2,
    Director: [], Role: [
      { tag: 'Jane Doe', role: 'Hero', thumb: STATIC_THUMB },
      { tag: 'Sam Extra', role: 'Neighbor' },
    ],
  };
}

async function plexServer() {
  const movie = movieMeta();
  const show = showMeta();
  const sections = { MediaContainer: { Directory: [
    { key: '1', title: 'Movies', type: 'movie' },
    { key: '2', title: 'TV Shows', type: 'show' },
  ] } };
  const srv = http.createServer((req, res) => {
    if (req.headers['x-plex-token'] !== 'tok-test') { res.writeHead(401); res.end(); return; }
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/photo/:/transcode' || /^\/library\/metadata\/\d+\/(thumb|art|clearLogo)\//.test(u.pathname) || /^\/library\/people\/\d+\/thumb\/\d+$/.test(u.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return;
    }
    if (u.pathname === '/library/sections') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(sections)); return; }
    if (u.pathname === '/library/sections/1/all') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mc([movie], { totalSize: 1 }))); return;
    }
    if (u.pathname === '/library/sections/2/all') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mc([show], { totalSize: 1 }))); return;
    }
    if (u.pathname === '/library/sections/1/genre' || u.pathname === '/library/sections/2/genre') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ MediaContainer: { Directory: [] } })); return;
    }
    if (u.pathname === '/library/metadata/11') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mc([movie]))); return;
    }
    if (u.pathname === '/library/metadata/30') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mc([show]))); return;
    }
    if (u.pathname === '/library/metadata/30/children') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mc([{ ratingKey: '301', type: 'season', index: 1, title: 'Season 1', leafCount: 2, thumb: '/library/metadata/301/thumb/5' }]))); return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

async function staticServer() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push({ url: req.url, token: req.headers['x-plex-token'] ? 'set' : '' });
    if (req.url && /\/people\/[0-9a-f]+\.jpg$/i.test((req.url || '').split('?')[0])) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { hits, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-v29161-'));
  fs.copyFileSync(path.join(__dirname, 'v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const up = await plexServer();
  const st = await staticServer();
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir: path.join(dataDir, 'plex-cache'), log: { log() {}, warn() {} }, warm: false, staticOrigin: st.base });
  const luma = createLuma({ base: 'http://luma.test', key: 'k', log: {}, plex, fetchImpl: async () => new Response('{}', { status: 404 }) });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, plex, luma });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return {
    mock, app, plex, up, st, url: `http://127.0.0.1:${port}`,
    close: async () => {
      await app.close(); await mock.close(); plex.close(); await up.close(); await st.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function openMedia(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-open') && document.querySelector('.cp-grid .cp-room'));
  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mcard[data-hub="movies"]');
  await page.click('.cp-mcard[data-hub="movies"]');
  await page.waitForSelector('.sheet.media .md-pc, .sheet.media .md-rail');
  await sleep(250);
  return { ctx, page, errors };
}

function layoutOf(kind) {
  return () => {
    const x = document.querySelector('.sheet.media .md-x');
    const acts = document.querySelector('.md-acts');
    const plot = document.querySelector('.md-plot');
    const logo = document.querySelector('.md-logo');
    const meta = document.querySelector('.md-meta');
    const back = document.querySelector('.md-x .hub-back, .md-ex .hub-back, .md-x [data-act="back"]');
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
    };
    const xr = box(x);
    const ar = box(acts);
    const pills = [...document.querySelectorAll('.md-acts .md-pill')].map((p) => ({ name: p.textContent.trim(), ...box(p) }));
    return {
      kind: document.querySelector('.md-ex') && document.querySelector('.md-ex').getAttribute('data-detail-kind'),
      vh: innerHeight, vw: innerWidth,
      x: xr, acts: ar, plot: box(plot), logo: box(logo), meta: box(meta), back: box(back), pills,
      gap: ar && xr ? xr.b - ar.b : null,
      viewportGap: ar ? innerHeight - ar.b : null,
    };
  };
}

function inView(b, slop = 1.5) {
  return b && b.l >= -slop && b.t >= -slop && b.r <= VW + slop && b.b <= VH + slop;
}

test('Media detail action buttons have comfortable bottom clearance on the Fire pane, for a movie and a show', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openMedia(s);
    await page.waitForSelector('.sheet.media .md-pc[data-k="movie"][data-rk="11"], .sheet.media .md-pc[data-rk="11"]');
    await page.click('.sheet.media .md-pc[data-rk="11"]');
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="play"]');
    await sleep(300);
    const movie = await page.evaluate(layoutOf());
    assert.equal(movie.kind, 'movie');
    assert.ok(movie.gap >= 36, `movie button bottom clearance ${movie.gap}px should be at least 36px`);
    assert.ok(movie.viewportGap >= 36, `movie buttons are ${movie.viewportGap}px from the viewport bottom`);
    assert.ok(movie.gap <= 90, `movie clearance ${movie.gap}px should not climb into the artwork`);
    for (const k of ['acts', 'plot', 'logo', 'meta', 'back']) {
      assert.ok(inView(movie[k]), `${k} stays in the 853×533 pane ${JSON.stringify(movie[k])}`);
    }
    assert.ok(movie.acts.t >= movie.plot.b - 2, 'pills do not overlap the synopsis');
    assert.ok(movie.pills.length >= 3, `pills present ${movie.pills.map((p) => p.name).join(',')}`);
    for (const p of movie.pills) assert.ok(inView(p), `${p.name} clipped ${JSON.stringify(p)}`);
    console.log('movie button clearance', movie.gap, 'viewportGap', movie.viewportGap);

    await page.click('.sheet.media [data-act="back"]');
    await page.waitForFunction(() => !document.querySelector('.sheet.media.md-open') || !document.querySelector('.sheet.media .md-x.in .md-acts'));
    await sleep(300);
    await page.waitForSelector('.sheet.media [data-libs], .sheet.media .md-pc');
    // The TV rail can sit below the fold on 853×533; open it from Libraries instead.
    if (await page.$('.sheet.media [data-libs]')) {
      await page.click('.sheet.media [data-libs]');
      await page.waitForSelector('.sheet.media [data-lib="TV Shows"]');
      await page.click('.sheet.media [data-lib="TV Shows"]');
    } else {
      await page.evaluate(() => {
        const sc = document.querySelector('.sheet.media [data-scroll], .sheet.media .md-scroll');
        if (sc) sc.scrollTop = sc.scrollHeight;
      });
    }
    const showSel = '.sheet.media .md-pc[data-k="show"][data-rk="30"], .sheet.media .md-pc[data-rk="30"]';
    await page.waitForSelector(showSel, { timeout: 8000 });
    await page.locator(showSel).first().scrollIntoViewIfNeeded();
    await page.click(showSel);
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="watch"], .sheet.media .md-x.in .md-acts [data-act="play"], .sheet.media .md-x.in .md-acts [data-act="shuffle"]');
    await sleep(300);
    const show = await page.evaluate(layoutOf());
    assert.equal(show.kind, 'show');
    assert.ok(show.gap >= 36, `show button bottom clearance ${show.gap}px should be at least 36px`);
    assert.ok(show.viewportGap >= 36, `show buttons are ${show.viewportGap}px from the viewport bottom`);
    for (const k of ['acts', 'plot', 'logo', 'meta', 'back']) {
      assert.ok(inView(show[k]), `show ${k} stays in the pane ${JSON.stringify(show[k])}`);
    }
    assert.ok(show.acts.t >= show.plot.b - 2, 'show pills do not overlap the synopsis');
    console.log('show button clearance', show.gap, 'viewportGap', show.viewportGap);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});

test('Cast photos come from the Plex image proxy and render; a missing thumb shows initials', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await openMedia(s);
    await page.waitForSelector('.sheet.media .md-pc[data-rk="11"]');
    await page.click('.sheet.media .md-pc[data-rk="11"]');
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="cast"]');
    const api = await page.evaluate(async () => {
      const r = await fetch('/api/luma/movie/11');
      return r.json();
    });
    const withPhoto = (api.cast || []).filter((c) => c.photo);
    const without = (api.cast || []).filter((c) => !c.photo);
    assert.ok(withPhoto.length >= 3, `expected proxied photos, got ${JSON.stringify(api.cast)}`);
    assert.ok(without.some((c) => c.name === 'No Photo Kid'));
    for (const c of withPhoto) {
      assert.ok(c.photo.startsWith('/api/luma/img/plex?url='), c.photo);
      const imgRes = await page.evaluate(async (src) => {
        const r = await fetch(src);
        const buf = new Uint8Array(await r.arrayBuffer());
        return { status: r.status, type: r.headers.get('content-type') || '', len: buf.length, b0: buf[0], b1: buf[1] };
      }, c.photo);
      assert.equal(imgRes.status, 200, `${c.name} image ${imgRes.status}`);
      assert.match(imgRes.type, /image\//);
      assert.ok(imgRes.len > 32);
      assert.equal(imgRes.b0, 0xff);
      assert.equal(imgRes.b1, 0xd8);
    }
    assert.ok(s.st.hits.every((h) => h.token === ''), 'Plex token was not sent to the static photo host');

    await page.click('.sheet.media .md-x.in [data-act="cast"]');
    await page.waitForSelector('.md-shelf.in .md-person');
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('.md-shelf .md-person img')];
      return imgs.length >= 3 && imgs.every((im) => im.complete && im.naturalWidth > 0);
    });
    const ui = await page.evaluate(() => [...document.querySelectorAll('.md-shelf .md-person')].map((el) => {
      const img = el.querySelector('img');
      return {
        name: (el.querySelector('b') && el.querySelector(':scope > b') && el.querySelector(':scope > b').textContent) || '',
        initials: (el.querySelector('.md-ph b') || {}).textContent || '',
        hasImg: !!img,
        complete: !!(img && img.complete),
        naturalWidth: img ? img.naturalWidth : 0,
        src: img ? img.getAttribute('src') : '',
      };
    }));
    const photoPeople = ui.filter((p) => p.hasImg);
    const fallback = ui.find((p) => /No Photo/.test(p.name) || p.initials === 'NP');
    assert.ok(photoPeople.length >= 3, JSON.stringify(ui));
    for (const p of photoPeople) {
      assert.equal(p.complete, true, p.name);
      assert.ok(p.naturalWidth > 0, `${p.name} naturalWidth ${p.naturalWidth}`);
      assert.ok(p.src.startsWith('/api/luma/img/plex?url='), p.src);
    }
    assert.ok(fallback, 'actor without a Plex thumb is listed');
    assert.equal(fallback.hasImg, false, 'no broken image for a missing thumb');
    assert.ok(fallback.initials.length >= 1, `initials fallback ${fallback.initials}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
