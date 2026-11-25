'use strict';
// Spotify (official integration, one media_player). Everything here is capability-gated: the entity's supported_features
// and source_list are read on every call, never assumed. Browse results are tracked server-side so play_media can only
// use an item this server returned.
const crypto = require('crypto');

const SPOTIFY = 'media_player.family_room_bosley_spotify';

// media_player supported_features bits.
const SBIT = { pause: 1, seek: 2, prev: 16, next: 32, volume: 4, playMedia: 512, play: 16384, select: 2048, browse: 131072, search: 1048576, shuffle: 32768, repeat: 262144 };

const TRANSPORT_SPOTIFY = {
  play: { service: 'media_play', need: SBIT.play },
  pause: { service: 'media_pause', need: SBIT.pause },
  play_pause: { service: 'media_play_pause', need: SBIT.play | SBIT.pause },
  next: { service: 'media_next_track', need: SBIT.next },
  previous: { service: 'media_previous_track', need: SBIT.prev },
};

const MAX_ITEMS = 8;
const KEEP = 600;
const CACHE_MS = 20000;
const LIB_MS = 60000;
const SECTION_MAX = 48;
const SEARCH_MAX = 40;
const QUERY_MAX = 60;
const GOOD_FOLDER = [/recent/i, /playlist/i];
// Spotify serves artwork from several hosts: track and album covers from i.scdn.co, playlist art from mosaic.scdn.co,
// seeded-session-images.scdn.co, image-cdn-*.spotifycdn.com and others. Any host under scdn.co or spotifycdn.com is Spotify's own.
const ART_HOSTS = ['i.scdn.co', 'mosaic.scdn.co'];
const artHost = (h) => ART_HOSTS.includes(h) || /^([a-z0-9-]+\.)+(scdn\.co|spotifycdn\.com)$/.test(h);

// The library sections shown as tabs, in this order. Each is matched to a top-level folder of the browse tree by its title; a
// folder whose title also matches `skip` (featured, top and new-release lists are not the user's own) is passed over.
const SECTIONS = [
  { id: 'playlists', title: 'Playlists', test: /playlist/i, skip: /featured|categor|made for|discover|top |new release/i },
  { id: 'recent', title: 'Recently Played', test: /recent/i, skip: /^$/ },
  { id: 'artists', title: 'Artists', test: /artist/i, skip: /top |related/i },
  { id: 'albums', title: 'Albums', test: /album/i, skip: /top |new release/i },
  { id: 'podcasts', title: 'Podcasts', test: /podcast|show/i, skip: /top |featured/i },
];
const KINDS = { playlist: 'playlist', album: 'album', artist: 'artist', track: 'track', podcast: 'podcast', show: 'podcast', episode: 'podcast' };
const cleanQuery = (q) => String(q == null ? '' : q).replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, QUERY_MAX);

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const has = (state, bit) => !!state && (Number(state.attributes.supported_features) & bit) === bit;
const alive = (state) => !!state && state.state !== 'unavailable' && state.state !== 'unknown';
const keyOf = (type, id) => crypto.createHash('sha1').update(`${type}|${id}`).digest('hex').slice(0, 12);

// The Connect device named for a room: exact (normalized) match first, then contains. Returns the source as listed, or null.
function matchSource(sources, names) {
  if (!Array.isArray(sources) || !sources.length) return null;
  const list = sources.filter((s) => typeof s === 'string' && norm(s));
  const wanted = names.map(norm).filter(Boolean);
  for (const w of wanted) { const hit = list.find((s) => norm(s) === w); if (hit) return hit; }
  for (const w of wanted) {
    const hit = list.find((s) => { const n = norm(s); return (n.length >= 5 && w.includes(n)) || (w.length >= 5 && n.includes(w)); });
    if (hit) return hit;
  }
  return null;
}

// Is `url` something the art proxy may fetch for the Spotify entity? -> { path } for HA, { url } for the CDN, or null.
function artTarget(pic, haBase) {
  if (typeof pic !== 'string' || !pic) return null;
  if (pic.startsWith('/')) return !pic.startsWith('//') && !pic.includes('..') && (pic.startsWith('/api/') || pic.startsWith('/local/')) ? { path: pic } : null;
  let u;
  try { u = new URL(pic); } catch { return null; }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:' && artHost(u.hostname.toLowerCase()) && !u.port) return { url: u.href };
  try {
    const ha = new URL(haBase);
    if (u.host === ha.host && u.pathname.startsWith('/api/') && !u.pathname.includes('..')) return { path: u.pathname + u.search };
  } catch { /* no HA base */ }
  return null;
}

function createSpotify({ ha, log = console, now = Date.now } = {}) {
  const items = new Map();
  let cache = { at: 0, list: [] };

  const state = () => ha.states.get(SPOTIFY);

  function remember(list) {
    for (const it of list) { items.delete(it.key); items.set(it.key, it); }
    while (items.size > KEEP) items.delete(items.keys().next().value);
  }

  const kids = (node) => (node && Array.isArray(node.children) ? node.children : []);
  const clean = (c) => ({
    title: String(c.title || '').replace(/[\p{C}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60),
    id: c.media_content_id, type: c.media_content_type, thumb: typeof c.thumbnail === 'string' ? c.thumbnail : '',
  });
  const playable = (c) => c && c.can_play === true && typeof c.media_content_id === 'string' && typeof c.media_content_type === 'string' && c.media_content_id && c.media_content_type;

  // Top level, then the first 'recently played' or 'playlists' child that can be expanded. Only with BROWSE_MEDIA advertised.
  async function browse() {
    const st = state();
    if (!alive(st) || !has(st, SBIT.browse)) { cache = { at: 0, list: [] }; return []; }
    if (now() - cache.at < CACHE_MS) return cache.list;
    let chosen = [];
    try {
      const top = await ha.command({ type: 'media_player/browse_media', entity_id: SPOTIFY });
      const first = kids(top);
      chosen = first.filter(playable);
      for (const re of GOOD_FOLDER) {
        const folder = first.find((c) => c && c.can_expand && !c.can_play && re.test(String(c.title)) && typeof c.media_content_id === 'string' && typeof c.media_content_type === 'string');
        if (!folder) continue;
        try {
          const sub = await ha.command({ type: 'media_player/browse_media', entity_id: SPOTIFY, media_content_id: folder.media_content_id, media_content_type: folder.media_content_type });
          const got = kids(sub).filter(playable);
          if (got.length) { chosen = got; break; }
        } catch (e) { log.warn(`[spotify] browse ${folder.title} failed: ${ha.redact ? ha.redact(e.message) : e.message}`); }
      }
    } catch (e) {
      log.warn(`[spotify] browse failed: ${ha.redact ? ha.redact(e.message) : e.message}`);
      return cache.list;
    }
    const list = chosen.slice(0, MAX_ITEMS).map((c) => { const it = clean(c); return { ...it, key: keyOf(it.type, it.id) }; }).filter((it) => it.title);
    remember(list);
    cache = { at: now(), list };
    return list;
  }

  const failMsg = (e) => (ha.redact ? ha.redact(e.message) : e.message);
  const toItem = (c) => {
    const it = clean(c);
    return { ...it, key: keyOf(it.type, it.id), kind: KINDS[String(c.media_class || '').toLowerCase()] || 'playlist' };
  };
  const usable = (list) => {
    const seen = new Set();
    return list.filter((c) => playable(c)).map(toItem).filter((it) => it.title && !seen.has(it.key) && seen.add(it.key));
  };

  // The top-level folders, matched to the library sections that exist. Cached for a minute.
  let top = { at: 0, sections: [] };
  async function sections() {
    const st = state();
    if (!alive(st) || !has(st, SBIT.browse)) { top = { at: 0, sections: [] }; return []; }
    if (now() - top.at < LIB_MS) return top.sections;
    try {
      const root = await ha.command({ type: 'media_player/browse_media', entity_id: SPOTIFY });
      const folders = kids(root).filter((c) => c && c.can_expand && typeof c.media_content_id === 'string' && typeof c.media_content_type === 'string');
      const found = [];
      for (const sec of SECTIONS) {
        const hits = folders.filter((f) => sec.test.test(String(f.title)) && !(sec.id !== 'recent' && sec.skip.test(String(f.title))));
        const folder = hits.find((f) => !f.can_play) || hits[0];
        if (folder) found.push({ id: sec.id, title: sec.title, folder: { id: folder.media_content_id, type: folder.media_content_type } });
      }
      top = { at: now(), sections: found };
    } catch (e) {
      log.warn(`[spotify] library failed: ${failMsg(e)}`);
      return top.sections;
    }
    return top.sections;
  }

  const secCache = new Map();
  async function section(id) {
    const st = state();
    if (!alive(st) || !has(st, SBIT.browse)) return [];
    const hit = secCache.get(id);
    if (hit && now() - hit.at < LIB_MS) return hit.list;
    const sec = (await sections()).find((x) => x.id === id);
    if (!sec) return [];
    try {
      const node = await ha.command({ type: 'media_player/browse_media', entity_id: SPOTIFY, media_content_id: sec.folder.id, media_content_type: sec.folder.type });
      const list = usable(kids(node)).slice(0, SECTION_MAX);
      remember(list);
      secCache.set(id, { at: now(), list });
      return list;
    } catch (e) {
      log.warn(`[spotify] ${id} failed: ${failMsg(e)}`);
      return hit ? hit.list : [];
    }
  }

  // Search. When the integration advertises SEARCH_MEDIA the query goes to media_player/search_media; otherwise (or if that
  // fails) the browsable library is filtered here. The query is cleaned and used only for that: it never reaches a text command.
  async function search(q) {
    const query = cleanQuery(q);
    const st = state();
    if (query.length < 2 || !alive(st) || !has(st, SBIT.browse)) return { items: [], via: 'none' };
    if (has(st, SBIT.search)) {
      try {
        const r = await ha.command({ type: 'media_player/search_media', entity_id: SPOTIFY, search_query: query });
        const found = Array.isArray(r) ? r : (r && Array.isArray(r.result) ? r.result : []);
        const flat = found.flatMap((c) => [c, ...kids(c)]);
        const list = usable(flat).slice(0, SEARCH_MAX);
        remember(list);
        return { items: list, via: 'spotify' };
      } catch (e) { log.warn(`[spotify] search failed, filtering the library: ${failMsg(e)}`); }
    }
    const words = norm(query).split(' ').filter(Boolean);
    const all = [];
    for (const sec of await sections()) all.push(...await section(sec.id));
    const seen = new Set();
    const list = all.filter((it) => { const n = norm(it.title); return words.every((w) => n.includes(w)) && !seen.has(it.key) && seen.add(it.key); }).slice(0, SEARCH_MAX);
    return { items: list, via: 'library' };
  }

  const publicSections = (list) => list.map((x) => ({ id: x.id, title: x.title }));

  const DETAIL_KINDS = new Set(['album', 'playlist', 'artist']);
  const isShow = (it) => !!it && it.kind === 'podcast' && (String(it.type).endsWith('://show') || /^spotify:show:/.test(String(it.id)));
  const detailKind = (it) => !!it && (DETAIL_KINDS.has(it.kind) || isShow(it));

  // The inside of an album, playlist or artist from the integration's own browse tree, for when there is no Web API sign-in.
  async function children(parent) {
    const st = state();
    if (!detailKind(parent) || !alive(st) || !has(st, SBIT.browse)) return [];
    try {
      const node = await ha.command({ type: 'media_player/browse_media', entity_id: SPOTIFY, media_content_id: parent.id, media_content_type: parent.type });
      const list = usable(kids(node)).slice(0, 60);
      const tracks = list.filter((i) => i.kind === 'track' || (isShow(parent) && i.kind === 'podcast')).map((i) => ({ ...i, kind: 'track' }));
      const albums = list.filter((i) => i.kind === 'album');
      return [{ kind: 'track', title: parent.kind === 'artist' ? 'Top Songs' : isShow(parent) ? 'Episodes' : 'Tracks', items: tracks }, { kind: 'album', title: 'Albums', items: albums }].filter((g) => g.items.length);
    } catch (e) {
      log.warn(`[spotify] ${parent.kind} children failed: ${failMsg(e)}`);
      return [];
    }
  }

  // Detail results, tracked here by key. A track inside an album or playlist remembers that context, so playing it can ask for
  // the album or playlist starting at that track; its key includes the context so the same song in two places stays distinct.
  // v2.9.12: a track's album becomes an item of its own (an opaque key the client can open); the track points at it.
  const withAlbum = (list) => {
    const extra = [];
    const out = list.map((it) => {
      if (!it.album || !it.album.id || it.album.id === it.context) { const { album, ...rest } = it; return rest; }
      const al = { ...it.album, thumb: it.album.thumb || it.thumb || '', key: keyOf(it.album.type, it.album.id) };
      extra.push(al);
      const { album, ...rest } = it;
      return { ...rest, albumKey: al.key, albumTitle: al.title };
    });
    remember(extra);
    return out;
  };
  function adoptDetail(parent, groups) {
    const out = groups.map((g) => ({
      ...g,
      items: withAlbum(g.items.map((it) => {
        const ctx = it.kind === 'track' && parent.kind !== 'artist' ? parent.id : '';
        return { ...it, thumb: it.thumb || parent.thumb || '', key: ctx ? keyOf(it.type, `${it.id}|${ctx}`) : keyOf(it.type, it.id), ...(ctx ? { context: ctx } : {}) };
      })),
    }));
    remember(out.flatMap((g) => g.items));
    return out;
  }

  // What the client may see: opaque keys and titles; the thumbnail is a server route, never the source URL.
  const publicList = (list) => list.map((it) => ({ key: it.key, title: it.title, ...(it.kind ? { kind: it.kind } : {}), ...(it.sub ? { sub: it.sub } : {}), ...(it.thumb ? { thumb: `/api/spotify/thumb/${it.key}` } : {}), ...(it.albumKey ? { album: it.albumKey, albumTitle: it.albumTitle } : {}), ...(Number.isInteger(it.num) ? { num: it.num } : {}), ...(Number.isInteger(it.dur) ? { dur: it.dur } : {}), ...(it.owned ? { owned: true } : {}), ...(it.collab ? { collab: true } : {}) }));
  const item = (key) => items.get(key) || null;

  // Catalog search results from the Web API, in groups: tracked here by key so play_media can only use what this server returned.
  function adopt(groups) {
    const out = groups.map((g) => ({ ...g, items: withAlbum(g.items.map((it) => ({ ...it, key: keyOf(it.type, it.id) }))) }));
    remember(out.flatMap((g) => g.items));
    return out;
  }
  const publicGroups = (groups) => groups.map((g) => ({ kind: g.kind, title: g.title, items: publicList(g.items) }));

  return { adopt, adoptDetail, children, detailKind, isShow, publicGroups, browse, sections, section, search, publicList, publicSections, item, state };
}

module.exports = { createSpotify, matchSource, artTarget, norm, cleanQuery, SECTIONS, SPOTIFY, SBIT, TRANSPORT_SPOTIFY, ART_HOSTS, MAX_ITEMS, has, alive };
