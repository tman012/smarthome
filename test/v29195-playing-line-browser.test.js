'use strict';
// v2.9.195: the Home tile's playing line: [app logo] App · Title, marquee only when the title overflows, equalizer while playing,
// no "Playing · device" line, room name stays put. Mock Home Assistant only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const { stack, FIRE, CHROME } = require('../tools/home-mock-shot');
const skip = !pw || !fs.existsSync(CHROME) ? 'playwright-core or Chrome is not available' : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function home(s, opts = {}) {
  const page = await (await browser.newContext({ ...FIRE, ...opts })).newPage();
  await page.goto(s.url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.classList.contains('cp-home') && document.querySelectorAll('.cp-grid .cp-room').length >= 6);
  await sleep(8000);
  await page.addStyleTag({ content: '#mpo, .mpo { display: none !important; }' });
  return page;
}
const family = (s) => {
  s.mock.setState('media_player.android_tv_192_168_1_126', { state: 'playing', attributes: { friendly_name: 'Android TV 192.168.1.126', device_class: 'tv', app_id: 'com.google.android.youtube.tv', app_name: 'YouTube', source: 'YouTube' } });
  s.mock.setState('media_player.shield_2', { state: 'playing', attributes: { friendly_name: 'SHIELD', app_id: '2C6A6E3D', app_name: 'YouTube', media_title: 'Teen Lifeguard\u2019s Sick Sexual Secret EXPOSED', media_content_type: 'video' } });
};

test('playing line: app prefix, logo fallback, equalizer, no device line; long title marquees; short title does not', { skip }, async () => {
  const s = await stack();
  try {
    family(s);
    const page = await home(s);
    const v = await page.evaluate(() => {
      const t = document.querySelector('.cp-room[data-room="family_room"]');
      const pl = t.querySelector('.tile-strip.pl');
      const f = document.querySelector('.cp-room[data-room="foyer"] .tile-strip.pl');
      const tops = [...document.querySelectorAll('.cp-grid .cp-room')].slice(0, 6).map((e) => Math.round(e.querySelector('.cp-room-name').getBoundingClientRect().top - e.getBoundingClientRect().top));
      return {
        app: pl.querySelector('.pl-app') && pl.querySelector('.pl-app').textContent,
        sep: pl.querySelector('.pl-sep') && pl.querySelector('.pl-sep').textContent,
        title: pl.querySelector('.pl-run').childNodes[0].textContent,
        scroll: pl.querySelector('.pl-title').classList.contains('scroll'),
        copies: pl.querySelectorAll('.pl-run > span[aria-hidden]').length,
        eq: !!pl.querySelector('.pl-eq'),
        logoFallback: !!pl.querySelector('.pl-logo.fallback'),
        text: pl.innerText,
        foyerScroll: f ? f.querySelector('.pl-title').classList.contains('scroll') : null,
        foyerApp: f && f.querySelector('.pl-app') ? f.querySelector('.pl-app').textContent : '',
        tops,
      };
    });
    assert.equal(v.app, 'YouTube');
    assert.equal(v.sep, '\u00b7');
    assert.equal(v.title, 'Teen Lifeguard\u2019s Sick Sexual Secret EXPOSED');
    assert.equal(v.scroll, true, 'a long title scrolls');
    assert.equal(v.copies, 2, 'gap + one copy for a seamless loop');
    assert.equal(v.eq, true);
    assert.equal(v.logoFallback, true, 'no uploaded logo: neutral fallback');
    assert.doesNotMatch(v.text, /Playing|Shield/);
    assert.equal(v.foyerScroll, false, 'a short title does not scroll');
    assert.equal(v.foyerApp, 'Plex');
    assert.ok(Math.max(...v.tops) - Math.min(...v.tops) <= 1, `room names line up ${v.tops}`);
    await page.close();
  } finally { await s.close(); }
});

test('reduced motion: an overflowing title uses an ellipsis instead of scrolling', { skip }, async () => {
  const s = await stack();
  try {
    family(s);
    const page = await home(s, { reducedMotion: 'reduce' });
    const v = await page.evaluate(() => {
      const pl = document.querySelector('.cp-room[data-room="family_room"] .tile-strip.pl');
      const run = pl.querySelector('.pl-run');
      return { scroll: pl.querySelector('.pl-title').classList.contains('scroll'), ell: getComputedStyle(run).textOverflow };
    });
    assert.equal(v.scroll, false);
    assert.equal(v.ell, 'ellipsis');
    await page.close();
  } finally { await s.close(); }
});
