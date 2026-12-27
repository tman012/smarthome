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
  const G = (...g) => ({ Genre: g.map((tag) => ({ tag })) });
  const libs = { 1: [meta(1, 'Wonder', 2017, G('Family', 'Drama')), meta(2, 'Wonder Woman', 2017, G('Action')), meta(3, 'Back to the Future', 1985, G('Family', 'Comedy'))], 2: [meta(21, 'Wonder', 2017, G('Family')), meta(22, 'Ready Player One', 2018, G('Action', 'Family'))], 3: [{ type: 'show', ratingKey: '31', title: 'Wonder Years', year: 1988 }] };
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

test('v2.9.255: Browse can be one movie library or one genre, and the picker lists libraries and genres with counts', async (t) => {
  const plex = await plexWithMovies(t);
  const fam = await plex.moviesBrowse({ sort: 'title', genre: 'family' });
  assert.deepStrictEqual(fam.items.map((x) => x.title), ['Back to the Future', 'Ready Player One', 'Wonder']);
  const k4 = await plex.moviesBrowse({ sort: 'title', library: '4K Movies' });
  assert.deepStrictEqual(k4.items.map((x) => x.title), ['Ready Player One', 'Wonder']);
  const k4a = await plex.moviesBrowse({ sort: 'title', library: '4K Movies', genre: 'Action' });
  assert.deepStrictEqual(k4a.items.map((x) => x.title), ['Ready Player One']);
  assert.strictEqual(await plex.moviesBrowse({ sort: 'title', library: 'TV Shows' }), null, 'a TV library is not a movie library');
  const f = await plex.moviesFacets();
  assert.deepStrictEqual(f.libraries, [{ name: 'Movies', count: 3 }, { name: '4K Movies', count: 2 }]);
  assert.deepStrictEqual(f.genres, [{ name: 'Action', count: 2 }, { name: 'Comedy', count: 1 }, { name: 'Drama', count: 1 }, { name: 'Family', count: 3 }]);
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  assert.match(js, /browseAttr: 'data-pick'/, 'the Movies grid button opens the Libraries / Genres menu');
  assert.ok(!/pickBg|pk-img/.test(js), 'v2.9.257: no pictures in the menu');
});

test('v2.9.258: a movie library switched off in Settings leaves Libraries, All Movies, search and its own page', async (t) => {
  const up = await movieServer();
  t.after(up.close);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  let hidden = ['4K Movies'];
  const plex = createPlexLib({ url: up.base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false, hiddenLibs: () => hidden });
  t.after(() => plex.close());
  assert.deepStrictEqual((await plex.moviesFacets()).libraries.map((x) => x.name), ['Movies']);
  assert.deepStrictEqual((await plex.moviesBrowse({ sort: 'title' })).items.map((x) => x.title), ['Back to the Future', 'Wonder', 'Wonder Woman']);
  assert.deepStrictEqual((await plex.moviesSearch('ready')).results, []);
  assert.strictEqual(await plex.moviesBrowse({ sort: 'title', library: '4K Movies' }), null);
  hidden = [];
  assert.strictEqual((await plex.moviesFacets()).libraries.length, 2, 'read on every call: switching it back on brings it back');
  const { clean } = require('../lib/settings');
  assert.deepStrictEqual(clean({ media: { hiddenLibs: ['3D', '3D', 'a/b', 7] } }).media.hiddenLibs, ['3D', '7']);
  assert.deepStrictEqual(clean({}).media.hiddenLibs, []);
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  assert.match(css, /\.mv-browsepg \.mv-grid \{ grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/, 'five posters across');
  assert.match(js, /class="mv-sortbtn" data-sortmenu/, 'a Sort button above the posters');
});

test('v2.9.255: the Kids pill opens Family, not the nearly empty Children tag', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/video.js'), 'utf8');
  assert.match(js, /label: 'Kids', match: \[\/\^family\$\/i/);
});

test('v2.9.227: the Movies landing is a rotating full-bleed hero, then wide Continue Watching stills and poster rails; Browse All hangs off the grid button', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  assert.match(js, /landingShell\(\{ label: 'Movies'/);
  assert.match(js, /rail\(\{ title: 'Continue Watching', key: 'continue_watching', shape: 'wide'/);
  assert.match(js, /rail\(\{ title: 'New Releases', key: 'new_releases', all: 'new_releases'/);
  assert.match(js, /rail\(\{ title: 'Recently Added', key: 'recently_added', all: 'recently_added'/);
  assert.match(js, /getMovie\(x\.rk\)\.then\(movieSlide\)/, 'later slides are fetched with their details');
  assert.match(js, /data-all="browse"|browseLabel/);
  assert.match(js, /\$\{API\}\/search\?q=/, 'v2.9.243: Search is Luma\'s TMDB search (owned and not owned, movies and shows)');
  assert.match(js, /\/movies\/browse\?sort=/);
  assert.ok(!/railHtml|movies-rail/.test(js), 'the old 3-across rails are gone');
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

test('v2.9.227: wide cards put the title and year underneath, posters are picture only, the landing scrolls and keeps its layer', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/media-landing.css'), 'utf8');
  assert.match(css, /\.ml-landing \{ position: absolute; inset: 0; overflow-y: auto;/);
  assert.match(css, /\.ml-cap \{ display: block; padding:/);
  assert.match(css, /\.ml-card\.poster \.ml-frame \{ height: calc\(255 \* var\(--u\)\); \}/);
  assert.match(css, /\.mv-root:not\(\.on-land\) \.mv-land \{ visibility: hidden; pointer-events: none; \}/, 'hidden, never removed, so Back keeps the scroll');
  assert.match(css, /\.ml-info\.on \{[^}]*visibility: inherit;/, 'the hero text hides with its layer');
});

test('every picture width the Movies page asks for is one the image route serves', () => {
  const { WIDTHS } = require('../lib/plex-lib');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const asked = new Set();
  for (const m of js.matchAll(/withW\([^()]*(?:\([^()]*\)[^()]*)*\)/g)) for (const n of m[0].matchAll(/\b(\d{3,4})\b/g)) asked.add(n[1]);
  assert.ok(asked.size >= 3, `found ${[...asked]}`);
  for (const w of asked) assert.ok(WIDTHS.has(w), `width ${w} is not served`);
});

test('v2.9.227: rails: wide cards carry progress, poster rails end with a See All card that opens the same list as the heading link', async () => {
  const { rail, wideCard, posterCard } = await import('../public/js/media-landing.js');
  const esc = (s) => String(s ?? '');
  const ic = () => '<svg></svg>';
  const posters = Array.from({ length: 14 }, (_, i) => posterCard({ attrs: `data-rk="${i + 1}"`, title: `M${i}`, img: '' }, esc));
  const html = rail({ title: 'New Releases', key: 'new_releases', all: 'new_releases', cards: posters, esc, ic });
  assert.strictEqual((html.match(/data-rk=/g) || []).length, 14);
  const cards = html.slice(html.indexOf('<div class="ml-cards">'));
  assert.ok(cards.lastIndexOf('ml-all-card') > cards.lastIndexOf('data-rk='), 'the See All card is last');
  assert.deepStrictEqual([...html.matchAll(/data-all="([^"]+)"/g)].map((m) => m[1]), ['new_releases', 'new_releases']);
  assert.ok(!html.includes('ml-prog'), 'no progress bar on posters');
  const cw = rail({ title: 'Continue Watching', shape: 'wide', cards: [0.5, 0.2, 0].map((p, i) => wideCard({ attrs: `data-rk="${i}"`, title: 'T', sub: '2018', img: '', progress: p }, esc)), esc, ic });
  assert.strictEqual((cw.match(/ml-prog/g) || []).length, 2, 'only started titles show progress');
  assert.ok(!cw.includes('ml-all-card') && !cw.includes('data-all'), 'Continue Watching has no See All');
  assert.strictEqual(rail({ title: 'X', cards: [], esc, ic }), '');
});

test('v2.9.227: rails scroll sideways with no scrollbar and gentle snapping; pictures fade in once decoded', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/media-landing.css'), 'utf8');
  const railCss = css.match(/\n\.ml-cards \{[^}]*\}/)[0];
  assert.match(railCss, /overflow-x: auto/);
  assert.match(railCss, /scrollbar-width: none/);
  assert.match(railCss, /scroll-snap-type: x proximity/);
  assert.match(css, /\.ml-cards::-webkit-scrollbar \{ display: none; \}/);
  assert.match(css, /\.ml-img \{[^}]*opacity: 0; transition: opacity/);
  assert.match(css, /\.ml-img\.in \{ opacity: 1; \}/);
  assert.ok(!/backdrop-filter|filter: brightness/.test(css), 'no blur or brightness filters on the tablet');
});

test('Details v2.9.225: full-screen cinematic page on the app-wide background; backdrop shown only once decoded; logo title; one meta line with quality marks; ratings and genres; Watch and Trailer; Cast, More Like This and About below', async () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies-details-ref.css'), 'utf8');
  const old = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const ref = fs.readFileSync(path.join(__dirname, '../public/js/movies-details-ref.js'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
  assert.match(js, /S\.page\.innerHTML = detailsRefHtml\(m, \{ esc, ic, withW \}\);/);
  assert.ok(!/function detailsHtml|function castPick|function personHtml/.test(js), 'old Details layout code removed');
  assert.ok(!/\.mv-details/.test(old), 'old Details styles removed');
  assert.match(sw, /\/css\/movies-details-ref\.css/);
  assert.match(sw, /\/js\/movies-details-ref\.js/);
  // the page behind the modal is the app-wide background; the backdrop lives inside the modal only
  assert.match(css, /\.dm-page \{[^}]*background: var\(--app-bg\); background-color: var\(--app-bg-base\);/);
  const heroAt = ref.indexOf('<section class="dm-hero"');
  assert.ok(heroAt > 0 && ref.indexOf('class="dm-art"') > heroAt, 'backdrop art is the first screen');
  assert.ok(!/dm-modal/.test(ref + css), 'no framed modal');
  // no painting in passes: the backdrop is not set in the markup; it is decoded off screen, then shown in one step
  assert.ok(!/dm-art"[^>]*style=/.test(ref), 'no background-image in the markup');
  assert.match(ref, /img\.decode \? img\.decode\(\)/);
  assert.match(css, /\.dm-art \{[^}]*opacity: 0; transition: opacity/);
  assert.match(css, /\.dm-art\.now \{ transition: none; \}/);
  assert.match(ref, /&v=\$\{ART_V\}/, 'a new picture address past the tablet\'s cached 4K originals');
  // read ahead on touch; details cached
  assert.match(js, /addEventListener\('pointerdown', \(e\) => \{ const t = e\.target\.closest\('\[data-rk\]'\); if \(t\) warmMovie\(t\.dataset\.rk\); \}/);
  assert.match(js, /w\.textContent = `Resume from \$\{r\.at\}`/);
  // the speed rules: only opacity and transform move, small shadows
  for (const t of css.match(/transition:[^;]+;/g) || []) assert.match(t, /^transition: (none|((opacity|transform) [^,;]+)(, (opacity|transform) [^,;]+)*);$/, t);
  assert.ok(!/(^|[^-])filter:|will-change|backdrop-filter/.test(css));
  // close, title, buttons
  assert.match(ref, /class="dm-back" data-back aria-label="Back"/);
  assert.match(css, /\.dm-plot \{[^}]*height: calc\(\d+ \* var\(--u\)\);[^}]*overflow: hidden/);
  assert.match(ref, /<div class="dm-acts">\$\{actsHtml\(m, \{ esc, ic \}\)\}<\/div>/);
  const acts = ref.slice(ref.indexOf('function actsHtml'), ref.indexOf('export function detailsRefHtml'));
  assert.ok(acts.indexOf('data-play=') >= 0 && acts.indexOf('data-trailer=') > acts.indexOf('data-play='), 'Watch, then Trailer');
  assert.ok(!/data-info|data-reviews/.test(acts), 'the full plot and the critics are in About, below');
  assert.match(js, /\/movie\/\$\{encodeURIComponent\(rk\)\}\/similar/);
  assert.match(js, /if \(S\.view === 'details' && S\.dstack && S\.dstack\.length\) return showDetails\(S\.dstack\.pop\(\)\);/);
  assert.match(acts, /<span data-watch>Watch<\/span>/);
  assert.match(js, /function infoPopHtml\(m\)/);
  assert.match(js, /function reviewsPopHtml\(m\)/);
  assert.match(ref, /!p\.job && typeof p\.photo === 'string' && p\.photo\.startsWith\('\/api\/'\)\)\.slice\(0, 12\)/);
  assert.match(ref, /addEventListener\('error', drop/);
  assert.match(js, /dropBlankCast\(S\.page\);/);
  assert.match(ref, /el\.scrollHeight <= el\.clientHeight \+ 1/);
  const mod = await import('data:text/javascript;base64,' + Buffer.from(ref).toString('base64'));
  const ctx = { esc: (s) => String(s), ic: () => '', withW: (u, w) => (u ? `${u}&w=${w}` : '') };
  const html = mod.detailsRefHtml({ rk: '1', title: 'Clayface', summary: 'Plot', rating: 'R', year: 2026, runtime: 108, genres: ['Horror', 'Thriller'],
    poster: '/api/luma/img/plex?url=p', backdrop: '/api/luma/img/plex?url=b', logo: '/api/luma/img/plex?url=l', plexTrailer: '9',
    ratings: { imdb: { score: 7.5 }, rtc: { score: 77, fresh: true }, rta: { score: 94, upright: true } },
    quality: { uhd: true, dv: false, hdr: true, atmos: true },
    cast: [{ name: 'James Watkins', job: 'Director', photo: '/api/luma/img/plex?url=d' },
      { name: 'Naomi Ackie', role: 'Caitlyn Corr', photo: '/api/luma/img/plex?url=a' },
      { name: 'No Photo', role: 'Someone', photo: '' },
      { name: 'Max Minghella', role: 'John Borrelli', photo: '/api/luma/img/plex?url=b' }] }, ctx);
  assert.match(html, /<span>2026<\/span><i class="dm-dot"><\/i><span class="dm-cert">R<\/span><i class="dm-dot"><\/i><span>1h 48m<\/span>/);
  assert.match(html, /data-src="\/api\/luma\/img\/plex\?url=b&w=1280&v=2"/);
  assert.ok(!/dm-logo/.test(html), 'v2.9.262: no clear logo');
  assert.match(html, /class="dm-title dm-cinzel xl">Clayface</, 'the title in Cinzel capitals, sized to its length');
  assert.match(html, /<b>7\.5<\/b>[\s\S]*<b>77%<\/b>[\s\S]*<b>94%<\/b>/);
  assert.match(html, /dm-genres">Horror<i class="dm-dot"><\/i>Thriller</);
  assert.match(html, /dm-bdg k">4K</);
  assert.match(html, /dm-bdg">HDR</);
  assert.match(html, /Atmos/);
  assert.match(html, /data-trailer="9"/);
  const castSec = html.slice(html.indexOf('<h3>Cast</h3>'), html.indexOf('data-similar'));
  assert.ok(!/James Watkins|No Photo/.test(castSec), 'no director and no blank photos in Cast');
  assert.match(castSec, /<b>Naomi Ackie<\/b><small>Caitlyn Corr<\/small>/);
  assert.strictEqual((html.match(/class="dm-face"/g) || []).length, 2);
  assert.match(html, /<dt>Director<\/dt><dd>James Watkins<\/dd>/);
  const bare = mod.detailsRefHtml({ rk: '2', title: 'Bare', summary: '', cast: [] }, ctx);
  assert.ok(!/dm-rates|dm-bdgs|dm-genres|data-trailer|<h3>Cast|data-src|dm-logo|has-logo|dm-about/.test(bare));
  assert.match(mod.similarHtml([{ rk: '7', title: 'Moana', sub: '2026', poster: '/api/luma/img/plex?url=m' }], ctx), /class="dm-poster" data-rk="7"/);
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
  assert.match(sw, /shell-v2[5-9][0-9]/);
});

test('v2.9.243: titles not in the library: Luma Watchlist and Download (Sources) on a movie, cards by kind, Sources through Luma', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const ref = fs.readFileSync(path.join(__dirname, '../public/js/movies-details-ref.js'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '../public/js/movies-sources.js'), 'utf8');
  assert.match(js, /data-tm="\$\{k === 'tshow' \? 'show' : 'movie'\}/);
  assert.match(js, /\$\{API\}\/\$\{kind === 'show' \? 'tshow' : 'tmovie'\}\//);
  assert.match(js, /fetch\(`\$\{API\}\/watchlist`, \{ method: 'POST'/);
  assert.match(js, /fetch\(`\$\{API\}\/watchlist\/\$\{m\.tmdb\}`, \{ method: 'DELETE'/);
  assert.match(ref, /data-wl>/); assert.match(ref, /data-sources>/);
  assert.match(src, /fetch\(`\$\{API\}\/sources\?\$\{qs\}`/);
  assert.match(src, /fetch\(`\$\{API\}\/grab`, \{ method: 'POST'[^]*JSON\.stringify\(\{ sid: st\.sid, id \}\)/, 'a grab names a listed release, never a link');
  assert.ok(!/download_url|torrent_url/.test(src));
});

test('v2.9.244 one search for Media: Search top right on Media (no Now Playing pill), scope chips, "Results" over one row of 5 with More; TV Shows opens it on TV', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/movies.js'), 'utf8');
  const hub = fs.readFileSync(path.join(__dirname, '../public/js/mediahub.js'), 'utf8');
  const tv = fs.readFileSync(path.join(__dirname, '../public/js/tvshows.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  assert.match(hub, /class="mh-search" data-gsearch/);
  assert.ok(!/data-now|\/api\/plex\/now/.test(hub), 'no mini player on Media');
  assert.match(hub, /mountMovies\(main, \{ view: 'search', scope: 'all', exit: back \}\)/);
  assert.match(tv, /mountMovies\(main, \{ view: 'search', scope: 'tv'/);
  assert.match(js, /const SCOPES = \[\['all', 'All'\], \['movies', 'Movies'\], \['tv', 'TV Shows'\]\]/);
  assert.match(js, /const RES_ROW = 5;/);
  assert.match(js, /<h2 class="mv-reshead">Results<\/h2>/);
  assert.match(js, /data-more-res/);
  assert.match(css, /\.mv-grid\.mv-res5 \{[^}]*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.mv-reshead \{[^}]*text-align: center/);
});

test('v2.9.245 premium Sources: + Watchlist and Sources on titles not in the library, no plus on their posters; v2.9.262 full-screen Sources walk-through', () => {
  const ref = fs.readFileSync(path.join(__dirname, '../public/js/movies-details-ref.js'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '../public/js/movies-sources.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/css/movies.css'), 'utf8');
  assert.ok(!/Add to Watchlist|<span>Download<\/span>/.test(ref), 'no "Add to Watchlist", no "Download"');
  assert.match(ref, /'Watchlist'/); assert.match(ref, /<span>Sources<\/span>/);
  assert.match(css, /\.ml-card\[data-notlib\] \.ml-frame::after \{ content: none !important/);
  // v2.9.262: full screen in the Where do you want to watch picker's language: the backdrop dimmed behind, "Choose a source" with the
  // title in Cinzel, a three-step path, glass tiles, the recommended release featured, Back and an X
  assert.match(src, /<h2 class="sx-h2">Choose a source<\/h2><div class="sx-name">\$\{esc\(head\)\}/);
  assert.match(src, /\['Resolution', 'Quality', 'Release'\]/);
  assert.match(src, /data-seg-res=/); assert.match(src, /class="src-btn pri" data-grab>/); assert.match(src, /data-srcx/);
  assert.match(src, /class="sx-feat/);
  assert.match(css, /\.sx-name \{[^}]*font-family: Cinzel/);
  assert.match(css, /\.mv-scroll > \.mv-pop\.sxp \{[^}]*inset: 0/);
  assert.ok(!/mv-srcpop/.test(css + src), 'no old navy card');
});
