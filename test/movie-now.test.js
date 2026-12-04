'use strict';
// The movie Now Playing source: /api/plex/now reads the owner's movie session from Plex. Other accounts and stopped sessions never come
// through; the owner's episodes come back apart (`episodes`), never as the movie; the player maps to its room; and no token is in the answer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, movieSession, episodeSession, TOKEN } = require('./mock-plex');

const get = (port, path) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(c).toString() })); }).on('error', reject);
});

async function stack(sessions) {
  const plex = await startMockPlex({ sessions });
  const mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'mnow-')) });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { plex, port, async close() { await app.close(); await mock.close(); await plex.close(); } };
}

test('the owner\'s movie on Plezy: title, year, runtime, room, progress and art; no token', async () => {
  const s = await stack([movieSession()]);
  try {
    const r = await get(s.port, '/api/plex/now');
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    const j = JSON.parse(r.text);
    assert.equal(j.ok, true);
    assert.equal(j.now.title, 'Rob Lowe: The Outsider');
    assert.equal(j.now.year, 2015);
    assert.equal(j.now.runtime, 93);
    assert.equal(j.now.state, 'playing');
    assert.equal(j.now.pos, 3438);
    assert.equal(j.now.dur, 5585);
    assert.equal(j.now.room, 'Family Room');
    assert.match(j.now.backdrop, /^\/api\/luma\/img\/plex\?url=%2Flibrary%2Fmetadata%2F94809%2Fart%2F\d+&w=1280$/);
    assert.match(j.now.logo, /clearLogo/);
    assert.ok(!r.text.includes(TOKEN) && !/X-Plex-Token/i.test(r.text));
  } finally { await s.close(); }
});

test('other accounts and stopped players are ignored, an episode is never the movie; a paused movie reports paused', async () => {
  const s = await stack([
    movieSession({ ratingKey: '1', title: 'Someone Else', User: { title: 'corbin93' } }),
    episodeSession(),
    movieSession({ ratingKey: '2', title: 'Stopped', Player: { title: 'SHIELD', state: 'stopped' } }),
  ]);
  try {
    const first = JSON.parse((await get(s.port, '/api/plex/now')).text);
    assert.equal(first.now, null, 'an episode never fills the movie slot');
    assert.equal(first.episodes.length, 1);
    assert.equal(first.episodes[0].show, 'Severance');
    s.plex.set([movieSession({ ratingKey: '1', title: 'Someone Else', User: { title: 'corbin93' } }), movieSession({ Player: { title: 'SHIELD', device: 'SHIELD Android TV', state: 'paused' } })]);
    await new Promise((r) => setTimeout(r, 2100));
    const j = JSON.parse((await get(s.port, '/api/plex/now')).text);
    assert.equal(j.now.title, 'Rob Lowe: The Outsider');
    assert.equal(j.now.state, 'paused');
  } finally { await s.close(); }
});

test('an unknown player shows its own name as the room; Plex down is reported, not hidden', async () => {
  const s = await stack([movieSession({ Player: { title: 'Bedroom TV', device: 'Fire TV', state: 'playing' } })]);
  try {
    assert.equal(JSON.parse((await get(s.port, '/api/plex/now')).text).now.room, 'Bedroom TV');
  } finally { await s.close(); }
  const down = await stack([]);
  const port = down.port;
  await down.plex.close();
  try {
    await new Promise((r) => setTimeout(r, 2100));
    assert.deepEqual(JSON.parse((await get(port, '/api/plex/now')).text), { ok: false, now: null });
  } finally { await down.close().catch(() => {}); }
});
