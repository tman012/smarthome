'use strict';
// v2.9.176: opens the Family Room (Main, an individual light, the ceiling fan, the vacuum) at the tablet viewport and prints the track
// width and position of every slider row. node tools/slider-measure.js [out.png]
const pw = require('playwright-core');
const L = require('../test/sidebar-audit-lib');

(async () => {
  const out = process.argv[2];
  const s = await L.startStack(); L.quiet(s);
  const b = await pw.chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext(L.FIRE);
  const first = await ctx.newPage();
  await first.goto(`${s.url}/`); await first.waitForSelector('.cp-room');
  let cur = null;
  for (let i = 0; i < 80; i++) { cur = (await (await fetch(`${s.url}/api/settings`)).json()).settings; if (cur && cur.rooms && cur.rooms.v3 === true) break; await L.sleep(100); }
  const origin = { origin: s.url, 'content-type': 'application/json' };
  const cfg = cur.rooms.config.family_room;
  cfg.items = [...(cfg.items || []).filter((i) => !['light.family_room_lamp', 'fan.family_room_ceiling_fan'].includes(i.id)), { id: 'light.family_room_lamp' }, { id: 'fan.family_room_ceiling_fan' }];
  cfg.main.lights = (cfg.main.lights || []).filter((id) => id !== 'light.family_room_lamp');
  await fetch(`${s.url}/api/settings`, { method: 'POST', headers: origin, body: JSON.stringify(cur) });
  s.mock.setState('fan.family_room_ceiling_fan', { state: 'on', attributes: { percentage: 41.6 } });
  await first.close();
  const page = await ctx.newPage();
  await page.goto(`${s.url}/`); await page.waitForSelector('.cp-room'); await L.sleep(1200);
  await page.click('.cp-room[data-room="family_room"]'); await page.waitForSelector('.cp-dhero'); await L.sleep(1200);
  const rows = await page.evaluate(() => {
    const r = (e) => { const b = e.getBoundingClientRect(); return { left: +b.left.toFixed(2), width: +b.width.toFixed(2), right: +b.right.toFixed(2), top: +b.top.toFixed(1) }; };
    return [...document.querySelectorAll('.cp-rows .cp-row')].map((row) => ({
      row: row.dataset.main ? 'Main' : row.dataset.id, name: (row.querySelector('.cp-row-meta b') || {}).textContent,
      slider: row.querySelector('.cp-slider') ? r(row.querySelector('.cp-slider')) : null, track: row.querySelector('.cp-track') ? r(row.querySelector('.cp-track')) : null,
      val: row.querySelector('.cp-val') ? { text: row.querySelector('.cp-val').textContent, cx: +(r(row.querySelector('.cp-val')).left + r(row.querySelector('.cp-val')).width / 2).toFixed(2), top: r(row.querySelector('.cp-val')).top } : null,
      toggle: row.querySelector('.cp-tog') ? r(row.querySelector('.cp-tog')) : null, icons: row.querySelectorAll('svg').length,
    }));
  });
  for (const x of rows) console.log(JSON.stringify(x));
  if (out) await page.screenshot({ path: out });
  await b.close(); await s.close();
})();
