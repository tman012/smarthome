'use strict';
// Movies redesign mockup renders at the Fire HD 10 landscape viewport (853x533 CSS px at 1.5x), from the app code in this tree on mock
// Home Assistant data. Library data comes from a read-only Plex capture made outside the repo (CAPTURE=<dir with data.json and img/>):
// rows, details, art, cast and badges are the real library's; Now Playing is sample playback. Room photos come from ROOM_PHOTOS=<dir of
// <room key>.jpg> (copies of the custom uploads) or the built-in photos. A stand-in for Luma answers only the play-to-room list.
// Usage: CAPTURE=... ROOM_PHOTOS=... node tools/movies-mock-shot.js <out dir>
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const root = path.join(__dirname, '..');
const pw = require('playwright-core');
const { FIRE, CHROME } = require('./home-mock-shot');
const { createApp } = require(path.join(root, 'lib/app'));
const { startMockHa } = require(path.join(root, 'lib/mock-ha'));
const { makeStateFixtures, withLiveShape } = require(path.join(root, 'lib/state-fixture'));
const { metnoState, metnoForecasts, sunAttrs } = require(path.join(root, 'test/wx-fixtures'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SUF = process.env.SUFFIX || '';
const CAP = process.env.CAPTURE;
const cap = JSON.parse(fs.readFileSync(path.join(CAP, 'data.json'), 'utf8'));
// The 4K Movies copies (read the same way, from Plex's own stream records): 4K, Dolby Vision, HDR and Atmos.
const UHD = { 2807: { uhd: true, dv: true, hdr: true, atmos: true }, 13411: { uhd: true, dv: true, hdr: true, atmos: true } };
const qual = (rk) => { const q = cap.quality[rk] || { res: [] }; const u = UHD[rk] || {}; return { uhd: !!u.uhd || q.res.includes('4k'), dv: !!u.dv || q.dv, hdr: !!u.hdr || q.hdr, atmos: !!u.atmos || q.atmos }; };
const movie = (rk) => { const d = cap.details[rk]; if (!d) return null; const tr = (cap.extras[rk] || []).some((e) => e.subtype === 'trailer'); return { ...d, quality: qual(rk), plexTrailer: tr ? '1' : '', tmdbRating: 8.3, reviews: [
    { critic: 'Pauline Kael', source: 'The New Yorker', text: 'A sample critic review snippet from Plex, used only by the mock renderer.', fresh: true },
    { critic: 'Richard Roeper', source: 'Chicago Sun-Times', text: 'A second sample critic review snippet, marked rotten.', fresh: false }] }; };
let NOW = null;
const pool = () => { const seen = new Set(); return [...cap.home.released, ...cap.home.movies, ...cap.onDeck.map((d) => ({ kind: 'movie', rk: d.rk, title: d.title, sub: String(d.year || ''), art: d.artUrl, poster: '' }))].filter((x) => x && !seen.has(x.rk) && seen.add(x.rk)); };

const plex = {
  configured: true,
  async home() { return cap.home; },
  async movie(rk) { return movie(String(rk)); },
  async moviesHome() {
    const first = cap.home.released.find((x) => x.art);
    return {
      hero: movie(first.rk),
      continue: cap.onDeck.map((d) => ({ kind: 'movie', rk: d.rk, title: d.title, sub: String(d.year || ''), art: d.artUrl, logo: d.logoUrl, poster: '', progress: d.duration ? d.viewOffset / d.duration : 0 })),
      released: cap.home.released, recent: cap.home.movies,
    };
  },
  async nowPlaying() { return { ok: true, now: NOW }; },
  async tvs() { return []; },
  async titleArt() { return null; },
  async releasedMovies() { return []; },
  async libraries() { return { libraries: [] }; },
  async search() { return { results: [] }; },
  async moviesSearch(q) { const all = pool(); const low = String(q).toLowerCase(); return { results: all.filter((x) => x.title.toLowerCase().includes(low)) }; },
  async moviesBrowse({ sort, offset = 0, limit = 40 } = {}) {
    const all = pool().sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title) : 0));
    const items = all.slice(offset, offset + limit);
    return { items, total: all.length, offset, limit, hasMore: offset + items.length < all.length, sort };
  },
  async genres() { return { genres: [], libraries: [] }; },
  async warm() {},
  async image(req, res, sp) {
    const u = sp.get('url') || ''; const w = sp.get('w') || '';
    let hit = cap.imgMap[`${u}|${w}`];
    if (!hit) { const k = Object.keys(cap.imgMap).filter((x) => x.startsWith(`${u}|`)).sort((a, b) => Number(b.split('|')[1] || 0) - Number(a.split('|')[1] || 0))[0]; hit = k && cap.imgMap[k]; }
    if (!hit) { res.writeHead(404); res.end(); return true; }
    const body = fs.readFileSync(path.join(CAP, 'img', hit.f));
    res.writeHead(200, { 'Content-Type': hit.ct, 'Content-Length': body.length }); res.end(body); return true;
  },
};

// Luma stand-in: the play-to-room list (the real room names and order; ids and hosts are made up) and no resume point.
function fakeLuma() {
  const rooms = [['a1', 'Family Room'], ['a2', 'Living Room'], ['a3', 'Master Bedroom'], ['a4', 'Basement']]
    .map(([id, name], i) => ({ id, name, devices: [{ id: `d${i}`, host: `10.0.0.${i + 2}`, services: [{ id: `s${i}`, type: 'plex' }] }] }));
  const srv = http.createServer((req, res) => {
    const json = (o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api/settings/rooms')) return json({ rooms, defaultPlaybackTarget: { roomId: 'a1' } });
    if (req.url.startsWith('/api/plex/resume_info')) return json({ has_resume_point: false });
    return json({ success: false }, 404);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })));
}

async function stack() {
  const fixtures = withLiveShape(makeStateFixtures());
  const mock = await startMockHa({ simulate: false, fixtures, forecasts: () => metnoForecasts() });
  mock.addEntity(metnoState({ temperature: 41, condition: 'partlycloudy' }));
  mock.setState('sun.sun', { state: 'below_horizon', attributes: sunAttrs() });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-movies-'));
  if (process.env.ROOM_PHOTOS) {
    fs.mkdirSync(path.join(dataDir, 'room-images'));
    for (const f of fs.readdirSync(process.env.ROOM_PHOTOS)) if (/^[a-z0-9_]+\.jpg$/.test(f)) fs.copyFileSync(path.join(process.env.ROOM_PHOTOS, f), path.join(dataDir, 'room-images', f));
  }
  fs.copyFileSync(path.join(root, 'test/v29146-rooms-settings.json'), path.join(dataDir, 'settings.json'));
  const luma = await fakeLuma();
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', plex, lumaUrl: luma.url, lumaKey: 'mock', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); luma.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

const imgsLoaded = (page) => page.waitForFunction(() => {
  const els = [...document.querySelectorAll('.mv-root [style*="background-image"], .mv-root img')];
  const urls = els.map((e) => (e.tagName === 'IMG' ? e.src : (getComputedStyle(e).backgroundImage.match(/url\("?(.*?)"?\)/) || [])[1])).filter(Boolean);
  window.__mvImgs = window.__mvImgs || {};
  for (const u of urls) if (!window.__mvImgs[u]) { const i = new Image(); i.src = u; window.__mvImgs[u] = i; }
  return urls.every((u) => window.__mvImgs[u].complete);
}, null, { timeout: 20000 });

(async () => {
  const out = process.argv[2] || '.';
  const s = await stack();
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const errors = [];
  try {
    const page = await (await browser.newContext(FIRE)).newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 500) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    await page.clock.setFixedTime(new Date('2026-12-08T23:37:00-05:00'));
    await page.goto(s.url + '/' + (process.env.DETAILSREF ? '#detailsref=1' : ''), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-home') && document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(2500);
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('[data-hub="movies"]');
    await page.click('[data-hub="movies"]');
    await page.waitForSelector('.mv-landing .mv-card');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-landing-mock${SUF}.png`) });
    await page.evaluate(() => { const l = document.querySelector('.mv-landing'); l.scrollTop = l.scrollHeight; });
    await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-landing-scrolled-mock${SUF}.png`) });
    await page.evaluate(() => { document.querySelector('.mv-landing').scrollTop = 0; });
    // v2.9.204: each rail scrolled to its end shows the View All tile; the end tile opens the rail's View All page.
    for (const rail of ['continue_watching', 'new_releases', 'recently_added']) {
      await page.evaluate((r) => { const c = document.querySelector(`.mv-row[data-rail="${r}"] .mv-cards`); if (c) c.scrollLeft = c.scrollWidth; }, rail);
    }
    await page.evaluate(() => { const l = document.querySelector('.mv-landing'); l.scrollTop = l.scrollHeight; });
    await imgsLoaded(page); await sleep(1200);
    console.log('rails', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.mv-row')].map((r) => { const c = r.querySelector('.mv-cards'); const cards = [...c.querySelectorAll('.mv-card')]; const w = cards[0].getBoundingClientRect().width; return { rail: r.dataset.rail, movies: cards.filter((x) => !x.classList.contains('mv-more')).length, more: !!c.lastElementChild.classList.contains('mv-more'), tileW: Math.round(w), fits: Math.round((c.clientWidth + 1) / (w + 14 * w / 322) * 10) / 10, atEnd: Math.round(c.scrollWidth - c.clientWidth - c.scrollLeft) }; }))));
    await page.screenshot({ path: path.join(out, `movies-rail-end-mock${SUF}.png`) });
    await page.click('.mv-row[data-rail="new_releases"] .mv-more');
    await page.waitForSelector('.mv-browsepg .mv-card');
    console.log('end tile opened browse:', await page.evaluate(() => document.querySelector('.mv-browsepg h1, .mv-browsepg .mv-head-l')?.textContent.trim()));
    await page.click('.mv-browsepg [data-back]');
    await page.waitForSelector('.mv-landing .mv-card');
    await page.evaluate(() => { document.querySelector('.mv-landing').scrollTop = 0; document.querySelectorAll('.mv-cards').forEach((c) => { c.scrollLeft = 0; }); });
    await page.click('[data-search]');
    await page.waitForSelector('[data-q]');
    await page.type('[data-q]', process.env.QUERY || 'the', { delay: 30 });
    await page.waitForSelector('.mv-searchpg .mv-card');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-search-mock${SUF}.png`) });
    await page.click('.mv-searchpg [data-back]');
    await page.waitForSelector('.mv-landing .mv-card');
    await page.click('[data-all="browse"]');
    await page.waitForSelector('.mv-browsepg .mv-card');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-browse-mock${SUF}.png`) });
    await page.click('.mv-browsepg [data-back]');
    await page.waitForSelector('.mv-landing .mv-card');
    await page.click(`.mv-card[data-rk="${process.env.DETAIL_RK || '95434'}"]`);
    await page.waitForSelector('.mv-details, .dr-page');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-details-mock${SUF}.png`) });
    console.log('details boxes', JSON.stringify(await page.evaluate(() => { const R = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }; return { title: R('.mv-details .mv-caps.big'), acts: R('.mv-details .mv-acts'), people: R('.mv-people'), cast: R('.mv-cast') }; })));
    for (const k of ['info', 'reviews']) {
      await page.click(`.mv-details [data-${k}]`);
      await page.waitForSelector(`.mv-pop[data-pop="${k}"]`);
      await sleep(700);
      await page.screenshot({ path: path.join(out, `movies-${k}-popup-mock${SUF}.png`) });
      await page.click('.mv-popx');
      await page.waitForSelector('[data-popwrap]', { state: 'detached' });
    }
    await page.click('.mv-details [data-back]');
    await page.waitForSelector('.mv-landing .mv-card');
    await page.click(`.mv-card[data-rk="${process.env.DETAIL_RK || '95434'}"]`);
    await page.waitForSelector('.mv-details, .dr-page');
    await page.click('.mv-details [data-play]', { force: true });
    await sleep(800);
    console.log('after play click:', await page.evaluate(() => ({ modal: !!document.querySelector('.mv-modal'), details: !!document.querySelector('.mv-details'), landing: !!document.querySelector('.mv-landing'), top: document.elementFromPoint(480, 450)?.outerHTML.slice(0, 120) })));
    await page.waitForSelector('.mv-modal .mv-room');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-where-to-watch-mock${SUF}.png`) });
    // The sending indicator, on intercepted calls only (nothing is ever sent to a room).
    let mode = 'ok';
    await page.route('**/api/luma/play', async (r) => { await sleep(2500); return mode === 'ok' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, room: 'Family Room' }) }) : r.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false}' }); });
    await page.click('.mv-room:nth-child(2)');
    await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-sending-mock${SUF}.png`) });
    await page.waitForSelector('.mv-room.ok');
    await page.screenshot({ path: path.join(out, `movies-sent-mock${SUF}.png`) });
    await page.waitForSelector('[data-modal]', { state: 'detached', timeout: 6000 });
    await page.click('.mv-details [data-play]'); await page.waitForSelector('.mv-modal .mv-room'); await sleep(600);
    mode = 'err';
    await page.click('.mv-room:nth-child(3)');
    await page.waitForSelector('.mv-room.err', { timeout: 8000 });
    await sleep(300);
    await page.screenshot({ path: path.join(out, `movies-send-failed-mock${SUF}.png`) });
    const d = movie(process.env.DETAIL_RK || '95434');
    // Sample playback: the details' movie 54:08 in, on the Family Room SHIELD in Plezy.
    NOW = { rk: d.rk, title: d.title, year: d.year, runtime: d.runtime, state: 'playing', pos: 3248, dur: d.runtime * 60, room: 'Family Room', tv: '', app: 'Plezy', backdrop: d.backdrop, logo: d.logo, poster: d.poster };
    await page.click('.mv-modal [data-close]');
    await page.addStyleTag({ content: '#mpo, .mpo { display: none !important; }' });
    await page.evaluate(() => { const u = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/js\/movies\.js/.test(n)) || '/js/movies.js'; return import(u).then((m) => m.showNowPlaying()); });
    await page.waitForSelector('.mv-now');
    await imgsLoaded(page); await sleep(900);
    await page.screenshot({ path: path.join(out, `movies-now-playing-mock${SUF}.png`) });
    if (errors.length) console.log('page errors:', errors.slice(0, 10));
  } finally { await browser.close(); await s.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
