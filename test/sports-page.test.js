'use strict';
// v2.9.228: the native Sports page (public/js/sports.js on Game Day's data, logic in public/js/sports-data.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const team = (abbr, extra = {}) => ({ id: abbr, abbr, name: abbr, location: abbr, mascot: abbr, record: '1-0', color: '#112233', logo: `https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/${abbr.toLowerCase()}.png`, score: 0, ...extra });
const game = (id, o = {}) => ({ id, league: 'nfl', date: '2026-12-13T18:00Z', state: 'pre', tier: 'background', score: 10, home: team(`H${id}`), away: team(`A${id}`), broadcasts: [{ name: 'FOX' }], ...o });

test('sections: Live Now is live games, Hot Games are Must Watch / Worth a Look still to finish, the hero is the best live game', async () => {
  const { sections } = await import('../public/js/sports-data.js');
  const week = { nfl: { games: [
    game('1', { tier: 'must', score: 60 }),
    game('2', { tier: 'worth', score: 30, state: 'in', period: 3, clock: '4:12' }),
    game('3', { tier: 'must', score: 80, state: 'post' }),
    game('4', { tier: 'background', score: 5, date: '2026-12-12T18:00Z' }),
  ] }, cfb: { games: [game('9', { league: 'cfb', tier: 'must', score: 70, date: '2026-12-12T20:00Z' })] } };
  const s = sections(week, 'all');
  assert.deepStrictEqual(s.live.map((g) => g.id), ['2']);
  assert.strictEqual(s.hero.id, '2', 'a live game leads');
  assert.deepStrictEqual(s.hot.map((g) => g.id), ['2', '9', '1'], 'live first, then by score; finals are not hot');
  assert.deepStrictEqual(s.week.map((g) => g.id), ['4', '3'], 'the rest: upcoming by kickoff, then finals');
  assert.strictEqual(s.next.id, '4', 'next up is the soonest kickoff');
  const n = sections(week, 'nfl');
  assert.ok(n.hot.every((g) => g.league === 'nfl'));
  const quiet = sections({ nfl: { games: [game('1', { tier: 'must', score: 60 }), game('5', { tier: 'worth', score: 90 })] } }, 'all');
  assert.strictEqual(quiet.hero.id, '5', 'nothing live: the hottest game coming up');
  assert.strictEqual(sections({}, 'all').count, 0);
});

test('team logos go through the allowlisted logo proxy as the dark-background marks; colours never vanish', async () => {
  const { logoUrl, rgb } = await import('../public/js/sports-data.js');
  assert.strictEqual(logoUrl('https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/ne.png'), `/api/games/logo?u=${encodeURIComponent('https://a.espncdn.com/i/teamlogos/nfl/500-dark/ne.png')}`);
  assert.strictEqual(logoUrl('https://a.espncdn.com/i/teamlogos/ncaa/500/61.png'), `/api/games/logo?u=${encodeURIComponent('https://a.espncdn.com/i/teamlogos/ncaa/500-dark/61.png')}`);
  assert.strictEqual(logoUrl('https://evil.example/x.png'), '');
  assert.strictEqual(rgb('#4f2683'), '79,38,131');
  assert.strictEqual(rgb('ba0c2f'), '186,12,47');
  const [r, g, b] = rgb('#000000').split(',').map(Number);
  assert.ok(r + g + b > 60, 'black is lifted to a visible tint');
  assert.strictEqual(rgb('nope'), '60,90,140');
});

test('clock and kickoff text', async () => {
  const { liveClock, dayLabel } = await import('../public/js/sports-data.js');
  assert.strictEqual(liveClock({ period: 3, clock: '4:12' }), 'Q3 4:12');
  assert.strictEqual(liveClock({ period: 5, clock: '1:00' }), 'OT 1:00');
  assert.strictEqual(liveClock({ period: 2, statusName: 'STATUS_HALFTIME' }), 'Halftime');
  assert.strictEqual(liveClock({ period: 1, statusName: 'STATUS_END_PERIOD' }), 'End of Q1');
  const now = new Date(2026, 11, 9, 12, 0);
  assert.strictEqual(dayLabel(new Date(2026, 11, 9, 20, 15).toISOString(), false, now), 'Tonight');
  assert.strictEqual(dayLabel(new Date(2026, 11, 9, 13, 0).toISOString(), false, now), 'Today');
  assert.strictEqual(dayLabel(new Date(2026, 11, 10, 20, 15).toISOString(), false, now), 'Tomorrow');
  assert.strictEqual(dayLabel(new Date(2026, 11, 13, 13, 0).toISOString(), true, now), 'Sunday');
});

test('channels: clean names, numbers only once, the last one used floats to the top', async () => {
  const { chanName, orderChannels } = await import('../public/js/sports-data.js');
  assert.strictEqual(chanName('NFL 01: Patriots vs Vikings (12.10 8:15PM ET)'), 'NFL 01: Patriots vs Vikings');
  assert.strictEqual(chanName('US: CBS 2 New York (WCBS)'), 'CBS 2 New York (WCBS)');
  assert.strictEqual(chanName('NCAAF 047 | OHIO STATE AT IOWA | Oct 3 3:30PM'), 'NCAAF 047 | OHIO STATE AT IOWA');
  const list = [{ number: '94', name: 'a' }, { number: '3009', name: 'b' }, { number: '94', name: 'dup' }, { number: 'x', name: 'bad' }, { number: '3127', name: 'c' }];
  assert.deepStrictEqual(orderChannels(list, '').map((c) => c.number), ['94', '3009', '3127']);
  assert.deepStrictEqual(orderChannels(list, '3127').map((c) => c.number), ['3127', '94', '3009']);
});

test('Sports is a page in the shell on Game Day data, with the shared room picker and This Tablet', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/sports.js'), 'utf8');
  const cp = fs.readFileSync(path.join(__dirname, '../public/js/control-panel.js'), 'utf8');
  const player = fs.readFileSync(path.join(__dirname, '../public/js/sports-player.js'), 'utf8');
  assert.match(cp, /key === 'sports'\) \{[^}]*mountSports\(main, \{ exit:/);
  assert.ok(!/<iframe/.test(js), 'no embedded Game Day frame');
  assert.match(js, /whereHtml\(\{ title: `\$\{g\.away\.abbr\} @ \$\{g\.home\.abbr\}` \}, rooms, sel, '', \{ tablet, suffix: ` · Ch \$\{num\}` \}\)/);
  assert.match(js, /\$\{API\}\/rooms\/\$\{encodeURIComponent\(room\.id\)\}\/watch`, \{ method: 'POST'/);
  assert.match(js, /JSON\.stringify\(\{ channelIndex: Number\(w\.num\) \}\)/, 'only the channel number is sent');
  assert.match(player, /okStream = \(u\) => typeof u === 'string' && \/\^\\\/gd\\\/watch\\\//, 'the player only plays Game Day stream addresses');
  assert.match(player, /\/gd\/api\/watch\/keep\//);
});

test('your team leads the hero: its live game, else its next one this week, else its next game from My Teams', async () => {
  const { sections, isFav } = await import('../public/js/sports-data.js');
  const favs = [{ league: 'nfl', id: '33' }, { league: 'cfb', id: '120' }];
  const rav = game('7', { score: 5, home: team('BAL', { id: '33' }), date: '2026-12-13T18:00Z' });
  const week = { nfl: { games: [game('1', { tier: 'must', score: 90, state: 'in', period: 2 }), rav] } };
  assert.ok(isFav(rav, favs));
  assert.ok(!isFav(week.nfl.games[0], favs));
  let s = sections(week, 'all', favs);
  assert.strictEqual(s.hero.id, '7', 'beats a hotter live game');
  assert.strictEqual(s.fav, true);
  s = sections(week, 'cfb', favs);
  assert.strictEqual(s.fav, false, 'no college game for Maryland: the usual pick');
  const next = game('8', { league: 'cfb', away: team('MD', { id: '120' }), date: '2026-12-20T18:00Z' });
  s = sections({ nfl: { games: [game('1', { tier: 'must', score: 90 })] } }, 'all', favs, [next]);
  assert.strictEqual(s.hero.id, '8', 'next game from My Teams when the week has none');
  assert.strictEqual(s.count, 2);
  assert.strictEqual(sections(week, 'all').hero.id, '1', 'no teams set: the best live game');
});

test('a game ends in Live TV\'s bar: Watch (this tablet), Watch on TV (rooms only) and More (the other channels on Live TV\'s Other feeds card)', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sports.js'), 'utf8');
  assert.match(js, /class="tv-dt-bar sp-g-bar" data-chans/);
  assert.match(js, /class="tv-watch" data-watch/);
  assert.match(js, /class="tv-btn" data-ontv/);
  assert.match(js, /class="tv-btn" data-morech>More</);
  assert.match(js, /class="tv-card tv-feeds"><b class="tv-ct2">Other channels</);
  assert.match(js, /openWhere\(best\.number, chanName\(best\.name\), \{ tablet: false \}\)/, 'Watch on TV offers the rooms only');
});

test('team logos and names open the team page (season schedule from Game Day); the betting line stays off the hero; the full schedule moves by week', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sports.js'), 'utf8');
  assert.match(js, /getJ\(`\$\{API\}\/team\/\$\{league\}\/\$\{encodeURIComponent\(id\)\}`\)/, 'Game Day /api/team for the record and the whole season');
  assert.match(js, /class="sp-tl"\$\{teamAttr\(g\.league, t\)\}>\$\{logoImg\(t, 'sp-h-logo'\)\}/, 'hero logos open the team');
  assert.match(js, /class="sp-tl"\$\{teamAttr\(g\.league, t\)\}>\$\{logoImg\(t, 'sp-g-logo'\)\}/, 'game page logos open the team');
  assert.match(js, /\$\{API\}\/week\?offset=\$\{offset\}/, 'earlier and later weeks');
  assert.match(js, /\$\{API\}\/gamefull\//, 'a game from a schedule opens even when it is not this week');
  assert.match(js, /\(g\.reasons \|\| \[\]\)\.filter\(notOdds\)\.slice\(0, 4\)/, 'no Spread pill in the hero');
  const notOdds = (r) => !/^(spread|o\/u|over\/under|line|moneyline)\b/i.test(String(r || ''));
  assert.deepStrictEqual(['Spread 2.5', 'Primetime', '#2 BUF', 'O/U 44'].filter(notOdds), ['Primetime', '#2 BUF']);
  assert.match(js, /const prev = S\.hist\.pop\(\); return prev \? prev\(\) : showLanding\(\);/, 'Back retraces team → game → landing');
});

test('v2.9.230: men\'s college basketball (MBB) sits beside NFL and CFB: the filter reads All / NFL / CFB / MBB, games and polls come from Game Day\'s mbb data, and basketball clocks count halves', async () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sports.js'), 'utf8');
  assert.match(js, /\[\['all', 'All'\], \['nfl', 'NFL'\], \['cfb', 'CFB'\], \['mbb', 'MBB'\]\]/, 'College is now CFB, and MBB is added');
  assert.doesNotMatch(js, /'College'\]/);
  assert.match(js, /lg: \['all', \.\.\.LEAGUES\]\.includes\(lg\)/, 'a saved MBB choice survives a reload');
  const data = await import(path.join(__dirname, '..', 'public', 'js', 'sports-data.js'));
  assert.deepStrictEqual(data.LEAGUES, ['nfl', 'cfb', 'mbb']);
  const g = (league, id) => ({ league, id, home: { id: 'h' }, away: { id: 'a' } });
  assert.deepStrictEqual(data.allGames({ nfl: { games: [g('nfl', 1)] }, cfb: { games: [g('cfb', 2)] }, mbb: { games: [g('mbb', 3)] } }).map((x) => x.league), ['nfl', 'cfb', 'mbb']);
  assert.equal(data.liveClock({ league: 'mbb', period: 2, clock: '4:12' }), '2nd 4:12');
  assert.equal(data.liveClock({ league: 'mbb', period: 3, clock: '1:00' }), 'OT 1:00');
  assert.equal(data.liveClock({ league: 'nfl', period: 2, clock: '4:12' }), 'Q2 4:12', 'football is unchanged');
});
