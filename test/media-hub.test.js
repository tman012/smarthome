'use strict';
// v2.9.223: the Media hub and TV Shows feeds. On Deck carries episodes (show art and title, the episode's code and own title, progress,
// and the show's key so a tap opens the show); the hub and TV home routes are served stale-while-refreshing from Plex; TV browse and
// search merge every TV library; the browser code for both pages never sees a Plex token.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlexLib } = require('../lib/plex-lib');
const { createLuma } = require('../lib/luma');

function server(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); seen.push(u); handler(u, res); });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ base: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() })));
}
const DECK = { MediaContainer: { Metadata: [
  { type: 'movie', ratingKey: '11', title: 'A Movie', year: 2001, duration: 1000, viewOffset: 250, art: '/library/metadata/11/art/1', thumb: '/library/metadata/11/thumb/1' },
  { type: 'episode', ratingKey: '21', title: 'The Quiz', parentIndex: 1, index: 3, grandparentRatingKey: '20', grandparentTitle: 'The Office', grandparentArt: '/library/metadata/20/art/5', grandparentThumb: '/library/metadata/20/thumb/5', thumb: '/library/metadata/21/thumb/9', duration: 1000, viewOffset: 100 },
  { type: 'episode', ratingKey: '31', title: 'Army', parentIndex: 2, index: 16, grandparentRatingKey: '30', grandparentTitle: 'Bluey', duration: 1000, viewOffset: 0 },
  { type: 'episode', ratingKey: '41', title: 'No show key', duration: 1000 },
] } };

function plexFor(t, base) {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const plex = createPlexLib({ url: base, token: 'tok-test', cacheDir, log: { log() {}, warn() {} }, warm: false });
  t.after(() => plex.close());
  return plex;
}

test('On Deck keeps movies and episodes in Plex order; an episode is its show (art, title, key) with the code and its own title', async (t) => {
  const up = await server((u, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(u.pathname === '/library/onDeck' ? DECK : {})); });
  t.after(up.close);
  const plex = plexFor(t, up.base);
  const deck = await plex.onDeck();
  assert.deepStrictEqual(deck.map((x) => [x.kind, x.rk, x.title]), [['movie', '11', 'A Movie'], ['episode', '21', 'The Office'], ['episode', '31', 'Bluey']]);
  const ep = deck[1];
  assert.strictEqual(ep.show, '20');
  assert.strictEqual(ep.code, 'S1 · E3');
  assert.strictEqual(ep.sub, 'S1 · E3 · The Quiz');
  assert.strictEqual(ep.progress, 0.1);
  assert.match(ep.art, /url=%2Flibrary%2Fmetadata%2F20%2Fart%2F5&w=780$/, 'the show\'s art, not the episode still');
  assert.doesNotMatch(JSON.stringify(deck), /tok-test/);
  await plex.onDeck();
  assert.strictEqual(up.seen.filter((u) => u.pathname === '/library/onDeck').length, 1, 'kept for a moment');
});

test('/api/luma/hub and /tv/home answer from Plex; a repeat visit is served from memory while a fresh read runs behind it', async () => {
  let calls = 0;
  const plex = {
    configured: true,
    hub: async () => { calls += 1; return { continue: [{ kind: 'movie', rk: '1', title: `Call ${calls}` }], movies: [], shows: [], released: [] }; },
    onDeck: async () => { calls += 1; return [{ kind: 'movie', rk: '1', title: `Deck ${calls}` }]; },
    tvHome: async () => ({ hero: null, continue: [], recent: [{ kind: 'show', rk: '5', title: 'S' }] }),
    tvSearch: async (q) => ({ results: [{ kind: 'show', rk: '7', title: q }] }),
    tvBrowse: async ({ sort, offset, limit }) => ({ items: [], total: 0, sort, offset: Number(offset), limit: Number(limit), hasMore: false }),
  };
  const luma = createLuma({ base: 'http://127.0.0.1:9', key: 'k-test', log: { log() {}, warn() {} }, plex, fetchImpl: async () => { throw new Error('no luma'); } });
  const call = async (p, search = '') => {
    let status = 0; let body = '';
    const res = { writeHead: (s) => { status = s; }, setHeader() {}, end: (b) => { body = b; }, statusCode: 200 };
    const req = { method: 'GET', headers: {} };
    const ok = await luma.handle(req, res, p, search);
    return { ok, status: status || res.statusCode, json: body ? JSON.parse(body) : null };
  };
  const a = await call('/hub');
  assert.strictEqual(a.status, 200);
  assert.strictEqual(a.json.continue[0].title, 'Call 1');
  assert.strictEqual((await call('/hub')).json.continue[0].title, 'Call 1', 'cached');
  assert.strictEqual(calls, 1);
  assert.strictEqual((await call('/continue')).json.items[0].title, 'Deck 2');
  assert.strictEqual((await call('/continue')).json.items[0].title, 'Deck 3', 'never an older list');
  assert.deepStrictEqual((await call('/tv/home')).json.recent.map((x) => x.rk), ['5']);
  assert.strictEqual((await call('/tv/search', '?q=Scrubs')).json.results[0].title, 'Scrubs');
  const b = (await call('/tv/browse', '?sort=added&offset=40&limit=40')).json;
  assert.deepStrictEqual([b.sort, b.offset, b.limit], ['added', 40, 40]);
});

test('TV browse and search merge every TV library and leave movies out', async (t) => {
  const up = await server((u, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/library/sections') return res.end(JSON.stringify({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie' }, { key: '2', title: 'TV Shows', type: 'show' }, { key: '3', title: 'Kids TV', type: 'show' }] } }));
    if (u.pathname === '/library/sections/2/all') return res.end(JSON.stringify({ MediaContainer: { totalSize: 2, Metadata: [{ ratingKey: '201', type: 'show', title: 'Scrubs', year: 2001, addedAt: 5 }, { ratingKey: '202', type: 'show', title: 'The Office', year: 2005, addedAt: 9 }] } }));
    if (u.pathname === '/library/sections/3/all') return res.end(JSON.stringify({ MediaContainer: { totalSize: 2, Metadata: [{ ratingKey: '301', type: 'show', title: 'Bluey', year: 2018, addedAt: 7 }, { ratingKey: '302', type: 'show', title: 'Scrubs', year: 2001, addedAt: 1 }] } }));
    if (u.pathname === '/library/sections/1/all') return res.end(JSON.stringify({ MediaContainer: { totalSize: 1, Metadata: [{ ratingKey: '101', type: 'movie', title: 'Scrubs: The Movie', year: 2010 }] } }));
    res.end('{}');
  });
  t.after(up.close);
  const plex = plexFor(t, up.base);
  const all = await plex.tvBrowse({ sort: 'title' });
  assert.deepStrictEqual(all.items.map((x) => x.title), ['Bluey', 'Scrubs', 'The Office'], 'one Scrubs, no movies');
  assert.ok(all.items.every((x) => x.kind === 'show'));
  const added = await plex.tvBrowse({ sort: 'added' });
  assert.deepStrictEqual(added.items.map((x) => x.title), ['The Office', 'Bluey', 'Scrubs']);
  const s = await plex.tvSearch('scrubs');
  assert.deepStrictEqual(s.results.map((x) => [x.kind, x.title]), [['show', 'Scrubs']]);
});

test('the hub and TV Shows browser code: no Plex token, section tiles open through the shell, Back returns to the hub', () => {
  const hub = fs.readFileSync(path.join(__dirname, '../public/js/mediahub.js'), 'utf8');
  const tv = fs.readFileSync(path.join(__dirname, '../public/js/tvshows.js'), 'utf8');
  const cp = fs.readFileSync(path.join(__dirname, '../public/js/control-panel.js'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
  assert.ok(!/X-Plex|plexToken|PLEX_TOKEN/i.test(hub + tv));
  assert.match(hub, /data-hub="\$\{esc\(s\.key\)\}"/, 'tiles carry data-hub for the shell\'s openHubCard');
  assert.match(hub, /exit: back/);
  assert.match(tv, /if \(S\.exit\) \{ const exit = S\.exit; unmountTv\(\); return exit\(\); \}/);
  assert.match(cp, /import\('\.\/mediahub\.js'\)\.then\(\(m\) => \{ if \(tab === 'media'\) m\.mountHub\(main\); \}\)/);
  assert.match(cp, /key === 'shows'\) \{[^}]*import\('\.\/tvshows\.js'\)/);
  for (const f of ['/js/mediahub.js', '/js/tvshows.js', '/css/media-hub.css']) assert.ok(sw.includes(`'${f}'`), f);
  assert.match(tv, /season\/\$\{n\}\?fast=1/, 'a season paints from the fast answer first');
});

test('pictures: a backdrop Plex could not resize is not kept for good, and a title logo is resized as a PNG', async (t) => {
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1000 * 1024), Buffer.from([0xff, 0xd9])]);
  const small = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000), Buffer.from([0xff, 0xd9])]);
  let resize = false;
  const up = await server((u, res) => {
    if (u.pathname === '/photo/:/transcode') {
      if (!resize) { res.writeHead(500); res.end('no'); return; }
      res.writeHead(200, { 'Content-Type': u.searchParams.get('format') === 'png' ? 'image/png' : 'image/jpeg' });
      res.end(small); return;
    }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(big);
  });
  t.after(up.close);
  const plex = plexFor(t, up.base);
  const art = '/library/metadata/5/art/1';
  const first = await plex._loadImage(art, '1280');
  assert.strictEqual(first.body.length, big.length, 'the original stands in while Plex cannot resize');
  resize = true;
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60e3;
  try {
    const later = await plex._loadImage(art, '1280');
    assert.strictEqual(later.body.length, small.length, 'asked again later, and the sized picture replaces it');
  } finally { Date.now = realNow; }
  await plex._loadImage('/library/metadata/5/clearLogo/1', '500');
  const logoReq = up.seen.find((u) => u.pathname === '/photo/:/transcode' && /clearLogo/.test(u.searchParams.get('url')));
  assert.strictEqual(logoReq.searchParams.get('height'), '250');
  assert.strictEqual(logoReq.searchParams.get('format'), 'png');
});

test('More Like This: Plex\'s similar movies in the library, posters only, never the movie itself or a show', async (t) => {
  const up = await server((u, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (u.pathname === '/library/metadata/5/similar') return res.end(JSON.stringify({ MediaContainer: { Metadata: [
      { type: 'movie', ratingKey: '6', title: 'Moana', year: 2026, thumb: '/library/metadata/6/thumb/1' },
      { type: 'movie', ratingKey: '5', title: 'Itself', thumb: '/library/metadata/5/thumb/1' },
      { type: 'show', ratingKey: '7', title: 'A Show', thumb: '/library/metadata/7/thumb/1' },
      { type: 'movie', ratingKey: '8', title: 'No Poster' },
    ] } }));
    res.end('{}');
  });
  t.after(up.close);
  const plex = plexFor(t, up.base);
  const v = await plex.similar('5');
  assert.deepStrictEqual(v.items.map((x) => [x.rk, x.title, x.sub]), [['6', 'Moana', '2026']]);
  assert.match(v.items[0].poster, /url=%2Flibrary%2Fmetadata%2F6%2Fthumb%2F1&w=342$/);
});
