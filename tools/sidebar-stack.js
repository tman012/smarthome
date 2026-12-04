'use strict';
// v2.9.176: for each screen, the stack of elements under points just right of the sidebar edge that paint a background.
const pw = require('playwright-core');
const L = require('../test/sidebar-audit-lib');
(async () => {
  const only = process.argv.slice(2);
  const b = await pw.chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const s = await L.startStack();
  for (const sc of L.PANEL) {
    if (only.length && !only.includes(sc.key)) continue;
    L.quiet(s);
    const ctx = await b.newContext(L.FIRE); const page = await ctx.newPage(); page.setDefaultTimeout(6000);
    try {
      await page.goto(s.url + '/'); await page.waitForSelector('.cp-room'); await L.sleep(1200);
      await sc.open(page, s);
      const st = await page.evaluate(() => {
        const edge = document.querySelector('.cp-side').getBoundingClientRect().right;
        const out = {};
        for (const [lab, x] of [['L', edge - 8], ['R', edge + 8]]) {
          const rows = [];
          for (const y of [120, 300]) {
            rows.push(document.elementsFromPoint(x, y).map((e) => {
              const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
              const bg = cs.backgroundColor; const bi = cs.backgroundImage;
              const paints = (bg !== 'rgba(0, 0, 0, 0)') || bi !== 'none';
              return paints || e.tagName === 'IMG' ? `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).split(' ').join('.')} [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}] z=${cs.zIndex} op=${cs.opacity} bg=${bg} img=${bi.slice(0, 60)}${cs.backdropFilter !== 'none' ? ' bf=' + cs.backdropFilter : ''}` : null;
            }).filter(Boolean));
          }
          out[lab] = rows;
        }
        return out;
      });
      console.log('=== ' + sc.key);
      for (const lab of ['L', 'R']) { console.log(' ' + lab + ' y=300:'); for (const l of st[lab][1]) console.log('   ' + l); }
    } catch (e) { console.log('=== ' + sc.key + ' ERROR ' + e.message.split('\n')[0]); }
    await ctx.close();
  }
  await s.close(); await b.close();
})();
