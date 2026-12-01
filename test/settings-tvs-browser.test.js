'use strict';
// v2.9.128: Settings > TV's shows one row per physical TV (the Foyer holiday projector among them) and a collapsed Other devices section;
// a name or room set on a row goes to every entry of that TV, and the TV's screen follows it. Mock Home Assistant only: no device calls.
// Skipped without playwright-core or Chrome.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;

const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  const fx = withLiveShape(makeStateFixtures());
  // the live ADB entries by their real addresses
  const drop = (id) => /^media_player\.android_tv_192_0_2_/.test(id);
  fx.entities = fx.entities.filter((e) => !drop(e.entity_id));
  fx.states = fx.states.filter((s) => !drop(s.entity_id));
  const st = (entity_id, state, name, area_id = null) => {
    fx.entities.push({ entity_id, area_id, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' });
    fx.states.push({ entity_id, state, attributes: { friendly_name: name, device_class: 'tv' }, last_changed: '2026-11-30T23:54:00+00:00', last_updated: '2026-11-30T23:54:00+00:00', context: { id: entity_id } });
  };
  st('media_player.android_tv_192_168_1_220', 'playing', 'Android TV 192.168.1.220');
  st('media_player.android_tv_192_168_1_126', 'off', 'Android TV 192.168.1.126', 'family_room');
  if (!fx.states.some((s) => s.entity_id === 'media_player.basement_backyard')) st('media_player.basement_backyard', 'on', 'Backyard', 'basement');
  const mock = await startMockHa({ simulate: false, fixtures: fx });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-settv-'));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ tvs: { names: {}, rooms: { 'media_player.shield': 'foyer' } }, favorites: { items: [{ rk: '777', title: 'Bluey' }] } }));
  const quiet = { log() {}, warn() {}, error() {} };
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
  for (let i = 0; i < 100; i += 1) {
    const s = await get('/api/state');
    if (s && s.entities && s.entities['media_player.basement_backyard']) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { port, mock, get, async close() { await app.close(); await mock.close(); } };
}

test('Settings > TV\'s: one row per TV, Foyer in the main list, Office and the JMGO under a collapsed Other devices, and a save reaches the whole TV', { skip }, async () => {
  const s = await stack();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`http://127.0.0.1:${s.port}/settings#tvs`);
    await page.waitForSelector('[data-tv-main] [data-tv-name]');
    const main = await page.$$eval('[data-tv-main] [data-tv-name]', (els) => els.map((e) => e.placeholder));
    assert.deepEqual(main, ['Family Room SHIELD', 'Master Bedroom TV', 'Living Room TV', 'Basement TV', 'Foyer SHIELD']);
    const foyerRoom = await page.$eval('[data-tv-main] [data-tv-room]:last-of-type', () => document.querySelectorAll('[data-tv-main] [data-tv-room]')[4].value);
    assert.equal(foyerRoom, 'foyer');
    const btn = page.locator('[data-tv-other]');
    assert.equal((await btn.innerText()).trim(), 'Other devices (2)');
    assert.equal(await btn.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('[data-tv-other-list]').isHidden(), true);
    await btn.click();
    assert.equal(await btn.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('[data-tv-other-list]').isVisible(), true);
    const other = await page.$$eval('[data-tv-other-list] [data-tv-name]', (els) => els.map((e) => e.placeholder));
    assert.deepEqual(other, ['Office Chromecast', 'JMGO Projector']);
    const styles = await page.$eval('[data-tv-other] span', (e) => { const c = getComputedStyle(e); return { fs: c.fontStyle, tf: c.transform }; });
    assert.equal(styles.fs, 'normal');
    assert.equal(styles.tf, 'none');
    await btn.click();
    assert.equal(await page.locator('[data-tv-other-list]').isHidden(), true);

    // rename and move the Living Room TV: every entry of it follows
    const before = (await s.get('/api/settings')).catalog.tvGroups.find((g) => g.def === 'Living Room TV');
    await page.fill('[data-tv-name="g2"]', 'Den TV');
    await page.locator('[data-tv-name="g2"]').press('Tab');
    let saved;
    for (let i = 0; i < 80; i += 1) {
      saved = (await s.get('/api/settings')).settings;
      if (before.ids.every((id) => saved.tvs.names[id] === 'Den TV')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(before.ids.every((id) => saved.tvs.names[id] === 'Den TV'), 'the name reaches every entry');
    await page.selectOption('[data-tv-room="g2"]', 'office');
    for (let i = 0; i < 80; i += 1) {
      saved = (await s.get('/api/settings')).settings;
      if (before.ids.every((id) => saved.tvs.rooms[id] === 'office')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(before.ids.every((id) => saved.tvs.rooms[id] === 'office'), 'the room reaches every entry');
    assert.equal(saved.tvs.rooms['media_player.shield'], 'foyer', 'the Foyer override stays');
    assert.deepEqual(saved.favorites.items.map((f) => f.rk), ['777'], 'Favorites stay');
    const groups = (await s.get('/api/settings')).catalog.tvGroups;
    const moved = groups.find((g) => g.key === 'g2');
    assert.equal(moved.room, 'office');
    assert.equal(moved.name, 'Den TV');
    assert.equal(groups.filter((g) => !g.other).length, 5);
    // the TV's screen still answers, the moved TV in its new room, the Foyer still there
    const tvs = await s.get('/api/tvs');
    assert.equal(tvs.ok, true, 'the TV screen answers');
    const rooms = tvs.rooms.map((c) => c.room);
    assert.ok(rooms.includes('foyer') && rooms.includes('office') && rooms.includes('family_room'));
    assert.ok(!rooms.includes('living_room'), 'the whole Living Room TV moved, none of it was left behind');

    // "Not shown" sends the Basement TV under Other devices after a reload
    await page.selectOption('[data-tv-room="g4"]', 'none');
    for (let i = 0; i < 80; i += 1) {
      saved = (await s.get('/api/settings')).settings;
      if (saved.tvs.rooms['media_player.googletv8764'] === 'none') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(saved.tvs.rooms['media_player.basement_backyard'], 'none');
    await page.reload();
    await page.waitForSelector('[data-tv-main] [data-tv-name]');
    assert.equal(await page.$$eval('[data-tv-main] [data-tv-name]', (els) => els.length), 4);
    assert.equal((await page.locator('[data-tv-other]').innerText()).trim(), 'Other devices (3)');
    assert.equal(await page.$eval('[data-tv-name="g2"]', (e) => e.value), 'Den TV');
    const calls = s.mock.calls.filter((c) => c.domain !== 'button');
    assert.equal(calls.length, 0, 'no device calls');
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); await s.close(); }
});
