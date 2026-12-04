'use strict';
// v2.9.176: shared by test/sidebar-backdrop-browser.test.js and tools/sidebar-audit.js. A mock home (Home Assistant, Plex sessions, a small
// Media library) and a list of every screen, sub-view and overlay of the panel, each with a way to open it. Nothing here calls a real service.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { createLuma } = require('../lib/luma');
const { startMockHa, placeholderPng } = require('../lib/mock-ha');
const F = require('../lib/state-fixture');
const { startMockPlex, movieSession, solidPng } = require('./mock-plex');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

const ROOMS = { rooms: [{ id: 'fam', name: 'Family Room', devices: [{ id: 'd1', host: '10.0.0.9', services: [{ id: 's1', type: 'plex' }] }] }], defaultPlaybackTarget: { roomId: 'fam' } };
const movie = (i) => ({ rating_key: 1000 + i, title: `Title ${String(i + 1).padStart(3, '0')}`, year: 2000 + (i % 26), type: 'movie', poster_url: `/api/img/plex?url=${encodeURIComponent(`/library/metadata/${1000 + i}/thumb/5`)}` });
const LIBS = { libraries: [{ id: '2', title: 'Movies', type: 'movie', source: 'plex', enabled: true }, { id: '3', title: 'TV Shows', type: 'show', source: 'plex', enabled: true }] };
const J = {
  '/api/home': { rails: [
    { id: '1', type: 'movie', title: 'Recently Released', items: [{ key: '9', title: 'A New Film', subtitle: '2026' }] },
    { id: '2', type: 'movie', title: 'Movies', items: [{ key: '11', title: 'A Movie', subtitle: '2013' }] },
  ] },
  '/api/home/libraries': LIBS,
  '/api/plex/movie/1000': { title: 'Title 001', year: 2000, tmdb_id: 77, duration: 6704096, summary: 'Plot', cast: [{ tag: 'Jane Doe', role: 'Hero' }], backdrop_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F1000%2Fart%2F5', poster_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F1000%2Fthumb%2F5' },
  '/api/plex/movie/11': { title: 'A Movie', year: 2013, tmdb_id: 77, duration: 6704096, summary: 'Plot', cast: [{ tag: 'Jane Doe', role: 'Hero' }], backdrop_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F11%2Fart%2F5', poster_url: '/api/img/plex?url=%2Flibrary%2Fmetadata%2F11%2Fthumb%2F5' },
  '/api/settings/rooms': ROOMS,
};
const art = solidPng(64, 36, [150, 96, 40]);

const ADB = 'media_player.android_tv_192_168_1_126';
// The Family Room TV in Live TV (TiviGlass): the Android TV Remote entry is on in the app and the ADB entity (which has the screen capture) is `adb`.
function liveTv(s, adb = 'idle') {
  const attrs = { app_id: 'com.tiviglass.iptv', app_name: 'com.tiviglass.iptv', device_class: 'tv' };
  s.mock.addEntity({ entity_id: ADB, state: adb, attributes: { friendly_name: 'Android TV 192.168.1.126', supported_features: 153529, ...attrs, source: 'com.tiviglass.iptv', hdmi_input: 'HDMI1', volume_level: 0.4, entity_picture: `/api/media_player_proxy/${ADB}?token=t&cache=${Date.now()}` } });
  s.mock.setState('media_player.family_room_shield', { state: 'on', attributes: attrs });
}

async function startStack(opts = {}) {
  const plex = await startMockPlex({ sessions: [] });
  const fx = F.withVacuums(F.withLiveShape(F.makeStateFixtures()));
  const mock = await startMockHa({ simulate: false, fixtures: fx, pngFrames: { [ADB]: () => (process.env.TV_FRAME ? fs.readFileSync(process.env.TV_FRAME) : placeholderPng()) } });
  const fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const p = u.pathname + u.search;
    if ((o.method || 'GET') === 'POST') return new Response('{"success":true}', { status: 200 });
    if (u.pathname.startsWith('/api/img/')) return new Response(art, { status: 200, headers: { 'content-type': 'image/png' } });
    if (u.pathname === '/api/library/browse/cached' || u.pathname === '/api/library/browse') {
      const movies = Array.from({ length: 24 }, (_, i) => movie(i));
      return new Response(JSON.stringify({ movies, total: 24, from_cache: true, has_more: false }), { status: 200 });
    }
    const mm = u.pathname.match(/^\/api\/plex\/movie\/(\d+)$/);
    const hit = J[p] || J[u.pathname] || (mm ? { ...J['/api/plex/movie/11'], title: `Movie ${mm[1]}` } : null);
    return new Response(JSON.stringify(hit || {}), { status: hit ? 200 : 404 });
  };
  const app = createApp({
    haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} },
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-176-')),
    gamesFetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    ...(opts.plex ? { luma: createLuma({ base: 'http://127.0.0.1:9', key: 'k', log: {} }), plexUrl: plex.url, plexToken: plex.token } : { luma: createLuma({ base: 'http://luma.test', key: 'k', log: {}, fetchImpl }) }),
  });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { app, mock, plex, port, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); await plex.close(); } };
}

const quiet = (s) => {
  for (const id of ['media_player.android_tv_192_0_2_1220', 'media_player.android_tv_192_0_2_1126', 'media_player.shield_2', 'media_player.shield']) s.mock.setState(id, { state: 'standby' });
  for (const id of ['media_player.family_room_echo', 'media_player.family_room_echo_dot', 'media_player.kitchen_kitchen_echo_show_10', 'media_player.office_show_2', 'media_player.study']) s.mock.setState(id, { state: 'idle', attributes: { media_title: undefined, media_artist: undefined } });
  s.plex.set([]);
};

const tab = (name) => async (page) => { await page.click(`.cp-nav [data-tab="${name}"]`); await sleep(700); };
const hub = (tabName, key) => async (page) => { await tab(tabName)(page); await page.waitForSelector(`[data-hub="${key}"]`); await page.click(`[data-hub="${key}"]`); await sleep(1100); };

// Every screen: { key, name, group, open(page, s) }. `group` 'panel' screens live in the panel at `/`; 'settings' are the Settings pages.
// A screen is reached from a fresh load of `/` (the harness reloads before each one).
const PANEL = [
  { key: 'rooms', name: 'Rooms grid', open: tab('lights') },
  { key: 'room', name: 'Open room', open: async (page) => { await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.cp-dhero'); await sleep(500); } },
  { key: 'room-np', name: 'Open room, now playing', open: async (page, s) => { s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { media_title: 'The Bling Ring', app_name: 'Plezy', device_class: 'tv' } }); await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.np-strip'); await sleep(400); } },
  { key: 'room-tv-remote', name: 'TV remote opened from the open room', open: async (page, s) => { liveTv(s); await sleep(700); await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.cp-dhero'); await sleep(900); await page.waitForSelector('.np-strip[data-np-kind="video"]', { timeout: 8000 }); await page.click('.np-strip[data-np-kind="video"] .meta'); await page.waitForSelector('.tvr-dpad', { timeout: 8000 }); await sleep(1000); } },
  { key: 'climate', name: 'Climate', open: tab('climate') },
  { key: 'media', name: 'Media home', open: tab('media') },
  { key: 'movies', name: 'Movies', open: hub('media', 'movies') },
  { key: 'movie-detail', name: 'Media detail', open: async (page) => { await hub('media', 'movies')(page); const c = page.locator('.md-card, .poster, [data-rk], .mc').first(); await c.click({ timeout: 4000 }); await page.waitForSelector('.md-x.in', { timeout: 6000 }); await sleep(1200); } },
  { key: 'shows', name: 'TV Shows', open: hub('media', 'shows') },
  { key: 'livetv', name: 'Live TV', open: hub('media', 'livetv') },
  { key: 'sports', name: 'Sports', open: hub('media', 'sports') },
  { key: 'music', name: 'Music', open: hub('media', 'music') },
  { key: 'music-np', name: 'Music, now playing view', open: async (page, s) => { await hub('media', 'music')(page); s.mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { media_title: 'Blue', media_artist: 'Joni Mitchell', device_class: 'speaker' } }); await sleep(2500); } },
  { key: 'security', name: 'Security', open: tab('security') },
  { key: 'more', name: 'More', open: tab('more') },
  { key: 'tvs', name: "TV's", open: hub('more', 'tvs') },
  ...[0, 1, 2, 3, 4, 5].map((n) => ({ key: n ? `tv-remote-${n + 1}` : 'tv-remote', name: `TV remote (TV ${n + 1})`, optional: n > 0, open: async (page) => { await hub('more', 'tvs')(page); await page.waitForSelector('.tvc'); const c = page.locator('.tvc'); if (await c.count() <= n) throw new Error('SKIP no such TV'); await c.nth(n).click(); await page.waitForSelector('.tvr-dpad', { timeout: 8000 }); await sleep(900); } })),
  { key: 'printer', name: '3D Printer', open: hub('more', 'printer') },
  { key: 'rooms-hub', name: 'Rooms (More)', open: hub('more', 'rooms') },
  { key: 'xmas', name: 'Christmas Lights', open: hub('more', 'xmas') },
  { key: 'weather', name: 'Weather', open: hub('more', 'weather') },
  { key: 'camview', name: 'Camera view', open: async (page) => { await tab('security')(page); await page.waitForSelector('.cm[data-id]'); await page.click('.cm[data-id]'); await page.waitForSelector('.sheet.camview', { timeout: 6000 }); await sleep(900); } },
  { key: 'modal', name: 'Dialog (sheet) over Rooms', open: async (page) => { await page.evaluate(async () => { const m = await import('/js/sheet.js'); m.openSheet({ cls: 'audit-dialog', label: 'Dialog', html: '<div style="padding:28px 36px;font-size:22px;color:#fff">Dialog</div>' }); }); await page.waitForSelector('.scrim.in .sheet.audit-dialog'); await sleep(500); } },
  { key: 'music-takeover', name: 'Music Now Playing takeover', open: async (page, s) => { s.mock.setState('media_player.kitchen_kitchen_echo_show_10', { state: 'playing', attributes: { media_title: 'Blue', media_artist: 'Joni Mitchell', device_class: 'speaker' } }); await page.waitForFunction(() => { const n = document.getElementById('npo'); return !!n && !n.hidden && n.classList.contains('in'); }, null, { timeout: 12000 }); await sleep(1200); } },
  { key: 'leaving', name: 'Leaving keypad', open: async (page) => { await page.click('[data-leaving]'); await page.waitForSelector('.cp-pad:not([hidden])'); await sleep(500); } },
  { key: 'movie-takeover', name: 'Movie Now Playing takeover', plex: true, open: async (page, s) => { s.plex.set([movieSession()]); await page.waitForFunction(() => { const n = document.getElementById('mpo'); return !!n && !n.hidden && n.classList.contains('in'); }, null, { timeout: 15000 }); await sleep(1200); } },
];
const SETTINGS = ['rooms', 'leaving', 'cameras', 'christmas', 'wallpaper', 'climate', 'idle', 'media', 'favorites', 'buttons', 'tvs', 'panel']
  .map((k) => ({ key: `settings-${k}`, name: `Settings: ${k}`, settings: k }));

const SETTINGS_KEYS = SETTINGS.map((x) => x.settings);
module.exports = { liveTv, ADB, SETTINGS_KEYS, FIRE, sleep, startStack, quiet, PANEL, SETTINGS };
