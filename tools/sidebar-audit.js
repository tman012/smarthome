'use strict';
// v2.9.176: opens every screen of the panel (mock home) at 853x533@1.5x, measures the backdrop either side of the sidebar edge and writes
// a screenshot of each plus a contact sheet. node tools/sidebar-audit.js <out-dir> [screen-key ...]
const fs = require('fs');
const path = require('path');
const pw = require('playwright-core');
const L = require('../test/sidebar-audit-lib');
const M = require('../test/sidebar-measure');

(async () => {
  const out = process.argv[2] || '/tmp/sidebar-audit';
  const only = process.argv.slice(3);
  fs.mkdirSync(out, { recursive: true });
  const browser = await pw.chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const stacks = { base: await L.startStack(), plex: await L.startStack({ plex: true }) };
  const rows = [];
  try {
    for (const sc of [...L.PANEL, ...L.SETTINGS]) {
      if (only.length && !only.includes(sc.key)) continue;
      const s = sc.plex ? stacks.plex : stacks.base;
      L.quiet(s);
      const ctx = await browser.newContext(L.FIRE);
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      try {
        await page.goto(s.url + (sc.settings ? `/settings#${sc.settings}` : '/'));
        await page.waitForSelector(sc.settings ? '.nav' : '.cp-room', { timeout: 10000 });
        await L.sleep(sc.settings ? 600 : 1200);
        if (sc.open) await sc.open(page, s);
        const r = await M.measure(browser, page, path.join(out, `${sc.key}.png`));
        rows.push({ key: sc.key, name: sc.name, ...r, errors });
        console.log(sc.key.padEnd(18), JSON.stringify(r));
      } catch (e) {
        if (/SKIP/.test(e.message)) { await ctx.close(); continue; }
        rows.push({ key: sc.key, name: sc.name, error: String(e.message).split('\n')[0] });
        console.log(sc.key.padEnd(18), 'ERROR', String(e.message).split('\n')[0]);
        try { await page.screenshot({ path: path.join(out, `${sc.key}-error.png`) }); } catch {}
      }
      await ctx.close();
    }
  } finally { await stacks.base.close(); await stacks.plex.close(); await browser.close(); }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(rows, null, 1));
})();
