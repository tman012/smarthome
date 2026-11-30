'use strict';
// Season episodes: a status orb on each still (green in the library, red missing, blue not yet aired),
// no play button or In Library chip, and a tap on an owned row opens the existing Rooms picker. Nothing is played.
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
  '/api/home': { rails: [{ id: '3', type: 'show', title: 'TV Shows', items: [{ key: '31', show_key: '30', title: 'A Show', subtitle: 'S1 E1' }] }] },
  '/api/plex/tv/30': { title: 'A Show', year: 2020, tmdb_id: 5, tvdb_id: 6, summary: 'A show about things that happen to people over several seasons.', cast: [{ tag: 'Jane Doe', role: 'Hero' }] },
  '/api/plex/tv/30/seasons': { seasons: [{ index: 1, ratingKey: 301, leafCount: 1 }] },
  '/api/tv/seasons/5': { seasons: [{ season_number: 1, episodes: [
    { episode_number: 1, name: 'One', air_date: '2020-01-01', runtime: 42, overview: 'The first one.', still_path: '/stillone1.jpg' },
    { episode_number: 2, name: 'Two', air_date: '2020-01-08', runtime: 42, overview: 'The second one.' },
    { episode_number: 3, name: 'Three', air_date: '2099-12-31', runtime: 42, overview: 'Not yet.' },
  ] }] },
  '/api/settings/rooms': ROOMS,
  '/api/plex/resume_info/401': { has_resume_point: false, offset_ms: 0 },
};

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

test('season rows use a status orb, have no play button, and an owned row opens Rooms without starting playback', { skip }, async () => {
  const writes = [];
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const p = u.pathname + u.search;
    if ((o.method || 'GET') === 'POST') {
      writes.push({ url: u.pathname, body: JSON.parse(o.body || '{}') });
      return new Response('{}', { status: 404 });
    }
    if (p.startsWith('/api/tv/ownership/6')) {
      return new Response(JSON.stringify({ episodes: { s1e1: { owned: true, rating_key: '401', runtime: 42 } } }), { status: 200 });
    }
    const hit = J[p] || J[u.pathname];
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
    await page.waitForFunction(() => document.body.dataset.view === 'home' || document.body.dataset.view === 'room');
    await openPill(page, 'media');
    await page.waitForSelector('.sheet.media .md-pc[data-k="show"]');
    await page.click('.sheet.media .md-pc[data-k="show"]');
    await page.waitForSelector('.sheet.media .md-x.in [data-act="seasons"]');
    await page.click('.sheet.media .md-x.in [data-act="seasons"]');
    await page.waitForSelector('.sheet.media .md-seas.in .md-ep');
    await page.waitForFunction(() => document.querySelectorAll('.sheet.media .md-seas.in .md-ep').length === 3);
    const info = await page.$eval('.sheet.media .md-seas.in', (lay) => {
      const rows = [...lay.querySelectorAll('.md-ep')].map((row) => ({
        tag: row.tagName.toLowerCase(),
        title: (row.querySelector('.md-etx b') || {}).textContent || '',
        orb: ((row.querySelector('.md-orb') || {}).className || '').replace(/\s+/g, ' ').trim(),
        act: row.getAttribute('data-act') || '',
        rk: row.getAttribute('data-rk') || '',
      }));
      return {
        rows,
        playBtn: !!lay.querySelector('.md-epp, [data-act="playep"] svg, .md-ep [aria-label="Play"] svg'),
        inLibrary: /In Library/.test(lay.textContent),
      };
    });
    assert.deepEqual(info.rows, [
      { tag: 'button', title: '1. One', orb: 'md-orb own', act: 'playep', rk: '401' },
      { tag: 'div', title: '2. Two', orb: 'md-orb miss', act: '', rk: '' },
      { tag: 'div', title: '3. Three', orb: 'md-orb up', act: '', rk: '' },
    ]);
    assert.equal(info.playBtn, false, 'no play buttons');
    assert.equal(info.inLibrary, false, 'no In Library chip');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'seasons-list.png') });

    await page.click('.sheet.media .md-eps .md-ep:nth-child(2)');
    await page.waitForTimeout(200);
    assert.equal(await page.$('.sheet.media .md-lay, .sheet.media .fx-pick'), null, 'a missing episode does not open a popup');
    assert.deepEqual(writes, []);

    await page.click('.sheet.media .md-ep[data-act="playep"]');
    await page.waitForSelector('.sheet.media .fx-pick [data-room="fam"]');
    const popup = await page.$eval('.sheet.media .md-lay.in .fx-pick', (el) => {
      const r = el.getBoundingClientRect();
      const lay = el.closest('.md-lay').getBoundingClientRect();
      return {
        title: (el.querySelector('.fx-h') || {}).textContent || '',
        sub: (el.querySelector('.fx-sub') || {}).textContent || '',
        chips: el.querySelectorAll('.fx-room .fx-chip svg').length,
        rooms: [...el.querySelectorAll('[data-room]')].map((b) => b.textContent.trim()),
        cx: Math.round(r.left + r.width / 2),
        mid: Math.round(lay.left + lay.width / 2),
      };
    });
    assert.equal(popup.title, 'Watch');
    assert.equal(popup.sub, 'A Show \u00b7 Season 1, Episode 1');
    assert.deepEqual(popup.rooms, ['Family Room']);
    assert.equal(popup.chips, 1);
    assert.ok(Math.abs(popup.cx - popup.mid) <= 4, `centered ${JSON.stringify(popup)}`);
    assert.deepEqual(writes, [], 'Rooms opens; nothing is sent yet');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'seasons-popup.png') });

    await page.locator('.sheet.media .md-lay').click({ position: { x: 8, y: 8 } });
    await page.waitForFunction(() => !document.querySelector('.sheet.media .md-lay'));
    assert.deepEqual(writes, [], 'closing the picker starts no playback');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await app.close(); await mock.close(); }
});
