'use strict';
// v2.9.101: full-screen Game Day overlay puts each score beside its team, with a dash
// and a football on the team that has the ball. Clock, down, and last play sit under the scores.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || (fs.existsSync('/usr/local/bin/google-chrome')
  ? '/usr/local/bin/google-chrome'
  : '/usr/bin/google-chrome');
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withHomeCameras, withLiveShape } = require('../lib/state-fixture');

const TABLET = { width: 1280, height: 800 };

const liveGame = (extra = {}) => ({
  slot: 'game1',
  state: 'in',
  clock: '10:40 - 1st',
  downDistance: '2nd & 1 at PSU 45',
  lastPlay: 'D. Williams rush left for 9 yards to the PSU 45',
  possession: '120',
  network: 'FS1',
  league: 'cfb',
  us: { id: '120', name: 'Terps', score: '7', color: '#ce1126', timeouts: 1, record: '4-7', subrecord: '2-6 Big Ten', winProb: 0.37 },
  opp: { id: '213', name: 'Penn State', score: '0', color: '#061440', timeouts: 2, record: '6-5', subrecord: '3-5 Big Ten', winProb: 0.63 },
  ...extra,
});

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const base = makeStateFixtures();
  const { fx } = withHomeCameras(base, { clear: 'both' });
  const cameras = Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]));
  const fixtures = withLiveShape(fx);
  const mock = await startMockHa({ simulate: false, fixtures, cameras });
  const quiet = { log() {}, warn() {}, error() {}, info() {} };
  const games = { async cards() { return { ttl: 8000, game1: liveGame(), game2: null }; }, async teams() { return { nfl: [], cfb: [] }; } };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, games });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  return { mock, app, url: `http://127.0.0.1:${port}`, async close() { await app.close(); await mock.close(); } };
}

async function openOverlay(page, url, game) {
  await page.goto(url.replace(/\/?$/, '/'));
  await page.waitForFunction(() => window.__shGames && document.fonts && document.fonts.status === 'loaded');
  await page.evaluate((g) => window.__shGames.showOverlay(g), game);
  await page.waitForFunction(() => {
    const n = document.getElementById('glo');
    return n && !n.hidden && n.querySelector('.glo-match');
  });
}

function readOverlay() {
  const root = document.querySelector('#glo .glo-panel');
  const teams = [...root.querySelectorAll('.glo-team')];
  const left = teams[0];
  const right = teams[1];
  const text = (el, sel) => {
    const n = el && (sel ? el.querySelector(sel) : el);
    return n ? n.textContent.replace(/\s+/g, ' ').trim() : '';
  };
  const live = root.querySelector('.gc-live');
  const liveCs = live ? getComputedStyle(live) : null;
  return {
    leftName: text(left, '.glo-name'),
    rightName: text(right, '.glo-name'),
    leftScore: text(root, '.glo-score-wrap.away .glo-score'),
    rightScore: text(root, '.glo-score-wrap.home .glo-score'),
    dash: text(root, '.glo-dash'),
    leftBall: !!(root.querySelector('.glo-score-wrap.away .glo-ball')),
    rightBall: !!(root.querySelector('.glo-score-wrap.home .glo-ball')),
    clock: text(root, '.glo-clock'),
    tv: text(root, '.glo-tv'),
    down: text(root, '.glo-down'),
    play: text(root, '.glo-play'),
    bar: !!root.querySelector('.glo-bar'),
    liveText: live ? live.textContent.trim() : '',
    liveDisplayed: !!(liveCs && liveCs.display !== 'none'),
    logoScoreGap: (() => {
      const leftLogo = root.querySelector('.glo-team.away .glo-logo');
      const rightLogo = root.querySelector('.glo-team.home .glo-logo');
      const leftScore = root.querySelector('.glo-score-wrap.away');
      const rightScore = root.querySelector('.glo-score-wrap.home');
      const back = document.querySelector('#glo .hub-back');
      const lr = leftLogo && leftLogo.getBoundingClientRect();
      const rr = rightLogo && rightLogo.getBoundingClientRect();
      const ls = leftScore && leftScore.getBoundingClientRect();
      const rs = rightScore && rightScore.getBoundingClientRect();
      const br = back && back.getBoundingClientRect();
      return {
        leftGap: (lr && ls) ? (ls.left - lr.right) : 0,
        rightGap: (rr && rs) ? (rr.left - rs.right) : 0,
        leftClearOfBack: !!(lr && br && lr.top >= br.bottom - 1),
        rightClearOfBack: !!(rr && br && rr.top >= br.bottom - 1),
      };
    })(),
    infoBelow: (() => {
      const match = root.querySelector('.glo-match');
      const info = root.querySelector('.glo-info');
      if (!match || !info) return false;
      return info.getBoundingClientRect().top >= match.getBoundingClientRect().bottom - 2;
    })(),
  };
}

test('live overlay: scores sit with each team, a dash between them, and the ball on the team with possession', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await openOverlay(page, s.url, liveGame());
    const layout = await page.evaluate(readOverlay);
    assert.equal(layout.leftName, 'Penn State');
    assert.equal(layout.rightName, 'Terps');
    assert.equal(layout.leftScore, '0');
    assert.equal(layout.rightScore, '7');
    assert.equal(layout.dash, '–');
    assert.equal(layout.leftBall, false);
    assert.equal(layout.rightBall, true);
    assert.equal(layout.clock, '10:40 - 1st');
    assert.equal(layout.tv, 'FS1');
    assert.equal(layout.down, '2nd & 1 at PSU 45');
    assert.equal(layout.play, 'D. Williams rush left for 9 yards to the PSU 45');
    assert.equal(layout.bar, true);
    assert.equal(layout.infoBelow, true);
    assert.ok(layout.logoScoreGap.leftGap >= 56, JSON.stringify(layout.logoScoreGap));
    assert.ok(layout.logoScoreGap.rightGap >= 56, JSON.stringify(layout.logoScoreGap));
    assert.equal(layout.logoScoreGap.leftClearOfBack, true, JSON.stringify(layout.logoScoreGap));
    assert.equal(layout.logoScoreGap.rightClearOfBack, true, JSON.stringify(layout.logoScoreGap));
    assert.equal(layout.liveText, 'LIVE');
    assert.equal(layout.liveDisplayed, false, 'LIVE stays hidden on the overlay, as before');
    await ctx.close();
  } finally { await s.close(); }
});

test('live overlay hides the ball, down, and last play when those fields are empty', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await openOverlay(page, s.url, liveGame({ possession: '', downDistance: '', lastPlay: '' }));
    const layout = await page.evaluate(readOverlay);
    assert.equal(layout.leftScore, '0');
    assert.equal(layout.rightScore, '7');
    assert.equal(layout.dash, '–');
    assert.equal(layout.leftBall, false);
    assert.equal(layout.rightBall, false);
    assert.equal(layout.down, '');
    assert.equal(layout.play, '');
    assert.equal(layout.clock, '10:40 - 1st');
    await ctx.close();
  } finally { await s.close(); }
});

test('final overlay keeps the dashed score and clock, and drops the ball, down, last play and win bar', { skip }, async () => {
  const s = await stack();
  try {
    const ctx = await browser.newContext({ viewport: TABLET, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await ctx.newPage();
    await openOverlay(page, s.url, liveGame({
      state: 'post',
      clock: 'Final',
      possession: '120',
      downDistance: '2nd & 1 at PSU 45',
      lastPlay: 'D. Williams rush left for 9 yards to the PSU 45',
      us: { id: '120', name: 'Terps', score: '7', color: '#ce1126', record: '4-7', winner: true },
      opp: { id: '213', name: 'Penn State', score: '0', color: '#061440', record: '6-5', winner: false },
    }));
    const layout = await page.evaluate(readOverlay);
    assert.equal(layout.leftScore, '0');
    assert.equal(layout.rightScore, '7');
    assert.equal(layout.dash, '–');
    assert.equal(layout.leftBall, false);
    assert.equal(layout.rightBall, false);
    assert.equal(layout.clock, 'Final');
    assert.equal(layout.down, '');
    assert.equal(layout.play, '');
    assert.equal(layout.bar, false);
    await ctx.close();
  } finally { await s.close(); }
});
