'use strict';
// Renders the Home (Rooms) screen at the Fire HD 10 landscape viewport (853x533 CSS px at 1.5x) from the app code in this
// tree, on mock Home Assistant data (never the live house). Usage: node tools/home-mock-shot.js out.png
// A copy of the sample Rooms settings goes into a temp data dir; nothing under data/ is read or written.
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = path.join(__dirname, '..');
const pw = require('playwright-core');
const { createApp } = require(path.join(root, 'lib/app'));
const { startMockHa } = require(path.join(root, 'lib/mock-ha'));
const { makeStateFixtures, withLiveShape } = require(path.join(root, 'lib/state-fixture'));
const { metnoState, metnoForecasts, sunAttrs } = require(path.join(root, 'test/wx-fixtures'));

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sample data: the six rooms of the real house in the real order, a late-evening sky, a Plex movie playing on the Foyer SHIELD
// (the player's own file name is what Home Assistant reports), and a few lights on so the status lines have real data.
async function stack() {
  const fixtures = withLiveShape(makeStateFixtures());
  const mock = await startMockHa({ simulate: false, fixtures, forecasts: () => metnoForecasts() });
  mock.addEntity(metnoState({ temperature: 41, condition: 'partlycloudy' }));
  mock.setState('sun.sun', { state: 'below_horizon', attributes: sunAttrs() });
  mock.setState('media_player.shield_2', { state: 'idle', attributes: { friendly_name: 'SHIELD' } });
  mock.addEntity({
    entity_id: 'media_player.shield',
    state: 'playing',
    attributes: { friendly_name: 'SHIELD', device_class: 'tv', media_title: 'SV_SpecialDelivery_Win_Standard_H', media_content_type: 'video', app_name: 'VLC', source: 'VLC' },
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-home192-'));
  if (process.env.CUSTOM_UPLOAD) {
    // A deliberately bright custom photo (pale, sunlit) on the Kitchen tile, to check the bottom scrim on uploads.
    const { createRoomImages } = require(path.join(root, 'lib/room-images'));
    createRoomImages({ dataDir }).save('kitchen', fs.readFileSync(process.env.CUSTOM_UPLOAD));
  }
  const settings = JSON.parse(fs.readFileSync(path.join(root, 'test/v29146-rooms-settings.json'), 'utf8'));
  const first = ['kitchen', 'family_room', 'foyer', 'living_room', 'mikeys_room', 'nursery', 'office', 'master_bedroom'];
  settings.rooms.order = [...first, ...settings.rooms.order.filter((k) => !first.includes(k))];
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings));
  const plex = {
    configured: false,
    nowPlaying: async () => (process.env.PLEX_SAMPLE === '0' ? { ok: true, now: null } : {
      ok: true,
      now: { rk: '4242', title: 'Christmas Special Delivery', year: 2024, runtime: 48, state: 'playing', pos: 600, dur: 2880, room: 'Foyer', tv: '', backdrop: '', logo: '', poster: '' },
    }),
  };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, dataDir, hosts: [], pin: '', secret: '', plex, log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, dataDir, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

module.exports = { stack, FIRE, CHROME };
if (require.main === module) (async () => {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node tools/home-mock-shot.js out.png');
  const s = await stack();
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext(FIRE)).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (process.env.SETTINGS_SHOT) {
      // The Settings > Room Photos page, with one room already on an uploaded photo (the office picture stands in for it).
      const { createRoomImages } = require(path.join(root, 'lib/room-images'));
      createRoomImages({ dataDir: s.dataDir }).save('foyer', fs.readFileSync(path.join(root, 'public/img/rooms/office.jpg')));
      await page.goto(s.url + '/settings#photos', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-photo-row="foyer"] [data-rp-reset]');
      await sleep(800);
      await page.screenshot({ path: out });
      return;
    }
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.classList.contains('cp-home') && document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(Number(process.env.WAIT_MS || 7000));
    // The owner's movie opens the full-screen Now Playing page by itself; this render is of the Rooms screen under it.
    await page.addStyleTag({ content: '#mpo, .mpo { display: none !important; }' });
    await sleep(600);
    if (process.env.DEBUG_HIDE) console.log(JSON.stringify(await page.evaluate(() => { const m = document.getElementById('mpo'); return m ? { hidden: m.hidden, disp: getComputedStyle(m).display, cls: m.className, vis: getComputedStyle(m).visibility } : null; })));
    await page.screenshot({ path: out });
    if (process.env.INSPECT) console.log(JSON.stringify(await page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return [e.className.toString().slice(0, 30), Math.round(r.top), Math.round(r.height), c.height, c.paddingBottom, c.marginTop]; }), process.env.INSPECT)));
    if (process.env.GANGS) console.log(JSON.stringify(await page.evaluate(async () => { try { const u = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/js\/home\.js/.test(n)) || '/js/home.js'; const h = await import(u); return h.roomList().map((r) => ({ key: r.key, sw: (r.switches || []).map((s) => s.entity || s.id), whole: r.whole || null, keys: Object.keys(r) })); } catch (e) { return String(e); } })));
    if (process.env.PANEL) console.log(JSON.stringify(await page.evaluate(() => window.__shPanel && Object.keys(window.__shPanel))));
    if (process.env.POS) console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.cp-grid .cp-room')].slice(0,6).map((t) => { const r = t.getBoundingClientRect(); const n = t.querySelector('.cp-room-name').getBoundingClientRect(); const s = t.querySelector('.cp-room-st, .tile-strip'); const sb = s ? s.getBoundingClientRect() : null; return [t.dataset.room, +( (n.top - r.top)/r.height).toFixed(3), +((n.bottom - r.top)/r.height).toFixed(3), sb ? +((sb.top-r.top)/r.height).toFixed(3) : null, sb ? +((sb.bottom-r.top)/r.height).toFixed(3) : null, Math.round(r.height)]; }))));
    if (process.env.DUMP) console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.cp-room')].map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()))));
    if (errors.length) console.log('page errors:', errors);
  } finally { await browser.close(); await s.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
