'use strict';
// v2.9.247: a stand-in for Google sign-in and the Calendar API, for tests and HA_MOCK=1 with HA_MOCK_GOOGLE=1. It checks what Google
// checks (client id and secret, redirect_uri, single-use codes, the PKCE verifier, bearer tokens) and records every request. Each sign-in
// at /auth answers as the next family member (Alex, then Sam, then Jordan), so adding accounts works end to end. Alex and Sam share a
// "Family" calendar; each has their own. Nothing here reaches the network.
const http = require('http');
const crypto = require('crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const PEOPLE = [
  { sub: '1001', email: 'alex.mock@gmail.com', given_name: 'Alex', name: 'Alex Mock' },
  { sub: '1002', email: 'sam.mock@gmail.com', given_name: 'Sam', name: 'Sam Mock' },
  { sub: '1003', email: 'jordan.mock@gmail.com', given_name: 'Jordan', name: 'Jordan Mock' },
];
const FAMILY = 'family0123456789@group.calendar.google.com';

async function startMockGoogle({ clientId = 'mock-client.apps.googleusercontent.com', clientSecret = 'GOCSPX-mocksecret123', now = () => new Date(), port = 0 } = {}) {
  const seen = [];
  const codes = new Map(); // code -> { person, challenge, redirect }
  const refresh = new Map(); // refresh token -> person sub
  const access = new Map(); // access token -> sub
  const behave = { refreshFails: false, eventsFail: false };
  let next = 0;
  // calendars: id -> { summary, bg, owners: Set(sub), writers: Set(sub), events: Map(id -> event) }
  const cals = new Map();
  const mk = (id, summary, bg, readers, writers) => cals.set(id, { id, summary, bg, readers: new Set(readers), writers: new Set(writers), events: new Map() });
  mk(PEOPLE[0].email, PEOPLE[0].email, '#7986cb', ['1001'], ['1001']);
  mk(PEOPLE[1].email, PEOPLE[1].email, '#e67c73', ['1002'], ['1002']);
  mk(PEOPLE[2].email, PEOPLE[2].email, '#33b679', ['1003'], ['1003']);
  mk(FAMILY, 'Family', '#f6bf26', ['1001', '1002'], ['1001', '1002']);
  mk('en.usa#holiday@group.v.calendar.google.com', 'Holidays in United States', '#0b8043', ['1001', '1002', '1003'], []);

  // seed this month: a few events per calendar (local wall time)
  const pad = (n) => String(n).padStart(2, '0');
  const t0 = now(); const y = t0.getFullYear(); const m = t0.getMonth();
  const day = (d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const local = (d, h, mi = 0) => new Date(y, m, d, h, mi).toISOString();
  let n = 0;
  const add = (cal, e) => { const id = `seed${++n}`; cals.get(cal).events.set(id, { id, iCalUID: `${id}@google.com`, status: 'confirmed', ...e }); return id; };
  const today = t0.getDate();
  add(PEOPLE[0].email, { summary: 'Dentist', location: 'Bright Smiles, 12 Main St', start: { dateTime: local(today, 9, 30) }, end: { dateTime: local(today, 10, 30) } });
  add(PEOPLE[0].email, { summary: 'Team offsite', start: { date: day(Math.min(today + 2, 26)) }, end: { date: day(Math.min(today + 4, 28)) } });
  add(PEOPLE[1].email, { summary: 'Soccer practice', start: { dateTime: local(today, 17) }, end: { dateTime: local(today, 18, 30) }, recurringEventId: 'rec1' });
  add(PEOPLE[1].email, { summary: 'Book club', description: 'Bring the cookies', start: { dateTime: local(Math.max(today - 3, 1), 19) }, end: { dateTime: local(Math.max(today - 3, 1), 21) } });
  add(FAMILY, { summary: 'Pizza night', start: { dateTime: local(today, 18, 30) }, end: { dateTime: local(today, 20) } });
  add(FAMILY, { summary: 'Grandma visits', start: { date: day(Math.min(today + 5, 25)) }, end: { date: day(Math.min(today + 6, 26)) } });
  add('en.usa#holiday@group.v.calendar.google.com', { summary: 'Holiday', start: { date: day(25) }, end: { date: day(26) } });
  // an invite on both Alex's and Sam's own calendars (one event, two people)
  const inv = { summary: 'Parent-teacher conference', iCalUID: 'shared-1@google.com', start: { dateTime: local(Math.min(today + 1, 27), 15) }, end: { dateTime: local(Math.min(today + 1, 27), 15, 45) } };
  add(PEOPLE[0].email, inv); add(PEOPLE[1].email, inv);

  const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  const idToken = (p) => `${b64url(Buffer.from('{"alg":"none"}'))}.${b64url(Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: clientId, ...p })))}.sig`;
  const issue = (sub) => { const a = `ya29.${crypto.randomBytes(12).toString('hex')}`; access.set(a, sub); return a; };

  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      seen.push({ method: req.method, path: u.pathname, query: u.search, headers: req.headers, body });
      // sign-in: answer at once as the next person, back to redirect_uri with a code
      if (u.pathname === '/auth') {
        const q = u.searchParams;
        if (q.get('client_id') !== clientId) { send(res, 400, { error: 'invalid_client' }); return; }
        const person = PEOPLE[next++ % PEOPLE.length];
        const code = `4/${crypto.randomBytes(10).toString('hex')}`;
        codes.set(code, { person, challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
        res.writeHead(302, { Location: `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state'), scope: q.get('scope') })}` }); res.end(); return;
      }
      if (u.pathname === '/token' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) { send(res, 401, { error: 'invalid_client' }); return; }
        if (f.get('grant_type') === 'authorization_code') {
          const c = codes.get(f.get('code')); codes.delete(f.get('code'));
          if (!c || c.redirect !== f.get('redirect_uri') || b64url(crypto.createHash('sha256').update(f.get('code_verifier') || '').digest()) !== c.challenge) { send(res, 400, { error: 'invalid_grant' }); return; }
          const r = `1//${crypto.randomBytes(12).toString('hex')}`; refresh.set(r, c.person.sub);
          send(res, 200, { access_token: issue(c.person.sub), expires_in: 3599, refresh_token: r, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly', token_type: 'Bearer', id_token: idToken(c.person) });
          return;
        }
        if (f.get('grant_type') === 'refresh_token') {
          const sub = refresh.get(f.get('refresh_token'));
          if (!sub || behave.refreshFails) { send(res, 400, { error: 'invalid_grant' }); return; }
          send(res, 200, { access_token: issue(sub), expires_in: 3599, token_type: 'Bearer' }); return;
        }
        send(res, 400, { error: 'unsupported_grant_type' }); return;
      }
      if (u.pathname === '/revoke') { refresh.delete(new URLSearchParams(body).get('token')); send(res, 200, {}); return; }
      const sub = access.get(String(req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!sub) { send(res, 401, { error: { code: 401 } }); return; }
      if (u.pathname === '/calendar/v3/users/me/calendarList') {
        send(res, 200, { items: [...cals.values()].filter((c) => c.readers.has(sub)).map((c) => ({ id: c.id, summary: c.summary, backgroundColor: c.bg, primary: c.id === PEOPLE.find((p) => p.sub === sub).email, accessRole: c.writers.has(sub) ? (c.id.includes('@gmail') ? 'owner' : 'writer') : 'reader' })) });
        return;
      }
      const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(u.pathname);
      if (m) {
        const c = cals.get(decodeURIComponent(m[1]));
        if (!c || !c.readers.has(sub)) { send(res, 404, { error: { code: 404 } }); return; }
        const id = m[2] ? decodeURIComponent(m[2]) : '';
        if (req.method === 'GET' && !id) {
          if (behave.eventsFail) { send(res, 500, {}); return; }
          const lo = new Date(u.searchParams.get('timeMin')); const hi = new Date(u.searchParams.get('timeMax'));
          const at = (x) => new Date(x.dateTime || `${x.date}T00:00:00`);
          const items = [...c.events.values()].filter((e) => at(e.end) > lo && at(e.start) < hi).sort((a, b) => at(a.start) - at(b.start));
          send(res, 200, { items }); return;
        }
        if (!c.writers.has(sub)) { send(res, 403, { error: { code: 403 } }); return; }
        let j = {}; try { j = JSON.parse(body || '{}'); } catch { send(res, 400, {}); return; }
        const norm = (x) => (x && x.dateTime ? { dateTime: new Date(x.dateTime.length === 19 ? x.dateTime : x.dateTime).toISOString(), timeZone: x.timeZone } : x);
        if (req.method === 'POST' && !id) {
          if (!j.summary || !j.start || !j.end) { send(res, 400, {}); return; }
          const eid = crypto.randomBytes(8).toString('hex');
          const e = { id: eid, iCalUID: `${eid}@google.com`, status: 'confirmed', summary: j.summary, location: j.location, description: j.description, start: norm(j.start), end: norm(j.end) };
          c.events.set(eid, e); send(res, 200, e); return;
        }
        const e = c.events.get(id); if (!e) { send(res, 404, {}); return; }
        if (req.method === 'PATCH') { Object.assign(e, { ...j, start: norm(j.start || e.start), end: norm(j.end || e.end) }); send(res, 200, e); return; }
        if (req.method === 'DELETE') { c.events.delete(id); send(res, 204); return; }
      }
      send(res, 404, { error: { code: 404 } });
    });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    clientId, clientSecret, seen, behave, cals, FAMILY, PEOPLE,
    authUrl: `${base}/auth`, tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke`, apiUrl: `${base}/calendar/v3`,
    close: () => new Promise((r) => srv.close(r)),
  };
}

module.exports = { startMockGoogle };
