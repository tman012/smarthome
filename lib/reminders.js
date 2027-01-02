'use strict';
// v2.9.324: Notify Me. A game or a Live TV program someone asked about, and the notification sent to their phone before it starts
// (Settings > Notifications says how long before). Kept in data/reminders.json with this server's push key and the phones signed up.
// A phone's reminders are its own. The wall tablet's go to every phone signed up ("all").
// Games are looked up in Game Day, when set and again every few minutes, so a moved kickoff moves its reminder.
const fs = require('fs');
const path = require('path');
const push = require('./webpush');

const MIN = 60e3;
const LATE = 10 * MIN; // how long after the start it is still worth sending, and how long a started one stays listed
const AHEAD = 200 * 864e5; // a season's schedule
const DEVICE = /^[a-z0-9]{12,40}$/;
const GAME = /^game:(nfl|cfb|mbb):(\d{1,12})$/;
const SHOW = /^tv:([a-f0-9]{10}):(\d{13})$/;
const text = (v, n) => String(v == null ? '' : v).replace(/[\p{C}<>]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const OFF_AIR = /POSTPONED|CANCEL/;

function createReminders({ dataDir, log = console, gameDay = '', leads = () => ({ games: 15, shows: 5 }), fetchImpl = fetch, pushFetch = fetchImpl, now = Date.now } = {}) {
  const file = path.join(dataDir, 'reminders.json');
  let data = null;
  let timer = 0;
  let busy = null;
  let looked = 0;

  function load() {
    if (data) return data;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      // an unreadable file is set aside, never written over: it holds the key every phone signed up with
      if (e.code !== 'ENOENT') { log.warn(`[reminders] unreadable (${e.code || 'parse error'}), starting again`); try { fs.renameSync(file, `${file}.bad`); } catch { /* read-only */ } }
    }
    data = { keys: (raw && raw.keys && raw.keys.pub && raw.keys.priv && raw.keys) || null, devices: (raw && raw.devices) || {}, items: (raw && Array.isArray(raw.items) && raw.items) || [] };
    if (!data.keys) { data.keys = push.createKeys(); save(); }
    return data;
  }
  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(data, null, 1)}\n`, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  const leadOf = (it) => { const l = leads(); return (it.kind === 'game' ? l.games : l.shows) * MIN; };
  // Asked for inside that time already: it comes at the start instead of at once.
  const dueAt = (it) => { const at = it.start - leadOf(it); return at <= it.made ? it.start : at; };
  const mine = (it, device) => it.to === 'all' || it.to === device;
  const list = (device) => load().items.filter((it) => mine(it, device)).sort((a, b) => a.start - b.start)
    .map(({ key, kind, title, sub, start, tbd, to }) => ({ key, kind, title, sub, start, tbd: !!tbd, all: to === 'all' }));
  const status = (device = '') => ({ ok: true, key: load().keys.pub, on: !!data.devices[device], phones: Object.keys(data.devices).length, leads: leads(), items: list(device || 'all') });

  // ---------- Game Day ----------
  async function ask(p) {
    const r = await fetchImpl(`${gameDay}${p}`, { signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`Game Day ${r.status}`);
    return r.json();
  }
  const gamesIn = (d) => ['nfl', 'cfb', 'mbb'].flatMap((l) => ((d && d[l] && d[l].games) || []));
  const keyOf = (g) => `game:${g.league}:${g.id}`;
  function fromGame(g) {
    const name = (t) => text((t && ((g.league === 'nfl' ? t.mascot : t.location) || t.name || t.full)) || '', 40);
    return { title: `${name(g.away)} ${g.neutral ? 'vs' : 'at'} ${name(g.home)}`, sub: text(((g.broadcasts || [])[0] || {}).name, 40), start: Date.parse(g.date), tbd: g.timeValid === false, state: g.state, off: OFF_AIR.test(g.statusName || '') };
  }
  // st and wk (season type and week, when the page knows them) find any game at once; without them, this week and the three after it
  async function findGame(key, st, wk) {
    if (/^\d$/.test(String(st)) && /^\d{1,2}$/.test(String(wk))) {
      const [, league, id] = GAME.exec(key);
      const g = await ask(`/api/gamefull/${league}/${id}?st=${st}&wk=${wk}`).catch(() => null);
      if (g && keyOf(g) === key) return fromGame(g);
    }
    for (const o of [0, 1, 2, 3]) {
      const g = gamesIn(await ask(`/api/week?offset=${o}`)).find((x) => keyOf(x) === key);
      if (g) return fromGame(g);
    }
    const t = ((await ask('/api/myteams')).teams || []).map((x) => x.game).find((x) => x && keyOf(x) === key);
    return t ? fromGame(t) : null;
  }
  async function lookAgain() {
    if (now() - looked < 5 * MIN || !data.items.some((it) => it.kind === 'game')) return;
    looked = now();
    let games;
    try { games = new Map(gamesIn(await ask('/api/week')).map((g) => [keyOf(g), g])); } catch (e) { log.warn(`[reminders] ${e.message}`); return; }
    let changed = false;
    for (const it of data.items) {
      const g = it.kind === 'game' && games.get(it.key);
      if (!g) continue;
      const f = fromGame(g);
      if (!Number.isFinite(f.start)) continue;
      if (Math.abs(f.start - it.start) >= MIN && !f.off) it.sent = []; // a new time is worth saying again
      if (f.off && !it.off) it.sent = [];
      for (const k of ['title', 'sub', 'start', 'tbd', 'off']) if (it[k] !== f[k]) { it[k] = f[k]; changed = true; }
    }
    if (changed) save();
  }

  // ---------- phones ----------
  function setDevice(device, sub) {
    if (!DEVICE.test(device || '')) return { status: 400, j: { ok: false } };
    load();
    if (!sub) { delete data.devices[device]; data.items = data.items.filter((it) => it.to !== device); save(); return { status: 200, j: status(device) }; }
    if (!push.pushEndpoint(sub.endpoint) || !push.pushKeys(sub.keys)) return { status: 400, j: { ok: false } };
    for (const [id, d] of Object.entries(data.devices)) if (d.endpoint === sub.endpoint && id !== device) delete data.devices[id];
    if (!data.devices[device] && Object.keys(data.devices).length >= 30) return { status: 409, j: { ok: false, error: 'Too many phones' } };
    data.devices[device] = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    save();
    return { status: 200, j: status(device) };
  }

  // ---------- reminders ----------
  async function add({ key, device = '', title, sub, start, st, wk }) {
    const bad = (error, code = 400) => ({ status: code, j: { ok: false, error } });
    if (device && !DEVICE.test(device)) return bad('Bad request');
    load();
    if (!device && !Object.keys(data.devices).length) return bad('Turn on Reminders on a phone first', 409);
    if (device && !data.devices[device]) return bad('This phone isn’t signed up', 409);
    let it;
    if (GAME.test(key || '')) {
      let g;
      try { g = await findGame(key, st, wk); } catch { return bad('Game Day isn’t answering', 502); }
      if (!g || !Number.isFinite(g.start)) return bad('Couldn’t find that game', 404);
      if (g.state !== 'pre' || g.off) return bad('That game isn’t coming up', 409);
      it = { kind: 'game', title: g.title, sub: g.sub, start: g.start, tbd: g.tbd };
    } else {
      const m = SHOW.exec(key || '');
      if (!m || !text(title, 120) || Number(start) !== Number(m[2])) return bad('Bad request');
      it = { kind: 'tv', title: text(title, 120), sub: text(sub, 60), start: Number(m[2]) };
    }
    if ((it.start <= now() && !it.tbd) || it.start > now() + AHEAD) return bad('That has already started', 409);
    const to = device || 'all';
    data.items = data.items.filter((x) => !(x.key === key && x.to === to));
    if (data.items.length >= 300) return bad('Too many reminders', 409);
    data.items.push({ key, to, ...it, made: now(), sent: [] });
    save();
    return { status: 200, j: status(device) };
  }
  function remove({ key, device = '' }) {
    if (device && !DEVICE.test(device)) return { status: 400, j: { ok: false } };
    load();
    data.items = data.items.filter((it) => !(it.key === key && mine(it, device || 'all')));
    save();
    return { status: 200, j: status(device) };
  }

  // ---------- sending ----------
  const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  function message(it) {
    const mins = Math.round((it.start - now()) / MIN);
    const when = it.off ? 'Not being played as scheduled' : mins >= 1 ? `Starts in ${mins} minute${mins === 1 ? '' : 's'}, at ${clock(it.start)}` : 'Starting now';
    const link = it.kind === 'game' ? { page: 'game', game: it.key.slice(5) } : { page: 'livetv', channel: SHOW.exec(it.key)[1] };
    return { title: it.title, body: [when, it.sub].filter(Boolean).join(' · '), tag: it.key, link };
  }
  async function sendTo(device, msg, ttl) {
    const d = data.devices[device];
    const r = await push.send(d, msg, data.keys, { fetchImpl: pushFetch, ttl });
    if (r.gone && data.devices[device] === d) { delete data.devices[device]; log.warn('[reminders] a phone dropped its sign-up; it signs up again when SmartHome is opened there'); }
    else if (!r.ok) log.warn(`[reminders] not sent (${r.status || 'no answer'})`);
    return r.ok;
  }
  async function tick() {
    load();
    await lookAgain();
    const t = now();
    const keep = data.items.filter((it) => t < it.start + (it.tbd ? 864e5 : LATE));
    let changed = keep.length !== data.items.length;
    data.items = keep;
    const done = new Set(); // a phone that asked itself and is also in "all" hears once
    for (const it of [...keep]) {
      if (!it.off && (it.tbd || t < dueAt(it))) continue;
      for (const device of it.to === 'all' ? Object.keys(data.devices) : [it.to]) {
        if (!data.devices[device] || it.sent.includes(device)) continue;
        const once = `${device} ${it.key}`;
        if (done.has(once) || await sendTo(device, message(it), Math.max(60, Math.round((it.start + LATE - t) / 1000)))) { done.add(once); it.sent.push(device); log.log(`[reminders] sent: ${it.title}`); }
        changed = true;
      }
    }
    if (changed) save();
  }
  const run = () => { if (!busy) busy = tick().catch((e) => log.warn(`[reminders] ${e.message}`)).finally(() => { busy = null; }); return busy; };

  async function test(device) {
    load();
    if (!DEVICE.test(device || '') || !data.devices[device]) return { status: 404, j: { ok: false, error: 'This phone isn’t signed up' } };
    const ok = await sendTo(device, { title: 'Reminders are on', body: 'This phone will hear before a game or show you pick.', tag: 'reminder-test', link: {} }, 300);
    save();
    return ok ? { status: 200, j: { ok: true } } : { status: 502, j: { ok: false, error: 'Couldn’t send it' } };
  }

  return {
    status, setDevice, add, remove, test, run,
    start() { if (!timer) { timer = setInterval(run, 15e3); if (timer.unref) timer.unref(); } },
    stop() { clearInterval(timer); timer = 0; },
  };
}

module.exports = { createReminders };
