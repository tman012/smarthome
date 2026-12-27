'use strict';
// v2.9.247: the family Calendar (lib/calendar.js) against the stand-in Google (lib/mock-google.js), and its routes through the app.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCalendar } = require('../lib/calendar');
const { startMockGoogle } = require('../lib/mock-google');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const http = require('http');
// fetch() will not send another Host header; the PIN gate decides remote by it
function req(base, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(p, base);
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: () => JSON.parse(b) })); });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}

const quiet = { log() {}, warn() {}, error() {} };
const REDIRECT = 'https://smarthome.example/api/calendar/callback';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cal-test-'));
const pad = (n) => String(n).padStart(2, '0');
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthRange = () => { const n = new Date(); return [day(new Date(n.getFullYear(), n.getMonth(), 1)), day(new Date(n.getFullYear(), n.getMonth() + 1, 0))]; };

async function setup() {
  const g = await startMockGoogle();
  const dir = tmp();
  const make = () => createCalendar({ dataDir: dir, redirectUri: REDIRECT, log: quiet, authUrl: g.authUrl, tokenUrl: g.tokenUrl, revokeUrl: g.revokeUrl, apiUrl: g.apiUrl });
  const cal = make();
  // Google's sign-in page answers at once; follow it to the callback query
  const signIn = async (c = cal) => {
    const url = c.start({ back: '' });
    const loc = (await fetch(url, { redirect: 'manual' })).headers.get('location');
    return c.callback(new URL(loc).searchParams);
  };
  return { g, dir, cal, make, signIn, close: () => g.close() };
}

test('the client: a Google client ID and secret are checked, kept 0600 and never shown; the secret can be kept when the ID is unchanged', async () => {
  const s = await setup();
  try {
    assert.equal(s.cal.setClient({ clientId: 'nope', clientSecret: 'GOCSPX-abcdefghij' }).status, 400);
    assert.equal(s.cal.setClient({ clientId: s.g.clientId, clientSecret: '' }).status, 400, 'a secret is needed the first time');
    assert.equal(s.cal.setClient({ clientId: s.g.clientId, clientSecret: 'has spaces in it' }).status, 400);
    const r = s.cal.setClient({ clientId: s.g.clientId, clientSecret: s.g.clientSecret });
    assert.equal(r.status, 200);
    assert.equal(r.j.configured, true); assert.equal(r.j.hasSecret, true);
    assert.ok(!JSON.stringify(r.j).includes(s.g.clientSecret), 'status never carries the secret');
    assert.equal(s.cal.setClient({ clientId: s.g.clientId, clientSecret: '' }).status, 200, 'same ID, empty secret: kept');
    const file = path.join(s.dir, 'google-calendar.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).clientSecret, s.g.clientSecret);
  } finally { await s.close(); }
});

test('sign-in: PKCE and a single-use state; two family accounts; tokens stay on the server; the same person again is one account', async () => {
  const s = await setup();
  try {
    assert.throws(() => s.cal.start(), /not configured/);
    s.cal.setClient({ clientId: s.g.clientId, clientSecret: s.g.clientSecret });
    const url = new URL(s.cal.start());
    assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
    assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.match(url.searchParams.get('scope'), /calendar\.events/);
    assert.deepEqual(await s.cal.callback(new URLSearchParams({ state: 'forged', code: 'x' })), { ok: false, code: 'expired', back: '' });
    assert.deepEqual(await s.cal.callback(new URLSearchParams({ state: url.searchParams.get('state'), error: 'access_denied' })), { ok: false, code: 'cancelled', back: '' });
    assert.equal((await s.signIn()).code, 'connected');
    assert.equal((await s.signIn()).code, 'connected');
    const st = s.cal.status();
    assert.deepEqual(st.accounts.map((a) => [a.name, a.email]), [['Alex', 'alex.mock@gmail.com'], ['Sam', 'sam.mock@gmail.com']]);
    assert.notEqual(st.accounts[0].color, st.accounts[1].color, 'each person gets their own color');
    const text = JSON.stringify(st);
    assert.ok(!/1\/\/|ya29\.|refresh/.test(text), 'no token in status');
    // shown by default: their own and the shared Family calendar (both writable); Holidays (read-only) is not
    assert.deepEqual(st.accounts[0].calendars.filter((c) => c.on).map((c) => c.summary), ['alex.mock@gmail.com', 'Family']);
    assert.deepEqual(st.writable.map((c) => c.name), ['Alex', 'Family', 'Sam'], 'Family once, though both can write to it');
    // Jordan, then Alex again: Alex stays one account
    await s.signIn(); assert.equal((await s.signIn()).code, 'connected');
    assert.deepEqual(s.cal.status().accounts.map((a) => a.name), ['Alex', 'Sam', 'Jordan']);
    // a restart reads the same accounts back
    assert.equal(s.make().status().accounts.length, 3);
  } finally { await s.close(); }
});

test('events: every shown calendar in one list, an invite on two people\'s calendars once with both names, a shared calendar read once', async () => {
  const s = await setup();
  try {
    s.cal.setClient({ clientId: s.g.clientId, clientSecret: s.g.clientSecret });
    await s.signIn(); await s.signIn();
    const [from, to] = monthRange();
    assert.equal((await s.cal.events('2026-13-01', to)).status, 400);
    assert.equal((await s.cal.events(from, '2099-01-01')).status, 400, 'at most two months');
    const r = await s.cal.events(from, to);
    assert.equal(r.status, 200);
    const titles = r.j.events.map((e) => e.title);
    for (const t of ['Dentist', 'Soccer practice', 'Pizza night', 'Grandma visits', 'Book club']) assert.ok(titles.includes(t), t);
    assert.ok(!titles.includes('Holiday'), 'Holidays is hidden until switched on');
    const pt = r.j.events.filter((e) => e.title === 'Parent-teacher conference');
    assert.equal(pt.length, 1); assert.deepEqual(pt[0].who.sort(), ['Alex', 'Sam']);
    assert.equal(r.j.events.filter((e) => e.title === 'Pizza night').length, 1);
    const famReads = s.g.seen.filter((x) => x.path.includes(encodeURIComponent(s.g.FAMILY))).length;
    assert.equal(famReads, 1, 'the Family calendar is asked for once');
    // within 90 s the same range is not asked of Google again
    const before = s.g.seen.length; await s.cal.events(from, to);
    assert.equal(s.g.seen.filter((x, i) => i >= before && x.path.endsWith('/events')).length, 0);
    // switching Holidays on (Alex) brings it in
    const alex = s.cal.status().accounts[0];
    s.cal.updateAccount(alex.id, { calendars: { 'en.usa#holiday@group.v.calendar.google.com': { on: true } } });
    assert.ok((await s.cal.events(from, to)).j.events.some((e) => e.title === 'Holiday'));
  } finally { await s.close(); }
});

test('add, change and delete an event; only a calendar of a connected account, shown and writable, is accepted', async () => {
  const s = await setup();
  try {
    s.cal.setClient({ clientId: s.g.clientId, clientSecret: s.g.clientSecret });
    await s.signIn(); await s.signIn();
    const st = s.cal.status();
    const fam = st.writable.find((c) => c.name === 'Family').key;
    const holiday = st.accounts[0].calendars.find((c) => c.summary.startsWith('Holidays')).key;
    const d = monthRange()[0].slice(0, 8) + '15';
    assert.equal((await s.cal.createEvent({ cal: 'ffffffff/someone@else.com', title: 'x', date: d, start: '10:00', end: '11:00' })).status, 400);
    assert.equal((await s.cal.createEvent({ cal: holiday, title: 'x', date: d, start: '10:00', end: '11:00' })).status, 400, 'read-only');
    assert.equal((await s.cal.createEvent({ cal: fam, title: '', date: d, start: '10:00', end: '11:00' })).j.error, 'Give the event a name');
    assert.equal((await s.cal.createEvent({ cal: fam, title: 'x', date: d, start: '11:00', end: '10:00' })).j.error, 'The event has to end after it starts');
    const c = await s.cal.createEvent({ cal: fam, title: 'Ice skating', date: d, start: '14:00', end: '16:00', location: 'Rink' });
    assert.equal(c.status, 200);
    const sent = JSON.parse(s.g.seen.filter((x) => x.method === 'POST' && x.path.endsWith('/events')).at(-1).body);
    assert.deepEqual(sent.start, { dateTime: `${d}T14:00:00`, timeZone: s.cal.status() && sent.start.timeZone });
    assert.ok(sent.start.timeZone, 'sent in the house\'s time zone');
    const [from, to] = monthRange();
    assert.ok((await s.cal.events(from, to)).j.events.some((e) => e.title === 'Ice skating'), 'seen at once (cache dropped)');
    const id = c.j.event.id;
    const u = await s.cal.updateEvent({ cal: fam, id, title: 'Ice skating', allDay: true, date: d, endDate: d });
    assert.equal(u.status, 200);
    const patched = JSON.parse(s.g.seen.filter((x) => x.method === 'PATCH').at(-1).body);
    const next = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8) + 1)).toISOString().slice(0, 10);
    assert.deepEqual([patched.start, patched.end], [{ date: d }, { date: next }], 'all-day ends the day after');
    assert.equal((await s.cal.deleteEvent({ cal: fam, id: '../../x' })).status, 400);
    assert.equal((await s.cal.deleteEvent({ cal: fam, id })).status, 200);
    assert.ok(!(await s.cal.events(from, to)).j.events.some((e) => e.title === 'Ice skating'));
  } finally { await s.close(); }
});

test('an account whose sign-in Google no longer takes is marked to sign in again, and the others keep working', async () => {
  const s = await setup();
  try {
    s.cal.setClient({ clientId: s.g.clientId, clientSecret: s.g.clientSecret });
    await s.signIn(); await s.signIn();
    const cal2 = s.make(); // a restart: no access tokens in memory, so the next read refreshes
    s.g.behave.refreshFails = true;
    const [from, to] = monthRange();
    const r = await cal2.events(from, to);
    assert.equal(r.status, 200);
    assert.deepEqual(r.j.failed.sort(), ['Alex', 'Sam']);
    assert.ok(cal2.status().accounts.every((a) => a.broken));
    s.g.behave.refreshFails = false;
    // removing an account takes it away and asks Google to forget the grant
    const id = cal2.status().accounts[0].id;
    assert.equal((await cal2.removeAccount(id)).status, 200);
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(s.g.seen.some((x) => x.path === '/revoke'));
    assert.equal(cal2.status().accounts.length, 1);
  } finally { await s.close(); }
});

test('routes: the calendar API is behind the PIN off the LAN; Google\'s redirect back is not, but takes only a state this server made', async () => {
  const g = await startMockGoogle();
  const ha = await startMockHa({ simulate: false });
  const app = createApp({ haUrl: ha.url, haToken: ha.token, mock: true, hosts: ['smarthome.example'], pin: '1234', secret: 's'.repeat(32), log: quiet, dataDir: tmp(), calendarRedirect: REDIRECT, calendarOptions: { authUrl: g.authUrl, tokenUrl: g.tokenUrl, revokeUrl: g.revokeUrl, apiUrl: g.apiUrl } });
  const port = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const J = { 'Content-Type': 'application/json' };
  try {
    assert.equal((await req(base, '/api/calendar', { headers: { Host: 'smarthome.example' } })).status, 401);
    assert.equal((await req(base, '/api/calendar/connect', { method: 'POST', headers: { ...J, Host: 'smarthome.example' }, body: '{}' })).status, 401);
    const cb = await req(base, '/api/calendar/callback?state=forged&code=x', { headers: { Host: 'smarthome.example' } });
    assert.equal(cb.status, 302); assert.equal(cb.headers.location, '/settings?calendar=expired#calendar');
    assert.equal((await fetch(`${base}/api/calendar/client`, { method: 'PUT', headers: { ...J, Origin: 'https://evil.example' }, body: '{}' })).status, 403);
    assert.equal((await fetch(`${base}/api/calendar/client`, { method: 'PUT', headers: J, body: JSON.stringify({ clientId: g.clientId, clientSecret: g.clientSecret }) })).status, 200);
    // from a LAN address, the browser comes back to that address after Google
    const { url } = (await req(base, '/api/calendar/connect', { method: 'POST', headers: { ...J, Host: `192.168.1.62:${port}` }, body: '{}' })).json();
    const back = (await fetch(url, { redirect: 'manual' })).headers.get('location');
    const bu = new URL(back); assert.equal(`${bu.origin}${bu.pathname}`, REDIRECT);
    const done = await fetch(`${base}${bu.pathname}${bu.search}`, { redirect: 'manual' });
    assert.equal(done.headers.get('location'), `http://192.168.1.62:${port}/settings?calendar=connected#calendar`);
    const st = await (await fetch(`${base}/api/calendar`)).json();
    assert.equal(st.accounts.length, 1);
    const [from, to] = monthRange();
    const ev = await (await fetch(`${base}/api/calendar/events?from=${from}&to=${to}`)).json();
    assert.ok(ev.events.some((e) => e.title === 'Dentist'));
    assert.equal((await fetch(`${base}/api/calendar/events`, { method: 'POST', headers: J, body: JSON.stringify({ cal: st.target, title: 'Lunch', date: from, start: '12:00', end: '13:00' }) })).status, 200);
  } finally { await app.close(); await ha.close(); await g.close(); }
});
