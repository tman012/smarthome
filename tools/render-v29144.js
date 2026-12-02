'use strict';
// Renders Fire-tablet (1280x800 / 853x533 @1.5x) previews of Lights and Climate after the
// v2.9.144 sidebar-glass + larger thermostat-dial work.
const fs = require('fs');
const path = require('path');
const pw = require('playwright-core');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');

const OUT = process.argv[2] || '/workspace/design/smarthome-v29144-preview';
const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };

function withClimate(fx) {
  const states = fx.states.map((st) => {
    if (st.entity_id === 'climate.main_floor') {
      return {
        ...st,
        state: 'heat',
        attributes: { ...st.attributes, hvac_action: 'heating', temperature: 70, current_temperature: 67, humidity: st.attributes.current_humidity },
      };
    }
    if (st.entity_id === 'climate.upstairs') {
      return {
        ...st,
        state: 'cool',
        attributes: { ...st.attributes, hvac_action: 'cooling', temperature: 72, current_temperature: 75 },
      };
    }
    return st;
  });
  return { ...fx, states };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const mock = await startMockHa({ simulate: false, fixtures: withClimate(withLiveShape(makeStateFixtures())) });
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: { log() {}, warn() {}, error() {} } });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  const browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.cp-grid .cp-room') && document.getElementById('cpClock'));
  await page.waitForTimeout(1800);
  const lights = path.join(OUT, 'preview-lights.png');
  await page.screenshot({ path: lights });
  console.log('wrote', lights);

  await page.click('.cp-nav button[data-tab="climate"]');
  await page.waitForSelector('.sheet.climate .nest .nf-c .big');
  await page.waitForTimeout(800);
  const climate = path.join(OUT, 'preview-climate.png');
  await page.screenshot({ path: climate });
  console.log('wrote', climate);

  const measure = await page.evaluate(() => {
    const side = getComputedStyle(document.querySelector('.cp-side'));
    const nests = [...document.querySelectorAll('.sheet.climate .nest')].map((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) };
    });
    return { sideBg: side.backgroundColor, blur: side.backdropFilter || side.webkitBackdropFilter, nests };
  });
  console.log('measure', JSON.stringify(measure));
  console.log('errors', JSON.stringify(errors));
  await browser.close();
  await app.close();
  await mock.close();
})().catch((e) => { console.error(e); process.exit(1); });
