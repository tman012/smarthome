'use strict';
// Renders the Music landing at the Fire HD 10 landscape viewport (853x533 CSS px at 1.5x) from the app code in this tree, on mock
// Home Assistant data (never the live house) and a snapshot of the app's cached Spotify list titles (test/fixtures/music-landing).
// Nothing under data/ is read or written, nothing is played.   node tools/music-landing-shot.js out.png [idle|playing]
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
process.env.PLEX_SAMPLE = '0';
const pw = require('playwright-core');
const { stack, FIRE, CHROME } = require('./home-mock-shot.js');
const FX = path.join(root, 'test/fixtures/music-landing');
const SPOTIFY = 'media_player.family_room_bosley_spotify';
const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (s) => require('crypto').createHash('sha1').update(s).digest('hex').slice(0, 12);

function library() {
  const j = JSON.parse(fs.readFileSync(path.join(FX, 'library.json'), 'utf8'));
  const art = new Map();
  const thumb = (name, label) => { if (!name) return {}; const k = keyOf(label); art.set(k, name); return { thumb: `/api/spotify/thumb/${k}` }; };
  const playlists = j.playlists.map(([title, img]) => ({ key: keyOf(title), title, kind: 'playlist', sub: '', ...thumb(img, title) }));
  const recent = j.recent.map(([kind, title, sub, img]) => ({ key: keyOf(`r:${title}`), title, kind, sub, ...thumb(img, `r:${title}`) }));
  return { playlists, recent, art };
}

async function render(mode, out, { wait = 2500, extra, prepare, recentSub } = {}) {
  const s = await stack();
  const lib = library();
  if (recentSub !== undefined) lib.recent.forEach((x) => { x.sub = recentSub; });
  s.mock.setState('media_player.shield', { state: 'idle', attributes: { friendly_name: 'SHIELD' } });
  if (mode === 'playing') {
    const now = new Date().toISOString();
    const track = { media_title: 'Christmas In My Home Town', media_artist: 'Charley Pride', media_album_name: 'Christmas In My Home Town', media_duration: 152, media_position: 64, media_position_updated_at: now, entity_picture: `/api/media_player_proxy/${SPOTIFY}?token=fixturetoken&cache=7` };
    s.mock.setState(SPOTIFY, { state: 'playing', attributes: { ...track, source: 'Kitchen', volume_level: 0.4 } });
    s.mock.setState(KITCHEN, { state: 'playing', attributes: { ...track, entity_picture: `/api/media_player_proxy/${KITCHEN}?token=fixturetoken&cache=7` } });
  }
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (prepare) await prepare(page);
    await page.route('**/api/spotify/library', (r) => r.fulfill(json({ ok: true, sections: [{ id: 'playlists', title: 'Playlists' }, { id: 'recent', title: 'Recently Played' }], connect: false })));
    await page.route('**/api/spotify/library/playlists', (r) => r.fulfill(json({ ok: true, items: lib.playlists })));
    await page.route('**/api/spotify/library/recent', (r) => r.fulfill(json({ ok: true, items: lib.recent })));
    await page.route('**/api/spotify/thumb/*', (r) => { const n = lib.art.get(r.request().url().split('/').pop()); return n ? r.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(path.join(FX, `${n}.jpg`)) }) : r.fulfill({ status: 404, body: '' }); });
    await page.route(/\/api\/(media_player_proxy|media)\/media_player\./, (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(path.join(FX, 'track.jpg')) }));
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(1500);
    await page.addStyleTag({ content: '#mpo, .mpo, #npo { display: none !important; }' });
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('[data-hub=music]');
    await page.click('[data-hub=music]');
    await page.waitForSelector('.sheet.ml .ml-fav');
    await sleep(wait);
    if (extra) await extra(page);
    await page.screenshot({ path: out });
    if (errors.length) console.log('page errors:', errors);
    return { page, errors };
  } finally { await browser.close(); await s.close(); }
}

module.exports = { render };
if (require.main === module) render(process.argv[3] || 'idle', process.argv[2]).catch((e) => { console.error(e); process.exit(1); });
