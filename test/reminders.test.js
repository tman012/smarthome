'use strict';
// v2.9.324: Notify Me (lib/reminders.js), the push it sends (lib/webpush.js), and the routes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const push = require('../lib/webpush');
const { createReminders } = require('../lib/reminders');
const { createSettings } = require('../lib/settings');
const { startStack, request } = require('./helpers');

const quiet = { log() {}, warn() {}, error() {} };
const MIN = 60e3;
const T0 = Date.parse('2027-01-02T20:00:00Z');
const PHONE = 'a'.repeat(24); const OTHER = 'b'.repeat(24);
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rem-'));

function phone(n = 1) {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: `https://web.push.apple.com/p${n}`, keys: { p256dh: e.getPublicKey('base64url'), auth: auth.toString('base64url') } };
  const read = (b) => { // what the phone does with it (RFC 8188 and 8291)
    const h = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
    const salt = b.subarray(0, 16); const pub = b.subarray(21, 21 + b[20]); const body = b.subarray(21 + b[20]);
    const ikm = h(e.computeSecret(pub), auth, Buffer.concat([Buffer.from('WebPush: info\0'), e.getPublicKey(), pub]), 32);
    const d = crypto.createDecipheriv('aes-128-gcm', h(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), h(ikm, salt, 'Content-Encoding: nonce\0', 12));
    d.setAuthTag(body.subarray(-16));
    const out = Buffer.concat([d.update(body.subarray(0, -16)), d.final()]);
    assert.equal(out.at(-1), 2);
    return JSON.parse(out.subarray(0, -1));
  };
  return { sub, read };
}
const game = (over = {}) => ({ id: '77', league: 'nfl', date: '2027-01-02T21:30Z', timeValid: true, state: 'pre', statusName: 'STATUS_SCHEDULED', home: { mascot: 'Jaguars' }, away: { mascot: 'Commanders' }, broadcasts: [{ name: 'NBC' }], ...over });

function setup(over = {}) {
  const s = { t: T0, games: [game()], leads: { games: 15, shows: 5 }, sent: [], answer: 201, asked: [] };
  const p = phone(1); const q = phone(2);
  const opts = {
    dataDir: dir(), log: quiet, gameDay: 'http://gd', leads: () => s.leads, now: () => s.t,
    fetchImpl: async (u) => { s.asked.push(u); const o = /offset=(\d)/.exec(u); if (u.includes('/api/myteams')) return Response.json({ teams: [] }); if (u.includes('/gamefull/')) return Response.json(s.far || { error: 'x' }); return Response.json({ nfl: { games: !o || o[1] === '0' ? s.games : [] } }); },
    pushFetch: async (u, o) => { s.sent.push({ u, h: o.headers, m: (u.endsWith('p1') ? p : q).read(o.body) }); return new Response('', { status: s.answer }); },
    ...over,
  };
  const r = createReminders(opts);
  return { s, r, p, q, opts };
}

test('the sign-up key signs for that push service, and the phone can read the message', async () => {
  const k = push.createKeys();
  const a = push.authorization('https://web.push.apple.com/x', k, T0);
  const [, t, pub] = /^vapid t=(\S+), k=(\S+)$/.exec(a);
  const [h, c, sig] = t.split('.');
  const raw = Buffer.from(pub, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://web.push.apple.com');
  const p = phone();
  assert.deepEqual(p.read(push.encrypt('{"title":"Æ’"}', p.sub.keys)), { title: 'Æ’' });
  assert.equal(push.pushEndpoint('https://evil.test/x'), false);
});

test('a game: once, the set time before, to the phone that asked', async () => {
  const { s, r, p, q } = setup();
  r.setDevice(PHONE, p.sub); r.setDevice(OTHER, q.sub);
  const a = await r.add({ key: 'game:nfl:77', device: PHONE });
  assert.equal(a.status, 200);
  assert.equal(a.j.items[0].title, 'Commanders at Jaguars');
  assert.equal(r.status(OTHER).items.length, 0);
  s.t = T0 + 74 * MIN; await r.run(); assert.equal(s.sent.length, 0);
  s.t = T0 + 75 * MIN; await r.run(); await r.run();
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].m.body, /^Starts in 15 minutes, at .* · NBC$/);
  assert.deepEqual(s.sent[0].m.link, { page: 'game', game: 'nfl:77' });
  assert.equal(r.status(PHONE).items.length, 1, 'still listed until it starts');
  s.t = T0 + 101 * MIN; await r.run(); assert.equal(r.status(PHONE).items.length, 0);
});

test('a moved kickoff moves it, a postponed game says so, and one with no time yet waits', async () => {
  const { s, r, p } = setup();
  r.setDevice(PHONE, p.sub);
  await r.add({ key: 'game:nfl:77', device: PHONE });
  s.games = [game({ date: '2027-01-02T22:30Z' })];
  s.t = T0 + 76 * MIN; await r.run(); assert.equal(s.sent.length, 0);
  s.games = [game({ date: '2027-01-02T22:30Z', statusName: 'STATUS_POSTPONED' })];
  s.t = T0 + 82 * MIN; await r.run(); await r.run();
  assert.equal(s.sent.length, 1); assert.match(s.sent[0].m.body, /^Not being played as scheduled/);
  const b = setup(); b.s.games = [game({ date: '2027-01-02T20:30Z', timeValid: false })];
  b.r.setDevice(PHONE, b.p.sub); await b.r.add({ key: 'game:nfl:77', device: PHONE });
  b.s.t = T0 + 40 * MIN; await b.r.run(); assert.equal(b.s.sent.length, 0);
  b.s.games = [game({ date: '2027-01-02T20:55Z' })];
  b.s.t = T0 + 46 * MIN; await b.r.run(); assert.equal(b.s.sent.length, 1);
});

test('a show: its own time, set inside that time it comes at the start; the tablet’s goes to every phone', async () => {
  const { s, r, p, q } = setup();
  const start = T0 + 3 * MIN;
  const item = { key: `tv:0123456789:${start}`, title: 'The <b>News', sub: 'CNN', start };
  assert.equal((await r.add(item)).status, 409, 'no phone has Reminders on');
  r.setDevice(PHONE, p.sub); r.setDevice(OTHER, q.sub);
  assert.equal((await r.add(item)).status, 200);
  await r.run(); assert.equal(s.sent.length, 0);
  s.t = start; await r.run();
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[0].m.title, 'The b News'); assert.equal(s.sent[0].m.body, 'Starting now · CNN');
  assert.deepEqual(s.sent[0].m.link, { page: 'livetv', channel: '0123456789' });
});

test('a send that fails is tried again; a phone that dropped its sign-up keeps its reminders and hears after signing up again', async () => {
  const { s, r, p, q } = setup();
  const start = T0 + 20 * MIN;
  r.setDevice(PHONE, p.sub);
  await r.add({ key: `tv:0123456789:${start}`, title: 'News', start, device: PHONE });
  s.t = T0 + 15 * MIN; s.answer = 500; await r.run();
  s.answer = 410; await r.run();
  assert.equal(r.status(PHONE).on, false); assert.equal(r.status(PHONE).items.length, 1);
  await r.run(); assert.equal(s.sent.length, 2);
  s.answer = 201; r.setDevice(PHONE, q.sub); await r.run();
  assert.equal(s.sent.length, 3); assert.match(s.sent[2].u, /p2$/);
});

test('a game weeks away is found by its week; what is over or unknown is refused; all of it survives a restart', async () => {
  const { s, r, p, opts } = setup();
  r.setDevice(PHONE, p.sub);
  s.far = game({ id: '88', date: '2027-02-20T18:00Z' });
  assert.equal((await r.add({ key: 'game:nfl:88', device: PHONE, st: 2, wk: 18 })).status, 200);
  assert.equal((await r.add({ key: 'game:nfl:99', device: PHONE })).status, 404);
  s.games = [game({ state: 'in' })];
  assert.equal((await r.add({ key: 'game:nfl:77', device: PHONE })).status, 409);
  assert.equal((await r.add({ key: 'x', device: PHONE })).status, 400);
  const again = createReminders(opts);
  assert.deepEqual(again.status(PHONE), r.status(PHONE));
  assert.equal(fs.statSync(path.join(opts.dataDir, 'reminders.json')).mode & 0o777, 0o600);
  assert.equal(again.remove({ key: 'game:nfl:88', device: PHONE }).j.items.length, 0);
});

test('Settings keeps the two times, and a page that does not know them cannot reset them', () => {
  const st = createSettings({ dataDir: dir(), log: quiet });
  assert.deepEqual(st.get().notifications, { games: 15, shows: 5 });
  st.save({ ...st.get(), notifications: { games: 30, shows: 0 } });
  const old = { ...st.get() }; delete old.notifications; st.save(old);
  assert.deepEqual(st.get().notifications, { games: 30, shows: 0 });
  st.save({ ...st.get(), notifications: { games: 7, shows: 'x' } });
  assert.deepEqual(st.get().notifications, { games: 15, shows: 5 });
});
