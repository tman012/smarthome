'use strict';
// Movies redesign (mockup): Plex picture/sound flags, the Plex trailer, Continue Watching from the owner's On Deck, and art requests that
// carry a height (Plex's photo transcoder answers 400 without one).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib, qualityOf, plexTrailerOf } = require('../lib/plex-lib');

test('qualityOf reads 4K, Dolby Vision, HDR and Atmos from Plex media and streams', () => {
  const uhd = { Media: [{ videoResolution: '4k', Part: [{ Stream: [
    { streamType: 1, displayTitle: '4K DoVi/HDR10+', DOVIPresent: true, colorTrc: 'smpte2084' },
    { streamType: 2, displayTitle: 'English (TRUEHD 7.1 + Atmos)' },
  ] }] }] };
  assert.deepStrictEqual(qualityOf(uhd), { uhd: true, dv: true, hdr: true, atmos: true });
  const hd = { Media: [{ videoResolution: '1080', Part: [{ Stream: [{ streamType: 1, displayTitle: '1080p (H.264)' }, { streamType: 2, displayTitle: 'English (AC3 5.1)' }] }] }] };
  assert.deepStrictEqual(qualityOf(hd), { uhd: false, dv: false, hdr: false, atmos: false });
  assert.deepStrictEqual(qualityOf(null), { uhd: false, dv: false, hdr: false, atmos: false });
});

test('plexTrailerOf picks the first trailer extra', () => {
  assert.strictEqual(plexTrailerOf({ Extras: { Metadata: [{ subtype: 'sceneOrSample', ratingKey: '7' }, { subtype: 'trailer', ratingKey: '9' }] } }), '9');
  assert.strictEqual(plexTrailerOf({ Extras: { Metadata: [{ subtype: 'behindTheScenes', ratingKey: '7' }] } }), '');
  assert.strictEqual(plexTrailerOf({}), '');
});

function server(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); seen.push(u); handler(u, res); });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() })));
}

test('Continue Watching is movies from On Deck with progress', async (t) => {
  const up = await server((u, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/library/onDeck') res.end(JSON.stringify({ MediaContainer: { Metadata: [
      { type: 'movie', ratingKey: '11', title: 'A', year: 2001, duration: 1000, viewOffset: 250, art: '/library/metadata/11/art/1' },
      { type: 'episode', ratingKey: '12', title: 'B', duration: 1000, viewOffset: 10 },
      { type: 'movie', ratingKey: '13', title: 'C', duration: 0 },
    ] } }));
    else res.end('{}');
  });
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  const list = await plex.onDeckMovies();
  assert.deepStrictEqual(list.map((x) => [x.rk, x.title, x.progress]), [['11', 'A', 0.25]]);
  assert.match(list[0].art, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F11%2Fart%2F1&w=780$/);
});

test('art images ask the photo transcoder for a 16:9 height', async (t) => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60), Buffer.from([0xff, 0xd9])]);
  const up = await server((u, res) => {
    if (u.pathname === '/photo/:/transcode' && !u.searchParams.get('height')) { res.writeHead(400); res.end('bad'); return; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(jpg);
  });
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  const got = await plex._loadImage('/library/metadata/11/art/1', '1280');
  assert.ok(got && got.body.length);
  const tr = up.seen.find((u) => u.pathname === '/photo/:/transcode');
  assert.strictEqual(tr.searchParams.get('width'), '1280');
  assert.strictEqual(tr.searchParams.get('height'), '720');
  assert.ok(!up.seen.some((u) => u.pathname.startsWith('/library/metadata/')), 'no raw fallback');
});

// ---- v2.9.200: search, Browse All and the logo-free tiles ----
function movieServer() {
  const meta = (rk, title, year, extra = {}) => ({ type: 'movie', ratingKey: String(rk), title, titleSort: title, year, addedAt: 1000 + Number(rk), originallyAvailableAt: `${year}-01-01`, audienceRating: 5 + (rk % 5), thumb: `/library/metadata/${rk}/thumb/1`, art: `/library/metadata/${rk}/art/1`, ...extra });
  const libs = { 1: [meta(1, 'Wonder', 2017), meta(2, 'Wonder Woman', 2017), meta(3, 'Back to the Future', 1985)], 2: [meta(21, 'Wonder', 2017), meta(22, 'Ready Player One', 2018)], 3: [{ type: 'show', ratingKey: '31', title: 'Wonder Years', year: 1988 }] };
  return server((u, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/library/sections') return res.end(JSON.stringify({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie' }, { key: '2', title: '4K Movies', type: 'movie' }, { key: '3', title: 'TV Shows', type: 'show' }] } }));
    const m = u.pathname.match(/^\/library\/sections\/(\d+)\/all$/);
    if (m) return res.end(JSON.stringify({ MediaContainer: { totalSize: libs[m[1]].length, Metadata: libs[m[1]] } }));
    return res.end('{}');
  });
}
async function plexWithMovies(t) {
  const up = await movieServer();
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  return plex;
}

test('Movies search finds movies from every movie library, once each, and never shows', async (t) => {
  const plex = await plexWithMovies(t);
  const { results } = await plex.moviesSearch('wonder');
  assert.deepStrictEqual(results.map((x) => `${x.title} ${x.sub}`).sort(), ['Wonder 2017', 'Wonder Woman 2017']);
  assert.ok(results.every((x) => x.kind === 'movie' && /^\d+$/.test(x.rk)));
  assert.match(results[0].poster, /^\/api\/luma\/img\/plex\?url=/);
  assert.deepStrictEqual((await plex.moviesSearch('ready')).results.map((x) => x.title), ['Ready Player One']);
  assert.deepStrictEqual((await plex.moviesSearch('zzzz')).results, []);
  assert.deepStrictEqual((await plex.moviesSearch('')).results, []);
});

test('Browse All lists every movie library merged and de-duplicated, sorted, in pages', async (t) => {
  const plex = await plexWithMovies(t);
  const all = await plex.moviesBrowse({ sort: 'title', limit: 40 });
  assert.strictEqual(all.total, 4);
  assert.deepStrictEqual(all.items.map((x) => x.title), ['Back to the Future', 'Ready Player One', 'Wonder', 'Wonder Woman']);
  assert.strictEqual(all.hasMore, false);
  const p1 = await plex.moviesBrowse({ sort: 'title', limit: 3, offset: 0 });
  const p2 = await plex.moviesBrowse({ sort: 'title', limit: 3, offset: 3 });
  assert.deepStrictEqual([p1.items.length, p1.hasMore, p2.items.length, p2.hasMore], [3, true, 1, false]);
  const added = await plex.moviesBrowse({ sort: 'added', limit: 40 });
  assert.strictEqual(added.items[0].title, 'Ready Player One');
});

test('the Movies page tiles have no title art, show title and year underneath, and Browse All hangs off the grid button', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  assert.ok(!/mv-card-logo|class="mv-browse"|Browse All Movies/.test(js + css), 'no logo overlay or bottom Browse bar');
  assert.match(js, /mv-card-cap"><b>\$\{esc\(it\.title\)\}<\/b><i>/);
  assert.match(js, /data-all="browse"/);
  assert.match(js, /\/movies\/search\?q=/);
  assert.match(js, /\/movies\/browse\?sort=/);
  assert.ok(!/mockup, not deployed/i.test(js + css));
});

test('the Back button on the full-bleed pages is not covered by the centered kicker', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  assert.match(css, /\.mv-kicker \{ pointer-events: none;/);
  assert.match(css, /\.mv-details > \.mv-round, \.mv-now > \.mv-round \{ position: absolute; z-index: 3;/);
});

// ---- v2.9.202: the sending indicator ----
test('sending to a room always ends on Playing in <Room> or a failure, never a silent close', async () => {
  const { sendToRoom } = await import('../public/js/movies-send.js');
  const run = async (post) => { const seen = []; const ok = await sendToRoom({ room: { id: 'living_room', name: 'Living Room' }, post, onState: (s) => seen.push(s) }); return { ok, seen }; };
  const good = await run(async () => ({ ok: true, room: 'Living Room' }));
  assert.deepStrictEqual(good.seen, [{ state: 'sending', text: 'Sending to Living Room\u2026' }, { state: 'ok', text: 'Playing in Living Room' }]);
  assert.strictEqual(good.ok, true);
  const noName = await run(async () => ({ ok: true }));
  assert.strictEqual(noName.seen[1].text, 'Playing in Living Room');
  const refused = await run(async () => ({ ok: false, error: 'tv offline' }));
  assert.deepStrictEqual(refused.seen.map((x) => x.state), ['sending', 'err']);
  assert.strictEqual(refused.seen[1].text, "Couldn't play in Living Room");
  assert.strictEqual(refused.ok, false);
  const down = await run(async () => { throw new Error('network'); });
  assert.deepStrictEqual(down.seen.map((x) => x.state), ['sending', 'err']);
  assert.strictEqual(down.seen[1].text, "Couldn't reach Living Room");
  const empty = await run(async () => ({}));
  assert.strictEqual(empty.seen[empty.seen.length - 1].state, 'err');
});

test('the Where sheet shows the sending state before anything closes, and has no panel of its own', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const play = js.slice(js.indexOf('async function playIn('), js.indexOf('// Opens on the Movies page'));
  assert.ok(!/closeModal\(\)/.test(play.slice(0, play.indexOf('if (ok)'))), 'the sheet stays open while sending and on failure');
  assert.match(play, /sendToRoom\(/);
  assert.match(css, /\.mv-check\.sending/);
  assert.match(css, /\.mv-room\.err/);
  assert.match(css, /\.mv-modal \{[^}]*var\(--app-bg\)/, 'the app-wide background is behind the room buttons (v2.9.205)');
  const sheet = css.match(/\.mv-sheet \{[^}]*\}/)[0];
  assert.ok(!/background|border:|box-shadow/.test(sheet), 'the sheet has no panel background');
});

test('tiles carry the title and year inside, over a bottom gradient, and the landing scrolls', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  assert.match(css, /\.mv-card-cap \{ position: absolute;[^}]*bottom:/);
  assert.match(css, /\.mv-card::after \{[^}]*linear-gradient\(180deg, rgba\(4, 9, 20, 0\)/);
  assert.match(css, /\.mv-landing\.mv-page \{ overflow-y: auto;/);
});

test('every picture width the Movies page asks for is one the image route serves', () => {
  const { WIDTHS } = require('../lib/plex-lib');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const asked = new Set();
  for (const m of js.matchAll(/withW\([^()]*(?:\([^()]*\)[^()]*)*\)/g)) for (const n of m[0].matchAll(/\b(\d{3,4})\b/g)) asked.add(n[1]);
  assert.ok(asked.size >= 3, `found ${[...asked]}`);
  for (const w of asked) assert.ok(WIDTHS.has(w), `width ${w} is not served`);
});

test('every rail shows at most 10 movies and then a View All tile that opens the same View All as the header link', async () => {
  const { railHtml, RAIL_MAX } = await import('../public/js/movies-rail.js');
  const esc = (s) => String(s ?? '');
  const ic = () => '<svg></svg>';
  const card = (it, o) => `<button class="mv-card${o.progress && it.progress != null ? ' has-prog' : ''}" data-rk="${it.rk}"></button>`;
  const items = Array.from({ length: 20 }, (_, i) => ({ rk: String(i + 1), title: `M${i}`, progress: 0.5 }));
  assert.strictEqual(RAIL_MAX, 10);
  const html = railHtml({ title: 'New Releases', items, key: 'new_releases', progress: false, esc, ic, card });
  assert.strictEqual((html.match(/data-rk=/g) || []).length, 10, '10 movie tiles');
  assert.ok(!html.includes('data-rk="11"'), 'the 11th movie is not in the rail');
  const tiles = html.slice(html.indexOf('<div class="mv-cards">'));
  assert.ok(tiles.lastIndexOf('mv-more') > tiles.lastIndexOf('data-rk='), 'the View All tile is last');
  const alls = [...html.matchAll(/data-all="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(alls, ['new_releases', 'new_releases'], 'header link and end tile open the same View All');
  assert.ok(!html.includes('has-prog'), 'no progress bar outside Continue Watching');
  const cw = railHtml({ title: 'Continue Watching', items: items.slice(0, 3), key: 'continue_watching', esc, ic, card });
  assert.strictEqual((cw.match(/has-prog/g) || []).length, 3, 'Continue Watching keeps its progress bars');
  assert.strictEqual(railHtml({ title: 'X', items: [], key: 'x', esc, ic, card }), '');
});

test('every landing rail uses the Continue Watching tile size (3 across) and scrolls sideways with no scrollbar and snapping', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const rail = css.match(/\n\.mv-cards \{[^}]*\}/)[0];
  assert.match(rail, /--th: 172;/);
  assert.match(css, /\.mv-cards > \.mv-card \{ scroll-snap-align: start; width: calc\(\(100% - 2 \* 14 \* var\(--u\)\) \/ 3\); \}/);
  assert.match(rail, /overflow-x: auto/);
  assert.match(rail, /scrollbar-width: none/);
  assert.match(rail, /scroll-snap-type: x mandatory/);
  assert.match(css, /\.mv-cards::-webkit-scrollbar \{ display: none; \}/);
  assert.ok(!/cards\.wide|card\$\{wide/.test(js + css), 'no separate small-tile rail');
  assert.match(css, /\.mv-landing\.mv-page \{ overflow-y: auto/);
});

test('Details: no poster, centered title, meta, wider centered plot and buttons, and Cast & Crew without a panel over a bottom gradient', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  assert.ok(!/class="mv-poster"|\.mv-poster \{/.test(js + css), 'poster removed');
  assert.match(css, /\.mv-details \.mv-caps\.big \{[^}]*text-align: center/);
  assert.match(css, /\.mv-details \.mv-meta\.lg \{ left: 0; right: 0; justify-content: center/);
  assert.match(css, /\.mv-syn \{ left: calc\(176 \* var\(--u\)\); top: calc\(344 \* var\(--u\)\); width: calc\(928 \* var\(--u\)\); text-align: center/);
  assert.match(css, /\.mv-details \.mv-acts \{ left: 0; right: 0; justify-content: center; top: calc\(470 \* var\(--u\)\)/);
  const cast = css.match(/\n\.mv-cast \{[^}]*\}/)[0];
  const decls = cast.replace(/box-sizing/g, '').split(/[;{}]/).map((d) => d.split(':')[0].trim()).filter(Boolean);
  assert.ok(!decls.some((d) => /^(background|border|backdrop-filter|-webkit-backdrop-filter)/.test(d)), `no cast panel background or border: ${decls}`);
  assert.ok(!/\.mv-cast::before/.test(css), 'no shade behind the cast (scrims removed in v2.9.207)');
  assert.match(css, /\.mv-people \{[^}]*justify-content: center/);
  assert.match(js, /slice\(0, 8\)/);
});

test('Where do you want to watch: app-wide background (no movie backdrop), no poster or meta line, centered heading and title, scrim over the room photos', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const modal = css.match(/\n\.mv-modal \{[^}]*\}/)[0];
  assert.match(modal, /background: var\(--app-bg\)/);
  assert.ok(!/--bd/.test(modal + js), 'no movie backdrop');
  assert.ok(!/mv-wposter|mv-meta wm/.test(js + css), 'no poster thumbnail or year/rating/runtime line');
  assert.match(css, /\.mv-wh2 \{ left: 0; right: 0; text-align: center/);
  assert.match(css, /\.mv-caps\.wt \{ left: calc\(140 \* var\(--u\)\); right: calc\(140 \* var\(--u\)\); width: auto; text-align: center/);
  assert.match(css, /\.mv-room::before \{[^}]*linear-gradient\(90deg, rgba\(4, 10, 22, 0\.92\)/);
  assert.match(js, /class="mv-check"/);
});

test('Details v2.9.206: no quality tags, the Watch label, smaller buttons, meta/plot/buttons low above the cast, no whole-image dimming, 8 people and no Cast & Crew label', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const det = js.slice(js.indexOf('function detailsHtml('), js.indexOf('function whereHtml('));
  assert.ok(!/Play Movie/.test(det), 'renamed to Watch');
  assert.match(det, /<span>Watch<\/span>/);
  assert.ok(!/mv-bdgs|badges\(/.test(det), 'no resolution/HDR/audio tags on details');
  assert.ok(!/Cast &amp; Crew|View Full Cast|data-cast/.test(det), 'no Cast & Crew label or View Full Cast link');
  assert.match(js, /slice\(0, 8\)/);
  assert.match(css, /\.mv-details \.mv-btn\.lg \{ height: calc\(58 \* var\(--u\)\)/);
  assert.match(css, /\.mv-details > \.mv-bd::after \{ display: block; background: linear-gradient\(180deg, rgba\(0, 0, 0, 0\.38\)/, 'even scrim over the whole backdrop (v2.9.212)');
  assert.match(css, /\.mv-details > \.mv-cast \{ z-index: 0; \}/);
  assert.match(css, /\.mv-people \{ position: absolute; left: 0; right: 0; top: calc\(74 \* var\(--u\)\)/);
});

test('Details v2.9.207: no plot on the page, Info and Reviews buttons open glass pop-ups, even scrim, title centered in the open area, Watch row lower', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const det = js.slice(js.indexOf('function detailsHtml('), js.indexOf('function whereHtml('));
  assert.ok(!/mv-syn|mv-meta lg/.test(det), 'no plot or meta line on the details page');
  assert.match(det, /data-info>/);
  assert.match(det, /data-reviews>/);
  assert.ok(!/mv-details[\s\S]*data-more/.test(det), 'the More button is replaced by Info and Reviews');
  assert.match(js, /function infoPopHtml\(m\)/);
  assert.match(js, /function reviewsPopHtml\(m\)/);
  assert.match(js, /data-popclose/);
  assert.match(css, /\.mv-popcard \{/);
  assert.match(css, /\.mv-details \.mv-caps\.big \{[^}]*top: calc\(234 \* var\(--u\)\)/);
  assert.match(css, /\.mv-details \.mv-acts \{ left: 0; right: 0; justify-content: center; top: calc\(470 \* var\(--u\)\)/);
});

test('Details v2.9.212: no + (Add to Watchlist) button in the button row, and an even scrim over the whole backdrop', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const det = js.slice(js.indexOf('function detailsHtml('), js.indexOf('function whereHtml('));
  const acts = det.slice(det.indexOf('<div class="mv-acts">'), det.indexOf('</div>', det.indexOf('<div class="mv-acts">')));
  assert.ok(!/data-add|ic\('plus'\)/.test(acts), 'no + button');
  assert.match(acts, /data-info>/);
  assert.match(acts, /data-reviews>/);
  const scrim = css.match(/\.mv-details > \.mv-bd::after \{[^}]*\}/)[0];
  assert.match(scrim, /display: block/);
  assert.ok(!/90deg/.test(scrim), 'even across, not a side shade');
});
