'use strict';
// A Spotify user id (all digits) is not a name: never shown.
const cleanSub = (v) => (/^\d{6,}$/.test(String(v || '').trim()) ? '' : String(v || ''));
// v2.9.219: Music control. Spotify Connect (the Web API, signed in with the playback scopes) starts and controls everything: the exact
// album, playlist or song is always started by its Spotify uri, and pause / next / previous / seek / shuffle / repeat go to the
// active device. Alexa is used for one thing only: an Echo that Spotify does not list yet is woken with the fixed text WAKE_TEXT (his Liked Songs),
// and the exact item replaces whatever the wake started the moment the Echo appears. No item title is ever spoken to Alexa, so Alexa can
// never pick the wrong song. Volume goes through Home Assistant (the Echo, or the Denon receiver for the Family Room).

const { ROOMS, CONNECT, DENON, EVERYWHERE, EVERYWHERE_ENTITIES, ISSUERS } = require('./audio');
const { matchSource, norm, artTarget } = require('./spotify');

const DEAD = new Set(['unavailable', 'unknown']);
const DENON_MAX = 0.8;
const URI = /^spotify:(track|episode|album|playlist|artist|show):[0-9A-Za-z]{10,40}$/;
const CONTEXT = /^spotify:(album|playlist|artist|show):[0-9A-Za-z]{10,40}$/;
const PLAYABLE = /^spotify:(track|episode):[0-9A-Za-z]{10,40}$/;
const LIKED = 'liked';
const LABEL = { living_room: 'Living Room', kitchen: 'Kitchen', office: 'Office', basement: 'Basement', family_room: 'Family Room' };
const KIND_OF = { track: 'track', episode: 'episode', album: 'album', playlist: 'playlist', artist: 'artist', show: 'podcast' };
const SNAP_MS = 2500;
const WAKE_WAIT_MS = 15000;
const WAKE_POLL_MS = 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The rooms the screen offers, in order, and Everywhere. Public: ids and names only.
const PUBLIC_ROOMS = [...ROOMS.map((r) => ({ id: r.id, name: LABEL[r.id] || r.name, entity: r.entity, receiver: !!r.receiver })), { id: EVERYWHERE, name: 'Everywhere', entity: '', receiver: true }];

// Checks a request body against an exact key set and per-key rules. -> the clean object, or null.
function exact(body, rules, required = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const out = {};
  for (const k of Object.keys(body)) {
    if (!rules[k]) return null;
    const v = rules[k](body[k]);
    if (v === undefined) return null;
    out[k] = v;
  }
  for (const k of required) if (!(k in out)) return null;
  return out;
}
const roomRule = (v) => (typeof v === 'string' && PUBLIC_ROOMS.some((r) => r.id === v) ? v : undefined);
const PLAY_RULES = {
  room: roomRule,
  uri: (v) => (typeof v === 'string' && (URI.test(v) || v === LIKED) ? v : undefined),
  ctx: (v) => (typeof v === 'string' && (CONTEXT.test(v) || v === LIKED) ? v : undefined),
  offset: (v) => (Number.isInteger(v) && v >= 0 && v < 10000 ? v : undefined),
  shuffle: (v) => (typeof v === 'boolean' ? v : undefined),
};
const CONTROL_RULES = {
  cmd: (v) => (['pause', 'resume', 'next', 'previous', 'seek', 'shuffle', 'repeat'].includes(v) ? v : undefined),
  value: (v) => (typeof v === 'boolean' || (Number.isInteger(v) && v >= 0 && v < 86400000) || ['off', 'context', 'track'].includes(v) ? v : undefined),
};
const VOLUME_RULES = { room: (v) => (v !== EVERYWHERE ? roomRule(v) : undefined), level: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined) };
const parsePlay = (b) => { const r = exact(b, PLAY_RULES, ['room', 'uri']); return r && !(r.uri === LIKED && r.ctx) ? r : null; };
const parseMove = (b) => exact(b, { room: roomRule }, ['room']);
const parseControl = (b) => {
  const r = exact(b, CONTROL_RULES, ['cmd']);
  if (!r) return null;
  if (r.cmd === 'seek' && !Number.isInteger(r.value)) return null;
  if (r.cmd === 'shuffle' && typeof r.value !== 'boolean') return null;
  if (r.cmd === 'repeat' && !['off', 'context', 'track'].includes(r.value)) return null;
  if (['pause', 'resume', 'next', 'previous'].includes(r.cmd) && 'value' in r) return null;
  return r;
};
const parseVolume = (b) => exact(b, VOLUME_RULES, ['room', 'level']);

// The wake: Alexa only joins Spotify Connect once it plays something on Spotify. "play Spotify" was heard as the SONG titled
// "Spotify" (JDR Ock), so the wake asks for the account's own Liked Songs: always his music, and replaced by the exact item at once.
const WAKE_TEXT = 'play my liked songs on Spotify';
const WAKE_EVERYWHERE = 'play my liked songs on Spotify everywhere';

function createMusic({ ha, web, audio = null, log = console, now = Date.now, wakeWaitMs = WAKE_WAIT_MS, wakePollMs = WAKE_POLL_MS, verifyMs = 900, historyFile = null } = {}) {
  // ---- v2.9.221: the playlists played lately, newest first, for the top of Music (Recently Played). Spotify's own list turns a
  // playlist he has not saved into loose tracks, so starts from here and what the player reports are remembered (data/music-recent.json).
  const PLAYLIST_URI = /^spotify:playlist:[0-9A-Za-z]{10,40}$/;
  let played = [];
  try { if (historyFile) played = JSON.parse(require('fs').readFileSync(historyFile, 'utf8')).filter((x) => x && (PLAYLIST_URI.test(x.uri) || x.uri === LIKED) && Number.isFinite(x.at)).slice(0, 20); } catch { played = []; }
  function notePlayed(uri) {
    if (!(PLAYLIST_URI.test(String(uri)) || uri === LIKED)) return;
    if (played[0] && played[0].uri === uri) { played[0].at = now(); return; }
    played = [{ uri, at: now() }, ...played.filter((x) => x.uri !== uri)].slice(0, 20);
    if (historyFile) { try { require('fs').writeFileSync(historyFile, JSON.stringify(played)); } catch (e) { (log.warn || log.log).call(log, `[music] history not saved: ${e.message}`); } }
  }
  const line = (msg) => (log.info || log.log || (() => {})).call(log, `[music] ${ha && ha.redact ? ha.redact(String(msg)) : msg}`);
  const warn = (msg) => log.warn(`[music] ${ha && ha.redact ? ha.redact(String(msg)) : msg}`);
  const stateOf = (id) => (id ? ha.states.get(id) : null);
  const live = (id) => { const s = stateOf(id); return !!s && !DEAD.has(s.state); };
  const roomOf = (id) => ROOMS.find((r) => r.id === id) || null;
  const everywhereEntity = () => EVERYWHERE_ENTITIES.find((id) => stateOf(id)) || EVERYWHERE_ENTITIES[0];
  const ready = () => !!web && typeof web.playerReady === 'function' && web.playerReady() && !(web.coolingDown && web.coolingDown());

  // Art goes through /api/music/art, and only from Spotify's own image hosts.
  const art = (u) => { const t = typeof u === 'string' && u ? artTarget(u, '') : null; return t && t.url ? `/api/music/art?u=${encodeURIComponent(t.url)}` : ''; };
  const kindOf = (uri, fallback = '') => { const m = /^spotify:([a-z]+):/.exec(String(uri || '')); return (m && KIND_OF[m[1]]) || fallback; };
  // -> { uri, kind, title, sub, art, dur?, ctx?, album? }
  function pub(it, ctx = '') {
    if (!it || typeof it.id !== 'string') return null;
    const kind = kindOf(it.id, it.kind || '');
    // A playlist owner Spotify names by a bare numeric account id says nothing: left out.
    const out = { uri: it.id, kind, title: it.title, sub: cleanSub(it.sub), art: art(it.thumb) };
    if (Number.isInteger(it.dur) && it.dur > 0) out.dur = it.dur;
    if (ctx && (kind === 'track' || kind === 'episode')) out.ctx = ctx;
    if (it.album && it.album.id && it.album.id !== ctx) out.album = { uri: it.album.id, title: it.album.title, art: art(it.album.thumb || it.thumb) };
    return out;
  }
  const pubList = (list, ctx = '') => (Array.isArray(list) ? list.map((x) => pub(x, ctx)).filter(Boolean) : []);

  // ---- Library: every list served at once from what is stored; a list past its age is refreshed behind the answer.
  const SECTIONS = [
    ['playlists', () => web.myPlaylists()],
    ['recent', () => web.library('recent')],
    ['albums', () => web.library('albums')],
    ['artists', () => web.library('artists')],
    ['liked', () => web.likedSongs()],
  ];
  const refreshing = new Set();
  function refreshList(id, fn) {
    if (refreshing.has(id)) return;
    refreshing.add(id);
    Promise.resolve().then(fn).catch((e) => warn(`${id} refresh failed (${(e && (e.code || e.status)) || 'error'})`)).finally(() => refreshing.delete(id));
  }
  async function home() {
    const st = web && web.status ? web.status() : { connected: false };
    const out = { connected: !!st.connected, player: !!st.player, rooms: PUBLIC_ROOMS.map(({ id, name, receiver }) => ({ id, name, receiver })), sections: {}, refreshing: false };
    if (!st.connected) return out;
    const waits = [];
    for (const [id, fn] of SECTIONS) {
      const p = web.peek ? web.peek(id) : null;
      if (p && p.items.length) {
        out.sections[id] = pubList(p.items, id === 'liked' ? LIKED : '');
        if (!p.fresh) { refreshList(id, fn); out.refreshing = true; }
      } else waits.push(Promise.resolve().then(fn).then((items) => { out.sections[id] = pubList(items, id === 'liked' ? LIKED : ''); }).catch(() => { out.sections[id] = []; }));
    }
    // A list never fetched before is waited for, but not for long: the screen fills it on the next visit.
    if (waits.length) await Promise.race([Promise.all(waits), sleep(2500)]);
    for (const [id] of SECTIONS) if (!out.sections[id]) { out.sections[id] = []; out.refreshing = true; }
    try { out.sections.lately = await recentPlaylists(); } catch { out.sections.lately = []; }
    return out;
  }

  // The three playlists played last: remembered starts first, then what Spotify's recently played list was playing from.
  async function recentPlaylists(n = 3) {
    const raw = (web.peek && web.peek('recent')) || { items: [] };
    const want = [];
    for (const x of played) if (!want.includes(x.uri)) want.push(x.uri);
    for (const it of raw.items || []) {
      const u = it.kind === 'playlist' ? it.id : it.from;
      if (u && !want.includes(u)) want.push(u);
    }
    const saved = ((web.peek && web.peek('playlists')) || { items: [] }).items || [];
    const out = [];
    for (const u of want) {
      if (out.length >= n) break;
      if (u === LIKED) { out.push({ uri: LIKED, kind: 'playlist', title: 'Liked Songs', sub: 'Playlist', art: '', liked: true }); continue; }
      const mine = saved.find((x) => x.id === u);
      if (mine) { out.push(pub(mine)); continue; }
      const info = web.contextInfo ? await Promise.race([web.contextInfo(u).catch(() => null), sleep(1500).then(() => null)]) : null;
      if (info) out.push({ uri: u, kind: 'playlist', title: info.title, sub: cleanSub(info.sub), art: art(info.thumb) });
    }
    return out;
  }

  async function detail(uri) {
    if (uri === LIKED) {
      const items = await web.likedSongs();
      return { uri: LIKED, kind: 'playlist', groups: [{ kind: 'track', title: 'Songs', items: pubList(items, LIKED) }] };
    }
    const m = /^spotify:(album|playlist|artist|show):[0-9A-Za-z]{10,40}$/.exec(String(uri || ''));
    if (!m) return null;
    const kind = m[1];
    const [groups, info] = await Promise.all([web.detail(kind, uri), web.contextInfo ? web.contextInfo(uri).catch(() => null) : null]);
    const ctx = kind === 'artist' ? '' : uri;
    return {
      uri, kind: KIND_OF[kind],
      ...(info ? { title: info.title, sub: cleanSub(info.sub), art: art(info.thumb) } : {}),
      groups: groups.map((g) => ({ kind: g.kind, title: g.title, items: pubList(g.items, ctx) })),
    };
  }

  async function search(q) {
    const groups = await web.search(q);
    return groups.map((g) => ({ kind: g.kind, title: g.title, items: pubList(g.items) }));
  }

  // ---- Devices: a room's Spotify Connect device by its exact Connect name, then a normalized match; Everywhere by its name.
  function pickDevice(list, roomId) {
    const names = list.map((d) => d.name);
    let name = null;
    if (roomId === EVERYWHERE) name = names.find((n) => norm(n) === 'everywhere') || null;
    else {
      const room = roomOf(roomId);
      if (!room) return null;
      if (names.includes(CONNECT[room.entity])) name = CONNECT[room.entity];
      else name = matchSource(names, [room.name, CONNECT[room.entity], ((stateOf(room.entity) || {}).attributes || {}).friendly_name]);
    }
    return name ? list.find((d) => d.name === name) || null : null;
  }
  function roomOfDevice(name) {
    if (!name) return null;
    if (norm(name) === 'everywhere') return EVERYWHERE;
    for (const r of ROOMS) if (CONNECT[r.entity] === name) return r.id;
    for (const r of ROOMS) if (matchSource([name], [r.name, CONNECT[r.entity], ((stateOf(r.entity) || {}).attributes || {}).friendly_name])) return r.id;
    return null;
  }

  // ---- What is playing: one Spotify read, kept for a moment so several screens and quick repaints share it.
  let snap = { at: 0, data: null };
  let snapFlight = null;
  let lastCtx = null;
  const ctxNames = new Map();
  function contextName(ctx) {
    if (!ctx || !ctx.uri) return null;
    if (ctxNames.has(ctx.uri)) return ctxNames.get(ctx.uri);
    for (const id of ['playlists', 'albums', 'artists', 'recent']) {
      const p = web.peek ? web.peek(id) : null;
      const hit = p && p.items.find((x) => x.id === ctx.uri);
      if (hit) { const v = { title: hit.title, art: art(hit.thumb) }; ctxNames.set(ctx.uri, v); return v; }
    }
    if (web.contextInfo) {
      web.contextInfo(ctx.uri).then((info) => { if (info) { ctxNames.set(ctx.uri, { title: info.title, art: art(info.thumb) }); if (snap.data && snap.data.ctx && snap.data.ctx.uri === ctx.uri) snap.at = 0; } }).catch(() => {});
    }
    return null;
  }
  function shape(p) {
    if (!p || !p.active) return { active: false };
    const room = roomOfDevice(p.device.name);
    const ctx = p.ctx && CONTEXT.test(p.ctx.uri) ? { uri: p.ctx.uri, kind: kindOf(p.ctx.uri), ...(contextName(p.ctx) || {}) } : null;
    if (ctx && p.item && ctx.kind === 'album' && !ctx.title) ctx.title = p.item.album;
    if (ctx) lastCtx = { uri: ctx.uri, item: p.item ? p.item.uri : '', pos: p.pos };
    if (ctx && ctx.kind === 'playlist' && p.playing) notePlayed(ctx.uri);
    return {
      active: true, playing: p.playing, pos: p.pos, at: p.at, shuffle: p.shuffle, repeat: p.repeat, room, device: p.device.name,
      volume: p.device.volume, item: p.item ? { uri: p.item.uri, title: p.item.title, sub: p.item.sub, album: p.item.album, albumUri: p.item.albumUri, art: art(p.item.art), dur: p.item.dur } : null,
      ctx,
    };
  }
  async function player({ fresh = false } = {}) {
    if (!ready()) return { active: false, unavailable: true };
    if (!fresh && snap.data && now() - snap.at < SNAP_MS) return snap.data;
    if (snapFlight) return snapFlight;
    snapFlight = (async () => {
      try {
        const data = shape(await web.player({ priority: fresh }));
        snap = { at: now(), data };
        return data;
      } catch (e) {
        if (snap.data) return snap.data;
        return { active: false, error: (e && (e.code || e.status)) || 'error' };
      }
    })().finally(() => { snapFlight = null; });
    return snapFlight;
  }
  const dropSnap = () => { snap.at = 0; };

  // ---- Alexa: the one fixed wake phrase, to the room's own Echo (Everywhere: "play Spotify everywhere" to the first live Echo).
  async function deviceIdOf(entity) {
    const reg = ((ha.registries && ha.registries.entities) || []).find((e) => e.entity_id === entity);
    if (reg && reg.device_id) return reg.device_id;
    try { const r = await ha.command({ type: 'config/entity_registry/get', entity_id: entity }); return (r && r.device_id) || null; } catch { return null; }
  }
  async function alexa(entity, text) {
    const id = await deviceIdOf(entity);
    if (!id) throw Object.assign(new Error('no device'), { status: 502 });
    await ha.callService('alexa_devices', 'send_text_command', { device_id: id, text_command: text });
  }
  async function wake(roomId) {
    if (roomId === EVERYWHERE) {
      const who = ISSUERS.find(live);
      if (!who) throw Object.assign(new Error('no Echo is online'), { status: 409 });
      await alexa(who, WAKE_EVERYWHERE);
      return who;
    }
    const room = roomOf(roomId);
    if (!room || !live(room.entity)) throw Object.assign(new Error('the Echo is offline'), { status: 409 });
    await alexa(room.entity, WAKE_TEXT);
    return room.entity;
  }

  // The receiver on and on CBL/SAT for the Family Room and Everywhere. Runs beside the start, never in front of it.
  function receiverFor(roomId, action) {
    if (!audio || typeof audio.readyReceiverFor !== 'function') return;
    const entity = roomId === EVERYWHERE ? everywhereEntity() : (roomOf(roomId) || {}).entity;
    if (!entity) return;
    Promise.resolve().then(() => audio.readyReceiverFor(entity, action)).catch((e) => warn(`receiver prep failed: ${e && e.message}`));
  }
  const entityForRoom = (roomId) => (roomId === EVERYWHERE ? everywhereEntity() : (roomOf(roomId) || {}).entity || null);

  async function speakers() {
    const list = await web.devices();
    return list.map((d) => ({ name: d.name, room: roomOfDevice(d.name), active: d.active, volume: d.volume }));
  }

  let seq = 0;
  // A room's device, listed now or after a wake. -> { dev, woke } or throws. A newer start cancels the wait.
  // The active device from /me/player: Spotify reports a woken Echo there before (or instead of) the device list.
  async function activeFor(roomId) {
    let p = null;
    try { p = await web.player({ priority: true }); } catch (e) { if (e && e.status === 429) throw e; return null; }
    if (!p || !p.active || !p.device || !p.device.id) return null;
    return pickDevice([{ id: p.device.id, name: p.device.name, active: true, volume: p.device.volume }], roomId);
  }
  async function reach(roomId, my, t0) {
    let list = await web.devices();
    let dev = pickDevice(list, roomId) || await activeFor(roomId);
    if (dev) return { dev, woke: false };
    line(`start room=${roomId} step=wake listed=${list.length}`);
    await wake(roomId);
    const until = now() + wakeWaitMs;
    let polls = 0;
    while (now() < until) {
      await sleep(wakePollMs);
      if (my !== seq) throw Object.assign(new Error('superseded'), { status: 409, quiet: true });
      polls += 1;
      dev = await activeFor(roomId);
      if (!dev) { try { list = await web.devices(); } catch (e) { if (e && e.status === 429) throw e; continue; } dev = pickDevice(list, roomId); }
      if (dev) { line(`start room=${roomId} step=listed polls=${polls} at_ms=${now() - t0}`); return { dev, woke: true }; }
    }
    // Whatever the wake may have started is stopped: a failed start never leaves a random song playing.
    try { await alexa(roomId === EVERYWHERE ? ISSUERS.find(live) : roomOf(roomId).entity, 'stop'); } catch { /* best effort */ }
    throw Object.assign(new Error('the speaker did not come online'), { status: 504 });
  }
  // Play on a listed device; a device Spotify knows but has not activated answers 404 once, then gets a transfer first.
  async function playOn(dev, what) {
    try { await web.play(dev.id, what); } catch (e) {
      if (!e || e.status !== 404) throw e;
      await web.transfer(dev.id, false);
      await sleep(250);
      await web.play(dev.id, what);
    }
  }
  // Did the start land? The device is the room's, and the item or its context is the one asked for.
  const landed = (p, dev, want) => !!p && p.active && p.device && p.device.id === dev.id && !!p.item
    && (want.contextUri ? (p.ctx && p.ctx.uri === want.contextUri) || (want.offsetUri && p.item.uri === want.offsetUri) : (want.uris || []).includes(p.item.uri));
  async function verify(dev, what, my) {
    for (let i = 0; i < 2; i += 1) {
      await sleep(verifyMs + i * 400);
      if (my !== seq) return null;
      let p = null;
      try { p = await web.player({ priority: true }); } catch { return null; }
      if (landed(p, dev, what)) return p;
      if (i === 0 && p && p.active) {
        line(`start step=replay why=${p.device && p.device.id === dev.id ? 'item' : 'device'}`);
        try { await playOn(dev, what); } catch { return null; }
      }
    }
    return null;
  }

  function whatFor(req) {
    const kind = kindOf(req.uri);
    if (req.uri === LIKED || req.ctx === LIKED) {
      const p = web.peek ? web.peek('liked') : null;
      const uris = p ? p.items.map((x) => x.id).filter((u) => PLAYABLE.test(u)) : [];
      if (!uris.length) return null;
      if (req.uri === LIKED) return { uris, ...(req.shuffle ? { offsetUri: uris[Math.floor(Math.random() * uris.length)] } : {}) };
      return { uris, offsetUri: req.uri };
    }
    if (CONTEXT.test(req.uri)) return { contextUri: req.uri, ...(Number.isInteger(req.offset) && req.offset > 0 ? { offsetIndex: req.offset } : {}) };
    if (PLAYABLE.test(req.uri)) return req.ctx && CONTEXT.test(req.ctx) && kindOf(req.ctx) !== 'artist' ? { contextUri: req.ctx, offsetUri: req.uri } : { uris: [req.uri] };
    return kind ? null : null;
  }

  async function play(req) {
    if (!ready()) return { ok: false, status: web && web.coolingDown && web.coolingDown() ? 429 : 409, error: web && web.coolingDown && web.coolingDown() ? 'Spotify is busy, try again in a minute' : 'Spotify is not connected' };
    const what = whatFor(req);
    if (!what) return { ok: false, status: 400, error: 'Nothing to play' };
    const my = ++seq;
    const t0 = now();
    const roomId = req.room;
    if (PUBLIC_ROOMS.find((r) => r.id === roomId).receiver) receiverFor(roomId, 'play');
    try {
      const { dev, woke } = await reach(roomId, my, t0);
      if (my !== seq) return { ok: false, status: 409, error: 'Superseded' };
      await playOn(dev, what);
      if (req.shuffle && !what.uris) { try { await web.control('shuffle', true, dev.id); } catch { /* shuffle is a nicety */ } }
      else if (req.shuffle === false) { try { await web.control('shuffle', false, dev.id); } catch { /* ignore */ } }
      const p = await verify(dev, what, my);
      dropSnap();
      if (p) snap = { at: now(), data: shape(p) };
      notePlayed(req.ctx || req.uri);
      line(`start room=${roomId} device=${dev.name.replace(/ /g, '_')} woke=${woke ? 'yes' : 'no'} verified=${p ? 'yes' : 'no'} ms=${now() - t0}`);
      return { ok: true, player: p ? snap.data : await player({ fresh: true }) };
    } catch (e) {
      if (e && e.quiet) return { ok: false, status: 409, error: 'Superseded' };
      const status = (e && e.status) || 502;
      warn(`start room=${roomId} failed status=${status} ${e && e.message ? e.message : ''} ms=${now() - t0}`);
      const label = (PUBLIC_ROOMS.find((r) => r.id === roomId) || {}).name || 'the speaker';
      if (status === 429) return { ok: false, status: 429, error: 'Spotify is busy, try again in a minute' };
      if (status === 409) return { ok: false, status: 409, error: `${label} is offline` };
      if (status === 504) return { ok: false, status: 504, error: `${label} didn't respond` };
      return { ok: false, status: 502, error: `Couldn't start on ${label}` };
    }
  }

  // Move what is playing to another room. A listed device takes it over with Spotify's own transfer (same song, same spot). One that
  // must be woken first would lose it (the wake becomes the active session), so what was playing is started again there by uri.
  async function move({ room }) {
    if (!ready()) return { ok: false, status: 409, error: 'Spotify is not connected' };
    const before = await player({ fresh: true });
    if (!before.active || !before.item) return { ok: false, status: 409, error: 'Nothing is playing' };
    if (before.room === room) return { ok: true, player: before };
    const my = ++seq;
    const t0 = now();
    if (PUBLIC_ROOMS.find((r) => r.id === room).receiver) receiverFor(room, 'play');
    const what = before.ctx ? { contextUri: before.ctx.uri, offsetUri: before.item.uri, positionMs: before.pos } : { uris: [before.item.uri], positionMs: before.pos };
    try {
      const { dev, woke } = await reach(room, my, t0);
      if (woke) await playOn(dev, what);
      else await web.transfer(dev.id, true);
      if (before.room === 'family_room' && room !== EVERYWHERE && audio && audio.restAfterPause) {
        Promise.resolve().then(() => audio.restAfterPause(entityForRoom('family_room'))).catch(() => {});
      }
      await sleep(verifyMs);
      dropSnap();
      line(`move from=${before.room || 'other'} to=${room} woke=${woke ? 'yes' : 'no'} ms=${now() - t0}`);
      return { ok: true, player: await player({ fresh: true }) };
    } catch (e) {
      if (e && e.quiet) return { ok: false, status: 409, error: 'Superseded' };
      const label = (PUBLIC_ROOMS.find((r) => r.id === room) || {}).name || 'the speaker';
      warn(`move to=${room} failed status=${(e && e.status) || 502}`);
      return { ok: false, status: (e && e.status) === 429 ? 429 : 502, error: (e && e.status) === 429 ? 'Spotify is busy, try again in a minute' : `Couldn't move to ${label}` };
    }
  }

  // Transport. The Web API on the active device first; when it cannot (cooling down, no active device) the room's Echo is told
  // through Home Assistant. Pause in the Family Room (or Everywhere) hands the receiver back as before; resume readies it.
  const HA_CMD = { pause: 'media_pause', resume: 'media_play', next: 'media_next_track', previous: 'media_previous_track' };
  async function control({ cmd, value }) {
    const p = await player();
    const roomId = p && p.active ? p.room : null;
    const t0 = now();
    if (cmd === 'resume' && roomId && PUBLIC_ROOMS.find((r) => r.id === roomId).receiver) receiverFor(roomId, 'resume');
    let via = 'web';
    try {
      if (!ready()) throw Object.assign(new Error('not ready'), { status: 409 });
      if (cmd === 'previous' && p && p.active && p.playing && p.pos + (now() - p.at) > 4000) await web.control('seek', 0);
      else await web.control(cmd, value);
    } catch (e) {
      const entity = roomId ? entityForRoom(roomId) : (ROOMS.find((r) => (stateOf(r.entity) || {}).state === 'playing') || {}).entity;
      if (!HA_CMD[cmd] || !entity || !live(entity)) {
        warn(`control ${cmd} failed status=${(e && e.status) || 0}`);
        return { ok: false, status: (e && e.status) === 429 ? 429 : 409, error: (e && e.status) === 404 ? 'Nothing is playing' : 'Could not reach the speaker' };
      }
      via = 'echo';
      try { await ha.callService('media_player', HA_CMD[cmd], { entity_id: entity }); } catch { return { ok: false, status: 502, error: 'Could not reach the speaker' }; }
    }
    if (cmd === 'pause' && roomId && PUBLIC_ROOMS.find((r) => r.id === roomId).receiver && audio && audio.restAfterPause) {
      Promise.resolve().then(() => audio.restAfterPause(entityForRoom(roomId))).catch(() => {});
    }
    dropSnap();
    line(`control ${cmd} room=${roomId || 'none'} via=${via} ms=${now() - t0}`);
    return { ok: true };
  }

  // Volume: the Family Room is the Denon receiver (capped at 0 dB); every other room is its Echo.
  async function volume({ room, level }) {
    const r = roomOf(room);
    if (!r) return { ok: false, status: 400, error: 'Invalid request' };
    const entity = r.receiver ? DENON : r.entity;
    const lv = Math.round((entity === DENON ? Math.min(level, DENON_MAX) : level) * 1000) / 1000;
    if (!live(entity) || (stateOf(entity) || {}).state === 'off') return { ok: false, status: 409, error: entity === DENON ? 'The receiver is off' : 'Unavailable' };
    try { await ha.callService('media_player', 'volume_set', { entity_id: entity, volume_level: lv }); } catch { return { ok: false, status: 502, error: 'Could not set the volume' }; }
    return { ok: true, level: lv };
  }

  // For the rest of the app (the full-screen Now Playing, the room strips): an Echo transport goes through the Web API when the
  // Spotify session is on that Echo. -> true when it was handled.
  async function transportFor(entity, command) {
    if (!ready()) return false;
    const map = { next: 'next', previous: 'previous', pause: 'pause', play: 'resume', play_pause: null };
    if (!(command in map)) return false;
    const p = await player();
    if (!p.active) return false;
    const room = ROOMS.find((r) => r.entity === entity);
    const onIt = (room && p.room === room.id) || (EVERYWHERE_ENTITIES.includes(entity) && p.room === EVERYWHERE);
    if (!onIt) return false;
    const cmd = map[command] || (p.playing ? 'pause' : 'resume');
    const r = await control({ cmd });
    return r.ok;
  }

  return { home, detail, search, speakers, player, play, move, control, volume, transportFor, ready, pickDevice, roomOfDevice, whatFor, lastContext: () => lastCtx };
}

module.exports = { createMusic, parsePlay, parseMove, parseControl, parseVolume, PUBLIC_ROOMS, LIKED, DENON_MAX };
