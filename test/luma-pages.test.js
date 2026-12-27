'use strict';
// v2.9.259–v2.9.261: the More hub's Luma pages: Activity (queue + history), Watchlist (movies + TV premieres) and
// What you're missing (Luma v379's full list, with rating levels, filters and paging). Luma is a fake.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createLuma } = require('../lib/luma');

function luma(handler) {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(new URL(url)); return handler(new URL(url)); };
  return { l: createLuma({ base: 'http://luma.test', key: 'secret-key', log: {}, fetchImpl }), calls };
}
const json = (b, status = 200) => new Response(JSON.stringify(b), { status });

test('Activity: the queue and finished downloads, shaped and with proxied posters', async () => {
  const { l } = luma((u) => {
    if (u.pathname === '/api/downloads/queue') return json({ downloads: [{ title: 'Heat', year: 1995, media_type: 'movie', progress: 0.42, eta: '5m', status: 'downloading', size_total: 8e9, size_remaining: 4e9, speed: 2e7, poster_path: '/wcinCf1ov2D6M3P7BBZkzQFOiIb.jpg', hash: 'abc' }] });
    if (u.pathname === '/api/downloads/history') return json({ history: [{ tmdb_title: 'Nocturne', tmdb_year: '2026', media_type: 'tv', season: 1, episode: 8, episode_title: 'Under', completed_timestamp: 1796962250, origin_label: 'Other', success: true, poster_path: '/n.jpg' }] });
    return json({}, 404);
  });
  const d = await l.activity();
  assert.equal(d.active[0].title, 'Heat'); assert.equal(d.active[0].progress, 0.42);
  assert.equal(d.active[0].poster, '/api/luma/img/tmdb?path=%2FwcinCf1ov2D6M3P7BBZkzQFOiIb.jpg&size=w185');
  assert.equal('hash' in d.active[0], false, 'no torrent hash leaves the server');
  assert.deepEqual([d.recent[0].kind, d.recent[0].season, d.recent[0].episode, d.recent[0].at], ['show', 1, 8, 1796962250000]);
});

test('Watchlist: movies by id, TV premieres from the calendar minus shows already on the air', async () => {
  const { l } = luma((u) => {
    if (u.pathname === '/api/movies/watchlist/tmdb-ids') return json({ tmdb_ids: [11] });
    if (u.pathname === '/api/movie/11') return json({ title: 'Dune: Part Three', release_date: '2026-12-15', poster_path: '/d.jpg' });
    if (u.pathname === '/api/settings/tv/calendar') {
      if (u.searchParams.get('days') === '45') return json({ episodes: [{ series_id: 2, show: 'Raw', episode: 3, air_date: '2026-12-01' }] });
      return json({ episodes: [
        { series_id: 1, tmdb_id: 100, show: 'New Show', season: 1, episode: 1, air_date: '2027-01-02', poster_path: '/s.jpg' },
        { series_id: 2, tmdb_id: 200, show: 'Raw', season: 35, episode: 1, air_date: '2027-01-05' },
        { series_id: 3, tmdb_id: 300, show: 'Have It', season: 2, episode: 1, air_date: '2027-01-06', downloaded: true },
      ] });
    }
    return json({}, 404);
  });
  const d = await l.watchlistAll();
  assert.deepEqual(d.movies.map((m) => [m.tmdb, m.title, m.release]), [[11, 'Dune: Part Three', '2026-12-15']]);
  assert.deepEqual(d.tv.map((s) => [s.title, s.season]), [['New Show', 1]]);
});

test('What you\'re missing: IMDb rating levels and language map to Luma\'s rules, bad input is ignored, paging slices the list', async () => {
  const movies = Array.from({ length: 130 }, (_, i) => ({ tmdb_id: i + 1, title: `Film ${i + 1}`, year: 1990 + (i % 30), imdb_rating: 7.46, imdb_votes: 300000, poster_path: `/f${i}.jpg` }));
  const { l, calls } = luma((u) => (u.pathname === '/api/rails/what-youre-missing/all'
    ? json({ movies, total: 130, pool_size: 900, genres: [{ id: 37, name: 'Western', count: 4 }], list_rules: { min_rating: 6.5, min_votes: 25000, year_from: 1970, languages: ['en'] } }) : json({}, 404)));
  const d = await l.missingList(new URLSearchParams('level=best&sort=votes&genre=37&decade=1990&offset=120&limit=60'));
  const q = calls[0].searchParams;
  assert.deepEqual([q.get('min_rating'), q.get('min_votes'), q.get('sort'), q.get('genre'), q.get('decade'), q.get('language')], ['7.5', '100000', 'votes', '37', '1990', 'any']);
  assert.equal(d.items.length, 10); assert.equal(d.items[0].tmdb, 121); assert.equal(d.items[0].rating, 7.5);
  assert.equal(d.total, 130); assert.deepEqual(d.genres, [{ id: 37, name: 'Western', count: 4 }]);
  assert.deepEqual(d.rules, { minRating: 6.5, minVotes: 25000, languages: ['en'] });   // Luma's settings, for the level menu
  await l.missingList(new URLSearchParams('level=nope&sort=x&genre=<b>&decade=1995&language=xx'));
  const q2 = calls[1].searchParams;
  assert.deepEqual([q2.get('min_rating'), q2.get('min_votes'), q2.get('sort'), q2.get('genre'), q2.get('decade'), q2.get('language')],
    [null, null, 'rating', null, null, 'any']);         // the list as Luma's settings make it: no minimums sent
  await l.missingList(new URLSearchParams('language=foreign'));
  assert.equal(calls[2].searchParams.get('language'), 'foreign');
});

test('the More hub has Watchlist, Activity and Missing movies; the page module paints all three', () => {
  const cp = fs.readFileSync(path.join(__dirname, '../public/js/control-panel.js'), 'utf8');
  for (const k of ['watchlist', 'activity', 'missing']) assert.match(cp, new RegExp(`key: '${k}'`));
  const lp = fs.readFileSync(path.join(__dirname, '../public/js/luma-pages.js'), 'utf8');
  assert.match(lp, /kind === 'missing'/); assert.match(lp, /\/missing\?level=/);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8'), /\/js\/luma-pages\.js/);
});
