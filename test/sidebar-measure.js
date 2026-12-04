'use strict';
// v2.9.176: how well the backdrop runs on under the glass sidebar. The sidebar is hidden for a moment, a screenshot is taken, and the
// colors just left of its edge (the backdrop the glass frosts) are compared with the colors just right of it (the page's own backdrop),
// row by row. A seamless backdrop gives a small median distance; a page whose backdrop starts at the edge gives a large one.
const SIDE = '.cp-side, aside.nav';
const SIDE_HIDE = `${SIDE} { visibility: hidden !important; }`;

let decoder = null;
async function decode(browser, png, edgeCss, scale, height) {
  if (!decoder) decoder = await (await browser.newContext()).newPage();
  return decoder.evaluate(async ({ b64, edge, scale: sc, height: h }) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const x0 = Math.round((edge - 8) * sc); const x1 = Math.round((edge - 2) * sc);
    const y0 = Math.round((edge + 2) * sc); const y1 = Math.round((edge + 8) * sc);
    const L = g.getImageData(x0, 0, x1 - x0, img.height).data; const R = g.getImageData(y0, 0, y1 - y0, img.height).data;
    const wL = x1 - x0; const wR = y1 - y0;
    const mean = (d, w, y) => { let r = 0, gg = 0, bb = 0; for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; r += d[i]; gg += d[i + 1]; bb += d[i + 2]; } return [r / w, gg / w, bb / w]; };
    const dists = []; const ls = []; const rs = [];
    const from = Math.round(img.height * 0.08); const to = Math.round(img.height * 0.92);
    for (let y = from; y < to; y += 3) {
      const a = mean(L, wL, y); const bq = mean(R, wR, y);
      dists.push(Math.hypot(a[0] - bq[0], a[1] - bq[1], a[2] - bq[2])); ls.push(a); rs.push(bq);
    }
    const med = (arr) => { const s2 = [...arr].sort((p, q) => p - q); return s2[Math.floor(s2.length / 2)]; };
    const medc = (arr) => [0, 1, 2].map((k) => Math.round(med(arr.map((v) => v[k]))));
    const sorted = [...dists].sort((p, q) => p - q);
    return { median: Math.round(med(dists) * 10) / 10, p90: Math.round(sorted[Math.floor(sorted.length * 0.9)] * 10) / 10, left: medc(ls), right: medc(rs) };
  }, { b64: png.toString('base64'), edge: edgeCss, scale, height });
}

// -> { median, p90, left, right, edge, sidebarVisible, sidebarWidth }. `shotPath` gets the screenshot with the sidebar showing.
async function measure(browser, page, shotPath) {
  const info = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { right: r.right, width: r.width, visible: !!hit && !!hit.closest(sel) };
  }, SIDE);
  if (!info) throw new Error('no sidebar');
  if (shotPath) await page.screenshot({ path: shotPath });
  const style = await page.addStyleTag({ content: SIDE_HIDE });
  await page.waitForTimeout(150);
  const png = await page.screenshot();
  await style.evaluate((n) => n.remove());
  const m = await decode(browser, png, info.right, 1.5, 533);
  return { ...m, edge: Math.round(info.right), sidebarVisible: info.visible, sidebarWidth: Math.round(info.width) };
}

module.exports = { measure, SIDE };
