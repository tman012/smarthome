'use strict';
// v2.9.247: the family Calendar (More > Calendar), from Google Calendar. Several Google accounts can be connected; each person's shown
// calendars are merged into one calendar on the tablet, and new events can be put on any calendar the account can write to.
//
// Sign-in is Google's OAuth for a web app (Authorization Code with PKCE and the client secret), set up once in Settings > Calendar with a
// client ID and secret from the family's own Google Cloud project. Google sends the browser back to /api/calendar/callback on the public
// host (the same way Spotify's sign-in works). Scopes: the user's events (calendar.events) and the list of their calendars
// (calendar.calendarlist.readonly), plus their email and name to label the account.
//
// Secrets stay here: the client secret and every refresh token live in data/google-calendar.json (0600), access tokens only in memory.
// status() never returns a token or the secret, and nothing here logs a token, code, state or verifier.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'];
// person colors, given out in order as accounts are added; a calendar can take any of them
const PALETTE = ['#5B9BF0', '#F07A8C', '#5CC98F', '#F2B547', '#A584F0', '#4CC4D4', '#F08A4B', '#9AA7B8'];
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 8;
const SKEW_MS = 60 * 1000;
const EVENTS_MS = 90 * 1000; // a range is asked of Google again after this (and at once after any change made here)
const LIST_MS = 6 * 3600 * 1000; // an account's calendar list is refreshed this often when events are read
const MAX_DAYS = 62;
const MAX_ACCOUNTS = 8;
const CLIENT_ID = /^[0-9A-Za-z._-]{8,120}\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^[A-Za-z0-9_-]{10,100}$/;
const ACCT = /^[a-f0-9]{8}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n) : '');
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const validDay = (d) => { const m = DAY.exec(String(d || '')); if (!m) return false; const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return t.getUTCDate() === +m[3] && t.getUTCMonth() === +m[2] - 1; };
const addDays = (d, n) => { const m = DAY.exec(d); const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => { const p = (d) => { const m = DAY.exec(d); return Date.UTC(+m[1], +m[2] - 1, +m[3]); }; return Math.round((p(b) - p(a)) / 86400000); };

function createCalendar({
  dataDir, redirectUri = '', log = console, fetchImpl = (...a) => fetch(...a), now = () => Date.now(),
  tz = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  authUrl = 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl = 'https://oauth2.googleapis.com/token',
  revokeUrl = 'https://oauth2.googleapis.com/revoke', apiUrl = 'https://www.googleapis.com/calendar/v3',
} = {}) {
  const file = path.join(dataDir, 'google-calendar.json');
  let cfg = load();
  const pending = new Map(); // state -> { verifier, at, back }
  const access = new Map(); // account id -> { token, exp }
  const cache = new Map(); // `${acct}|${calId}|${from}|${to}` -> { at, items }

  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        clientId: str(j.clientId, 200), clientSecret: str(j.clientSecret, 200),
        accounts: Array.isArray(j.accounts) ? j.accounts.filter((a) => a && ACCT.test(a.id) && typeof a.refresh === 'string') : [],
        target: str(j.target, 1200),
      };
    } catch { return { clientId: '', clientSecret: '', accounts: [], target: '' }; }
  }
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  const configured = () => !!(cfg.clientId && cfg.clientSecret && redirectUri);
  const acctById = (id) => cfg.accounts.find((a) => a.id === id) || null;
  // the calendar a key names, only if it is one of an account's own (never an id sent by a browser that is not on its list)
  function calByKey(key) {
    const s = String(key || ''); const i = s.indexOf('/');
    if (i < 0) return null;
    const a = acctById(s.slice(0, i)); if (!a) return null;
    const c = (a.cals || []).find((x) => x.id === s.slice(i + 1));
    return c ? { a, c } : null;
  }
  const calColor = (a, c) => { const o = (a.show || {})[c.id] || {}; return COLOR.test(o.color || '') ? o.color : c.primary ? a.color : (COLOR.test(c.bg || '') ? c.bg : a.color); };
  const isShown = (a, c) => { const o = (a.show || {})[c.id]; return o && typeof o.on === 'boolean' ? o.on : !!(c.primary || c.writable); }; // read-only ones (holidays, subscriptions) start hidden
  // a calendar shared with two connected accounts is read once, through the first account that shows it
  function shownCals() {
    const seen = new Set(); const out = [];
    for (const a of cfg.accounts) {
      if (a.broken) continue;
      for (const c of a.cals || []) {
        if (!isShown(a, c) || seen.has(c.id)) continue;
        seen.add(c.id); out.push({ a, c });
      }
    }
    return out;
  }
  function writable() {
    const out = []; const seen = new Set();
    for (const a of cfg.accounts) {
      if (a.broken) continue;
      // only a shown calendar takes new events, so an event never lands somewhere the tablet hides
      for (const c of a.cals || []) if (c.writable && isShown(a, c) && !seen.has(c.id)) { seen.add(c.id); out.push({ a, c }); }
    }
    return out;
  }
  const calView = (a, c) => ({ key: `${a.id}/${c.id}`, name: c.primary ? a.name : c.summary, summary: c.summary, color: calColor(a, c), writable: !!c.writable, primary: !!c.primary, person: a.name });
  function defaultTarget() {
    const w = writable();
    const t = w.find(({ a, c }) => `${a.id}/${c.id}` === cfg.target);
    return t ? `${t.a.id}/${t.c.id}` : (w[0] ? `${w[0].a.id}/${w[0].c.id}` : '');
  }

  // What Settings and the Calendar page see. No secret, no token.
  function status() {
    return {
      ok: true, configured: configured(), clientId: cfg.clientId, hasSecret: !!cfg.clientSecret, redirectUri,
      accounts: cfg.accounts.map((a) => ({
        id: a.id, email: a.email, name: a.name, color: a.color, broken: !!a.broken,
        calendars: (a.cals || []).map((c) => ({ ...calView(a, c), on: isShown(a, c) })),
      })),
      target: defaultTarget(),
      writable: writable().map(({ a, c }) => calView(a, c)),
    };
  }

  function setClient(body) {
    const id = str(body && body.clientId, 200); const secret = str(body && body.clientSecret, 200);
    if (!CLIENT_ID.test(id)) return { status: 400, j: { ok: false, error: 'That client ID does not look right (it ends in .apps.googleusercontent.com)' } };
    if (secret && !CLIENT_SECRET.test(secret)) return { status: 400, j: { ok: false, error: 'That client secret does not look right' } };
    if (!secret && (!cfg.clientSecret || id !== cfg.clientId)) return { status: 400, j: { ok: false, error: 'Enter the client secret' } };
    const changed = id !== cfg.clientId;
    cfg.clientId = id; if (secret) cfg.clientSecret = secret;
    // accounts signed in with another client's tokens cannot refresh with this one
    if (changed) for (const a of cfg.accounts) { a.broken = true; access.delete(a.id); }
    save();
    return { status: 200, j: status() };
  }

  // back: the origin Settings was opened on (checked by the caller), so the browser returns there after Google
  function start({ back = '' } = {}) {
    if (!configured()) throw Object.assign(new Error('not configured'), { status: 404 });
    if (cfg.accounts.length >= MAX_ACCOUNTS) throw Object.assign(new Error('too many'), { status: 409 });
    const t = now();
    for (const [k, v] of pending) if (t - v.at > STATE_TTL_MS) pending.delete(k);
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
    const state = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(48));
    pending.set(state, { verifier, at: t, back });
    const q = new URLSearchParams({
      client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', state,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
    });
    return `${authUrl}?${q}`;
  }

  async function postForm(url, form) {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(15000) });
    let j = null; try { j = await r.json(); } catch { /* not json */ }
    return { status: r.status, ok: r.ok, j: j || {} };
  }

  // Google's redirect back. Returns { ok, code } where code says what the Settings page shows; never echoes the query.
  async function callback(params) {
    const state = String(params.get('state') || '');
    const p = pending.get(state);
    if (p) pending.delete(state);
    const back = p ? p.back : '';
    const r = await finish(params, p);
    return { ...r, back };
  }
  async function finish(params, p) {
    if (params.get('error')) return { ok: false, code: params.get('error') === 'access_denied' ? 'cancelled' : 'error' };
    if (!p || now() - p.at > STATE_TTL_MS || !configured()) return { ok: false, code: 'expired' };
    const code = String(params.get('code') || '');
    if (!code || code.length > 2048) return { ok: false, code: 'error' };
    const granted = String(params.get('scope') || '').split(/\s+/);
    const tok = await postForm(tokenUrl, { code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: p.verifier });
    if (!tok.ok || !tok.j.access_token) { log.warn && log.warn(`[calendar] sign-in token exchange failed (${tok.status} ${str(tok.j.error, 40)})`); return { ok: false, code: 'error' }; }
    const scope = String(tok.j.scope || granted.join(' '));
    if (!scope.includes('calendar.events') || !scope.includes('calendar.calendarlist')) return { ok: false, code: 'scopes' };
    // the ID token came straight from Google's token endpoint over TLS, so its claims are read without checking the signature
    let claims = {};
    try { claims = JSON.parse(Buffer.from(String(tok.j.id_token || '').split('.')[1] || '', 'base64url').toString('utf8')) || {}; } catch { claims = {}; }
    const sub = str(claims.sub, 64); const email = str(claims.email, 200);
    if (!sub) return { ok: false, code: 'error' };
    let a = cfg.accounts.find((x) => x.sub === sub);
    const refresh = str(tok.j.refresh_token, 1000) || (a && a.refresh) || '';
    if (!refresh) return { ok: false, code: 'norefresh' };
    if (!a) {
      const used = new Set(cfg.accounts.map((x) => x.color));
      a = { id: crypto.randomBytes(4).toString('hex'), sub, email, name: str(claims.given_name, 40) || str(claims.name, 40) || email.split('@')[0], color: PALETTE.find((c) => !used.has(c)) || PALETTE[cfg.accounts.length % PALETTE.length], show: {}, cals: [] };
      cfg.accounts.push(a);
    }
    a.email = email || a.email; a.refresh = refresh; a.broken = false;
    access.set(a.id, { token: tok.j.access_token, exp: now() + (Number(tok.j.expires_in) || 3600) * 1000 });
    await loadCalendars(a).catch(() => {});
    save();
    log.log && log.log(`[calendar] account connected (${cfg.accounts.length} in all)`);
    return { ok: true, code: 'connected' };
  }

  async function tokenFor(a) {
    const t = access.get(a.id);
    if (t && t.exp - SKEW_MS > now()) return t.token;
    const r = await postForm(tokenUrl, { client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: a.refresh, grant_type: 'refresh_token' });
    if (!r.ok || !r.j.access_token) {
      if (r.j.error === 'invalid_grant' || r.j.error === 'unauthorized_client' || r.j.error === 'invalid_client') {
        a.broken = true; save();
        log.warn && log.warn(`[calendar] an account needs to sign in again (${r.j.error})`);
      }
      throw Object.assign(new Error('token'), { status: 502 });
    }
    access.set(a.id, { token: r.j.access_token, exp: now() + (Number(r.j.expires_in) || 3600) * 1000 });
    return r.j.access_token;
  }

  async function api(a, method, p, body) {
    const token = await tokenFor(a);
    const r = await fetchImpl(apiUrl + p, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
    });
    if (r.status === 401) access.delete(a.id);
    let j = null; if (r.status !== 204) { try { j = await r.json(); } catch { /* none */ } }
    return { status: r.status, ok: r.ok, j: j || {} };
  }

  async function loadCalendars(a) {
    const r = await api(a, 'GET', '/users/me/calendarList?maxResults=100&minAccessRole=reader');
    if (!r.ok) throw Object.assign(new Error('list'), { status: 502 });
    a.cals = (Array.isArray(r.j.items) ? r.j.items : []).filter((c) => c && typeof c.id === 'string' && c.id.length < 300 && !c.deleted).map((c) => ({
      id: c.id, summary: str(c.summaryOverride || c.summary, 80) || 'Calendar', bg: COLOR.test(c.backgroundColor || '') ? c.backgroundColor : '',
      primary: !!c.primary, writable: c.accessRole === 'owner' || c.accessRole === 'writer',
    })).sort((x, y) => (y.primary - x.primary) || x.summary.localeCompare(y.summary));
    a.listAt = now();
  }
  async function refreshCalendars() {
    for (const a of cfg.accounts) if (!a.broken) await loadCalendars(a).catch(() => {});
    save();
    return status();
  }

  function updateAccount(id, body) {
    const a = acctById(id); if (!a) return { status: 404, j: { ok: false } };
    if (body.name !== undefined) { const n = str(body.name, 40); if (n) a.name = n; }
    if (body.color !== undefined) { if (!COLOR.test(String(body.color))) return { status: 400, j: { ok: false } }; a.color = String(body.color); }
    if (body.calendars && typeof body.calendars === 'object') {
      a.show = a.show || {};
      for (const [cid, v] of Object.entries(body.calendars)) {
        if (!(a.cals || []).some((c) => c.id === cid) || !v || typeof v !== 'object') continue;
        const o = { ...(a.show[cid] || {}) };
        if (typeof v.on === 'boolean') o.on = v.on;
        if (v.color === null) delete o.color; else if (v.color !== undefined) { if (!COLOR.test(String(v.color))) continue; o.color = String(v.color); }
        a.show[cid] = o;
      }
    }
    save();
    return { status: 200, j: status() };
  }
  async function removeAccount(id) {
    const a = acctById(id); if (!a) return { status: 404, j: { ok: false } };
    cfg.accounts = cfg.accounts.filter((x) => x !== a);
    access.delete(a.id);
    for (const k of cache.keys()) if (k.startsWith(`${a.id}|`)) cache.delete(k);
    save();
    // let Google forget the grant too; the account is gone here either way
    postForm(revokeUrl, { token: a.refresh }).catch(() => {});
    return { status: 200, j: status() };
  }
  function setTarget(key) {
    const t = calByKey(key);
    if (!t || !writable().some((w) => w.a === t.a && w.c === t.c)) return { status: 400, j: { ok: false } };
    cfg.target = `${t.a.id}/${t.c.id}`; save();
    return { status: 200, j: status() };
  }

  function shape(a, c, e) {
    const allDay = !!(e.start && e.start.date);
    return {
      id: e.id, cal: `${a.id}/${c.id}`, title: str(e.summary, 200) || '(No title)',
      allDay, start: allDay ? e.start.date : e.start.dateTime, end: allDay ? e.end.date : e.end.dateTime,
      location: str(e.location, 300), notes: str(e.description, 2000), repeats: !!e.recurringEventId, uid: e.iCalUID || e.id,
      color: calColor(a, c), who: [c.primary ? a.name : c.summary],
    };
  }

  // Events from every shown calendar from `from` through `to` (dates, the tablet's own days), merged and in order. An event on two
  // shown calendars (an invite on each person's own calendar) is one event, with both names.
  async function events(from, to) {
    if (!validDay(from) || !validDay(to) || dayDiff(from, to) < 0 || dayDiff(from, to) > MAX_DAYS) return { status: 400, j: { ok: false } };
    const timeMin = new Date(`${from}T00:00:00`).toISOString(); const timeMax = new Date(`${addDays(to, 1)}T00:00:00`).toISOString();
    const t = now(); const failed = new Set();
    const lists = await Promise.all(shownCals().map(async ({ a, c }) => {
      const k = `${a.id}|${c.id}|${from}|${to}`;
      const hit = cache.get(k);
      if (hit && t - hit.at < EVENTS_MS) return hit.items.map((e) => shape(a, c, e));
      try {
        if (!a.listAt || t - a.listAt > LIST_MS) loadCalendars(a).then(save).catch(() => {});
        const q = new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '250', timeZone: tz });
        const r = await api(a, 'GET', `/calendars/${encodeURIComponent(c.id)}/events?${q}`);
        if (!r.ok) throw new Error(String(r.status));
        const items = (Array.isArray(r.j.items) ? r.j.items : []).filter((e) => e && e.status !== 'cancelled' && e.start && e.end && typeof e.id === 'string');
        cache.set(k, { at: t, items });
        if (cache.size > 400) cache.delete(cache.keys().next().value);
        return items.map((e) => shape(a, c, e));
      } catch {
        failed.add(a.name);
        return hit ? hit.items.map((e) => shape(a, c, e)) : [];
      }
    }));
    const byUid = new Map(); const out = [];
    for (const e of lists.flat()) {
      const k = `${e.uid}|${e.start}`;
      const prev = byUid.get(k);
      if (prev) { for (const w of e.who) if (!prev.who.includes(w)) prev.who.push(w); continue; }
      byUid.set(k, e); out.push(e);
    }
    out.sort((x, y) => (y.allDay - x.allDay) || String(x.start).localeCompare(String(y.start)) || x.title.localeCompare(y.title));
    for (const e of out) delete e.uid;
    return { status: 200, j: { ok: true, tz, events: out, calendars: shownCals().map(({ a, c }) => calView(a, c)), failed: [...failed] } };
  }

  // { title, allDay, date, endDate, start, end, location, notes } from the tablet into Google's event body
  function eventBody(b) {
    const title = str(b.title, 200); if (!title) return { err: 'Give the event a name' };
    const date = String(b.date || ''); const endDate = String(b.endDate || b.date || '');
    if (!validDay(date) || !validDay(endDate) || dayDiff(date, endDate) < 0 || dayDiff(date, endDate) > 366) return { err: 'Check the dates' };
    const out = { summary: title, location: str(b.location, 300), description: str(b.notes, 2000) };
    if (b.allDay) { out.start = { date }; out.end = { date: addDays(endDate, 1) }; return { body: out }; }
    const s = String(b.start || ''); const e = String(b.end || '');
    if (!TIME.test(s) || !TIME.test(e)) return { err: 'Check the times' };
    if (`${endDate}T${e}` <= `${date}T${s}`) return { err: 'The event has to end after it starts' };
    out.start = { dateTime: `${date}T${s}:00`, timeZone: tz }; out.end = { dateTime: `${endDate}T${e}:00`, timeZone: tz };
    return { body: out };
  }
  const forget = (a, c) => { for (const k of cache.keys()) if (k.startsWith(`${a.id}|${c.id}|`)) cache.delete(k); };

  async function createEvent(b) {
    const t = calByKey(b && b.cal);
    if (!t || !t.c.writable || !isShown(t.a, t.c) || t.a.broken) return { status: 400, j: { ok: false, error: 'Pick a calendar' } };
    const eb = eventBody(b || {}); if (eb.err) return { status: 400, j: { ok: false, error: eb.err } };
    const r = await api(t.a, 'POST', `/calendars/${encodeURIComponent(t.c.id)}/events`, eb.body);
    if (!r.ok) return { status: 502, j: { ok: false, error: "Google didn't save the event" } };
    forget(t.a, t.c);
    log.log && log.log('[calendar] event added');
    return { status: 200, j: { ok: true, event: shape(t.a, t.c, r.j) } };
  }
  async function updateEvent(b) {
    const t = calByKey(b && b.cal);
    if (!t || !t.c.writable || t.a.broken || !EVENT_ID.test(String(b.id || ''))) return { status: 400, j: { ok: false } };
    const eb = eventBody(b); if (eb.err) return { status: 400, j: { ok: false, error: eb.err } };
    const r = await api(t.a, 'PATCH', `/calendars/${encodeURIComponent(t.c.id)}/events/${encodeURIComponent(b.id)}`, eb.body);
    if (!r.ok) return { status: r.status === 404 ? 404 : 502, j: { ok: false, error: "Google didn't save the change" } };
    forget(t.a, t.c);
    return { status: 200, j: { ok: true, event: shape(t.a, t.c, r.j) } };
  }
  async function deleteEvent(b) {
    const t = calByKey(b && b.cal);
    if (!t || !t.c.writable || t.a.broken || !EVENT_ID.test(String(b.id || ''))) return { status: 400, j: { ok: false } };
    const r = await api(t.a, 'DELETE', `/calendars/${encodeURIComponent(t.c.id)}/events/${encodeURIComponent(b.id)}`);
    if (!r.ok && r.status !== 410 && r.status !== 404) return { status: 502, j: { ok: false, error: "Google didn't delete the event" } };
    forget(t.a, t.c);
    return { status: 200, j: { ok: true } };
  }

  return { status, configured, setClient, start, callback, refreshCalendars, updateAccount, removeAccount, setTarget, events, createEvent, updateEvent, deleteEvent, PALETTE };
}

module.exports = { createCalendar, PALETTE, SCOPES };
