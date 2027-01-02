// v2.9.228: Sports, a page inside the shell beside the sidebar (like Movies and TV Shows), on Game Day's data. Game Day (sports-hub) is
// reached through the server's /gd/ proxy, behind SmartHome's own PIN; nothing here talks to ESPN or the playlist directly.
// Landing: an All / NFL / College filter; a hero for the game to watch (the best live game, else the hottest one coming up) on its two
// teams' colours; Live Now; Hot Games (Game Day's Must Watch and Worth a Look); the rest of the week; and Rankings (AP / CFP / Coaches
// and the NFL power order), with Full Rankings on its own page. Scores refresh every minute while a game is live.
// A game: full screen, the matchup on the teams' colours (records, ranks, kickoff or score and clock, why it is worth watching, venue,
// weather, odds), then the channels that carry it, best first. A channel opens the same Where do you want to watch picker as Movies:
// This Tablet plays it here (public/js/sports-player.js); a room tunes its TV through Game Day (TiviMate by channel number).
// Your teams (Game Day's My Teams, /gd/api/myteams: Ravens and Maryland unless changed there) lead the hero whenever they play.
// Data: /gd/api/week, /gd/api/myteams, /gd/api/rankings, /gd/api/channels/<league>/<id>, /gd/api/rooms, POST /gd/api/rooms/<id>/watch.
import { esc } from './util.js';
import { ic, whereHtml, paintRoomIn } from './movies.js';
import { sendToRoom } from './movies-send.js';
import { roomPhotoUrl, setRoomImages } from './room-photos.js';
import { openLivePlayer } from './sports-player.js';
import { backBtn } from './media-landing.js';
import { loadReminders, paintReminders, remindBtn, toggleReminder } from './remind.js';
import { logoUrl, rgb, dayLabel, timeOf, liveClock, isLive, isFinal, allGames, LEAGUES, keyOf, sections, chanName, orderChannels } from './sports-data.js';

const API = '/gd/api';
const LS = { lg: 'sh.sports.lg', room: 'sh.sports.room', last: 'sh.sports.lastch' };
const lsGet = (k, d = '') => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const getJ = async (p) => { const r = await fetch(p, { credentials: 'same-origin', cache: 'no-store' }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
const slug = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// ---- team logos (dark-background ESPN marks through the server's allowlisted logo proxy) and colours
const colors = (g) => `--a:${rgb(g.away && g.away.color)};--h:${rgb(g.home && g.home.color)}`;
const logoImg = (t, cls) => { const u = logoUrl(t && t.logo); return u ? `<img class="${cls}" src="${esc(u)}" alt="" decoding="async" draggable="false">` : `<span class="${cls} ph">${esc((t && t.abbr) || '')}</span>`; };

// ---- time and status
const finalText = (g) => (g.period > (g.league === 'mbb' ? 2 : 4) ? 'Final/OT' : 'Final');
const net = (g) => ((g.broadcasts || [])[0] || {}).name || '';
const LG_SHORT = { nfl: 'NFL', cfb: 'CFB', mbb: 'MBB' };
const LG_LONG = { nfl: 'NFL', cfb: 'College Football', mbb: "Men's College Basketball" };
const leagueName = (g) => LG_SHORT[g.league] || 'NFL';
const noGames = (lg) => `No ${LG_SHORT[lg] ? `${LG_SHORT[lg]} ` : ''}games this week`;
const TIER = { must: 'Must Watch', worth: 'Worth a Look' };
const nameLen = (t) => String((t && (t.mascot || t.name || t.abbr)) || '').length;
// A team's logo and name open its page (record, next game, season schedule). Not inside the game cards: those are buttons.
const teamAttr = (league, t) => (t && t.id ? ` data-team="${esc(league)}:${esc(t.id)}"` : '');
const CAL = '<svg class="mv-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
// the betting line stays on the game page; the hero keeps only the why-watch reasons
const notOdds = (r) => !/^(spread|o\/u|over\/under|line|moneyline)\b/i.test(String(r || ''));
const rankTag = (t) => (t && t.rank ? `<em class="sp-rk">${esc(t.rank)}</em>` : '');

// ---- data, kept between visits and read ahead from the Media hub
let WEEK = null; let weekFlight = null;
let RANK = null; let rankFlight = null;
let MINE = null; let mineFlight = null; // { at, favs: [{ league, id }], games: [their next games] }
function fetchWeek() {
  if (!weekFlight) weekFlight = getJ(`${API}/week`).then((d) => { WEEK = { at: Date.now(), d }; return d; }).finally(() => { weekFlight = null; });
  return weekFlight;
}
function fetchRank() {
  if (!rankFlight) rankFlight = getJ(`${API}/rankings`).then((d) => { RANK = { at: Date.now(), d }; return d; }).finally(() => { rankFlight = null; });
  return rankFlight;
}
function fetchMine() {
  if (!mineFlight) {
    mineFlight = getJ(`${API}/myteams`).then((d) => {
      const teams = ((d && d.teams) || []).filter((t) => t && t.team && t.team.id);
      MINE = { at: Date.now(), favs: teams.map((t) => ({ league: t.league, id: String(t.team.id) })), games: teams.map((t) => t.game).filter((g) => g && g.id && g.home && g.away) };
      return MINE;
    }).finally(() => { mineFlight = null; });
  }
  return mineFlight;
}
const favs = () => (MINE ? MINE.favs : []);
export function prefetchSports() {
  if (!MINE || Date.now() - MINE.at > 10 * 60e3) fetchMine().catch(() => {});
  if (!WEEK || Date.now() - WEEK.at > 60e3) fetchWeek().catch(() => {});
  if (!RANK || Date.now() - RANK.at > 30 * 60e3) fetchRank().catch(() => {});
}


// ---- markup
function status(g, { long = false } = {}) {
  if (isLive(g)) return `<span class="sp-st live"><span class="sp-live-pill"><i></i>LIVE</span>${esc(liveClock(g))}</span>`;
  if (isFinal(g)) return `<span class="sp-st fin">${finalText(g)}</span>`;
  if (/postpon|cancel|delay/i.test(g.statusName || '')) return `<span class="sp-st">${esc(g.detail || 'Postponed')}</span>`;
  return `<span class="sp-st">${esc(dayLabel(g.date, long))} · ${esc(timeOf(g.date))}</span>`;
}
const scoreOf = (t) => (t && t.score != null ? String(t.score) : '0');
// NFL teams go by nickname (Bills), college teams by school (Georgia)
const shortName = (g, t) => (g.league === 'nfl' ? (t.mascot || t.name || t.abbr) : (t.location || t.name || t.abbr));
const STAR = '<svg class="sp-star" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 2.8 2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>';
// A game card: one line per team (logo, name and record, score), like a scoreboard, so nothing ever sits on top of anything else.
function cardHtml(g, { tier = false } = {}) {
  const showScore = isLive(g) || isFinal(g);
  const fin = isFinal(g);
  const side = (t) => `<span class="sp-c-t${fin && t.winner ? ' win' : ''}${favs().some((f) => f.league === g.league && f.id === String(t.id)) ? ' mine' : ''}">${logoImg(t, 'sp-c-logo')}<span class="sp-c-nm">${rankTag(t)}<b>${esc(shortName(g, t))}</b><small>${esc(t.record || '')}</small></span>${showScore ? `<strong class="sp-c-sc">${esc(scoreOf(t))}</strong>` : ''}</span>`;
  const top = tier && TIER[g.tier] ? `<span class="sp-tier ${esc(g.tier)}">${TIER[g.tier]}</span>` : `<span class="sp-lg">${leagueName(g)}</span>`;
  return `<button type="button" class="sp-mc${isLive(g) ? ' live' : ''}${fin ? ' fin' : ''}" data-game="${esc(keyOf(g))}" style="${colors(g)}" aria-label="${esc(g.name)}">
    <span class="sp-c-top">${top}${g.rivalry ? `<span class="sp-c-note">${esc(g.rivalry)}</span>` : ''}</span>
    <span class="sp-c-rows">${side(g.away)}${side(g.home)}</span>
    <span class="sp-c-foot">${status(g)}${net(g) ? `<span class="sp-net">${esc(net(g))}</span>` : ''}</span>
  </button>`;
}
function heroHtml(g, fav = false) {
  if (!g) return '';
  const showScore = isLive(g) || isFinal(g);
  const team = (t, side) => `<div class="sp-h-team ${side}"><span class="sp-tl"${teamAttr(g.league, t)}>${logoImg(t, 'sp-h-logo')}</span><div class="sp-h-nm sp-tl"${teamAttr(g.league, t)}>${rankTag(t)}<small>${esc(t.location || '')}</small><b${nameLen(t) > 8 ? ' class="long"' : ''}>${esc(t.mascot || t.name || t.abbr)}</b><i>${esc(t.record || '')}</i></div></div>`;
  const mid = showScore
    ? `<div class="sp-h-mid"><div class="sp-h-score">${esc(scoreOf(g.away))}<span>–</span>${esc(scoreOf(g.home))}</div>${status(g)}${isLive(g) && g.situation && g.situation.down ? `<small>${esc(g.situation.down)}</small>` : ''}</div>`
    : `<div class="sp-h-mid"><div class="sp-h-day">${esc(dayLabel(g.date, true))}</div><div class="sp-h-time">${esc(timeOf(g.date))}</div>${net(g) ? `<span class="sp-net lg">${esc(net(g))}</span>` : ''}</div>`;
  const reasons = (g.reasons || []).filter(notOdds).slice(0, 4).map((r) => `<span>${esc(r)}</span>`).join('');
  const kick = [fav ? `<b class="sp-tier mine">${STAR}Your Team</b>` : '', TIER[g.tier] && !isFinal(g) ? `<b class="sp-tier ${esc(g.tier)}">${TIER[g.tier]}</b>` : '', esc(leagueName(g)), g.league === 'nfl' && g.wk ? `Week ${esc(g.wk)}` : '', g.rivalry ? esc(g.rivalry) : (g.note ? esc(g.note) : '')].filter(Boolean).join('<i class="ml-sep"></i>');
  return `<section class="sp-hero${fav ? ' fav' : ''}" data-game="${esc(keyOf(g))}" style="${colors(g)}">
    <span class="sp-h-bg" aria-hidden="true">${logoImg(g.away, 'sp-h-wm a')}${logoImg(g.home, 'sp-h-wm h')}</span>
    <div class="sp-h-body">
      <div class="sp-h-kick">${kick}</div>
      <div class="sp-h-match">${team(g.away, 'a')}${mid}${team(g.home, 'h')}</div>
      ${reasons ? `<div class="sp-pills">${reasons}</div>` : ''}
      <div class="sp-h-acts"><button type="button" class="ml-btn pri" data-game="${esc(keyOf(g))}">${ic('play')}<span>${isFinal(g) ? 'Game Info' : 'Watch'}</span></button></div>
    </div>
  </section>`;
}
function railHtml(title, games, opts = {}) {
  if (!games.length) return '';
  return `<section class="ml-row sp-row${opts.live ? ' live' : ''}"><header><h3>${opts.live ? '<span class="sp-live-dot"></span>' : ''}${esc(title)}</h3>${opts.all ? `<button type="button" class="ml-see" data-sched-open>Full Schedule${ic('chev')}</button>` : ''}</header>
    <div class="ml-cards">${games.map((g) => cardHtml(g, opts)).join('')}</div></section>`;
}
function rankRows(list, kind, n = 10, league = kind === 'nfl' ? 'nfl' : 'cfb') {
  return list.slice(0, n).map((x) => {
    const t = kind === 'nfl' ? x : x.team;
    const rank = kind === 'nfl' ? x.power : x.rank;
    const tr = kind === 'nfl' ? (x.streak || '') : (x.trend && x.trend !== '-' ? x.trend : '');
    const cls = kind === 'nfl' ? (/^W/.test(tr) ? 'up' : /^L/.test(tr) ? 'down' : '') : (/^\+/.test(tr) ? 'up' : /^-/.test(tr) ? 'down' : '');
    return `<li class="sp-rrow"${teamAttr(league, t)}><span class="sp-rn">${esc(rank)}</span>${logoImg(t, 'sp-rlogo')}<span class="sp-rt"><b>${esc(kind === 'nfl' ? `${t.name || t.abbr}` : (t.location || t.name))}</b></span><span class="sp-rrec">${esc(x.record || '')}</span><span class="sp-rtr ${cls}">${esc(tr)}</span></li>`;
  }).join('');
}
const POLLS = { ap: 'CFB AP Top 25', cfp: 'College Football Playoff', coaches: 'CFB Coaches Poll', nfl: 'NFL Power Rankings', mbb: 'MBB AP Top 25', mbbc: 'MBB Coaches Poll' };
const pollLeague = (k) => (k === 'nfl' ? 'nfl' : k === 'mbb' || k === 'mbbc' ? 'mbb' : 'cfb');
function pollList(r, k) {
  if (!r) return [];
  if (k === 'nfl') return (r.nfl && r.nfl.teams) || [];
  if (k === 'mbb' || k === 'mbbc') { const p = r.mbb && r.mbb[k === 'mbb' ? 'ap' : 'coaches']; return (p && p.ranks) || []; }
  return (r.cfb && r.cfb[k] && r.cfb[k].ranks) || [];
}
function rankPanels(r, lg) {
  if (!r) return '';
  const cfpOn = pollList(r, 'cfp').length > 0;
  const keys = lg === 'nfl' ? [['nfl', 0], ['nfl', 10]] : lg === 'cfb' ? [[cfpOn ? 'cfp' : 'ap', 0], [cfpOn ? 'ap' : 'coaches', 0]] : lg === 'mbb' ? [['mbb', 0], ['mbb', 10]] : [['nfl', 0], [cfpOn ? 'cfp' : 'ap', 0], ['mbb', 0]];
  const panels = keys.map(([k, from]) => {
    const list = pollList(r, k).slice(from);
    if (!list.length) return '';
    return `<div class="sp-rpanel"><h4>${esc(from ? `${POLLS[k]} · ${from + 1}–${from + 10}` : POLLS[k])}</h4><ol>${rankRows(list, k === 'nfl' ? 'nfl' : 'cfb', 10, pollLeague(k))}</ol></div>`;
  }).join('');
  if (!panels) return '';
  return `<section class="sp-rank"><header><h3>Rankings</h3><button type="button" class="ml-see" data-rankings="${lg === 'nfl' ? 'nfl' : lg === 'mbb' ? 'mbb' : cfpOn ? 'cfp' : 'ap'}">Full Rankings${ic('chev')}</button></header><div class="sp-rpanels${keys.length > 2 ? ' three' : ''}">${panels}</div></section>`;
}
function headHtml(lg) {
  const seg = [['all', 'All'], ['nfl', 'NFL'], ['cfb', 'CFB'], ['mbb', 'MBB']].map(([k, l]) => `<button type="button" data-lg="${k}"${k === lg ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"'}>${l}</button>`).join('');
  return `<header class="ml-head sp-head"><h1>${backBtn(ic)}<span>Sports</span></h1><div class="ml-head-btns"><button type="button" class="ml-round" data-sched-open aria-label="Schedule">${CAL}</button><nav class="sp-seg" aria-label="League">${seg}</nav></div></header>`;
}
function landingHtml(d, r, lg) {
  const s = sections(d, lg, favs(), MINE ? MINE.games : []);
  const nothingLive = !s.live.length && s.count ? `<p class="sp-quiet">${ic('tv')}<span>Nothing live right now${s.next ? ` · next up ${esc(s.next.away.abbr)} @ ${esc(s.next.home.abbr)}, ${esc(dayLabel(s.next.date))} ${esc(timeOf(s.next.date))}` : ''}</span></p>` : '';
  const body = s.count ? `${heroHtml(s.hero, s.fav)}
      <div class="sp-rows">${nothingLive}
        ${railHtml('Live Now', s.live, { live: true })}
        ${railHtml('Hot Games', s.hot.filter((g) => !isLive(g)), { tier: true })}
        ${railHtml('This Week', s.week, { all: true })}
        ${rankPanels(r, lg)}
      </div>` : `<div class="sp-rows top"><p class="mv-none">${esc(noGames(lg))}</p>${rankPanels(r, lg)}</div>`;
  return `<div class="mv-page ml-landing sp-landing${s.count ? '' : ' no-hero'}">${headHtml(lg)}${body}</div>`;
}

// ---- a game
function lastFor(g) { try { const m = JSON.parse(lsGet(LS.last, '{}')); return (m && m[keyOf(g)]) || ''; } catch { return ''; } }
function rememberCh(g, num) {
  let m = {}; try { m = JSON.parse(lsGet(LS.last, '{}')) || {}; } catch { m = {}; }
  m[keyOf(g)] = String(num);
  const keys = Object.keys(m); if (keys.length > 40) for (const k of keys.slice(0, keys.length - 40)) delete m[k];
  lsSet(LS.last, JSON.stringify(m));
}
// The game's channels, best first (the one used last time for this game leads).
const chanList = (g, info) => orderChannels((info && info.channels) || (g.iptv && g.iptv.channels) || [], lastFor(g));
// Live TV's bar along the foot of the page: the best channel named above Watch (this tablet), Watch on TV (the room picker) and More
// (the other channels on Live TV's Other feeds card).
function barHtml(g, info) {
  const list = chanList(g, info);
  const bell = g.state === 'pre' && !/postpon|cancel/i.test(g.statusName || '') ? remindBtn(`game:${keyOf(g)}`) : '';
  if (!list.length) {
    const n = net(g);
    return `<p class="sp-none">${(g.broadcasts || []).some((b) => b.streaming) ? `Streaming only${n ? ` on ${esc(n)}` : ''}: no TV channel carries this game yet.` : `No channel found for this game yet${n ? ` (${esc(n)})` : ''}. It usually appears closer to kickoff.`}</p>${bell ? `<div class="tv-acts">${bell}</div>` : ''}`;
  }
  const best = list[0];
  const lastUsed = String(best.number) === String(lastFor(g));
  return `<div class="sp-best"><em class="sp-tag${lastUsed ? '' : ' best'}">${lastUsed ? 'Last used' : 'Best'}</em><span>Ch ${esc(best.number)} · ${esc(chanName(best.name))}</span></div>
    <div class="tv-acts"><button type="button" class="tv-watch" data-watch>${ic('play')}<span>Watch</span></button><button type="button" class="tv-btn" data-ontv>${ic('tv')}<span>Watch on TV</span></button>${list.length > 1 ? '<button type="button" class="tv-btn" data-morech>More</button>' : ''}${bell}</div>`;
}
function openMore() {
  const g = S.cur; if (!g) return;
  const rest = chanList(g, S.info).slice(1, 24);
  if (!rest.length) return;
  closeLayer();
  const row = (c) => `<button type="button" class="tv-row sm" data-ch="${esc(c.number)}" data-chname="${esc(chanName(c.name))}"><span class="tv-num">${esc(c.number)}</span><span class="tv-rt"><b>${esc(chanName(c.name))}${c.confirmed ? ' <em>In guide</em>' : ''}</b><span>${esc([c.label, c.why].filter(Boolean).join(' · '))}</span></span><span class="tv-pl">${ic('play')}</span></button>`;
  S.page.querySelector('.sp-game').insertAdjacentHTML('beforeend', `<div class="tv-lay sp-lay" data-lay><div class="tv-card tv-feeds"><b class="tv-ct2">Other channels</b><div class="tv-feeds-list">${rest.map(row).join('')}</div></div></div>`);
}
function closeLayer() { const l = S && S.page.querySelector('[data-lay]'); if (l) l.remove(); }
function matchHtml(g) {
  const showScore = isLive(g) || isFinal(g);
  const team = (t, side) => `<div class="sp-g-team ${side}${isFinal(g) && t.winner ? ' win' : ''}"><span class="sp-tl"${teamAttr(g.league, t)}>${logoImg(t, 'sp-g-logo')}</span><div class="sp-g-nm sp-tl"${teamAttr(g.league, t)}>${rankTag(t)}<small>${esc(t.location || '')}</small><b${nameLen(t) > 8 ? ' class="long"' : ''}>${esc(t.mascot || t.name || t.abbr)}</b><i>${esc([t.record, t.division || '', t.streak || ''].filter(Boolean).join(' · '))}</i></div></div>`;
  const mid = showScore
    ? `<div class="sp-g-mid"><div class="sp-h-score">${esc(scoreOf(g.away))}<span>–</span>${esc(scoreOf(g.home))}</div>${status(g, { long: true })}${isLive(g) && g.situation && g.situation.down ? `<small>${esc(g.situation.down)}${g.situation.redZone ? ' · Red zone' : ''}</small>` : ''}</div>`
    : `<div class="sp-g-mid"><div class="sp-h-day">${esc(dayLabel(g.date, true))}</div><div class="sp-h-time">${esc(timeOf(g.date))}</div>${net(g) ? `<span class="sp-net lg">${esc(net(g))}</span>` : ''}</div>`;
  return `${team(g.away, 'a')}${mid}${team(g.home, 'h')}`;
}
function gameHtml(g, info) {
  const facts = [
    g.venue && g.venue.name ? `${g.venue.name}${g.venue.city ? ` · ${g.venue.city}${g.venue.state ? `, ${g.venue.state}` : ''}` : ''}` : '',
    g.weather && g.weather.temp != null && !(g.venue && g.venue.indoor) ? `${g.weather.temp}° ${g.weather.text || ''}`.trim() : (g.venue && g.venue.indoor ? 'Indoors' : ''),
    g.odds && g.odds.details ? `${g.odds.details}${g.odds.overUnder ? ` · O/U ${g.odds.overUnder}` : ''}` : '',
  ].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('');
  const reasons = (g.reasons || []).filter(notOdds).slice(0, 5).map((r) => `<span>${esc(r)}</span>`).join(''); // the line is in the facts below
  const kick = [TIER[g.tier] && !isFinal(g) ? `<b class="sp-tier ${esc(g.tier)}">${TIER[g.tier]}</b>` : '', esc(leagueName(g)), g.league === 'nfl' && g.wk ? `Week ${esc(g.wk)}` : (g.conference ? esc(g.conference) : ''), g.rivalry ? esc(g.rivalry) : (g.note ? esc(g.note) : '')].filter(Boolean).join('<i class="ml-sep"></i>');
  return `<div class="mv-page sp-game" style="${colors(g)}">
    <span class="sp-g-bg" aria-hidden="true">${logoImg(g.away, 'sp-h-wm a')}${logoImg(g.home, 'sp-h-wm h')}</span>
    <button type="button" class="mv-round sp-back" data-back aria-label="Back">${ic('back')}</button>
    <div class="sp-g-scroll">
      <div class="sp-g-kick">${kick}</div>
      <div class="sp-g-match" data-match>${matchHtml(g)}</div>
      ${reasons ? `<div class="sp-pills">${reasons}</div>` : ''}
      ${facts ? `<div class="sp-g-facts">${facts}</div>` : ''}
    </div>
    <div class="tv-dt-bar sp-g-bar" data-chans>${barHtml(g, info)}</div>
  </div>`;
}

// ---- rankings page
function rankingsHtml(r, k) {
  // tabs: the polls of the league being looked at (CFB: CFP / AP / Coaches; MBB: AP / Coaches; NFL: one list)
  const tabs = Object.entries(POLLS).filter(([key]) => pollLeague(key) === pollLeague(k) && pollList(r, key).length).map(([key, l]) => `<button type="button" data-poll="${key}"${key === k ? ' class="on"' : ''}>${esc(key === 'nfl' ? 'NFL' : l.replace('College Football Playoff', 'CFP').replace(/^(CFB|MBB) /, ''))}</button>`).join('');
  const list = pollList(r, k);
  const half = Math.ceil(list.length / 2);
  const col = (part, from) => `<ol class="sp-rlist" start="${from + 1}">${rankRows(part, k === 'nfl' ? 'nfl' : 'cfb', part.length, pollLeague(k))}</ol>`;
  const mp = pollLeague(k) === 'mbb' && r.mbb ? r.mbb[k === 'mbb' ? 'ap' : 'coaches'] : null;
  const head = k === 'nfl' ? 'Power order by record and point differential' : mp ? `Men's college basketball${/Week \d+/.test(mp.headline || '') ? ` · ${(mp.headline || '').match(/Week \d+/)[0]}` : ''}` : ((r.cfb && r.cfb[k] && r.cfb[k].headline) || '');
  return `<div class="mv-page sp-ranks">
    <header class="mv-head sp-rhead"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button><h1><span>Rankings</span></h1></div><nav class="mv-sorts">${tabs}</nav></header>
    <p class="sp-rsub">${esc(head)}</p>
    <div class="sp-rcols">${col(list.slice(0, half), 0)}${col(list.slice(half), half)}</div>
  </div>`;
}

// ---- the schedule: every game of a week (this league filter), by day, with earlier and later weeks
const WEEKS = new Map(); // offset -> { at, d }
async function weekAt(offset) {
  if (offset === 0) { if (!WEEK) await fetchWeek(); return WEEK.d; }
  const c = WEEKS.get(offset);
  if (c && Date.now() - c.at < 5 * 60e3) return c.d;
  const d = await getJ(`${API}/week?offset=${offset}`);
  WEEKS.set(offset, { at: Date.now(), d });
  return d;
}
const MD = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const DAYH = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
function weekTitle(d, lg) {
  const one = (L) => { const w = d && d[L]; return w && !w.error ? `${LG_SHORT[L]} ${w.label || ''}`.trim() + (w.detail ? ` · ${w.detail}` : '') : ''; };
  if (LG_SHORT[lg]) return one(lg);
  return LEAGUES.map(one).filter(Boolean).join('   |   ');
}
function schedRow(g) {
  const show = isLive(g) || isFinal(g);
  const side = (t) => `<span class="sp-s-t${isFinal(g) && t.winner ? ' win' : ''}">${logoImg(t, 'sp-s-logo')}<b>${esc(shortName(g, t))}</b>${rankTag(t)}${show ? `<strong>${esc(scoreOf(t))}</strong>` : ''}</span>`;
  return `<button type="button" class="sp-srow${isLive(g) ? ' live' : ''}${isFinal(g) ? ' fin' : ''}" data-game="${esc(keyOf(g))}">
    <span class="sp-s-when">${isLive(g) ? status(g) : isFinal(g) ? `<span class="sp-st fin">${finalText(g)}</span>` : esc(g.timeValid === false ? 'TBD' : timeOf(g.date))}</span>
    ${side(g.away)}<i class="sp-s-at">${show ? '' : '@'}</i>${side(g.home)}
    <span class="sp-s-net">${g.league !== 'nfl' && S.lg === 'all' ? `<em class="sp-lg">${esc(leagueName(g))}</em>` : ''}${net(g) ? `<span class="sp-net">${esc(net(g))}</span>` : ''}</span></button>`;
}
function scheduleHtml(d, lg, offset) {
  const games = allGames(d).filter((g) => lg === 'all' || g.league === lg).sort((a, b) => new Date(a.date) - new Date(b.date));
  const days = [];
  for (const g of games) { const k = new Date(g.date).toDateString(); const last = days[days.length - 1]; if (last && last.k === k) last.g.push(g); else days.push({ k, d: new Date(g.date), g: [g] }); }
  const L = lg === 'all' ? LEAGUES : [lg];
  const prev = L.some((x) => d[x] && String(d[x].hasPrev) !== 'false');
  const next = L.some((x) => d[x] && String(d[x].hasNext) !== 'false');
  return `<div class="mv-page sp-sched">
    <header class="mv-head sp-shead"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button><h1><span>Schedule</span></h1></div>
      <nav class="sp-wnav"><button type="button" class="mv-round" data-wk="${offset - 1}"${prev ? '' : ' disabled'} aria-label="Earlier week">${ic('back')}</button><span>${offset === 0 ? 'This Week' : offset === 1 ? 'Next Week' : offset === -1 ? 'Last Week' : esc(weekTitle(d, lg === 'all' ? 'nfl' : lg).split(' · ')[0])}</span><button type="button" class="mv-round sp-fwd" data-wk="${offset + 1}"${next ? '' : ' disabled'} aria-label="Later week">${ic('back')}</button></nav></header>
    <p class="sp-rsub">${esc(weekTitle(d, lg))}</p>
    <div class="sp-slist">${days.map((x) => `<section class="sp-sday"><h3>${esc(DAYH.format(x.d))}</h3>${x.g.map(schedRow).join('')}</section>`).join('') || `<p class="mv-none">${esc(noGames(lg))}</p>`}</div>
  </div>`;
}
async function showSchedule(offset = 0) {
  setView('sched'); setFull(false);
  S.back = () => showSchedule(offset); S.schedOff = offset;
  S.page.innerHTML = '<div class="mv-page sp-sched"><div class="sp-skel"><i></i><i></i></div></div>';
  let d; try { d = await weekAt(offset); } catch { if (S && S.view === 'sched') S.page.innerHTML = `<div class="mv-page sp-sched"><header class="mv-head"><div class="mv-head-l"><button type="button" class="mv-round" data-back aria-label="Back">${ic('back')}</button><h1><span>Schedule</span></h1></div></header><p class="mv-none">Couldn't load that week</p></div>`; return; }
  if (!S || S.view !== 'sched' || S.schedOff !== offset) return;
  for (const g of allGames(d)) EXTRA.set(keyOf(g), g);
  S.page.innerHTML = scheduleHtml(d, S.lg, offset);
}

// ---- a team: record and standing, the next (or live) game, then the whole season
const TEAMS = new Map(); // league:id -> { at, d }
const EXTRA = new Map(); // games opened from a schedule, by key
function teamColor(league, id) {
  for (const g of [...(WEEK ? allGames(WEEK.d) : []), ...EXTRA.values()]) for (const t of [g.home, g.away]) if (g.league === league && t && String(t.id) === String(id) && t.color) return rgb(t.color);
  return '60,90,140';
}
function teamSchedRow(league, g) {
  const op = g.opponent || {}; const ha = g.neutral ? 'vs' : g.home ? 'vs' : 'at';
  let res;
  if (g.state === 'post') res = `<b class="${g.win ? 'w' : 'l'}">${g.win ? 'W' : g.loss ? 'L' : 'T'} ${esc(g.us ?? '')}–${esc(g.them ?? '')}</b><small>Final</small>`;
  else if (g.state === 'in') res = `<b class="lv">${esc(g.us ?? 0)}–${esc(g.them ?? 0)}</b><small>${esc(g.detail || 'Live')}</small>`;
  else res = `<b>${esc(g.timeValid === false ? 'TBD' : timeOf(g.date))}</b><small>${esc(((g.broadcasts || [])[0] || {}).name || '')}</small>`;
  return `<button type="button" class="sp-trow${g.state === 'post' ? ' fin' : ''}${g.state === 'in' ? ' live' : ''}" data-sched="${esc(league)}:${esc(g.id)}:${esc(g.seasontype || 2)}:${esc(g.week || 0)}">
    <span class="sp-t-wk">${league === 'mbb' ? `${esc(MD.format(new Date(g.date)))}<small>${esc(WD_SHORT.format(new Date(g.date)))}</small>` : `${g.week && league === 'nfl' ? `Wk ${esc(g.week)}` : esc(g.weekText || '')}<small>${esc(WD_SHORT.format(new Date(g.date)))} ${esc(MD.format(new Date(g.date)))}</small>`}</span>
    <span class="sp-tl"${teamAttr(league, op)}>${logoImg(op, 'sp-t-ologo')}</span>
    <span class="sp-t-op"><b>${ha} ${op.rank ? `<em class="sp-rk">${esc(op.rank)}</em> ` : ''}${esc(op.full || op.name || 'TBD')}</b>${g.note ? `<small>${esc(g.note)}</small>` : ''}</span>
    <span class="sp-t-res">${res}</span></button>`;
}
const WD_SHORT = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
function teamHtml(league, id, d) {
  const T = (d && d.team) || {};
  const games = (d && d.games) || [];
  const nx = games.find((x) => x.state === 'in') || games.find((x) => x.state === 'pre');
  const rows = []; let lastWeek = null;
  for (const g of games) {
    if (league === 'nfl' && d.byeWeek && lastWeek != null && g.week > lastWeek + 1) rows.push(`<div class="sp-trow bye"><span class="sp-t-wk">Wk ${lastWeek + 1}</span><span class="sp-t-op"><b>Bye week</b></span></div>`);
    lastWeek = g.week;
    rows.push(teamSchedRow(league, g));
  }
  const meta = [T.rank ? `#${T.rank}` : '', T.record, T.standing].filter(Boolean).join(' · ');
  let next = '';
  if (nx) {
    const op = nx.opponent || {}; const ch = nx.iptv && !nx.iptv.streamingOnly ? (nx.iptv.primary || (nx.iptv.channels || [])[0]) : null;
    const when = nx.state === 'in' ? `<span class="sp-st live"><span class="sp-live-pill"><i></i>LIVE</span>${esc(nx.detail || '')}</span>` : `${esc(dayLabel(nx.date, true))}, ${esc(MD.format(new Date(nx.date)))} · ${esc(nx.timeValid === false ? 'TBD' : timeOf(nx.date))}`;
    next = `<button type="button" class="sp-tnext" data-sched="${esc(league)}:${esc(nx.id)}:${esc(nx.seasontype || 2)}:${esc(nx.week || 0)}">
      <span class="sp-tn-h">${nx.state === 'in' ? 'Playing now' : 'Next game'}</span>
      <span class="sp-tn-m">${logoImg(op, 'sp-tn-logo')}<span class="sp-tn-t"><b>${nx.neutral ? 'vs' : nx.home ? 'vs' : 'at'} ${esc(op.full || op.name || 'TBD')}</b><span>${when}</span><small>${esc([((nx.broadcasts || [])[0] || {}).name, ch ? `Ch ${ch.number}` : ''].filter(Boolean).join(' · '))}</small></span><i class="sp-ch-go">${ic('play')}</i></span></button>`;
  }
  return `<div class="mv-page sp-team" style="--h:${teamColor(league, id)}">
    <span class="sp-t-bg" aria-hidden="true">${logoImg(T, 'sp-t-wm')}</span>
    <button type="button" class="mv-round sp-back" data-back aria-label="Back">${ic('back')}</button>
    <div class="sp-t-scroll">
      <header class="sp-t-head">${logoImg(T, 'sp-t-logo')}<div><small>${esc(LG_LONG[league] || 'NFL')}</small><h1>${esc(T.full || T.name || '')}</h1><span>${esc(meta)}</span></div></header>
      ${next}
      <h3 class="sp-t-h3">Season schedule</h3>
      <div class="sp-tlist">${rows.join('') || '<p class="mv-none">No games found</p>'}</div>
    </div>
  </div>`;
}
async function showTeam(league, id) {
  setView('team'); setFull(true);
  S.back = () => showTeam(league, id);
  const key = `${league}:${id}`; S.teamKey = key;
  const c = TEAMS.get(key);
  if (c) S.page.innerHTML = teamHtml(league, id, c.d);
  else S.page.innerHTML = `<div class="mv-page sp-team"><button type="button" class="mv-round sp-back" data-back aria-label="Back">${ic('back')}</button><div class="sp-skel"><i class="h"></i><i></i><i></i></div></div>`;
  if (c && Date.now() - c.at < 10 * 60e3) return;
  try {
    const d = await getJ(`${API}/team/${league}/${encodeURIComponent(id)}`);
    TEAMS.set(key, { at: Date.now(), d });
    if (S && S.view === 'team' && S.teamKey === key) S.page.innerHTML = teamHtml(league, id, d);
  } catch { if (!c && S && S.view === 'team' && S.teamKey === key) toast("Couldn't load that team", 'err'); }
}
// a game from a team's schedule: this week's copy if we have it, else Game Day's full record of it
async function openScheduled(league, id, st, wk) {
  const key = `${league}:${id}`;
  if (!findGame(key)) {
    try { const g = await getJ(`${API}/gamefull/${league}/${encodeURIComponent(id)}?st=${encodeURIComponent(st)}&wk=${encodeURIComponent(wk)}`); if (g && g.id) EXTRA.set(key, { st: Number(st), wk: Number(wk), ...g }); } catch { /* below */ }
  }
  return go(() => showGame(key));
}
// Back retraces: every page opened from a page other than the landing remembers where it came from
function go(fn) { if (S.view && S.view !== 'landing' && S.back) S.hist.push(S.back); return fn(); }

// ---- rooms (Game Day's TiviMate rooms, on the same room photos as Movies)
async function sportsRooms() {
  const [raw, imgs] = await Promise.all([getJ(`${API}/rooms`).catch(() => null), getJ('/api/room-images').catch(() => null)]);
  if (imgs && imgs.images) setRoomImages(imgs.images);
  return ((raw && raw.rooms) || []).filter((r) => r && r.id && r.name).map((r) => ({ id: String(r.id), name: r.name, photo: roomPhotoUrl({ key: slug(r.name), name: r.name }), line: 'Live TV' })); // v2.9.254: not the app's name or the TV's address
}

// ---- the page
let S = null;
function setFull(on) { document.documentElement.classList.toggle('mv-full', !!on); }
function setView(v) {
  S.view = v;
  const root = S.main.querySelector('.mv-root');
  if (root) root.classList.toggle('on-land', v === 'landing');
  if (v === 'landing') S.page.innerHTML = '';
}
function toast(text, kind = '') {
  if (!S) return;
  let t = S.main.querySelector('.mv-toast');
  if (!t) { t = document.createElement('div'); t.className = 'mv-toast'; S.main.appendChild(t); }
  t.textContent = text; t.dataset.k = kind; t.classList.add('in');
  clearTimeout(S.toastT); S.toastT = setTimeout(() => t.classList.remove('in'), 3000);
}
function paintLanding() {
  if (!S || !WEEK) return;
  const sig = JSON.stringify([WEEK.d.generatedAt, allGames(WEEK.d).map((g) => [g.id, g.state, g.home.score, g.away.score, g.clock, g.period, g.tier]), RANK ? RANK.at : 0, MINE ? MINE.at : 0, S.lg]);
  if (S.landSig === sig) return;
  const pg = S.land.querySelector('.sp-landing'); const top = pg ? pg.scrollTop : 0;
  const rails = pg ? [...pg.querySelectorAll('.ml-cards')].map((x) => x.scrollLeft) : [];
  S.landSig = sig;
  S.land.innerHTML = landingHtml(WEEK.d, RANK && RANK.d, S.lg);
  const np = S.land.querySelector('.sp-landing');
  if (np && top) np.scrollTop = top;
  if (np) np.querySelectorAll('.ml-cards').forEach((x, i) => { if (rails[i]) x.scrollLeft = rails[i]; });
}
async function showLanding() {
  setView('landing'); setFull(false); S.cur = null; S.hist = []; S.back = null;
  if (WEEK) paintLanding();
  else S.land.innerHTML = `<div class="mv-page ml-landing sp-landing">${headHtml(S.lg)}<div class="sp-skel"><i class="h"></i><i></i><i></i><i></i></div></div>`;
  if (!RANK) fetchRank().then(() => paintLanding()).catch(() => {});
  if (!MINE || Date.now() - MINE.at > 10 * 60e3) fetchMine().then(() => paintLanding()).catch(() => {});
  if (!WEEK || Date.now() - WEEK.at > 30e3) {
    try { await Promise.all([fetchWeek(), MINE ? null : fetchMine().catch(() => {})]); paintLanding(); } catch { if (!WEEK && S) S.land.innerHTML = `<div class="mv-page ml-landing sp-landing no-hero">${headHtml(S.lg)}<p class="mv-none">Sports are unavailable right now</p></div>`; }
  }
}
function findGame(key) { return (WEEK && allGames(WEEK.d).find((g) => keyOf(g) === key)) || (MINE && MINE.games.find((g) => keyOf(g) === key)) || EXTRA.get(key) || null; }
async function showGame(key) {
  const g = findGame(key); if (!g) { toast("Couldn't open that game", 'err'); return; }
  S.cur = g; S.info = null;
  setView('game'); setFull(true);
  S.back = () => showGame(key);
  S.page.innerHTML = gameHtml(g, null);
  // the full channel list (every candidate, ranked) replaces the first three from the week list
  getJ(`${API}/channels/${g.league}/${encodeURIComponent(g.id)}?st=${encodeURIComponent(g.st || 2)}&wk=${encodeURIComponent(g.wk || 0)}`).then((info) => {
    if (!S || S.cur !== g || !info || !Array.isArray(info.channels)) return;
    S.info = info;
    const host = S.page.querySelector('[data-chans]'); if (host) host.innerHTML = barHtml(g, info);
  }).catch(() => {});
}
function showRankings(k) {
  if (!RANK) { fetchRank().then(() => { if (S && S.view === 'rankings') showRankings(k); }).catch(() => toast("Couldn't load rankings", 'err')); }
  setView('rankings'); setFull(false);
  S.back = () => showRankings(k);
  S.poll = pollList(RANK && RANK.d, k).length ? k : 'ap';
  S.page.innerHTML = RANK ? rankingsHtml(RANK.d, S.poll) : '<div class="mv-page sp-ranks"><div class="sp-skel"><i></i></div></div>';
}
function closeModal() { const m = S && S.page.querySelector('[data-modal]'); if (m) m.remove(); }
function goBack() {
  if (S.page.querySelector('[data-pl]')) return; // the player closes itself
  if (S.page.querySelector('[data-modal]')) return S.sending ? undefined : closeModal();
  if (S.page.querySelector('[data-lay]')) return closeLayer();
  if (S.view !== 'landing') { const prev = S.hist.pop(); return prev ? prev() : showLanding(); }
  if (S.exit) { const exit = S.exit; unmountSports(); return exit(); }
  return undefined;
}
// tablet: false is Watch on TV (rooms only); a channel from More offers This Tablet too
async function openWhere(num, name, { tablet = true } = {}) {
  const g = S.cur; if (!g) return;
  const rooms = await sportsRooms();
  if (!S || S.cur !== g) return;
  if (!tablet && !rooms.length) { toast('No TV rooms found', 'err'); return; }
  const last = lsGet(LS.room, 'tablet');
  const known = rooms.some((r) => r.id === last);
  const sel = tablet ? (known ? last : 'tablet') : (known ? last : '');
  closeModal(); closeLayer();
  S.where = { num: String(num), name, rooms };
  S.page.insertAdjacentHTML('beforeend', whereHtml({ title: `${g.away.abbr} @ ${g.home.abbr}` }, rooms, sel, '', { tablet, suffix: ` · Ch ${num}` }));
  S.rooms = rooms;
}
function playOnTablet() {
  const g = S.cur; const w = S.where; if (!g || !w) return;
  lsSet(LS.room, 'tablet'); rememberCh(g, w.num);
  closeModal();
  openLivePlayer({ host: S.page, number: w.num, title: `${g.away.location || g.away.abbr} at ${g.home.location || g.home.abbr}`, channel: `Ch ${w.num} · ${w.name}`, ic, esc,
    onClose: () => { if (S && S.view === 'game') refreshChans(); } });
}
function refreshChans() { const host = S && S.cur && S.page.querySelector('[data-chans]'); if (host) host.innerHTML = barHtml(S.cur, S.info); }
async function playInRoom(roomId) {
  const g = S.cur; const w = S.where; const room = (S.rooms || []).find((r) => r.id === roomId);
  if (!g || !w || !room || S.sending) return;
  S.sending = true;
  const ok = await sendToRoom({
    room,
    onState: ({ state, text }) => { if (S && S.page.querySelector('.mv-room')) paintRoomIn(S.page, room.id, state, text); },
    post: async () => {
      const r = await fetch(`${API}/rooms/${encodeURIComponent(room.id)}/watch`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channelIndex: Number(w.num) }) });
      return r.json().catch(() => ({}));
    },
  });
  if (S) S.sending = false;
  if (ok) {
    lsSet(LS.room, room.id); rememberCh(g, w.num);
    setTimeout(() => { if (S && !S.sending && S.page.querySelector('[data-modal]')) { closeModal(); refreshChans(); } }, 1800);
  }
}
// Live scores: every minute while a game is live (Game Day's own refresh hint), every 5 minutes otherwise.
function schedule() {
  clearTimeout(S.pollT);
  const live = WEEK && allGames(WEEK.d).some(isLive);
  const sec = live ? Math.max(30, Number(WEEK.d.refreshSec) || 60) : 300;
  S.pollT = setTimeout(async () => {
    if (!S || !S.land.isConnected) { if (S) { clearTimeout(S.pollT); S = null; } return; }
    if (!document.hidden) {
      try {
        await fetchWeek();
        if (!S) return;
        paintLanding();
        if (S.view === 'game' && S.cur) { const g = findGame(keyOf(S.cur)); const m = S.page.querySelector('[data-match]'); if (g && m) { S.cur = g; m.innerHTML = matchHtml(g); } }
      } catch { /* the next round tries again */ }
    }
    if (S) schedule();
  }, sec * 1000);
}

function onClick(e) {
  if (S && e.target.matches('[data-lay]')) { closeLayer(); return; } // a tap outside the Other channels card
  const tm = S && !e.target.closest('[data-modal], [data-lay], [data-pl]') && e.target.closest('[data-team]');
  if (tm) { e.stopPropagation(); const [L, id] = tm.dataset.team.split(':'); go(() => showTeam(L, id)); return; }
  const t = e.target.closest('button, [data-game]');
  if (!t || !S) return;
  try {
    if (t.matches('[data-close]') || e.target.matches('[data-modal]')) return S.sending ? undefined : closeModal();
    if (t.matches('[data-room]')) return playInRoom(t.dataset.room);
    if (t.matches('[data-tablet]')) return playOnTablet();
    if (t.matches('[data-ch]')) return openWhere(t.dataset.ch, t.dataset.chname || '');
    if (t.matches('[data-morech]')) return openMore();
    if (t.matches('[data-remind]')) { toggleReminder({ key: t.dataset.remind, st: S.cur && S.cur.st, wk: S.cur && S.cur.wk }).then((r) => { if (!S) return; paintReminders(S.page); toast(r.text, r.err ? 'err' : ''); }); return undefined; }
    if (t.matches('[data-watch], [data-ontv]')) {
      const best = S.cur && chanList(S.cur, S.info)[0]; if (!best) return undefined;
      if (t.matches('[data-ontv]')) return openWhere(best.number, chanName(best.name), { tablet: false });
      S.where = { num: String(best.number), name: chanName(best.name), rooms: S.rooms || [] };
      return playOnTablet();
    }
    if (t.matches('[data-back]')) return goBack();
    if (t.matches('[data-lg]')) { if (S.lg !== t.dataset.lg) { S.lg = t.dataset.lg; lsSet(LS.lg, S.lg); paintLanding(); const pg = S.land.querySelector('.sp-landing'); if (pg) pg.scrollTop = 0; } return undefined; }
    if (t.matches('[data-sched-open]')) return go(() => showSchedule(0));
    if (t.matches('[data-wk]')) { const o = Number(t.dataset.wk); return Number.isFinite(o) ? showSchedule(o) : undefined; }
    if (t.matches('[data-sched]')) { const [L, id, st, wk] = t.dataset.sched.split(':'); return openScheduled(L, id, st, wk); }
    if (t.matches('[data-rankings]')) return go(() => showRankings(t.dataset.rankings));
    if (t.matches('[data-poll]')) return showRankings(t.dataset.poll);
    if (t.matches('[data-game]')) return go(() => showGame(t.dataset.game));
  } catch (err) { console.error(err); }
  return undefined;
}

// main: the shell's .cp-main. opts.exit: Back from the landing calls it (the Media hub passes itself).
export async function mountSports(main, opts = {}) {
  if (S) unmountSports();
  main.innerHTML = '<div class="mv-root sp-root"><div class="mv-land"></div><div class="mv-scroll"></div></div>';
  const lg = lsGet(LS.lg, 'all');
  S = { main, page: main.querySelector('.mv-scroll'), land: main.querySelector('.mv-land'), landSig: '', view: '', cur: null, info: null, lg: ['all', ...LEAGUES].includes(lg) ? lg : 'all', hist: [], back: null, toastT: 0, pollT: 0, exit: typeof opts.exit === 'function' ? opts.exit : null };
  document.documentElement.classList.add('mv-open');
  document.documentElement.classList.remove('mv-full');
  main.querySelector('.mv-root').addEventListener('click', onClick);
  loadReminders().then(() => { if (S) paintReminders(S.page); });
  await showLanding();
  if (S) schedule();
}
export function unmountSports() { if (S) clearTimeout(S.pollT); S = null; document.documentElement.classList.remove('mv-open', 'mv-full'); }
// Older entry points (Video Home) open the page in the shell's main area.
export function openSports() { const main = document.querySelector('.cp-main'); return main ? mountSports(main) : null; }

