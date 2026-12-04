'use strict';
// v2.9.179 (mock Home Assistant only; no real device is called, and the Leaving list is never run): the Leaving
// keypad is a compact phone-style pad, dead-centered on the viewport, with circular keys.
// SHOT_DIR=<dir> also writes the Home render.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pw = null;
try { pw = require('playwright-core'); } catch { /* not installed */ }
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const skip = !pw || !fs.existsSync(chrome) ? 'playwright-core or Chrome is not available' : false;
const { startStack } = require('./helpers');
const F = require('../lib/state-fixture');

const FIRE = { viewport: { width: 853, height: 533 }, deviceScaleFactor: 1.5, timezoneId: 'America/New_York', locale: 'en-US' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = process.env.SHOT_DIR || '';
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, name) }) : null);
const fixtures = () => F.withVacuums(F.withLiveShape(F.makeStateFixtures()));

let browser;
before(async () => { if (!skip) browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); });
after(async () => { if (browser) await browser.close(); });

async function stack() {
  return startStack({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sh-179-')), pin: '', appOptions: { mock: true }, mockOptions: { fixtures: fixtures() } });
}
async function page0(s) {
  const ctx = await browser.newContext(FIRE);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${s.port}/`);
  return { ctx, page, errors };
}

test('Leaving keypad: circular keys, tight 3-column grid, 0 under 8, centered on the viewport; a tap outside closes it', { skip }, async () => {
  const s = await stack();
  try {
    const { ctx, page, errors } = await page0(s);
    await page.waitForSelector('.cp-side [data-leaving]');
    await page.click('.cp-side [data-leaving]');
    await page.waitForSelector('[data-leave-pad]:not([hidden]) .cp-pad-card');
    const g = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect().toJSON();
      const pad = document.querySelector('[data-leave-pad]');
      const scrim = pad.querySelector('.cp-pad-scrim');
      const card = pad.querySelector('.cp-pad-card');
      const dots = pad.querySelector('.cp-pad-dots');
      const keys = [...pad.querySelectorAll('.cp-pad-keys button')];
      const by = (k) => pad.querySelector(`[data-leave-key="${k}"]`);
      const text = (card.innerText || card.textContent || '').replace(/[0-9]/g, '').replace(/\s+/g, ' ').trim();
      const labels = keys.map((b) => (b.getAttribute('data-leave-key') || b.getAttribute('data-leave-blank') !== null ? (b.getAttribute('data-leave-key') || 'blank') : b.textContent.trim()));
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        pad: r(pad), scrim: r(scrim), card: r(card), dots: r(dots),
        keys: keys.map((b) => { const x = r(b); return { k: b.getAttribute('data-leave-key') || 'blank', ...x }; }),
        zero: r(by('0')), eight: r(by('8')), del: r(by('del')), one: r(by('1')), three: r(by('3')),
        text, labels,
        helper: [...pad.querySelectorAll('p, label, .hint, [data-help]')].map((e) => e.textContent.trim()).filter(Boolean),
      };
    });
    assert.equal(g.vw, 853);
    assert.equal(g.vh, 533);
    assert.ok(Math.abs((g.pad.left + g.pad.right) / 2 - g.vw / 2) < 1 && Math.abs((g.pad.top + g.pad.bottom) / 2 - g.vh / 2) < 1, 'the overlay covers the viewport');
    assert.ok(Math.abs(g.scrim.width - g.vw) < 1 && Math.abs(g.scrim.height - g.vh) < 1, 'the dimmed scrim is the whole screen');
    const cx = (g.card.left + g.card.right) / 2;
    const cy = (g.card.top + g.card.bottom) / 2;
    assert.ok(Math.abs(cx - g.vw / 2) < 3, `card horizontal center ${cx} vs ${g.vw / 2}`);
    assert.ok(Math.abs(cy - g.vh / 2) < 6, `card vertical center ${cy} vs ${g.vh / 2}`);
    assert.ok(g.card.width < 320 && g.card.width > 200, `compact card ${g.card.width}`);
    // Circular keys, 64–72 CSS px, equal to each other.
    const digits = g.keys.filter((k) => k.k !== 'blank' && k.k !== 'del');
    for (const k of g.keys) {
      assert.ok(Math.abs(k.width - k.height) < 1, `${k.k} is circular: ${k.width}x${k.height}`);
      assert.ok(k.width >= 64 && k.width <= 72, `${k.k} is ${k.width}px, want 64–72`);
    }
    assert.ok(digits.every((k) => Math.abs(k.width - digits[0].width) < 0.6));
    // Tight 3-column grid: 1 and 3 on the first row, column gap under ~16px.
    assert.ok(Math.abs(g.one.top - g.three.top) < 1);
    const colGap = g.three.left - g.one.right - (g.three.left - g.one.left - 2 * g.one.width);
    // gap between col 1 and 2: key 2 is between 1 and 3
    const gap12 = g.keys.find((k) => k.k === '2').left - g.one.right;
    assert.ok(gap12 >= 8 && gap12 <= 16, `tight gap ${gap12}`);
    // 0 is centered under 8; backspace is to its right, in line with 9 / 3.
    assert.ok(Math.abs((g.zero.left + g.zero.right) / 2 - (g.eight.left + g.eight.right) / 2) < 2, '0 sits under 8');
    assert.ok(Math.abs(g.zero.top - g.del.top) < 1 && g.del.left > g.zero.right, 'backspace is on the right of 0');
    assert.ok(Math.abs((g.del.left + g.del.right) / 2 - (g.three.left + g.three.right) / 2) < 2, 'backspace lines up with 3');
    // Dots centered above the keys, inside the card.
    const dx = (g.dots.left + g.dots.right) / 2;
    assert.ok(Math.abs(dx - cx) < 2, 'dots are centered');
    assert.ok(g.dots.bottom <= g.one.top && g.dots.top >= g.card.top, 'dots sit above the keys');
    assert.equal(g.text, '', 'no helper text on the pad');
    assert.deepEqual(g.helper, []);
    await shot(page, 'leaving-keypad-v29179.png');

    // A tap on the dimmed backdrop closes the pad; nothing is sent.
    s.mock.calls.length = 0;
    await page.click('.cp-pad-scrim', { position: { x: 16, y: 16 } });
    await page.waitForFunction(() => document.querySelector('[data-leave-pad]').hidden);
    assert.equal(s.mock.calls.length, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await s.close(); }
});
