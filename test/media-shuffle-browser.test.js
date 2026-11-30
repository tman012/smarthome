'use strict';
// v2.9.13: Shuffle for a library TV show in the Media details popup. The pill sits in the one centered row; a tap opens the same
// Rooms picker, and a room shuffles the show there through Luma's own play queue. A fake Luma only; nothing real is contacted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { openPill } = require('./helpers');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const SHOTS = process.env.SHOT_DIR || '';

const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', host: '10.0.0.9', services: [{ id: 's1', type: 'plex' }] }] }], defaultPlaybackTarget: { roomId: 'fam' } };
const J = {
  '/api/home': { rails: [{ id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013' }] }, { id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E2' }] }] },
  '/api/plex/movie/11': { title: 'A Movie', year: 2013, tmdb_id: 77, duration: 6704096, summary: 'Plot', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/tv/30': { title: 'A Show', year: 2020, tmdb_id: 5, tvdb_id: 6, summary: 'A show about things that happen to people over several seasons.', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/tv/30/seasons': { seasons: [{ index: 1, ratingKey: 301, leafCount: 2 }] },
  '/api/tv/seasons/5': { seasons: [{ season_number: 1, episodes: [{ episode_number: 1, name: 'One' }, { episode_number: 2, name: 'Two' }] }] },
  '/api/settings/rooms': ROOMS,
};

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('a library show has a Shuffle pill in the one centered row; Rooms then a room shuffles it through Luma\'s play queue; a movie has none', { skip }, async () => {
  const writes = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const p = u.pathname + u.search;
    if ((o.method || 'GET') === 'POST') {
      writes.push({ url: u.pathname, body: JSON.parse(o.body || '{}') });
      if (u.pathname === '/api/plex/playqueue') return new Response('{"success":true,"play_queue_id":77}', { status: 200 });
      if (u.pathname === '/api/player/play') return new Response('{"success":true}', { status: 200 });
      return new Response('{}', { status: 404 });
    }
    const hit = J[p] || J[u.pathname];
    if (p.startsWith('/api/tv/ownership/6')) return new Response('{"episodes":{}}', { status: 200 });
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} }, luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/?room=kitchen`);
    await page.waitForSelector('#homeBtn');
    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media .md-pc[data-k="show"]');
    await page.click('.sheet.media .md-pc[data-k="show"]');
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="shuffle"]');
    await page.waitForTimeout(600);
    const row = await page.$eval('.sheet.media .md-x.in .md-acts', (a) => { const ps = [...a.querySelectorAll('.md-pill')]; const x = a.closest('.md-x').getBoundingClientRect(); const r = a.getBoundingClientRect(); return { names: ps.map((p) => p.textContent.trim()), rows: new Set(ps.map((p) => Math.round(p.getBoundingClientRect().top))).size, left: Math.round(r.left - x.left), right: Math.round(x.right - r.right) }; });
    assert.equal(row.rows, 1, JSON.stringify(row));
    assert.ok(Math.abs(row.left - row.right) <= 2, `centered ${JSON.stringify(row)}`);
    assert.deepEqual(row.names.slice(0, 2), ['Watch', 'Shuffle']);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'show-shuffle-pill.png') });
    await page.click('.sheet.media .md-x.in [data-act="shuffle"]');
    await page.waitForSelector('.sheet.media .md-rooms [data-room="fam"]');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'show-shuffle-rooms.png') });
    assert.deepEqual(writes, [], 'Rooms opens; nothing is sent yet');
    await page.click('.sheet.media .md-rooms [data-room="fam"]');
    await page.waitForFunction(() => /Shuffling in Family Room/.test(document.body.textContent));
    for (let i = 0; i < 40 && writes.length < 2; i++) await page.waitForTimeout(50);
    assert.deepEqual(writes, [{ url: '/api/plex/playqueue', body: { rating_key: 30, shuffle: true } }, { url: '/api/player/play', body: { rating_key: 30, client_ip: '10.0.0.9', room_id: 'fam', resume_offset: 0, play_queue_id: 77, device_id: 'd1', service_id: 's1' } }]);
    await page.click('.sheet.media [data-act="back"]');
    await page.waitForTimeout(600);
    await page.click('.sheet.media .md-pc[data-k="movie"]');
    await page.waitForSelector('.sheet.media .md-x.in .md-acts [data-act="play"]');
    assert.equal(await page.$('.sheet.media .md-x.in [data-act="shuffle"]'), null, 'no Shuffle on a movie');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
