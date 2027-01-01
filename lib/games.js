'use strict';

// Next-game cards from ESPN's public site API. Scores, records, kickoff, and live situation; nothing from our LAN.
const UA = 'smarthome/2.9.29';
const TZ = 'America/New_York';
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/football';
const BASE_V2 = 'https://site.api.espn.com/apis/v2/sports/football';
const HOOPS = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball';
const HOOPS_TEAM = '120'; // Maryland
const SLOTS = ['game1', 'game2'];
const SPORT = { nfl: 'nfl', cfb: 'college-football' };
const SHORT = { 120: 'Terps' };
const LOGO_OK = /^https:\/\/a\.espncdn\.com\/i\/teamlogos\/(?:nfl|ncaa)\/500(?:-dark)?(?:\/scoreboard)?\/[a-z0-9._-]+\.png$/i;
const IDLE_TTL = 10 * 60 * 1000;
const PREP_TTL = 30 * 1000;
const LIVE_TTL = 8 * 1000;
const POST_TTL = 60 * 1000;
const NEAR_TTL = POST_TTL;
const TEAMS_TTL = 24 * 60 * 60 * 1000;
const STANDINGS_TTL = 30 * 60 * 1000;
const HOLD_MS = 6 * 60 * 60 * 1000;
const GAME_MS = 4 * 60 * 60 * 1000;
const PREP_MS = 20 * 60 * 1000;
const NEAR_MS = PREP_MS;

function sportPath(league) {
  return SPORT[league] || SPORT.nfl;
}

function isLogoUrl(u) {
  try { return LOGO_OK.test(String(u || '')); } catch { return false; }
}

// ESPN file names use their own abbreviations; a few differ from the NFL's (BLT vs bal).
const NFL_LOGO = {
  blt: 'bal', arz: 'ari', clv: 'cle', hst: 'hou',
  was: 'wsh', la: 'lar', gnb: 'gb', gbp: 'gb',
  kan: 'kc', nwe: 'ne', nor: 'no', sfo: 'sf',
  tam: 'tb', jac: 'jax', sd: 'lac', stl: 'lar',
};

function nflLogoFile(abbr) {
  const a = String(abbr || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return a ? (NFL_LOGO[a] || a) : '';
}

function logoSport(league) {
  return (league === 'cfb' || league === 'ncaa') ? 'ncaa' : 'nfl';
}

function parseLogoUrl(u) {
  const m = String(u || '').match(/^https:\/\/a\.espncdn\.com\/i\/teamlogos\/(nfl|ncaa)\/(500(?:-dark)?)(?:\/scoreboard)?\/([a-z0-9._-]+)\.png$/i);
  if (!m) return null;
  return { sport: m[1].toLowerCase(), variant: m[2].toLowerCase(), file: m[3].toLowerCase() };
}

function cdnLogo(sport, file, dark) {
  const s = sport === 'ncaa' ? 'ncaa' : 'nfl';
  const f = String(file || '').toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(f)) return '';
  return `https://a.espncdn.com/i/teamlogos/${s}/${dark ? '500-dark' : '500'}/${f}.png`;
}

function logoFileOf(league, team, abbr) {
  if (logoSport(league) === 'ncaa') return String((team && team.id) || '').replace(/\D/g, '');
  return nflLogoFile(abbr || (team && (team.abbreviation || team.abbrev)));
}

function logoHref(league, team, abbr) {
  if (!league) return '';
  const file = logoFileOf(league, team, abbr);
  return file ? cdnLogo(logoSport(league), file, true) : '';
}

function logoPath(href) {
  return isLogoUrl(href) ? `/api/games/logo?u=${encodeURIComponent(href)}` : '';
}

function logoOf(team, league) {
  const logos = Array.isArray(team && team.logos) ? team.logos : [];
  const hrefOf = (want) => {
    const hit = logos.find((l) => l && typeof l.href === 'string' && Array.isArray(l.rel) && want.every((r) => l.rel.includes(r)) && isLogoUrl(l.href));
    return hit ? hit.href : '';
  };
  const found = (isLogoUrl(team && team.logoDark) && team.logoDark)
    || hrefOf(['dark']) || hrefOf(['default'])
    || (isLogoUrl(team && team.logo) ? team.logo : '')
    || hrefOf([]);
  return found || logoHref(league, team);
}

function logoCandidates(params) {
  const get = (k) => {
    if (!params) return '';
    if (typeof params.get === 'function') return params.get(k) || '';
    return params[k] == null ? '' : String(params[k]);
  };
  const u = get('u');
  const league = get('league');
  const abbr = get('abbr');
  const id = get('id');
  const out = [];
  const seen = new Set();
  const add = (href) => {
    if (!isLogoUrl(href) || seen.has(href)) return;
    seen.add(href);
    out.push(href);
  };
  add(u);
  const parsed = parseLogoUrl(u);
  if (parsed) {
    add(cdnLogo(parsed.sport, parsed.file, parsed.variant === '500-dark'));
    add(cdnLogo(parsed.sport, parsed.file, false));
    add(cdnLogo(parsed.sport, parsed.file, true));
    const mapped = parsed.sport === 'nfl' ? nflLogoFile(parsed.file) : parsed.file;
    if (mapped && mapped !== parsed.file) {
      add(cdnLogo(parsed.sport, mapped, true));
      add(cdnLogo(parsed.sport, mapped, false));
    }
  }
  const sport = league ? logoSport(league) : (parsed && parsed.sport) || '';
  const file = sport === 'ncaa'
    ? (String(id || '').replace(/\D/g, '') || (parsed && /^\d+$/.test(parsed.file) ? parsed.file : ''))
    : nflLogoFile(abbr || (parsed && parsed.file) || '');
  if (sport && file) {
    add(cdnLogo(sport, file, true));
    add(cdnLogo(sport, file, false));
  }
  return out;
}

function mergeTeam(...parts) {
  const src = parts.filter((p) => p && typeof p === 'object');
  const out = Object.assign({}, ...src);
  const logos = [];
  const seen = new Set();
  for (const p of src) {
    for (const l of Array.isArray(p.logos) ? p.logos : []) {
      if (l && typeof l.href === 'string' && !seen.has(l.href)) {
        seen.add(l.href);
        logos.push(l);
      }
    }
  }
  if (logos.length) out.logos = logos;
  const dark = src.map((p) => p.logoDark).find((h) => isLogoUrl(h));
  if (dark) out.logoDark = dark;
  else if (out.logoDark && !isLogoUrl(out.logoDark)) delete out.logoDark;
  const logo = src.map((p) => p.logo).find((h) => isLogoUrl(h));
  if (logo) out.logo = logo;
  else if (out.logo && !isLogoUrl(out.logo)) delete out.logo;
  return out;
}

function shortName(team, id) {
  const key = String(id || (team && team.id) || '');
  if (SHORT[key]) return SHORT[key];
  const t = team || {};
  return String(t.nickname || t.shortDisplayName || t.name || t.location || t.displayName || 'Team');
}

function hexColor(c) {
  const s = String(c || '').replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(s) ? `#${s.toLowerCase()}` : '';
}

function wl(w, l, t) {
  const W = Math.round(Number(w) || 0);
  const L = Math.round(Number(l) || 0);
  const T = Math.round(Number(t) || 0);
  return T ? `${W}-${L}-${T}` : `${W}-${L}`;
}

function recFromItem(item) {
  const stats = {};
  for (const s of (item && item.stats) || []) {
    if (s && s.name) stats[s.name] = s.value;
  }
  const overall = (item && item.summary) || (stats.wins != null ? wl(stats.wins, stats.losses, stats.ties) : '');
  const divGames = (Number(stats.divisionWins) || 0) + (Number(stats.divisionLosses) || 0) + (Number(stats.divisionTies) || 0);
  const div = divGames > 0 ? wl(stats.divisionWins, stats.divisionLosses, stats.divisionTies) : '';
  return { overall, div };
}

function recFromTeam(team) {
  const items = (team && team.record && team.record.items) || [];
  const total = items.find((i) => i && i.type === 'total') || items[0];
  const rec = recFromItem(total);
  if (!rec.overall && team && team.recordSummary) rec.overall = String(team.recordSummary);
  return rec;
}

function divLabel(summary) {
  const m = String(summary || '').match(/\b(North|South|East|West)\b/);
  return m ? m[1] : '';
}

function confLabel(summary, standingsName) {
  if (standingsName) return String(standingsName);
  const m = String(summary || '').match(/\bin\s+(.+)\s*$/);
  return m ? m[1] : '';
}

const etYmd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const etWeekday = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long' });

function addYmd(ymd, days) {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function fmtDay(iso, now = Date.now()) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const key = etYmd.format(d);
  const today = etYmd.format(new Date(now));
  if (key === today) return 'Today';
  if (key === addYmd(today, 1)) return 'Tomorrow';
  return etWeekday.format(d);
}

function dateIsFar(iso, now = Date.now()) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return false;
  return etYmd.format(d) > addYmd(etYmd.format(new Date(now)), 6);
}

function fmtWhen(iso, timeValid) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return { date: '', time: '' };
  const date = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: TZ }).format(d);
  if (timeValid === false) return { date, time: '' };
  const time = `${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(d)} ET`;
  return { date, time };
}

function broadcastsOf(comp) {
  const names = [];
  const seen = new Set();
  for (const b of (comp && comp.broadcasts) || []) {
    const n = b && b.media && b.media.shortName;
    if (n && !seen.has(n)) { seen.add(n); names.push(n); }
    const alt = Array.isArray(b && b.names) ? b.names : [];
    for (const x of alt) if (x && !seen.has(x)) { seen.add(x); names.push(x); }
  }
  return names.join(' / ');
}

function venueOf(comp) {
  const v = (comp && comp.venue) || {};
  const city = v.address && v.address.city;
  const name = v.fullName || v.displayName || '';
  if (name && city) return `${name}, ${city}`;
  return name || city || '';
}

function kickoffMs(ev) {
  const t = Date.parse((ev && ev.date) || '');
  return Number.isFinite(t) ? t : 0;
}

function eventState(ev) {
  const typ = ev && ev.competitions && ev.competitions[0] && ev.competitions[0].status && ev.competitions[0].status.type;
  return (typ && typ.state) || 'pre';
}

function pickNext(events, now, holdMs) {
  const list = Array.isArray(events) ? events.filter((e) => e && e.date && e.competitions && e.competitions[0]) : [];
  const hold = holdMs == null ? HOLD_MS : holdMs;
  const t = now instanceof Date ? now.getTime() : Number(now);
  const live = list.filter((e) => eventState(e) === 'in');
  if (live.length) {
    live.sort((a, b) => kickoffMs(a) - kickoffMs(b));
    return live[0];
  }
  const finals = list.filter((e) => eventState(e) === 'post').sort((a, b) => kickoffMs(b) - kickoffMs(a));
  if (finals[0] && kickoffMs(finals[0]) + GAME_MS + hold > t) return finals[0];
  const upcoming = list.filter((e) => eventState(e) === 'pre' && kickoffMs(e) + GAME_MS > t).sort((a, b) => kickoffMs(a) - kickoffMs(b));
  return upcoming[0] || null;
}

function clockOf(comp, state) {
  const typ = (comp && comp.status && comp.status.type) || {};
  const st = (comp && comp.status) || {};
  if (state === 'in') return typ.shortDetail || [st.displayClock, typ.description].filter(Boolean).join(' ').trim();
  if (state === 'post') return typ.shortDetail && typ.completed === false ? typ.shortDetail : 'Final';
  return '';
}

function ttlFor(state, kickoff, now = Date.now()) {
  const start = typeof kickoff === 'number' ? kickoff : Date.parse(kickoff || '');
  if (state === 'in') return LIVE_TTL;
  if (state === 'pre' && Number.isFinite(start) && start - now <= PREP_MS) return PREP_TTL;
  if (state === 'post' && Number.isFinite(start) && start + GAME_MS + HOLD_MS > now) return POST_TTL;
  return IDLE_TTL;
}

function rankOf(competer, team) {
  const raw = (competer && competer.curatedRank && competer.curatedRank.current)
    || (competer && competer.rank)
    || (team && team.rank)
    || (team && team.curatedRank && team.curatedRank.current);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n >= 99) return undefined;
  return Math.round(n);
}

function oddsOf(comp) {
  const o = comp && Array.isArray(comp.odds) ? comp.odds[0] : null;
  return {
    odds: o && o.details ? String(o.details) : '',
    overunder: o && o.overUnder != null && o.overUnder !== '' ? String(o.overUnder) : '',
  };
}

function numOrUndef(v) {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function situationOf(comp, usId, usHomeAway, wpFallback) {
  const sit = (comp && comp.situation) || {};
  const last = sit.lastPlay || {};
  const prob = last.probability || wpFallback || {};
  const homeAway = usHomeAway === 'away' ? 'away' : 'home';
  const usTO = homeAway === 'home' ? sit.homeTimeouts : sit.awayTimeouts;
  const oppTO = homeAway === 'home' ? sit.awayTimeouts : sit.homeTimeouts;
  const homeWP = numOrUndef(prob.homeWinPercentage);
  const awayWP = numOrUndef(prob.awayWinPercentage);
  const usWP = homeAway === 'home' ? homeWP : awayWP;
  const oppWP = homeAway === 'home' ? awayWP : homeWP;
  const poss = sit.possession != null && sit.possession !== '' ? String(sit.possession) : '';
  const down = sit.downDistanceText ? String(sit.downDistanceText) : '';
  const play = last.text ? String(last.text) : '';
  const clampTO = (v) => {
    const n = numOrUndef(v);
    return n == null ? undefined : Math.max(0, Math.min(3, Math.round(n)));
  };
  return {
    downDistance: down,
    lastPlay: play,
    possession: poss,
    usTimeouts: clampTO(usTO),
    oppTimeouts: clampTO(oppTO),
    usWinProb: usWP,
    oppWinProb: oppWP,
    quarter: (comp && comp.status && comp.status.period) || '',
  };
}

function winnerOf(competer) {
  if (!competer || competer.winner == null) return undefined;
  return competer.winner === true || competer.winner === 'true';
}

function statDisplay(stats, type) {
  for (const s of stats || []) {
    if (s && (s.type === type || s.name === type) && s.displayValue) return String(s.displayValue);
  }
  return '';
}

// Halves in basketball, quarters in football.
function liveClock(g) {
  const last = g.league === 'mbb' ? 2 : 4;
  const over = g.period - last;
  const ot = over > 1 ? `${over}OT` : 'OT';
  const named = over > 0 ? ot : ['', '1st', '2nd', '3rd', '4th'][g.period];
  if (/HALFTIME/.test(g.statusName || '')) return 'Halftime';
  if (!g.period) return String(g.detail || 'Live');
  if (/END_PERIOD/.test(g.statusName || '')) return over <= 0 && g.period * 2 === last ? 'Halftime' : `End of ${named}`;
  return g.clock ? `${g.clock} - ${named}` : named;
}

// One of Game Day's games, cut down to what the card shows. card: the same game from the schedule, for the logos this server passes on.
function liveView(g, card) {
  const s = g.situation || {};
  const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const side = (t, left) => {
    const mine = [card.us, card.opp].find((x) => x.id === String(t.id));
    return {
      id: String(t.id), abbr: String(t.abbr || t.name || ''), record: String(t.record || ''), color: String(t.color || ''), alt: String(t.alt || ''), logo: mine.logo,
      score: String(t.score == null ? 0 : t.score), rank: g.league === 'nfl' ? null : n(t.rank), timeouts: n(left), ball: !!s.possession && String(s.possession) === String(t.id),
    };
  };
  const tv = (g.broadcasts || []).find((b) => b && !b.streaming) || (g.broadcasts || [])[0];
  return {
    id: String(g.id), league: g.league, clock: liveClock(g), down: String(s.short || ''), spot: String(s.spot || ''), distance: n(s.distance), yardLine: n(s.yardLine),
    redZone: s.redZone === true, network: String((tv && tv.name) || ''), away: side(g.away, s.awayTO), home: side(g.home, s.homeTO),
  };
}

function createGames(opts) {
  const log = (opts && opts.log) || { warn() {}, info() {} };
  const doFetch = (opts && opts.fetchImpl) || fetch;
  const gameDay = String((opts && opts.gameDayUrl) || '').replace(/\/+$/, '');
  const cache = new Map();
  const wpCache = new Map();

  async function cached(key, ttl, fn) {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.exp > now && !hit.inflight) return hit.val;
    if (hit && hit.inflight) return hit.inflight;
    const p = Promise.resolve()
      .then(fn)
      .then((val) => { cache.set(key, { exp: Date.now() + ttl, val }); return val; })
      .catch((err) => {
        cache.delete(key);
        if (hit && Object.prototype.hasOwnProperty.call(hit, 'val') && hit.exp) return hit.val;
        throw err;
      });
    cache.set(key, { exp: (hit && hit.exp) || 0, val: hit && hit.val, inflight: p });
    return p;
  }

  async function getJ(url) {
    const r = await doFetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r || !r.ok) throw new Error('espn');
    return r.json();
  }

  function teamUrl(league, id) {
    return `${BASE}/${sportPath(league)}/teams/${encodeURIComponent(id)}`;
  }

  function schedule(league, id) {
    return cached(`sched:${league}:${id}`, IDLE_TTL, () => getJ(`${teamUrl(league, id)}/schedule`));
  }

  function team(league, id) {
    return cached(`team:${league}:${id}`, IDLE_TTL, () => getJ(teamUrl(league, id)));
  }

  function standings(league, group) {
    const g = String(group || '');
    if (!g || league !== 'cfb') return Promise.resolve(null);
    return cached(`st:${g}`, STANDINGS_TTL, () => getJ(`${BASE_V2}/${sportPath(league)}/standings?group=${encodeURIComponent(g)}`));
  }

  function eventSummary(league, id, ttl) {
    return cached(`ev:${league}:${id}`, ttl || LIVE_TTL, () => getJ(`${BASE}/${sportPath(league)}/summary?event=${encodeURIComponent(id)}`));
  }

  async function teamsList(league) {
    const path = league === 'cfb'
      ? `${BASE}/college-football/teams?groups=80&limit=300`
      : `${BASE}/nfl/teams?limit=50`;
    const ttl = TEAMS_TTL;
    return cached(`teams:${league}`, ttl, async () => {
      const d = await getJ(path);
      const sports = d && d.sports;
      const leagues = sports && sports[0] && sports[0].leagues;
      const teams = (leagues && leagues[0] && leagues[0].teams) || [];
      const out = [];
      for (const wrap of teams) {
        const t = wrap && wrap.team;
        if (!t || !t.id) continue;
        out.push({
          id: String(t.id),
          name: String(t.displayName || t.nickname || t.location || t.id),
          short: shortName(t, t.id),
          abbr: String(t.abbreviation || ''),
        });
      }
      out.sort((a, b) => a.name.localeCompare(b.name, 'en-US'));
      return out;
    });
  }

  async function teams() {
    const empty = { nfl: [], cfb: [] };
    try {
      const [nfl, cfb] = await Promise.all([teamsList('nfl'), teamsList('cfb')]);
      return { nfl, cfb };
    } catch (e) {
      log.warn('[games] team list unavailable');
      return empty;
    }
  }

  function confOf(entries, id) {
    if (!Array.isArray(entries) || !id) return '';
    const e = entries.find((x) => x && x.team && String(x.team.id) === String(id));
    return e ? statDisplay(e.stats, 'vsconf') : '';
  }

  function standingEntries(data) {
    if (!data) return { name: '', entries: [] };
    const name = data.shortName || data.name || '';
    const direct = data.standings && data.standings.entries;
    if (Array.isArray(direct) && direct.length) return { name, entries: direct };
    const kids = data.children || [];
    const all = [];
    for (const c of kids) {
      const list = c && c.standings && c.standings.entries;
      if (Array.isArray(list)) all.push(...list);
    }
    return { name, entries: all };
  }

  function side(team, id, rec, standing, conf, score, colorSrc, extra, league) {
    let subrecord = '';
    if (rec.div) subrecord = `${rec.div} ${divLabel(standing) || 'Div'}`.trim();
    else if (conf) {
      const confName = confLabel(standing);
      subrecord = confName ? `${conf} ${confName}` : conf;
    }
    const out = {
      id: String(id),
      name: shortName(team, id),
      abbr: String((team && (team.abbreviation || team.abbrev)) || ''),
      logo: logoPath(logoOf(team, league)),
      color: hexColor((colorSrc && colorSrc.color) || (team && team.color)),
      record: rec.overall || '',
      subrecord,
      score: score == null || score === '' ? '' : String(score),
    };
    const x = extra || {};
    if (x.rank) out.rank = x.rank;
    if (x.timeouts != null) out.timeouts = x.timeouts;
    if (x.winProb != null) out.winProb = x.winProb;
    if (x.winner === true || x.winner === false) out.winner = x.winner;
    return out;
  }

  async function cardFor(slot, league, teamId) {
    const lg = league === 'cfb' ? 'cfb' : 'nfl';
    const id = String(teamId || '');
    if (!/^\d{1,8}$/.test(id)) return { card: null, ttl: IDLE_TTL };
    const sched = await schedule(lg, id);
    const ev = pickNext((sched && sched.events) || [], Date.now());
    if (!ev) return { card: null, ttl: IDLE_TTL };
    let comp = ev.competitions[0];
    let state = (comp.status && comp.status.type && comp.status.type.state) || 'pre';
    const start = kickoffMs(ev);
    const soon = state === 'pre' && start && start - Date.now() <= PREP_MS;
    const liveish = state === 'in' || soon || (state === 'post' && start + GAME_MS + HOLD_MS > Date.now());
    let wpTail = null;
    if (liveish && ev.id) {
      try {
        const sum = await eventSummary(lg, ev.id, ttlFor(state, start));
        const next = (sum && sum.header && sum.header.competitions && sum.header.competitions[0])
          || (sum && sum.competitions && sum.competitions[0]);
        if (next) {
          comp = {
            ...comp, ...next,
            competitors: next.competitors || comp.competitors,
            status: next.status || comp.status,
            broadcasts: next.broadcasts || comp.broadcasts,
            venue: next.venue || comp.venue,
            situation: next.situation || (sum && sum.situation) || comp.situation,
            odds: next.odds || comp.odds,
          };
          state = (comp.status && comp.status.type && comp.status.type.state) || state;
        }
        const wps = sum && sum.winprobability;
        if (Array.isArray(wps) && wps.length) wpTail = wps[wps.length - 1];
      } catch { /* keep the schedule snapshot */ }
    }
    const competitors = comp.competitors || [];
    const usComp = competitors.find((c) => String(c.id || (c.team && c.team.id)) === id) || competitors[0];
    const oppComp = competitors.find((c) => c !== usComp) || competitors[1] || {};
    const usId = String(usComp.id || (usComp.team && usComp.team.id) || id);
    const oppId = String(oppComp.id || (oppComp.team && oppComp.team.id) || '');
    const [usBody, oppBody] = await Promise.all([
      team(lg, usId).catch(() => null),
      oppId ? team(lg, oppId).catch(() => null) : Promise.resolve(null),
    ]);
    const usTeam = mergeTeam((usBody && usBody.team) || {}, usComp.team || {}, (sched.team && String(sched.team.id) === usId) ? sched.team : {});
    const oppTeam = mergeTeam((oppBody && oppBody.team) || {}, oppComp.team || {});
    const usRec = recFromTeam(usBody && usBody.team) || recFromTeam(usTeam);
    const oppRec = recFromTeam(oppBody && oppBody.team) || recFromTeam(oppTeam);
    if (lg === 'cfb') { usRec.div = ''; oppRec.div = ''; }
    if (!usRec.overall && sched.team && sched.team.recordSummary && String(sched.team.id) === usId) usRec.overall = sched.team.recordSummary;
    let usConf = '';
    let oppConf = '';
    let confStandingUs = (sched.team && String(sched.team.id) === usId && sched.team.standingSummary) || (usBody && usBody.team && usBody.team.standingSummary) || '';
    let confStandingOpp = (oppBody && oppBody.team && oppBody.team.standingSummary) || '';
    const group = (usTeam.groups && usTeam.groups.isConference && usTeam.groups.id)
      || (oppTeam.groups && oppTeam.groups.isConference && oppTeam.groups.id)
      || (sched.team && sched.team.groups && sched.team.groups.id);
    if (lg === 'cfb' && group) {
      try {
        const st = standingEntries(await standings(lg, group));
        usConf = confOf(st.entries, usId);
        oppConf = confOf(st.entries, oppId);
        if (st.name) {
          if (usConf) confStandingUs = `in ${st.name}`;
          if (oppConf) confStandingOpp = `in ${st.name}`;
        }
      } catch { /* conference record is optional */ }
    }
    const usStanding = lg === 'nfl'
      ? ((sched.team && String(sched.team.id) === usId && sched.team.standingSummary) || (usBody && usBody.team && usBody.team.standingSummary) || '')
      : confStandingUs;
    const oppStanding = lg === 'nfl'
      ? (oppBody && oppBody.team && oppBody.team.standingSummary) || ''
      : confStandingOpp;
    const homeAway = usComp.homeAway || 'home';
    const prep = homeAway === 'away' ? 'at' : 'vs';
    const timeValid = ev.timeValid != null ? ev.timeValid : (comp.timeValid != null ? comp.timeValid : undefined);
    const when = fmtWhen(ev.date, timeValid);
    const usScore = usComp.score != null ? usComp.score : '';
    const oppScore = oppComp.score != null ? oppComp.score : '';
    const sit = situationOf(comp, usId, homeAway, wpTail);
    const wpKey = `${lg}:${usId}:${oppId}`;
    if (sit.usWinProb == null && sit.oppWinProb == null && wpCache.has(wpKey)) {
      const prev = wpCache.get(wpKey);
      sit.usWinProb = prev.us;
      sit.oppWinProb = prev.opp;
    } else if (sit.usWinProb != null || sit.oppWinProb != null) {
      wpCache.set(wpKey, { us: sit.usWinProb, opp: sit.oppWinProb });
    }
    const lines = oddsOf(comp);
    const card = {
      slot,
      league: lg,
      state,
      prep,
      kickoff: ev.date,
      date: when.date,
      time: when.time,
      timeValid: timeValid !== false,
      day: fmtDay(ev.date),
      far: dateIsFar(ev.date),
      venue: venueOf(comp),
      network: broadcastsOf(comp),
      clock: clockOf(comp, state),
      odds: state === 'pre' ? lines.odds : '',
      overunder: state === 'pre' ? lines.overunder : '',
      quarter: sit.quarter || '',
      downDistance: state === 'in' ? sit.downDistance : '',
      lastPlay: state === 'in' ? sit.lastPlay : '',
      possession: state === 'in' ? sit.possession : '',
      us: side(usTeam, usId, usRec, usStanding, usConf, state === 'pre' ? '' : usScore, usTeam, {
        rank: rankOf(usComp, usTeam),
        timeouts: state === 'in' ? sit.usTimeouts : undefined,
        winProb: state === 'in' ? sit.usWinProb : undefined,
        winner: state === 'post' ? winnerOf(usComp) : undefined,
      }, lg),
      opp: side(oppTeam, oppId, oppRec, oppStanding, oppConf, state === 'pre' ? '' : oppScore, oppTeam, {
        rank: rankOf(oppComp, oppTeam),
        timeouts: state === 'in' ? sit.oppTimeouts : undefined,
        winProb: state === 'in' ? sit.oppWinProb : undefined,
        winner: state === 'post' ? winnerOf(oppComp) : undefined,
      }, lg),
    };
    return { card, ttl: ttlFor(state, start) };
  }

  async function cards(st) {
    const cfg = (st && st.home && st.home.games) || {};
    const out = { game1: null, game2: null, ttl: IDLE_TTL };
    let ttl = IDLE_TTL;
    for (const slot of SLOTS) {
      const g = cfg[slot] || {};
      try {
        const one = await cardFor(slot, g.league, g.team);
        out[slot] = one.card;
        if (one.ttl < ttl) ttl = one.ttl;
      } catch (e) {
        log.warn(`[games] ${slot} unavailable`);
        out[slot] = null;
      }
    }
    out.ttl = ttl;
    return out;
  }

  // The next Maryland men's basketball game: the schedule, and for one that should have started its own page (the schedule lags).
  async function hoops() {
    const now = Date.now();
    const sched = await cached('sched:hoops', IDLE_TTL, () => getJ(`${HOOPS}/teams/${HOOPS_TEAM}/schedule`));
    const list = ((sched && sched.events) || []).filter((e) => e && e.competitions && e.competitions[0] && eventState(e) !== 'post' && kickoffMs(e) + GAME_MS > now)
      .sort((a, b) => kickoffMs(a) - kickoffMs(b)).slice(0, 2); // the first can be over already
    const out = [];
    for (const ev of list) {
      let comp = ev.competitions[0];
      if (ev.id && kickoffMs(ev) <= now) {
        try {
          const sum = await cached(`ev:hoops:${ev.id}`, LIVE_TTL, () => getJ(`${HOOPS}/summary?event=${encodeURIComponent(ev.id)}`));
          const c = sum && sum.header && sum.header.competitions && sum.header.competitions[0];
          if (c) comp = { ...comp, status: c.status || comp.status, competitors: c.competitors || comp.competitors };
        } catch { /* keep the schedule's word */ }
      }
      const state = eventState({ competitions: [comp] });
      if (state === 'post') continue;
      const teams = ev.competitions[0].competitors || [];
      const us = teams.find((c) => String(c.id) === HOOPS_TEAM);
      const opp = teams.find((c) => c !== us);
      if (!us || !opp) continue;
      const one = (c) => {
        const live = (comp.competitors || []).find((x) => String(x.id) === String(c.id)) || c;
        const score = live.score && typeof live.score === 'object' ? live.score.displayValue : live.score;
        return { id: String(c.id), name: shortName(c.team, c.id), abbr: String((c.team && c.team.abbreviation) || ''), logo: logoPath(logoOf(c.team, 'ncaa')), score: state === 'in' && score != null ? String(score) : '' };
      };
      out.push({ league: 'ncaam', state, prep: us.homeAway === 'away' ? 'at' : 'vs', kickoff: ev.date, timeValid: ev.timeValid !== false, network: broadcastsOf(ev.competitions[0]), clock: clockOf(comp, state), us: one(us), opp: one(opp) });
    }
    return out.slice(0, 1);
  }

  // Game Day's word on a game being played: its id there (a tap opens it), the clock, down, spot, ball and timeouts. Its scores are fresher
  // than the schedule's. Nothing is asked unless a followed team's game has started or is about to.
  const GD_LEAGUE = { nfl: 'nfl', cfb: 'cfb', ncaam: 'mbb' };
  async function liveFor(list) {
    const near = (g) => g.state === 'in' || (g.timeValid !== false && Date.parse(g.kickoff) < Date.now() + 10 * 60e3);
    if (!gameDay || !list.some(near)) return list;
    const d = await cached('gameday', LIVE_TTL, () => getJ(`${gameDay}/api/live`)).catch(() => null);
    const on = ((d && d.games) || []).filter((g) => g && g.state === 'in' && g.home && g.away && /^\d{1,12}$/.test(String(g.id)));
    return list.map((g) => {
      const x = on.find((y) => y.league === GD_LEAGUE[g.league] && [y.home, y.away].some((t) => String(t.id) === g.us.id) && [y.home, y.away].some((t) => String(t.id) === g.opp.id));
      return x ? { ...g, state: 'in', live: liveView(x, g) } : g;
    });
  }

  // What the phone's Home lists: the next game of each football team followed, and Maryland's next basketball game. Live first, then by time.
  async function upcoming(st) {
    const [football, basketball] = await Promise.all([
      cards(st),
      hoops().catch(() => { log.warn('[games] basketball unavailable'); return []; }),
    ]);
    const all = await liveFor([football.game1, football.game2, ...basketball].filter((g) => g && g.state !== 'post'));
    return all.sort((a, b) => (b.state === 'in') - (a.state === 'in') || Date.parse(a.kickoff) - Date.parse(b.kickoff));
  }

  function clear() { cache.clear(); wpCache.clear(); }

  return { cards, upcoming, teams, isLogoUrl, logoPath, logoCandidates, clear };
}

module.exports = {
  createGames, pickNext, eventState, shortName, recFromTeam, recFromItem, wl, fmtWhen, fmtDay, dateIsFar,
  broadcastsOf, venueOf, logoOf, isLogoUrl, logoPath, logoHref, logoCandidates, nflLogoFile, clockOf, ttlFor, rankOf, oddsOf, situationOf,
  IDLE_TTL, LIVE_TTL, PREP_TTL, POST_TTL, NEAR_TTL, HOLD_MS, GAME_MS, PREP_MS, NEAR_MS, SLOTS, UA,
};
