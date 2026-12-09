'use strict';
// v2.9.176 (v2.9.196: now the shared navy backdrop and lighter navy sidebar panel on every screen): the sidebar matches the page's own backdrop. For each screen of the panel (853x533 @1.5x) the sidebar is
// hidden for a moment, a screenshot is taken, and the color just inside the sidebar's right edge (what the glass frosts) is compared with
// the color just right of it (the page). A page whose backdrop starts at the edge, like the old dark sidebar beside a gold TV remote, fails.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/local/bin/google-chrome'].find((p) => fs.existsSync(p)) || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const L = require('./sidebar-audit-lib');
const M = require('./sidebar-measure');

// Takeovers and the keypad sit above the sidebar on purpose (nothing to mismatch: the sidebar is covered by a uniform layer).
const COVERS_SIDEBAR = new Set(['movie-takeover', 'music-takeover', 'modal', 'leaving']);
const MAX_MEDIAN = 10;
const MAX_P90 = 20;

let browser; let stacks;
before(async () => {
  if (skip) return;
  browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  stacks = { base: await L.startStack(), plex: await L.startStack({ plex: true }) };
});
after(async () => { if (stacks) { await stacks.base.close(); await stacks.plex.close(); } if (browser) await browser.close(); });

async function run(sc) {
  const s = sc.plex ? stacks.plex : stacks.base;
  L.quiet(s);
  const ctx = await browser.newContext(L.FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  try {
    await page.goto(s.url + (sc.settings ? `/settings#${sc.settings}` : '/'));
    await page.waitForSelector(sc.settings ? '.nav' : '.cp-room', { timeout: 10000 });
    await L.sleep(sc.settings ? 500 : 1000);
    if (sc.open) await sc.open(page, s);
    const r = await M.measure(browser, page, null);
    const glass = sc.settings ? null : await page.evaluate(() => { const e = document.querySelector('.cp-side'); const cs = getComputedStyle(e); return { bg: cs.backgroundColor, bf: cs.backdropFilter || cs.webkitBackdropFilter, parent: e.parentElement.tagName, z: cs.zIndex }; });
    return { r, glass };
  } catch (e) {
    if (/SKIP/.test(e.message)) return null;
    throw e;
  } finally { await ctx.close(); }
}

for (const sc of [...L.PANEL, ...L.SETTINGS]) {
  test(`sidebar backdrop matches the page: ${sc.name}`, { skip, timeout: 60000 }, async () => {
    const out = await run(sc);
    if (!out) return;
    const { r, glass } = out;
    assert.ok(r.median <= MAX_MEDIAN, `${sc.key}: color under the sidebar edge differs from the page by ${r.median} (left ${r.left}, right ${r.right})`);
    assert.ok(r.p90 <= MAX_P90, `${sc.key}: p90 distance ${r.p90}`);
    if (sc.settings) return;
    assert.equal(glass.bg, 'rgba(34, 62, 96, 0.3)', `${sc.key}: the shared lighter navy sidebar panel (--app-side-bg)`);
    assert.ok(!/blur/.test(glass.bf), `${sc.key}: no blur, nothing behind the panel to frost`);
    assert.equal(glass.parent, 'BODY', `${sc.key}: the sidebar is a body-level layer`);
    if (!COVERS_SIDEBAR.has(sc.key)) assert.ok(r.sidebarVisible, `${sc.key}: the sidebar is on top and visible`);
  });
}

test('the check fails when a page backdrop starts at the sidebar edge', { skip, timeout: 60000 }, async () => {
  const s = stacks.base; L.quiet(s);
  const ctx = await browser.newContext(L.FIRE); const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  try {
    await page.goto(`${s.url}/`); await page.waitForSelector('.cp-room'); await L.sleep(900);
    await L.PANEL.find((p) => p.key === 'tv-remote').open(page, s);
    // Put the old arrangement back: a solid page that begins at the sidebar edge.
    await page.addStyleTag({ content: 'html.cp-open .scrim.page { background: #c9a227 !important; left: var(--cp-side) !important; overflow: hidden !important; } html.cp-open .scrim.page::before, html.cp-open .scrim.page > .sheet.hub .hub-bg, html.cp-open .scrim.page > .sheet.hub .hub-scr { display: none !important; }' });
    await L.sleep(300);
    const r = await M.measure(browser, page, null);
    assert.ok(r.median > MAX_MEDIAN, `a mismatch should be caught (median ${r.median})`);
  } finally { await ctx.close(); }
});
