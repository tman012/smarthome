// v2.9.246: the Christmas Movie Wheel on the panel (mock stack; the wheel's API is answered here): the banner on Media, the wheel of the
// day's movies, a spin that lands under the pointer on the movie the server picked, the movie's card, Watch in a room, today's pick shown
// on reopening, and the Settings switch that takes the banner away.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const L = require('./sidebar-audit-lib');

let browser; let s;
before(async () => { if (skip) return; browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); s = await L.startStack(); });
after(async () => { if (s) await s.close(); if (browser) await browser.close(); });

const TITLES = ['Elf', 'Home Alone', 'A Christmas Story', 'Christmas Vacation', "It's a Wonderful Life", 'The Polar Express', 'The Santa Clause', 'Rudolph the Red-Nosed Reindeer', 'Gremlins', 'The Christmas Chronicles'];
function fakeView(day, today = null, picks = []) {
  return { ok: true, on: true, day, daysLeft: 15, library: 'Christmas Hits', found: true, picks, today,
    movies: TITLES.map((t, i) => ({ rk: String(500 + i), title: t, year: 1980 + i, poster: '', art: '', logo: '', picked: picks.find((p) => p.rk === String(500 + i)) ? picks.find((p) => p.rk === String(500 + i)).day : '' })) };
}

test('v2.9.246 Christmas Movie Wheel: banner on Media; full screen; a spin lands on the server\'s pick under the pointer; a splash, then the movie\'s screen from Movies, where Watch plays it in a room; today\'s pick on reopening; Settings switches it off', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  const c = await browser.newContext(L.FIRE); const p = await c.newPage(); p.setDefaultTimeout(12000);
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  let day = ''; let spins = 0; let played = null; let picked = null;
  const PICK = '503'; // Christmas Vacation
  await p.route('**/api/xmas-wheel**', async (r) => {
    const q = r.request(); const u = new URL(q.url());
    if (q.method() === 'GET') { day = u.searchParams.get('day'); return r.fulfill({ json: fakeView(day, picked ? { ...picked } : null, picked ? [{ day, rk: picked.rk, title: picked.title }] : []) }); }
    if (u.pathname === '/api/xmas-wheel/spin') { spins++; const body = JSON.parse(q.postData()); assert.equal(body.day, day); const v = fakeView(day); picked = v.movies.find((m) => m.rk === PICK); return r.fulfill({ json: { ok: true, pick: picked } }); }
    return r.fulfill({ json: { ok: true } });
  });
  await p.route('**/api/luma/play', (r) => { played = JSON.parse(r.request().postData()); return r.fulfill({ json: { ok: true, room: 'Family Room' } }); });
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(600);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.click('.cp-nav button[data-tab="media"]');
  await p.waitForSelector('[data-xwheel]');
  await p.waitForFunction(() => /15 days until Christmas/.test(document.querySelector('[data-xw-line]').textContent));
  const now = new Date(); const pad = (n) => String(n).padStart(2, '0');
  assert.equal(day, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, 'the tablet\'s own date');

  // the wheel
  await p.evaluate(async () => { const m = await import('/js/xmas-wheel.js'); m.openWheel({ mode: 'xmas' }); });
  await p.waitForSelector('.xw.in .xw-wheel');
  assert.equal(await p.locator('.xw [data-sl]').count(), TITLES.length);
  assert.match(await p.textContent('.xw-dock.l .xw-pill'), /10\s*movies left on the wheel/);
  // Our picks: the countdown and the hint in a sheet
  await p.click('[data-xw-sheet="xmas"]'); await p.waitForSelector('.xw-sheet-wrap.open .xw-cd');
  assert.match(await p.textContent('.xw-cd'), /10\s*movies left\s*on the wheel/);
  await p.click('[data-xw-sheetx]'); await p.waitForSelector('.xw-sheet-wrap:not(.open)');
  assert.match(await p.textContent('.xw-days'), /^15\s*Days of Christmas$/, 'the big title over the wheel');
  assert.match(await p.textContent('.xw [data-sl="507"]'), /Rudolph/, 'a nickname on the wheel');
  const box = await p.$eval('.xw', (el) => ({ w: el.offsetWidth, h: el.offsetHeight }));
  assert.deepEqual(box, { w: 853, h: 533 }, 'full screen');
  const wb = await p.$eval('.xw-wheelbox', (el) => el.offsetHeight);
  assert.ok(wb > 533 * 0.8, `the wheel fills the screen's height (${wb})`);
  await p.click('.xw-hub');
  await p.waitForSelector('.xw.spinning');
  await p.waitForSelector('.xw-splash.on', { timeout: 15000 });
  assert.equal(spins, 1);
  // the slice under the pointer's tip is the pick
  const under = await p.evaluate(() => {
    const ptr = document.querySelector('[data-xw-ptr]').getBoundingClientRect();
    const g = document.elementsFromPoint(ptr.left + ptr.width / 2, ptr.bottom + 14).map((e) => e.closest('[data-sl]')).find(Boolean); return g ? g.dataset.sl : '';
  });
  assert.equal(under, PICK, 'the wheel stopped on the pick');
  assert.match(await p.textContent('.xw-splash'), /Tonight's movie\s*Christmas Vacation/);
  // then the movie's screen, the one from Movies (opens by itself after the splash)
  await p.waitForSelector('.xw-movie.in .dm-page', { timeout: 8000 });
  assert.match(await p.textContent('.xw-movie .dm-info'), /Watch/);
  // its Back returns to the wheel, which keeps tonight's movie in the corner; the corner opens the screen again
  await p.click('.xw-movie [data-back]');
  await p.waitForSelector('.xw-movie', { state: 'detached' });
  assert.match(await p.textContent('.xw-tonight'), /Tonight's movie\s*Christmas Vacation/);
  await p.click('.xw-tonight');
  await p.waitForSelector('.xw-movie.in .dm-page');
  // Watch: the rooms, then it plays in the one tapped
  await p.click('.xw-movie [data-play]');
  await p.click('.xw-movie [data-room="fam"]');
  await p.waitForFunction(() => !!document.querySelector('.xw-movie .mv-room.ok'), null, { timeout: 8000 });
  assert.equal(played.rk, PICK); assert.equal(played.room, 'fam');
  await p.evaluate(async () => { const m = await import('/js/xmas-wheel.js'); m.closeWheel(); });
  await p.waitForSelector('.xw', { state: 'detached', timeout: 8000 });
  assert.equal(await p.evaluate(() => document.documentElement.classList.contains('mv-full')), false, 'the Movies screen was taken down');

  // reopening: today's pick is shown, the wheel at rest on it; the banner says tonight's movie
  await p.click('.cp-nav button[data-tab="rooms"]').catch(() => {});
  await p.click('.cp-nav button[data-tab="media"]');
  await p.waitForFunction(() => /Tonight: Christmas Vacation/.test(document.querySelector('[data-xw-line]').textContent));
  await p.click('[data-xwheel]');
  await p.waitForSelector('.xw-tonight');
  assert.equal(await p.locator('.xw-movie, .xw-splash.on').count(), 0, 'reopening shows the wheel, not the movie');
  // the gold hub spins again (a new pick for tonight)
  const PICK2 = '508';
  await p.unroute('**/api/xmas-wheel**');
  let again = null;
  await p.route('**/api/xmas-wheel**', async (r) => {
    const q = r.request(); const u = new URL(q.url());
    if (u.pathname === '/api/xmas-wheel/spin') { again = JSON.parse(q.postData()).again; picked = fakeView(day).movies.find((m) => m.rk === PICK2); return r.fulfill({ json: { ok: true, pick: picked } }); }
    return r.fulfill({ json: fakeView(day, picked, [{ day, rk: picked.rk, title: picked.title }]) });
  });
  await p.click('.xw-hub');
  await p.waitForSelector('.xw.spinning');
  await p.waitForSelector('.xw-splash.on', { timeout: 15000 });
  assert.equal(again, true, 'the hub is Spin again once the day has its movie');
  assert.match(await p.textContent('.xw-splash'), /Gremlins/);
  const under2 = await p.evaluate(() => {
    const ptr = document.querySelector('[data-xw-ptr]').getBoundingClientRect();
    const g = document.elementsFromPoint(ptr.left + ptr.width / 2, ptr.bottom + 14).map((e) => e.closest('[data-sl]')).find(Boolean); return g ? g.dataset.sl : '';
  });
  assert.equal(under2, PICK2);
  await p.click('[data-xw-close]');
  await p.waitForSelector('.xw', { state: 'detached' });
  assert.deepEqual(errors, []);
  await c.close();

  // Settings > Media: switched off, the banner is gone
  const st = (await (await fetch(`${s.url}/api/settings`)).json()).settings;
  assert.deepEqual(st.xmasWheel, { on: true, look: 'auto', xmasMode: true, dropWatched: true, dropLowRt: true, movies: [] });
  const sc = await browser.newContext({ ...L.FIRE, viewport: { width: 1280, height: 900 } }); const sp = await sc.newPage();
  await sp.route('**/api/xmas-wheel/library', (r) => r.fulfill({ json: { ok: true, items: fakeView('x').movies, defaults: ['500', '501'] } }));
  await sp.goto(`${s.url}/settings#media`);
  await sp.waitForSelector('.xw-chip');
  assert.equal(await sp.locator('.xw-chip.on').count(), 2, 'the classics are on');
  let sv = sp.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await sp.click('.xw-chip[data-wheel-movie="505"]'); await sv;
  assert.deepEqual((await (await fetch(`${s.url}/api/settings`)).json()).settings.xmasWheel.movies, ['500', '501', '505']);
  sv = sp.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/settings/.test(r.url()));
  await sp.locator('[data-wheel-on]').evaluate((el) => el.click()); await sv;
  assert.equal((await (await fetch(`${s.url}/api/settings`)).json()).settings.xmasWheel.on, false);
  await sc.close();
  const c2 = await browser.newContext(L.FIRE); const p2 = await c2.newPage();
  await p2.goto(s.url); await p2.waitForSelector('.cp-room'); await L.sleep(600);
  await p2.click('.cp-nav button[data-tab="media"]'); await p2.waitForSelector('.mh-tile');
  assert.equal(await p2.locator('[data-xwheel]').count(), 0, 'switched off: no banner');
  await c2.close();
});

test('v2.9.246 Movie Night: the wheel is dealt from the choices (genre, actor, unwatched), Shuffle deals again, a spin lands on a dealt movie; the choices are kept on the tablet', { skip, timeout: 120000 }, async () => {
  L.quiet(s);
  const c = await browser.newContext(L.FIRE); const p = await c.newPage(); p.setDefaultTimeout(12000);
  const errors = []; p.on('pageerror', (e) => errors.push(e.message));
  const deals = [];
  const movie = (i) => ({ rk: String(700 + i), title: `Night Movie ${i}`, year: 1990 + i, poster: '', cr: 'PG' });
  await p.route('**/api/movie-wheel/**', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname.endsWith('/options')) return r.fulfill({ json: { ok: true, libraries: ['Movies', '4K Movies'], library: 'Movies', total: 50, genres: [{ name: 'Comedy', n: 20 }, { name: 'Family', n: 9 }], decades: [{ decade: 1990, n: 30 }] } });
    if (u.pathname.endsWith('/actors')) return r.fulfill({ json: { ok: true, actors: [{ key: '33283', name: 'Tom Hanks', photo: '' }] } });
    deals.push(Object.fromEntries(u.searchParams));
    const n = deals.length;
    return r.fulfill({ json: { ok: true, library: 'Movies', total: 40 - n, movies: Array.from({ length: 8 }, (_, i) => movie(n * 10 + i)) } });
  });
  await p.goto(s.url); await p.waitForSelector('.cp-room'); await L.sleep(600);
  await p.addStyleTag({ content: '#mpo, .npo { display: none !important; }' });
  await p.evaluate(async () => { localStorage.removeItem('sh.wheel.night.v1'); const m = await import('/js/xmas-wheel.js'); m.openWheel({ mode: 'night' }); });
  await p.waitForSelector('.xw.cinema .xw-full');
  assert.equal(await p.textContent('.xw-days'), 'Movie Night');
  assert.equal(await p.locator('.xw [data-sl]').count(), 8);
  assert.match(await p.textContent('.xw-dock.l .xw-pill'), /8\s*of 39 movies/);
  // the choices are in the sheet behind Choose movies
  await p.click('[data-xw-sheet="night"]'); await p.waitForSelector('.xw-sheet-wrap.open .xw-night-in');
  assert.match(await p.textContent('.xw-count'), /8\s*of 39 movies/);
  // genre
  await p.click('[data-xw-f="genre"]'); await p.click('[data-xw-fset="genre"][data-v="Comedy"]');
  await p.waitForFunction(() => { const e = document.querySelector('[data-xw-f="genre"]'); return e && /Comedy/.test(e.textContent); });
  assert.equal(deals.at(-1).genre, 'Comedy');
  // actor, by search
  await p.click('[data-xw-f="actor"]'); await p.fill('[data-xw-aq]', 'tom h'); await p.click('.xw-actor');
  await p.waitForFunction(() => { const e = document.querySelector('[data-xw-f="actor"]'); return e && /Tom Hanks/.test(e.textContent); });
  assert.equal(deals.at(-1).actor, '33283'); assert.equal(deals.at(-1).genre, 'Comedy');
  // Rotten Tomatoes rating filter (not MPAA)
  await p.click('[data-xw-f="rated"]');
  await p.waitForSelector('[data-xw-fset="rated"][data-v="80"]');
  assert.equal(await p.locator('[data-xw-fset="rated"][data-v="kids"]').count(), 0);
  await p.click('[data-xw-fset="rated"][data-v="80"]');
  await p.waitForFunction(() => { const e = document.querySelector('[data-xw-f="rated"]'); return e && /RT 80%\+/.test(e.textContent); });
  assert.equal(deals.at(-1).rated, '80');
  await p.click('[data-xw-unw]');
  await p.waitForSelector('.xw-sw.on');
  assert.equal(deals.at(-1).unwatched, '1');
  const before = deals.length;
  await p.click('.xw-sheet [data-xw-shuffle]'); await p.waitForFunction((n) => document.querySelectorAll('.xw [data-sl]').length && document.querySelector('.xw [data-sl]').dataset.sl === String(700 + (n + 1) * 10), before);
  assert.equal(deals.length, before + 1);
  // spin: lands on a dealt movie, under the pointer; the card has Watch, Spin again and Change the wheel
  await p.click('.xw-spin');
  await p.waitForSelector('.xw-sheet-wrap:not(.open)');
  await p.waitForSelector('.xw-splash.on', { timeout: 15000 });
  const under = await p.evaluate(() => { const ptr = document.querySelector('[data-xw-ptr]').getBoundingClientRect(); const g = document.elementsFromPoint(ptr.left + ptr.width / 2, ptr.bottom + 14).map((e) => e.closest('[data-sl]')).find(Boolean); return g ? g.dataset.sl : ''; });
  assert.match(await p.textContent('.xw-splash'), new RegExp(`Night Movie ${Number(under) - 700}`));
  // a tap on the splash goes straight to the movie's screen
  await p.click('.xw-splash-in');
  await p.waitForSelector('.xw-movie.in .dm-page');
  await p.click('.xw-movie [data-back]'); await p.waitForSelector('.xw-movie', { state: 'detached' });
  // the choices are kept on the tablet for next time; Christmas is one tap away
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('sh.wheel.night.v1')));
  assert.deepEqual({ genre: saved.genre, actor: saved.actor, actorName: saved.actorName, unwatched: saved.unwatched }, { genre: 'Comedy', actor: '33283', actorName: 'Tom Hanks', unwatched: '1' });
  assert.equal(await p.locator('.xw-dock [data-xw-mode="xmas"]').count(), 1);
  // turning Christmas mode off in Settings removes the Christmas option inside the wheel immediately
  const curSt = (await (await fetch(`${s.url}/api/settings`)).json()).settings;
  await fetch(`${s.url}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: s.url },
    body: JSON.stringify({ ...curSt, xmasWheel: { ...curSt.xmasWheel, xmasMode: false } }),
  });
  await p.waitForFunction(() => document.querySelectorAll('.xw-dock [data-xw-mode="xmas"]').length === 0);
  await fetch(`${s.url}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: s.url },
    body: JSON.stringify(curSt),
  });
  assert.deepEqual(errors, []);
  await c.close();
});
