'use strict';

// Next-game cards: pick the live or soonest upcoming game, hold a final for a few hours, and shape ESPN fields.
const { test } = require('node:test');
const { startStack, sse } = require('./helpers');
const assert = require('node:assert/strict');
const { pickNext, eventState, shortName, fmtWhen, broadcastsOf, venueOf, isLogoUrl, logoPath, logoOf, logoHref, logoCandidates, nflLogoFile, clockOf, HOLD_MS, GAME_MS, createGames, ttlFor, rankOf, oddsOf, situationOf, fmtDay, dateIsFar, IDLE_TTL, LIVE_TTL, PREP_TTL, POST_TTL, PREP_MS } = require('../lib/games');

const ev = (id, date, state, extra = {}) => ({
  id, date, name: extra.name || id,
  timeValid: extra.timeValid,
  competitions: [{
    status: { type: { state, completed: state === 'post', shortDetail: extra.shortDetail || (state === 'post' ? 'Final' : '') }, displayClock: extra.clock },
    competitors: extra.competitors || [
      { id: '33', homeAway: 'away', team: { id: '33', abbreviation: 'BAL', nickname: 'Ravens' } },
      { id: '34', homeAway: 'home', team: { id: '34', abbreviation: 'HOU', nickname: 'Texans' } },
    ],
    venue: extra.venue || { fullName: 'Reliant Stadium', address: { city: 'Houston', state: 'TX' } },
    broadcasts: extra.broadcasts || [{ media: { shortName: 'CBS' } }],
  }],
});

test('pickNext prefers a live game, then a recent final, then the next scheduled game', () => {
  const now = Date.parse('2026-11-23T23:16:00-05:00');
  const carolina = ev('car', '2026-11-22T18:00:00Z', 'post', { name: 'at Carolina' });
  const houston = ev('hou', '2026-11-29T18:00:00Z', 'pre', { name: 'at Houston' });
  const later = ev('pit', '2027-01-10T00:00:00Z', 'pre', { name: 'Steelers', timeValid: false });
  assert.equal(pickNext([carolina, houston, later], now).id, 'hou');

  const live = ev('live', '2026-11-23T20:00:00Z', 'in', { shortDetail: 'Q2 8:42' });
  assert.equal(pickNext([carolina, live, houston], now).id, 'live');

  const justEndedKick = new Date(now - (GAME_MS + 60 * 60 * 1000)).toISOString();
  const recent = ev('fin', justEndedKick, 'post');
  assert.equal(pickNext([recent, houston], now).id, 'fin');

  const oldKick = new Date(now - (GAME_MS + HOLD_MS + 60 * 1000)).toISOString();
  const old = ev('old', oldKick, 'post');
  assert.equal(pickNext([old, houston], now).id, 'hou');

  assert.equal(pickNext([old], now), null);
  assert.equal(eventState(houston), 'pre');
});

test('short names, venue, network, kickoff and logo allowlist', () => {
  assert.equal(shortName({ nickname: 'Ravens' }, '33'), 'Ravens');
  assert.equal(shortName({ nickname: 'Maryland', name: 'Terrapins' }, '120'), 'Terps');
  assert.equal(shortName({ nickname: 'Penn State' }, '213'), 'Penn State');
  const c = ev('hou', '2026-11-29T18:00:00Z', 'pre').competitions[0];
  assert.equal(venueOf(c), 'Reliant Stadium, Houston');
  assert.equal(broadcastsOf(c), 'CBS');
  const when = fmtWhen('2026-11-29T18:00:00Z');
  assert.equal(when.date, 'Sunday, November 29');
  assert.equal(when.time, '1:00 PM ET');
  assert.equal(fmtWhen('2027-01-10T00:00:00Z', false).time, '');
  assert.equal(clockOf({ status: { type: { shortDetail: 'Q2 8:42', state: 'in' } } }, 'in'), 'Q2 8:42');
  assert.equal(clockOf({ status: { type: { completed: true } } }, 'post'), 'Final');
  const ok = 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/bal.png';
  const bad = 'https://a.espncdn.com/guid/abc/logos/primary_logo_on_black_color.png';
  assert.equal(isLogoUrl(ok), true);
  assert.equal(isLogoUrl(bad), false);
  assert.equal(logoPath(ok), '/api/games/logo?u=' + encodeURIComponent(ok));
  assert.equal(logoPath(bad), '');
  assert.equal(nflLogoFile('BLT'), 'bal');
  assert.equal(nflLogoFile('BAL'), 'bal');
  assert.equal(nflLogoFile('HOU'), 'hou');
  assert.equal(logoHref('nfl', { abbreviation: 'BLT', id: '33' }), ok);
  assert.equal(logoHref('cfb', { id: '120', abbreviation: 'MD' }), 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/120.png');
  const guidOnly = { abbreviation: 'BAL', id: '33', logo: bad, logos: [{ href: bad, rel: ['full', 'dark'] }] };
  assert.equal(logoOf(guidOnly), '');
  assert.equal(logoOf(guidOnly, 'nfl'), ok);
  const fromBlt = logoCandidates({ u: 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/blt.png' });
  assert.equal(fromBlt[0], 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/blt.png');
  assert.ok(fromBlt.includes(ok));
  assert.ok(fromBlt.includes('https://a.espncdn.com/i/teamlogos/nfl/500/bal.png'));
  const fromAbbr = logoCandidates({ league: 'nfl', abbr: 'BLT', id: '33' });
  assert.deepEqual(fromAbbr, [ok, 'https://a.espncdn.com/i/teamlogos/nfl/500/bal.png']);
  const fromNcaa = logoCandidates({ league: 'cfb', id: '120' });
  assert.deepEqual(fromNcaa, [
    'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/120.png',
    'https://a.espncdn.com/i/teamlogos/ncaa/500/120.png',
  ]);
});

test('createGames shapes the next Ravens and Maryland cards from ESPN-like payloads', async () => {
  const ravensTeam = {
    team: {
      id: '33', abbreviation: 'BAL', nickname: 'Ravens', color: '29126f',
      standingSummary: '10th in American Football Conference',
      logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/bal.png', rel: ['full', 'dark'] }],
      record: { items: [{ type: 'total', summary: '4-7', stats: [
        { name: 'wins', value: 4 }, { name: 'losses', value: 7 }, { name: 'ties', value: 0 },
        { name: 'divisionWins', value: 0 }, { name: 'divisionLosses', value: 2 }, { name: 'divisionTies', value: 0 },
      ] }] },
    },
  };
  const houTeam = {
    team: {
      id: '34', abbreviation: 'HOU', nickname: 'Texans', color: '03202f',
      standingSummary: '9th in American Football Conference',
      logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/hou.png', rel: ['full', 'dark'] }],
      record: { items: [{ type: 'total', summary: '4-6', stats: [
        { name: 'wins', value: 4 }, { name: 'losses', value: 6 }, { name: 'ties', value: 0 },
        { name: 'divisionWins', value: 3 }, { name: 'divisionLosses', value: 1 }, { name: 'divisionTies', value: 0 },
      ] }] },
    },
  };
  const mdTeam = {
    team: {
      id: '120', abbreviation: 'MD', nickname: 'Maryland', name: 'Terrapins', color: 'ce1126',
      groups: { id: '5', isConference: true, parent: { id: '80' } },
      standingSummary: '16th in Big Ten',
      logos: [{ href: 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/120.png', rel: ['full', 'dark'] }],
      record: { items: [{ type: 'total', summary: '4-7', stats: [
        { name: 'wins', value: 4 }, { name: 'losses', value: 7 }, { name: 'ties', value: 0 },
      ] }] },
    },
  };
  const psuTeam = {
    team: {
      id: '213', abbreviation: 'PSU', nickname: 'Penn State', color: '002d62',
      groups: { id: '5', isConference: true },
      standingSummary: '12th in Big Ten',
      logos: [{ href: 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/213.png', rel: ['full', 'dark'] }],
      record: { items: [{ type: 'total', summary: '6-5', stats: [
        { name: 'wins', value: 6 }, { name: 'losses', value: 5 }, { name: 'ties', value: 0 },
      ] }] },
    },
  };
  const ravensSched = {
    team: { id: '33', abbreviation: 'BAL', nickname: 'Ravens', recordSummary: '4-7', standingSummary: '4th in AFC North', logoDark: 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/bal.png' },
    events: [
      ev('car', '2026-11-22T18:00:00Z', 'post', { name: 'at Carolina' }),
      ev('hou', '2026-11-29T18:00:00Z', 'pre', { name: 'at Houston' }),
    ],
  };
  const mdSched = {
    team: { id: '120', abbreviation: 'MD', nickname: 'Maryland', recordSummary: '4-7', standingSummary: '16th in Big Ten', groups: { id: '5', isConference: true }, logoDark: 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/120.png' },
    events: [ev('psu', '2026-11-28T20:30:00Z', 'pre', {
      name: 'vs Penn State',
      competitors: [
        { id: '120', homeAway: 'home', team: { id: '120', abbreviation: 'MD', nickname: 'Maryland' } },
        { id: '213', homeAway: 'away', team: { id: '213', abbreviation: 'PSU', nickname: 'Penn State' } },
      ],
      venue: { fullName: 'SECU Stadium', address: { city: 'College Park', state: 'MD' } },
      broadcasts: [{ media: { shortName: 'FS1' } }],
    })],
  };
  const standings = {
    shortName: 'Big Ten',
    standings: { entries: [
      { team: { id: '120' }, stats: [{ type: 'vsconf', name: 'vs. Conf.', displayValue: '2-6' }] },
      { team: { id: '213' }, stats: [{ type: 'vsconf', name: 'vs. Conf.', displayValue: '3-5' }] },
    ] },
  };
  const json = (obj) => ({ ok: true, json: async () => obj });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/nfl/teams/33/schedule')) return json(ravensSched);
    if (u.includes('/nfl/teams/33') && !u.includes('schedule')) return json(ravensTeam);
    if (u.includes('/nfl/teams/34')) return json(houTeam);
    if (u.includes('/college-football/teams/120/schedule')) return json(mdSched);
    if (u.includes('/college-football/teams/120') && !u.includes('schedule')) return json(mdTeam);
    if (u.includes('/college-football/teams/213')) return json(psuTeam);
    if (u.includes('/standings?group=5')) return json(standings);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const games = createGames({ log: { warn() {}, info() {} }, fetchImpl });
  const st = { home: { games: { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '120' } } } };
  const cards = await games.cards(st);
  assert.equal(cards.game1.prep, 'at');
  assert.equal(cards.game1.us.name, 'Ravens');
  assert.equal(cards.game1.opp.name, 'Texans');
  assert.equal(cards.game1.us.record, '4-7');
  assert.equal(cards.game1.us.subrecord, '0-2 North');
  assert.equal(cards.game1.opp.record, '4-6');
  assert.equal(cards.game1.opp.subrecord, '3-1 Div');
  assert.equal(cards.game1.date, 'Sunday, November 29');
  assert.equal(cards.game1.time, '1:00 PM ET');
  assert.equal(cards.game1.venue, 'Reliant Stadium, Houston');
  assert.equal(cards.game1.network, 'CBS');
  assert.equal(cards.game1.state, 'pre');
  assert.match(cards.game1.us.logo, /\/api\/games\/logo\?u=/);
  assert.equal(cards.game2.prep, 'vs');
  assert.equal(cards.game2.us.name, 'Terps');
  assert.equal(cards.game2.opp.name, 'Penn State');
  assert.equal(cards.game2.us.record, '4-7');
  assert.equal(cards.game2.us.subrecord, '2-6 Big Ten');
  assert.equal(cards.game2.opp.record, '6-5');
  assert.equal(cards.game2.opp.subrecord, '3-5 Big Ten');
  assert.equal(cards.game2.date, 'Saturday, November 28');
  assert.equal(cards.game2.time, '3:30 PM ET');
  assert.equal(cards.game2.venue, 'SECU Stadium, College Park');
  assert.equal(cards.game2.network, 'FS1');
});

test('cards still get a CDN logo when ESPN only returns guid marks or BLT', async () => {
  const guid = 'https://a.espncdn.com/guid/abc/logos/primary_logo_on_black_color.png';
  const ravensTeam = {
    team: {
      id: '33', abbreviation: 'BAL', nickname: 'Ravens', color: '29126f',
      logos: [{ href: guid, rel: ['full', 'dark'] }],
    },
  };
  const houTeam = {
    team: {
      id: '34', abbreviation: 'HOU', nickname: 'Texans', color: '03202f',
      logos: [{ href: 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/hou.png', rel: ['full', 'dark'] }],
    },
  };
  const evGuid = {
    id: 'hou', date: '2026-11-29T18:00:00Z', timeValid: true,
    competitions: [{
      competitors: [
        { id: '33', homeAway: 'away', score: '', team: { id: '33', abbreviation: 'BLT', nickname: 'Ravens', logo: guid, logos: [{ href: guid, rel: ['full', 'dark'] }] } },
        { id: '34', homeAway: 'home', score: '', team: { id: '34', abbreviation: 'HOU', nickname: 'Texans' } },
      ],
      status: { type: { state: 'pre', completed: false, shortDetail: '' } },
      venue: { fullName: 'NRG Stadium', address: { city: 'Houston', state: 'TX' } },
      broadcasts: [{ media: { shortName: 'CBS' } }],
    }],
  };
  const json = (obj) => ({ ok: true, json: async () => obj });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/nfl/teams/33/schedule')) return json({ team: { id: '33', abbreviation: 'BAL', nickname: 'Ravens', logoDark: guid }, events: [evGuid] });
    if (u.includes('/nfl/teams/33')) return json(ravensTeam);
    if (u.includes('/nfl/teams/34')) return json(houTeam);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const { cards } = createGames({ fetchImpl, now: () => Date.parse('2026-11-23T23:16:00-05:00') });
  const out = await cards({ home: { games: { game1: { league: 'nfl', team: '33' }, game2: { league: 'cfb', team: '999' } } } });
  assert.match(out.game1.us.logo, /500-dark%2Fbal\.png/);
  assert.match(out.game1.opp.logo, /500-dark%2Fhou\.png/);
});

test('ttlFor, ranks, odds, situation and day labels', () => {
  const now = Date.parse('2026-11-23T23:16:00-05:00');
  assert.equal(ttlFor('in', now, now), LIVE_TTL);
  assert.equal(ttlFor('pre', now + 10 * 60 * 1000, now), PREP_TTL);
  assert.equal(ttlFor('pre', now + PREP_MS + 60 * 1000, now), IDLE_TTL);
  assert.equal(ttlFor('post', now - 60 * 60 * 1000, now), POST_TTL);
  assert.equal(rankOf({ curatedRank: { current: 7 } }), 7);
  assert.equal(rankOf({ curatedRank: { current: 99 } }), undefined);
  assert.equal(rankOf({ curatedRank: { current: 0 } }), undefined);
  assert.deepEqual(oddsOf({ odds: [{ details: 'BAL -3.5', overUnder: 44.5 }] }), { odds: 'BAL -3.5', overunder: '44.5' });
  assert.deepEqual(oddsOf({}), { odds: '', overunder: '' });
  const sit = situationOf({
    situation: {
      downDistanceText: '1st & 10', possession: '33', homeTimeouts: 2, awayTimeouts: 3,
      lastPlay: { text: 'Lamar run for 8', probability: { homeWinPercentage: 0.4, awayWinPercentage: 0.6 } },
    },
    status: { period: 2 },
  }, '33', 'away');
  assert.equal(sit.downDistance, '1st & 10');
  assert.equal(sit.possession, '33');
  assert.equal(sit.usTimeouts, 3);
  assert.equal(sit.oppTimeouts, 2);
  assert.equal(sit.usWinProb, 0.6);
  assert.equal(sit.oppWinProb, 0.4);
  assert.equal(sit.lastPlay, 'Lamar run for 8');
  assert.equal(sit.quarter, 2);
  assert.equal(fmtDay('2026-11-23T23:16:00-05:00', now), 'Today');
  assert.equal(fmtDay('2026-11-24T18:00:00-05:00', now), 'Tomorrow');
  assert.equal(fmtDay('2026-11-27T18:00:00-05:00', now), 'Friday');
  assert.equal(dateIsFar('2026-11-29T18:00:00Z', now), false);
  assert.equal(dateIsFar('2026-12-05T18:00:00Z', now), true);
});

test('GET /api/games and the games SSE event carry the live card', async () => {
  const card = {
    slot: 'game1', state: 'in', clock: 'Q2 8:42', downDistance: '1st & 10', possession: '33',
    us: { id: '33', name: 'Ravens', score: '14', timeouts: 2 },
    opp: { id: '34', name: 'Texans', score: '7', timeouts: 3 },
  };
  const games = { async cards() { return { ttl: 8000, game1: card }; }, async teams() { return { nfl: [], cfb: [] }; } };
  const s = await startStack({ appOptions: { games } });
  try {
    const stream = sse(s.port, { until: (ev) => ev.some((e) => e.event === 'games'), timeoutMs: 4000 });
    const post = await s.req({
      method: 'POST', path: '/api/settings',
      headers: { Origin: `http://127.0.0.1:${s.port}`, Host: `127.0.0.1:${s.port}` },
      body: { idle: { timeout: 60 } },
    });
    assert.equal(post.status, 200);
    const get = await s.req({ path: '/api/games' });
    assert.equal(get.status, 200);
    assert.equal(get.json.ok, true);
    assert.equal(get.json.game1.us.name, 'Ravens');
    assert.equal(get.json.game1.downDistance, '1st & 10');
    const evs = await stream;
    const g = evs.events.find((e) => e.event === 'games');
    assert.ok(g);
    assert.equal(g.data.game1.clock, 'Q2 8:42');
    assert.ok(!JSON.stringify(g.data).includes(s.token));
  } finally { await s.close(); }
});

test('upcoming: only the next Maryland basketball game: the live one with its score, else the next, never a finished one', async () => {
  const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const side = (id, name, homeAway, score) => ({ id, homeAway, score, team: { id, nickname: name, abbreviation: name.slice(0, 3).toUpperCase(), logos: [{ href: `https://a.espncdn.com/i/teamlogos/ncaa/500-dark/${id}.png`, rel: ['full', 'dark'] }] } });
  const game = (id, h, state, opp, home = true) => ({ id, date: at(h), timeValid: true, competitions: [{ status: { type: { state } }, broadcasts: [{ media: { shortName: 'BTN' } }], competitors: [side('120', 'Maryland', home ? 'home' : 'away'), side(`9${id}`, opp, home ? 'away' : 'home')] }] });
  const events = [game('1', -40, 'post', 'Old'), game('2', -3, 'pre', 'Ended'), game('3', -1, 'pre', 'Playing'), game('4', 24, 'pre', 'Radford'), game('5', 120, 'pre', 'Iowa', false), game('6', 200, 'pre', 'Later')];
  const page = (id, state, us, opp) => ({ header: { competitions: [{ status: { type: { state, shortDetail: '8:42 - 2nd' } }, competitors: [{ id: '120', score: us }, { id: `9${id}`, score: opp }] }] } });
  let down = false;
  const fetchImpl = async (u) => {
    if (down || !/mens-college-basketball/.test(u)) return { ok: false };
    const body = /schedule$/.test(u) ? { events } : /event=2$/.test(u) ? page('2', 'post', '70', '60') : page('3', 'in', '41', '38');
    return { ok: true, json: async () => body };
  };
  const g = await createGames({ fetchImpl }).upcoming({});
  assert.deepEqual(g.map((x) => [x.state, x.us.name, x.prep, x.opp.name]), [['in', 'Terps', 'vs', 'Playing']]);
  assert.deepEqual([g[0].us.score, g[0].opp.score, g[0].clock], ['41', '38', '8:42 - 2nd']);
  events.splice(2, 1);
  const n = await createGames({ fetchImpl }).upcoming({});
  assert.deepEqual(n.map((x) => [x.state, x.us.name, x.prep, x.opp.name, x.us.score, x.network]), [['pre', 'Terps', 'vs', 'Radford', '', 'BTN']]);
  assert.match(n[0].us.logo, /^\/api\/games\/logo\?u=.*120\.png$/);
  down = true;
  assert.deepEqual(await createGames({ fetchImpl }).upcoming({}), []);
});

test('upcoming: a game being played carries Game Day’s word on it, which is asked only around a game and can be missing', async () => {
  const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  let start = -1; let down = false; let asked = 0;
  const team = (id, name, homeAway) => ({ id, homeAway, team: { id, nickname: name, abbreviation: name.slice(0, 3).toUpperCase() } });
  const gd = (id, period, statusName, extra = {}) => ({ id, league: 'mbb', state: 'in', period, clock: '4:10', statusName, broadcasts: [{ name: 'Peacock', streaming: true }, { name: 'BTN' }],
    home: { id: '120', abbr: 'MD', score: 41, record: '9-4', rank: 12, color: '#e03a3e' }, away: { id: '9', abbr: 'OPP', score: 38 }, situation: { possession: '120', homeTO: 2, awayTO: null }, ...extra });
  let on = [gd('77', 2, 'STATUS_IN_PROGRESS')];
  const fetchImpl = async (u) => {
    if (/gd\.test\/api\/live$/.test(u)) { asked += 1; if (down) throw new Error('down'); return { ok: true, json: async () => ({ games: [gd('66', 1, '', { home: { id: '5' } }), ...on] }) }; }
    if (!/mens-college-basketball.*schedule$/.test(u)) return { ok: false };
    return { ok: true, json: async () => ({ events: [{ id: '3', date: at(start), timeValid: true, competitions: [{ status: { type: { state: 'pre' } }, competitors: [team('120', 'Maryland', 'home'), team('9', 'Other', 'away')] }] }] }) };
  };
  const get = async () => (await createGames({ fetchImpl, gameDayUrl: 'http://gd.test/' }).upcoming({}))[0];
  const g = await get();
  assert.equal(g.state, 'in', 'the schedule lags');
  assert.deepEqual([g.live.id, g.live.league, g.live.clock, g.live.network], ['77', 'mbb', '4:10 - 2nd', 'BTN']);
  assert.deepEqual([g.live.home.score, g.live.home.ball, g.live.home.timeouts, g.live.home.rank, g.live.away.ball, g.live.away.timeouts], ['41', true, 2, 12, false, null]);
  for (const [period, name, clock] of [[1, 'STATUS_END_PERIOD', 'Halftime'], [2, 'STATUS_END_PERIOD', 'End of 2nd'], [3, 'STATUS_IN_PROGRESS', '4:10 - OT'], [4, 'STATUS_IN_PROGRESS', '4:10 - 2OT']]) { on = [gd('77', period, name)]; assert.equal((await get()).live.clock, clock); }
  down = true;
  assert.deepEqual([(await get()).state, (await get()).live], ['pre', undefined]);
  asked = 0; start = 24;
  await get();
  assert.equal(asked, 0);
});
