'use strict';
// Fire-tablet (1280x800 / 853x533 @1.5x) previews for v2.9.145: the Media hub (no "Media" header, large
// artwork buttons), Movies (no Recently Added TV) and TV (Coming Soon from Luma's TV calendar above
// Recently Added TV), each with the glass sidebar. A fake Luma only (real titles snapshotted read-only).
const fs = require('fs');
const path = require('path');
const pw = require('playwright-core');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const OUT = process.argv[2] || '/workspace/design/smarthome-v29145-preview';
const SNAP = process.env.SNAP_DIR || '/workspace/smarthome-lights-main/notes';
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

const home = JSON.parse(fs.readFileSync(path.join(SNAP, 'sh-media-snap/home.json'), 'utf8'));
const week = JSON.parse(fs.readFileSync(path.join(SNAP, 'luma-tv-week-20261202.json'), 'utf8'));
const rkOf = (x) => x.rk;
const item = (x) => ({ key: x.rk, show_key: x.rk, title: x.title, subtitle: x.sub, poster_url: `/library/metadata/${x.rk}/thumb/1` });
const J = {
  '/api/home': { rails: [
    { id: '1', type: 'movie', title: 'Recently Released', items: home.released.slice(0, 12).map(item) },
    { id: '2', type: 'movie', title: 'Movies', items: home.movies.slice(0, 12).map(item) },
    { id: '3', type: 'show', title: 'TV Shows', items: home.shows.slice(0, 12).map(item) },
  ] },
  '/api/home/libraries': { libraries: [
    { id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true },
    { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true },
  ] },
};
function calendar(u) {
  const start = u.searchParams.get('start');
  const days = Number(u.searchParams.get('days') || 7);
  const end = new Date(Date.parse(`${start}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
  const eps = week.filter((r) => r.air_date >= start && r.air_date < end).map((r, i) => ({
    episode_id: i + 1, series_id: i + 1, tmdb_id: 1000 + i, monitored: true, show: r.show, year: 2026,
    poster_path: r.poster_path, season: r.s, episode: r.n, title: r.title, air_date: r.air_date, airstamp: r.airstamp,
    runtime: 30, banner_url: r.banner_url, backdrop_path: r.backdrop_path, downloaded: false, quality: null, grab: null,
  }));
  return { start, days, episodes: eps, libraries: 1, refreshed_at: null, refreshing: 0 };
}
function img(file) {
  try { return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': 'image/jpeg' } }); } catch { return new Response('', { status: 404 }); }
}
const fetchImpl = async (url, o = {}) => {
  const u = new URL(url);
  if ((o.method || 'GET') !== 'GET') return new Response('{}', { status: 200 });
  if (u.pathname === '/api/img/tmdb') return img(path.join(SNAP, 'posters', (u.searchParams.get('path') || '').replace(/^\//, '')));
  if (u.pathname === '/api/img/plex') { const m = (u.searchParams.get('url') || '').match(/metadata\/(\d+)\//); return img(path.join(SNAP, 'sh-media-snap/img', `${m ? m[1] : 'x'}.jpg`)); }
  if (u.pathname === '/api/settings/tv/calendar') return new Response(JSON.stringify(calendar(u)), { status: 200 });
  if (u.pathname === '/api/library/browse/cached' || u.pathname === '/api/library/browse') {
    const name = u.searchParams.get('library');
    const list = name === 'TV Shows' ? home.shows : home.movies;
    return new Response(JSON.stringify({ movies: list.slice(0, 12).map((x) => ({ rating_key: Number(x.rk), title: x.title, year: Number(x.sub) || 2020, type: name === 'TV Shows' ? 'show' : 'movie', thumbPath: `/library/metadata/${x.rk}/thumb/1` })), total: 12, from_cache: true, has_more: false }), { status: 200 });
  }
  const hit = J[u.pathname];
  return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
};

async function shot(page, name) {
  const f = path.join(OUT, name);
  await page.screenshot({ path: f });
  console.log('wrote', f);
}
async function sideInfo(page) {
  return page.evaluate(() => {
    const side = document.querySelector('.cp-side');
    const r = side.getBoundingClientRect();
    const x = r.left + r.width / 2; const y = r.top + r.height * 0.75;
    const top = document.elementsFromPoint(x, y).slice(0, 4).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ').join('.')}`);
    const cs = getComputedStyle(side);
    return { top, bg: cs.backgroundColor, blur: cs.backdropFilter, rootBg: getComputedStyle(document.querySelector('.cp-root')).backgroundImage.slice(0, 60) };
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const luma = createLuma({ base: 'http://luma.test', key: 'k', log: { log() {}, warn() {}, error() {} }, fetchImpl });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.cp-grid .cp-room') && document.getElementById('cpClock'));
  await page.waitForTimeout(1200);

  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mcard[data-hub="movies"]');
  await page.waitForTimeout(900);
  await shot(page, 'preview-media.png');
  console.log('media side', JSON.stringify(await sideInfo(page)));

  await page.click('.cp-mcard[data-hub="movies"]');
  await page.waitForSelector('.sheet.media .md-rail .md-pc');
  await page.waitForTimeout(1500);
  await shot(page, 'preview-movies.png');
  console.log('movies rails', JSON.stringify(await page.$$eval('.sheet.media .md-rail h3', (h) => h.map((x) => x.textContent))));
  console.log('movies side', JSON.stringify(await sideInfo(page)));

  await page.click('.cp-nav button[data-tab="media"]');
  await page.waitForSelector('.cp-mcard[data-hub="shows"]');
  await page.waitForTimeout(400);
  await page.click('.cp-mcard[data-hub="shows"]');
  await page.waitForSelector('.sheet.media .md-pc');
  await page.waitForFunction(() => document.querySelector('.sheet.media [data-cs] .md-pc') || document.querySelector('.sheet.media [data-lib-grid] .md-pc'));
  await page.waitForTimeout(1800);
  await shot(page, 'preview-tv.png');
  console.log('tv rails', JSON.stringify(await page.$$eval('.sheet.media h3', (h) => h.map((x) => x.textContent))));
  console.log('tv side', JSON.stringify(await sideInfo(page)));
  console.log('errors', JSON.stringify(errors));
  await browser.close();
  await app.close();
  await mock.close();
})().catch((e) => { console.error(e); process.exit(1); });
