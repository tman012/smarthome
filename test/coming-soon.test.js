'use strict';
// v2.9.145: /api/luma/coming-soon shapes Luma's TV calendar into this week's Coming Soon cards.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLuma } = require('../lib/luma');

const NOW = Date.parse('2026-12-02T18:00:00Z'); // Wed Dec 2, 1 PM in New York
const EPS = [
  { tmdb_id: 1, show: 'Old News', season: 1, episode: 1, title: 'Aired', air_date: '2026-12-02', airstamp: '2026-12-02T12:00:00+00:00', poster_path: '/oldNewsPoster1.jpg' },
  { tmdb_id: 2, show: 'Scrubs', season: 2, episode: 9, title: 'My Worthless Peon', air_date: '2026-12-02', airstamp: '2026-12-03T01:00:00+00:00', poster_path: '/l1EzNg0WMaoAu7oPa2oMXLizc4W.jpg', backdrop_path: '/qkxgja3V0eSjQYX8oLKidRVJ2Md.jpg' },
  { tmdb_id: 3, show: "Mike Judge's Beavis and Butt-Head", season: 4, episode: 20, title: 'B', air_date: '2026-12-02', airstamp: '2026-12-03T03:30:00+00:00', poster_path: '/75am8jsmRHHcpIPkm4RyrMn851A.jpg' },
  { tmdb_id: 3, show: "Mike Judge's Beavis and Butt-Head", season: 4, episode: 19, title: 'A', air_date: '2026-12-02', airstamp: '2026-12-03T03:30:00+00:00', poster_path: '/75am8jsmRHHcpIPkm4RyrMn851A.jpg' },
  { tmdb_id: 4, show: 'Mountain Men', season: 15, episode: 8, title: 'New Line of Defense', air_date: '2026-12-02', airstamp: null, poster_path: '/6OnwNi6qU3fbiyUChoKndiw69rS.jpg' },
  { tmdb_id: 5, show: 'Storage Wars', season: 19, episode: 2, title: 'Vaults', air_date: '2026-12-05', airstamp: null, poster_path: 'bad path' },
  { tmdb_id: 6, show: 'Next Week', season: 1, episode: 1, title: 'Too Far', air_date: '2026-12-09', airstamp: null },
];

function luma(handler) {
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, key: o.headers['X-API-Key'] }); return handler(new URL(url)); };
  return { l: createLuma({ base: 'http://luma.test', key: 'secret-key', log: {}, fetchImpl }), calls };
}

test('this week in New York: aired dropped, binge drops grouped, day/time labels, proxied art', async () => {
  const { l, calls } = luma(() => new Response(JSON.stringify({ episodes: EPS }), { status: 200 }));
  const d = await l.comingSoon({ now: NOW });
  assert.equal(calls[0].url, 'http://luma.test/api/settings/tv/calendar?start=2026-12-02&days=7');
  assert.equal(calls[0].key, 'secret-key');
  assert.equal(d.ok, true);
  assert.equal(d.start, '2026-12-02');
  assert.deepEqual(d.items.map((x) => [x.title, x.code, x.when, x.epTitle]), [
    ['Mountain Men', 'S15E08', 'Today', 'New Line of Defense'],
    ['Scrubs', 'S02E09', 'Tonight \u00b7 8 PM', 'My Worthless Peon'],
    ["Mike Judge's Beavis and Butt-Head", 'S04E19\u2013E20', 'Tonight \u00b7 10:30 PM', '2 episodes'],
    ['Storage Wars', 'S19E02', 'Sat', 'Vaults'],
  ]);
  const scrubs = d.items[1];
  assert.equal(scrubs.kind, 'tshow'); assert.equal(scrubs.rk, '2');
  assert.equal(scrubs.poster, '/api/luma/img/tmdb?path=%2Fl1EzNg0WMaoAu7oPa2oMXLizc4W.jpg&size=w342');
  assert.equal(scrubs.art, '/api/luma/img/tmdb?path=%2Fqkxgja3V0eSjQYX8oLKidRVJ2Md.jpg&size=w780');
  assert.equal(d.items[3].poster, '', 'an unsafe image path is dropped, never passed through');
  assert.doesNotMatch(JSON.stringify(d), /secret-key|luma\.test/);
});

test('Luma refusing or down: ok false, no items, a reason, never throws', async () => {
  for (const [status, reason] of [[401, 'auth'], [403, 'auth'], [404, 'unsupported'], [502, 'unreachable']]) {
    const { l } = luma(() => new Response('{"error":"x"}', { status }));
    const d = await l.comingSoon({ now: NOW });
    assert.deepEqual({ ok: d.ok, items: d.items, reason: d.reason }, { ok: false, items: [], reason }, `status ${status}`);
  }
  const { l } = luma(() => { throw new Error('ECONNREFUSED'); });
  const d = await l.comingSoon({ now: NOW });
  assert.equal(d.ok, false); assert.equal(d.reason, 'unreachable');
});

test('the week is cached; a later outage keeps serving the last good week', async () => {
  let up = true; let n = 0;
  const { l } = luma(() => { n += 1; return up ? new Response(JSON.stringify({ episodes: EPS }), { status: 200 }) : new Response('', { status: 503 }); });
  const a = await l.comingSoon({ now: NOW });
  const b = await l.comingSoon({ now: NOW + 60e3 });
  assert.equal(n, 1, 'second read is served from cache');
  assert.deepEqual(a.items.map((x) => x.title), b.items.map((x) => x.title));
  up = false;
  assert.equal(a.ok, true);
});
