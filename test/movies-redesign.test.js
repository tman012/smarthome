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

test('Details v2.9.217: blue-glass modal on the app-wide background, backdrop only inside the modal, poster, ratings with icons, Watch/Trailer/Info/Reviews, quality badges, cast without blank photos', async () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies-details-ref.css'), 'utf8');
  const old = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const ref = fs.readFileSync(path.join(__dirname, '../public/js/movies-details-ref.js'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
  assert.match(js, /S\.page\.innerHTML = detailsRefHtml\(m, \{ esc, ic, withW \}\);/);
  assert.ok(!/MOCKUP|detailsref|true \/\*/.test(js + ref + css), 'no mockup hack left');
  assert.ok(!/function detailsHtml|function castPick|function personHtml/.test(js), 'old Details layout code removed');
  assert.ok(!/\.mv-details/.test(old), 'old Details styles removed');
  assert.ok(!/dr-(page|left|title|btn|cast|person|face|plot|meta|acts|kicker|back|badge|dot|people)\b/.test(ref + css), 'old Details classes removed');
  assert.match(sw, /\/css\/movies-details-ref\.css/);
  assert.match(sw, /\/js\/movies-details-ref\.js/);
  // the page behind the modal is the app-wide background (the uploaded App Background too), not the movie's backdrop
  assert.match(css, /\.dm-page \{[^}]*background: var\(--app-bg\); background-color: var\(--app-bg-base\);/);
  assert.ok(!/dm-bg|dm-bgscrim/.test(ref + css), 'no full-screen backdrop layers');
  // the backdrop art is inside the modal only, fading in from the right
  const modalAt = ref.indexOf('<section class="dm-modal">');
  assert.ok(modalAt > 0 && ref.indexOf('class="dm-art"') > modalAt, 'backdrop art is inside the modal');
  assert.match(css, /\.dm-art \{[^}]*mask-image: linear-gradient\(90deg, transparent/);
  assert.match(css, /\.dm-modal \{[^}]*border-radius: calc\(30 \* var\(--u\)\)[^}]*overflow: hidden/);
  // close, poster, meta, ratings, genres, plot, buttons, badges
  assert.match(ref, /class="dm-x" data-back aria-label="Close"/);
  assert.match(ref, /class="dm-poster"/);
  assert.match(ref, /<i class="dm-dot">/);
  assert.match(css, /\.dm-plot \{[^}]*height: calc\(\d+ \* var\(--u\)\);[^}]*overflow: hidden/);
  const acts = ref.slice(ref.indexOf('<div class="dm-acts">'), ref.indexOf('</div>', ref.indexOf('<div class="dm-acts">')));
  const order = ['data-play=', 'data-trailer=', 'data-info', 'data-reviews'].map((k) => acts.indexOf(k));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), 'Watch, Trailer, Info, Reviews in order');
  assert.ok(!/data-add|ic\('plus'\)/.test(acts), 'no + button');
  assert.match(acts, /<span>Watch<\/span>/);
  assert.ok(!/More Like This|Cast &amp; Crew|Extras/.test(ref), 'no More Like This row or tab strip');
  assert.match(js, /function infoPopHtml\(m\)/);
  assert.match(js, /function reviewsPopHtml\(m\)/);
  // cast: at most 8, actors only, only those Plex has a photo for, photos only, and photos that fail to load are dropped
  assert.match(ref, /!p\.job && typeof p\.photo === 'string' && p\.photo\.startsWith\('\/api\/'\)\)\.slice\(0, 8\)/);
  assert.match(ref, /addEventListener\('error', drop/);
  assert.match(js, /dropBlankCast\(S\.page\);/);
  assert.match(ref, /export function fitPlot\(root\)/);
  assert.match(ref, /el\.scrollHeight <= el\.clientHeight \+ 1/);
  const mod = await import('data:text/javascript;base64,' + Buffer.from(ref).toString('base64'));
  const ctx = { esc: (s) => String(s), ic: () => '', withW: (u) => u || '' };
  const html = mod.detailsRefHtml({ rk: '1', title: 'Clayface', summary: 'Plot', rating: 'R', year: 2026, runtime: 108, genres: ['Horror', 'Thriller'],
    poster: '/api/luma/img/plex?url=p', backdrop: '/api/luma/img/plex?url=b', plexTrailer: '9',
    ratings: { imdb: { score: 7.5 }, rtc: { score: 77, fresh: true }, rta: { score: 94, upright: true } },
    quality: { uhd: true, dv: false, hdr: true, atmos: true },
    cast: [{ name: 'James Watkins', job: 'Director', photo: '/api/luma/img/plex?url=d' },
      { name: 'Naomi Ackie', role: 'Caitlyn Corr', photo: '/api/luma/img/plex?url=a' },
      { name: 'No Photo', role: 'Someone', photo: '' },
      { name: 'Max Minghella', role: 'John Borrelli', photo: '/api/luma/img/plex?url=b' }] }, ctx);
  assert.match(html, /<span>2026<\/span><i class="dm-dot">\u2022<\/i><span>R<\/span><i class="dm-dot">\u2022<\/i><span>1h 48m<\/span>/);
  assert.match(html, /<b>7\.5<\/b>/);
  assert.match(html, /<b>77%<\/b>/);
  assert.match(html, /<b>94%<\/b>/);
  assert.match(html, /dm-genre">Horror<[\s\S]*dm-genre">Thriller</);
  assert.match(html, /dm-bdg k">4K</);
  assert.match(html, /dm-bdg">HDR</);
  assert.match(html, /Dolby Atmos/);
  assert.match(html, /data-trailer="9"/);
  assert.ok(!/No Photo|James Watkins|Caitlyn Corr|Max Minghella/.test(html.slice(html.indexOf('dm-cast'))), 'cast row is photos only, no blank photos and no director');
  assert.strictEqual((html.match(/class="dm-face"/g) || []).length, 2);
  // a movie with no ratings, quality or trailer shows none of those rows or buttons
  const bare = mod.detailsRefHtml({ rk: '2', title: 'Bare', summary: '', cast: [] }, ctx);
  assert.ok(!/dm-rates|dm-bdgs|dm-genres|data-trailer|dm-cast|dm-poster/.test(bare));
  assert.match(bare, /data-play="2"/);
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


test('Trailer v2.9.218: Trailer opens the Where sheet with This Tablet first; a room gets the trailer item through the same play call; the tablet plays it in the in-app player', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const pl = fs.readFileSync(path.join(__dirname, '../public/js/movies-trailer.js'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.match(js, /t\.matches\('\[data-trailer\]'\)\) return openWhere\(S\.cur\.rk, \{ trailer: t\.dataset\.trailer \}\)/);
  assert.match(js, /t\.matches\('\[data-tablet\]'\)\) return playOnTablet\(\)/);
  assert.ok(js.indexOf('data-tablet>') < js.indexOf('data-room="${esc(r.id)}"'), 'This Tablet is the first card');
  assert.match(js, /rk: trailer \|\| m\.rk, room: room\.id, offset/, 'rooms get the trailer item through the same play call');
  assert.match(js, /if \(!trailer\) \{ try \{ const rs = await getJ\(`\$\{API\}\/resume/, 'a trailer never resumes');
  assert.match(js, /src: `\$\{API\}\/trailer\/\$\{rk\}`/, 'the tablet streams through the server');
  assert.ok(!/X-Plex|plexToken/i.test(js + pl), 'no Plex token in the browser code');
  assert.match(pl, /playsinline/);
  assert.match(pl, /touchIdle/);
  assert.match(sw, /\/js\/movies-trailer\.js/);
  assert.match(sw, /\/css\/movies-trailer\.css/);
  assert.match(html, /movies-trailer\.css/);
  assert.match(sw, /shell-v250/);
});
