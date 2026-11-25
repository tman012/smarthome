'use strict';
// Short browser check: the Island Lights paddle toggles optimistically on a tap, and reverts quietly when the call fails.
//   node tools/kitchen-check.js   (needs playwright-core and CHROME_PATH, see README)
const assert = require('assert/strict');
const { loadPlaywright, startFixtureServer, launch } = require('./lib');

const ID = 'light.kitchen_island_lights';
const GANG = `.gang[data-id="${ID}"]`;
const SLOT = `${GANG} .tz`;

(async () => {
  const srv = await startFixtureServer();
  const browser = await launch(loadPlaywright());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  let fail = false;
  await page.route('**/api/service', async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    return fail ? route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false}' }) : route.continue();
  });
  const on = () => page.$eval(GANG, (el) => el.classList.contains('on'));
  try {
    await page.goto(srv.url);
    await page.waitForSelector(GANG);
    assert.equal(await on(), true);

    await page.click(SLOT);
    await page.waitForTimeout(60);
    assert.equal(await on(), false, 'flips before the server answers');
    await page.waitForTimeout(900);
    assert.equal(await on(), false, 'stays off after the live update');

    fail = true;
    await page.click(SLOT);
    await page.waitForTimeout(60);
    assert.equal(await on(), true, 'flips on tap even though the call will fail');
    await page.waitForTimeout(900);
    assert.equal(await on(), false, 'reverts to the real state');
    assert.equal(await page.$('.toast, [role=alert]:not(:empty), dialog[open]'), null, 'reverts without a popup');
    console.log('ok - the Island Lights paddle toggles optimistically on a tap and reverts quietly on failure');
  } finally { await browser.close(); srv.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
