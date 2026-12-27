// v2.9.228: Sports' pure logic (no DOM): team logo and colour helpers, kickoff and clock text, the landing's sections from a week of
// Game Day games, and channel names and order. Kept apart from public/js/sports.js so it loads (and is tested) anywhere.
export function logoUrl(u) {
  const m = /^https:\/\/a\.espncdn\.com\/i\/teamlogos\/(nfl|ncaa)\/500(?:-dark)?(?:\/scoreboard)?\/([a-z0-9._-]+)\.png$/i.exec(String(u || ''));
  return m ? `/api/games/logo?u=${encodeURIComponent(`https://a.espncdn.com/i/teamlogos/${m[1].toLowerCase()}/500-dark/${m[2].toLowerCase()}.png`)}` : '';
}
export function rgb(hex, fallback = '60,90,140') {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return fallback;
  const n = parseInt(m[1], 16); let r = (n >> 16) & 255; let g = (n >> 8) & 255; let b = n & 255;
  // a near-black team colour would vanish on the dark page: lift it to a deep tint of itself
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  if (l < 40) { const k = 40 / Math.max(l, 1); r = Math.min(255, Math.round(r * k + 24)); g = Math.min(255, Math.round(g * k + 24)); b = Math.min(255, Math.round(b * k + 30)); }
  return `${r},${g},${b}`;
}
export const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
export const WD = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
export const WDL = new Intl.DateTimeFormat('en-US', { weekday: 'long' });
export const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
export function dayLabel(iso, long = false, now = new Date()) {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  const t = new Date(now); const tm = new Date(now); tm.setDate(tm.getDate() + 1);
  if (dayKey(d) === dayKey(t)) return d.getHours() >= 17 ? 'Tonight' : 'Today';
  if (dayKey(d) === dayKey(tm)) return 'Tomorrow';
  return (long ? WDL : WD).format(d);
}
export const timeOf = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : TIME.format(d); };
export function liveClock(g) {
  if (/HALFTIME/.test(g.statusName || '')) return 'Halftime';
  if (g.league === 'mbb') {
    const h = g.period > 2 ? (g.period > 3 ? `${g.period - 2}OT` : 'OT') : g.period === 2 ? '2nd' : '1st';
    if (/END_PERIOD/.test(g.statusName || '')) return g.period > 2 ? 'End of OT' : g.period === 1 ? 'Halftime' : 'End of 2nd';
    if (!g.period) return 'Live';
    return `${h} ${g.clock && g.clock !== '0:00' ? g.clock : ''}`.trim();
  }
  if (/END_PERIOD/.test(g.statusName || '')) return g.period > 4 ? 'End of OT' : `End of Q${g.period}`;
  if (!g.period) return 'Live';
  const p = g.period > 4 ? (g.period > 5 ? `${g.period - 4}OT` : 'OT') : `Q${g.period}`;
  return `${p} ${g.clock && g.clock !== '0:00' ? g.clock : ''}`.trim();
}
export const isLive = (g) => g.state === 'in';
export const isFinal = (g) => g.state === 'post';
// v2.9.230: three leagues. nfl, cfb (college football) and mbb (men's college basketball, two halves).
export const LEAGUES = ['nfl', 'cfb', 'mbb'];
export const allGames = (d) => LEAGUES.flatMap((L) => (d && d[L] && d[L].games) || []).filter((g) => g && g.id && g.home && g.away);
export const keyOf = (g) => `${g.league}:${g.id}`;
// Your teams (Game Day's My Teams: [{ league, id }]) and whether a game involves one of them.
export const isFav = (g, favs) => !!g && (favs || []).some((f) => f && f.league === g.league && [g.home, g.away].some((t) => t && String(t.id) === String(f.id)));
// The landing's sections from one week of games, for the chosen league ('all', 'nfl', 'cfb' or 'mbb'). favs: your teams; nextFav: their next
// games from My Teams, for when the week's list doesn't hold one (the hero still leads with your team).
export function sections(d, lg = 'all', favs = [], nextFav = []) {
  const games = allGames(d).filter((g) => lg === 'all' || g.league === lg);
  const byScore = (a, b) => (b.score || 0) - (a.score || 0);
  const byDate = (a, b) => new Date(a.date) - new Date(b.date);
  const live = games.filter(isLive).sort(byScore);
  const hot = games.filter((g) => !isFinal(g) && (g.tier === 'must' || g.tier === 'worth')).sort((a, b) => (isLive(b) - isLive(a)) || byScore(a, b));
  const mine = games.filter((g) => isFav(g, favs));
  const later = (nextFav || []).filter((g) => g && g.home && g.away && (lg === 'all' || g.league === lg) && !isFinal(g)).sort(byDate);
  const favHero = mine.find(isLive) || mine.filter((g) => g.state === 'pre').sort(byDate)[0] || later[0] || mine.filter(isFinal).sort((a, b) => byDate(b, a))[0] || null;
  const hero = favHero || live[0] || hot.find((g) => !isLive(g)) || hot[0] || games.filter((g) => !isFinal(g)).sort(byDate)[0] || games[0] || null;
  const shown = new Set(hot.map(keyOf));
  const rest = games.filter((g) => !shown.has(keyOf(g)) && !isLive(g));
  const week = [...rest.filter((g) => !isFinal(g)).sort(byDate), ...rest.filter(isFinal).sort((a, b) => byDate(b, a))];
  const next = games.filter((g) => g.state === 'pre').sort(byDate)[0] || null;
  return { hero, fav: !!favHero, live, hot, week, next, count: games.length + (favHero && !games.includes(favHero) ? 1 : 0) };
}
export const chanName = (n) => String(n || '').replace(/^\s*(US|USA)\s*[:|]\s*/i, '').replace(/\s*\((\d{1,2}\.\d{1,2})[^)]*\)\s*$/, '').replace(/\s*\|\s*[A-Z][a-z]{2} \d{1,2}.*$/, '').trim();
export function orderChannels(list, last) {
  const seen = new Set(); const out = [];
  for (const c of list || []) if (c && /^\d{1,5}$/.test(String(c.number || '')) && !seen.has(String(c.number))) { seen.add(String(c.number)); out.push(c); }
  const i = last ? out.findIndex((c) => String(c.number) === String(last)) : -1;
  if (i > 0) out.unshift(...out.splice(i, 1));
  return out;
}
