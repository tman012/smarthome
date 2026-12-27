'use strict';
// v2.9.219: renders the Music page at the Fire HD 10 viewport (853x533 CSS px at 1.5x) on mock Home Assistant. The /api/music routes are
// answered here from the app's stored Spotify lists (data/spotify-cache.json, read only) and the art already cached on disk
// (data/spotify-art), so the screen shows the real library without calling Spotify, and nothing is ever played.
//   node tools/music-shot.js <outdir> [steps...]     steps: home detail now speakers search playing
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.join(__dirname, '..');
process.env.PLEX_SAMPLE = '0';
const pw = require('playwright-core');
const { stack, FIRE, CHROME } = require('./home-mock-shot.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FX = path.join(root, 'test/fixtures/music-landing');

function library() {
  let lib = {};
  try { lib = JSON.parse(fs.readFileSync(path.join(root, 'data/spotify-cache.json'), 'utf8')).lib || {}; } catch { /* no stored lists */ }
  const art = (u) => (u ? `/api/music/art?u=${encodeURIComponent(u)}` : '');
  const kindOf = (uri) => ({ track: 'track', album: 'album', playlist: 'playlist', artist: 'artist', show: 'podcast' })[String(uri).split(':')[1]] || 'playlist';
  const pub = (x) => ({ uri: x.id, kind: kindOf(x.id), title: x.title, sub: /^\d{6,}$/.test(x.sub || '') ? '' : x.sub || '', art: art(x.thumb), ...(x.dur ? { dur: x.dur } : {}) });
  const sec = (id) => ((lib[id] && lib[id].items) || []).map(pub);
  const s = { playlists: sec('playlists'), recent: sec('recent'), albums: sec('albums'), artists: sec('artists'), liked: sec('liked') };
  if (!s.playlists.length) {
    const j = JSON.parse(fs.readFileSync(path.join(FX, 'library.json'), 'utf8'));
    s.playlists = j.playlists.map(([title, img], i) => ({ uri: `spotify:playlist:${String(i).padStart(22, 'p')}`, kind: 'playlist', title, sub: 'Taylor', art: img ? `/fx/${img}.jpg` : '' }));
    s.recent = s.playlists.slice(0, 6);
  }
  return s;
}

const SONGS = [['Rockin\' Around the Christmas Tree', 'Brenda Lee', 126], ['Jingle Bell Rock', 'Bobby Helms', 131], ['Blue Christmas', 'Elvis Presley', 127], ['A Holly Jolly Christmas', 'Burl Ives', 135], ['Run Rudolph Run', 'Chuck Berry', 164],
  ['Christmas In Dixie', 'Alabama', 211], ['Pretty Paper', 'Willie Nelson', 165], ['Silver Bells', 'Dolly Parton', 180], ['Let It Snow!', 'Dean Martin', 117], ['Feliz Navidad', 'José Feliciano', 182], ['Winter Wonderland', 'Darlene Love', 155], ['White Christmas', 'The Drifters', 160]];

async function render(outDir, steps = ['home', 'detail', 'now', 'speakers', 'search'], { playing = true, paused = false, act = null, denon = 'on' } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const s = await stack();
  const lib = library();
  const first = lib.playlists[0] || lib.recent[0];
  const tracks = SONGS.map(([t, a, d], i) => ({ uri: `spotify:track:${String(i).padStart(22, 't')}`, kind: 'track', title: t, sub: a, art: (lib.recent[i % Math.max(1, lib.recent.length)] || first).art, dur: d, ctx: first.uri }));
  const KITCHEN = 'media_player.kitchen_kitchen_echo_show_10';
  const player = playing ? { ok: true, active: true, playing: !paused, pos: 64000, at: Date.now(), shuffle: true, repeat: 'context', room: 'kitchen', device: 'Kitchen Echo Show 10', volume: 50,
    item: { uri: tracks[2].uri, title: tracks[2].title, sub: tracks[2].sub, album: 'Elvis\' Christmas Album', art: first.art, dur: 127000 }, ctx: { uri: first.uri, kind: 'playlist', title: first.title } } : { ok: true, active: false };
  if (playing) s.mock.setState(KITCHEN, { state: paused ? 'paused' : 'playing', attributes: { friendly_name: 'Kitchen Echo Show 10', media_title: tracks[2].title, media_artist: tracks[2].sub, volume_level: 0.45, supported_features: 22077 } });
  s.mock.setState('media_player.family_room_echo_dot', { state: 'idle', attributes: { friendly_name: 'Family room Echo Dot', volume_level: 0.9, supported_features: 5644 } });
  s.mock.setState('media_player.denon_avr_s760h', { state: denon, attributes: { friendly_name: 'Denon AVR-S760H', volume_level: 0.405, source: 'Game', supported_features: 69004 } });
  for (const [id, n, v] of [['media_player.family_room_echo', 'Living Room Echo', 0.37], ['media_player.office_show_2', 'Office Echo Show 8', 0.3], ['media_player.study', 'Basement Echo Dot', 0.5], ['media_player.everywhere', 'Everywhere', 0.55]]) s.mock.setState(id, { state: 'idle', attributes: { friendly_name: n, volume_level: v, supported_features: 5644 } });
  const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const posts = [];
  try {
    const ctx = await browser.newContext(FIRE);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/api/music/**', async (r) => {
      const u = new URL(r.request().url());
      const p = u.pathname;
      if (r.request().method() === 'POST') { const b = JSON.parse(r.request().postData() || '{}'); posts.push({ path: p, body: b }); if (p === '/api/music/control' && player.active && (b.cmd === 'pause' || b.cmd === 'resume')) player.playing = b.cmd === 'resume'; return r.fulfill(json({ ok: true, player })); }
      if (p === '/api/music/home') return r.fulfill(json({ ok: true, connected: true, player: true, sections: lib, refreshing: false }));
      if (p === '/api/music/player') return r.fulfill(json(player));
      if (p === '/api/music/detail') return r.fulfill(json({ ok: true, uri: u.searchParams.get('uri'), kind: 'playlist', groups: [{ kind: 'track', title: 'Tracks', items: tracks.map((t) => ({ ...t, ctx: u.searchParams.get('uri') })) }] }));
      if (p === '/api/music/search') return r.fulfill(json({ ok: true, groups: [{ kind: 'track', title: 'Songs', items: tracks.slice(0, 6) }, { kind: 'artist', title: 'Artists', items: lib.artists.slice(0, 6) }, { kind: 'album', title: 'Albums', items: lib.recent.slice(0, 6) }, { kind: 'playlist', title: 'Playlists', items: lib.playlists.slice(0, 6) }] }));
      if (p === '/api/music/art') {
        const url = u.searchParams.get('u') || '';
        const f = path.join(root, 'data/spotify-art', `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 40)}.jpg`);
        const body = fs.existsSync(f) ? fs.readFileSync(f) : fs.readFileSync(path.join(FX, 'track.jpg'));
        return r.fulfill({ status: 200, contentType: 'image/jpeg', body });
      }
      return r.fulfill({ status: 404, body: '' });
    });
    await page.route('**/fx/*.jpg', (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(path.join(FX, r.request().url().split('/').pop())) }));
    await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('.cp-grid .cp-room').length >= 6);
    await sleep(1200);
    await page.addStyleTag({ content: '#mpo, .mpo, #npo { display: none !important; }' });
    await page.click('.cp-nav button[data-tab="media"]');
    await page.waitForSelector('[data-hub=music]');
    const t0 = Date.now();
    await page.click('[data-hub=music]');
    await page.waitForSelector('.sheet.mu .mu-quick, .sheet.mu .mu-card');
    const openMs = Date.now() - t0;
    await sleep(900);
    const shots = { openMs, posts, errors, page };
    for (const step of steps) {
      if (step === 'home') await page.screenshot({ path: path.join(outDir, 'home.png') });
      if (step === 'scrolled') { await page.$eval('.mu-v-home .mu-scroll', (n) => { n.scrollTop = 400; }); await sleep(400); await page.screenshot({ path: path.join(outDir, 'home-scrolled.png') }); await page.$eval('.mu-v-home .mu-scroll', (n) => { n.scrollTop = 0; }); }
      if (step === 'detail') { await page.click('.mu-sec .mu-card[data-kind="playlist"] b'); await sleep(700); await page.screenshot({ path: path.join(outDir, 'detail.png') }); await page.click('[data-back]'); await sleep(300); }
      if (step === 'now') { await page.click('[data-open-now]'); await sleep(700); await page.screenshot({ path: path.join(outDir, 'now.png') }); await page.click('[data-close-now]'); await sleep(350); }
      if (step === 'speakers') { await page.click('.mu-chip'); await sleep(500); await page.screenshot({ path: path.join(outDir, 'speakers.png') }); await page.click('[data-spk-x]'); await sleep(300); }
      if (step === 'search') { await page.click('[data-q]'); await page.fill('[data-q]', 'christmas'); await sleep(900); await page.screenshot({ path: path.join(outDir, 'search.png') }); await page.click('[data-back]'); await sleep(300); }
    }
    if (act) await act(page, { posts, errors, openMs, mock: s.mock, player });
    if (errors.length && !act) console.log('page errors:', errors);
    if (!act) console.log(`music opened in ${openMs} ms; posts: ${JSON.stringify(posts)}`);
    return shots;
  } finally { await browser.close(); await s.close(); }
}

module.exports = { render };
if (require.main === module) render(process.argv[2] || '/tmp/music-shots', process.argv.slice(3).length ? process.argv.slice(3) : undefined, { playing: process.env.IDLE !== '1' }).catch((e) => { console.error(e); process.exit(1); });
